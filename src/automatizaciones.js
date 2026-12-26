import { execFile } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ErrorApp, esSlug, eventos, registrar } from './tablas.js';

const DISPARADORES = new Set(['manual', 'evento', 'cron']);
const ACCIONES = ['insertar', 'actualizar'];

function validarDisparador(d) {
  if (!d || !DISPARADORES.has(d.tipo)) throw new ErrorApp(400, 'disparador.tipo debe ser manual, evento o cron');
  if (d.tipo === 'evento') {
    if (!esSlug(d.tabla)) throw new ErrorApp(400, 'un disparador de evento necesita "tabla"');
    if (d.acciones !== undefined && !(Array.isArray(d.acciones) && d.acciones.every((a) => ACCIONES.includes(a)))) {
      throw new ErrorApp(400, 'acciones debe ser una lista de insertar/actualizar');
    }
  }
  if (d.tipo === 'cron' && !(Number.isInteger(d.cada_minutos) && d.cada_minutos >= 1 && d.cada_minutos <= 10080)) {
    throw new ErrorApp(400, 'cada_minutos debe ser un entero entre 1 y 10080');
  }
}

export function crearAutomatizacion(db, { nombre, script, disparador = { tipo: 'manual' } }, { actor = 'api', prompt = null } = {}) {
  if (typeof nombre !== 'string' || !nombre.trim()) throw new ErrorApp(400, 'nombre inválido');
  if (typeof script !== 'string' || !script.trim() || script.length > 50000) throw new ErrorApp(400, 'script inválido (máximo 50 KB)');
  validarDisparador(disparador);
  const id = Number(
    db.prepare('INSERT INTO automatizaciones(nombre, script, disparador) VALUES(?, ?, ?)')
      .run(nombre.slice(0, 120), script, JSON.stringify(disparador)).lastInsertRowid,
  );
  registrar(db, { actor, accion: 'crear_automatizacion', registroId: id, despues: { nombre, disparador }, prompt });
  return { id };
}

export function listarAutomatizaciones(db) {
  return db.prepare('SELECT id, nombre, disparador, activa FROM automatizaciones ORDER BY id').all()
    .map((a) => ({ ...a, disparador: JSON.parse(a.disparador), activa: a.activa === 1 }));
}

// Ejecuta el script en un proceso Python aislado (-I), con tiempo máximo y registro de la ejecución.
export function ejecutarAutomatizacion(db, id, {
  dir,
  url = '',
  token = '',
  evento = null,
  pythonBin = process.env.PYTHON ?? 'python',
  timeoutMs = 30000,
} = {}) {
  const auto = db.prepare('SELECT id, script FROM automatizaciones WHERE id = ?').get(id);
  if (!auto) throw new ErrorApp(404, 'automatización no encontrada');
  const carpeta = join(dir, 'scripts');
  mkdirSync(carpeta, { recursive: true });
  const ruta = join(carpeta, `auto-${id}.py`);
  writeFileSync(ruta, auto.script, 'utf8');

  const entorno = {
    PATH: process.env.PATH ?? '',
    SYSTEMROOT: process.env.SYSTEMROOT ?? '',
    PLATAFORMA_URL: url,
    PLATAFORMA_TOKEN: token,
    PLATAFORMA_EVENTO: evento ? JSON.stringify(evento) : '',
  };
  const inicio = Date.now();
  return new Promise((resolver) => {
    execFile(pythonBin, ['-I', '-X', 'utf8', ruta], { timeout: timeoutMs, env: entorno, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      const duracion = Date.now() - inicio;
      const error = err ? (stderr || err.message).slice(0, 2000) : null;
      const salida = String(stdout).slice(0, 10000);
      db.prepare('INSERT INTO ejecuciones(automatizacion_id, salida, error, duracion_ms) VALUES(?, ?, ?, ?)').run(id, salida, error, duracion);
      resolver({ salida, error, duracion_ms: duracion });
    });
  });
}

// Conecta los disparadores de evento: cada escritura en una tabla lanza las automatizaciones correspondientes.
export function activarDisparadores(db, opciones) {
  eventos.on('cambio', ({ tabla, accion, id }) => {
    const autos = db.prepare('SELECT id, disparador FROM automatizaciones WHERE activa = 1').all();
    for (const a of autos) {
      const d = JSON.parse(a.disparador);
      if (d.tipo !== 'evento' || d.tabla !== tabla) continue;
      if (d.acciones && !d.acciones.includes(accion)) continue;
      ejecutarAutomatizacion(db, a.id, { ...opciones, evento: { tabla, accion, id } }).catch((err) => console.error(err));
    }
  });
}

// Disparadores cron: revisa cada minuto si toca ejecutar alguna automatización.
export function iniciarCron(db, opciones, intervaloMs = 60000) {
  const reloj = setInterval(() => {
    const autos = db.prepare('SELECT id, disparador FROM automatizaciones WHERE activa = 1').all();
    for (const a of autos) {
      const d = JSON.parse(a.disparador);
      if (d.tipo !== 'cron') continue;
      const ult = db.prepare('SELECT cuando FROM ejecuciones WHERE automatizacion_id = ? ORDER BY id DESC LIMIT 1').get(a.id);
      const ultMs = ult ? Date.parse(ult.cuando.replace(' ', 'T') + 'Z') : 0;
      if (Date.now() - ultMs >= d.cada_minutos * 60000) {
        ejecutarAutomatizacion(db, a.id, opciones).catch((err) => console.error(err));
      }
    }
  }, intervaloMs);
  reloj.unref();
  return reloj;
}
