import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { abrirBase } from '../src/db.js';
import {
  ErrorApp,
  crearTabla,
  insertarRegistros,
  actualizarRegistro,
  listarRegistros,
  listarAuditoria,
} from '../src/tablas.js';
import { crearDocumento, buscarDocumentos } from '../src/docs.js';
import { crearAgente, ejecutarAgente } from '../src/agentes.js';

import { crearAutomatizacion, ejecutarAutomatizacion } from '../src/automatizaciones.js';
import { crearServidor } from '../src/server.js';

const TOKEN = 'token-de-prueba-de-mas-de-24-caracteres';
const nuevaBase = () => abrirBase(':memory:');
const nuevoDir = () => mkdtempSync(join(tmpdir(), 'plataforma-'));

test('tablas: validan tipos, obligatorios y desconocidos; filtran', () => {
  const db = nuevaBase();
  crearTabla(db, {
    slug: 'clientes',
    columnas: [
      { nombre: 'nombre', tipo: 'texto', requerida: true },
      { nombre: 'plan', tipo: 'lista' },
      { nombre: 'activo', tipo: 'booleano' },
    ],
  }, { prompt: 'crear clientes' });

  insertarRegistros(db, 'clientes', [
    { nombre: 'Ana', plan: 'pro', activo: true },
    { nombre: 'Luis', plan: 'basico', activo: false },
  ], { actor: 'francisco', prompt: 'carga inicial' });

  assert.throws(() => insertarRegistros(db, 'clientes', [{ nombre: 5 }]), ErrorApp);
  assert.throws(() => insertarRegistros(db, 'clientes', [{ plan: 'pro' }]), /obligatorio/);
  assert.throws(() => insertarRegistros(db, 'clientes', [{ nombre: 'X', otra: 1 }]), /desconocida/);

  const pro = listarRegistros(db, 'clientes', { filtros: { plan: 'pro' } });
  assert.equal(pro.total, 1);
  assert.equal(pro.registros[0].datos.nombre, 'Ana');
});

test('tablas: relación exige un registro existente', () => {
  const db = nuevaBase();
  crearTabla(db, { slug: 'clientes', columnas: [{ nombre: 'nombre', tipo: 'texto' }] });
  crearTabla(db, { slug: 'pedidos', columnas: [{ nombre: 'cliente', tipo: 'relacion', referencia: 'clientes' }] });
  const [cliente] = insertarRegistros(db, 'clientes', [{ nombre: 'Ana' }]);
  insertarRegistros(db, 'pedidos', [{ cliente }]);
  assert.throws(() => insertarRegistros(db, 'pedidos', [{ cliente: 999 }]), /inexistente/);
});

test('auditoría: registra quién cambió qué y con qué prompt; no hay borrado', () => {
  const db = nuevaBase();
  crearTabla(db, { slug: 'tickets', columnas: [{ nombre: 'estado', tipo: 'lista' }] });
  const [id] = insertarRegistros(db, 'tickets', [{ estado: 'abierto' }]);
  actualizarRegistro(db, 'tickets', id, { estado: 'archivado' }, { actor: 'agente:soporte', prompt: 'cerrar ticket' });
  const [ultimo] = listarAuditoria(db, 1);
  assert.equal(ultimo.accion, 'actualizar');
  assert.equal(ultimo.actor, 'agente:soporte');
  assert.equal(ultimo.prompt, 'cerrar ticket');
  assert.equal(ultimo.antes.estado, 'abierto');
  assert.equal(ultimo.despues.estado, 'archivado');
  assert.equal(listarAuditoria(db, 10).length, 3, 'crear tabla, insertar y actualizar');
});

test('docs: crear y buscar, escapando comodines', () => {
  const db = nuevaBase();
  crearDocumento(db, { titulo: 'Política de reembolsos', contenido: 'Reembolso en 5 días hábiles' }, { actor: 'api' });
  assert.equal(buscarDocumentos(db, 'reembolso').length, 1);
  assert.equal(buscarDocumentos(db, '%').length, 0);
});

test('agentes: ejecutan herramientas y respetan permisos', async () => {
  const db = nuevaBase();
  crearTabla(db, { slug: 'clientes', columnas: [{ nombre: 'nombre', tipo: 'texto', requerida: true }] });
  crearAgente(db, { slug: 'lector', nombre: 'Lector', permisos: { clientes: 'leer' } });
  crearAgente(db, { slug: 'vendedor', nombre: 'Vendedor', permisos: { clientes: 'leer_escribir' } });

  const guion = (nombre, entrada) => {
    let n = 0;
    return async () => (n++ === 0
      ? { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: nombre, input: entrada }] }
      : { stop_reason: 'end_turn', content: [{ type: 'text', text: 'listo' }] });
  };

  const r1 = await ejecutarAgente(db, 'vendedor', 'alta de Ana', {
    llamar: guion('insertar_registro', { tabla: 'clientes', datos: { nombre: 'Ana' } }),
  });
  assert.equal(r1.respuesta, 'listo');
  assert.equal(listarRegistros(db, 'clientes').total, 1);

  const llamadas = [];
  const r2 = await ejecutarAgente(db, 'lector', 'alta de Luis', {
    llamar: async (cuerpo) => {
      llamadas.push(cuerpo);
      return llamadas.length === 1
        ? { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't2', name: 'insertar_registro', input: { tabla: 'clientes', datos: { nombre: 'Luis' } } }] }
        : { stop_reason: 'end_turn', content: [{ type: 'text', text: 'no pude' }] };
    },
  });
  assert.equal(r2.respuesta, 'no pude');
  assert.equal(listarRegistros(db, 'clientes').total, 1, 'el lector no debe poder insertar');
  // En la segunda llamada, el penúltimo mensaje es el resultado de la herramienta (el último es la respuesta final).
  const resultado = llamadas[1].messages.at(-2).content[0];
  assert.equal(resultado.is_error, true);
});

test('automatizaciones: ejecutan Python aislado y dejan registro', async () => {
  const db = nuevaBase();
  const { id } = crearAutomatizacion(db, { nombre: 'saludo', script: 'print("hola desde python")' });
  const r = await ejecutarAutomatizacion(db, id, { dir: nuevoDir(), url: '', token: TOKEN, pythonBin: process.env.PYTHON ?? 'python' });
  assert.equal(r.error, null);
  assert.match(r.salida, /hola desde python/);
});

test('web: sirve la página, su script y lista agentes con token', async () => {
  const db = nuevaBase();
  crearAgente(db, { slug: 'soporte', nombre: 'Soporte', permisos: {} });
  const srv = crearServidor(db, { token: TOKEN, dir: nuevoDir(), url: '', pythonBin: process.env.PYTHON ?? 'python' });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const pagina = await fetch(`${base}/`);
    assert.equal(pagina.status, 200);
    assert.match(pagina.headers.get('content-type'), /text\/html/);
    assert.match(await pagina.text(), /Plataforma Cisco Tech/);

    const script = await fetch(`${base}/app.js`);
    assert.equal(script.status, 200);
    assert.match(await script.text(), /pantallaLogin/);

    const sinToken = await fetch(`${base}/api/agentes`);
    assert.equal(sinToken.status, 401);

    const agentes = await (await fetch(`${base}/api/agentes`, { headers: { authorization: `Bearer ${TOKEN}` } })).json();
    assert.deepEqual(agentes, [{ slug: 'soporte', nombre: 'Soporte' }]);
  } finally {
    srv.close();
  }
});

test('servidor: exige token, valida rutas y no expone borrado', async () => {
  const db = nuevaBase();
  const srv = crearServidor(db, { token: TOKEN, dir: nuevoDir(), url: '', pythonBin: process.env.PYTHON ?? 'python' });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const auth = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
  try {
    assert.equal((await fetch(`${base}/api/tablas`)).status, 401);
    assert.equal((await fetch(`${base}/salud`)).status, 200);

    const alta = await fetch(`${base}/api/tablas`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ slug: 'productos', columnas: [{ nombre: 'sku', tipo: 'texto' }], prompt: 'crear productos' }),
    });
    assert.equal(alta.status, 201);

    const lista = await (await fetch(`${base}/api/tablas`, { headers: auth })).json();
    assert.equal(lista.length, 1);

    const borrar = await fetch(`${base}/api/tablas/productos/registros/1`, { method: 'DELETE', headers: auth });
    assert.equal(borrar.status, 404);
  } finally {
    srv.close();
  }
});
