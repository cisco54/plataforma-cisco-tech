import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import {
  ErrorApp,
  crearTabla,
  agregarColumna,
  listarTablas,
  obtenerEsquema,
  listarRegistros,
  obtenerRegistro,
  insertarRegistros,
  actualizarRegistro,
  listarAuditoria,
} from './tablas.js';
import { crearCarpeta, crearDocumento, actualizarDocumento, leerDocumento, buscarDocumentos } from './docs.js';
import { crearAgente, ejecutarAgente, listarAgentes } from './agentes.js';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crearAutomatizacion, listarAutomatizaciones, ejecutarAutomatizacion } from './automatizaciones.js';
import { guardarVista, obtenerVista, listarVistas } from './vistas.js';
import { manejarCanales, responderMovil } from './canales.js';

const MAX_CUERPO = 1_000_000;
const PUBLICO = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const ESTATICOS = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
};
const CSP_APP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:";
const CSP_VISTA ="default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'";

function enviar(res, estado, cuerpo, tipo = 'application/json; charset=utf-8', extra = {}) {
  const esJson = tipo.startsWith('application/json');
  res.writeHead(estado, { 'content-type': tipo, 'x-content-type-options': 'nosniff', ...extra });
  res.end(esJson ? JSON.stringify(cuerpo) : cuerpo);
}

function autorizado(req, token) {
  const cab = req.headers.authorization ?? '';
  if (!cab.startsWith('Bearer ')) return false;
  const a = Buffer.from(cab.slice(7));
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

function leerCuerpo(req) {
  return new Promise((resolver, rechazar) => {
    let total = 0;
    const trozos = [];
    req.on('data', (t) => {
      total += t.length;
      if (total > MAX_CUERPO) {
        rechazar(new ErrorApp(413, 'cuerpo demasiado grande'));
        req.destroy();
      } else {
        trozos.push(t);
      }
    });
    req.on('end', () => {
      if (trozos.length === 0) return resolver({});
      try {
        const v = JSON.parse(Buffer.concat(trozos).toString('utf8'));
        if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('no es objeto');
        resolver(v);
      } catch {
        rechazar(new ErrorApp(400, 'JSON inválido: se esperaba un objeto'));
      }
    });
    req.on('error', rechazar);
  });
}

// [método, patrón de ruta, manejador]. El manejador devuelve el cuerpo, o { estado, cuerpo }.
const RUTAS = [
  ['GET', /^\/api\/tablas$/, ({ db }) => listarTablas(db)],
  ['POST', /^\/api\/tablas$/, ({ db, cuerpo, actor, prompt }) => ({ estado: 201, cuerpo: crearTabla(db, cuerpo, { actor, prompt }) })],
  ['GET', /^\/api\/tablas\/([a-z0-9_]+)$/, ({ db, p }) => obtenerEsquema(db, p[0])],
  ['POST', /^\/api\/tablas\/([a-z0-9_]+)\/columnas$/, ({ db, p, cuerpo, actor, prompt }) => ({ estado: 201, cuerpo: agregarColumna(db, p[0], cuerpo, { actor, prompt }) })],
  ['GET', /^\/api\/tablas\/([a-z0-9_]+)\/registros$/, ({ db, p, query }) => {
    const { limite, desde, ...filtros } = Object.fromEntries(query);
    return listarRegistros(db, p[0], { limite, desde, filtros });
  }],
  ['POST', /^\/api\/tablas\/([a-z0-9_]+)\/registros$/, ({ db, p, cuerpo, actor, prompt }) => ({
    estado: 201,
    cuerpo: { ids: insertarRegistros(db, p[0], cuerpo.items ?? [cuerpo.datos], { actor, prompt }) },
  })],
  ['GET', /^\/api\/tablas\/([a-z0-9_]+)\/registros\/(\d+)$/, ({ db, p }) => obtenerRegistro(db, p[0], Number(p[1]))],
  ['PATCH', /^\/api\/tablas\/([a-z0-9_]+)\/registros\/(\d+)$/, ({ db, p, cuerpo, actor, prompt }) =>
    actualizarRegistro(db, p[0], Number(p[1]), cuerpo.datos, { actor, prompt })],
  ['GET', /^\/api\/auditoria$/, ({ db, query }) => listarAuditoria(db, query.get('limite'))],
  ['POST', /^\/api\/docs\/carpetas$/, ({ db, cuerpo }) => ({ estado: 201, cuerpo: crearCarpeta(db, cuerpo) })],
  ['POST', /^\/api\/docs\/documentos$/, ({ db, cuerpo, actor, prompt }) => ({ estado: 201, cuerpo: crearDocumento(db, cuerpo, { actor, prompt }) })],
  ['GET', /^\/api\/docs\/documentos\/(\d+)$/, ({ db, p }) => leerDocumento(db, Number(p[0]))],
  ['PATCH', /^\/api\/docs\/documentos\/(\d+)$/, ({ db, p, cuerpo, actor, prompt }) =>
    actualizarDocumento(db, Number(p[0]), cuerpo, { actor, prompt })],
  ['GET', /^\/api\/docs\/buscar$/, ({ db, query }) => buscarDocumentos(db, query.get('q') ?? '')],
  ['GET', /^\/api\/agentes$/, ({ db }) => listarAgentes(db)],
  ['POST', /^\/api\/canales\/movil$/, ({ db, cuerpo, opciones }) => responderMovil(db, cuerpo, { llamar: opciones.canales?.llamar })],
  ['POST', /^\/api\/agentes$/,({ db, cuerpo, actor, prompt }) => ({ estado: 201, cuerpo: crearAgente(db, cuerpo, { actor, prompt }) })],
  ['POST', /^\/api\/agentes\/([a-z0-9_]+)\/mensaje$/, ({ db, p, cuerpo }) => ejecutarAgente(db, p[0], cuerpo.mensaje)],
  ['POST', /^\/api\/automatizaciones$/, ({ db, cuerpo, actor, prompt }) => ({ estado: 201, cuerpo: crearAutomatizacion(db, cuerpo, { actor, prompt }) })],
  ['GET', /^\/api\/automatizaciones$/, ({ db }) => listarAutomatizaciones(db)],
  ['POST', /^\/api\/automatizaciones\/(\d+)\/ejecutar$/, ({ db, p, opciones }) => ejecutarAutomatizacion(db, Number(p[0]), opciones)],
  ['GET', /^\/api\/vistas$/, ({ db }) => listarVistas(db)],
  ['POST', /^\/api\/vistas$/, ({ db, cuerpo, actor, prompt }) => ({ estado: 201, cuerpo: guardarVista(db, cuerpo, { actor, prompt }) })],
];

async function despachar(ctx) {
  for (const [metodo, patron, manejador] of RUTAS) {
    if (metodo !== ctx.metodo) continue;
    const m = patron.exec(ctx.ruta);
    if (!m) continue;
    const r = await manejador({ ...ctx, p: m.slice(1) });
    if (r && typeof r.estado === 'number' && 'cuerpo' in r) return r;
    return { estado: 200, cuerpo: r };
  }
  throw new ErrorApp(404, 'ruta no encontrada');
}

export function crearServidor(db, opciones) {
  const { token } = opciones;
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const ruta = url.pathname;

      if (req.method === 'GET' && ruta === '/salud') return enviar(res, 200, { ok: true });

      if (await manejarCanales(req, res, { db, canales: opciones.canales })) return;

      const estatico = ESTATICOS[ruta];
      if (req.method === 'GET' && estatico) {
        const texto = await readFile(join(PUBLICO, estatico[0]), 'utf8');
        return enviar(res, 200, texto, estatico[1], { 'content-security-policy': CSP_APP });
      }

      const vista = /^\/vistas\/([a-z][a-z0-9_]{1,40})$/.exec(ruta);
      if (req.method === 'GET' && vista) {
        const { html } = obtenerVista(db, vista[1]);
        return enviar(res, 200, html, 'text/html; charset=utf-8', { 'content-security-policy': CSP_VISTA });
      }

      if (!ruta.startsWith('/api/')) throw new ErrorApp(404, 'no encontrado');
      if (!autorizado(req, token)) throw new ErrorApp(401, 'no autorizado');

      const cuerpo = req.method === 'GET' ? {} : await leerCuerpo(req);
      const actor = String(req.headers['x-actor'] ?? 'api').slice(0, 64);
      const prompt = typeof cuerpo.prompt === 'string' ? cuerpo.prompt.slice(0, 2000) : null;
      const r = await despachar({ db, metodo: req.method, ruta, query: url.searchParams, cuerpo, actor, prompt, opciones });
      enviar(res, r.estado, r.cuerpo);
    } catch (err) {
      const estado = err instanceof ErrorApp ? err.estado : 500;
      if (estado === 500) console.error(err);
      enviar(res, estado, { error: err instanceof ErrorApp ? err.message : 'error interno' });
    }
  });
}
