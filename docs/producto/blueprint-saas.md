# KioskCast como producto SaaS — blueprint de producto y diseño

> Entregable de las fases 1–5: análisis competitivo, arquitectura de información, UI/UX, stack y
> wireframes. Escrito para el equipo que ya tiene **KioskCast** en producción (hub Node + app Android
> TV), con la idea de reutilizar lo que ya funciona en vez de empezar de cero.

---

## 0. Resumen ejecutivo y punto de partida real

KioskCast hoy es **un hub por tienda**: un proceso Node que sirve medios, atiende a los TVs por
`/tv/*`, y un portal de una sola pantalla con lista de TVs, grupos, biblioteca de la carpeta local y
un bucle. Es on-premise puro, sin cuentas, sin base de datos, sin nube.

El objetivo SaaS no es reescribir eso: es **subir un plano de control en la nube** y dejar el hub
actual como *agente de borde* (edge) que sigue reproduciendo sin internet. Eso conserva la ventaja
competitiva más difícil de igualar —reproducir con la red caída— y evita tirar el trabajo del player.

```
                    ┌─────────────────────────┐
   navegador ──────▶│  Plano de control (web) │  Next.js + API
                    │  cuentas, playlists,    │  Postgres · S3 · Redis
                    │  programación, informes │
                    └───────────┬─────────────┘
                                │ conexión saliente (el hub inicia)
                    ┌───────────▼─────────────┐
                    │  Hub de borde (hoy)     │  Node, sin dependencias de nube
                    │  /tv/* · /media · caché │  reproduce offline
                    └───────────┬─────────────┘
                                │ mDNS / LAN
                    ┌───────────▼─────────────┐
                    │  TVs Android (hoy)      │  kiosco, mando bloqueado
                    └─────────────────────────┘
```

**Las tres decisiones que ordenan todo lo demás:**

1. **La pantalla es el objeto primario**, no el archivo. Toda la navegación se piensa desde «¿qué
   está viendo este TV ahora y qué debería ver?».
2. **Borrador ≠ publicado.** Se edita libremente y se publica explícitamente, con vista previa de qué
   cambia en cada pantalla. Es la diferencia entre un juguete y una herramienta de operación.
3. **El estado en vivo es un dato de primera clase**: en línea / sin respuesta, último latido, qué se
   emite, desde cuándo. Sin eso no hay confianza y sin confianza no hay SaaS.

**Métrica norte del MVP:** un usuario nuevo publica contenido en su primera pantalla en **< 5 minutos**,
sin leer documentación ni llamar a soporte.

---

## FASE 1 — Análisis competitivo y patrones UX

### 1.1 Tabla comparativa

| Dimensión | **Yodeck** (referencia UI/UX) | **OptiSigns** (contenido y KPIs) | **TelemetryTV** (visual) | **22Miles** (enterprise) | **MAWi** (on-prem) |
|---|---|---|---|---|---|
| Posicionamiento | SMB, autoservicio | SMB/medio, marketplace de apps | Medio/enterprise, creatividad | Enterprise, híbrido | On-prem, video walls |
| Objeto central | Pantalla | Pantalla + app | Zona/canvas | Despliegue/recinto | Salida/video wall |
| Onboarding | Wizard + código de emparejamiento | Wizard + app en el dispositivo | Setup guiado por plantilla | Implementación asistida | Instalación en Windows |
| Modelo de publicación | Playlist → programar → publicar | Igual + apps con datos | Publicar por pantalla/grupo | Flujos de aprobación | Publicar a salidas |
| Fuerza visual | Limpieza, densidad baja | Widgets de datos | Drag-and-drop, plantillas | Potencia/alcance | Control local |
| Debilidad | Editor de diseño simple | UI algo densa en apps | Curva de aprendizaje del editor | Menús profundos, pesado | UI anticuada |
| Permisos | Roles básicos | Roles + scopes | Roles + equipos | RBAC granular | Roles + API |
| Offline | Sí (caché en player) | Sí | Sí | Sí (on-prem) | Sí (por diseño) |

### 1.2 Patrones que hacen buena la UX (y que sí copiamos)

| # | Patrón | Por qué funciona | Cómo se traduce en KioskCast |
|---|---|---|---|
| P1 | **Pantalla como tarjeta con estado** | Responde «¿está viva?» en 200 ms | La fila del TV actual pasa a tarjeta con miniatura del contenido, punto de estado, último latido y qué emite |
| P2 | **Código de emparejamiento de 6 dígitos** | Cero configuración de red para el no técnico | El hub ya se anuncia por mDNS; el código sustituye a «fija la IP con adb» |
| P3 | **Biblioteca única de contenido** | Un archivo, muchas playlists; sin duplicados | La carpeta actual se convierte en biblioteca con etiquetas |
| P4 | **Playlist = lista ordenada con duración por ítem** | Modelo mental de presentación | El «bucle» actual ya es esto: se le añade nombre y persistencia |
| P5 | **Publicar explícito, con resumen del cambio** | Evita sorpresas en producción | Botón *Publicar* con «3 pantallas · 12 archivos · 480 MB» |
| P6 | **Programación por calendario con contenido por defecto** | Qué pasa cuando no hay nada programado | Bloque «siempre» + bloques por franja, con prioridad |
| P7 | **Grupos y etiquetas para operar en lote** | La operación real es por zona, no por TV | Los grupos actuales se mantienen; se añaden etiquetas |
| P8 | **Estados vacíos con una sola acción** | El usuario nuevo no se queda mirando | Ya implementado en el portal: ilustración + una acción primaria |
| P9 | **Previsualización del player** | Ver antes de publicar reduce miedo | Reproductor simulado con la relación de aspecto real del TV |
| P10 | **Actividad/auditoría visible** | Confianza y post-mortem | «Anoche 22:14, María publicó X en Grupo Mostrador» |

### 1.3 Anti-patrones que **no** copiamos

| Anti-patrón | Dónde se ve | Por qué evitarlo |
|---|---|---|
| Menús de 3 niveles para ajustes de dispositivo | 22Miles, MAWi | El 90 % de los ajustes se usan una vez; van a una pestaña «Avanzado» colapsada |
| Editor drag-and-drop como puerta de entrada | TelemetryTV | Excelente para diseño, pero un usuario de tienda solo quiere subir un JPG y que se vea |
| Guardar y publicar como acciones distintas no señalizadas | Varios | Fuente nº 1 de «no se actualizó la pantalla». Un solo botón primario por vista |
| Estado solo por color | Casi todos | Accesibilidad: color + icono + texto («Sin respuesta · hace 12 min») |
| Modal para crear entidades | Muchos | Se pierde el contexto y no se puede enlazar; crear en página propia |
| Exponer códecs/resolución al usuario final | 22Miles | Se valida en la subida y se avisa; no se pide configuración |
| Contadores sin acción | Varios | Un KPI que no se puede clicar para ver el detalle es decoración |

### 1.4 Conclusión competitiva

Yodeck gana por **reducción**: pocas decisiones, lenguaje claro, una cosa por pantalla. OptiSigns gana
por **ecosistema de datos**. TelemetryTV gana por **potencia creativa**. Nuestro hueco no es competir
en editor de diseño ni en marketplace: es **operación fiable de tienda con red mala**, con un modelo
de publicación que no falle nunca y un coste de operación bajo (un hub sirve a varios TVs).

---

## FASE 2 — Arquitectura de información

### 2.1 Sitemap

```mermaid
graph TD
  A[Inicio · Dashboard] --> B[Pantallas]
  A --> C[Contenido]
  A --> D[Playlists]
  A --> E[Programación]
  A --> F[Informes]
  A --> G[Equipo]
  A --> H[Ajustes]

  B --> B1[Detalle de pantalla]
  B --> B2[Grupos y etiquetas]
  B --> B3[Video walls]

  C --> C1[Biblioteca]
  C --> C2[Subidas y cola]
  C --> C3[Plantillas]

  D --> D1[Detalle de playlist]
  D --> D2[Previsualizar]

  E --> E1[Calendario]
  E --> E2[Bloques y prioridades]

  F --> F1[Prueba de emisión]
  F --> F2[Disponibilidad]

  G --> G1[Miembros]
  G --> G2[Roles]
  G --> G3[Invitaciones]

  H --> H1[Organización]
  H --> H2[Hubs de borde]
  H --> H3[Claves de API]
  H --> H4[Auditoría]
```

### 2.2 Navegación

- **Rail lateral** de 240 px (colapsable a 72 px): icono + etiqueta, sección activa con fondo
  `--accent-soft` y barra de 3 px. Máximo **7 entradas primarias**; el resto vive dentro de Ajustes.
- **Barra superior** de 56 px: selector de organización (multi-tenant), buscador global (`⌘K`) que
  busca pantallas, contenido y playlists, campana de alertas, ayuda y menú de usuario.
- **Migas de pan** solo a partir del segundo nivel, nunca en el dashboard.
- **Barra de acción contextual** en el detalle: *Publicar* siempre a la derecha, primario, único.

### 2.3 Módulos: qué ve el usuario y qué puede hacer

| Módulo | Qué ve | Acciones |
|---|---|---|
| **Inicio** | KPIs, rejilla de pantallas con estado, «qué se emite ahora», alertas, actividad reciente | Ir a pantalla, resolver alerta, publicar rápido, ver informe |
| **Pantallas** | Tabla/rejilla con miniatura, estado, último latido, contenido actual, grupo, hub asignado | Añadir, renombrar, agrupar/etiquetar, reiniciar player, capturar pantalla, asignar playlist, ver detalle |
| **Detalle de pantalla** | Pestañas: *Resumen* (mini player + estado), *Contenido* (playlist activa), *Programación*, *Dispositivo* (avanzado), *Registro* | Publicar, pausar, soltar kiosco (equivalente al actual), reasignar hub, borrar |
| **Contenido** | Rejilla de miniaturas con tipo, duración, tamaño, etiquetas, uso («en 3 playlists») | Subir (drag&drop), etiquetar, renombrar, sustituir, ver dónde se usa, borrar con aviso de impacto |
| **Playlists** | Lista de playlists con nº de ítems y pantallas donde se emite | Crear, duplicar, reordenar, duración por ítem, previsualizar, publicar |
| **Programación** | Calendario semanal/mensual por canal (pantalla o grupo) | Crear bloques, definir prioridad, contenido por defecto, copiar semana, resolver solapes |
| **Informes** | Prueba de emisión (qué se emitió y cuándo), disponibilidad por pantalla | Filtrar por rango/pantalla, exportar CSV |
| **Equipo** | Miembros, rol, alcance, último acceso | Invitar, cambiar rol, revocar, reenviar invitación |
| **Ajustes** | Organización, hubs de borde, claves de API, auditoría | Renombrar org, rotar claves, emparejar hub, exportar auditoría |

### 2.4 Roles y permisos (RBAC con alcance)

| Acción | Propietario | Admin | Editor | Operador | Lector |
|---|:--:|:--:|:--:|:--:|:--:|
| Ver pantallas y contenido | ✔ | ✔ | ✔ | ✔ | ✔ |
| Añadir/editar contenido y playlists | ✔ | ✔ | ✔ | — | — |
| Publicar en pantallas | ✔ | ✔ | ✔ | ✔ | — |
| Programar | ✔ | ✔ | ✔ | — | — |
| Comandos de dispositivo (pausa, reinicio, soltar kiosco) | ✔ | ✔ | — | ✔ | — |
| Gestionar miembros y roles | ✔ | ✔ | — | — | — |
| Facturación y borrado de la organización | ✔ | — | — | — | — |

Alcance por rol: *todas las pantallas* o *solo estos grupos/carpetas*. Es el dato que más piden las
cadenas con varias tiendas y lo que evita dar claves de admin a cada encargado.

### 2.5 Multi-tenant

- `organization_id` en **todas** las tablas y en el JWT de sesión; nunca se acepta del cliente.
- Aislamiento del almacenamiento por prefijo `org/<id>/`.
- Límites por plan (pantallas, GB, retención de informes) como columnas de `organizations`.
- Un hub de borde pertenece a **una** organización y se empareja con un token de un solo uso.

---

## FASE 3 — Propuesta de UI/UX

### 3.1 Design system base

**Principios:** densidad baja por defecto · un primario por vista · el estado siempre textual +
icónico + cromático · nada que el usuario no pueda deshacer en un clic.

**Color** — tokens semánticos, ya en uso en el portal y verificados AA:

| Token | Oscuro | Claro | Uso |
|---|---|---|---|
| `--bg` | `#0d1117` | `#f6f8fa` | Fondo de aplicación |
| `--panel` | `#161b22` | `#ffffff` | Tarjetas, tablas, formularios |
| `--panel-2` | `#1b222c` | `#f0f3f6` | Filas alternas, hover |
| `--line` / `--line-strong` | `#2b313a` / `#6a7482` | `#d0d7de` / `#59636e` | Separadores / bordes de campo |
| `--txt` / `--dim` | `#e6edf3` / `#8b949e` | `#1f2328` / `#59636e` | Texto / secundario |
| `--accent` / `--accent-txt` | `#2f81f7` / `#6cb6ff` | `#0969da` / `#0969da` | Relleno y foco / texto de enlace |
| `--ok` / `--bad` / `--warn` | `#3fb950` / `#f85149` / `#d29922` | `#1a7f37` / `#cf222e` / `#7d4e00` | Estado |

**Tipografía** — Inter (variable) con `system-ui` de reserva: 12 / 13 / 14 / 16 / 20 / 24 / 32 px,
pesos 400 / 600. Cifras tabulares (`font-variant-numeric: tabular-nums`) en KPIs y tablas.

**Espaciado** — 4 / 8 / 12 / 16 / 24 / 32 / 48. Radios 6 / 8 / 14. Sombra única `--sombra`.
Movimiento 140 ms `cubic-bezier(.2,.7,.3,1)`; con `prefers-reduced-motion` se anula.

**Iconografía** — **Heroicons v2 (MIT)**: `24/outline` con trazo 1.5 para acciones, `20/solid` para el
rail activo, `16` solo dentro de texto. Prohibido el emoji como icono estructural.

**Componentes** (shadcn/ui como base, Radix por debajo):

| Componente | Regla |
|---|---|
| Botón | Alturas 34 / 40 px, `primario` relleno + foco visible, nunca dos primarios juntos |
| Input / Select | Borde `--line-strong`, `min-height` 40 px, etiqueta arriba, error debajo con icono |
| Card | `--panel` + `--line`, hover con borde de acento, clicable con `role` correcto |
| Tabla | Cabecera `--dim` 12 px mayúsculas, filas 52 px, acciones al hover y siempre en foco |
| Toast | Abajo-derecha, 5 s, con acción *Deshacer* cuando aplica, `aria-live="polite"` |
| Modal | 480 / 640 px, cierre con Esc, foco atrapado y devuelto al disparador |
| Badge de estado | Punto + texto: «En línea», «Sin respuesta · hace 12 min» |
| Skeleton | Solo en carga > 300 ms; nunca spinners de pantalla completa |
| Empty state | Ilustración + una frase + **una** acción primaria |

### 3.2 Layout del dashboard

```
┌──────────────────────────────────────────────────────────────────────────┐
│ [Org ▾]   Buscar ⌘K                       🔔(3)   ?    Ayuda   [Yo ▾]   │ 56px
├──────────┬───────────────────────────────────────────────────────────────┤
│ Inicio ● │  Buenas tardes, David                        [Publicar ▾]     │
│ Pantallas│  ┌──────────┬──────────┬──────────┬──────────┐               │
│ Contenido│  │ 5/6      │ 12       │ 3        │ 2        │               │
│ Playlists│  │ pantallas│ piezas   │ playlists│ alertas  │               │
│ Program. │  │ en línea │ publicad.│ activas  │ abiertas │               │
│ Informes │  └──────────┴──────────┴──────────┴──────────┘               │
│ Equipo   │  ┌───────────────────────────────┬─────────────────────┐     │
│          │  │ Estado de pantallas           │ Qué se emite ahora  │     │
│          │  │ [▶ mini] Mostrador  ● en lí…  │ 14:00 Menú mañana   │     │
│          │  │ [▶ mini] Escaparate ○ hace 12 │ 14:30 Promo fin de… │     │
│          │  │ [▶ mini] Almacén    ● en lí…  │ 15:00 —             │     │
│          │  │ [▶ mini] Caja       ● en lí…  ├─────────────────────┤     │
│          │  │ [+ Añadir pantalla]           │ Alertas             │     │
│          │  └───────────────────────────────┴─────────────────────┘     │
│          │  ┌───────────────────────────────────────────────────────┐   │
│          │  │ Actividad reciente                                    │   │
│          │  │ 22:14  María publicó «Promo» en Grupo Mostrador       │   │
│          │  └───────────────────────────────────────────────────────┘   │
└──────────┴───────────────────────────────────────────────────────────────┘
```

**Reglas del dashboard:** 4 KPIs máximo, cada uno clicable hacia su lista filtrada. La rejilla de
pantallas ordena primero las que fallan. «Qué se emite ahora» es una línea temporal de las próximas
2 h. Si hay más de 12 pantallas, la rejilla pasa a tabla compacta.

### 3.3 Onboarding (< 5 minutos)

1. **Nombre de la organización** (1 campo; se puede cambiar luego).
2. **Primera pantalla**: un código de 6 dígitos que se teclea en el TV (o la URL del hub). En cuanto
   late, la pantalla aparece con estado «En línea» y una animación de confirmación.
3. **Primer contenido**: soltar un archivo o elegir una plantilla. Se valida formato y tamaño aquí,
   no más tarde.
4. **Primera playlist**: se crea sola con ese contenido, con duración sugerida de 10 s.
5. **Publicar** → el TV cambia en vivo y la app muestra «Publicado en 1 pantalla».

Checklist persistente en el dashboard hasta completar los 5 pasos, descartable, con barra de progreso.
Cada paso se puede saltar; saltar nunca bloquea.

### 3.4 Flujos clave

**F1 · Añadir pantalla**
`Pantallas → Añadir` → elegir método (código de 6 dígitos / instalar APK con URL y token) → asignar
grupo y nombre → pantalla en «Esperando conexión» con cuenta atrás → al primer latido pasa a «En
línea» y se ofrece asignar contenido. Si en 3 min no late: tarjeta con causas probables (misma red,
firewall, hub apagado) y botón *Reintentar*.

**F2 · Crear playlist**
`Contenido → Subir` (cola con progreso por archivo, validación de códec y resolución, miniaturas
automáticas) → `Playlists → Nueva` → añadir desde biblioteca (buscador + filtros) → reordenar y fijar
duración por ítem (imágenes) o reproducción completa (vídeo) → **Previsualizar** en marco 16:9 → elegir
destino (pantallas/grupos) → **Publicar** con resumen del cambio.

**F3 · Programar**
`Programación` → seleccionar canal (pantalla o grupo) → pintar bloques en el calendario → cada bloque
pide playlist + prioridad + repetición → detectar solapes («este bloque pisa a *Menú mañana*») con
opción de resolver → definir *contenido por defecto* obligatorio para que nunca quede en negro →
publicar la programación.

**F4 · Video wall**
`Pantallas → Añadir → Video wall` → elegir N pantallas y su disposición (2×2, 1×3, libre) → el sistema
asigna un lienzo y calcula el recorte por pantalla (incluido el ancho de bisel) → asignar contenido por
zona o uno solo a lienzo completo → **sincronizar reproducción** (reloj común + offset) → publicar.
Aviso explícito: si una pantalla del muro se cae, el resto sigue; no hay «muro parcial» silencioso.

**F5 · Usuarios y permisos**
`Equipo → Invitar` → email + rol + alcance (grupos/carpetas) → invitación con caducidad de 7 días →
el invitado entra y ve solo lo suyo → todo cambio de rol queda en auditoría. Revocar es inmediato y
cierra las sesiones activas de ese usuario.

### 3.5 Accesibilidad (WCAG 2.2 AA)

- Contraste ≥ 4.5:1 en texto normal y ≥ 3:1 en texto grande, bordes de campo y anillo de foco, **en
  ambos temas** (ya medido en el portal: mínimo 4.56:1 en texto de acento, 3.65:1 en bordes de campo).
- Objetivos táctiles ≥ 44 px en tablet; ≥ 34 px solo para acciones secundarias de escritorio.
- Navegación completa por teclado, orden de foco igual al visual, `Esc` cierra modales.
- Estado nunca solo por color: punto + icono + texto.
- Cambios de estado anunciados con `aria-live` (el portal ya lo hace en `#log`).
- `prefers-reduced-motion` respetado; sin animaciones de más de 200 ms en operaciones.

---

## FASE 4 — Stack tecnológico recomendado

### 4.1 Frontend

| Pieza | Elección | Por qué |
|---|---|---|
| Framework | **Next.js 15 (App Router) + TypeScript** | Server Components para listas grandes, rutas por módulo, despliegue sencillo |
| Estilos | **Tailwind CSS v4** con los tokens como variables CSS | Mismos tokens que el portal actual; sin deriva de valores |
| Componentes | **shadcn/ui** (Radix) | Accesibles de fábrica, el código es tuyo, no hay dependencia de una librería cerrada |
| Datos | **TanStack Query** + *mutations* optimistas | Estado del servidor con reintentos, caché e invalidación clara |
| Estado UI | **Zustand** | Solo para filtros/paneles; el resto es servidor |
| Formularios | **React Hook Form + Zod** | Validación compartida con la API |
| Tablas | **TanStack Table** | Virtualización y ordenación sin reescritura |
| Tiempo real | **SSE** para estado de pantallas (una vía) y socket solo para el editor colaborativo | SSE es más simple y resiste proxies |
| Iconos | **Heroicons** | Ya en uso; MIT, mismo trazo que el resto |
| Fechas | **date-fns** + `Intl` | Localización es-PA y zonas horarias |

### 4.2 Backend

| Pieza | Elección | Por qué |
|---|---|---|
| API | **NestJS + Fastify** | Módulos por dominio (pantallas, contenido, programación), DI testeable |
| ORM | **Prisma** | Esquema legible, migraciones revisables, tipos compartidos con el front |
| Base de datos | **PostgreSQL 16** | Relacional con integridad real; `jsonb` para ajustes de player; RLS opcional |
| Cola | **Redis + BullMQ** | Miniaturas, transcode, envío a hubs, reintentos con backoff |
| Medios | **S3/MinIO con URLs prefirmadas** + CDN | Subida directa sin pasar por la API; el hub cachea local |
| Procesado | **ffmpeg** en worker | Miniaturas, validación de códec, duración, versión 1080p |
| Tiempo real | **SSE/WS** con presencia por hub | Estado de pantallas casi en vivo sin encuesta agresiva |
| Auth | **Auth.js / better-auth** con `org_id` en sesión | Roles, invitaciones y sesiones revocables |
| Observabilidad | **OpenTelemetry + Grafana + Sentry** | Saber por qué un TV dejó de latir antes de que llame el cliente |
| Infra | **Docker + Fly.io/Render o K8s** según volumen | Empezar simple y barato; escalar por servicio |

### 4.3 El hub de borde (lo que ya tienes)

- Sigue siendo Node sin dependencias de nube; **añade** un cliente saliente con reconexión
  exponencial y un `hub_id` + token. En M1 se implementó con consulta larga HTTP en vez de WebSocket:
  mismo modelo (el hub inicia y mantiene la conexión), sin dependencias ni Node más nuevo en el PC de
  la tienda.
- Recibe *manifiestos de reproducción* (lista de medios + duración + programación ya resuelta) y las
  URLs de descarga; sigue sirviendo `/tv/*` y `/media` igual que hoy.
- **La programación se resuelve en la nube, pero el hub guarda la última válida**: si se cae internet,
  el TV no nota nada. Esto es el foso defensivo del producto.
- El player Android no cambia: misma app, mismo protocolo, mismo bloqueo de mando.

### 4.4 Ruta de migración (sin big bang)

1. **Ahora**: hub + portal actuales (lo que ya funciona).
2. **Hito A**: el hub se registra en la nube y reporta estado; el portal sigue siendo local. Valor:
   visibilidad remota sin tocar el player.
3. **Hito B**: biblioteca y playlists viven en la nube y se publican hacia el hub. Valor: multi-tienda.
4. **Hito C**: cuentas, roles y facturación. Valor: SaaS real.
5. **Hito D**: informes y prueba de emisión. Valor: retención y venta a cadenas.

---

## FASE 5 — Entregables

### 5.1 Análisis UX competitivo

Ver §1.1 (tabla comparativa) y §1.2–1.3 (patrones y anti-patrones).

### 5.2 Sitemap

Ver §2.1 (diagrama) y §2.3 (módulos con acciones).

### 5.3 Wireframes textuales

**W1 · Dashboard** — ver §3.2.

**W2 · Pantallas (lista)**

```
Título: Pantallas                              [Buscar…]  [Filtro: estado ▾]  [+ Añadir pantalla]
Resumen: 5 en línea · 1 sin respuesta · 1 sin contenido asignado
┌─────────────┬──────────────┬──────────────┬──────────────┬────────────┬──────────┐
│ MINIATURA   │ NOMBRE       │ ESTADO       │ EMITIENDO    │ GRUPO      │ ACCIONES │
├─────────────┼──────────────┼──────────────┼──────────────┼────────────┼──────────┤
│ [16:9 thumb]│ Mostrador    │ ● En línea   │ Menú mañana  │ Tienda 1   │ ⋯        │
│             │ Hub: caja-01 │ hace 3 s     │ 14:00–15:00  │            │          │
├─────────────┼──────────────┼──────────────┼──────────────┼────────────┼──────────┤
│ [gris]      │ Escaparate   │ ○ Sin resp.  │ —            │ Tienda 1   │ ⋯        │
│             │ Hub: caja-01 │ hace 12 min  │              │            │          │
└─────────────┴──────────────┴──────────────┴──────────────┴────────────┴──────────┘
Nota al pie: filas sin respuesta primero · clic en fila abre el detalle · selección múltiple con checkbox
para asignar playlist o grupo en lote.
```

**W3 · Detalle de pantalla**

```
‹ Pantallas / Mostrador                     ● En línea · hace 3 s        [Publicar ▾]
┌──────────────────────────┬────────────────────────────────────────────────────┐
│ PREVISUALIZACIÓN 16:9    │ Resumen                                            │
│ (mini player con el      │ · Contenido actual: Menú mañana (ítem 2 de 5)      │
│  contenido real)         │ · Playlist: Promo desayuno · 8 ítems · 1:20        │
│                          │ · Programación: lunes a sábado 07:00–15:00         │
│ [Pausa] [Reiniciar] [⋯]  │ · Hub: caja-01 · 192.168.1.40 · última sinc. 22:14 │
├──────────────────────────┴────────────────────────────────────────────────────┤
│ [Resumen] [Contenido] [Programación] [Dispositivo] [Registro]                  │
│                                                                                │
│ Contenido  → para cambiar: [+ Añadir del biblioteca]  [Crear playlist nueva]   │
│ · Menú mañana        10 s   ✎  ✕                                              │
│ · Promo café         8 s    ✎  ✕                                              │
│ · Vídeo apertura     completo ✎ ✕                                              │
│                                                                                │
│ Cambios sin publicar (2)                                  [Descartar] [Publicar]│
└────────────────────────────────────────────────────────────────────────────────┘
```

**W4 · Programación (calendario)**

```
‹ Programación            Canal: [Grupo Mostrador ▾]   Semana ▾   ‹ 27 oct – 2 nov ›  [+ Bloque]
        │ 07  08  09  10  11  12  13  14  15  16  17  18  19  20  21  22
 Lun 27 │ ███████ Menú mañana █████████████ │ ███ Promo tarde ███ │ ░░ defecto ░░
 Mar 28 │ ███████ Menú mañana █████████████ │ ███ Promo tarde ███ │ ░░ defecto ░░
 Mié 29 │ ███████ Menú mañana ███ ⚠ solape con «Oferta miércoles» ██ │ ░░ defecto ░░
 ...
Leyenda: █ bloque programado  ░ contenido por defecto  ⚠ solape sin resolver
Regla: sin contenido por defecto el sistema no permite publicar la programación.
```

### 5.4 Guía de estilo inicial

| Aspecto | Regla |
|---|---|
| Rejilla | 12 columnas, gutter 24 px, contenedor máximo 1440 px, márgenes 32 px |
| Tono de voz | Directo, en segunda persona, sin jerga técnica. «Publicar en 3 pantallas», no «desplegar artefactos» |
| Números | Cifras tabulares; unidades con espacio fino: `480 MB`, `1:20`, `hace 3 s` |
| Fechas | `dd MMM yyyy`, `HH:mm`, zona del usuario indicada al hover |
| Iconos | Heroicons 24/outline (1.5), 20/solid en navegación activa, 16 en línea de texto |
| Radios | Tarjetas 8, paneles 14, campos 6, píldoras 999 |
| Sombras | Una sola: `0 4px 14px rgba(1,4,9,.45)` en oscuro, dos capas suaves en claro |
| Densidad | Filas 52 px, padding de tarjeta 12–16, separación de secciones 24–32 |
| Estados | Hover = borde de acento · activo = `--accent-soft` · foco = anillo 2 px · deshabilitado = 50 % sin cursor |
| Prohibido | Emoji como icono, más de un botón primario por vista, texto < 12 px, hex fuera de tokens |

### 5.5 MVP priorizado

| # | Feature | Prioridad | Esfuerzo |
|---|---|---|---|
| 1 | Alta autoservicio (correo verificado) + organización + login multi-tenant | **Must** | M |
| 2 | Bibliotecas de contenido con subida y miniaturas | **Must** | M |
| 3 | Pantallas con estado en vivo (latido, qué emite) | **Must** | M |
| 4 | Playlists con orden y duración por ítem | **Must** | S |
| 5 | Publicar explícito con resumen y previsualización | **Must** | M |
| 6 | Hub de borde con conexión saliente y caché offline | **Must** | L |
| 6b | Instalador del hub para Windows: arranque automático, auto-reinicio, bandeja | **Must** | S |
| 7 | Programación semanal + contenido por defecto | **Must** | L |
| 8 | Grupos y etiquetas + acciones en lote | **Must** | S |
| 9 | Roles Admin/Editor/Operador/Lector | **Must** | S |
| 10 | Onboarding de 5 pasos con checklist | **Must** | S |
| 11 | Auditoría de acciones | **Should** | S |
| 11b | Deduplicación por `sha256` y cuota de almacenamiento por organización | **Should** | S |
| 12 | Alertas (sin respuesta > N min, sin contenido) | **Should** | S |
| 13 | Informe de disponibilidad y prueba de emisión | **Could (post-MVP)** | M |
| 14 | Video walls con recorte por bisel y sincronía | **Could** | L |
| 15 | App móvil de administración (lectura + comandos) | **Could** | M |
| 16 | Plantillas de diseño y editor visual | **Won't (v1)** | XL |
| 17 | Integraciones de datos (Sheets, Power BI) | **Won't (v1)** | L |
| 18 | Marketplace de apps | **Won't (v1)** | XL |

**Definition of done del MVP:** un encargado de tienda, sin formación, se da de alta solo, instala la
app, empareja su pantalla y publica una promo en menos de 5 minutos; y al día siguiente ve el estado de
esa pantalla desde su casa. Todo gratis y sin que nadie de soporte haya hablado con él.

---

## Decisiones tomadas (2026-10-30)

| # | Decisión | Consecuencia en el producto |
|---|---|---|
| 1 | **Solo Android. Software puro, sin venta de hardware.** El cliente instala donde tiene la necesidad; pantallas ilimitadas; gratis por ahora | El player es una sola app. El onboarding tiene que ser **autoservicio de verdad**: APK/Play Store + código de emparejamiento, sin visita técnica. Sin facturación en el MVP |
| 2 | **Hub en tienda**, la nube solo coordina | El medio viaja una vez por tienda y se sirve por LAN. Offline deja de ser un plan B y pasa a ser la propuesta de valor |
| 3 | **Multi-tenant desde el día 1** | `org_id` en todas las tablas, aislamiento del almacenamiento, índices únicos por organización. Es la única decisión cara de revertir |
| 4 | **Precio y facilidad primero; informes cuando se revise** | La prueba de emisión se **diseña** ahora (el player debe poder reportar) pero se **implementa** después. El MVP prioriza publicar rápido |

### Lo que estas decisiones habilitan

**Gratis + ilimitado + hub en tienda es una combinación viable**, y no por casualidad: el coste de nube
por cliente cae a manifiestos de pocos KB, autenticación y filas de base de datos. El vídeo no pasa por
la nube de forma recurrente. Si el hub no estuviera en la tienda, este modelo gratuito sería
insostenible en egress.

### Los tres puntos donde aprieta

1. **Almacenamiento de la biblioteca.** El hub está detrás de NAT, así que el navegador no puede subir
   allí directamente. El camino es: subida prefirmada a objeto en la nube → el hub **descarga una vez**
   → el TV lee del hub por LAN. Egress = una copia por tienda y por archivo, no por pantalla.
2. **Deduplicación por contenido.** Con cuentas gratuitas e ilimitadas, el mismo JPG acabará subido por
   cincuenta organizaciones. Guardar por `sha256` del archivo hace que cueste una sola vez. Es barato de
   hacer al principio y caro de meter después.
3. **Abuso.** Gratis e ilimitado atrae altas masivas. No son límites de plan: son **cuota de
   almacenamiento por organización**, límite de tasa en el alta y verificación de correo desde el día 1.

---

## Anexo — Plan de implementación del MVP

Estimación con **un dev full-stack senior**; los hitos marcados ∥ se pueden paralelizar con una segunda
persona. «DoD» es la condición que hay que poder demostrar para cerrar el hito.

| Hito | Alcance | DoD | Semanas |
|---|---|---|---|
| **M0 · Cimiento** | Monorepo (`apps/web`, `apps/api`, `packages/db`, `packages/shared`), esquema Prisma con `organizations`/`users`/`screens`/`groups`, auth con `org_id` en sesión, Docker Compose (Postgres + Redis + MinIO), CI, entornos | Alta de organización + login + pantalla vacía, con pruebas y migraciones reproducibles | 1–2 |
| **M1 · Pantallas en vivo + agente de borde** ∥ | El hub actual se registra, abre una conexión **saliente** con reconexión (consulta larga HTTP, ver §4.3), reporta latido y apps; la nube muestra estado y manda comandos (pausa, seguir, parar, rearmar, volver a buscar) hub→TV. **Instalador del hub para Windows** (arranque automático, reinicio si cae, bandeja) | El TV que ya existe aparece en la nube con estado en vivo y obedece comandos desde el navegador | 3–4 |
| **M2 · Contenido y publicación** ∥ | Subida prefirmada a objeto, dedupe por `sha256`, miniaturas y duración con ffmpeg, biblioteca, playlists, *Publicar* con manifiesto → el hub descarga y cachea | Subir un JPG desde la nube y verlo en el TV; cortar el internet y que siga emitiendo | 3–4 |
| **M3 · Onboarding autoservicio** | Registro con verificación de correo, alta de organización, código de emparejamiento de 6 dígitos, checklist de 5 pasos, guía de instalación del APK con QR, estados vacíos, diagnóstico de «no empareja» | Un usuario nuevo, sin ayuda, publica en su primera pantalla en menos de 5 minutos | 2 |
| **M4 · Programación** | Calendario semanal por canal, bloques con prioridad, contenido por defecto obligatorio, detección de solapes, resolución en la nube y **última programación válida cacheada en el hub** | Programar una semana y que una caída de internet no cambie lo que se ve | 3 |
| **M5 · Equipo, roles y auditoría** | Invitaciones con caducidad, cuatro roles, alcance por grupo, auditoría de acciones, alertas (sin respuesta > N min, sin contenido) | Un Operador publica pero no gestiona miembros; todo queda registrado | 2 |
| **M6 · Endurecer** | Cuotas por organización, límite de tasa en el alta, copias de seguridad, Sentry + métricas, pruebas E2E de los flujos clave, documentación de operación | Simulacro de restauración y prueba de carga con 50 hubs conectados | 2–3 |

**Total: 16–20 semanas con un dev; 10–12 con dos.** Camino crítico: M0 → M1 → M2 → M3. M4 y M5 pueden
solaparse con M6.

**Lo que se puede cortar sin romper el MVP:** video walls, app móvil, informes, plantillas. **Lo que no:**
el instalador del hub y el diagnóstico de emparejamiento, porque son los dos puntos donde un cliente
gratuito se convierte en una llamada de soporte.

**Estado (2026-10-30):** M0 y M1 cerrados en `cloud/`, salvo el instalador de Windows del hub, que
queda para el final de M1. Monorepo con workspaces, esquema Prisma multi-tenant migrado desde cero,
API Fastify con sesión en base y consola Next.js con los tokens del portal. En M1 el hub real se enlaza
por `KIOSKCAST_CLOUD_URL`/`KIOSKCAST_CLOUD_TOKEN`, empuja su estado cada 15 s y atiende comandos por
consulta larga; la consola los manda por SSE y espera el acuse del hub con un tope de 15 s. Probado de
extremo a extremo con el hub de verdad y un TV simulado: el `pause` salió del navegador y llegó al
`/tv/poll` del televisor en 62 ms. Veinticinco pruebas en verde y `tsc` sin errores; CI en
`.github/workflows/cloud-ci.yml`. Redis y MinIO están en el compose pero todavía no los usa nadie:
entran con la cola de trabajos y el almacenamiento de M2.

### Distribución del APK

El APK actual pesa 28 KB, lo que hace viable el *sideload* guiado (descarga por URL + QR + activar
orígenes desconocidos). Es la vía más rápida para empezar. La Play Store (listado compatible con
Android TV) llega cuando el volumen de altas haga que el sideload sea un cuello de botella: exige
política de privacidad, AAB firmado y revisión. Fire TV queda fuera hasta que se decida, porque es otra
tienda.

### Riesgos que estas decisiones amplían

| Riesgo | Impacto | Mitigación temprana |
|---|---|---|
| El PC del cliente se apaga o se rompe | Su pantalla se cae y no es culpa tuya, pero la llamada es tuya | Instalador con arranque automático + alerta de «hub sin conexión» en la nube |
| Alguien registra 40 organizaciones gratis | Coste de almacenamiento y de soporte | Cuota por org, verificación de correo, límite de tasa |
| «No empareja» es el 80 % del soporte | El modelo gratuito no escala | Pantalla de diagnóstico que diga la causa exacta (red, firewall, hub apagado) |
| Android TV vs Fire TV | Dos tiendas de apps | Decidir una sola plataforma en el MVP |

