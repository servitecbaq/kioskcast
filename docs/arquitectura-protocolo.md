# KioskCast — Arquitectura y protocolo

Sistema de señalización digital local y gratis: un **hub** (servidor en la LAN) que
controla una o varias **pantallas** (APK kiosco en TV / caja Android) y un **panel web**
para operarlo todo desde el navegador. Nada pasa por internet: medios, comandos y estado
circulan solo por la red local.

Todo lo de este repo está bajo **GPL-3.0** (`LICENSE`, con el aviso en `NOTICE`): usar, copiar y
modificar es libre; quien reparta el programa —el instalador, la APK o una copia con cambios—
publica los suyos bajo la misma licencia.

## Piezas

| Pieza | Tecnología | Dónde |
|---|---|---|
| Hub | Node.js (ESM) + Express 4 + ws 8 + better-sqlite3 + multer + dgram | `hub/server.js`, puertos 8421 (HTTP+WS) y 8422 (UDP) |
| Panel | HTML+JS+CSS de un solo archivo, sin CDN, marca Servitecbaq | `hub/public/index.html` |
| APK | Kotlin + Media3 ExoPlayer 1.4.1 + OkHttp + Coroutines | `tv-app/` (minSdk 26, target 34) |

El hub guarda todo en SQLite (`hub/data/kioskcast.db`), las capturas de pantalla en
`hub/data/shots/` (una por pantalla, la última) y los medios en `hub/public/media/`. Un
secreto de 64 hex (`hub/data/hub-secret.json`) se genera solo en
el primer arranque y se imprime por consola; identifica al hub frente a las pantallas.

## Diagrama de flujo

```
  TV/APK                      HUB (LAN)                        PANEL (navegador)
    │                              │                                │
    │  UDP broadcast 8422          │                                │
    │  "KC_DISCOVER" ─────────────►│  responde {type:kioskcast-hub, │
    │◄─────────────────────────────│   host, httpPort, wsPath,      │
    │   guarda IP + secreto        │   secret}                      │
    │                              │                                │
    │  WS ws://hub:8421/ws         │                                │
    │  header X-Kiosk-Secret ─────►│  sin header ──► es un panel    │
    │  hello {deviceId,name,model, │                                │
    │          pairCode}           │                                │
    │◄─ registered {ok,heartbeatMs}│  si ya está en `screens`       │
    │◄─ pairing {code,caducaEn}    │  si es nueva: queda pendiente  │
    │                              │                                │
    │  heartbeat cada 30 s ───────►│  ping WS cada 30 s             │
    │  {foregroundApp,currentHash, │  sin señal 90 s → fuera        │
    │   volume}                    │                                │
    │                              │                                │
    │                POST /api/screens/broadcast ◄──────────────────│
    │                (o /api/screens/:id/command)                   │
    │◄─ command {id,action,playlist?,pkg?,op?} ───────────────────────│
    │                              │                                │
    │  GET /media/<pieza> ────────►│  (descarga solo si la URL       │
    │  sha256 == hash esperado     │   apunta a la IP del hub       │
    │  guarda en caché por hash    │   registrado)                  │
    │                              │                                │
    │  state (inmediato tras un    │                                │
    │  comando de control) ───────►│  push «screens» al panel       │
    │  shot {id,data:base64 jpg}──►│  hub/data/shots/<id>.jpg       │
    │                              │  GET /api/shot/:id ◄───────────│
    │                              │                                │
    │  ack {id,ok,message?} ──────►│  log + push al panel ──────────│
    │                              │                                │
    │  BUCLE: vídeo tras vídeo     │                                │
    │  (ExoPlayer) e imagen N s    │                                │
    │  (ImageView) — infinito      │                                │
```

## Descubrimiento UDP

- Puerto **8422**, mensaje de ida: texto plano `KC_DISCOVER`.
- Respuesta (JSON por UDP):

```json
{ "type": "kioskcast-hub", "name": "HUB-PC", "host": "192.168.1.40",
  "httpPort": 8421, "wsPath": "/ws", "secret": "64 hex" }
```

La APK guarda host + secreto (SharedPreferences) y a partir de ahí conecta directo a esa
IP. El botón «Buscar» del panel de configuración vuelve a lanzar el broadcast; también
hay campo de IP manual.

## Canal WebSocket (`/ws`, puerto 8421)

Dos clases de conexión, distinguidas por el header **`X-Kiosk-Secret`** (los navegadores
no pueden enviar headers propios en un WebSocket, así que su ausencia es fiable):

- **Con header correcto** → es una pantalla (TV).
- **Sin header** → es un panel; tiene que llevar la cookie de sesión o se cierra con `4003`.
  Cada panel recibe **su** proyección (`mensajePara()`), no el estado global: el admin ve todas
  las tarjetas con `nivel: 'usar'`, un usuario sólo las concedidas y cada una con su nivel, los
  `ack` llegan únicamente si afectan a una pantalla suya, y el registro en vivo (`log`) es del
  admin. La biblioteca (`media`, `media_index`) es compartida: todos la ven, no todos la tocan.

### TV → Hub

Handshake (primer mensaje, antes de 5 s, si no: cierre 4001):

```json
{ "type": "hello", "deviceId": "android-…", "name": "TV Sala", "model": "TCL C06",
  "pairCode": "4821" }
```

El `pairCode` lo saca la APK (`SecureRandom`, cuatro dígitos) en cada conexión en la que no se
tiene reconocida, y se manda siempre: el hub lo ignora si la pantalla ya está en `screens`, así
que el aparato no tiene que llevar la cuenta de si está dentro o fuera.

Si el `device_id` ya tiene fila, el hub registra la conexión y responde:

```json
{ "type": "registered", "ok": true, "heartbeatMs": 30000 }
```

Si no la tiene, **no registra nada**: deja la pantalla en la lista de pendientes y responde:

```json
{ "type": "pairing", "ok": true, "code": "4821", "caducaEn": 900000 }
```

El socket se queda abierto y el TV muestra el número en grande (a partir de la 2.25, solo después de
que un humano haya elegido el hub —véase más adelante—). Nadie entra en el hub
por tener el secreto y la IP: hace falta que el administrador escriba ese código en el panel
(`POST /api/enlace`), y ésa es la prueba de que alguien está delante del televisor. A los 15 minutos
sin código el hub cierra con **4007**; la APK no lo cuenta como fallo de red — reconecta enseguida,
saca un número nuevo y vuelve a pedir enlace, sin que nadie toque el aparato. Un `hello` sin código
válido se cierra con **4006**, y eliminar una pantalla (`DELETE /api/screens/:id`) también cierra su
socket con **4006**: al siguiente anuncio la pantalla será desconocida y pedirá código otra vez.

Con `pairing` la APK limpia el contador de intentos y calla el aviso de «hub perdido»: el hub está
ahí, lo que falta es el enlace. Y suelta la pantalla: para el bucle, quita `kiosk_hold` y retira la
ventana superpuesta, porque esa emisión ya no tiene dueño y su ventana —`TYPE_APPLICATION_OVERLAY`,
por encima de cualquier Activity— dejaría sin ver el código que hay que escribir en el panel.

Dos detallecitos hacen que esto funcione, y los dos se midieron en un Apollo con la 2.23:

- Los eventos del canal (`pairing`, `registered`, `media_index`, la apertura del socket) se entregan
  **en el hilo principal**. OkHttp llama a sus callbacks en el hilo del lector, y ExoPlayer y
  WindowManager rechazan las llamadas desde otro hilo: el corte se quedaba a medias —dejando el
  candado del kiosco puesto— y la excepción se llevaba el socket puesto, con lo que el TV reconectaba
  una vez por segundo y el código caducaba antes de que nadie lo leyera.
- Una pantalla pendiente también manda `playback` (el aviso de una pieza que no pintó) y `ack` (un
  comando que llegó justo antes del borrado). El hub los acepta sin devolverla a la lista de
  desconocidas; si los tomara por `hello` inválido cortaría con 4002 y se montaría el mismo bucle.

Y cuando el hub cierra con **4006** —«te borré»— la APK no espera a la reconexión siguiente ni a los
50 minutos sin contacto: libera emisión, candado y superposición en ese instante, que es lo que
devuelve el mando al televisor.

Dónde se ve ese número depende de quién eligió el hub (regla de la 2.25). `AgentService` guarda
`hubElegidoAqui`, que se pone a `false` en cada arranque y a `true` únicamente cuando la búsqueda por
red o la IP escrita a mano dan con un servidor; el flag viaja como segundo argumento de
`Ui.pairing(codigo, grande)`. Con `grande = false` —la app conectó sola con el servidor que tenía
guardado— el panel de ajuste queda visible y el código se pinta dentro, en `pairing_code_inline`, por
encima del campo de la IP y del botón **Buscar hub en la red**: si el hub de verdad está en otro
segmento, ese número es del servidor equivocado y lo único útil es poder reescribir la IP. Con
`grande = true` el código llena la pantalla, que ya no tapa nada porque el hub correcto está elegido.
Cada descubrimiento explícito crea un cliente nuevo, así que el hub manda un código nuevo: el que se
lee a pantalla entera es siempre el del servidor al que se acaba de apuntar el TV.

Heartbeat (cada 30 s; actualiza `foreground_app`, `current_hash`, `volume`, `kiosk_hold`,
`paused` y `last_seen`):

```json
{ "type": "heartbeat", "foregroundApp": "com.servitecbaq.kioskcast", "currentHash": "a3f9…",
  "volume": { "level": 8, "max": 15, "muted": false }, "kioskHold": false, "paused": true }
```

`paused` es lo que convierte el **⏸** del panel en un interruptor: el hub pinta el botón en el lado
en que está la pantalla (▶ ámbar si está congelada) y el mismo comando reanuda. Una APK anterior no
manda el campo y la columna se queda en `0`: el hub no puede saber si está congelada, así que da por
hecho que no lo está.

`state` es exactamente el mismo mensaje, pero lo manda la APK **justo después de cada ack**
(así el panel ve al instante la pieza nueva, el volumen resultante o el hecho de que un
STOP dejó `currentHash` vacío). El hub acepta ambos, y solo `state` empuja la lista al
panel: así el heartbeat no inunda el WebSocket con refresco de tarjetas. Un `currentHash`
`null` **limpia** la columna; solo se ignora cuando el campo no viene en el mensaje.

Ack de comando:

```json
{ "type": "ack", "id": "c42", "ok": true, "message": "lista en bucle (4 piezas)" }
```

Respuesta a `LIST_APPS`:

```json
{ "type": "apps", "id": "c43", "apps": [ { "pkg": "com.…", "label": "YouTube" } ] }
```

Respuesta a `SCREEN_SNAP` (`data` es el JPEG en base64, una sola pieza, sin prefijo):

```json
{ "type": "shot", "id": "c44", "mime": "image/jpeg", "data": "/9j/4AAQSkZJRg…" }
```

El hub descarta lo que no sea JPEG (`FF D8`) o pese más de 3 MB; lo que acepta se guarda
en `hub/data/shots/<deviceId>.jpg` (un archivo por pantalla, siempre la última captura),
se marca `shot_at` y se registra en el log.

### Hub → TV

Comando (todo comando se confirma con ack; sin ack en 30 s el hub registra
«sin respuesta»):

```json
{ "type": "command", "id": "c42", "action": "PLAY_LOOP",
  "playlist": [ { "name": "oferta.png", "url": "http://192.168.1.40:8421/media/oferta.png",
                  "hash": "sha256…", "type": "image" } ] }
```

Acciones y sus campos adicionales (el hub las valida antes de enviar; un payload inválido
responde 400 y nunca llega a la pantalla):

| Acción | Campos | Qué hace en la APK |
|---|---|---|
| `PLAY_LOOP` | `playlist: [{name,url,hash,type}]` | descarga/verifica por hash y arranca el bucle |
| `STOP` | — | detiene el bucle y vuelve al panel de configuración |
| `PAUSE` | — | congela el bucle en curso y, si ya estaba congelado, lo reanuda (el TV responde con su `state` y el `paused` nuevo) |
| `RELOAD_AGENT` | — | reinicia el servicio WebSocket de la APK |
| `LIST_APPS` | — | responde `apps` con las lanzables del TV |
| `LAUNCH_APP` | `pkg` (`com.vendor.app`) | lanza esa app con `getLaunchIntentForPackage` + `NEW_TASK` |
| `VOLUME` | `op` (`up`/`down`/`mute`/`unmute`/`set`), `steps` 1-25 en up/down, `value` 0-100 en `set` | mueve la ganancia del reproductor y responde el porcentaje en `state` |
| `SCREEN_SNAP` | — | captura el fotograma del `TextureView` si hay vídeo, y si no su ventana con `PixelCopy`; responde `shot` |
| `KIOSCO` | `on` (`true`/`false`, sobreentiende `true`) | sujeta o suelta la pantalla del TV: mientras está sujetado, un vigilante de 2 s devuelve el kiosco cada vez que otra app se pone delante |

`LAUNCH_APP`, `VOLUME`, `SCREEN_SNAP` y `KIOSCO` afectan a una sola pantalla: se mandan por
`/api/screens/:id/command` (el panel los expone en las tarjetas, no en la emisión global).
El estado sujetado lo manda siempre el TV en `state` (`kioskHold`), así que el candado del
panel refleja lo que el aparato está haciendo y no lo que se le pidió.

**Por qué hace falta sujetar (v2.7).** En el TCL no se puede autoarrancar (ver
«Autoarranque con el TV encendido») ni subir una Activity desde segundo plano, así que el
control del TV tiene que salir de la propia APK mientras esté viva: con el kiosco sujetado,
la superposición se monta aunque el TV esté usando otra app, y al soltar desaparece. Es lo
que sustituye a cualquier apaño por adb. Dos matices medidos: `STOP` con el kiosco sujetado
para el bucle pero **no** suelta la pantalla (para eso está `KIOSCO off`), y si el panel
lanza una app con `LAUNCH_APP` se le respeta el minuto de tregua antes de que el vigilante
recupere el kiosco.

Cada pieza de `PLAY_LOOP` dura lo que manda su propio
contenido: el vídeo hasta el final y la imagen animada se mueve a su velocidad de
fotogramas. Android no expone la duración total de una animación de imagen, así que
cada imagen ocupa un hueco interno de 8 s (`IMAGE_MS` en `LoopPlayer.kt`); ya no existe
parámetro de segundos por imagen en el protocolo.

### Supervisión

Hub hace ping WS cada 30 s; si una pantalla lleva 90 s sin señal, se la marca
desconectada. El panel lo muestra en vivo (`online`/`lastSeen`).

## Control de la pantalla desde el panel

Es la parte donde el sistema operativo pone límites reales; conviene tenerlos claros antes
de prometer nada a un cliente.

- **Qué app está al frente** (`foregroundApp`). Con Android 10+, `getRunningTasks()` solo
  ve las tareas propias, así que la APK usa `UsageStatsManager` sobre los últimos 60 s.
  Eso exige el permiso `PACKAGE_USAGE_STATS` **y** que alguien lo conceda a mano:

  ```bash
  adb shell appops set com.servitecbaq.kioskcast GET_USAGE_STATS allow
  ```

  Sin ese `appops` la APK degrada a su propio estado (dice `com.servitecbaq.kioskcast`
  aunque otra app esté visible). Además los eventos de uso se escriben con retardo: tras
  lanzar una app, la APK manda un `state` inmediato y otro a los 6 s, que es cuando el
  sistema ya suele tener el cambio registrado.
- **Lanzar una app** funciona para cualquier paquete que aparezca en `LIST_APPS` (se
  listan los lanzables de `LEANBACK_LAUNCHER` y también de `LAUNCHER`, deduplicados).
  Requiere `QUERY_ALL_PACKAGES`: con targetSdk 34 y sin él, `queryIntentActivities`
  devuelve la lista vacía y la función «apps instaladas» parece rota sin serlo.
- **Volumen** se aplica sobre la ganancia del reproductor (`player.volume` de Media3), no sobre
  `STREAM_MUSIC`. Es una decisión forzada por el parque de aparatos: en WSA el grupo de medios
  es un simulacro clavado en 15/15 que ni el comando ni las teclas físicas mueven, así que
  mandar `adjustStreamVolume` daba acks sin que cambiara nada. Con la ganancia del reproductor
  el control funciona igual en un TV, en un stick o en el emulador, y lo que ve el panel
  (`state.volume = {level, max:100, muted}`) es el porcentaje que maneja la APK. Lo que **no**
  controla es el volumen maestro del aparato: si alguien baja al 20 % el TV con su mando, un
  `set 100` de la APK suena al 20 % del TV.
- **Ver qué se ve** captura lo que pinta KioskCast, y eso tiene fronteras duras:
  - Manda la **ventana superpuesta** si está montada: es lo que el TV está viendo, y la
    ventana de la `Activity` sigue viva debajo pero tapada, y `PixelCopy` de una ventana
    tapada devuelve negro (medido en el TCL con el explorador Cx al frente: el panel sacaba
    un cuadro negro justo cuando el kiosco estaba sujetado). Con la superposición puesta se
    fotografía la textura del reproductor y, para las imágenes, se dibuja la jerarquía. Sin
    superposición, se pide el fotograma a la `TextureView` y, si no hay vídeo, `PixelCopy` de
    la ventana. Medido en el TCL: el JPEG del cántico sale nítido con el launcher detrás.
  - Si no hay ni ventana ni superposición se responde `ok:false` con el motivo en el ack; el
    panel lo muestra en vez de un cuadro negro.
  - El vídeo va en un `TextureView` dentro de `AspectRatioFrameLayout`, no en el
    `SurfaceView` que trae `PlayerView`. Un `SurfaceView` se compone en una capa aparte por
    debajo de la ventana: ni `PixelCopy` de la `Window` ni `texture.getBitmap()` lo alcanzaban
    y el vídeo salía negro en la captura. Con `TextureView` los fotogramas viajan por la
    jerarquía normal de vistas y `SCREEN_SNAP` los trae (comprobado en el TCL: el JPEG del
    cántico sale nítido). La APK pide primero el fotograma de la textura y, si no hay vídeo
    en pantalla, hace `PixelCopy` de la ventana.
  - Si la ventana está dormida o minimizada (pasa en WSA) `decorView.isShown` es falso y
    también se responde el motivo.
  - **WSA no ve el vídeo de Media3; sí ve el de la vía `web`.** Su decodificador
    `OMX.android.latte.h264.decoder` reproduce y suena, y la app renderiza a 30 fps, pero los
    fotogramas no llegan a ninguna superficie visible: la ventana queda negra a ojo, y negra en
    `screencap`, en `PixelCopy` y en `texture.getBitmap()`. No hay salida por software — WSA
    sólo anuncia ese códec para `video/avc`, ni `c2.android.*` ni `OMX.google.*` de vídeo
    registrados—, ni siquiera con el registro ancho: el XML del fabricante
    (`/vendor/etc/media_codecs_google_video.xml`) está recortado a mano, con los decodificadores
    de vídeo de serie fuera y las codificadoras dentro, y la `.so` sigue en partición sin
    registrar. Lo que sí funciona es `superficie=web` (`ReproductorWeb`): Chromium —el
    `com.android.webview` que WSA trae, 118.0.5993.111— decodifica por CPU dentro de su propia
    pila y pinta en una `View` normal, así que los píxeles viajan por el framebuffer de siempre y
    se ven en la ventana y en `screencap`. Desde la 2.11 esa vía es la opción por defecto en
    `Subsystem for Android` (`Prefs.viaPorDefecto`); en cualquier otro aparato sigue `tex`.
    Su límite medido: con el kiosco sujetado la imagen va en la superposición, y ahí no hay
    forma pública de fotografiar a Chromium (`View.draw` sale negro, pasar la vista a capa de
    software tampoco la alcanza, y `WebView.createSnapshot()` está fuera del SDK y el sistema lo
    vetoa por reflejo). La APK responde entonces `ok:false` con «vídeo del navegador: sin vista
    previa» y el panel lo muestra; se ve igual en el aparato, sólo pierde la miniatura.
  - **No se ve la pantalla *entera* con otra app encima**: capturar lo que pinta *otra* app
    exige `MediaProjection`, que pide consentimiento interactivo en el TV en cada sesión. Lo
    que sí se ve es lo nuestro —la ventana del kiosco o la superposición—, que es lo que
    interesa para saber qué está emitiendo. Queda fuera del kiosco sin interacción humana;
    si algún día hace falta, es otra decisión de producto, no un bug.
- Los `ack` de comandos de control se reenvían al panel (`{type:'ack',screenId,action,ok,
  message}`): hay fallos que solo se explican por ahí, como una captura que nunca llegó.

## REST (HTTP 8421)

| Método | Ruta | Qué hace |
|---|---|---|
| GET | `/api/health` | estado del hub (pantallas online/total, medios) |
| POST | `/api/login` | `{ user, password }` → cookie de sesión `kc_session` (HttpOnly, SameSite=Strict, 12 h) |
| POST | `/api/logout` | invalida la sesión y borra la cookie |
| GET | `/api/me` | `{ ok, user, role, gestionar }` si hay sesión, 401 si no — el panel lee `role` y `gestionar` para pintar o esconder cada mando |
| GET | `/api/screens` | `{ screens: [ { id, name, model, ip, online, lastSeen, foregroundApp, apps, currentHash, volume, shotAt, kioskHold, groups, nivel } ], pendientes: [ { device_id, name, model, ip, desde, caduca, minutos } ] }` (`volume` es `{level,max,muted}` o `null`; `shotAt` es el epoch de la última captura, `0` si nunca hubo; `nivel` es `ver` o `usar` según la cuenta que pide — el admin recibe `usar` en todas; `pendientes` solo lo rellena para el admin, el resto ve `[]`, y **nunca lleva el código**: ése solo lo sabe el TV) |
| DELETE | `/api/screens/:id` | **eliminar una pantalla (solo admin)**: fuera la fila de `screens`, sus `permisos`, su nombre de todos los `groups.members` y su última captura en disco; si estaba conectada o esperando enlace se le cierra el socket con **4006**. Responde `{ ok, pendientes }`. No queda lista de vetos: el borrado es definitivo y el TV, al volver a anunciarse, es una pantalla desconocida que necesitará código nuevo |
| GET | `/api/enlace` | `{ pendientes: [...] }` — las pantallas conectadas que aún no forman parte del hub, con `desde`, `caduca` y `minutos` restantes. **Solo admin** |
| POST | `/api/enlace` | `{ code: "4821" }` — **solo admin**. Coincide con la única pantalla pendiente que lleva ese código en pantalla: la asienta en `screens`, le manda `registered` y la quita de pendientes. Responde `{ ok, name, pendientes }`. **400** si ningún pendiente lo lleva (el código ya cambió), **409** si lo reclaman dos aparatos a la vez (se reinicia la app de una), **429** tras 8 códigos mal en la misma ventana de 15 min — sin ese tope, cuatro dígitos se prueban todos en un rato |
| GET | `/api/shot/:id` | última captura de esa pantalla como `image/jpeg` (`no-store`, `nosniff`); 404 con mensaje en español si aún no hay archivo |
| GET | `/api/media` | `{ media: [ { name, sha256, bytes, type, uploadedAt, video, recodiendo, recode_error } ] }` — `video` es la ficha del analizador (`{ancho, alto, fps, duracion, codec, perfil, nivel, etiqueta, veredicto, motivo}`) o `null` en imágenes |
| POST | `/api/media/upload` | multipart campo `file` (.mp4/.png/.jpg/.jpeg/.gif/.webp/.apng, máx 2 GB); calcula SHA-256, renombra seguro, analiza el vídeo y responde `{ ok, name, sha256, bytes, url, video, aviso }` (`aviso` trae el motivo cuando `veredicto !== 'ok'`) |
| DELETE | `/api/media/:name` | elimina medio (archivo + fila) y lo quita de todas las listas que lo apuntaban (`{ ok, quitadoDeListas }`) |
| POST | `/api/media/:name/recodificar` | lanza ffmpeg sobre la pieza: la baja a `1080p@fps-del-original` (topado en 60), le da nombre nuevo, la mete en la base de datos con su ficha, recoloca las listas que usaban la vieja y borra la vieja. Responde enseguida `{ ok, trabajo }`; el avance se lee en `GET /api/recodificaciones` y en el campo `recodiendo` de `/api/media`. Opcional en el cuerpo: `{ alto, fps }` |
| GET | `/api/recodificaciones` | `{ trabajos: [ { origen, destino, estado, progreso, mensaje, alto, fps, creado } ] }` — estado `preparando`/`descargando ffmpeg`/`recodificando`/`ajustando`/`hecho`/`error`; se pierden al reiniciar el hub |
| POST | `/api/screens/broadcast` | `{ action?, playlist?: [nombres], targets?: [ids], pkg?, op?, value?, steps? }` → `PLAY_LOOP` (u otra `action` de la tabla) a todas o a las `targets`, solo a las que estén conectadas |
| POST | `/api/screens/:id/command` | `{ action, playlist?, pkg?, op?, value?, steps? }` → comando a una pantalla; el payload se valida con `extrasFor()` igual que el broadcast |
| GET | `/api/playlists` · POST · DELETE `/api/playlists/:id` | CRUD de listas guardadas |
| GET | `/api/groups` · POST · DELETE `/api/groups/:id` | CRUD de grupos: `{ name, members: [device_id] }`, `members` sin duplicados y todas las pantallas deben estar registradas |
| GET | `/api/usuarios` | `{ usuarios: [ { user, role, gestionar, activo, creado, ultimoAcceso, esTu, pantallas: [{ id, nivel }] } ] }` — **solo admin** |
| POST | `/api/usuarios` | `{ user, password, role?, gestionar? }` crea la cuenta (`{ ok, user, role, gestionar }`); nombre 2-32 en minúsculas `[a-z0-9._-]`, contraseña ≥ 6. **Solo admin** |
| POST | `/api/usuarios/:user` | `{ role?, gestionar?, activo? }` cambia los flags; si se baja de admin o se apaga, se cierran sus sesiones al instante. **Solo admin** |
| POST | `/api/usuarios/:user/password` | `{ password }` le fija la contraseña a otro y le cierra todas sus sesiones. **Solo admin** |
| POST | `/api/usuarios/:user/permisos` | `{ pantallas: [{ id, nivel }] }` reescribe la concesión entera (`nivel` = `ver` o `usar`; el que no aparece no lo ve). Valida que la pantalla esté registrada, manda `screens` frescos a los paneles y responde `{ ok, pantallas }`. **Solo admin** |
| DELETE | `/api/usuarios/:user` | borra cuenta y permisos y cierra sesiones; no permite borrar la propia cuenta ni al último admin activo. **Solo admin** |
| POST | `/api/cuenta/password` | `{ actual, nueva }` — cualquier cuenta, se cambia a sí misma. Pide la actual y responde **400** (no 401) si no cuadra, para que el portal no confunda un tecleo malo con una sesión caducada; cierra las demás sesiones menos la que lo pide |
| GET | `/api/logs?limit=` | últimas entradas `{ logs: [ { id, ts, who, text } ] }` (máx 2000 filas, poda automática) — **solo admin**: nombra todas las instalaciones |
| GET | `/media/<archivo>` | medios servidos como estáticos (ETag) |
| GET | `/api/adb` | **solo admin** — `{ habilitado, binario: {ruta, origen, version}|null, subredes, puerto, apks, tareas, dispositivos }`; cada dispositivo trae `{ serie, etiqueta, estado ('device'/'unauthorized'/'offline'/'sin conexion'), modelo, android, ultimoOk, pantalla }`, con `pantalla` enlazada por IP si ese aparato ya está registrado |
| POST | `/api/adb/habilitar` | `{ on }` enciende o apaga el control por ADB (se guarda en `ajustes`; con `KIOSKCAST_ADB=0` queda bloqueado aunque se active). **Solo admin** |
| POST | `/api/adb/binario` | localiza adb o baja los platform-tools a `hub/bin`; responde enseguida `{ ok, enCurso }` y va contando por el WebSocket |
| POST | `/api/adb/escanear` | barre la /24 de cada interfaz IPv4 del hub buscando el puerto 5555 (de 32 en 32, 400 ms por sonda) y apunta lo que encuentra. **Solo admin** |
| POST | `/api/adb/alta` · `/api/adb/baja` | `{ serie, etiqueta? }` apunta o quita una dirección (quitar no desinstala nada en el TV, solo borra la fila y su última captura) |
| POST | `/api/adb/conectar` · `/api/adb/desconectar` | `{ serie }` → `adb connect` / `adb disconnect` |
| POST | `/api/adb/emparejar` | `{ host, puerto, codigo, puertoAdb? }` → `adb pair` (Android 11+, el puerto de «depuración inalámbrica», no el 5555) y luego conecta |
| POST | `/api/adb/montar` | `{ serie, apk? }` instala la APK del hub (o la última subida), concede `SYSTEM_ALERT_WINDOW` y `GET_USAGE_STATS` y arranca la app. Responde `{ ok, enCurso, apk }` y el avance sale por el WebSocket; si la firma no cuadra avisa del desinstalar-anterior en vez de tragar el error de Android |
| POST | `/api/adb/accion` | `{ serie, accion }` con `accion` ∈ `informe`/`soltar`/`arrancar`/`permisos`/`captura`; `captura` guarda el PNG en `data/shots/adb-<serie>.png` y devuelve su URL |
| POST | `/api/adb/consola` | `{ serie, orden, modo?, segundos? }` — la consola: manda `orden` tal cual al shell del TV (`modo` = `shell`, texto, o `exec-out`, bytes). Responde `{ ok, codigo, salida, trunco, ms }`, o `{ ok, imagen: 'data:image/png;base64,…', bytes }` cuando `exec-out` devuelve una foto. Techos: 2 000 caracteres de orden, 200 KB de texto / 6 MB de bytes, de 2 a 120 s; una orden por TV en curso (409 si el aparato aún contesta). **Solo admin** |
| GET | `/api/adb/captura/:serie` | última foto por ADB como `image/png` (`no-store`). **Solo admin** |
| POST | `/api/adb/apk` · DELETE `/api/adb/apk/:name` | sube (multipart `file`, solo `.apk`, máx 2 GB) o quita una APK del hub; se guardan en `data/apk` con su SHA-256, **fuera** de `public/` |

Todas las `/api/*` exigen sesión del panel salvo `login`, `logout` y `me`; `/media/*` queda
abierto para las TVs (ellas no usan el panel). Encima de la sesión hay tres mallas, y todas se
comprueban en el hub — ocultar botones en el panel es cosmética, no seguridad: `soloAdmin`
(`/api/usuarios*`, `/api/logs`), `soloGestion` (subir, borrar y recodificar medios, crear y
tachar listas) y, por pantalla, el `usar` que exigen `/api/screens/:id/command` —incluidas las
acciones de control y pedir una captura— y el `ver` con el que se conforma `GET /api/shot/:id`. El broadcast no es una excepción: reparte el comando sólo entre las
`targets` que la cuenta puede mandar, y responde `{ sent, omitidas }` para que el panel diga
cuántas se quedaron fuera. `/api/playlists` y `/api/groups` los lee cualquiera con sesión; los
miembros de un grupo se filtran a las pantallas usables, para que nadie pueda emitir a un grupo
y que le responda una pantalla que no es suya. Las URLs de medios se construyen con la **IP LAN
detectada del hub** (preferencia 192.168.* > 10.* > 172.16-31.*), no con el host de la petición,
para que la pantalla pueda validar que la URL apunta al hub que la registró. Puertos y rutas se
pueden ajustar con `KIOSKCAST_PORT` / `KIOSKCAST_UDP_PORT`.

## Validador de vídeos y recodificación

El TV no avisa de que no puede con un vídeo: Media3 falla al preparar la pista y en pantalla no
cambia nada — el cuadro de lo que hubiera antes se queda congelado, que es exactamente el aspecto
de un fallo de caché. Por eso el hub mide el archivo **antes** de emitirlo.

- **`hub/analizar-medio.js`** lee el contenedor MP4 sin dependencias: localiza `moov` (que puede
  estar al final del archivo, tras `mdat`), recorre los `trak` con `hdlr` = `vide` y saca de ahí
  `tkhd` (tamaño de presentación, 16.16; si sale 0 se cae a `stsd`, que trae los píxeles reales),
  `mdhd` (timescale), `stts` (media ponderada → fps y duración) y la entrada de muestra
  (`avcC`/`hvcC` → perfil y nivel). Sólo cabeceras: un vídeo de 55 MB no entra en memoria.
- **El tope** se midió en el TCL C06 (Android 11, MediaTek MT9221): `avc1.4D4034`
  (Main@L5.2) a 3840x2160@60 lo rechazan `OMX.MS.AVC.Decoder` por perfil/nivel
  (`NO_EXCEEDS_CAPABILITIES`) y `c2.android.avc.decoder` por tamaño/tasa. Con ese margen, el
  veredicto se decide por **píxeles·segundo**: ≤ 1920·1080·60 es `ok`, ≤ 3840·2160·30 es
  `marginal` (4K a 30: muchos paneles de gama baja no lo llegan), por encima es `excede`.
- **Dónde se guarda**: columnas `video_info` (JSON de la ficha) y `veredicto` en la tabla `media`.
  Se calculan al subir y, para lo ya subido, en el repaso de arranque (`revisarMediosSinAnalizar`).
- **`hub/recodificar.js`** pone la salida: busca `hub/bin/ffmpeg` primero, luego un ffmpeg en el
  PATH, y si no lo baja a `hub/bin/` (build estática de `eugeneware/ffmpeg-static`, `b6.1.1`,
  ~79 MB, un solo fichero, sin instalador; en Windows `ffmpeg.exe`). La recodificación va a un
  fichero temporal en `data/uploads`, se le calcula SHA-256, se reserva la fila antes del
  `rename` (igual que en una subida), se analiza el resultado, se recoloca en las listas que
  usaban la pieza vieja —misma posición— y entonces se borra la vieja. `-vf scale=-2:min(ih,1080)`
  sólo recorta si el original pasa del alto pedido, `-r` topa los fps a 60, y sale
  `libx264 -preset veryfast -crf 23 -profile:v high -level 4.2 -pix_fmt yuv420p
  -movflags +faststart` con el audio copiado.
- **El acuse de la APK** es honesto desde la 2.13: `PLAY_LOOP` responde `ok:false` con el motivo
  cuando el códec no arranca, el bucle para tras recorrer todas las piezas sin pintar ninguna,
  despeja la pantalla y deja el motivo visible, en vez de reintentar en silencio sobre el cuadro
  congelado del vídeo anterior.

## Montaje por ADB (hub 2.27; la consola entra en el 2.28)

El canal de control de las pantallas siempre ha sido el WebSocket de la app. ADB es un canal
**paralelo y opcional**, para el momento del montaje y para cuando el agente no responde: ve los
televisores aunque todavía no tengan nada instalado, los monta y los suelta.

`hub/adb.js` es el único sitio que toca el binario. Lo que decide su diseño:

- **Nada de shell en el PC del hub.** Cada orden es una lista de argumentos fija pasada a `spawn`
  (`['-s', serie, 'install', '-r', '-t', apk]`, `['shell','am','force-stop', PKG]`…). La
  dirección del TV se valida con `^[A-Za-z0-9][A-Za-z0-9._:-]{0,62}$` y se rechaza la que empiece
  por `-`, así que lo que se escribe en el panel no puede convertirse en un comando ni en una
  opción de adb. Las acciones preestablecidas son una lista cerrada (`informe`, `soltar`,
  `arrancar`, `permisos`, `captura`).
- **La consola sí acepta texto libre, pero lo ejecuta el TV.** `/api/adb/consola` mete la orden
  como **un solo** argumento de `adb -s <serie> shell <orden>` (o `exec-out`), de modo que la
  interpreta el shell del televisor: en este PC no corre nada. Medido en el TCL: `ver` e `ipconfig`
  contestan `/system/bin/sh: ver: inaccessible or not found` (código 127) y
  `dumpsys window | grep -E "mCurrentFocus|mFocusedApp"` se pipea dentro del TV. El `-s <serie>` lo
  pone el hub después de validar la dirección, así que ni una IP ni una comilla cambian de bando.
  Sus techos —2 000 caracteres, 200 KB de texto, 6 MB de bytes, 2-120 s, una orden por aparato— van
  en `consola()`; el 409 lo guarda `consolaEnCurso` en `server.js` y cada línea entra en `logs` con
  su autor, su modo y su código de salida.
- **El binario no se empaqueta.** Se busca `KIOSKCAST_ADB`, luego `hub/bin`, luego el PATH y, si
  no, se descargan los platform-tools de Google (≈12 MB) y se sacan de ahí solo `adb` y las dos
  DLL de Windows. Misma política que ffmpeg. En Windows se llama a
  `C:\Windows\System32\tar.exe` con su ruta absoluta: un `tar` a secas puede ser el GNU tar de
  Git, que no abre zip; el segundo intento es PowerShell `Expand-Archive`, y las rutas de ese
  comando viajan por variables de entorno para no interpolarlas en texto.
- **Apagado por defecto.** `ajustes.adb = '1'` lo enciende; con la función apagada el hub no
  lanza ningún proceso adb. `KIOSKCAST_ADB=0` lo deja bloqueado aunque alguien lo active.
- **Todo es solo-admin.** Las rutas van tras `soloAdmin`, y el mensaje `type:'adb'` se filtra en
  `mensajePara()` igual que el registro: nombra aparatos e IP de la red.
- **Lo que no hace:** no reinicia el TV, no instala APK de terceros y no abre teclado por su
  cuenta. La consola lanza órdenes sueltas, no un terminal interactivo: `adb shell` sin TTY no
  levanta bucle de lectura y empaquetar uno (`node-pty`) exigiría un binario nativo para el ABI
  del Node del instalador, así que lo que pide teclado continuo (`top`, `logcat` en vivo) se
  resuelve con un `exec-out` cortado por timeout o se queda fuera.

Los trabajos largos (bajar adb, escanear, montar) no bloquean la petición: responden
`{ ok, enCurso }` enseguida y van contando `{type:'adb', evento:'tarea'|'fin'}` por el WebSocket
del panel. La clave está en `adbTareas`, indexada por `montar:<serie>` para que un mismo TV no se
monte dos veces.

**Trampas medidas (TCL C06_2K_GB Android 11 y WSA Android 15, 2026-12-25):**

- `exec-out screencap -p` **no devuelve solo la imagen** en el TCL: delante del PNG escribe su
  basura de arranque de shell (`Init wrapper system communicator success…`, ~65 bytes). La
  captura se recorta desde la firma `89 50 4E 47…` y se corta por el último `IEND`.
- `mCurrentFocus=Window{6563cd0 u0 com.android.mgstv/…}`: el paquete va **después** del id de
  usuario, no tras el primer espacio.
- `dumpsys window` y `getprop` salen por **stdout**; un `adb` mal invocado también escribe ahí su
  aviso (`adb.exe: unknown command …`), que no sirve como modelo de nada y se descarta.
- El primer `connect` a un TV nuevo saca el diálogo RSA en la pantalla del TV: hay que aceptarlo
  con el mando. La alternativa sin ese paso es `pair` con el código de «depuración inalámbrica»
  (Android 11+, puerto distinto del 5555 y caduco a los pocos minutos).
- La clave RSA vive en el perfil del usuario que ejecuta el servicio (`adb` la guarda en
  `%USERPROFILE%\.android\adbkey`). Si el hub corre como servicio, ése es el perfil de la cuenta
  de servicio: aceptar el RSA desde un terminal de usuario no exime al servicio.
- El `install -r` de una APK firmada con otra clave falla con `SIGNATURE_REQUIRED` /
  `INSTALL_FAILED_UPDATE_INCOMPATIBLE`. El hub lo traduce a «hay que desinstalar la anterior» en
  vez de reenviar el texto de Android, porque es el caso de las APK compiladas en la otra PC.

## APK: kiosco, caché offline-first y bucle

- **Kiosco inmersivo**: pantalla completa, landscape, `FLAG_KEEP_SCREEN_ON`,
  `singleTask`, categoría `LEANBACK_LAUNCHER`. La Activity es sólo la ventana; el que atiende
  al hub es `AgentService` (ver abajo), y `BootReceiver` lo arranca al encender el TV.
- **Permisos de control**: `QUERY_ALL_PACKAGES` para poder ver las apps instaladas (sin
  él, Android 14 filtra el inventario y `LIST_APPS` responde vacío), `PACKAGE_USAGE_STATS`
  para saber qué app está al frente (concedido por adb, ver arriba),
  `SYSTEM_ALERT_WINDOW` para que la emisión pinte encima de lo que el TV esté usando
  (concedido por adb o en Ajustes → aparecer sobre otras aplicaciones),
  `FOREGROUND_SERVICE` + `FOREGROUND_SERVICE_SPECIAL_USE` para el agente,
  `POST_NOTIFICATIONS` (Android 13+) para que la llamada al kiosco se vea, y
  `INTERNET`/`RECEIVE_BOOT_COMPLETED` de siempre.
- **Offline-first**: cada pieza se guarda en caché con el nombre = su SHA-256. Si el
  hash local coincide con el de la orden, no se descarga nada; si no, se descarga y se
  verifica el SHA-256 antes de usarla. Solo se descarga de URLs cuyo host sea la IP del
  hub registrado.
- **`usesCleartextTraffic="true"`** solo para el tráfico LAN hacia el hub.
- Si el canal WS se cae 4 veces seguidas, la app relanza el descubrimiento (vuelve a
  encontrar el hub, incluso con IP cambiada).

### El agente en segundo plano (v2.5)

Hasta la 2.4 el canal WebSocket y el reproductor vivían dentro de `MainActivity`: en cuanto
la Activity se iba, la emisora quedaba desconectada y el panel no podía ni lanzar una app.
Ahora son de `AgentService`, un **servicio en primer plano** (`foregroundServiceType`
`specialUse`, notificación permanente) que es dueño de `Prefs`, `MediaCache`, `LoopPlayer` y
`HubWsClient`, y de todo el manejo de comandos. La Activity se enlaza (`startForegroundService`
+ `bindService`), se anuncia con `takeUi()` y le presta las tres cosas que necesitan ventana:
poner el estado en el panel, traer el kiosco al frente y fotografiarla.

Consecuencias medidas en el TCL (Android 11) con el launcher del fabricante al frente:

- El hub sigue viendo la pantalla `online`, con su `foregroundApp`, su `currentHash` y su
  volumen; `VOLUME`, `LIST_APPS`, `LAUNCH_APP` y `PLAY_LOOP` responden con ack correcto.
- `PLAY_LOOP` suena aunque nadie mire KioskCast: el bucle recorre las piezas igual y, si no
  hay vistas enganchadas, la imagen espera su `IMAGE_MS` sin decodificarse (`LoopPlayer`
  funciona con o sin ventana; `attach()`/`detach()`).
- Sacar la Activity desde segundo plano **no** se consigue: `startActivity` se acepta (el
  log dice «kiosco traído al frente») pero el launcher conserva el foco, y la notificación
  con intent a pantalla completa tampoco se lo da —Android lo reserva a llamadas y alarmas—.
  Lo que sí pinta encima de la otra app es una ventana `TYPE_APPLICATION_OVERLAY` con las
  vistas del reproductor, y esa es la vía que usa `bringToFront()` cuando tiene el permiso
  concedido. Sin permiso, degrada a sonido en cabezal + notificación. Y si la emisión ya
  estaba sonando en la ventana y alguien la cierra (BACK/HOME), `onStop()` de la Activity
  avisa al agente (`windowLeft()`), que monta la superposición **400 ms después**: montarla
  dentro del propio `onStop` deja la `TextureView` de la superposición sin capa (medido en el
  TCL: se veía el fondo de la ventana superpuesta pero el reproductor no recibía superficie).
  Se le da un minuto de tregua cuando el panel acaba de lanzar otra app, para no taparle
  justo lo que pidió abrir.
- La superposición **no come entradas**: la ventana se declara con `FLAG_NOT_TOUCHABLE` además
  de `FLAG_NOT_FOCUSABLE` (desde la 2.8). Es una ventana que solo pinta, sin botones, y al ser
  `MATCH_PARENT` tapaba toda la pantalla: con el kiosco puesto, el puntero no llegaba a nada de
  lo de debajo y en WSA parecía que el ratón se había bloqueado. Su trabajo es tapar la imagen,
  no el mando. Lo que sigue reteniendo el kiosco es la vigilancia de `KIOSCO`: si alguien mueve
  algo por debajo y eso trae otra app al frente, el vigilante devuelve la pantalla en dos segundos.
- La superposición se suelta sola si el kiosco no está sujetado: `STOP` la quita (no hay que
  dejar el TV tapado en negro) y, si alguien abre KioskCast, `takeUi()` la retira y las
  vistas de la ventana pasan a ser las del reproductor sin cortar el audio. Con el kiosco
  sujetado (`KIOSCO on`) ese `hideOverlay()` se salta: la pantalla sigue siendo nuestra.

### Autoarranque con el TV encendido (v2.6 → v2.7, medido en el TCL)

Cinco reinicios completos del TCL (Android 11) con la app instalada, sin estado *stopped* y
con el receptor registrado (`dumpsys package` lo muestra con su `intent-filter` de
`BOOT_COMPLETED`):

- **BOOT_COMPLETED está vetoado por el firmware.** `TclAppBoot` decide en el propio
  `ActivityManagerService` y no entrega el broadcast: `isAllow='false'`,
  `reason="callee_does't_have_OP_AUTO_START_permission."` Hace lo mismo con Cx Explorador y
  con SmartTube, así que no es un defecto de esta APK. Poner `APP_AUTO_START` en `allow` con
  `cmd appops set` tampoco lo evita: el veto es una comprobación de permiso, no del appop.
- **La vía que sí levanta el kiosco es ser la pantalla de inicio**, porque el sistema arranca
  el launcher sin pasar por un broadcast. Por eso `MainActivity` declara además un filtro
  `MAIN` + `HOME` + `DEFAULT`, y se elige con
  `cmd package set-home-activity com.servitecbaq.kioskcast/.MainActivity`. Medido en el
  arranque siguiente: `Start proc … for pre-top-activity {…/MainActivity}`, el agente en
  primer plano (`isForeground=true foregroundId=1`) y el hub viendo la pantalla `online`; al
  mandar `PLAY_LOOP` la emisión se pintó a pantalla completa sobre el launcher.
- **En este TCL la preferencia no dura**: cinco reinicios completos lo dejaron claro. Al
  arranque siguiente, `com.gathin.tvhome` (el launcher de serie) vuelve a resolver como home
  y hay que volver a fijarla. Una reinstalación (`install -r`) también la borra, aunque el
  filtro HOME siga en el manifiesto. El filtro se deja puesto —es lo que permite el
  arranque—, pero el autoarranque fiable en estos aparatos no se puede prometer: es un
  comportamiento del firmware, no un defecto de la APK, y no hay adb ni root que lo
  arreglen de forma permanente.
- **De ahí sale `KIOSCO`**: el objetivo de fondo no es que el kiosco nazca solo al pulsar el
  encendedor, es que el hub mande en la pantalla sin depender del PC ni de adb. Con la APK
  ya en ejecución (que es lo que garantiza ser servicio en primer plano + el HOME del punto
  anterior, o simplemente que alguien la abra), el candado sujetado recupera la pantalla
  aunque el TV esté usando otra app. El puerto TCP 5555 de adb sobrevive al reinicio en este
  modelo, así que quien quiera seguir fijando el home por adb puede hacerlo, pero dejó de
  ser obligatorio.

### El bucle mixto: vídeos + imágenes con su duración exacta

La especificación pedía `REPEAT_MODE_ALL` con imágenes dentro de la línea de tiempo de
ExoPlayer. Tras comprobarlo en el bytecode y el código fuente de Media3 (1.4.1 → 1.11.1
incluidas), eso no es posible tal cual: el `ImageRenderer` termina la reproducción en
cuanto se drena el flujo de muestras (la imagen «dura» un instante, no N segundos), no
existe ningún `setImageDurationMs` en ninguna versión, y la fábrica por defecto lo crea
con `imageOutput = null` (ni siquiera se ve la imagen). Por eso la APK implementa un
**secuenciador equivalente**:

1. Vídeo → `ExoPlayer` con `REPEAT_MODE_ONE`; se espera su fin (`STATE_ENDED` o error)
   con una corrutina suspendible.
2. Imagen → `ImageView` en primer plano. Si el archivo trae fotogramas (GIF, WebP o
   APNG animado) se decodifica con `ImageDecoder` y se anima **a la velocidad que marca
   el propio archivo**; hay que llamar explícitamente a `AnimatedImageDrawable.start()`,
   porque sin esa llamada el drawable no pinta ni el primer fotograma y la pantalla queda
   en negro. La API pública de Android no da la duración total del ciclo
   (`ImageInfo` solo expone `isAnimated()`), así que la pieza se retira al cumplir el
   interno `IMAGE_MS` (8 s). El contador es un tick de 200 ms que **se congela mientras
   está en pausa** —en la imagen animada la pausa usa `stop()`/`start()`, que es lo único
   que expone la clase—; el bitmap fijo se reescala por potencias de 2 para no agotar memoria.
3. La corrutina recorre la lista infinitamente (`i % items.size`).

No hay ya ningún ajuste de «segundos por imagen» ni en el panel ni en el protocolo: el
vídeo manda su duración real y la animación manda su velocidad de fotogramas.
`LoopPlayer.kt` documenta esta decisión in situ.

## Grupos de pantallas

Un grupo es solo una lista de `device_id` con nombre, guardada en la tabla `groups`
(`name` único, `members` en JSON). No introduce nada nuevo en el protocolo: la emisión
siempre fue por pantalla, así que emitir al grupo `Frontal` y al grupo `Almacén` a la vez
es simplemente mandar `PLAY_LOOP` con dos listas distintas por el mismo canal WS. Cada
pantalla reproduce lo último que recibió, y dos grupos pueden estar mostrando contenido
diferente simultáneamente sin molestarse entre ellos.

Consecuencias que conviene tener claras:

- `targets` de `/api/screens/broadcast` es el mecanismo; el grupo es azúcar del panel, que
  resuelve sus miembros y los pasa como `targets`. Las pantallas caídas se ignoran solas
  (el hub filtra por `ws.readyState === 1`), por eso la respuesta dice `sent: N` y no
  promete que llegara a todas las del grupo.
- Una pantalla puede estar en varios grupos. No hay prioridad: gana la última emisión.
- Un grupo es una agrupación, no un reproductor: no tiene lista propia en curso ni estado
  unificado. Si sus miembros recibieron emisiones distintas, cada una sigue la suya.
- `members` se valida contra la tabla `screens` al guardar, así que un grupo no puede
  apuntar a una pantalla que nunca se registró. Si una pantalla desaparece del parque,
  su id viejo queda inofensivo en el JSON hasta la próxima edición del grupo.

## Usuarios y permisos por pantalla

El portal ya no es de una sola contraseña: hay cuentas, y el admin decide qué ve y qué manda
cada una. Dos tablas en el mismo SQLite del hub:

```
users(user PK, salt, hash, role, gestionar, activo, creado, ultimo_acceso)
permisos(user, screen, nivel, PRIMARY KEY(user, screen))   -- nivel: 'ver' | 'usar'
```

- **`role`** — `admin` o `usuario`. El admin no pasa por `permisos`: `nivelDe()` le devuelve
  `usar` en todo, así que una pantalla recién registrada ya le obedece sin tocar nada.
- **`gestionar`** — flag aparte del rol: es lo que permite subir, borrar y recodificar medios y
  tocar las listas. Sirve para el puesto que prepara el contenido pero no debe manejar los
  aparatos, y se puede dar junto con un rol de `usuario`.
- **`activo`** — cuenta apagada: ni sesión nueva ni WebSocket, aunque tenga permisos. Se usa en
  lugar de borrar cuando la persona se va de vacaciones, porque conserva sus concesiones.
- **`nivel`** por pantalla — `ver` es seguir el estado (la tarjeta aparece, sin casilla ni
  botones, con el sello «solo lectura»); `usar` añade emitir y el control del aparato. Sin fila
  en `permisos`, la tarjeta ni siquiera se lista.

Tres salvaguardas contra el hub ingobernable: no se puede borrar la propia cuenta, ni bajar
de rol o apagar al último administrador activo (400 con mensaje claro), y cambiar una contraseña
o apagar a alguien cierra sus sesiones y corta sus WebSocket de panel —salvo, en el auto-cambio
de contraseña, la sesión que acaba de hacerlo, que es la única que se conserva por token.

El panel refleja todo esto, pero la autoridad está en el hub: un usuario con las DevTools
abiertas sigue rebotando en el 403. Los huecos que se cerraron al escribirlo, para que no
vuelvan a abrirse:

- La proyección `mensajePara()` se aplica **también al admin**. Devolver `screenRows()` crudas
  al admin le quitaba el campo `nivel`, y el panel, que pinta los mandos sólo con `nivel ===
  'usar'`, se le habría quedado sin ningún botón.
- Un error al escribir la contraseña actual responde **400**, no 401: el `api()` del portal
  convierte el 401 en «te has quedado sin sesión» y manda al acceso, y ahí se pierde lo tecleado
  con una sesión perfectamente válida.
- Las tarjetas que llegan por WebSocket son las de **esa** cuenta; si se reenviara el listado
  global, un usuario vería pantallas que la API le niega.

## Seguridad

- Secreto de handshake de 64 hex por hub, generado al primer arranque, guardado en
  `hub/data/hub-secret.json` (excluido de git). Por consola solo sale su huella —los ocho
  primeros caracteres—: el arranque del servicio queda copiado en el log del hub.
- Sin el header `X-Kiosk-Secret` correcto no se puede registrar una pantalla falsa;
  y un panel no puede enviar ese header desde un navegador.
- **El portal va por cuentas** (la que crea el CLI es `servitecbaq` si no se le nombra otra): la
  contraseña se fija con `node server.js --set-password [usuario]` —o `--init-auth` sin consola,
  para el instalador— y queda como hash scrypt en la tabla `users` de `hub/data/kioskcast.db`;
  `auth.json` se sigue escribiendo sólo como reserva y de ahí se migra la primera cuenta, ya como
  admin, cuando la base todavía está vacía. Nada de esto se versiona ni sale en claro.
  Sesión por cookie `HttpOnly SameSite=Strict` de 12 h en memoria del hub; 5 intentos fallidos
  bloquean la IP 5 minutos. El WebSocket del panel exige la misma sesión (cierre 4003 sin ella) y
  recibe sólo su proyección; los TVs entran por el secreto y no necesitan contraseña.
- **Ninguna concesión se fía del navegador**: los 403 los reparte el hub, así que una cuenta con
  las DevTools abiertas no consigue más que lo que le dieron. Ver «Usuarios y permisos por
  pantalla».
- **El secreto no da acceso al panel, solo al WebSocket**: una pantalla nueva o eliminada se
  anuncia, queda pendiente y no manda nada hasta que el administrador escribe en el panel el
  código de cuatro dígitos que ella tiene en pantalla. El hub no lo guarda en disco (es
  memoria, caduca en 15 min) y no lo muestra en ninguna lista: lo que se enrola es la
  coincidencia. Ocho códigos mal en la misma ventana dejan la sesión bloqueada para ese intento.
- La APK solo descarga medios de la IP del hub registrado y verifica SHA-256.

## Nota de compilación (Google Drive)

La carpeta del repo vive en Google Drive. Al sincronizar un árbol nuevo, el cliente de
Drive bloquea directorios de `build/` y Gradle falla con «Unable to delete directory …
merged_res_blame_folder …». Solución: compilar desde una copia en una ruta fuera de
Drive (p. ej. `C:\Users\<usuario>\AppData\Local\Temp\kioskcast-tv-build`) y copiar el
APK de vuelta al repo (`tv-app/dist/`).

## Arranque rápido (hub)

```bash
cd hub
npm install          # primera vez (better-sqlite3 usa binario precompilado)
node server.js       # imprime la huella del secreto y la IP; portal en http://<ip>:8421
```

La guía completa de despliegue (Windows como servicio, Linux/Raspberry Pi con
systemd, instalación del APK por USB/ADB y diagnóstico) está en `LEEME.txt`.
