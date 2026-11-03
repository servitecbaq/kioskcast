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
4. El analizador del hub de producción (fuera de este repositorio) mira la cabecera
   y la tasa de píxeles, no el perfil/nivel ni el resto del contenedor: 1440p30
   pasa como `ok`.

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
  sigue en el hub: no emitirlo en este modelo.
- El arreglo del analizador (rechazar o recodificar 1440p/High@L5 y validar el
  contenedor con una decodificación completa) corresponde al hub de producción,
  que no está en este repositorio, igual que la fuente de la APK 2.13 instalada.
- Verificado el 2026-11-02 tras reiniciar el TV: la 1080p de iQor y la
  recodificación de Mora reproducen con `media.codec` al 6-8 % de CPU.
