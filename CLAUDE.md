# CLAUDE.md — Proyecto: Dashboard de Atribución Meta Ads + GHL (Right Works)

## Contexto del negocio
Dashboard interno que cruza inversión publicitaria (Meta Marketing API) con leads reales
que entran al CRM (GoHighLevel), para calcular CPL real, tasa de respuesta, costo por
oportunidad y costo por ganado. Volumen: 20–100 leads/día. NO sobre-ingeniería.

## Stack
- **Framework**: Next.js 14+ (App Router) desplegado en Vercel.
- **DB**: Supabase (PostgreSQL). Auth con Supabase Auth.
- **Estilos/UI**: Tailwind CSS + Tremor (componentes de dashboard) o Recharts.
- **Cron**: Vercel Cron Jobs (definidos en `vercel.json`). NUNCA `node-cron`.
- **Lenguaje**: TypeScript estricto. Sin `any` salvo justificación en comentario.

## Reglas de arquitectura (NO romper)
1. **Frontend y backend viven en el mismo proyecto Next.js**. No crear servicios separados.
2. **No introducir n8n, Make ni workflows externos** como dependencia crítica.
3. **Toda la lógica de métricas vive en el backend** (API Routes / Server Actions /
   vistas materializadas en Supabase). El front solo renderiza.
4. **Source-agnostic en conversaciones**: la tabla `messages` debe tener `source_channel`.
   Hoy `ghl`, mañana `wa_connector`. No hardcodear GHL en la lógica de conversaciones.
5. **Sincronización híbrida**:
   - Webhooks de GHL → API Route `/api/webhooks/ghl` (tiempo real).
   - Polling Meta Ads Insights → `/api/cron/sync-meta-ads` (cada 30 min).
   - Reconciliación diaria → `/api/cron/reconcile-ghl` (3 AM, con backoff).
6. **Atribución first-touch** vía `contact_id → meta_ad_id`. No cambiar sin aprobación.

## Reglas de Supabase
- Usar `@supabase/supabase-js` con el cliente **server-side** en Server Components y API Routes.
- **NUNCA** exponer `SUPABASE_SERVICE_ROLE_KEY` al cliente. Solo en API Routes / cron.
- En el cliente, usar la `ANON_KEY` y RLS activado en todas las tablas.
- Migraciones: generar archivos SQL en `supabase/migrations/` con timestamps.
  Aplicarlas con el MCP de Supabase (`apply_migration`), no manualmente en el dashboard.
- RLS: habilitado en TODAS las tablas. Política base: solo usuarios autenticados del equipo leen.

## Reglas de código
- Componentes de servidor por defecto. `"use client"` solo cuando sea estrictamente necesario.
- Fetch de datos: preferir Server Components + `async` functions sobre `useEffect`.
- Nombres de tablas y columnas en `snake_case` (consistente con el SQL).
- Fechas siempre en UTC en DB; formatear en el componente según timezone del usuario.
- Validación de inputs de webhook con Zod.
- Errores de API: siempre `try/catch` + log estructurado (`console.error` con contexto).

## Rate limits y resiliencia
- GHL API v2: paginar con backoff exponencial. Máx 5 reintentos.
- Meta Marketing API: respetar cuota; cachear respuestas en `meta_ads_daily`.
- Vercel Cron: solo corre en **Production**, no en Preview. Tenerlo en cuenta al testear.

## Variables de entorno requeridas
Ver `.env.example` (el original venía truncado en esta sección).

## Código en 3 capas (NO mezclar)
Cada capa se edita por separado; `scripts/check-capas.mjs` lo verifica y corre antes de cada build
(`npm run check:capas`; si falla, Vercel no publica).
- **Capa 1 · `capa1-base/`** (alias `@base/`): lo que el dashboard HACE.
  `conexiones/` (GHL, Meta, Supabase, http, log, env), `datos/` (métricas, leads, reportes, respuesta…: toda la
  lógica), `util/` (funciones puras: formato, fechas/rangos, estados, citas) y `acciones/` (botones y asistentes
  que ejecutan algo: sincronizar, pausar campañas, publicar, crear formulario, cargar valores).
- **Capa 2 · `capa2-visual/`** (alias `@visual/`): cómo SE VE. `estilos/globals.css` (colores/tokens claro-oscuro,
  impresión) y `componentes/` (tablas, gráficos, mapa, menú, tarjetas). Recibe datos y botones por props.
- **Capa 3 · `capa3-cuentas/`** (alias `@cuentas/`): QUIÉN entra y QUÉ ve. `roles.ts` = tipos de cuenta y permisos
  por sección (única fuente: menú, páginas y API usan `puede()` / `accesoA()` / `seccionesPermitidas()`),
  `auth.ts` (`myAccess`), `proxy.ts` (sesión y /login), `login/`, `accesos/` (consola), `embed/` (iframe de GHL),
  `acciones.ts` (Server Actions con permiso que llaman a la Capa 1) y `pantallas/`.
- **`app/`**: solo rutas. Cada página/API conecta las capas (pide permiso a la 3, datos a la 1, dibuja con la 2).
Reglas: 1) Capa 1 y 2 nunca importan de la 3 (p. ej. el agente al que está limitada la cuenta llega como
parámetro: `getCampaignOptions(from, to, agentId)`). 2) La 2 solo usa de la 1 tipos y `util/`.
3) La 1 no importa de la 2, salvo `acciones/`. 4) Nadie importa de `app/`.

## Estado actual
- Migraciones aplicadas: `init` (5 tablas + vista `metrics_creatives_daily`),
  `conversation_flags` (función `recompute_conversation_flags`) y `metrics_rollup`
  (agrega la vista por total/día/anuncio en un rango; solo `authenticated`) y `appointment_metric`.
- "Oportunidad" en el dashboard = **cita**: `opportunities.appointment_reached_at` se fija (trigger,
  nunca se borra) la primera vez que la oportunidad está en una etapa de cita o posterior o `won`
  (`is_appointment_or_later`; Right Works: Appointment, No Asistio, Reclutado, Appointment Booked,
  Appointment No Show, Appointment No Sale, Sold/Underwriting, Sold/Approved, Canceled/Chargeback). GHL no da historial de
  etapas. Las citas se cuentan por fecha de creación de la oportunidad (cohorte del lead).
- La vista se refresca al final de `sync-meta-ads` y `reconcile-ghl`, no en el webhook.
- **Temporal (plan Hobby de Vercel)**: `sync-meta-ads` corre 1 vez al día (04:00 UTC), no cada
  30 min. Hobby solo permite crons diarios y los dispara en algún momento dentro de esa hora.
  Al pasar a Pro, volver a `*/30 * * * *` en `vercel.json`.
- Lógica de conversaciones agnóstica en `capa1-base/datos/conversations.ts`; el adaptador GHL vive en `capa1-base/conexiones/ghl/`.
- Dashboard en `app/(dashboard)/` con menú lateral (`capa2-visual/componentes/sidebar.tsx`, conserva ?from&to):
  Resumen (`page.tsx`: KPIs con variación vs. período anterior, tendencias, embudo, top campañas),
  Leads (`leads/`: lista con filtros ?etapa=todos|respondio|cita|ganado|sin_contacto, ?anuncio,
  ?agente (ID de GHL o `sin`) y ?estado (código USPS o `sin`), estos dos con selectores
  (`capa2-visual/componentes/filter-select.tsx`) que cuentan con los demás filtros aplicados,
  ?sort=entrada|contacto|cita&dir; una sola consulta y filtro/conteo/orden en `capa1-base/datos/leads.ts`
  para los contadores de las pestañas; 4 KPIs arriba; nombres en Title Case solo al mostrar
  (`titleCase` en `capa1-base/util/format.ts`); ficha al pasar el mouse con IDs de Meta en `capa2-visual/componentes/lead-card.tsx`;
  la etiqueta "Ganado" lleva a la pestaña Ganados con `?foco=<uuid>` (esa fila resaltada y centrada);
  panel lateral de solo lectura con `?lead=<uuid>` (clic en la fila o el nombre): origen en Meta, citas y
  línea de tiempo de mensajes/llamadas/citas — `lead_timeline(contact)`, `capa2-visual/componentes/lead-detail.tsx`
  (servidor) + `lead-drawer.tsx` (cliente: Esc/clic fuera). No escribe en GHL: las acciones son enlaces; enlaces a GHL
  vía `GHL_APP_URL` opcional + `GHL_LOCATION_ID`). Las cifras de leads/citas/ganados en KPIs y tablas
  enlazan a Leads ya filtrado. Datos: `leads_list(...)` (migración `leads_list`).
  Campañas (`campanas/`: on/off + sync; por defecto TODAS las campañas de la cuenta — activas y pausadas,
  con o sin gasto —, a diferencia del resto del dashboard; `?camp=activas` explícito para solo activas),
  Anuncios (`anuncios/`: tabla Meta vs GHL ordenable por URL) y Audiencia (`audiencia/`: mapa por
  estado), Respuesta (`respuesta/`: 1er contacto humano por agente, % ≤ 5 min, sin contacto, % de
  respuesta por mensaje de la secuencia sin recordatorios — `sequence_reply_stats` —, y llamadas por
  agente con perdidas devueltas — `call_stats`; lógica por agente en `capa1-base/datos/response.ts`) y Calidad de
  datos (`calidad/`: Meta vs GHL por anuncio, sin estado por campaña, sin contacto > 24 h, sin agente). Piezas compartidas en
  `capa2-visual/componentes/ui.tsx` (PageHeader, Card, Kpi). Un gráfico por magnitud (nunca doble eje).
  Datos vía `capa1-base/datos/metrics.ts`. Colores solo con tokens de `capa2-visual/estilos/globals.css` (claro/oscuro). El tema sigue
  al sistema salvo que se elija con el interruptor (`capa2-visual/componentes/theme-toggle.tsx`): fija
  `<html data-theme>` y lo guarda en localStorage (`cb-theme`); un script en `app/layout.tsx` lo aplica
  antes de pintar. Logo: `public/logo-mark.png` (monograma RW de Right Works) y favicon `app/icon.png`.
  Login email/contraseña en `app/login/` (Server Actions). `proxy.ts` (Next 16, antes `middleware`; lógica en `capa3-cuentas/proxy.ts`)
  refresca la sesión y redirige a `/login`; excluye `/api`. Usuarios se crean a mano en Supabase Auth
  **y se agregan a `team_members`** (migración `team_access`): la RLS solo deja leer a miembros
  (`is_team_member()`), `metrics_rollup` (definer) lo comprueba antes de leer la vista materializada
  (sin acceso directo por la API; la lógica está en `metrics_rollup_unchecked`, sin permisos para
  `authenticated`), el layout muestra "Sin acceso" a quien no es miembro y `campaignControlUser` también lo
  exige. anon/authenticated no tienen permisos de escritura en ninguna tabla (solo service_role).
  Cabeceras de seguridad (no incrustable, Referrer-Policy, etc.) en `next.config.ts`.
- Citas en la UI: en GHL todas se autoconfirman, así que "confirmed" no se muestra. Fase por hora y
  asistencia (`capa1-base/util/appointments.ts`): pendiente (futura, ⏳ ámbar `warning-ink`), asistió (showed, ✓✓
  verde), no asistió (noshow), cancelada, o "ya pasó" sin marcar asistencia (✓ verde). Ícono/etiqueta en
  `capa2-visual/componentes/appointment-status.tsx` (cliente: la fase usa el reloj del navegador y se refresca cada
  minuto). GHL manda la hora de la cita como ISO **sin zona pero en UTC** ("…T15:30:00" = 10:30 a.m. EST,
  verificado contra GHL): `ghlDateToIso` (`capa1-base/util/format.ts`) la toma como UTC. Las horas se muestran **siempre en la
  zona del dispositivo de quien mira** por defecto (`useViewerZone` en `local-time.tsx`); si el navegador
  dice UTC (mal configurado o con protección de privacidad), Los Ángeles (Pacífico). El selector del menú
  (`timezone-picker.tsx`, "Automática" por defecto) permite otra zona **solo en esa pestaña**
  (sessionStorage `cb-tz-session`; se borra el viejo localStorage `cb-tz`), así que al volver a entrar manda
  otra vez el dispositivo. El selector guarda la zona en uso en la cookie `cb-tz`; con ella el servidor calcula "hoy" (`viewerToday` en
  `capa1-base/util/viewer-zone.ts`) para el rango por defecto, los atajos y el máximo de fechas. Los días de las
  métricas y de los filtros de fecha son días en la **zona de la cuenta de Meta** (`local_day(ts)` en SQL, migración
  `account_tz_days`; la zona la guarda `syncMetaCampaigns` en `sync_state.meta_account_timezone`, UTC si falta), igual que Meta. En citas, con la abreviatura de zona (`showZone`). Zona del lead = `contacts.timezone` ({{contact.timezone}} de GHL, migración
  `contact_timezone`): el panel del lead muestra su hora actual y la hora de cada cita para el lead. Teléfono = `contacts.phone`
  (migración `contact_phone`, `phone` de GHL en E.164): en el encabezado del panel, con enlace `tel:` y botón
  Copiar (`copy-button.tsx`; copia el E.164, muestra `fmtPhone`). Si falta, `getContactInfo` lo pide a GHL y lo guarda. Orden por cita (`compareAppointments`): pendientes primero
  (la más próxima), luego las pasadas (la más reciente); es el orden por defecto de la pestaña "Con cita".
  Esa pestaña muestra arriba **Próximas citas** (`getUpcomingAppointments` en `capa1-base/datos/leads.ts`,
  `capa2-visual/componentes/upcoming-appointments.tsx`): todas las citas futuras de leads de Meta, sin importar
  cuándo entró el lead (la tabla cuenta por cohorte y las dejaría fuera); respeta campañas y agente.
- Responsive: en celular el `PageHeader` pone atajos a todo el ancho y fechas + Aplicar en una fila; la
  tabla de Leads se desplaza con la 1ª columna fija. Los contenedores `overflow-x-auto` llevan `relative`
  (si no, los `sr-only` absolutos de dentro escapan y ensanchan la página en celular).
- **Campañas con poco tiempo encendidas** (migración `campaign_start`: `meta_campaigns.start_time/created_time` de
  Meta; respaldo: primer día en `meta_ads_daily`, `first_spend_date` en `getCampaigns`; `capa1-base/util/campaign-age.ts`): SOLO
  por tiempo, nunca por volumen. Días de calendario en Pacífico, el de inicio = día 1; activa o con gasto y en los días 1 a 6 (`LEARNING_DAYS` = 7) → etiqueta
  "Poco tiempo encendida · día N de 7" en las tablas (tooltip de una frase) y `NewCampaignsNote` (`campaigns-table.tsx`) en
  Resumen y Campañas: CPL variable (fase de aprendizaje) y costo por cita/ganado inflado (cohorte sin madurar). Si el
  rango llega a los últimos `MATURATION_DAYS` = 7 días, el Resumen añade bajo los KPIs que esas citas se irán sumando.
- **Aviso de conexión Facebook → GHL rota** (`capa1-base/datos/meta-link-health.ts`, `capa2-visual/componentes/meta-link-banner.tsx`, en el
  layout; no se muestra a miembros limitados a un agente): GHL no da el estado por API, así que se infiere. En los últimos 2
  días completos UTC, si Meta reporta ≥ 3 leads y GHL recibió menos de la mitad con `meta_ad_id`, banner rojo con botón
  a Integraciones de la subcuenta (`GHL_APP_URL` + `/v2/location/<GHL_LOCATION_ID>/settings/lc-integrations`).
  Se va solo cuando los leads vuelven a llegar, o al pulsar el botón (cookie `rw-meta-link-dismissed` = último día de la
  ventana, `meta-link-button.tsx`); al día siguiente la ventana cambia y, si sigue roto, vuelve a salir.
- **Sincronizar a pedido** (TODAS las cuentas, permiso `sincronizar_basico`): botones "GHL" / "Meta" en el pie del menú
  (`capa1-base/acciones/sync-buttons.tsx`) → `POST /api/sync?job=ghl|meta` (sesión de Supabase, maxDuration 300):
  `reconcileGhl(26)` o `syncMetaAds(30)` + `reconcileMetaSpend()` + `syncMetaCampaigns()`, y después `refreshMetrics()`. Mismo trabajo que los crons,
  sin CRON_SECRET. Admin (`sincronizar`): sin espera y con cifras. El resto: espera compartida (`takeSyncSlot` en
  `capa1-base/conexiones/sync-cooldown.ts`, `sync_state.manual_sync_<job>_at`; GHL 10 min, Meta 2 min), Meta `syncMetaAds(2)` y
  resumen sin cifras («Listo: gasto de Meta y CPL al día.»). Si la conexión se corta, el botón avisa y recarga la página al minuto.
- **Reportes** (solo `is_admin`, menú Administración): 3 pestañas (`report-tabs.tsx`) en este orden: Presupuesto por agente
  (`/reportes`) · Gasto por agente (`/reportes/agentes`) · Seguimiento en el CRM.
- **Reporte «Campañas e inversión» RETIRADO** (2026-12-10, a pedido de la dueña): daba cifras distintas a las de consumo
  (por defecto solo campañas activas y contaba el gasto de campañas sin leads) y confundía. Se borraron la página, su CSV,
  `report-form.tsx`, `datos/report.ts` (`getCrmUsers` pasó a `datos/crm-users.ts`), `won-values.ts` y la acción
  `saveWinValue`. `/reportes/campanas` redirige a `/reportes`. En la DB quedan sin uso `report_agents`, `report_wins` y la
  tabla `won_values` (con los valores cargados). No reintroducir sin pedirlo.
- **Reporte de seguimiento en el CRM** (`/reportes/seguimiento`, última pestaña de Reportes,
  `report-tabs.tsx`; mismo permiso `reportes`; migración `followup_report`): `buildFollowupReport` (`capa1-base/datos/followup.ts`)
  con `leads_list` + `followup_lead_activity` (por lead: mensajes humanos/automáticos/del lead, llamadas salientes/contestadas/
  segundos, entrantes perdidas y sin devolver, último contacto) + `followup_appointments` (citas de la cohorte; responsable =
  `assigned_user_id` del calendario o el agente del lead) + `sequence_reply_stats`. Muestra resumen en texto + avisos (p. ej. sin
  llamadas en GHL), contacto y respuesta, embudo, citas por estado y por responsable, tabla por agente, leads sin contacto
  +24 h, respondieron sin respuesta humana, llamadas perdidas sin devolver, sin agente, etapa del pipeline, por campaña y
  respuesta a los automáticos. Vista en `capa2-visual/componentes/followup-report.tsx`; PDF (print) y CSV en
  `/reportes/seguimiento/csv` (incluye una fila por lead) Cada tarjeta de cifra (`Stat` con `href`, efecto hover) lleva al detalle: Leads ya
  filtrado (`leadsHref(etapa)`, incluida la pestaña nueva `?etapa=contactado` = con contacto humano), Respuesta
  (`#por-agente`, `#mensajes`, `#llamadas`) o una sección del propio reporte (`#citas`, `#respondieron-sin-respuesta`…).
- **Publicar campañas** (`/publicar`, solo `is_admin`; `capa1-base/conexiones/meta/publish.ts`, `capa1-base/acciones/publish-wizard.tsx`):
  asistente que crea en Meta campaña `OUTCOME_LEADS` + conjunto (formulario instantáneo, `destination_type` ON_AD,
  presupuesto diario, EE. UU. o estados, idioma, Facebook/Instagram) + anuncios (imagen o video, texto, título,
  descripción, botón), **todo en PAUSA**; si algo falla borra la campaña creada. Categoría especial obligatoria
  (Empleo / Productos financieros → sin edad ni género). Opciones (`GET /api/meta/publish`): páginas de
  `act_x/promote_pages` con su Instagram y formularios (token de la página), estados (`search adgeolocation`) e idiomas.
  Creativos: el navegador sube directo a Supabase Storage (bucket privado `creatives`, 50 MB, migración
  `creatives_bucket`) con URL firmada de `POST /api/meta/publish/upload`; el servidor los manda a Meta (imagen →
  `adimages` en base64; video → `advideos` con `file_url` firmado y espera a `ready`) y luego los borra.
  Requiere la Página asignada al usuario del sistema de Meta con control total.
- **Publicar con aspecto de Ads Manager** (`capa2-visual/componentes/meta/`): árbol Campaña → Conjunto → Anuncio a la
  izquierda (`MetaTree`, salta a `#campana`/`#conjunto`/`#anuncio-<key>`, ✓ o punto ámbar si falta algo), tarjetas con los
  nombres de Meta (`MetaCard`, `LevelHeader`), barra inferior fija con "Publicar" (sigue creando todo EN PAUSA). Cada
  anuncio lleva a la derecha `AdPreview` (Feed de Facebook / Feed de Instagram / Historias y Reels, "Ver más" a los 125
  caracteres, flechas para recorrer las combinaciones texto × título) y el formulario nuevo `LeadFormPreview` (teléfono,
  pantallas Introducción / Preguntas / Revisión si "Mayor intención" / Finalización). Foto de la página e Instagram:
  `picture` y `instagram.picture` en `getPublishOptions`. Tokens `--stage`/`--on-stage` (siempre oscuros) para Historias y
  el marco del teléfono. Solo dibujan; el estado sigue en `publish-wizard.tsx` / `lead-form-builder.tsx`.
- **Crear formularios instantáneos** desde Publicar («+ Crear formulario nuevo», `lead-form-builder.tsx` →
  `POST /api/meta/publish/form` y `/embed/api/publish/form`, `createLeadForm` en `capa1-base/conexiones/meta/publish.ts`): campos estándar,
  preguntas propias (claves `pregunta_N`), privacidad, pantalla final, "Mayor intención". Usa el token de la página
  (necesita `pages_manage_ads`). El formulario nuevo hay que mapearlo en GHL (Facebook → mapeo de formularios) para que
  el estado llegue a `contact.estado`.
- **Varias opciones de texto por anuncio** en Publicar: hasta 5 textos principales y 5 títulos (+1 descripción), `Variants` en
  `publish-wizard.tsx`; el creativo lleva el 1º en `object_story_spec` y todas en `asset_feed_spec` con
  `optimization_type: DEGREES_OF_FREEDOM` (como "Agregar opciones de texto" de Ads Manager, no es creativo dinámico).
- Avisos de largo (`limit-hint.tsx`, no bloquean): en el formulario instantáneo, límites de Meta (`LIM` en
  `lead-form-builder.tsx`: título 60, texto final 160, pregunta 80…; si se pasa, ámbar "Meta probablemente lo rechace"); en
  los anuncios, lo que se ve antes de "Ver más" (texto 125, título 40, descripción 30).
- **CPC** (inversión ÷ clics) en la tabla de Anuncios, junto al CTR, ordenable (`rollupRow` en `capa1-base/datos/metrics.ts`).
- **Centro de Control dentro de GHL** (widget IFrame de un Dashboard de la subcuenta): todo el sitio se puede incrustar
  SOLO desde `ALLOWED_PARENT_ORIGINS` (`frame-ancestors` en `next.config.ts`, sin X-Frame-Options). La sesión usa la cookie
  `SESSION_COOKIE` (`sb-rw-session`, SameSite=None + Secure + Partitioned/CHIPS; `capa1-base/conexiones/supabase/sesion.ts`):
  una sesión para el dashboard abierto directo y otra aparte dentro de GHL (cada una con su login). Como la cookie es
  SameSite=None, las API POST con sesión exigen `isSameOrigin` (`capa1-base/conexiones/origin.ts`; 403 si no) — las Server
  Actions ya las protege Next. Cookies del navegador (`cb-tz`, `rw-meta-link-dismissed`) también particionadas. El login
  dentro de un iframe ofrece abrir en pestaña (`capa3-cuentas/login/in-frame-note.tsx`, Safari).
- **Entrada automática con el usuario de GHL (SSO)**: app privada de Marketplace "Centro de Control RW" con página
  personalizada `https://dashboard.rightworksinsurance.com/login`. En `/login` dentro de un iframe, `GhlSso`
  (`capa3-cuentas/login/ghl-sso.tsx`, solo si existe `GHL_SSO_KEY`) manda `REQUEST_USER_DATA` a GHL; el payload cifrado
  lo descifra `decryptGhlSso` (`capa1-base/conexiones/ghl/sso.ts`, AES-256-CBC formato OpenSSL/CryptoJS) en la Server
  Action `ssoSignIn` (`capa3-cuentas/login/sso-actions.ts`): exige `activeLocation` = `GHL_LOCATION_ID`, crea la cuenta si no
  existe y aplica en CADA entrada: Admin de GHL → Administrador; User de GHL → Agente (`agent_id` = su ID de GHL). Nunca
  le quita el admin a quien un admin nombró a mano en Accesos; el admin que vino de GHL (`team_members.admin_from_ghl`,
  migración `admin_from_ghl`) se recalcula en cada entrada (si en GHL pasa a User, entra como Agente). Sesión vía `generateLink` (magiclink, sin email) +
  `verifyOtp` en el servidor. La página de la app debe ser **`/sso`** (`app/sso/page.tsx` + `sso-gate.tsx`; pública en
  `proxy.ts`): SIEMPRE pide el usuario a GHL, aunque ya haya otra sesión, y cambia de usuario si hace falta; si GHL no
  responde en 5 s, registra `auth.sso.no_answer` y sigue con la sesión que había o va a `/login`. En `/login` (sin sesión)
  también se intenta (`ghl-sso.tsx`). El widget IFrame de un Dashboard de GHL no entrega el usuario.
- **Publicar dentro de GHL** (Custom Menu Link en modo iframe, SOLO la subcuenta de Right Works): URL
  `https://dashboard.rightworksinsurance.com/embed/publicar?location={{location.id}}`. Cuatro medidas (`capa3-cuentas/embed.ts`):
  1) `checkEmbed`: Sec-Fetch-Dest `iframe` con Referer en `ALLOWED_PARENT_ORIGINS` (app.rightworksinsurance.com y app.gohighlevel.com) (o el propio dashboard tras el login),
  o petición interna same-origin; si no, "Esta página solo se puede abrir desde el CRM" (`capa3-cuentas/embed/blocked.tsx`).
  2) `frame-ancestors` con esos dominios solo en `/embed` (`next.config.ts`; el resto sigue con `'none'` + X-Frame-Options DENY).
  3) `location` = `GHL_LOCATION_ID`. 4) Sesión de admin propia del iframe: `proxy.ts` marca `/embed/*` con el header
  `x-rw-embed` y `supabaseServer()` usa la cookie `sb-rw-embed` SameSite=None + Secure + Partitioned (CHIPS); login en
  `/embed/login` (`capa3-cuentas/embed/actions.ts`). APIs del asistente re-exportadas en `/embed/api/publish(/upload)`. Safari
  puede bloquear la sesión en el iframe: el login ofrece abrir `/publicar` en una pestaña.
- Moneda fija en `capa1-base/util/format.ts` (`CURRENCY` = USD, formato es-US: $1,234.56).
- Migración `campaigns_and_state`: `contacts.state/country`, tabla `meta_campaigns` (nombre/estado,
  la llena `sync-meta-ads` y el botón «Sincronizar con Meta»), `metrics_rollup(..., 'campaign')` y
  `leads_by_state(from, to)` (leads atribuidos a Meta por estado crudo; `capa1-base/util/us-states.ts` normaliza
  a código USPS). Mapa = choropleth EE. UU. (`us-atlas`, rutas SVG calculadas en el servidor).
- **Permisos por persona en `team_members`** (migración `access_console`), leídos con `myAccess()` en
  `capa3-cuentas/auth.ts` (la fila propia, política own_row): `is_admin` (gestiona accesos), `can_see_ads` (Campañas y
  Anuncios; el menú las oculta, las páginas muestran "Sin acceso" y el Resumen quita los enlaces a Campañas) y
  `agent_id`. **Consola `/accesos`** (solo `is_admin`, menú "Administración"): dar acceso por email (crea la
  cuenta de Supabase Auth con contraseña escrita o generada, mostrada una sola vez), cambiar nivel / anuncios /
  admin, nueva contraseña y quitar acceso (borra la fila de team_members, la cuenta queda). Server Actions en
  `capa3-cuentas/accesos/actions.ts` con service role; cada una re-comprueba `is_admin` y nadie puede
  quitarse a sí mismo el admin ni el acceso. Datos en `capa3-cuentas/access-admin.ts`.
- **Miembros limitados a un agente** (migración `agent_scope`): `team_members.agent_id` = ID de usuario de GHL
  (null = ve todo; nunca ven anuncios). La RLS de contacts/conversations/messages/opportunities/appointments solo les deja sus
  leads (`my_agent_scope()`, `can_see_contact()`); las funciones invoker (leads_list, lead_timeline,
  leads_by_state, sequence_reply_stats, call_stats) quedan filtradas solas y `metrics_rollup` se les niega.
  En la app (`agentScope()` en `capa3-cuentas/auth.ts`): menú solo Leads, Audiencia, Respuesta y Mi consumo; el Resumen redirige a
  Leads, Calidad muestra "Sin acceso", Leads fuerza `?agente` y Respuesta solo muestra sus llamadas.
- Pausar/activar campañas: `POST /api/meta/campaigns/status` (sesión de Supabase; requiere `canSeeAds` y,
  opcionalmente, estar en `META_CONTROL_EMAILS`). Solo campañas presentes en `meta_campaigns` (la cuenta de
  `META_AD_ACCOUNT_ID`). El token de Meta necesita `ads_management` además de `ads_read`.
- El estado del contacto (`contacts.state`, usado en todo el dashboard) es el **primero con valor**
  entre los custom fields `contact.estado` (el de Right Works), "States" (`contact.states`) de GHL y el campo
  estándar `state` (coinciden por nombre visible o por clave). IDs
  por `GHL_STATE_CUSTOM_FIELD_ID` (uno o varios, por coma) o resueltos por nombre; requiere scope
  `locations/customFields.readonly`. `contacts.geo_synced_at` null = pendiente: `reconcile-ghl` hace un barrido
  completo de contactos mientras haya pendientes (migración `contact_geo_synced`).
- **Reenvíos manuales de automáticos** (migración `manual_resends`): si el envío de un workflow falla y el agente reenvía a
  mano el MISMO mensaje, GHL lo marca manual. `mark_manual_resends(conversaciones)` (la llama `recordMessages` tras cada
  upsert) lo pasa a `automated = true`, `origin = 'manual_resend'` cuando sus primeros 40 caracteres coinciden con un
  automático que ese lead recibió antes. No cuenta como contacto humano; el reporte de seguimiento lo avisa
  (`manual_resends` en `followup_lead_activity`).
- **Líneas de trabajo** (Vida / Comercial / Reclutamiento; `capa1-base/util/lineas.ts`, migración `campaign_lines`):
  SOLO separan las pestañas de Leads; Resumen, Campañas, Anuncios y reportes muestran todas las campañas, tengan línea o
  no. Línea = la fijada por un admin (tabla `campaign_lines`, `getFixedLines`/`setCampaignLineOp` en
  `capa1-base/datos/campaign-lines.ts`, Server Action `setCampaignLine` en `capa3-cuentas/acciones.ts`, permiso `lineas` =
  admin) o la automática por palabra completa del nombre (`autoLine`: reclutamiento → Reclutamiento; auto/casa/casas/
  comercial → Comercial; vida/IUL/life/gastos finales → Vida). Sin palabra = sin línea: sus leads solo salen en `/leads`
  ("Todos"). Menú: Leads Vida (`/leads/vida`), Leads Comercial (`/leads/comercial`), Leads Reclutamiento
  (`/leads/reclutamiento`); `/leads/insurance` redirige a vida; vista compartida `leads/leads-view.tsx`. Solo admins:
  columna "Línea" en Campañas (`line-select.tsx`), bloque "Sin línea" con "Asignar a" en el filtro de campañas del
  Resumen (`lineAssign` en `PageHeader`/`CampaignFilter`) y aviso `UnlinedCampaignsNote` (Resumen, Campañas y pestañas de
  Leads) si hay campañas activas sin línea. Las pestañas no llevan selector de línea (el menú ya las separa).
  Valores por defecto de las pestañas por línea (distintos del resto): sin `?camp` = TODAS las campañas de la línea (activas y
  pausadas); sin `?from` = desde el día en que arrancó la más antigua de las campañas que se ven (`campaignStartDay`) hasta
  hoy. El menú no pasa `?from&to&camp` hacia ni desde `/leads/<línea>` (`sidebar.tsx`).
- **Atribución ESTIMADA de leads de landing** (migración `landing_attribution`, aprobada por la dueña; excepción a la regla 6
  mientras la landing no reenvíe los UTM): contacto sin `meta_ad_id` con etiqueta `landing vercel` → `infer_landing_attribution()`
  (la llama `refreshMetrics()` antes de refrescar la vista) lo asigna a un anuncio de una campaña cuyo nombre diga
  "website" o "landing" con datos ese día, repartiendo según los leads que Meta reportó por anuncio. Marca
  `contacts.attribution_inferred = true`; si GHL trae después la atribución real, esa la reemplaza (`upsertContacts`). El
  anuncio exacto es aproximado; la campaña y el día cuadran con Meta. Arreglo de fondo: parámetros de URL en los anuncios
  (`utm_campaign={{campaign.id}}&utm_content={{ad.id}}`) y que la landing los pase a GHL.
- **Campaña real de los leads de landing** (migración `landing_campaign_field`): custom field de GHL "Meta Campaign ID"
  (clave `contact.meta_campaign_id`; también vale `utm_id`; o `GHL_CAMPAIGN_CUSTOM_FIELD_ID`), que el Survey llena como campo
  oculto con Query Key `utm_id` (= `{{campaign.id}}` en la URL del anuncio). `upsertContacts` lo guarda en
  `contacts.meta_campaign_id`; el anuncio no llega (la dueña no lo necesita), así que `infer_landing_attribution()` elige uno
  DENTRO de esa campaña. Sin ese campo sigue valiendo la regla por etiqueta.
- **Campaña desde la nota de la landing** (`capa1-base/conexiones/ghl/landing-notes.ts`, migración `landing_note_checked`): en
  cada `reconcileGhl`, a los contactos con etiqueta `landing vercel` y atribución estimada se les lee UNA vez la nota de GHL
  (`/contacts/:id/notes`, `utm_id=<campaña>`); si la campaña difiere de la estimada se corrige y el anuncio se vuelve a
  estimar dentro de ella. Marca `contacts.landing_note_checked_at`.
  Desde el 2026-12-09 la nota también fija el ANUNCIO exacto (`utmFromNote`): `utm_term` = conjunto y `utm_content` = nombre
  del anuncio → el único anuncio de `meta_ads` con ese nombre en ese conjunto; entonces `attribution_inferred = false`. Sin
  catálogo `meta_ads` (falta sincronizar Meta) el contacto se reintenta en la siguiente corrida. En Calidad el "≈" sale solo en
  campañas que aún tienen leads estimados (`getEstimatedCampaignIds`), no por el nombre de la campaña.
- **Audiencia = calidad de los leads en un solo lugar** (migración `contact_fields`): `contacts.custom_fields` ({ id: valor },
  lo llena `upsertContacts`) + catálogo `crm_custom_fields` (id → nombre; RLS equipo) = lo que el lead llenó en el formulario
  (Facebook o landing). `capa1-base/datos/lead-fields.ts` (`getLeadAnswers`, `questionStats`; oculta estado y Meta Campaign ID)
  y `capa2-visual/componentes/audience-answers.tsx`: 4 KPIs de contactabilidad, "Etapa actual" (etapa de la oportunidad en GHL),
  una tarjeta por pregunta (texto libre no se cuenta) y tabla "Lead por lead" (etapa, seguimiento, respuestas; 200 filas).
  Seguimiento por tiempo al 1er contacto HUMANO: rápido ≤ 5 min, a tiempo ≤ 1 h, tardío > 1 h, sin seguimiento.
  Primera carga: barrido completo de contactos en `reconcileGhl` (`sync_state.contact_fields_sweep_done`).
- **Audiencia muestra SOLO los campos del formulario que llenó cada lead** (migración `lead_forms`): `lead_forms` (id
  `survey:<id>` / `form:<id>` / `fb:<id>`, `field_ids` = custom fields de GHL del formulario), `meta_ad_forms` (anuncio →
  formulario instantáneo) y `contacts.form_id`. GHL: `syncGhlSubmissions` (`capa1-base/conexiones/ghl/submissions.ts`, en
  `reconcileGhl`; `/surveys/submissions` y `/forms/submissions`, scopes `surveys.readonly` / `forms.readonly`; los campos salen
  de las claves de `others`). Facebook: `syncMetaForms` (`capa1-base/conexiones/meta/forms.ts`, al final de `syncMetaCampaigns`;
  formulario del creativo + `questions` con el token de la página; cada pregunta se empareja con el custom field del mismo
  nombre o clave). `getLeadAnswers` filtra por el formulario del lead; si no se conocen sus campos, los deduce (los que llenó
  ≥ la mitad de ese origen y no son de otro formulario). Las tarjetas por pregunta van agrupadas por formulario (`formStats`).
- **Consumo de presupuesto por agente** (migraciones `agent_consumption` y `agents_consumption_campaigns`; guía copiada de
  Camino Brillante). Regla: el consumo de un agente cuenta SOLO los leads de Meta asignados en el CRM a ese agente
  (`contacts.assigned_to`, nunca followers), cada uno completo, al **CPL real de su campaña en el mismo rango** = gasto de Meta de
  la campaña ÷ TODOS los leads de esa campaña que llegaron al CRM en el rango (de todos los agentes y sin agente; los sin agente
  no se cobran a nadie). Rango por fecha de entrada del lead (cohorte, días de la cuenta de Meta). SQL (definer, sin acceso para
  anon): `agent_consumption(from, to, agent)` (una fila por lead; un agente solo puede pedir el suyo — si no, 42501 — y recibe
  gasto y total de leads en null), `agents_consumption(from, to)` y `agents_consumption_campaigns(from, to)` (todos, solo quien ve
  todo; el segundo por campaña, para filtrar por línea), `live_cpl(from, to, campaigns)` (CPL sin gasto, también para agentes,
  + frescura: último gasto guardado y último lead). Datos: `capa1-base/datos/agent-budget.ts` (`buildAgentBudget`, `summarize`,
  `getAgentsSpend`) y `capa1-base/datos/live.ts`.
  · **«Mi consumo»** (`/mi-consumo`, menú Operación, permiso `consumo` = cuentas con `agent_id`) y **Reportes → «Presupuesto por
  agente»** (`/reportes`, el admin elige el agente y puede ocultar «Gasto en Meta» y «Leads de la campaña» para mandar el PDF):
  misma pantalla `app/(dashboard)/reportes/budget-screen.tsx` (GET: from, to, agente, presupuesto, ocultar, campana, linea).
  Presupuesto = suma de TODOS los pagos registrados (o el monto escrito a mano). Tarjetas Presupuesto · Consumido · Le queda / Se
  pasó por · Alcanza para (≈ N leads al CPL promedio), tabla por campaña (la cifra de leads abre la lista de esos leads con
  enlace a GHL), «Mis pagos», «Cómo se calcula» y botón «Descargar reporte en PDF» (`window.print()`, con fecha y hora de los
  datos). Sin leads: «CPL actual de las campañas activas». Aviso amarillo: usar UN solo rango (desde el primer pago hasta hoy);
  la dueña de CB descartó la «guía de 3 pasos» y abrir por defecto desde el primer pago: no agregarlos.
  · **«Gasto por línea de trabajo»** (`?linea=vida|comercial|reclutamiento|sin`, `AutoSubmitSelect` en el formulario, se aplica al
  elegir): con una línea, TODO (consumido, le queda, % usado, alcanza para, tabla, leads, explicación) es de esa línea y el
  presupuesto se compara completo; franja «<Línea> vs. todas las líneas». También en «Gasto por agente».
  · **Reportes → «Gasto por agente»** (`/reportes/agentes`): todos los agentes (leads asignados, CPL promedio, consumido, pagado,
  le queda), fila «Sin agente asignado — no se cobra a nadie», PDF. Desde 2026-12-10 (pedido de la dueña) también reporta el
  gasto de las campañas que gastaron SIN traer leads en el rango (`campaigns_spend_without_leads(from, to)`, migración del mismo
  nombre; no se cobra a nadie): tarjeta «Gasto total en Meta», fila «Campañas sin leads» y tabla «Campañas que gastaron sin
  traer leads». Consumido por agentes + sin agente + campañas sin leads = gasto total de Meta del rango.
  · Ese gasto de campañas sin leads NUNCA se muestra a un agente («Mi consumo»). En «Presupuesto por agente» (admin) sale la
  tarjeta «Campañas que gastaron sin traer leads» con la nota de que no se le cobra al agente (cobrado $0.00), también en el
  PDF; se oculta si el admin marca «Ocultar Gasto en Meta» (para mandarle el PDF al agente). Respeta el filtro de línea. Reemplazó al viejo `/gastos` (repartía el gasto de cada
  anuncio entre sus leads; ahora `/gastos` redirige aquí).
  · **Pagos** (tabla `budget_payments`, bucket privado `receipts`, 10 MB, JPG/PNG/WEBP/PDF): `capa1-base/datos/payments.ts`
  (service role; ruta `<agentId>/<uuid>/<archivo>`, el guardado exige que el archivo sea de la carpeta de ese agente) + Server
  Actions `preparePaymentUpload` / `savePayment` / `deletePayment` (`capa3-cuentas/acciones.ts`: un agente solo los suyos, el
  admin de cualquiera) + `capa1-base/acciones/payment-uploader.tsx`. Si el comprobante es imagen, OCR en el navegador
  (`tesseract.js`, spa+eng; el motor se descarga de jsDelivr, la imagen no sale) y `parseReceipt` (`capa1-base/util/receipt-parse.ts`)
  propone monto, fecha y referencia; la persona confirma.
  · **CPL en vivo**: tarjeta «CPL real por campaña» en Leads (`capa2-visual/componentes/live-cpl.tsx`) e indicador «En vivo»
  (`live-badge.tsx`, `router.refresh()` cada 60 s con la pestaña visible). Al abrir Leads o el consumo, si el último gasto de
  Meta guardado tiene más de 30 min, `refreshMetaSpendIfStale` (`capa1-base/conexiones/meta/live.ts`, con `after()`) pide a
  Meta ayer+hoy (candado de 5 min en `sync_state.meta_live_sync_started_at`).
  · **Nombres, nunca IDs**: un agente se muestra por su nombre de `crm_users`; si falta, «Usuario de GHL (sin nombre aún)»
  (`agentLabel` en `capa1-base/util/agente.ts`). Vale para toda pantalla, PDF y CSV.
  · Pendiente aparte: Meta cuenta como lead también los avisos que GHL le devuelve (píxel / API de conversiones), lo que puede
  duplicar «Meta reporta». En CB se arregló contando solo el formulario instantáneo; aquí NO se aplicó porque las campañas de
  landing quedarían en 0. Revisar con datos reales por tipo de campaña antes de cambiar `toRow` en `conexiones/meta/sync.ts`.
- **Demografía al final del reporte de seguimiento** (y en su CSV): `StateDemographics` y `AgeDemographics`
  (`capa2-visual/componentes/state-demographics.tsx`) con 4 tarjetas (más leads, más respondieron, más con cita, mejor
  puntaje) y tabla ordenada por puntaje. Puntaje = `PUNTOS_RESPUESTA` (1) por lead que respondió + `PUNTOS_CITA` (3) por
  lead con cita (`capa1-base/util/demografia.ts`). Estados: `getLeadsByState`. Edad: `getLeadsByAge`
  (`capa1-base/datos/lead-fields.ts`) con los custom fields «¿Qué edad tiene actualmente?» y «¿en que rango de edad te
  encuentras?» (confirmados por la dueña; `AGE_FIELD`), normalizados con `ageLabel` ("25-34" → "25–34 años").
- **Anuncios por nombre y cruce CRM ↔ video** (migración `meta_ads`): tabla `meta_ads` (id, name, is_video…; la llena
  `syncMetaForms` con `act_x/ads`), leída con `getAdCatalog()` (`capa1-base/datos/metrics.ts`; si falla, se muestran por número).
  `capa2-visual/componentes/ad-quality.tsx`: `AdLabel` (nombre + etiqueta Video/Imagen) y `TopAds` (top 3 por leads que
  respondieron y por leads con cita, por CANTIDAD, con el % al lado). **Calidad de datos**: bloque "Qué videos traen a los
  leads que responden" + UNA tabla por anuncio que une Meta/GHL/Diferencia con Respondieron/% y Con cita/% (antes solo las
  tres primeras). La dueña lo quiso en Calidad, NO en los reportes. La tabla de Anuncios también usa `AdLabel`.
  Campañas de landing (nombre con "website"/"landing", igual que `infer_landing_attribution`): sus filas de anuncio llevan "≈"
  y en Diferencia dicen "ver campaña" (el reparto entre anuncios es estimado); la diferencia fiable va en la tabla
  "Meta reporta vs. llegan a GHL, por campaña". Desde el 25/11/2026 los leads de landing los crea la landing de Vercel por
  API (Survey 5 ya no recibe envíos), así que el campo oculto del survey no se llena: el custom field "Meta Campaign ID"
  (`ZM500RkE5yDJXR9vRg4s`) lo tiene que enviar la landing con el `utm_id` (pendiente de quien la mantiene).
- **Gasto de Meta = cuadre con el total de Meta** (2026-12-10, a pedido de la dueña: el dashboard daba ~$22 menos que el
  administrador de anuncios en las campañas encendidas). `capa1-base/conexiones/meta/sync.ts`: 1) el cron nocturno revisa 30 días
  (antes 3; Meta corrige el gasto hasta ~28 días después) y el admin con «Sincronizar Meta» también; 2) Insights se pide con
  `ad.effective_status` IN todos los estados (incluye ARCHIVED/DELETED; si Meta rechaza el filtro se repite sin él y se registra);
  3) `reconcileMetaSpend()`: total por campaña de Meta (`level=campaign`, `date_preset=maximum`) vs. suma guardada
  (`meta_spend_by_campaign()`, migración del mismo nombre, solo service role); las que difieren > $0.05 se re-descargan desde su
  primer día y lo que siga sin cuadrar queda en `sync_state.meta_spend_check` (JSON) → tarjeta «Gasto: dashboard vs. Meta» en
  Calidad de datos (`getSpendCheck`, `capa1-base/datos/spend-check.ts`). El gasto de HOY siempre puede ir unas horas atrás.
- Rango por defecto los primeros 7 días del mes (`EARLY_MONTH_DAYS` en `resolveRange`): últimos 30 días, no "este mes".
- El reporte de seguimiento muestra en el encabezado (y en el CSV) los NOMBRES de las campañas filtradas (vacío = todas).
- **Agente asignado después de crear el contacto**: GHL suele asignar (rotación/workflow) segundos DESPUÉS del
  ContactCreate, así que el webhook lo guardaba sin agente. Ahora `handleGhlEvent` (`capa1-base/conexiones/ghl/webhook.ts`)
  vuelve a pedirlo con `after()` a los 20 s y 50 s si llegó sin `assignedTo`, y cada mensaje entrante/saliente por webhook
  llama a `refreshIfUnassigned` (`contacts.ts`). Respaldo: la reconciliación diaria.
- Migración `crm_enrichment`: `messages` con `kind` (canal por mensaje), `sender_user_id` (agente),
  `automated` (workflow/bulk/campaign o saliente sin userId), `origin`, `call_status`,
  `call_duration_s` y `meta` (crudo, solo llamadas). `contacts.name`. Tablas `crm_users` (id → nombre,
  de GHL `/users/`), `appointments` (calendarios GHL, ventana -90/+60 días; webhook
  AppointmentCreate/Update) y `sync_state` (cursores). `reconcile-ghl` además carga por lotes 90 días
  de conversaciones (`conv_backfill_cursor` / `conv_backfill_done`, 4 en paralelo); cada corrida sigue donde quedó.
- Recordatorios y avisos a excluir en estadísticas de respuesta: función SQL `is_reminder(body)`
  (migraciones `response_stats`, `more_reminders`, `internal_notices`). Cubre confirmaciones y
  recordatorios de cita ("Entrevista Reclutamiento -", "cita de re(c)lutamiento con", "Le escribimos en
  nombre de", "recordatorio", "min nos vemos"), avisos de taller en vivo ("Ya estamos por comenzar",
  "La sala ya está abierta"), avisos internos al agente ("Recuerda, este cliente", "Tienes un nuevo
  Lead de") y facturas ("INVOICE FOR"). Para excluir uno nuevo, añadir el patrón ahí.
- **Valores por defecto en todo el dashboard:** rango = mes en curso (día 1 → hoy en la zona de quien mira, `resolveRange`, async), y
  campañas = las ACTIVAS en Meta (`resolveCampaignScope`: sin ?camp = activas, `?camp=todas` = todas,
  `?camp=id1,id2` = esas; los enlaces repiten el alcance con `campQuery(scope)`). Atajos: Este mes,
  Mes pasado, 7d/30d/90d (`rangePresets`). Un rango del día 1 dentro de un mes se compara con los mismos
  días del mes anterior (`previousRange`); otro rango, con el período inmediatamente anterior.
  El Resumen muestra un aviso "Pocos datos todavía" solo si el RANGO elegido cubre menos de 7 días
  (inicio de mes o rango corto); nunca con rangos largos como "Mes pasado", aunque haya pocos días con gasto.
  Selector de campañas: etiqueta "Campañas" por defecto (activas marcadas al abrir, se pueden desmarcar;
  sin ninguna marcada = todas). Gráficos diarios del Resumen: clic en un día fija una ficha con enlaces a
  Leads (y Citas / Campañas) de ese día (`capa2-visual/componentes/daily-chart.tsx`).
- Migración `metrics_filters`: filtro por campaña (`?camp=id1,id2`, vacío = todas) en
  `metrics_rollup(..., p_campaigns)` y `leads_by_state(..., p_campaigns)`; selector en `PageHeader`
  (`capa2-visual/componentes/campaign-filter.tsx`). **Cita** = `contact_has_cita(contact)`: cita de calendario
  no cancelada/invalid **o** oportunidad con `appointment_reached_at`; se cuenta por cohorte del lead
  (columna `opps_appointment`, nombre heredado).
- Diagnóstico de campos de estado: `sync_state` guarda `ghl_contact_custom_fields` (catálogo de custom
  fields de contacto: id/nombre/clave) y `diag_unresolved_state_fields` (IDs de custom fields con valor
  en contactos sin estado), para identificar dónde guarda el estado cada formulario.
- Proyecciones: se probó una pantalla de simulación y se retiró a pedido (confusa y poco práctica);
  la tabla `product_values` (migración `product_values`) queda en la DB sin uso. No reintroducir sin pedirlo.
