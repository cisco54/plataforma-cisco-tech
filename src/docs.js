import { ErrorApp, registrar } from './tablas.js';

const texto = (valor, max, nombre) => {
  if (typeof valor !== 'string' || valor.trim() === '' || valor.length > max) {
    throw new ErrorApp(400, `${nombre} inválido`);
  }
  return valor;
};

const carpetaExiste = (db, id) => id === null || !!db.prepare('SELECT 1 FROM docs_carpetas WHERE id = ?').get(id);

export function crearCarpeta(db, { nombre, padre_id = null }) {
  texto(nombre, 200, 'nombre');
  if (!carpetaExiste(db, padre_id)) throw new ErrorApp(400, 'la carpeta padre no existe');
  const id = Number(db.prepare('INSERT INTO docs_carpetas(nombre, padre_id) VALUES(?, ?)').run(nombre, padre_id).lastInsertRowid);
  return { id };
}

export function leerDocumento(db, id) {
  const d = db.prepare('SELECT id, carpeta_id, titulo, contenido, actualizado FROM docs_documentos WHERE id = ?').get(id);
  if (!d) throw new ErrorApp(404, 'documento no encontrado');
  return d;
}

export function crearDocumento(db, { carpeta_id = null, titulo, contenido = '' }, { actor = 'api', prompt = null } = {}) {
  texto(titulo, 300, 'titulo');
  if (typeof contenido !== 'string' || contenido.length > 200000) throw new ErrorApp(400, 'contenido inválido');
  if (!carpetaExiste(db, carpeta_id)) throw new ErrorApp(400, 'la carpeta no existe');
  const id = Number(
    db.prepare('INSERT INTO docs_documentos(carpeta_id, titulo, contenido) VALUES(?, ?, ?)').run(carpeta_id, titulo, contenido).lastInsertRowid,
  );
  registrar(db, { actor, accion: 'crear_documento', registroId: id, despues: { titulo, carpeta_id }, prompt });
  return leerDocumento(db, id);
}

export function actualizarDocumento(db, id, cambios, { actor = 'api', prompt = null } = {}) {
  const actual = leerDocumento(db, id);
  const titulo = cambios.titulo ?? actual.titulo;
  const contenido = cambios.contenido ?? actual.contenido;
  const carpeta = cambios.carpeta_id === undefined ? actual.carpeta_id : cambios.carpeta_id;
  texto(titulo, 300, 'titulo');
  if (typeof contenido !== 'string' || contenido.length > 200000) throw new ErrorApp(400, 'contenido inválido');
  if (!carpetaExiste(db, carpeta)) throw new ErrorApp(400, 'la carpeta no existe');
  db.prepare("UPDATE docs_documentos SET titulo = ?, contenido = ?, carpeta_id = ?, actualizado = datetime('now') WHERE id = ?")
    .run(titulo, contenido, carpeta, id);
  registrar(db, {
    actor,
    accion: 'actualizar_documento',
    registroId: id,
    antes: { titulo: actual.titulo, carpeta_id: actual.carpeta_id },
    despues: { titulo, carpeta_id: carpeta },
    prompt,
  });
  return leerDocumento(db, id);
}

export function buscarDocumentos(db, termino, limite = 20) {
  const t = texto(termino, 200, 'texto').replace(/[\\%_]/g, (c) => '\\' + c);
  const lim = Math.min(Math.max(Number(limite) || 20, 1), 100);
  return db
    .prepare(
      "SELECT id, titulo, substr(contenido, 1, 300) AS extracto FROM docs_documentos WHERE titulo LIKE ? ESCAPE '\\' OR contenido LIKE ? ESCAPE '\\' ORDER BY id LIMIT ?",
    )
    .all(`%${t}%`, `%${t}%`, lim);
}
