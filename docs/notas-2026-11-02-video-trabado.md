# Pantalla en negro con la emisión «al aire» (Apollo 4K, 2026-11-02)

## Qué pasó

- 19:46 — El TV reproduce `IQOR_BUK_vid.mp4` (2560x1440, H.264 High@L5). El
  decodificador OMX del fabricante falla:
  `signalError(omxError 0x80001001, internalError -110)`,
  `Codec reported err 0xffffff92` y `Detaching surface timed out`.
- Desde ese momento cualquier emisión se aceptaba y el hub mostraba el hash como
  «al aire», pero el TV no decodificaba: `media.codec` y la app en 0 % de CPU, sin
  pistas de audio activas y capturas de pantalla idénticas en negro. Reiniciar el
  proceso de la app no lo limpiaba; sólo reiniciar el TV.
- Aparte, un MP4 subido (Mora Omar) falló con
  `ERROR_CODE_IO_READ_POSITION_OUT_OF_RANGE` (`Source error`): el contenedor tenía
  offsets de chunks fuera del final del archivo. La descarga y el SHA-256 eran
  correctos; recodificado a 1080p, reproduce.

## Causas

1. El códec de hardware queda trabado por debajo del proceso de la app. Un mismo
   `ExoPlayer` no se recupera de ese estado.
2. La app no distinguía «en reproducción» de «trabado»: `awaitVideoEnd()` sólo
   reaccionaba a `STATE_ENDED` o a un error, y no vigilaba la posición. El
   heartbeat seguía mandando el hash, así que el panel daba la emisión por buena.
3. El reproductor estaba en `REPEAT_MODE_ONE`, con lo que ExoPlayer no llega nunca
   a `STATE_ENDED`: la espera de fin de pieza no volvía y el bucle se quedaba en el
   primer vídeo. La lista se repite con `playLoop()`, así que ese modo sobraba.
4. El analizador con el que se subió el vídeo mira la cabecera y la tasa de
   píxeles, no el perfil/nivel ni el resto del contenedor: 1440p30 pasa como `ok`.
   (Era el analizador del hub de producción, entonces fuera de este repositorio;
   ya está dentro, ver «Cambios».)

## Cambios de este commit

- `tv-app/.../LoopPlayer.kt`
  - Fuera `REPEAT_MODE_ONE`: la pieza termina en `STATE_ENDED` y `playLoop()` pasa a
    la siguiente (la lista ya se repite sola).
  - El reproductor pasa a ser recreable (`crearReproductor()`); al fallar se tira y
    se monta otro sobre la misma superficie (`reiniciarReproductor()`).
  - `awaitVideoEnd()` devuelve el motivo del fallo: error del reproductor o atasco
    silencioso (estado `READY`, `playWhenReady` y la posición 25 s sin avanzar).
  - `conMedia3()` y `conFotogramas()` reintentan una vez (2 intentos) con un
    reproductor nuevo. En el camino de error ya no se llama a `stop()`: esa espera
    con el códec trabado era la que colgaba la app.
  - `playLoop()` cuenta fallos por pieza, se salta una pieza tras 2 pasadas
    fallidas y detiene la emisión si no queda ninguna, para no girar en caliente.
  - Aviso `alFallarPieza` al servicio por cada pasada fallida y aviso al log si el
    vídeo supera 1080p.
- `tv-app/.../HubWsClient.kt` y `AgentService.kt`
  - Nuevo mensaje `playback` con `currentHash` y el motivo; se envía aunque el
    estado siga diciendo que hay emisión.
- `hub/server.js`
  - Registra `✘ «pantalla»: no se reprodujo <hash> (motivo)` al recibir `playback`.

## Y lo que aporta la otra mitad (la PC donde está el hub instalado)

Estas dos mitades se escribieron por separado sobre `9511c40` y van fundidas en el
mismo historial: lo de arriba es la recuperación del reproductor, y lo de abajo es
lo que ya estaba instalado y en uso en `C:\KioskCast\hub`.

- `hub/analizar-medio.js` — punto 4 de las causas, ya resuelto dentro del repo: al
  subir un vídeo se leen resolución, fps, perfil y nivel del MP4 y el veredicto se
  guarda con la pieza. El umbral medido en el Apollo es el que rechaza el
  1440p30 High@L5 de `IQOR_BUK_vid.mp4` que antes pasaba como `ok`.
- `hub/recodificar.js` — baja ffmpeg a `hub/bin` la primera vez y saca una copia
  1080p de la pieza no apta. Es el camino por el que «Mora Omar» volvió a
  reproducir; ahora es un botón del panel, no un comando a mano.
- `hub/public/index.html` — el aviso «este TV no lo decodifica» con el botón de
  recodificar, además del portal de cuentas, roles y concesiones por pantalla.
- `tv-app/.../LoopPlayer.kt` (2.13, base de la 2.14) — el acuse honesto por la otra
  punta: `awaitVideoStart()` espera el primer fotograma, `anunciar()` contesta al
  `ack` con el motivo en vez de con un «reproduciendo» que nunca se vio, y
  `alSinImagen()` para el bucle cuando ninguna pieza arranca. Encaja con el
  vigilante de atasco: `awaitVideoStart()` mira el arranque y `awaitVideoEnd()` el
  desarrollo, así que hay un solo vigilancia por pieza y los reintentos
  (`INTENTOS_PIEZA`) los cubren las dos.
- `installer/installer.iss` y `installer/build-installer.ps1` — `KioskCast-Setup.exe`
  (Node portable + NSSM + Inno Setup). Registra el hub como servicio
  `KioskCastHub` con reinicio automático a los 5 s, abre los puertos del cortafuegos
  y no toca `data\` ni `public\media\` al instalar ni al desinstalar.

Para regenerar el instalador (el `.exe` no va al repo; pesa 26 MB y Drive bloquea
los builds):

```powershell
winget install --id JRSoftware.InnoSetup        # hace falta la primera vez
powershell -NoProfile -ExecutionPolicy Bypass -File installer\build-installer.ps1
```

El binario sale a `%LOCALAPPDATA%\kioskcast-build\dist-installer\output\KioskCast-Setup.exe`.
Para probarlo sin tocar una instalación de verdad, con otro servicio y otros puertos:

```powershell
... -File installer\build-installer.ps1 -ServiceName KioskCastHubTest -HttpPort 8441 `
    -UdpPort 8442 -DefaultRoot "{sd}\KioskCastTest\hub"
```


## Cómo comprobarlo en un TV

```bash
# ¿hay decodificación de verdad? (%CPU en media.codec y en la app)
adb shell "top -n 2 -b -d 2 -o PID,%CPU,NAME | grep -E 'media.codec|kioskcast'"

# dos capturas separadas: deben cambiar de tamaño/hash si hay imagen
adb exec-out screencap -p > 1.raw
sleep 5
adb exec-out screencap -p > 2.raw

# rastro del fallo o del atasco
adb logcat -d -v time | grep -E "KioskCast|ExoPlayerImplInternal"
```

Con la corrección, tras un fallo o un atasco el log muestra
`reproductor reiniciado por …` y el hub recibe `playback`. Si el decodificador
quedó trabado a nivel del aparato, la app ya no se queda mintiendo: reintenta,
salta la pieza y lo reporta; el reinicio del TV sigue siendo lo que limpia el
códec del fabricante.

## Pendientes y operación

- Emitir 1080p en esta flota. El `IQOR_BUK_vid.mp4` original (1440p High@L5)
  sigue en el hub: no emitirlo en este modelo. Ahora el panel lo dice al subirlo
  (`hub/analizar-medio.js`) y ofrece la recodificación (`hub/recodificar.js`).
- Falta por probar en el aparato: la recuperación con el códec ya trabado. El
  `reproductor reiniciado por …` sale en el log del TV, pero si el fabricante
  deja el códec inutilizado por debajo del proceso, sólo el reinicio del TV lo
  limpia (así pasó en el Apollo 4K).
- Verificado el 2026-11-02 tras reiniciar el TV: la 1080p de iQor y la
  recodificación de Mora reproducen con `media.codec` al 6-8 % de CPU.
- APK 2.14 (`versionCode` 18) en `tv-app/dist`, firmada con el `debug.keystore`
  de esta PC (certificado `9b16f4c8…`, el mismo de la 2.13): se instala encima sin
  perder el token ni el host guardados en el TV.

## Comprobación de la unificación (2026-11-02, segunda PC)

Se tiró del `main` unificado (`e5751d1`) y se verificó, punto por punto, que lo
hecho en una PC no se perdió en la otra:

- `LoopPlayer.kt` es superconjunto: sigue el `crearReproductor()` /
  `reiniciarReproductor()` / `awaitVideoEnd()` con vigilante de atasco y el
  contador `FALLOS_MAX_PIEZA`, y encima están el `iniciar()`, el
  `awaitVideoStart()` y el `motivo()` del acuse honesto. El único nombre que
  desapareció es `REINTENTO_EMISION_MS`: su espera la hace `REINTENTO_MS`
  (1 200 ms) entre pieza fallida y siguiente. Nada del `REPEAT_MODE_ONE` más que
  en el comentario que explica por qué ya no va.
- `hub/server.js` (1 468 líneas) conserva la rama `playback` y compila
  (`node --check`), igual que `analizar-medio.js` y `recodificar.js`.
- Kotlin compila entero en esta PC: `./gradlew :app:compileDebugKotlin` sin
  errores.
- La APK del repo, `tv-app/dist/kioskcast-tv-2.14-debug.apk`, está firmada con
  `9b16f4c8…`, el mismo certificado de la 2.13 que ya va en los TVs: se instala
  con `install -r` y no borra token ni host. **Ojo con esto:** ese keystore vive
  en la PC de la casa. Si la 2.14 se recompila en la otra PC sale con certificado
  distinto y obliga a desinstalar en cada TV. La APK de la flota se compila siempre
  en la misma máquina; el `.apk` del repo es el que se reparte.
- `LEEME.txt` apuntaba a la APK 2.13, que no está en el repo: corregido a 2.14.
- `.gitignore` ya no deja escapar `media/` (contenido subido al panel) ni el
  andamio `cloud/` con sus cachés de build; un `git add -A` en esta carpeta
  habría metido 138 archivos de basura. Las `.env` ya estaban cubiertas.

### Lo que queda por hacer en terreno

- El hub instalado en `C:\KioskCast` (1 462 líneas) **no tiene todavía la rama
  `playback`**: es el de antes de la unificación. Para que el panel empiece a ver
  los fallos de reproducción hay que copiar el `hub/` del repo sobre el instalado
  y reiniciar el servicio, cosa que corta la emisión unos segundos.
- El botón «abrir app» del panel sólo funciona en el Apollo si la app tiene el
  app-op de superposición concedido (`adb shell appops set
  com.servitecbaq.kioskcast SYSTEM_ALERT_WINDOW allow`); sin él, Android 11 aborta
  el `startActivity` que manda el servicio porque no tiene ninguna ventana visible.
  Es un paso por TV, y con `pm clear` se pierde.

## Prueba en terreno del aviso discreto (2026-11-02, 23:03)

Se paró el servicio `KioskCastHub` con las dos TV emitiendo y se volvió a levantar:

- Corte 23:03:38 → el hub relanzado 23:04:25; los dos TVs reconectaron solos
  (`.40` a las 23:04:24, `.44` a las 23:04:27).
- Durante los ~47 s sin hub, ambas pantallas siguieron con la emisión y
  únicamente mostró el rectángulo ámbar arriba a la derecha: «Sin hub ·
  reintentando» en el Apollo y «Sin hub · buscando» en el Sgamer. El panel
  grande de reconexión no apareció, que es lo que se pedía.
- Al reconectar, el aviso desapareció **pero volvió el panel grande** tapando la
  emisión. No era del badge: `onConnected()` siempre hacía `showPanel(true)`,
  comportamiento anterior a esta versión. Corregido en 2.16: si el bucle sigue
  vivo, el reencuentro limpia el aviso y deja el panel escondido.

Firmas: la 2.15 y la 2.16 se compilaron en esta PC, así que entran con
`install -r` sobre los dos TVs (mismo certificado `ee1334cf…`). La APK del repo
sigue siendo la 2.14 firmada con el keystore de la casa; mientras no se unifique
el keystore, las APKs de una máquina no actualizan a las de la otra.
