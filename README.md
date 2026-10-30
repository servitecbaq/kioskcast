# KioskCast

Kiosco de imágenes y vídeo para Android TV: un **hub** que corre en un PC (Node, sin servicios
externos) y una **app** que se queda a pantalla completa y se reabre sola si alguien se va al home.
El contenido se manda desde el navegador del PC; el mando del TV no puede pausarlo ni adelantarlo.

```
hub/      servidor Node: portal web + reparto de contenido por LAN
tv-app/   proyecto Android (Java puro, sin AndroidX) de la app del kiosco
apk/      KioskCast.apk ya compilada, lista para instalar en más TVs
media/    carpeta local de ejemplo (fuera del control de versiones)
portable/ el mismo hub con Node embebido y la APK dentro: se lleva en memoria USB
```

Todo el proyecto cabe en una sola carpeta (`Downloads\kioskcast`). `hub/` es el código fuente del
servidor; `portable/` es ese mismo hub montado para arrancar sin instalar Node, con `apk\` y su
LEEME — es la copia que está en marcha en la tienda.

**Para modificar el proyecto** — cambiar el portal, el servidor, la app del TV o la compilación —
está [CONTRIBUTING.md](CONTRIBUTING.md): el mapa de archivos, el protocolo hub ↔ TV, las invariantes
que no deben tocarse sin un televisor delante y cómo probar los cambios.

## La nube

`cloud/` es el plano de control multi-tenant: cuentas, organizaciones y pantallas. **No sustituye al
hub**: el hub sigue reproduciendo en la tienda y aguanta sin internet; la nube solo coordina. Cierra
M0 (alta de organización, login, lista de pantallas) con API Fastify + Prisma/Postgres y una consola
Next.js que usa los mismos tokens de color del portal. Arranque, pruebas y decisiones en
[cloud/README.md](cloud/README.md).

## Requisitos

- PC con Node 18 o superior, en la misma red que los TV.
- TV con Android 8 (API 26) o superior. Probado en un TCL C06_2K_GB (Android TV 11, 918 MB de RAM) y
  en un Expressluck Apollo Premium4K.

Al TV no hay que tocarle ni un puerto ni una IP: el hub se anuncia por mDNS y el TV lo encuentra
solo. Lo único que todavía necesita un permiso es el vigía que reabre el kiosco tras un HOME.

## Arrancar el hub

```
cd hub
npm install
node server.js
```

Imprime la dirección del portal, p. ej. `http://192.168.40.87:8420`. Variables de entorno:

| Variable | Para qué |
| --- | --- |
| `KIOSKCAST_PORT` | Puerto (por defecto 8420) |
| `KIOSKCAST_TOKEN` | Token que deben llevar las rutas del TV; sin él, la LAN entera manda |
| `KIOSKCAST_MEDIA` | Carpeta inicial de recursos (luego se elige en la página) |
| `KIOSKCAST_HOST` | Fuerza la IP que se anuncia a los TV |
| `KIOSKCAST_MDNS` | `0` apaga el anuncio: el hub no se muestra a los TV (dos hubs en la misma red) |
| `KIOSKCAST_MDNS_NAME` | Nombre con el que se anuncia; hace falta otro si hay un hub en marcha |
| `KIOSKCAST_CLOUD_URL` | Base de la API de la nube. Vacío: el hub no se enlaza |
| `KIOSKCAST_CLOUD_TOKEN` | Token del hub que entrega la consola al darlo de alta |

En Windows, `arrancar-hub.bat` hace lo mismo con la ruta de ejemplo.

## La nube (opcional)

`cloud/` es el plano de control multi-tenant: cuentas, hubs y consola web con las pantallas en vivo.
Con las dos variables `KIOSKCAST_CLOUD_*` el hub se enlaza y sus televisores aparecen en el navegador,
donde se les puede mandar pausa, seguir, parar, rearmar y volver a buscar el hub. **Sin ellas no cambia
nada**: el hub sigue siendo el mismo kiosco de LAN y reproduce con internet caído.

El alta del hub y el token están en **Hubs**; arranque, rutas y decisiones en
[cloud/README.md](cloud/README.md).

## El portal y su contraseña

Un hub nuevo siembra `admin` / `admin` y lo marca como provisional: el portal **nunca** queda abierto a
la LAN, pero mientras siga esa contraseña un aviso rojo recuerda cambiarla. Se cambia desde dentro, en
*Cambiar contraseña* (pide la actual, ocho caracteres como mínimo, y retira las sesiones abiertas en
otros equipos).

Para poner la definitiva desde la terminal, o recuperar el acceso si se pierde:

```
cd hub
node server.js --set-password admin
```

Escribe la contraseña en la terminal: se guarda **solo su hash scrypt** en `hub/settings.json`, que
está fuera del control de versiones. La contraseña no viaja en el código ni en el repo.

## Instalar la app en un TV

El camino normal no lleva ADB: copia `apk/KioskCast.apk` a un USB, ábrelo con un explorador de
archivos del TV, acepta *orígenes desconocidos* y arranca KioskCast. El TV se apunta solo al hub.

Con ADB, si ya tienes el PC con platform-tools:

```
adb connect 192.168.40.12:5555
adb install -r apk/KioskCast.apk
adb shell monkey -p com.servitecbaq.kioskcast -c android.intent.category.LEANBACK_LAUNCHER 1
```

### Para que el kiosco se reabra solo después de un HOME

Android 10+ no deja que un servicio en segundo plano ponga su propia activity en pantalla. El atajo
que parece hecho para esto —la notificación con `setFullScreenIntent`— no sirve en un TV: el sistema
solo la lanza cuando el equipo está dormido o bloqueado, y un televisor enchufado nunca entra en ese
estado (probado en el Apollo: la notificación se publica con canal de importancia alta y el
permiso concedido, y aun así el `startActivity` sigue saliendo `isBgStartWhitelisted: false`).

Queda el app-op de superposición. No dibuja nada encima: es lo que autoriza al vigía a reabrir el
kiosco desde segundo plano. En los TV probados no hay pantalla de Ajustes para darlo a mano, así que
se da una sola vez por equipo:

```
adb shell appops set com.servitecbaq.kioskcast SYSTEM_ALERT_WINDOW allow
```

Con `install -r` sobrevive a las actualizaciones; se pierde si borras los datos (`pm clear`). Sin él
el kiosco funciona igual —alta, contenido, bucle— pero un HOME deja el launcher en pantalla hasta
que alguien vuelva a abrir KioskCast.

### Si el hub no se anuncia por mDNS

Pasa cuando el TV y el PC están en redes distintas o el switch no deja pasar multicast. Fija su
dirección a mano una vez:

```
adb shell am start -n com.servitecbaq.kioskcast/.StatusActivity --es host 192.168.40.87
```

Con `KIOSKCAST_TOKEN` activo, añade `--es token EL_TOKEN` al mismo comando.

## Usar el portal

- **Televisores**: lista lo que está en línea; `en línea · kiosco suelto` significa que el vigía está
  desarmado, `en bucle (N)` que está con una lista montada. El lápiz **✎** le pone el nombre que quieras
  ver en el portal (se guarda en `settings.json`, el TV no tiene que enterarse); dejarlo vacío devuelve
  el nombre que el propio TV reporta.
- **Grupos**: `Todos los TVs` es el destino por defecto si no hay grupos. Con **➕ Crear grupo…** en el
  desplegable de un TV nace un grupo con ese TV dentro, y los chips de abajo sirven para renombrar (**✎**),
  borrar (**×**) y, sobre todo, **elegir a quién mandas**: el bucle, la pieza suelta y los mandos van al
  destino marcado, así que dos grupos pueden estar reproduciendo contenido distinto a la vez. Un TV solo
  está en un grupo (moverlo lo saca del anterior).
- **Contenido**: navega por carpetas (incluidas las letras de disco en *Este equipo*), toca una
  tarjeta para armar la lista en el orden que quieras y pulsa **Reproducir en bucle**. El vídeo se
  reproduce entero; cada imagen dura los segundos del campo. **Enviar** manda una pieza suelta y
  corta el bucle.
- **Apps del TV**: abre cualquier app instalada (eso suelta el kiosco para que el vigía no se la
  coma); el botón *KioskCast* lo rearma. **Recargar** pide la lista otra vez. Estas dos siempre van al
  TV concreto que tengas marcado en la lista, nunca al grupo: las apps son de un aparato.
- **Mando del TV**: tragado todo menos **ATRÁS**, que suelta el kiosco y devuelve el launcher.
  Salida de emergencia sin PC: Ajustes > Aplicaciones > KioskCast > Forzar parada.

## Compilar la APK

```
cd tv-app
set JAVA_HOME=C:\path\al\jdk-17
gradlew assembleRelease
```

Pide un JDK 17 y el SDK de Android con `platforms;android-34` y `build-tools;34.0.0` (en este PC se
montaron con `winget install Microsoft.OpenJDK.17` y `sdkmanager --licenses`). Si el clone no tiene
`tv-app/local.properties`, créalo con `sdk.dir=C:\\ruta\\al\\Sdk`: es de cada equipo y está fuera del
control de versiones.

El resultado va a `tv-app/app/build/outputs/apk/release/app-release.apk`; cópialo a
`apk/KioskCast.apk` para que quede versionado. `assembleDebug` sirve igual. Está firmado con la clave
de depuración de tu máquina: **una APK firmada con otra clave no se actualiza encima**, hay que
desinstalar el TV primero. La 1.1 (versionCode 2) se firmó con una clave distinta a la de la 1.0.

## Seguridad

**Este repositorio debe ser privado.** El hub sirve cualquier archivo de la carpeta de recursos a
quien esté en la red, `/api/folders` navega por el disco del PC anfitrión, y el portal se abre con una
sola contraseña. Antes de subir nada, comprueba que `hub/settings.json` (hash de la contraseña,
secreto de sesión y los nombres y grupos que se escriben desde el portal), `portable/hub/settings.json`
y las carpetas `media/` no están trackeados:

```
git ls-files hub/settings.json portable/hub/settings.json media/ portable/media/
```

Debe salir vacío. Tampoco viaja el runtime del hub portable (`node.exe`, 90 MB, más las DLL del
redistributable): se rehace como dice [CONTRIBUTING.md](CONTRIBUTING.md). La red de la tienda o la
oficina donde corra el hub tiene que ser de confianza; si no lo es, arranca con `KIOSKCAST_TOKEN`.

**Cambia `admin` / `admin` el primer día.** Es la siembra de arranque para que el portal no nazca
abierto; mientras esté puesta, cualquier equipo de la red puede mandar a los televisores. El aviso del
portal lo recuerda, y `KIOSKCAST_MDNS=0` en un hub de pruebas deja a los TVs reales fuera de peligro
mientras tanto.

## Limitaciones conocidas

- El hub no puede autoarrancar tras un reinicio del TV en TCL: `TclAppBoot` corta el
  `BOOT_COMPLETED` con `callee_does't_have_OP_AUTO_START_permission`. En el Apollo sí arranca solo.
- El anuncio mDNS lleva `host: <equipo>.local` a propósito. Sin el sufijo, Android lee el PTR y el
  SRV, pregunta la dirección del nombre sin punto y se queda sin respuesta: `resolve fallido 3` y
  "buscando hubs" para siempre. Si cambias el nombre del hub, deja que `os.hostname()` siga la
  entrada A.
- El pin a mano caduca: si el hub fijado no responde durante un minuto, el TV vuelve a buscar por
  mDNS, así que un apunte hecho en una red difícil no deja el TV atado a una IP.
- El bucle vive en memoria: al reiniciar el hub hay que volver a montarlo. Lo que sí sobrevive son los
  nombres y los grupos del portal, y como el id del TV no cambia, al registrar otra vez el TV ya
  encuentra su grupo y su nombre.
