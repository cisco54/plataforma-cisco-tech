// Interfaz web de la plataforma. Sin dependencias: JavaScript plano que usa la API en /api.
// Todo el texto del servidor se muestra con nodos de texto (nunca innerHTML), para evitar inyección.

const LIMITE = 25;
const SECCIONES = {
  tablas: 'Tablas',
  docs: 'Documentos',
  agentes: 'Agentes',
  automatizaciones: 'Automatizaciones',
  auditoria: 'Auditoría',
};
const estado = { token: localStorage.getItem('plataforma_token') ?? '', tabla: null, esquema: null, desde: 0 };
const $ = (selector) => document.querySelector(selector);

function el(tag, props = {}, ...hijos) {
  const nodo = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') nodo.className = v;
    else if (k.startsWith('on')) nodo.addEventListener(k.slice(2), v);
    else if (k === 'value') nodo.value = v;
    else if (v === true) nodo.setAttribute(k, '');
    else nodo.setAttribute(k, String(v));
  }
  for (const h of hijos.flat()) {
    if (h === null || h === undefined || h === false) continue;
    nodo.append(h instanceof Node ? h : document.createTextNode(String(h)));
  }
  return nodo;
}

const tarjeta = (titulo, ...hijos) => el('section', { class: 'tarjeta' }, el('h2', {}, titulo), hijos);
const fmt = (v) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v ?? ''));

async function api(ruta, { metodo = 'GET', cuerpo } = {}) {
  const r = await fetch(ruta, {
    method: metodo,
    headers: { Authorization: `Bearer ${estado.token}`, 'Content-Type': 'application/json', 'X-Actor': 'interfaz-web' },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  const datos = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(datos.error || `error ${r.status}`);
  return datos;
}

function aviso(texto, ok = false) {
  const a = $('#aviso');
  a.textContent = texto;
  a.className = ok ? 'ok' : 'error';
  if (texto) setTimeout(() => { if (a.textContent === texto) a.textContent = ''; }, 6000);
}

async function intentar(fn, okMsg) {
  try {
    const r = await fn();
    if (okMsg) aviso(okMsg, true);
    return r;
  } catch (err) {
    aviso(err.message);
  }
}

// ---------- Sesión ----------

function pantallaLogin() {
  $('#menu').hidden = true;
  $('#salir').hidden = true;
  const campo = el('input', { id: 'token', type: 'password', placeholder: 'Token (PLATAFORMA_TOKEN)', autocomplete: 'off' });
  const entrar = async () => {
    estado.token = campo.value.trim();
    try {
      await api('/api/tablas');
      localStorage.setItem('plataforma_token', estado.token);
      arrancar();
    } catch {
      estado.token = '';
      aviso('Token no válido');
    }
  };
  campo.addEventListener('keydown', (e) => { if (e.key === 'Enter') entrar(); });
  $('#contenido').replaceChildren(tarjeta('Entrar', campo, el('button', { onclick: entrar }, 'Entrar')));
}

function arrancar() {
  $('#menu').hidden = false;
  $('#salir').hidden = false;
  $('#menu').replaceChildren(
    ...Object.entries(SECCIONES).map(([clave, titulo]) => el('button', { 'data-sec': clave, onclick: () => mostrar(clave) }, titulo)),
  );
  mostrar('tablas');
}

const VISTAS = {};

async function mostrar(seccion) {
  document.querySelectorAll('#menu button').forEach((b) => b.classList.toggle('activo', b.dataset.sec === seccion));
  try {
    $('#contenido').replaceChildren(await VISTAS[seccion]());
  } catch (err) {
    aviso(err.message);
  }
}

// ---------- Tablas ----------

VISTAS.tablas = async () => {
  estado.tabla = null;
  const tablas = await api('/api/tablas');
  const selector = el(
    'select',
    { onchange: (e) => intentar(() => cargarTabla(e.target.value)) },
    el('option', { value: '' }, '— elige una tabla —'),
    tablas.map((t) => el('option', { value: t.slug }, `${t.nombre} (${t.slug})`)),
  );
  return el('div', {}, tarjeta('Tablas', selector), el('div', { id: 'zona-tabla' }), tarjeta('Nueva tabla', formularioTabla()));
};

async function cargarTabla(slug) {
  if (!slug) {
    $('#zona-tabla').replaceChildren();
    return;
  }
  estado.tabla = slug;
  estado.desde = 0;
  estado.esquema = await api(`/api/tablas/${slug}`);
  await pintarRegistros();
}

async function pintarRegistros() {
  const e = estado.esquema;
  const datos = await api(`/api/tablas/${e.slug}/registros?limite=${LIMITE}&desde=${estado.desde}`);
  const cols = e.columnas.map((c) => c.nombre);
  const tabla = el(
    'table',
    {},
    el('thead', {}, el('tr', {}, el('th', {}, 'id'), cols.map((c) => el('th', {}, c)))),
    el(
      'tbody',
      {},
      datos.registros.map((r) =>
        el('tr', { onclick: () => abrirEditor(r) }, el('td', {}, r.id), cols.map((c) => el('td', {}, fmt(r.datos[c])))),
      ),
    ),
  );
  const anterior = el('button', {
    disabled: estado.desde === 0,
    onclick: () => { estado.desde = Math.max(0, estado.desde - LIMITE); intentar(pintarRegistros); },
  }, '← Anterior');
  const siguiente = el('button', {
    disabled: estado.desde + LIMITE >= datos.total,
    onclick: () => { estado.desde += LIMITE; intentar(pintarRegistros); },
  }, 'Siguiente →');
  $('#zona-tabla').replaceChildren(
    tarjeta(`${e.nombre} · ${datos.total} registros`, el('div', { class: 'tabla-scroll' }, tabla), el('div', { class: 'nav' }, anterior, siguiente)),
    el('div', { id: 'editor' }),
    tarjeta('Nuevo registro', formularioRegistro(e)),
  );
}

function abrirEditor(r) {
  const texto = el('textarea', { rows: 8 }, JSON.stringify(r.datos, null, 2));
  const guardar = () => intentar(async () => {
    const datos = JSON.parse(texto.value);
    await api(`/api/tablas/${estado.esquema.slug}/registros/${r.id}`, { metodo: 'PATCH', cuerpo: { datos, prompt: 'Edición desde la interfaz web' } });
    await pintarRegistros();
  }, 'Registro actualizado');
  $('#editor').replaceChildren(
    tarjeta(
      `Editar registro #${r.id} (JSON)`,
      texto,
      el('div', { class: 'nav' }, el('button', { onclick: guardar }, 'Guardar'), el('button', { onclick: () => $('#editor').replaceChildren() }, 'Cancelar')),
    ),
  );
}

function campoPara(c) {
  if (c.tipo === 'booleano') {
    return el('select', {}, el('option', { value: '' }, '—'), el('option', { value: 'true' }, 'sí'), el('option', { value: 'false' }, 'no'));
  }
  if (c.tipo === 'json') return el('textarea', { rows: 2, placeholder: 'JSON' });
  const tipo = c.tipo === 'numero' || c.tipo === 'relacion' ? 'number' : c.tipo === 'fecha' ? 'datetime-local' : 'text';
  return el('input', { type: tipo });
}

function valorDe(c, input) {
  const v = input.value;
  if (v === '') return undefined;
  if (c.tipo === 'booleano') return v === 'true';
  if (c.tipo === 'numero' || c.tipo === 'relacion') return Number(v);
  if (c.tipo === 'json') return JSON.parse(v);
  return v;
}

function formularioRegistro(e) {
  const campos = e.columnas.map((c) => ({ c, input: campoPara(c) }));
  const crear = () => intentar(async () => {
    const datos = {};
    for (const { c, input } of campos) {
      const v = valorDe(c, input);
      if (v !== undefined) datos[c.nombre] = v;
    }
    await api(`/api/tablas/${e.slug}/registros`, { metodo: 'POST', cuerpo: { datos, prompt: 'Alta desde la interfaz web' } });
    await pintarRegistros();
  }, 'Registro creado');
  return el(
    'div',
    {},
    campos.map(({ c, input }) => el('label', {}, `${c.nombre} (${c.tipo}${c.requerida ? ', obligatorio' : ''})`, input)),
    el('button', { onclick: crear }, 'Crear registro'),
  );
}

function formularioTabla() {
  const slug = el('input', { placeholder: 'slug (ej. pedidos)' });
  const nombre = el('input', { placeholder: 'Nombre visible (opcional)' });
  const columnas = el('textarea', {
    rows: 5,
    placeholder: 'Una columna por línea: nombre:tipo[:requerida][:tabla_referencia]\nEjemplo:\nnombre:texto:requerida\ncliente:relacion:requerida:clientes',
  });
  const crear = () => intentar(async () => {
    const lista = columnas.value
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((linea) => {
        const [nom, tipo, req, ref] = linea.split(':').map((s) => s.trim());
        return { nombre: nom, tipo, requerida: req === 'requerida', ...(ref ? { referencia: ref } : {}) };
      });
    await api('/api/tablas', {
      metodo: 'POST',
      cuerpo: { slug: slug.value.trim(), nombre: nombre.value.trim() || slug.value.trim(), columnas: lista, prompt: 'Tabla creada desde la interfaz web' },
    });
    await mostrar('tablas');
  }, 'Tabla creada');
  return el('div', {}, slug, nombre, columnas, el('button', { onclick: crear }, 'Crear tabla'));
}

// ---------- Documentos ----------

VISTAS.docs = async () => {
  const q = el('input', { placeholder: 'Buscar en documentos' });
  const resultados = el('div', {});
  const buscar = () => intentar(async () => {
    const lista = await api(`/api/docs/buscar?q=${encodeURIComponent(q.value)}`);
    resultados.replaceChildren(
      ...(lista.length
        ? lista.map((d) => el('article', { class: 'doc' }, el('h3', {}, d.titulo), el('p', {}, d.extracto)))
        : [el('p', {}, 'Sin resultados')]),
    );
  });
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') buscar(); });
  const titulo = el('input', { placeholder: 'Título' });
  const contenido = el('textarea', { rows: 6, placeholder: 'Contenido' });
  const guardar = () => intentar(async () => {
    await api('/api/docs/documentos', {
      metodo: 'POST',
      cuerpo: { titulo: titulo.value, contenido: contenido.value, prompt: 'Documento creado desde la interfaz web' },
    });
    titulo.value = '';
    contenido.value = '';
  }, 'Documento guardado');
  return el(
    'div',
    {},
    tarjeta('Buscar', el('div', { class: 'nav' }, q, el('button', { onclick: buscar }, 'Buscar')), resultados),
    tarjeta('Nuevo documento', titulo, contenido, el('button', { onclick: guardar }, 'Guardar documento')),
  );
};

// ---------- Agentes ----------

VISTAS.agentes = async () => {
  const agentes = await api('/api/agentes');
  const selector = el('select', {}, agentes.map((a) => el('option', { value: a.slug }, `${a.nombre} (${a.slug})`)));
  const mensaje = el('textarea', { rows: 3, placeholder: 'Escribe un mensaje para el agente' });
  const salida = el('div', { class: 'respuesta' }, agentes.length ? '' : 'Aún no hay agentes. Créalo abajo.');
  const enviar = async () => {
    salida.textContent = 'Pensando…';
    try {
      const r = await api(`/api/agentes/${selector.value}/mensaje`, { metodo: 'POST', cuerpo: { mensaje: mensaje.value } });
      salida.replaceChildren(
        el('p', {}, r.respuesta || '(sin respuesta)'),
        el('small', {}, r.herramientas_usadas.length ? `Herramientas: ${r.herramientas_usadas.join(', ')}` : 'Sin herramientas'),
      );
    } catch (err) {
      salida.textContent = err.message;
    }
  };
  const aSlug = el('input', { placeholder: 'slug (ej. soporte)' });
  const aNombre = el('input', { placeholder: 'Nombre' });
  const aInstr = el('textarea', { rows: 3, placeholder: 'Instrucciones del agente' });
  const aPerm = el('textarea', { rows: 2 }, '{"clientes":"leer"}');
  const crear = () => intentar(async () => {
    await api('/api/agentes', {
      metodo: 'POST',
      cuerpo: {
        slug: aSlug.value.trim(),
        nombre: aNombre.value.trim(),
        instrucciones: aInstr.value,
        permisos: JSON.parse(aPerm.value || '{}'),
        prompt: 'Agente creado desde la interfaz web',
      },
    });
    await mostrar('agentes');
  }, 'Agente creado');
  return el(
    'div',
    {},
    tarjeta('Hablar con un agente', selector, mensaje, el('button', { onclick: enviar }, 'Enviar'), salida),
    tarjeta('Nuevo agente', aSlug, aNombre, aInstr, el('label', {}, 'permisos (JSON por tabla: ninguno, leer o leer_escribir)'), aPerm, el('button', { onclick: crear }, 'Crear agente')),
  );
};

// ---------- Automatizaciones ----------

VISTAS.automatizaciones = async () => {
  const lista = await api('/api/automatizaciones');
  const tarjetas = lista.length
    ? lista.map((a) => {
        const salida = el('pre', {});
        const ejecutar = () => intentar(async () => {
          const r = await api(`/api/automatizaciones/${a.id}/ejecutar`, { metodo: 'POST' });
          salida.textContent = r.error ? `Error:\n${r.error}` : r.salida || '(sin salida)';
        });
        return el('article', { class: 'doc' }, el('h3', {}, `${a.nombre} · disparador: ${a.disparador.tipo}`), el('button', { onclick: ejecutar }, 'Ejecutar ahora'), salida);
      })
    : [el('p', {}, 'Aún no hay automatizaciones.')];
  const nombre = el('input', { placeholder: 'Nombre' });
  const script = el('textarea', { rows: 6 }, 'print("hola desde la plataforma")');
  const disparador = el('textarea', { rows: 2 }, '{"tipo":"manual"}');
  const crear = () => intentar(async () => {
    await api('/api/automatizaciones', {
      metodo: 'POST',
      cuerpo: { nombre: nombre.value.trim(), script: script.value, disparador: JSON.parse(disparador.value), prompt: 'Automatización creada desde la interfaz web' },
    });
    await mostrar('automatizaciones');
  }, 'Automatización creada');
  return el(
    'div',
    {},
    tarjeta('Automatizaciones', ...tarjetas),
    tarjeta(
      'Nueva automatización (Python)',
      nombre,
      el('label', {}, 'script'), script,
      el('label', {}, 'disparador (JSON): manual, evento {"tipo":"evento","tabla":"…"} o cron {"tipo":"cron","cada_minutos":15}'), disparador,
      el('button', { onclick: crear }, 'Crear automatización'),
    ),
  );
};

// ---------- Auditoría ----------

VISTAS.auditoria = async () => {
  const filas = await api('/api/auditoria?limite=100');
  const cabeceras = ['Cuándo', 'Actor', 'Acción', 'Tabla', 'Registro', 'Prompt'];
  return tarjeta(
    'Auditoría (últimos 100 cambios)',
    el(
      'div',
      { class: 'tabla-scroll' },
      el(
        'table',
        {},
        el('thead', {}, el('tr', {}, cabeceras.map((t) => el('th', {}, t)))),
        el('tbody', {}, filas.map((f) => el('tr', {},
          el('td', {}, f.cuando), el('td', {}, f.actor), el('td', {}, f.accion),
          el('td', {}, f.tabla_slug), el('td', {}, f.registro_id), el('td', {}, f.prompt)))),
      ),
    ),
  );
};

// ---------- Arranque ----------

$('#salir').addEventListener('click', () => {
  localStorage.removeItem('plataforma_token');
  estado.token = '';
  pantallaLogin();
});

(async () => {
  if (estado.token) {
    try {
      await api('/api/tablas');
      arrancar();
      return;
    } catch {
      // token guardado no válido: pedir de nuevo
    }
  }
  pantallaLogin();
})();
