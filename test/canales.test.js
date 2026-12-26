import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { request } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { abrirBase } from '../src/db.js';
import { crearAgente } from '../src/agentes.js';
import { crearServidor } from '../src/server.js';
import { firmaValida, procesarWhatsApp, chatPublico, responderMovil } from '../src/canales.js';

const TOKEN = 'token-de-prueba-de-mas-de-24-caracteres';
const nuevaBase = () => abrirBase(':memory:');
const nuevoDir = () => mkdtempSync(join(tmpdir(), 'plataforma-canales-'));

const respuestaModelo = (texto) => async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: texto }] });

function evento(id, texto, de = '5215555550001', tipo = 'text') {
  return {
    entry: [{
      changes: [{
        value: {
          metadata: { phone_number_id: '1234' },
          messages: [{ id, from: de, type: tipo, ...(tipo === 'text' ? { text: { body: texto } } : {}) }],
        },
      }],
    }],
  };
}

function peticion(port, { metodo, ruta, cabeceras = {}, cuerpo }) {
  return new Promise((resolver, rechazar) => {
    const req = request({ host: '127.0.0.1', port, method: metodo, path: ruta, headers: cabeceras }, (r) => {
      let d = '';
      r.on('data', (t) => { d += t; });
      r.on('end', () => resolver({ status: r.statusCode, headers: r.headers, cuerpo: d }));
    });
    req.on('error', rechazar);
    if (cuerpo) req.write(cuerpo);
    req.end();
  });
}

test('firma: acepta la correcta y rechaza la alterada', () => {
  const crudo = Buffer.from('{"a":1}');
  const buena = 'sha256=' + createHmac('sha256', 'secreto').update(crudo).digest('hex');
  assert.equal(firmaValida(crudo, buena, 'secreto'), true);
  assert.equal(firmaValida(crudo, buena, 'otro'), false);
  assert.equal(firmaValida(Buffer.from('{"a":2}'), buena, 'secreto'), false);
  assert.equal(firmaValida(crudo, undefined, 'secreto'), false);
});

test('whatsapp: responde con historial, ignora reintentos y envía a la API de Meta', async () => {
  const db = nuevaBase();
  crearAgente(db, { slug: 'ventas', nombre: 'Ventas', instrucciones: 'Atiendes clientes', permisos: {} });
  const envios = [];
  const fetchFn = async (url, opts) => { envios.push({ url, cuerpo: JSON.parse(opts.body) }); return { ok: true, status: 200 }; };
  const llamadas = [];
  const llamar = async (cuerpo) => {
    llamadas.push(structuredClone(cuerpo)); // copia: el bucle del agente sigue modificando el array
    return { stop_reason: 'end_turn', content: [{ type: 'text', text: `respuesta ${llamadas.length}` }] };
  };
  const opciones = { agente: 'ventas', token: 't', fetchFn, llamar };

  await procesarWhatsApp(db, evento('wa-flujo-1', 'hola'), opciones);
  assert.match(envios[0].url, /graph\.facebook\.com\/v21\.0\/1234\/messages$/);
  assert.equal(envios[0].cuerpo.to, '5215555550001');
  assert.equal(envios[0].cuerpo.text.body, 'respuesta 1');

  await procesarWhatsApp(db, evento('wa-flujo-2', '¿cuánto cuesta?'), opciones);
  assert.equal(llamadas[1].messages.length, 3, 'debe llevar el turno anterior como contexto');

  await procesarWhatsApp(db, evento('wa-flujo-2', '¿cuánto cuesta?'), opciones);
  assert.equal(llamadas.length, 2, 'un reintento de Meta no debe responder dos veces');
});

test('whatsapp: transfiere a un humano y deja de responder', async () => {
  const db = nuevaBase();
  crearAgente(db, { slug: 'ventas', nombre: 'Ventas', permisos: {} });
  const envios = [];
  const fetchFn = async (url, opts) => { envios.push(JSON.parse(opts.body).text.body); return { ok: true, status: 200 }; };
  let llamadas = 0;
  const llamar = async () => { llamadas++; return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] }; };
  const opciones = { agente: 'ventas', token: 't', fetchFn, llamar };
  const de = '5215555550002';

  await procesarWhatsApp(db, evento('wa-humano-1', 'quiero hablar con un asesor', de), opciones);
  assert.match(envios[0], /Te comunico con un asesor/);
  await procesarWhatsApp(db, evento('wa-humano-2', 'hola, ¿sigue ahí alguien?', de), opciones);
  assert.equal(llamadas, 0, 'con humano asignado el agente no responde');
  assert.equal(envios.length, 1);
});

test('whatsapp: mensajes que no son de texto reciben una respuesta fija', async () => {
  const db = nuevaBase();
  crearAgente(db, { slug: 'ventas', nombre: 'Ventas', permisos: {} });
  const envios = [];
  const fetchFn = async (url, opts) => { envios.push(JSON.parse(opts.body).text.body); return { ok: true, status: 200 }; };
  await procesarWhatsApp(db, evento('wa-audio-1', null, '5215555550003', 'audio'), {
    agente: 'ventas', token: 't', fetchFn, llamar: respuestaModelo('no debería usarse'),
  });
  assert.match(envios[0], /solo puedo leer mensajes de texto/);
});

test('chat público: solo atiende agentes marcados, valida la sesión y limita la frecuencia', async () => {
  const db = nuevaBase();
  crearAgente(db, { slug: 'web_ventas', nombre: 'Web', permisos: { __publico: true } });
  crearAgente(db, { slug: 'interno', nombre: 'Interno', permisos: {} });
  const llamar = respuestaModelo('Hola, ¿en qué te ayudo?');

  const r = await chatPublico(db, 'web_ventas', { mensaje: 'hola', sesion: 'sesion-prueba-1' }, { ip: '10.0.0.1', llamar });
  assert.equal(r.respuesta, 'Hola, ¿en qué te ayudo?');

  await assert.rejects(chatPublico(db, 'interno', { mensaje: 'hola', sesion: 'sesion-prueba-1' }, { ip: '10.0.0.2', llamar }), /no disponible/);
  await assert.rejects(chatPublico(db, 'web_ventas', { mensaje: 'hola', sesion: 'corta' }, { ip: '10.0.0.3', llamar }), /sesión inválida/);

  for (let i = 0; i < 20; i++) {
    await chatPublico(db, 'web_ventas', { mensaje: 'hola', sesion: 'sesion-limite' }, { ip: '10.0.0.9', llamar, ahora: 1000 });
  }
  await assert.rejects(
    chatPublico(db, 'web_ventas', { mensaje: 'hola', sesion: 'sesion-limite' }, { ip: '10.0.0.9', llamar, ahora: 1000 }),
    (err) => err.estado === 429,
  );
});

test('móvil: responde mensajes leídos en el teléfono y respeta la transferencia', async () => {
  const db = nuevaBase();
  crearAgente(db, { slug: 'ventas', nombre: 'Ventas', permisos: {} });
  const llamar = respuestaModelo('Abrimos de lunes a viernes.');

  const r1 = await responderMovil(db, { agente: 'ventas', contacto: 'Ana Pérez', texto: '¿Abren mañana?' }, { llamar });
  assert.equal(r1.estado, 'respondido');
  assert.equal(r1.respuesta, 'Abrimos de lunes a viernes.');

  const r2 = await responderMovil(db, { agente: 'ventas', contacto: 'Ana Pérez', texto: 'quiero un asesor' }, { llamar });
  assert.equal(r2.estado, 'transferido');
  const r3 = await responderMovil(db, { agente: 'ventas', contacto: 'Ana Pérez', texto: 'hola?' }, { llamar });
  assert.equal(r3.respuesta, '', 'con asesor asignado la app no debe responder');

  await assert.rejects(responderMovil(db, { agente: 'no_existe', contacto: 'x', texto: 'hola' }, { llamar }), (e) => e.estado === 404);
  await assert.rejects(responderMovil(db, { agente: 'ventas', contacto: '', texto: 'hola' }, { llamar }), (e) => e.estado === 400);
});

test('http: verificación de Meta, firma del webhook y CORS para WordPress', async () => {
  const db = nuevaBase();
  crearAgente(db, { slug: 'ventas', nombre: 'Ventas', permisos: { __publico: true } });
  const canales = {
    config: { verifyToken: 'verifica-123', appSecret: 'secreto-app', origenPublico: 'https://misitio.com', agente: 'ventas' },
    llamar: respuestaModelo('ok'),
    fetchFn: async () => ({ ok: true, status: 200 }),
  };
  const srv = crearServidor(db, { token: TOKEN, dir: nuevoDir(), url: '', canales });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  try {
    const bien = await peticion(port, { metodo: 'GET', ruta: '/webhook/whatsapp?hub.mode=subscribe&hub.verify_token=verifica-123&hub.challenge=4242' });
    assert.equal(bien.status, 200);
    assert.equal(bien.cuerpo, '4242');

    const mal = await peticion(port, { metodo: 'GET', ruta: '/webhook/whatsapp?hub.mode=subscribe&hub.verify_token=otro&hub.challenge=1' });
    assert.equal(mal.status, 403);

    const cuerpo = JSON.stringify(evento('http-1', 'hola'));
    const sinFirma = await peticion(port, { metodo: 'POST', ruta: '/webhook/whatsapp', cuerpo, cabeceras: { 'content-type': 'application/json' } });
    assert.equal(sinFirma.status, 401);

    const firma = 'sha256=' + createHmac('sha256', 'secreto-app').update(cuerpo).digest('hex');
    const conFirma = await peticion(port, {
      metodo: 'POST', ruta: '/webhook/whatsapp', cuerpo,
      cabeceras: { 'content-type': 'application/json', 'x-hub-signature-256': firma },
    });
    assert.equal(conFirma.status, 200);

    const permitido = await peticion(port, { metodo: 'OPTIONS', ruta: '/publico/agentes/ventas/chat', cabeceras: { origin: 'https://misitio.com' } });
    assert.equal(permitido.status, 204);
    assert.equal(permitido.headers['access-control-allow-origin'], 'https://misitio.com');

    const ajeno = await peticion(port, { metodo: 'OPTIONS', ruta: '/publico/agentes/ventas/chat', cabeceras: { origin: 'https://malo.com' } });
    assert.equal(ajeno.headers['access-control-allow-origin'], undefined);
  } finally {
    srv.close();
  }
});
