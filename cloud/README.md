# Plano de control de KioskCast

Nube que coordina, hub de tienda que reproduce. Este directorio **no sustituye** al hub: el hub sigue
siendo el que sirve el vídeo por LAN y el que aguanta sin internet.

Estado: **M1 cerrado**. Un hub real de tienda se enlaza, reporta sus televisores y obedece órdenes
desde el navegador (pausa, seguir, parar, rearmar, volver a buscar el hub) con acuse de vuelta. Queda
pendiente de M1 solo el **instalador de Windows** del hub (arranque automático, reinicio si cae,
bandeja).

## Qué hay

```
cloud/
  packages/db/        esquema Prisma (multi-tenant) + migraciones
  packages/shared/    esquemas de validación compartidos entre API y web
  apps/api/           Fastify: sesiones, hubs, API de borde, comandos, SSE
  apps/web/           Next.js 15: alta, login, consola de pantallas en vivo y de hubs
  docker-compose.yml  Postgres + Redis + MinIO para quien tenga Docker
  infra/              creación de la base de pruebas en el primer arranque
```

## Arranque sin Docker (Windows)

Si no hay Docker, usa un Postgres local o portable y apunta `DATABASE_URL` ahí:

```bash
npm install
cp packages/db/.env.example packages/db/.env            # ajusta DATABASE_URL
npm run db:generate
npm run db:migrate
cp apps/api/.env.example apps/api/.env                  # el mismo DATABASE_URL
cp apps/web/.env.example apps/web/.env.local
npm run dev:api        # API en http://localhost:8787
npm run dev:web        # consola en http://localhost:3000
```

`GET http://localhost:8787/api/health` debe responder `{"ok":true}`. Si el 3000 está ocupado, arranca
la web en otro puerto (`npx next start -p 3100 -w @kioskcast/web`) y añádelo a `WEB_ORIGIN` separado
por coma, que CORS lo lee como lista.

## Arranque con Docker

```bash
docker compose up -d
npm install
cp packages/db/.env.example packages/db/.env
npm run db:generate
npm run db:migrate
npm run dev:api
npm run dev:web
```

## Enlazar un hub de tienda

1. En la consola, **Hubs → Añadir hub**. El token aparece **una sola vez**; en la base queda solo su
   `sha256`. Si se pierde, *Nuevo token* lo cambia sin perder las pantallas.
2. En el PC de la tienda, antes de arrancar el hub:

   ```
   set KIOSKCAST_CLOUD_URL=http://<ip-de-la-api>:8787
   set KIOSKCAST_CLOUD_TOKEN=kc_hub_…
   node server.js
   ```

3. El hub empuja cada 15 s lo que ve. Los televisores aparecen solos en **Pantallas**, con su estado
   (en línea / sin respuesta), el hub al que pertenecen, la IP, el modelo y si están en bucle.

Sin esas dos variables el hub funciona exactamente igual que antes: la nube es opcional.

## Cómo viaja un comando

```
consola ──POST /api/screens/:id/command──▶ API ──cola en memoria──▶ GET /api/edge/commands (hub)
   ▲                                        │                              │
   └────────── 200 / 504 con el error ──────┘◀── POST /api/edge/ack ────────┘  (el hub lo aplica al TV)
```

- El navegador espera el acuse hasta 15 s. Si el hub no contesta, la consola muestra el error; no se
  guarda la orden para más tarde.
- El hub recibe el **id del TV dentro del hub** (`hubScreenId`), no el de Postgres.
- Los verbos son los de la app del TV: `pause`, `play`, `stop`, `watch`, `scan`. `stop` corta también
  el bucle.
- Si el hub no tiene una consulta abierta (se acaba de caer o está reintentando), la orden espera en
  la cola del hub en memoria y caduca con el mismo plazo.

## Rutas

| Ruta | Quién | Qué |
| --- | --- | --- |
| `POST /api/auth/signup` `login` `logout`, `GET /api/auth/me` | navegador | Cuenta y sesión |
| `GET /api/hubs`, `POST /api/hubs`, `POST /api/hubs/:id/token` | navegador | Alta, listado y rotación del token |
| `GET /api/screens` | navegador | Pantallas con estado derivado del último latido |
| `POST /api/screens/:id/command` | navegador | Manda un verbo y espera el acuse |
| `GET /api/events` | navegador | SSE: una foto nueva de las pantallas con cada cambio |
| `POST /api/edge/state` | hub (Bearer) | Lo que el hub ve, cada 15 s |
| `GET /api/edge/commands?wait=` | hub (Bearer) | Consulta larga de órdenes |
| `POST /api/edge/ack` | hub (Bearer) | Acuse de una orden |

## Pruebas

Las pruebas usan su propia base (`kioskcast_cloud_test`) para no tocar la de desarrollo:

```bash
cp apps/api/.env.test.example apps/api/.env.test       # ajusta DATABASE_URL
DATABASE_URL="postgresql://kioskcast:kioskcast@localhost:5433/kioskcast_cloud_test?schema=public" \
  npm run deploy -w @kioskcast/db
npm test
npm run typecheck
```

Veinticinco casos con `node --test`, sin frameworks. Además de lo de M0 (alta, login, sesión en cookie
`httpOnly`, aislamiento entre organizaciones, roles), cubren: token del hub guardado solo como hash,
alta de pantallas por el estado del hub, que el mismo TV no se duplique, nombres repetidos vueltos
únicos, comandos que llegan al hub con su id interno, acuse bueno y acuse fallido, hub desconectado y
el canal SSE con un servidor real.

## Decisiones de esta etapa

- **Una cuenta = una organización.** `User.email` es único global y `orgId` vive en el usuario. Cuando
  haga falta que alguien pertenezca a varias, se añade una tabla `Membership` y se migra; no hace falta
  antes.
- **Sesión en base de datos, no JWT.** El token va en una cookie `httpOnly`; en la base solo se guarda
  su `sha256`. Cerrar sesión es borrar una fila, y revocar es inmediato.
- **La organización se toma siempre de la sesión**, nunca del cuerpo ni de la URL. Es la regla que hace
  que multi-tenant sea multi-tenant.
- **`plan` existe desde el día 1** con valor `free`, para que meter precios después no sea una migración.
- **El servidor de la web reenvía la cookie a mano** a la API: no comparten proceso ni memoria, y la
  sesión no se duplica en dos sitios.
- **Los mismos tokens del portal del hub.** La consola no estrena paleta: claro y oscuro salen de
  `--bg`, `--panel`, `--txt`… y ningún componente lleva un hex suelto.
- **HTTP de consulta larga en vez de WSS.** El plano del producto decía «WSS saliente». Se hizo con
  `GET /api/edge/commands` colgado, que es el mismo modelo (el hub inicia y mantiene la conexión) sin
  dependencias ni Node más nuevo en el PC de la tienda: `fetch` ya viene en Node 18. La reconexión con
  espera creciente (1 s → 30 s) está en `hub/cloud.js`.
- **El estado no se guarda, se deriva.** Hay `lastSeenAt` en `Screen` y en `Hub`; «en línea» es un
  minuto con margen. No hay columna `online` que se pueda quedar pegada en `true`.
- **Las pantallas las crea el hub, no el usuario.** Se reconocen por `(hubId, hubScreenId)`, así que un
  reinicio de cualquiera de los dos no duplica nada. Los nombres chocan entre TVs de fábrica y se
  vuelven únicos en la organización (`TV`, `TV (2)`).
- **La cola de comandos vive en memoria.** Un comando dura segundos; persistirlo obligaría a decidir
  qué hacer con uno de hace una hora al reconectar.
- **SSE y no WebSocket para la consola.** Solo va del servidor al navegador, el navegador ya tiene HTTP
  para mandar y `EventSource` reconecta solo.
