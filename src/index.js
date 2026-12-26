import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { abrirBase } from './db.js';
import { crearServidor } from './server.js';
import { activarDisparadores, iniciarCron } from './automatizaciones.js';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const token = process.env.PLATAFORMA_TOKEN ?? '';

if (token.length < 24) {
  console.error('Define PLATAFORMA_TOKEN en .env (mínimo 24 caracteres). Ver README.md.');
  process.exit(1);
}

const puerto = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? '127.0.0.1';
const url = `http://${host}:${puerto}`;
const dir = join(raiz, 'data');
const db = abrirBase(process.env.PLATAFORMA_DB ?? join(dir, 'plataforma.db'));
const opciones = {
  dir,
  url,
  token,
  canales: {
    config: {
      verifyToken: process.env.WHATSAPP_VERIFY_TOKEN ?? '',
      appSecret: process.env.WHATSAPP_APP_SECRET ?? '',
      token: process.env.WHATSAPP_TOKEN ?? '',
      agente: process.env.WHATSAPP_AGENTE ?? '',
      origenPublico: process.env.PUBLICO_ORIGEN ?? '',
    },
  },
};

activarDisparadores(db, opciones);
iniciarCron(db, opciones);
crearServidor(db, opciones).listen(puerto, host, () => console.log(`Plataforma en ${url}`));
