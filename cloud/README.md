# Plano de control de KioskCast

Nube que coordina, hub de tienda que reproduce. Este directorio **no sustituye** al hub: el hub sigue
siendo el que sirve el vídeo por LAN y el que aguanta sin internet.

Estado: **M0 cerrado**. Alta de organización, login, lista de pantallas y aislamiento entre clientes,
con pruebas y migraciones reproducibles. El emparejamiento del TV llega en M1.

## Qué hay

```
cloud/
  packages/db/        esquema Prisma (multi-tenant) + migraciones
  packages/shared/    esquemas de validación compartidos entre API y web
  apps/api/           Fastify: sesiones, organización, pantallas
  apps/web/           Next.js 15: alta, login y consola de pantallas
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

## Pruebas

Las pruebas usan su propia base (`kioskcast_cloud_test`) para no tocar la de desarrollo:

```bash
cp apps/api/.env.test.example apps/api/.env.test       # ajusta DATABASE_URL
DATABASE_URL="postgresql://kioskcast:kioskcast@localhost:5433/kioskcast_cloud_test?schema=public" \
  npm run deploy -w @kioskcast/db
npm test
npm run typecheck
```

Quince casos con `node --test`, sin frameworks. Lo que cubren, y es lo que importa de M0: alta de
organización, login (mismo error con contraseña mala que con correo desconocido), sesión en cookie
`httpOnly`, pantalla vacía, nombre repetido dentro de una organización, **aislamiento entre
organizaciones** (la B no ve nada de la A y ambas pueden tener una pantalla llamada «Mostrador») y
que un rol de solo lectura no pueda crear.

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
