import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const ESQUEMA = `
CREATE TABLE IF NOT EXISTS tablas (
  slug TEXT PRIMARY KEY,
  nombre TEXT NOT NULL,
  creada TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS columnas (
  tabla_slug TEXT NOT NULL REFERENCES tablas(slug) ON DELETE CASCADE,
  nombre TEXT NOT NULL,
  tipo TEXT NOT NULL,
  requerida INTEGER NOT NULL DEFAULT 0,
  referencia TEXT,
  PRIMARY KEY (tabla_slug, nombre)
);
CREATE TABLE IF NOT EXISTS registros (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tabla_slug TEXT NOT NULL REFERENCES tablas(slug),
  datos TEXT NOT NULL DEFAULT '{}',
  creado TEXT NOT NULL DEFAULT (datetime('now')),
  actualizado TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_registros_tabla ON registros(tabla_slug);
CREATE TABLE IF NOT EXISTS auditoria (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cuando TEXT NOT NULL DEFAULT (datetime('now')),
  actor TEXT,
  accion TEXT NOT NULL,
  tabla_slug TEXT,
  registro_id INTEGER,
  antes TEXT,
  despues TEXT,
  prompt TEXT
);
CREATE TABLE IF NOT EXISTS docs_carpetas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  padre_id INTEGER REFERENCES docs_carpetas(id)
);
CREATE TABLE IF NOT EXISTS docs_documentos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  carpeta_id INTEGER REFERENCES docs_carpetas(id),
  titulo TEXT NOT NULL,
  contenido TEXT NOT NULL DEFAULT '',
  actualizado TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS agentes (
  slug TEXT PRIMARY KEY,
  nombre TEXT NOT NULL,
  instrucciones TEXT NOT NULL DEFAULT '',
  permisos TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS automatizaciones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  script TEXT NOT NULL,
  disparador TEXT NOT NULL DEFAULT '{"tipo":"manual"}',
  activa INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS ejecuciones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  automatizacion_id INTEGER NOT NULL REFERENCES automatizaciones(id),
  cuando TEXT NOT NULL DEFAULT (datetime('now')),
  salida TEXT,
  error TEXT,
  duracion_ms INTEGER
);
CREATE TABLE IF NOT EXISTS conversaciones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  canal TEXT NOT NULL,
  contacto TEXT NOT NULL,
  agente_slug TEXT NOT NULL,
  mensajes TEXT NOT NULL DEFAULT '[]',
  en_humano INTEGER NOT NULL DEFAULT 0,
  actualizado TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (canal, contacto, agente_slug)
);
CREATE TABLE IF NOT EXISTS vistas (
  slug TEXT PRIMARY KEY,
  titulo TEXT NOT NULL,
  html TEXT NOT NULL
);
`;

// ruta: archivo .db o ':memory:' (pruebas)
export function abrirBase(ruta) {
  if (ruta !== ':memory:') mkdirSync(dirname(ruta), { recursive: true });
  const db = new DatabaseSync(ruta);
  db.exec('PRAGMA foreign_keys = ON;');
  if (ruta !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(ESQUEMA);
  return db;
}
