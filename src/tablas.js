import { EventEmitter } from 'node:events';

// Emite 'cambio' con { tabla, accion, id } tras cada escritura confirmada.
export const eventos = new EventEmitter();

export class ErrorApp extends Error {
  constructor(estado, mensaje) {
    super(mensaje);
    this.estado = estado;
  }
}

const TIPOS = new Set(['texto', 'numero', 'booleano', 'fecha', 'lista', 'relacion', 'json']);
const RE_SLUG = /^[a-z][a-z0-9_]{1,40}$/;
const MAX_LOTE = 50;

export const esSlug = (s) => typeof s === 'string' && RE_SLUG.test(s);

export function enTransaccion(db, fn) {
  db.exec('BEGIN');
  try {
    const resultado = fn();
    db.exec('COMMIT');
    return resultado;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

// Auditoría: cada cambio guarda quién lo hizo y el prompt que lo originó.
export function registrar(db, { actor = 'api', accion, tabla = null, registroId = null, antes = null, despues = null, prompt = null }) {
  db.prepare('INSERT INTO auditoria(actor, accion, tabla_slug, registro_id, antes, despues, prompt) VALUES(?, ?, ?, ?, ?, ?, ?)')
    .run(
      actor,
      accion,
      tabla,
      registroId,
      antes === null ? null : JSON.stringify(antes),
      despues === null ? null : JSON.stringify(despues),
      prompt,
    );
}

export function listarAuditoria(db, limite = 50) {
  const lim = Math.min(Math.max(Number(limite) || 50, 1), 500);
  return db.prepare('SELECT * FROM auditoria ORDER BY id DESC LIMIT ?').all(lim).map((f) => ({
    ...f,
    antes: f.antes === null ? null : JSON.parse(f.antes),
    despues: f.despues === null ? null : JSON.parse(f.despues),
  }));
}

const existeTabla = (db, slug) => !!db.prepare('SELECT 1 FROM tablas WHERE slug = ?').get(slug);

export function listarTablas(db) {
  return db.prepare('SELECT slug, nombre FROM tablas ORDER BY slug').all();
}

export function obtenerEsquema(db, slug) {
  const t = db.prepare('SELECT slug, nombre FROM tablas WHERE slug = ?').get(slug);
  if (!t) throw new ErrorApp(404, `la tabla "${slug}" no existe`);
  const columnas = db
    .prepare('SELECT nombre, tipo, requerida, referencia FROM columnas WHERE tabla_slug = ? ORDER BY rowid')
    .all(slug)
    .map((c) => ({ nombre: c.nombre, tipo: c.tipo, requerida: c.requerida === 1, referencia: c.referencia }));
  return { ...t, columnas };
}

function validarDefinicion(db, c, tablaPropia) {
  if (!esSlug(c?.nombre)) throw new ErrorApp(400, `nombre de columna inválido: ${c?.nombre}`);
  if (!TIPOS.has(c.tipo)) throw new ErrorApp(400, `tipo inválido "${c.tipo}" en "${c.nombre}"`);
  if (c.tipo === 'relacion') {
    if (!esSlug(c.referencia)) throw new ErrorApp(400, `"${c.nombre}" necesita una tabla de referencia válida`);
    if (c.referencia !== tablaPropia && !existeTabla(db, c.referencia)) {
      throw new ErrorApp(400, `la tabla de referencia "${c.referencia}" no existe`);
    }
  }
}

function insertarColumna(db, slug, c) {
  db.prepare('INSERT INTO columnas(tabla_slug, nombre, tipo, requerida, referencia) VALUES(?, ?, ?, ?, ?)')
    .run(slug, c.nombre, c.tipo, c.requerida ? 1 : 0, c.tipo === 'relacion' ? c.referencia : null);
}

export function crearTabla(db, def, { actor = 'api', prompt = null } = {}) {
  if (!esSlug(def?.slug)) throw new ErrorApp(400, 'slug de tabla inválido (minúsculas, números y _ ; 2 a 41 caracteres)');
  if (existeTabla(db, def.slug)) throw new ErrorApp(409, `la tabla "${def.slug}" ya existe`);
  const columnas = def.columnas ?? [];
  if (!Array.isArray(columnas)) throw new ErrorApp(400, 'columnas debe ser una lista');
  const nombres = new Set();
  for (const c of columnas) {
    validarDefinicion(db, c, def.slug);
    if (nombres.has(c.nombre)) throw new ErrorApp(400, `columna repetida "${c.nombre}"`);
    nombres.add(c.nombre);
  }
  enTransaccion(db, () => {
    db.prepare('INSERT INTO tablas(slug, nombre) VALUES(?, ?)').run(def.slug, String(def.nombre ?? def.slug).slice(0, 120));
    for (const c of columnas) insertarColumna(db, def.slug, c);
    registrar(db, { actor, accion: 'crear_tabla', tabla: def.slug, despues: def, prompt });
  });
  return obtenerEsquema(db, def.slug);
}

export function agregarColumna(db, slug, c, { actor = 'api', prompt = null } = {}) {
  obtenerEsquema(db, slug);
  validarDefinicion(db, c, slug);
  const repetida = db.prepare('SELECT 1 FROM columnas WHERE tabla_slug = ? AND nombre = ?').get(slug, c.nombre);
  if (repetida) throw new ErrorApp(409, `la columna "${c.nombre}" ya existe en ${slug}`);
  enTransaccion(db, () => {
    insertarColumna(db, slug, c);
    registrar(db, { actor, accion: 'agregar_columna', tabla: slug, despues: c, prompt });
  });
  return obtenerEsquema(db, slug);
}

function validarValor(db, col, v) {
  const fallo = () => new ErrorApp(400, `"${col.nombre}" debe ser de tipo ${col.tipo}`);
  if (v === null || v === undefined) {
    if (col.requerida) throw new ErrorApp(400, `"${col.nombre}" es obligatorio`);
    return null;
  }
  switch (col.tipo) {
    case 'texto':
    case 'lista':
      if (typeof v !== 'string' || v.length > 10000) throw fallo();
      return v;
    case 'numero':
      if (typeof v !== 'number' || !Number.isFinite(v)) throw fallo();
      return v;
    case 'booleano':
      if (typeof v !== 'boolean') throw fallo();
      return v;
    case 'fecha':
      if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) throw fallo();
      return v;
    case 'relacion':
      if (!Number.isInteger(v)) throw fallo();
      if (!db.prepare('SELECT 1 FROM registros WHERE tabla_slug = ? AND id = ?').get(col.referencia, v)) {
        throw new ErrorApp(400, `"${col.nombre}" apunta a un registro inexistente en ${col.referencia}`);
      }
      return v;
    case 'json':
      return v;
    default:
      throw fallo();
  }
}

function limpiarDatos(db, esquema, datos, { parcial }) {
  if (typeof datos !== 'object' || datos === null || Array.isArray(datos)) {
    throw new ErrorApp(400, 'datos debe ser un objeto');
  }
  const cols = new Map(esquema.columnas.map((c) => [c.nombre, c]));
  const salida = {};
  for (const [k, v] of Object.entries(datos)) {
    const col = cols.get(k);
    if (!col) throw new ErrorApp(400, `columna desconocida "${k}" en ${esquema.slug}`);
    salida[k] = validarValor(db, col, v);
  }
  if (!parcial) {
    for (const c of esquema.columnas) {
      if (c.requerida && salida[c.nombre] == null) throw new ErrorApp(400, `"${c.nombre}" es obligatorio`);
    }
  }
  return salida;
}

export function insertarRegistros(db, slug, items, { actor = 'api', prompt = null } = {}) {
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_LOTE) {
    throw new ErrorApp(400, `envía entre 1 y ${MAX_LOTE} registros`);
  }
  const esquema = obtenerEsquema(db, slug);
  const limpios = items.map((d) => limpiarDatos(db, esquema, d, { parcial: false }));
  const ids = enTransaccion(db, () =>
    limpios.map((datos) => {
      const id = Number(db.prepare('INSERT INTO registros(tabla_slug, datos) VALUES(?, ?)').run(slug, JSON.stringify(datos)).lastInsertRowid);
      registrar(db, { actor, accion: 'insertar', tabla: slug, registroId: id, despues: datos, prompt });
      return id;
    }),
  );
  for (const id of ids) eventos.emit('cambio', { tabla: slug, accion: 'insertar', id });
  return ids;
}

export function obtenerRegistro(db, slug, id) {
  const f = db.prepare('SELECT id, datos, creado, actualizado FROM registros WHERE tabla_slug = ? AND id = ?').get(slug, id);
  if (!f) throw new ErrorApp(404, 'registro no encontrado');
  return { id: f.id, datos: JSON.parse(f.datos), creado: f.creado, actualizado: f.actualizado };
}

export function actualizarRegistro(db, slug, id, cambios, { actor = 'api', prompt = null } = {}) {
  if (!Number.isInteger(id)) throw new ErrorApp(400, 'id de registro inválido');
  const esquema = obtenerEsquema(db, slug);
  const actual = obtenerRegistro(db, slug, id);
  const limpios = limpiarDatos(db, esquema, cambios, { parcial: true });
  const despues = { ...actual.datos, ...limpios };
  enTransaccion(db, () => {
    db.prepare("UPDATE registros SET datos = ?, actualizado = datetime('now') WHERE id = ?").run(JSON.stringify(despues), id);
    registrar(db, { actor, accion: 'actualizar', tabla: slug, registroId: id, antes: actual.datos, despues, prompt });
  });
  eventos.emit('cambio', { tabla: slug, accion: 'actualizar', id });
  return obtenerRegistro(db, slug, id);
}

// No existe función de borrado: el archivado se hace con un campo de estado.
export function listarRegistros(db, slug, { limite = 50, desde = 0, filtros = {} } = {}) {
  obtenerEsquema(db, slug);
  if (typeof filtros !== 'object' || filtros === null || Array.isArray(filtros)) {
    throw new ErrorApp(400, 'filtros debe ser un objeto');
  }
  const lim = Math.min(Math.max(Number(limite) || 50, 1), 500);
  const ini = Math.max(Number(desde) || 0, 0);
  const pares = Object.entries(filtros);
  // Filtro en memoria: correcto para volúmenes pequeños; ver ESPECIFICACION.md (límites).
  const todos = db
    .prepare('SELECT id, datos, creado, actualizado FROM registros WHERE tabla_slug = ? ORDER BY id')
    .all(slug)
    .map((f) => ({ id: f.id, datos: JSON.parse(f.datos), creado: f.creado, actualizado: f.actualizado }))
    .filter((r) => pares.every(([k, v]) => r.datos[k] !== undefined && String(r.datos[k]) === String(v)));
  return { total: todos.length, registros: todos.slice(ini, ini + lim) };
}
