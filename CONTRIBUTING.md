# KioskCast — guía para intervenir el proyecto

Esta guía es para quien llega al repo sin haberlo visto antes, sea persona o modelo de IA. Describe
qué hace cada archivo, qué decisiones están tomadas a propósito y **qué es lo que no hay que tocar**
porque costó días de prueba en equipos reales encontrarlo. Léela entera antes de modificar; el punto
que más daño hace por accidente está en [6. Invariantes](#6-invariantes-no-cambiar-sin-prueba-en-tv-real).

---

## 1. Qué es el sistema

Un kiosco de imagen y vídeo para Android TV en una red local. Dos piezas:

- **hub** (`hub/`): servidor Node en un PC. Sirve el portal web (la persona que manda el contenido)
  y reparte órdenes a los televisores. Sin base de datos, sin servicios externos, sin framework.
- **app del TV** (`tv-app/`): Java puro, sin AndroidX. Se pone a pantalla completa, se queda ahí y se
  reabre sola si alguien pulsa HOME.

Flujo de datos de una pieza de contenido, del clic al píxel:

```
navegador              hub                        TV                  TV
(portal)               (server.js)                (KioskService)       (ShowActivity)
   │  POST /api/send      │                          │                    │
   ├─────────────────────►│                          │                    │
   │                      │  hay un /tv/poll abierto │                    │
   │                      ├─────────────────────────►│  cmd {show,url}    │
   │                      │                          ├───────────────────►│ GET url
   │                      │◄─────────────────────────┤                    │ (descarga
   │                      │   204 siguiente turno    │                    │  el archivo
   │                      │                          │                    │  y lo pinta)
```

El TV **no escucha un puerto**: abre un `GET /tv/poll?wait=45` y lo deja colgado. El hub responde por
esa misma conexión cuando hay algo que mandar (long polling). No hay WebSocket por decisión: ver §7.

Desde M1 el hub puede enlazarse **opcionalmente** con el plano de control de `cloud/` para que las
pantallas se vean y se manden órdenes desde el navegador. Sin `KIOSKCAST_CLOUD_URL` y
`KIOSKCAST_CLOUD_TOKEN` no cambia nada: sigue siendo el hub de LAN de siempre. Ver §4.1.

---

## 2. Mapa de archivos

```
.gitignore              lo que no entra: runtime portable, settings.json, media/, logs
README.md               uso de cara al público (arrancar, instalar, portal)
CONTRIBUTING.md         este documento
arrancar-hub.bat        atajo Windows para hub/

hub/
  server.js             TODO el servidor: auth, portal, API, media, mDNS (~680 líneas)
  cloud.js              el enlace opcional con la nube: empuja estado y atiende comandos
  package.json          ESM ("type": "module"), una sola dependencia: bonjour-service
  public/index.html     el portal (SPA sin framework: un fetch a /api/state y DOM)
  public/login.html     la página de acceso, servida por /login
  public/img/           ilustraciones de unDraw (undraw.co) para los estados vacíos, con los colores del tema
                        oscuro aplicados a mano: se editan ahí, no volviendo a descargarlas
  settings.json         CREADA EN ARRANQUE. Fuera del git. Ver §5.

tv-app/
  build.gradle, settings.gradle, gradle.properties, gradlew[.bat], gradle/wrapper/
  app/build.gradle      versionCode / versionName: el sitio donde se sube la versión
  app/src/main/AndroidManifest.xml   permisos, actividades, receiver de arranque
  app/src/main/java/com/servitecbaq/kioskcast/
    KioskService.java   (423) el lazo con el hub + el vigía que rearma el kiosco
    ShowActivity.java   (320) el lienzo: decodifica, reproduce, traga el mando
    HubClient.java      (176) descubrir el hub por mDNS, recordar y fijar direcciones
    StatusActivity.java  (69) la casilla del launcher: estado + botones y pin manual
    BootReceiver.java    (16) relanza el servicio tras el arranque del TV
  app/src/main/res/     layouts show.xml y status.xml, iconos, strings

apk/KioskCast.apk                 la última compilación publicada (se versiona a propósito)
portable/                         la copia que se lleva en USB: el mismo hub + Node embebido
portable/hub/server.js            DEBE IR CLON DE hub/server.js  → ver §10
portable/hub/cloud.js             DEBE IR CLON DE hub/cloud.js

docs/producto/blueprint-saas.md   rumbo de producto para llevar el hub a SaaS: bench, arquitectura de
                                  información, design system y stack. No es código ni afecta al arranque
cloud/                            el plano de control multi-tenant (API + consola web). No lo toca el
                                  hub: se arranca aparte. Ver cloud/README.md
.github/workflows/cloud-ci.yml    pruebas, tipos y build de cloud/ en cada push
```

---

## 3. Toolchain y arranque

| Para | Hace falta | Verificación |
| --- | --- | --- |
| Correr el hub | Node 18+ | `node --version` |
| Compilar el TV | JDK 17 + Android SDK (`platforms;android-34`, `build-tools;34.0.0`) | `java -version`, `$ANDROID_HOME` |
| Hablar con el TV | platform-tools (`adb`) | `adb version` |

Hub en marcha:

```
cd hub
npm install
node server.js            # imprime http://<IP-lan>:8420
```

Portal con usuario (una sola vez; escribe la contraseña en la terminal, guarda solo el hash):

```
cd hub && node server.js --set-password tuusuario
```

Compilar la APK:

```
cd tv-app
set JAVA_HOME=C:\path\al\jdk-17
gradlew assembleRelease   # → app/build/outputs/apk/release/app-release.apk
cp app/build/outputs/apk/release/app-release.apk ../apk/KioskCast.apk
```

En esta máquina el JDK y el SDK se montaron con `winget install Microsoft.OpenJDK.17` y
`sdkmanager --licenses`. Si el clone no tiene `tv-app/local.properties`, créalo con
`sdk.dir=C:\\...\\Android\\Sdk`: es de cada equipo y está fuera del git.

---

## 4. Protocolo hub ↔ TV

Es todo HTTP/1.1 con JSON en el cuerpo. Cuatro rutas, y **esas cuatro son las únicas abiertas a la
LAN**: `TV_ROUTES` en `hub/server.js:112`. El resto (el portal y todo `/api/*`) exige sesión iniciada —
el hub siempre tiene credencial, sembrada si no la había— y además el token si `KIOSKCAST_TOKEN` está
activo.

| Ruta | Método | Quién | Qué |
| --- | --- | --- | --- |
| `/tv/register` | POST | TV | `{id, name, model, watch, apps}`. Refresca el alta y conserva `queue` y `loop`. |
| `/tv/poll?id=&wait=` | GET | TV | Se queda colgado hasta `wait` s (tope 60). `200 {cmd}` o `204` vacío. |
| `/tv/next?id=` | GET | TV | La pieza siguiente del bucle, al terminar la que estaba. `204` si ya no hay bucle. |
| `/media?f=<rel>` | GET/HEAD | TV | El archivo, con soporte de `Range`. El único binario que viaja. |

Comandos (campo `action`), declarados en `KioskService.java:50-61`:

| `action` | Efecto en el TV | Origen |
| --- | --- | --- |
| `show` `{kind,url,name,loop,dwell}` | Pinta imagen o vídeo. Si `loop:true` pide `/tv/next` al terminar. | `/api/send`, `/api/loop` |
| `clear` | Lienzo en blanco, la activity sigue viva. | portal |
| `pause` / `play` | Pausa y sigue el vídeo. | portal |
| `stop` | Suelta el kiosco: apaga el vigía y sale al launcher. | portal, tecla ATRÁS |
| `watch` | Rearma el vigía y vuelve a pintar. | portal, botón *KioskCast* |
| `exit` | La `ShowActivity` se despide de verdad (`finishAndRemoveTask`). | interno, al soltar |
| `open` `{pkg}` | Abre otra app del TV. | `/api/command` |
| `scan` | Tira la caché de apps y vuelve a registrar. | `/api/command` (Recargar) |
| `next` | Pide la siguiente pieza del bucle. | interno (ShowActivity) |

Idioma de los nombres: el `id` del TV es `Settings.Secure.ANDROID_ID` (`KioskService.deviceId()`).
Es estable, y sobre ese id el portal cuelga nombres y grupos en `settings.json`. **Si cambias cómo se
calcula el id, todos los TV dados de alta se quedan sin nombre y sin grupo** al volver a registrar.

Variables de entorno del hub (todas leídas en `hub/server.js`, arriba del archivo):

| Variable | Defecto | Para qué |
| --- | --- | --- |
| `KIOSKCAST_PORT` | `8420` | Puerto, también para mDNS |
| `KIOSKCAST_TOKEN` | vacío | Token que llevan las cuatro rutas del TV. Sin él, manda quien esté en la red |
| `KIOSKCAST_MEDIA` | `../media` | Carpeta de recursos inicial (luego se elige en el portal) |
| `KIOSKCAST_HOST` | la primera IPv4 no interna | Fuerza la IP que se anuncia al TV |
| `KIOSKCAST_MDNS` | activo | `0` apaga el anuncio: hub silencioso |
| `KIOSKCAST_MDNS_NAME` | `KioskCast hub` | Nombre publicado; hay que cambiarlo si ya hay otro hub en marcha |
| `KIOSKCAST_CLOUD_URL` | vacío | Base de la API de la nube. Vacío = sin enlace, hub de LAN como siempre |
| `KIOSKCAST_CLOUD_TOKEN` | vacío | Token del hub que dio la consola. Solo se guarda su sha256 al otro lado |

### 4.1 Enlace con la nube (opcional)

`hub/cloud.js` se enciende solo si están las dos variables `KIOSKCAST_CLOUD_*`. Sin ellas el hub es
exactamente el de antes. Con ellas empuja cada 15 s lo que ve y mantiene abierta una consulta de
órdenes:

| Ruta de la nube | Quién | Qué |
| --- | --- | --- |
| `POST /api/edge/state` | hub | `{screens:[{id,name,online,mode,model,ip,watch,loop,apps}]}` |
| `GET /api/edge/commands?wait=` | hub | Consulta larga (25 s). `{command:{id,screenId,action}}` o `{command:null}` |
| `POST /api/edge/ack` | hub | `{id, ok, error?}` después de aplicar la orden |

Todo va con `Authorization: Bearer <token>`, nunca con la cookie del portal. Es HTTP de consulta larga
y no WebSocket por la misma razón que el TV: el patrón ya está probado, Node 18 lo trae de serie y el
hub no gana una dependencia. Si la nube no responde, el hub espera con reintento creciente (1 s → 30 s)
y **sigue sirviendo a los televisores**. Las órdenes que acepta desde la nube son `pause`, `play`,
`stop`, `watch` y `scan`; `stop` corta además el bucle. Publicar contenido desde la nube es M2.

---

## 5. Estado y dónde vive

No hay base de datos. El estado se reparte así, y es la pregunta más frecuente:

| Dato | Dónde | Sobrevive a |
| --- | --- | --- |
| Usuario, salt y hash de la contraseña | `hub/settings.json` (`auth`) | reinicios del hub. **Nunca al git** |
| Marcaje de contraseña provisional (`admin` / `admin`) | `settings.json` (`defaultPass`), se siembra si no hay `auth` | reinicios; lo borra el cambio desde el portal o `--set-password` |
| Secreto para firmar la cookie de sesión | `settings.json` (`secret`), se genera solo | reinicios. Borrarlo invalida las sesiones abiertas |
| Carpeta de recursos elegida | `settings.json` (`media`) | reinicios, **no** a otro PC: es una ruta absoluta |
| Nombres y grupos del portal | `settings.json` (`labels`, `groups`) | reinicios |
| Bucle en marcha (lista y cursor) | memoria del proceso (`tv.loop`, `server.js:309`) | nada: al reiniciar el hub hay que volver a montarlo |
| Cola de comandos pendientes | memoria (`tv.queue`) | nada |
| IP del hub conocida / fijada, token, vigía armado | `SharedPreferences "kiosk"` en el TV | reinicios del TV; se pierde con `pm clear` |
| Token del hub para la nube | variable de entorno del PC (`KIOSKCAST_CLOUD_TOKEN`) | nada: el hub no lo escribe en disco |
| Pantallas y estado que ve la nube | Postgres del plano de control (`Screen`, `Hub`) | reinicios de la nube; se rehace con el siguiente empujón del hub |

`settings.json` está en `.gitignore` con `**/settings.json`, así que tampoco entra la de `portable/`.
Si una rama empieza a comportarse raro con la carpeta de recursos, borrar `hub/settings.json` es la
reparación limpia: el hub vuelve al defecto y se re-anuncia.

---

## 6. Invariantes (no cambiar sin prueba en TV real)

Esto es conocimiento que no se deduce leyendo el código; cada punto se pagó con horas de diagnóstico
sobre equipos concretos.

1. **El anuncio mDNS lleva `host: <equipo>.local`** (`server.js:629`). Sin el sufijo `.local`, Android
   lee el PTR y el SRV, pregunta la dirección de un nombre sin punto (`DESKTOP-XXXX`) y no obtiene
   respuesta: el TV se queda en «buscando hubs» para siempre con `resolve fallido 3` en el log.
   `os.hostname()` en Windows viene pelado, de ahí el `.split('.')[0] + '.local'`.
2. **`SYSTEM_ALERT_WINDOW` no se pide desde la app** y es lo único que permite reabrir el kiosco desde
   segundo plano. La notificación con `setFullScreenIntent` **no sirve en un TV**: el sistema solo la
   lanza con el equipo dormido o bloqueado, y un televisor enchufado nunca lo está (probado en el
   Apollo: canal de importancia alta, permiso concedido, y `startActivity` salía
   `isBgStartWhitelisted: false`). Se concede una vez por TV con
   `adb shell appops set com.servitecbaq.kioskcast SYSTEM_ALERT_WINDOW allow`, sobrevive a `install -r`
   y se pierde con `pm clear`. La app no dibuja nada con ese permiso.
3. **Las cuatro rutas de `TV_ROUTES` no se pueden cerrar con la sesión del portal.** El TV no tiene
   navegador ni cookies; si se le exige sesión, deja de registrarse y el portal lo muestra como
   desconectado. La puerta del TV es `KIOSKCAST_TOKEN`, no la contraseña del portal.
4. **El pin a mano caduca a 60 s de silencio** (`HubClient.PIN_TRUST_MS`). Está bien que caduque: un
   TV llevado a otra red pasaría la vida llamando a la IP del hub viejo. No convertirlo en permanente.
5. **El `browse` de mDNS se relanza poco y nada** (`KioskService.loop`, los contadores `idle >= 8` y
   `idle >= 6`). mDNS en estas cajas deja registros muertos: un hub que se reinicia no se vuelve a
   anunciar a un cliente que ya está navegando, así que hay que romper y rehacer el browse; pero un
   browse recién iniciado responde `SERVICE_MISSING` hasta que su caché madura. Los dos contadores
   existen por eso. Bajarlos o quitarlos rompe el reencuentro.
6. **El vigía solo reacciona a una pantalla que fue abandonada** (`ShowActivity.leftAt`,
   `GRACE_MS = 4000`, `TICK_MS = 2000`). Por eso `watch` tiene que pintar a mano cuando el servicio
   acaba de arrancar (`KioskService.apply`, el bloque `arming`): un servicio nuevo nunca tuvo pantalla
   que abandonar. Y por eso `visible()` existe: sin él el vigía relanzaría el lienzo en cada tick.
7. **Abrir otra app suelta el vigía primero** (`KioskService.openApp`). Si no, el vigía recuperaría la
   pantalla a los cuatro segundos y el control parecería estropeado. «KioskCast» lo vuelve a armar.
8. **ATRÁS es la única tecla que hace algo** (`ShowActivity.onKeyDown`). El resto se traga
   (`return true`) para que nadie con el mando congele o salte el contenido. El volumen se deja pasar
   porque no toca la línea de tiempo. No añadir teclas «útiles» sin decidir antes que el kiosco no es
   operable con el mando; es su gracia.
9. **La salida de emergencia sin PC** es Ajustes > Aplicaciones > KioskCast > Forzar parada. Si se
   cambia la arquitectura del servicio, comprobar que esa salida sigue existiendo.
10. **Imágenes: descarga a caché y decodificación reducida al panel** (`decodeDownscaled`,
    `MAX_BYTES = 64 MB`). Son equipos de 918 MB de RAM; una foto de móvil a tamaño completo pide ~40 MB
    de bitmap y tumba la app. `inSampleSize` se duplica hasta caber. No sustituir por una librería de
    caché sin medir memoria en el TV más flojo.
11. **Sin AndroidX, sin librerías en el TV.** `HubClient` usa `android.net.nsd`, el HTTP es
    `HttpURLConnection` y el JSON es `org.json`. Todo a propósito: la APK pesa 28 KB. Añadir
    dependencias grandes (Glide, OkHttp, Retrofit, Coil) es una decisión de arquitectura, no un detalle.
12. **Cada `ResolveListener` tiene que ser objeto nuevo** (`HubClient.newResolve`). `NsdManager` rechaza
    un listener que ya está resolviendo, y el resolve compite contra el anuncio y sale
    `SERVICE_MISSING`: de ahí el reintento con respaldo creciente (`1500 ms * intento`, hasta 4).
13. **El bucle lo consume el TV, lo guarda el hub.** `deliver()` empuja el primero y cada pieza terminada
    pregunta `/tv/next` (`loopCmd`, `server.js:309`). Eso es lo que deja que un vídeo de tres minutos
    dure tres minutos en vez de cortar al `dwell`. No volver a un cron del lado del hub.
14. **No hay comprobación de ruta rara en `/media` y debe seguir habiendo una.** `mediaPath()`
    (`server.js:216`) devuelve `null` si la ruta resuelta escapa de `mediaRoot`, y el static del portal
    hace la misma comprobación en `server.js:611`. Cualquier refactor que mueva el manejo de rutas tiene
    que conservar las dos.
15. **La contraseña nunca toca un archivo de texto claro ni la línea de comandos**: se lee con
    `readline` en `--set-password`, se guarda como `{user, salt, scrypt hash}` y se compara con
    `timingSafeEqual`. Lo mismo para la cookie: payload `base64url` firmado con HMAC-SHA256 y 12 h de
    vida; `Salir` mete el valor en `revoked` porque el enlace firmado es inocuo sin estado.
16. **El id que viaja en un comando de la nube es el del TV dentro del hub**, no el de Postgres. La
    nube guarda los dos (`Screen.id` y `hubScreenId`) y manda el segundo; `tvs.get()` solo conoce ese.
    Mandar el de la nube hace que el comando se pierda con un «ese TV ya no está registrado» que
    parece un fallo del TV. Y los verbos son los de `KioskService`, no una lista nueva: si la nube
    necesita otro, primero se implementa en el player.

---

## 7. Decisiones de arquitectura y sus alternativas

Están tomadas, no son accidentales. Cambiarlas requiere una razón del tamaño de la decisión.

- **Long polling en vez de WebSocket.** El hub decide cuándo hay orden y el TV mantiene una conexión
  abierta (`wait=45`, con `readTimeout` de 70 s en `KioskService.request`). Un WebSocket exigiría
  biblioteca en el TV (invariante 11) y gestión de reconexión propia, y no ahorra nada en una red con
  dos o tres televisores.
- **El enlace con la nube repite ese patrón.** `hub/cloud.js` mantiene un `GET /api/edge/commands`
  colgado contra la nube y empuja el estado cada 15 s. No es WSS: el hub corre en un Windows cualquiera
  con Node 18, donde `fetch` ya viene, mientras que un cliente WSS añadiría dependencia y reconexión a
  mano sin cambiar nada de lo que se ve. La nube cierra el comando a los 15 s si no llega el acuse y la
  consola lo cuenta como error; no hay cola en disco a propósito.
- **Un solo archivo `server.js`.** Auth, portal, API, streaming y mDNS en ~590 líneas. Separate en
  módulos si crece, pero hoy el ciclo completo cabe en la vista de un revisor.
- **Portal sin framework** (`public/index.html`): un `fetch` a `/api/state` cada pocos segundos y DOM
  directo. No hay build del frontend; editar el HTML y recargar es el flujo.
- **El `Range` de `/media` es para el decodificador del TV**, no para seeks del usuario: `VideoView`
  pide cabeceras y rangos para arrancar el archivo sin tenerlo entero. El tope de 4 MB por rango está
  en `streamFile` (`server.js:338`).
- **Sin autoarranque garantizado tras reinicio del TV.** En el TCL probado, `TclAppBoot` corta el
  `BOOT_COMPLETED` con `callee_does't_have_OP_AUTO_START_permission`; en el Apollo sí arranca solo.
  `BootReceiver` es lo máximo que se puede hacer sin firma de sistema.

---

## 8. Recetas de cambio frecuente

**Añadir un comando nuevo al TV** (p. ej. brillo, o un segundo monitor):

1. `hub/server.js` — una rama en `/api/command` (o una ruta nueva si necesita argumentos propios) que
   llame a `deliver(id, { action: '…' })`. Si va a un grupo, usa `targetsOf(b.target)`.
2. `tv-app/.../KioskService.java` — constante `static final String` junto a las de arriba, rama en
   `apply(cmd)`. Devolver pronto si el comando no pinta nada (ejemplos: `SCAN`, `NEXT`, `OPEN`).
3. `hub/public/index.html` — el botón, dentro del panel del destino marcado.
4. Compilar, `adb install -r`, y probar contra un hub en marcha. Un comando que el TV no reconoce se
   traga en silencio (`apply` termina en `paint(cmd)`), así que comprueba el log:
   `adb logcat -s KioskCast/svc KioskCast/show KioskCast/hub`.

**Añadir campo al estado del TV** (`/api/state`): el objeto que se arma en `server.js:433` sale del
mapa `tvs`; para que el TV lo rellene hay que aceptarlo en `/tv/register` (`server.js:387`) y mandarlo
en `KioskService.register()`. Recordar que `register` conserva `queue` y `loop` de la alta anterior.

**Cambiar la carpeta de recursos por defecto**: es `readSettings().media || KIOSKCAST_MEDIA ||
../media` en `server.js:20`. Si un despliegue tiene `settings.json` con `media` vieja, esa línea gana
sobre la variable de entorno. Borrar `settings.json` o `/api/root` con la ruta nueva lo arregla.

**Cambiar el nombre o el id del TV en el portal**: lo que se guarda es `labels[ANDROID_ID]`; el TV
reporta `Build.MODEL` como `device` y el portal lo pisa con la etiqueta. No hay que tocar el TV.

---

## 9. Probar los cambios

El portal y `/api/*` se comprueban sin TV, con el hub en marcha. **Ojo: `/api/send` y `/api/loop`
responden `ok:false` si no hay ningún TV registrado**, así que para una prueba de humo primero hay que
engañar al hub con un alta falsa:

```
curl -X POST localhost:8420/tv/register -H 'Content-Type: application/json' \
     -d '{"id":"tv-prueba","name":"Mueca"}'

curl 'localhost:8420/api/state?token='                 # sin token si KIOSKCAST_TOKEN está vacío
curl 'localhost:8420/api/media?dir='                   # listado de la carpeta de recursos
curl -X POST localhost:8420/api/loop -H 'Content-Type: application/json' \
     -d '{"target":"tv-prueba","paths":["foto.jpg"],"dwell":5}'
```

Con `KIOSKCAST_TOKEN` activo, ese `?token=` es obligatorio en todas las rutas, incluidas `/api/*`.
Con credencial de portal guardada, `/api/state` devuelve `401 {"error":"sesión"}` salvo que lleves la
cookie: `curl -b "$(cat cookie.txt)"`. Para una prueba rápida, arranca el hub sin credencial.

En el TV:

```
adb connect 192.168.40.12:5555
adb install -r apk/KioskCast.apk
adb shell monkey -p com.servitecbaq.kioskcast -c android.intent.category.LEANBACK_LAUNCHER 1
adb shell dumpsys activity services com.servitecbaq.kioskcast   # ¿KioskService vivo?
adb shell dumpsys notification | grep -i kiosk                   # el texto de estado (setStatus)
adb logcat -s KioskCast/svc KioskCast/show KioskCast/hub
```

La casilla **KioskCast** del launcher abre `StatusActivity`, que arranca el servicio, muestra el estado
en vivo y tiene *soltar* / *rearmar* / *reintentar*. Es el diagnóstico que no necesita PC.

Comprobaciones mínimas antes de dar un cambio por bueno, si hay un TV a mano:

- [ ] HOME → el kiosco vuelve solo en ~4-6 s (invariante 2 y 6).
- [ ] Mando: play, pausa, avance y menús no hacen nada; volumen sí; ATRÁS suelta el kiosco.
- [ ] Vídeo largo: se reproduce entero y luego pide la pieza siguiente del bucle.
- [ ] Imagen: dura los segundos del `dwell`.
- [ ] Portal: nombre, grupo y apps sobreviven a un reinicio del TV y a uno del hub.
- [ ] Reiniciar el hub: el TV se re-registra solo sin tocar adb.

Sin TV físico, dilo explícitamente al entregar el cambio: el código puede estar correcto y el
comportamiento del kiosco sin verificar.

---

## 10. La copia `portable/`

`portable/` es el mismo hub con Node embebido, para llevar en memoria USB y arrancar sin instalar nada.
**Duplica el servidor**: `portable/hub/server.js` y `portable/hub/public/*` son clones de `hub/` y la
copia que está en marcha en la tienda es esta, no `hub/`.

Fuera del git a propósito (ver `.gitignore`): `node.exe` (90 MB, GitHub lo rechaza), las DLL del
redistributable de Visual C++, `portable/media/` y los `settings.json`. Para rehacer la copia desde un
clone limpio:

1. Copiar `hub/` a `portable/hub/`, y `hub/public/` a `portable/hub/public/`.
2. `npm install --omit=dev` **dentro** de `portable/hub/` (no hace falta si se arranca con el Node del
   sistema, pero la copia lleva sus `node_modules` porque viaja).
3. Descargar un Node para Windows de la versión mayor que se use y soltar `node.exe` más
   `vcruntime140.dll`, `vcruntime140_1.dll` y `msvcp140.dll` en `portable/` (las DLL vienen del
   redistributable VC++ 2015-2022 x64; están junto al `node.exe` descargado en algunas variantes).
4. Copiar la APK a `portable/apk/` con el nombre que se reparte.
5. Actualizar `portable/LEEME.txt` si cambia algo que ve el operario.

Cualquier arreglo en `hub/server.js` que necesite llegar a la tienda **tiene que copiarse a
`portable/hub/server.js`** (y `hub/cloud.js` a `portable/hub/cloud.js`); no hay mecanismo que los
sincronice. `fc /b hub\server.js portable\hub\server.js` (o `diff`) es lo que deja ver si fueron alguna
vez a la vez.

---

## 11. Seguridad

El hub sirve cualquier archivo de la carpeta de recursos a quien esté en la red y `/api/folders`
navega por el sistema de archivos del PC anfitrión (letras de disco incluidas). Con `KIOSKCAST_TOKEN`
vacío, **toda la LAN manda sobre los TVs**. Por eso:

- Este repo es **privado**. No publicar sin decisión explícita.
- `**/settings.json` fuera del git: hash, secreto de sesión, nombres y grupos. Comprobar antes de cada
  push: `git ls-files hub/settings.json portable/hub/settings.json media/` debe salir vacío.
- En una red que no sea de confianza (tienda con wifi abierto, oficina con invitados), arrancar con
  `KIOSKCAST_TOKEN` y con credencial de portal (`--set-password`). El token va en la query de las rutas
  del TV y del portal: es HTTP en claro dentro de la LAN, no protege del sniffing, solo del vecino
  despistado. No enlazar el hub a una red inalámbrica pública.
- El límite de intento de contraseña es por IP, 5 fallos → 5 minutos (`attempts`, `server.js:95`), y
  vive en memoria. No es un cortafuegos.
- **El hub nace con `admin` / `admin`.** Se siembra en el arranque cuando `settings.json` no trae
  `auth` (`server.js:50`) para que el portal no quede abierto a la LAN, y `defaultPass` queda a `true`
  hasta que se cambie. El cambio va por `/api/password` (`server.js:567`): pide la sesión del portal
  **y** la contraseña actual —una cookie robada en un mostrador no basta para apropiarse del hub—,
  exige ocho caracteres, retira la cookie vieja y reescribe el hash con un salt nuevo. La contraseña en
  sí no se escribe en ningún archivo. Recuperación: `--set-password`, que además limpia `defaultPass`.
- Si se añade TLS, autenticación o exposición a Internet, es un cambio de diseño: hay que revisar
  `needsLogin`, `authorized`, `TV_ROUTES` y el origen de las URLs que se mandan al TV (`mediaUrl`).

---

## 12. Fallos ya vistos, por si ahorran tiempo

| Síntoma | Causa y qué mirar |
| --- | --- |
| TV en «buscando hubs» para siempre, log con `resolve fallido 3` | Falta el `.local` en el anuncio mDNS (invariante 1) o el switch no deja pasar multicast → fijar con `--es host` |
| Hub en marcha, portal vacío | Otro hub anunciándose con el mismo nombre: `KIOSKCAST_MDNS_NAME`, o `KIOSKCAST_MDNS=0` para el de prueba |
| TV aparece «en línea · kiosco suelto» | Vigía desarmado: `stop`, una app abierta desde el portal, o falta el app-op (invariante 2) |
| El kiosco no vuelve tras HOME | No se dio `SYSTEM_ALERT_WINDOW`, o alguien hizo `pm clear` |
| `adb install` falla con `INSTALL_FAILED_UPDATE_INCOMPATIBLE` | La APK de la máquina firma con otra clave debug: hay que desinstalar el TV antes. La 1.1 (versionCode 2) se firmó con clave distinta de la 1.0 |
| `el hub rechazó el registro (falta el token)` | `KIOSKCAST_TOKEN` en el hub y el TV no lo tiene → re-pasar con `--es token` en el `am start` |
| Portal dice «sin permiso para leer esa carpeta» | `/api/folders` sobre una ruta que el proceso no puede abrir |
| El bucle desapareció | El hub se reinició: los bucles viven en memoria (§5) |
| El contenido no carga tras mover el USB | `settings.json` guarda la ruta absoluta del PC viejo → borrar `hub/settings.json` |

---

## 13. Cómo trabajar en el repo

- **Ramas por cambio**, `main` siempre instalable. Un PR pequeño por cosa.
- Commits en español, imperativo, con el *por qué* en el cuerpo. Sin comentarios de código nuevos salvo
  que expliquen una restricción que no se vea (así están escritos los que hay, en inglés).
- No subir `settings.json`, `media/`, logs, ni el runtime de `portable/`. Si un cambio necesita una
  carpeta de recursos de ejemplo, documentar cómo crearla, no commitear archivos.
- Al tocar la app: subir `versionCode` y `versionName` en `tv-app/app/build.gradle` **y** compilar la
  APK a `apk/KioskCast.apk`, que es la que se reparte por USB en la tienda. La versión publicada en
  `apk/` es la fuente de verdad de lo que está en los televisores.
- Al tocar `hub/`: portar el cambio a `portable/hub/` (§10) o decir en el PR que no se portó.
- La firma es la de depuración de cada máquina; **una APK firmada con otra clave no se actualiza
  encima** sobre la anterior. Si hay varios TVs en producción, decidir la clave una vez y guardar el
  keystore fuera del repo.
