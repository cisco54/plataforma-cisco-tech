import { createHmac, timingSafeEqual } from 'node:crypto';
import { ErrorApp, esSlug } from './tablas.js';
import { ejecutarAgente, obtenerAgente } from './agentes.js';

const MAX_HISTORIAL = 20;
const MAX_MENSAJE_WEB = 2000;
const PALABRAS_HUMANO = /\b(asesor|humano|persona real|hablar con alguien|agente humano)\b/i;
const MSG_TRANSFERENCIA = 'Te comunico con un asesor de nuestro equipo. Te responderán lo antes posible.';
const MSG_EN_ESPERA = 'Un asesor está atendiendo tu caso y te responderá pronto.';
const MSG_FALLBACK = 'Lo siento, no pude responder en este momento. Un asesor te contactará pronto.';
const MSG_SOLO_TEXTO = 'Por ahora solo puedo leer mensajes de texto. ¿Me escribes tu consulta?';
const VENTANA_WEB_MS = 10 * 60_000;
const MAX_MSG_VENTANA = 20;

const contadorWeb = new Map();
const idsVistos = new Set();

function leerCrudo(req, max = 1_000_000) {
  return new Promise((resolver, rechazar) => {
    const trozos = [];
    let total = 0;
    req.on('data', (t) => {
      total += t.length;
      if (total > max) {
        req.destroy();
        rechazar(new ErrorApp(413, 'cuerpo demasiado grande'));
      } else {
        trozos.push(t);
      }
    });
    req.on('end', () => resolver(Buffer.concat(trozos)));
    req.on('error', rechazar);
  });
}

// Meta firma el cuerpo crudo con el App Secret: se comprueba antes de procesar nada.
export function firmaValida(crudo, cabecera, secreto) {
  if (!secreto || typeof cabecera !== 'string' || !cabecera.startsWith('sha256=')) return false;
  const esperada = createHmac('sha256', secreto).update(crudo).digest('hex');
  const a = Buffer.from(cabecera.slice(7));
  const b = Buffer.from(esperada);
  return a.length === b.length && timingSafeEqual(a, b);
}

function conversacion(db, canal, contacto, agenteSlug) {
  db.prepare('INSERT OR IGNORE INTO conversaciones(canal, contacto, agente_slug) VALUES(?, ?, ?)').run(canal, contacto, agenteSlug);
  const f = db.prepare('SELECT * FROM conversaciones WHERE canal = ? AND contacto = ? AND agente_slug = ?').get(canal, contacto, agenteSlug);
  return { id: f.id, mensajes: JSON.parse(f.mensajes), en_humano: f.en_humano === 1 };
}

function guardar(db, conv, nuevos) {
  const mensajes = [...conv.mensajes, ...nuevos].slice(-MAX_HISTORIAL);
  db.prepare("UPDATE conversaciones SET mensajes = ?, en_humano = ?, actualizado = datetime('now') WHERE id = ?")
    .run(JSON.stringify(mensajes), conv.en_humano ? 1 : 0, conv.id);
  conv.mensajes = mensajes;
}

// Núcleo común a WhatsApp y web: guarda el historial, decide si responde el agente o pasa a un humano.
export async function responderAgente(db, { canal, contacto, agenteSlug, texto, enviar, llamar }) {
  const conv = conversacion(db, canal, contacto, agenteSlug);

  if (conv.en_humano) {
    guardar(db, conv, [{ role: 'user', content: texto }]);
    return { estado: 'humano' };
  }

  if (PALABRAS_HUMANO.test(texto)) {
    conv.en_humano = true;
    guardar(db, conv, [{ role: 'user', content: texto }, { role: 'assistant', content: MSG_TRANSFERENCIA }]);
    await enviar(MSG_TRANSFERENCIA);
    return { estado: 'transferido', respuesta: MSG_TRANSFERENCIA };
  }

  let respuesta = MSG_FALLBACK;
  try {
    const r = await ejecutarAgente(db, agenteSlug, texto, { llamar, historial: conv.mensajes });
    respuesta = r.respuesta?.trim() || MSG_FALLBACK;
  } catch (err) {
    console.error('agente:', err.message);
  }
  guardar(db, conv, [{ role: 'user', content: texto }, { role: 'assistant', content: respuesta }]);
  await enviar(respuesta);
  return { estado: 'respondido', respuesta };
}

async function enviarWhatsApp({ fetchFn, token, version = 'v21.0' }, phoneNumberId, para, texto) {
  const r = await fetchFn(`https://graph.facebook.com/${version}/${phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to: para, type: 'text', text: { body: texto.slice(0, 4000) } }),
  });
  if (!r.ok) console.error(`WhatsApp respondió ${r.status} al enviar`);
}

// Procesa un evento de Meta. Ignora reintentos ya vistos (Meta puede reenviar).
export async function procesarWhatsApp(db, payload, { agente, token, fetchFn = fetch, llamar }) {
  if (!agente) throw new ErrorApp(500, 'falta WHATSAPP_AGENTE en la configuración');
  let atendidos = 0;
  for (const entrada of payload?.entry ?? []) {
    for (const cambio of entrada.changes ?? []) {
      const valor = cambio.value ?? {};
      const phoneId = valor.metadata?.phone_number_id;
      for (const m of valor.messages ?? []) {
        if (!m.id || idsVistos.has(m.id)) continue;
        idsVistos.add(m.id);
        if (idsVistos.size > 5000) idsVistos.clear();
        const enviar = (t) => enviarWhatsApp({ fetchFn, token }, phoneId, m.from, t);
        if (m.type !== 'text' || !m.text?.body) {
          await enviar(MSG_SOLO_TEXTO);
          continue;
        }
        await responderAgente(db, { canal: 'whatsapp', contacto: m.from, agenteSlug: agente, texto: m.text.body, enviar, llamar });
        atendidos++;
      }
    }
  }
  return atendidos;
}

function limitarWeb(ip, ahora) {
  const recientes = (contadorWeb.get(ip) ?? []).filter((t) => ahora - t < VENTANA_WEB_MS);
  if (recientes.length >= MAX_MSG_VENTANA) throw new ErrorApp(429, 'demasiados mensajes; intenta de nuevo en unos minutos');
  recientes.push(ahora);
  contadorWeb.set(ip, recientes);
}

// Chat público (WordPress). Solo atiende agentes marcados con permisos.__publico = true.
export async function chatPublico(db, slug, { mensaje, sesion }, { ip = 'desconocida', llamar, ahora = Date.now() } = {}) {
  const agente = obtenerAgente(db, slug);
  if (agente.permisos.__publico !== true) throw new ErrorApp(404, 'agente no disponible');
  if (typeof mensaje !== 'string' || !mensaje.trim() || mensaje.length > MAX_MENSAJE_WEB) throw new ErrorApp(400, 'mensaje inválido');
  if (typeof sesion !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(sesion)) throw new ErrorApp(400, 'sesión inválida');
  limitarWeb(ip, ahora);
  let respuesta = '';
  await responderAgente(db, {
    canal: 'web',
    contacto: sesion,
    agenteSlug: slug,
    texto: mensaje.trim(),
    llamar,
    enviar: async (t) => { respuesta = t; },
  });
  return { respuesta: respuesta || MSG_EN_ESPERA };
}

// Para la app Android: recibe un mensaje de WhatsApp leído en el teléfono y devuelve la respuesta del agente.
// Si la conversación está con un asesor humano, devuelve respuesta vacía y la app no responde.
export async function responderMovil(db, { agente, contacto, texto }, { llamar } = {}) {
  if (!esSlug(agente)) throw new ErrorApp(400, 'agente inválido');
  obtenerAgente(db, agente);
  if (typeof contacto !== 'string' || !contacto.trim() || contacto.length > 128) throw new ErrorApp(400, 'contacto inválido');
  if (typeof texto !== 'string' || !texto.trim() || texto.length > MAX_MENSAJE_WEB) throw new ErrorApp(400, 'texto inválido');
  let respuesta = '';
  const r = await responderAgente(db, {
    canal: 'whatsapp-movil',
    contacto: contacto.trim(),
    agenteSlug: agente,
    texto: texto.trim(),
    llamar,
    enviar: async (t) => { respuesta = t; },
  });
  return { estado: r.estado, respuesta };
}

function enviarJson(res, estado, cuerpo, extra = {}) {
  res.writeHead(estado, { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff', ...extra });
  res.end(JSON.stringify(cuerpo));
}

function enviarTexto(res, estado, texto) {
  res.writeHead(estado, { 'content-type': 'text/plain; charset=utf-8' });
  res.end(texto);
}

// Devuelve true si la ruta era de un canal y ya se respondió.
export async function manejarCanales(req, res, { db, canales = {} }) {
  const cfg = canales.config ?? {};
  const ruta = new URL(req.url, 'http://localhost').pathname;
  const url = new URL(req.url, 'http://localhost');

  if (ruta === '/webhook/whatsapp') {
    if (req.method === 'GET') {
      const valido = url.searchParams.get('hub.mode') === 'subscribe'
        && !!cfg.verifyToken
        && url.searchParams.get('hub.verify_token') === cfg.verifyToken;
      if (!valido) enviarTexto(res, 403, 'verificación fallida');
      else enviarTexto(res, 200, url.searchParams.get('hub.challenge') ?? '');
      return true;
    }
    if (req.method === 'POST') {
      const crudo = await leerCrudo(req);
      if (!firmaValida(crudo, req.headers['x-hub-signature-256'], cfg.appSecret)) {
        enviarTexto(res, 401, 'firma inválida');
        return true;
      }
      let payload;
      try {
        payload = JSON.parse(crudo.toString('utf8'));
      } catch {
        enviarTexto(res, 400, 'JSON inválido');
        return true;
      }
      // Meta exige respuesta rápida: confirmamos y procesamos después.
      enviarTexto(res, 200, 'EVENT_RECEIVED');
      procesarWhatsApp(db, payload, {
        agente: cfg.agente,
        token: cfg.token,
        fetchFn: canales.fetchFn ?? fetch,
        llamar: canales.llamar,
      }).catch((err) => console.error('whatsapp:', err.message));
      return true;
    }
    return false;
  }

  const m = /^\/publico\/agentes\/([a-z0-9_]+)\/chat$/.exec(ruta);
  if (m) {
    const cabeceras = {};
    if (cfg.origenPublico && req.headers.origin === cfg.origenPublico) {
      cabeceras['access-control-allow-origin'] = cfg.origenPublico;
      cabeceras.vary = 'Origin';
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        ...cabeceras,
        'access-control-allow-methods': 'POST',
        'access-control-allow-headers': 'content-type',
      });
      res.end();
      return true;
    }
    if (req.method !== 'POST') return false;
    const crudo = await leerCrudo(req, 10_000);
    let cuerpo;
    try {
      cuerpo = JSON.parse(crudo.toString('utf8'));
    } catch {
      throw new ErrorApp(400, 'JSON inválido');
    }
    const r = await chatPublico(db, m[1], cuerpo, { ip: req.socket.remoteAddress, llamar: canales.llamar });
    enviarJson(res, 200, r, cabeceras);
    return true;
  }
  return false;
}
