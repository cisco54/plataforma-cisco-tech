import {
  ErrorApp,
  esSlug,
  listarTablas,
  obtenerEsquema,
  listarRegistros,
  insertarRegistros,
  actualizarRegistro,
  registrar,
} from './tablas.js';
import { buscarDocumentos } from './docs.js';

// Niveles por tabla: 'ninguno' | 'leer' | 'leer_escribir'. La clave 'docs' acepta 'leer' o 'leer_escribir'.
const NIVELES = new Set(['ninguno', 'leer', 'leer_escribir']);
const API_CLAUDE = 'https://api.anthropic.com/v1/messages';

export function obtenerAgente(db, slug) {
  const f = db.prepare('SELECT slug, nombre, instrucciones, permisos FROM agentes WHERE slug = ?').get(slug);
  if (!f) throw new ErrorApp(404, `el agente "${slug}" no existe`);
  return { ...f, permisos: JSON.parse(f.permisos) };
}

export function listarAgentes(db) {
  return db.prepare('SELECT slug, nombre FROM agentes ORDER BY slug').all();
}

export function crearAgente(db, { slug, nombre, instrucciones = '', permisos = {} }, { actor = 'api', prompt = null } = {}) {
  if (!esSlug(slug)) throw new ErrorApp(400, 'slug de agente inválido');
  if (typeof nombre !== 'string' || !nombre.trim()) throw new ErrorApp(400, 'nombre inválido');
  if (typeof permisos !== 'object' || permisos === null || Array.isArray(permisos)) {
    throw new ErrorApp(400, 'permisos debe ser un objeto');
  }
  for (const [clave, nivel] of Object.entries(permisos)) {
    // '__publico': true permite usar el agente desde el chat público (ver canales.js).
    if (clave === '__publico' && typeof nivel === 'boolean') continue;
    if (!NIVELES.has(nivel)) throw new ErrorApp(400, `permiso inválido para "${clave}"`);
  }
  if (db.prepare('SELECT 1 FROM agentes WHERE slug = ?').get(slug)) throw new ErrorApp(409, 'el agente ya existe');
  db.prepare('INSERT INTO agentes(slug, nombre, instrucciones, permisos) VALUES(?, ?, ?, ?)')
    .run(slug, nombre.slice(0, 120), String(instrucciones).slice(0, 20000), JSON.stringify(permisos));
  registrar(db, { actor, accion: 'crear_agente', despues: { slug, nombre, permisos }, prompt });
  return obtenerAgente(db, slug);
}

const nivel = (agente, clave) => agente.permisos[clave] ?? 'ninguno';

function exigir(agente, tabla, minimo) {
  const n = nivel(agente, tabla);
  const ok = minimo === 'leer' ? n !== 'ninguno' : n === 'leer_escribir';
  if (!ok) throw new ErrorApp(403, `el agente no tiene permiso de ${minimo} en "${tabla}"`);
}

// Herramientas que se ofrecen al modelo. Los permisos se comprueban al ejecutarlas, no aquí.
export const HERRAMIENTAS = [
  {
    name: 'listar_tablas',
    description: 'Lista las tablas a las que el agente tiene acceso.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'describir_tabla',
    description: 'Devuelve las columnas de una tabla.',
    input_schema: { type: 'object', properties: { tabla: { type: 'string' } }, required: ['tabla'] },
  },
  {
    name: 'consultar_registros',
    description: 'Consulta registros de una tabla. "filtros" compara igualdad campo por campo.',
    input_schema: {
      type: 'object',
      properties: {
        tabla: { type: 'string' },
        filtros: { type: 'object' },
        limite: { type: 'integer' },
      },
      required: ['tabla'],
    },
  },
  {
    name: 'insertar_registro',
    description: 'Crea un registro en una tabla.',
    input_schema: {
      type: 'object',
      properties: { tabla: { type: 'string' }, datos: { type: 'object' } },
      required: ['tabla', 'datos'],
    },
  },
  {
    name: 'actualizar_registro',
    description: 'Cambia campos de un registro existente. Para archivar, usa datos.estado = "archivado".',
    input_schema: {
      type: 'object',
      properties: { tabla: { type: 'string' }, id: { type: 'integer' }, datos: { type: 'object' } },
      required: ['tabla', 'id', 'datos'],
    },
  },
  {
    name: 'buscar_docs',
    description: 'Busca documentos de la base de conocimiento por texto.',
    input_schema: { type: 'object', properties: { texto: { type: 'string' } }, required: ['texto'] },
  },
];

export function ejecutarHerramienta(db, agente, nombre, entrada, { prompt = null } = {}) {
  const actor = `agente:${agente.slug}`;
  const e = entrada ?? {};
  switch (nombre) {
    case 'listar_tablas':
      return listarTablas(db).filter((t) => nivel(agente, t.slug) !== 'ninguno');
    case 'describir_tabla':
      exigir(agente, e.tabla, 'leer');
      return obtenerEsquema(db, e.tabla);
    case 'consultar_registros':
      exigir(agente, e.tabla, 'leer');
      return listarRegistros(db, e.tabla, { limite: e.limite, filtros: e.filtros ?? {} });
    case 'insertar_registro':
      exigir(agente, e.tabla, 'escribir');
      return { ids: insertarRegistros(db, e.tabla, [e.datos], { actor, prompt }) };
    case 'actualizar_registro':
      exigir(agente, e.tabla, 'escribir');
      return actualizarRegistro(db, e.tabla, e.id, e.datos, { actor, prompt });
    case 'buscar_docs':
      if (nivel(agente, 'docs') === 'ninguno') throw new ErrorApp(403, 'el agente no tiene acceso a los documentos');
      return buscarDocumentos(db, e.texto);
    default:
      throw new ErrorApp(400, `herramienta desconocida: ${nombre}`);
  }
}

export async function llamarClaude(cuerpo) {
  const clave = process.env.ANTHROPIC_API_KEY;
  if (!clave) throw new ErrorApp(500, 'falta ANTHROPIC_API_KEY en el entorno');
  const r = await fetch(API_CLAUDE, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': clave,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(cuerpo),
  });
  if (!r.ok) throw new ErrorApp(502, `la API de Claude respondió ${r.status}`);
  return r.json();
}

// Bucle de herramientas: el modelo pide acciones, el servidor las ejecuta con los permisos del agente.
export async function ejecutarAgente(db, slug, mensaje, {
  llamar = llamarClaude,
  modelo = process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-5-6',
  maxVueltas = 6,
  historial = [],
} = {}) {
  const agente = obtenerAgente(db, slug);
  if (typeof mensaje !== 'string' || !mensaje.trim() || mensaje.length > 10000) {
    throw new ErrorApp(400, 'mensaje inválido');
  }
  const sistema = `${agente.instrucciones}\n\nReglas generales:
- Eres un asistente automático. Si el cliente lo pregunta, confirma que eres una IA.
- No inventes precios, disponibilidad, plazos ni políticas. Si no tienes el dato en las herramientas o documentos, dilo y ofrece pasar con un asesor.
- No prometas pagos, reembolsos, descuentos ni garantías.
- No pidas ni registres contraseñas, números de tarjeta ni documentos de identidad.
- No borres registros; para archivar usa datos.estado = "archivado".
- Usa solo las herramientas disponibles y responde en el idioma del cliente.`;
  const mensajes = [...historial, { role: 'user', content: mensaje }];
  const usadas = [];

  for (let vuelta = 0; vuelta < maxVueltas; vuelta++) {
    const resp = await llamar({ model: modelo, max_tokens: 1024, system: sistema, tools: HERRAMIENTAS, messages: mensajes });
    mensajes.push({ role: 'assistant', content: resp.content });
    if (resp.stop_reason !== 'tool_use') {
      return {
        respuesta: resp.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n'),
        herramientas_usadas: usadas,
      };
    }
    const resultados = resp.content
      .filter((b) => b.type === 'tool_use')
      .map((b) => {
        usadas.push(b.name);
        try {
          const salida = ejecutarHerramienta(db, agente, b.name, b.input, { prompt: mensaje });
          return { type: 'tool_result', tool_use_id: b.id, content: JSON.stringify(salida) };
        } catch (err) {
          return { type: 'tool_result', tool_use_id: b.id, content: err.message, is_error: true };
        }
      });
    mensajes.push({ role: 'user', content: resultados });
  }
  throw new ErrorApp(500, 'el agente superó el número de vueltas permitido');
}
