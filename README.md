# Plataforma propia (alternativa independiente a Satia)

Tablas de negocio, Satia Docs, agentes con herramientas, automatizaciones y vistas, en un solo proceso Node.js con SQLite. No depende de la API de Satia.

Especificación completa: [../ESPECIFICACION.md](../ESPECIFICACION.md)

## Instalación (Windows, PowerShell)

Requisitos: Node.js 22.13 o superior, Python 3.10 o superior.

```powershell
cd "E:\claucode octubre\agente de ia cisco tech\plataforma"
node --version
copy .env.ejemplo .env
```

Edita `.env` y pon un token propio de al menos 24 caracteres. Para generar uno:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Si quieres los agentes, añade también `ANTHROPIC_API_KEY` en `.env`.

Ejecuta las pruebas y arranca el servidor:

```powershell
npm test
npm start
```

Por defecto escucha en `http://127.0.0.1:8787`. Comprueba que responde:

```powershell
Invoke-RestMethod http://127.0.0.1:8787/salud
```

## Uso básico

Todas las rutas `/api/*` requieren `Authorization: Bearer <PLATAFORMA_TOKEN>`. Las escrituras aceptan `prompt` en el cuerpo y `X-Actor` en la cabecera; ambos quedan en la auditoría.

```powershell
$h = @{ Authorization = "Bearer TU_TOKEN"; "Content-Type" = "application/json" }

# Crear una tabla
Invoke-RestMethod -Method Post http://127.0.0.1:8787/api/tablas -Headers $h -Body '{"slug":"clientes","columnas":[{"nombre":"nombre","tipo":"texto","requerida":true},{"nombre":"plan","tipo":"lista"}],"prompt":"crear clientes"}'

# Insertar (hasta 50 por llamada, en "items")
Invoke-RestMethod -Method Post http://127.0.0.1:8787/api/tablas/clientes/registros -Headers $h -Body '{"datos":{"nombre":"Ana","plan":"pro"},"prompt":"alta de Ana"}'

# Consultar con filtro
Invoke-RestMethod "http://127.0.0.1:8787/api/tablas/clientes/registros?plan=pro" -Headers $h

# Auditoría
Invoke-RestMethod "http://127.0.0.1:8787/api/auditoria?limite=20" -Headers $h
```

### Endpoints

| Método | Ruta | Para qué |
|---|---|---|
| GET | `/salud` | Comprobar que el servicio responde (sin token) |
| GET/POST | `/api/tablas` | Listar o crear tablas |
| GET | `/api/tablas/:slug` | Esquema de una tabla |
| POST | `/api/tablas/:slug/columnas` | Añadir columna |
| GET/POST | `/api/tablas/:slug/registros` | Consultar (`?campo=valor`, `limite`, `desde`) o insertar |
| GET/PATCH | `/api/tablas/:slug/registros/:id` | Leer o actualizar un registro |
| GET | `/api/auditoria` | Historial de cambios |
| POST | `/api/docs/carpetas` | Crear carpeta de documentos |
| POST | `/api/docs/documentos` | Crear documento |
| GET/PATCH | `/api/docs/documentos/:id` | Leer o editar documento |
| GET | `/api/docs/buscar?q=` | Buscar en documentos |
| POST | `/api/agentes` | Crear agente con permisos por tabla |
| POST | `/api/agentes/:slug/mensaje` | Conversar con el agente (usa la API de Claude) |
| GET/POST | `/api/automatizaciones` | Listar o crear automatizaciones |
| POST | `/api/automatizaciones/:id/ejecutar` | Ejecutar ahora |
| GET/POST | `/api/vistas` | Listar o guardar vistas HTML |
| GET | `/vistas/:slug` | Mostrar una vista (sin token; sirve HTML, no datos) |

No existe ruta de borrado. Para archivar, actualiza un campo de estado, por ejemplo `{"datos":{"estado":"archivado"}}`.

### Permisos de agentes

Cada agente tiene un mapa `permisos`, por ejemplo `{"clientes":"leer","pedidos":"leer_escribir","docs":"leer"}`. El servidor comprueba el permiso en cada herramienta, así que el modelo no puede saltarse la restricción.

### Automatizaciones

Un script Python se ejecuta con `python -I`, con 30 segundos de tiempo máximo. Recibe `PLATAFORMA_URL`, `PLATAFORMA_TOKEN` y, en disparadores de evento, `PLATAFORMA_EVENTO` (JSON con tabla, acción e id).

Disparadores:

- `{"tipo":"manual"}`: solo con `/ejecutar`.
- `{"tipo":"evento","tabla":"pedidos","acciones":["insertar"]}`: al insertar o actualizar en esa tabla.
- `{"tipo":"cron","cada_minutos":15}`: revisión cada minuto.

### Vistas

Una vista es HTML estático servido en `/vistas/:slug`. Para leer datos, la página llama a `/api/...` con el token. No pongas el token dentro del HTML: pídelo una vez y guárdalo en `localStorage`.

## WhatsApp (Meta Cloud API)

1. En Meta for Developers crea una app de tipo Business con el producto WhatsApp. Usa primero el número de prueba de Meta.
2. Configura el webhook en `https://TU-DOMINIO/webhook/whatsapp`, con el verify token que pusiste en `WHATSAPP_VERIFY_TOKEN`. Suscribe el campo `messages`.
3. Pon en `.env`: `WHATSAPP_APP_SECRET`, `WHATSAPP_TOKEN` (token de acceso permanente de un usuario del sistema) y `WHATSAPP_AGENTE` (slug del agente).
4. Cada mensaje recibido se responde con el agente. Las firmas de Meta se verifican antes de procesar. Un reintento del mismo mensaje no se responde dos veces.
5. Si el cliente escribe "asesor", "humano" o similar, el agente se detiene y la conversación queda marcada como `en_humano`. Ese flag se quita con SQL sobre la tabla `conversaciones` hasta que exista una bandeja para asesores.

Fuera de la ventana de 24 horas que abre cada mensaje del cliente, Meta solo permite enviar plantillas aprobadas. Este servicio solo responde dentro de esa ventana.

## Chat en WordPress

1. Define `PUBLICO_ORIGEN` con el dominio exacto de tu sitio (por ejemplo `https://tusitio.com`).
2. Marca el agente como público con `"permisos": {"__publico": true, "catalogo": "leer"}`. **Un agente público solo debe tener permiso de lectura.** Un visitante anónimo no debe poder escribir en tus tablas.
3. Pega `wordpress/chat-widget.html` en un bloque de HTML personalizado y cambia la URL por la de tu plataforma.

## Antes de atender clientes reales

- Prueba todo con el número de prueba de Meta y con un agente de prueba.
- Revisa el texto de las instrucciones del agente: que no prometa precios, plazos ni reembolsos que no estén en tus datos.
- Decide cómo responderá un asesor cuando el bot se detenga (bandeja de Meta Business u otra herramienta).
- Publica un aviso de privacidad y registra el tratamiento de datos según la Ley 1581 de 2012 (Colombia). Revísalo con tu asesor legal.
- Define cuánto tiempo guardas las conversaciones. Hoy se guardan en la tabla `conversaciones` sin borrado automático.

## Límites actuales

- Un solo proceso y una sola base SQLite; pensado para un equipo pequeño o un servidor propio.
- Los filtros se aplican en memoria. Para tablas con decenas de miles de registros hará falta añadir índices o una columna JSON indexada.
- Sin usuarios ni roles: quien tenga el token tiene acceso total. Los permisos finos se aplican solo a los agentes.
- La cabecera `X-Actor` la envía el cliente; sirve para trazabilidad, no para autenticación.
- Sin WhatsApp, Instagram ni Telegram todavía (fase 2).
- El disparador por evento y el cron no tienen pruebas automáticas; solo la ejecución de scripts está probada.
- Antes de exponer el servicio a internet: pon HTTPS delante (proxy inverso) y no cambies `HOST` a `0.0.0.0` sin firewall.
