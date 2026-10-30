# Pendientes

Notas para retomar el trabajo desde otro equipo. Estado al 2026-10-30.

## Dónde quedó todo

- `0ff6b78` — M0 del plano de control: monorepo `cloud/`, esquema multi-tenant, sesiones, consola.
- `ce99cd2` — M1: el hub se enlaza con la nube (estado, latido, comandos hub→TV, SSE en la consola).
- Ambos empujados a `origin/main`. Nada sin confirmar en el árbol.

## Lo que falta de M1

1. **Instalador del hub para Windows** (arranque automático, reinicio si cae, icono de bandeja). Es lo
   único del alcance de M1 que no está hecho. El hub ya corre bien desde `arrancar-hub.bat`; lo que
   falta es convertirlo en servicio/startup de Windows sin consola visible.
2. **Probar con el TV físico de la tienda.** Todo M1 se verificó con el hub real y un TV simulado
   (`POST /tv/register` + `/tv/poll`): el comando `pause` llegó en 62 ms y la consola pasó de
   «Sin respuesta» a «En línea» sola por SSE. Falta repetirlo con el TCL y el Expressluck en la LAN
   de la tienda, incluido el caso de cortar el hub y ver que el TV sigue emitiendo.

## Lo siguiente: M2 · Contenido y publicación

Subida prefirmada a objeto, dedupe por `sha256`, miniaturas y duración con ffmpeg, biblioteca,
playlists y *Publicar* con manifiesto que el hub descarga y cachea. DoD: subir un JPG desde la nube,
verlo en el TV y que al cortar internet el TV siga emitiendo. Redis y MinIO ya están en
`cloud/docker-compose.yml` pero todavía no los usa nadie: entran aquí (cola de trabajos y almacenamiento).
El detalle está en [docs/producto/blueprint-saas.md](docs/producto/blueprint-saas.md).

## Cómo retomar en local

Sin Docker en este PC. Postgres portable en `C:\tools\pgsql16`, datos en `C:\tools\pgdata`, puerto 5433.

```bash
# 1. Postgres (solo si no está ya escuchando en 5433)
/c/tools/pgsql16/bin/pg_ctl.exe -D C:/tools/pgdata -o "-p 5433" -l C:/tools/pgdata/pg.log start

# 2. Nube
cd cloud
npm install
npm run db:generate
npm run db:migrate
npm run dev:api                 # API en http://localhost:8787
npm run dev:web                 # consola en http://localhost:3100
```

- El 3000 lo ocupa otro proyecto: la consola va en **3100**. `WEB_ORIGIN` (en `cloud/apps/api/.env`)
  tiene que incluir `http://localhost:3100`, separado por coma.
- Los `.env` viven en `cloud/apps/api/.env` y `cloud/apps/web/.env.local`; las plantillas
  `.env.example` / `.env.test.example` están al lado. No se versionan.
- Pruebas: `npm test` usa `kioskcast_cloud_test` y la vacía entera al arrancar. Después, `npm run typecheck`.

### Enlazar el hub con la nube

1. En la consola (`/hubs`), crear hub y copiar el token `kc_hub_…` (solo se muestra una vez).
2. Arrancar el hub con las dos variables:

```bash
cd hub
KIOSKCAST_CLOUD_URL=http://localhost:8787 KIOSKCAST_CLOUD_TOKEN=kc_hub_… node server.js
```

Sin esas variables el hub queda igual que siempre: LAN pura, sin nube. Si el hub ya estaba enlazado y
se pierde el token, se rota desde la consola y se reinicia el hub.

## Reglas que siguen en pie

- **Commits** con `David Fragozo <servitecbaq@gmail.com>` puesto con `git config --local`; no tocar el
  global ni reescribir historial empujado.
- `hub/settings.json` y `portable/hub/settings.json` no se versionan ni se leen/pegan en la conversación
  (llevan el hash scrypt, el secreto de sesión y las etiquetas). `media/` tampoco se versiona.
- `hub/` y `portable/hub/` son copias exactas: todo cambio se replica en las dos y se comprueba con
  `diff -q` (CONTRIBUTING §10).
- El vocabulario hub↔TV no se amplía por comodidad: `show`, `clear`, `pause`, `play`, `stop`, `watch`,
  `exit`, `open`, `scan`, `next`. La nube solo emite `pause|play|stop|watch|scan`; `stop` además limpia
  `tv.loop`.
- La organización sale siempre de la sesión, nunca del cuerpo ni de la URL. Los invariantes completos
  están en CONTRIBUTING §6.
