import { ErrorApp, esSlug, registrar } from './tablas.js';

export function guardarVista(db, { slug, titulo, html }, { actor = 'api', prompt = null } = {}) {
  if (!esSlug(slug)) throw new ErrorApp(400, 'slug de vista inválido');
  if (typeof titulo !== 'string' || !titulo.trim()) throw new ErrorApp(400, 'titulo inválido');
  if (typeof html !== 'string' || html.length === 0 || html.length > 200000) throw new ErrorApp(400, 'html inválido (máximo 200 KB)');
  const existia = !!db.prepare('SELECT 1 FROM vistas WHERE slug = ?').get(slug);
  db.prepare(
    'INSERT INTO vistas(slug, titulo, html) VALUES(?, ?, ?) ON CONFLICT(slug) DO UPDATE SET titulo = excluded.titulo, html = excluded.html',
  ).run(slug, titulo.slice(0, 200), html);
  registrar(db, { actor, accion: existia ? 'actualizar_vista' : 'crear_vista', despues: { slug, titulo }, prompt });
  return { slug, titulo };
}

export function obtenerVista(db, slug) {
  const v = db.prepare('SELECT slug, titulo, html FROM vistas WHERE slug = ?').get(slug);
  if (!v) throw new ErrorApp(404, 'vista no encontrada');
  return v;
}

export function listarVistas(db) {
  return db.prepare('SELECT slug, titulo FROM vistas ORDER BY slug').all();
}
