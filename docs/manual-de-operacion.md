# KioskCast — Manual de funcionamiento

Versión de referencia: hub **2.25.0** · APK de las pantallas **2.25** (versionCode 27).
Escrito el 2026-11-03 sobre lo que hace el código, no sobre lo que debería hacer.
Para volver a sacar el PDF tras tocar este archivo: `node docs/hacer-pdf.mjs docs/manual-de-operacion.md`.

El documento tiene dos partes. La **primera es para quien emite**: abre el panel, elige
contenido y lo pone en las pantallas. La **segunda es para quien monta y mantiene el
sistema**: servidor, servicio de Windows, APK, permisos y diagnóstico. Lo que se dice en
la primera parte no exige haber leído la segunda.

---

# Parte I — Uso diario

## 1. Qué es KioskCast

Un **hub** (un PC en la red local) que guarda vídeos e imágenes y manda lo que hay que
poner en unas **pantallas** (TVs o cajas Android con la app KioskCast). Todo se maneja
desde un **panel** abierto en el navegador de cualquier equipo de la misma red.

Nada sale a internet ni pasa por ningún servidor externo: los medios, las órdenes y el
estado viajan solo por la LAN. Si se corta el internet de la empresa, el kiosco sigue
emitiendo. Si se apaga el hub, las pantallas siguen con lo último que recibieron hasta
tres minutos después (ver §10).

## 2. Entrar al panel

```
http://<IP-del-hub>:8421
```

Usuario y contraseña los da el administrador. La sesión dura 12 horas. Cinco intentos
mal consecutivos bloquean el equipo durante 5 minutos, así que si falla, no es que se
haya caído el sistema: es que hay que esperar o pedir la contraseña otra vez.

Abajo a la izquierda está tu cuenta, con dos iconos: la **llave** para cambiarte la
contraseña tú solo y la **puerta** para salir. El punto del avatar es el hilo con el hub:
**verde** en vivo, **rojo** si se cortó. Con el punto rojo el panel muestra datos viejos.

## 3. Las pestañas

| Pestaña | Para qué |
|---|---|
| **Pantallas** | el estado en vivo de cada TV y todos sus mandos |
| **Grupos** | repartir las pantallas en conjuntos con nombre (Recepción, Almacén…) |
| **Medios** | subir, ver la ficha y recodificar vídeos e imágenes |
| **Listas** | secuencias guardadas con nombre, para emitir de un clic |
| **Registro** | actividad en vivo: conexiones, órdenes y acuses (solo administrador) |
| **Usuarios** | cuentas y qué puede hacer cada una en cada pantalla (solo administrador) |

## 4. Subir contenido

En **Medios → subir**. Acepta `.mp4`, `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp` y `.apng`,
hasta 2 GB por archivo.

Al terminar, cada vídeo trae su **ficha** (resolución, fps, perfil y nivel del códec) y un
semáforo. Esto es lo más importante de la pantalla y es la razón de existir del sistema:

- **En verde (`ok`)** — cualquier TV Android corriente lo reproduce.
- **En amarillo (`marginal`)** — 4K a 30 fps. Los paneles de gama baja suelen quedarse
  cortos.
- **En rojo (`excede`)** — por encima de 1080p a 60 fps o 4K a 30. **No se va a ver.** La
  TV no avisa: el decodificador se rinde al preparar la pista y la pantalla se queda con
  el último cuadro de lo que hubiera antes, que parece un fallo de red pero no lo es.

El botón **↻** de la fila recodifica la pieza a 1080p con el fps del original, le da nombre
nuevo y **sustituye la pieza en todas las listas que la usaban, conservando el orden**. La
primera vez que se pulsa, el hub se baja ffmpeg solo (unos 79 MB, una sola vez); no hay que
instalar nada. El avance se ve en la propia fila.

Consejo: si un vídeo va a estar siempre en bucle, súbelo en 1080p. No hay nada que ganar
subiendo 4K a un kiosco.

## 5. Listas

En **Listas** se guarda una secuencia con nombre y su orden de reproducción. Al emitirla,
el panel pregunta **dónde** (§7). Cada pieza dura lo que manda su propio contenido: el
vídeo hasta el final; la imagen animada se mueve a la velocidad de fotogramas que trae el
archivo; una imagen fija ocupa 8 segundos.

## 6. Grupos

En **Grupos** se agrupan pantallas con nombre. Un grupo es solo una lista de pantallas, no
un reproductor: no tiene emisión propia ni estado común. Dos grupos pueden estar mostrando
contenido distinto a la vez sin molestarse. Una pantalla puede estar en varios grupos y
entonces **manda la última emisión que recibió**, sin prioridades.

## 7. Emitir

Desde **Pantallas** (con casillas marcadas → «Emitir en seleccionadas»), desde **Listas**
(«Emitir») o desde la barra superior («Emitir en todas»). El cuadro que sale tiene siempre
la misma forma y dos apartados:

1. **Dónde** — tres opciones: *todas las pantallas* (dice cuántas están en línea), *un
   grupo* (casillas por grupo, con `x/y en línea`) o *pantallas concretas* (casillas
   por pantalla; solo aparecen las que están en línea).
2. **Medios (orden de reproducción)** — las piezas, en el orden en que van a sonar.

El botón **Emitir** no deja enviar sin destino elegido: si marcas un grupo sin casilla, te
lo dice. Las pantallas caídas se ignoran solas; el panel informa de cuántas se enviaron y,
si a alguien le faltaban permisos, cuántas se omitieron.

**Qué se ve en la TV después:** si la pantalla estaba usando otra app, la emisión se oye al
instante y —si el aparato tiene el permiso de superposición concedido— también se ve
encima. Si no lo tiene, se oye pero la imagen sigue siendo la de la otra app. Eso lo arregla
el técnico (§17), no el operador.

## 8. Mandos de cada pantalla

Cada tarjeta de **Pantallas** tiene:

| Mando | Qué hace de verdad |
|---|---|
| **Emitir / Pausa / Parar** | Pausa congela la pieza en curso; Parar corta la emisión |
| **Candado «Sujetar kiosco»** | mientras esté puesto, la pantalla del TV es nuestra: si alguien abre otra app, la recuperamos en un par de segundos |
| **Volumen − / + / silencio** | la ganancia del reproductor de la app, de 0 a 100 % |
| **Ver apps** | lista lo instalable del TV y lanza cualquiera con un clic |
| **Captura de pantalla** | foto de lo que está mostrando esa pantalla |
| **Recargar agente** | reinicia el servicio de la app sin tocar el aparato |

Cuatro cosas que conviene saber para no pelearse con la pantalla:

- **El volumen del 100 % no es el volumen del TV.** Lo que manda KioskCast es la ganancia
  de su propio reproductor. Si alguien bajó el TV con su mando al 20 %, un 100 % suena al
  20 % de ese TV. El volumen maestro del aparato no se puede gobernar desde aquí.
- **«Parar» no quita el candado.** Corta la emisión, pero la pantalla sigue retenida por
  KioskCast. Para liberar el TV está el candado, y solo desde el panel.
- **Si lanzas una app con «Ver apps», se le respeta un minuto** antes de que el kiosco
  recupere la pantalla. No es que no funcione: es que no se le tapa justo lo que pediste.
- **El candado se pinta con lo que el TV reporta, no con lo que se le pidió.** Si sale
  abierto después de cerrarlo, es que ese aparato no pudo sujetar la pantalla (normalmente,
  falta el permiso de superposición).

Sobre la **captura de pantalla**: se ve lo nuestro —el vídeo del kiosco o la emisión en
superposición—. No se ve la pantalla entera cuando hay otra app al frente sin emisión
nuestra: Android no deja fotografiar la ventana de otra aplicación sin un consentimiento
que hay que aceptar en el propio TV cada vez. Cuando la captura no es posible, el panel no
muestra un cuadro negro: muestra el motivo.

## 9. Qué puede hacer cada cuenta

El administrador lo decide en **Usuarios**, y son tres cosas distintas:

- **Qué puede**: *Administrador* (todo) o *Usuario*. Aparte, el interruptor **«Gestionar
  contenido»**: subir, borrar y recodificar piezas y tocar las listas. Se puede dar a un
  usuario normal sin hacerlo administrador.
- **Qué pantallas**: por cada TV se elige **nada / Ver / Emitir**. *Ver* enseña la tarjeta
  con su estado pero sin casillas ni botones («solo lectura»); *Emitir* da contenido y
  control del aparato. Arriba hay «Ninguna» y «Todas», y por cada grupo un botón que
  concede a sus miembros de golpe.
- **Si está activa**: a quien se va de vacaciones se le **apaga**, no se le borra, para que
  conserve sus pantallas al volver.

Los cambios se notan al instante, sin reiniciar el hub. El administrador no necesita
concesiones: ve y manda en todas, incluidas las pantallas que se registren después. No se
puede uno quedar sin quien mande: no se deja borrar la propia cuenta ni apagar o degradar
al último administrador activo.

Y una advertencia honesta: esconder botones es comodidad, no la barrera. Los permisos los
comprueba el hub en cada petición, así que una cuenta con las herramientas de desarrollo
abiertas sigue rebotando en el 403.

## 10. Qué pasa cuando se corta el hub

Esto es lo que la gente pregunta cuando ve el kiosco raro, y tiene tres comportamientos
distintos según cuánto dure el corte:

1. **Corte corto, con emisión en pantalla.** La pantalla **sigue emitiendo** (tiene el
   contenido descargado) y solo aparece un **rectángulo discreto arriba a la derecha**, en
   ámbar: «Sin hub · reintentando» o «Sin hub · buscando». No se corta el vídeo, no se
   llena la pantalla de avisos. El rectángulo desaparece solo cuando vuelve el hub.
2. **Corte corto, sin nada en pantalla.** Ahí sí sale el panel de configuración grande,
   con la IP del hub y el botón «Buscar»: es el caso en que hace falta que alguien escriba
   la dirección si el hub cambió de IP.
3. **Corte largo (3 minutos) con la pantalla retenida.** Se libera: se para el bucle, cae la
   superposición y se quita el candado. Es deliberado —si quien manda ya no escucha, el TV
   vuelve a ser del usuario y el mando de la TV funciona otra vez—. Al volver el hub, la
   pantalla ya no está sujeta y hay que volver a emitir.

Si el hub se apaga y se enciende (un reinicio del PC del hub, por ejemplo), las pantallas
reconectan solas en menos de un minuto y **siguen reproduciendo lo que ya tenían**; no hay
que volver a emitir salvo que se hayan pasado los 3 minutos del punto 3.

---

# Parte II — Administración

## 11. Piezas y puertos

| Pieza | Qué es | Dónde |
|---|---|---|
| Hub | Node.js + Express + ws + SQLite | `hub/server.js` |
| Panel | un solo archivo HTML/JS, sin CDN | `hub/public/index.html` |
| APK | Kotlin + Media3, minSdk 26 (Android 8) | `tv-app/` |

- **TCP 8421** — panel, API, WebSocket y medios.
- **UDP 8422** — descubrimiento (`KC_DISCOVER`); la TV encuentra el hub sin que nadie
  escriba su IP.
- Se cambian con `KIOSKCAST_PORT` y `KIOSKCAST_UDP_PORT`.
- El hub guarda todo en `hub/data/kioskcast.db`, las últimas capturas en
  `hub/data/shots/` y los medios en `hub/public/media/`.

## 12. Instalar el hub en Windows (lo cómodo)

`KioskCast-Setup.exe`: doble clic y Siguiente. Lleva su propio `node.exe`, no requiere Node
instalado, abre el cortafuegos, crea las carpetas y deja el hub como **servicio de Windows**
que arranca con el PC.

- Pide usuario y contraseña en la pantalla de acceso (usuario por defecto `servitecbaq`,
  contraseña mínima 6 caracteres). Se guardan con hash scrypt en la base de datos, nunca en
  claro. **En una actualización esa pantalla no aparece**: se conservan las credenciales.
- Queda en `C:\KioskCast\hub`, el servicio se llama **`KioskCastHub`** (autoarranque; si el
  proceso cae, NSSM lo levanta a los 5 s) y el log en `C:\KioskCast\hub\data\hub-servicio.log`
  (rota a los 2 MB).
- Reglas de cortafuegos `KioskCastHub TCP` (8421) y `KioskCastHub UDP` (8422), en los perfiles
  **privado y dominio** (nunca en una red pública). Las crea `netsh advfirewall`, sin consolas.
- El instalador **no toca nunca**, ni al instalar ni al desinstalar: `hub\data\` y
  `hub\public\media\`.
- Despliegue sin pantalla (`/VERYSILENT`, GPO/SCCM): el portal queda **sin cuentas** y nadie
  puede entrar; se avisa en el log. Para ponerlas después: `node server.js --set-password`.
- Cada `.exe` sale con su manifiesto al lado (`KioskCast-Setup.txt`): versión, commit,
  sha256, servicio, puertos y Node incluido. Es la forma de responder «qué hub trae este
  instalador» sin desempaquetar.

La versión del instalador sale de `hub/package.json` y va escrita **dentro** del `.exe`
(`VersionInfoVersion` y `VersionInfoProductVersion`), así que Explorer y «Aplicaciones y
características» la muestran sin abrir el manifiesto. Al cambiar el hub se sube ahí la versión
**antes** de compilar, y se mantiene en el mismo número que la APK: un `.exe` que dice 2.14
mientras las pantallas dicen 2.17 es lo primero que hace dudar a un técnico.

### Qué va a decir Windows al ejecutarlo

Hay **dos avisos distintos**, y se responden de forma diferente. En el PC de desarrollo está
medido (Windows 11 build 26300) que **Smart App Control está activado en modo evaluación**, y el
instalador sin firmar salió **bloqueado**.

1. **Control inteligente de aplicaciones** (Smart App Control, sólo Windows 11). Bloqueo directo:
   «no pudimos comprobar su publicador», **sin botón de «Ejecutar de todos modos»**: Microsoft
   dice que no hay forma de saltarse la protección para una app concreta. SAC evalúa cada
   ejecutable que se levanta y corta los que no están firmados.
2. **El aviso azul clásico de SmartScreen** (Windows 10, y Windows 11 con SAC apagado). Ése sí se
   salta: **«Más información» → «Ejecutar de todos modos»**. Es lo que verá la mayoría de los
   equipos de clientes, y lo que hay que decirles.

Que el archivo no es sospechoso lo confirma el histórico de Defender de este PC: **cero
detecciones** sobre todo el árbol de KioskCast (medido el 2026-12-02). SmartScreen y SAC no
miran el contenido; miran si quien firma tiene confianza.

Lo que se le dice a quien lo instala:

1. Si es el aviso azul: «Más información» → «Ejecutar de todos modos».
2. Si es el bloqueo de Smart App Control: en ese equipo hay que desactivar SAC (Panel de
   control → Seguridad de Windows → Smart App Control), o instalar desde la Microsoft Store. Es
   decisión del dueño del equipo, no del programa.
3. Si quiere comprobar el archivo antes de abrirlo, el sha256 está en el manifiesto de al lado:
   `Get-FileHash .\KioskCast-Setup.exe -Algorithm SHA256`.
4. Que el hub no necesita internet: una vez instalado, todo se queda en la red local.

Lo que ya no se puede achacar al instalador, porque se corrigió: metadatos de editor y versión
vacíos, el icono de Node.js en «Aplicaciones», y un `powershell.exe -ExecutionPolicy Bypass`
oculto para crear las reglas del cortafuegos (patrón que vigilan los antivirus). La página de
bienvenida ahora cuenta de entrada que va a registrar un servicio y abrir dos puertos, que es
para lo que pide administración; el texto de la ventana de UAC no se puede personalizar, es de
Windows.

Quitar el aviso desde el programa exige un **certificado de firma de código** de una autoridad
de certificación (Azure Trusted Signing o un OV/EV). Dos advertencias antes de gastar: un
certificado **autofirmado** no vale (Windows sólo confía en las raíces de su propio programa), y
en los instaladores de un solo archivo de Inno el `.tmp` que se extrae y se ejecuta no lleva
firma, que es la causa por la que hay fabricantes con certificado válido igualmente bloqueados
por SAC. La vía que SAC acepta por diseño es la **Microsoft Store**.

## 13. Instalar el hub a mano (Linux, Raspberry Pi o si prefieres verlo)

```bash
cd hub && npm install && node server.js
```

Al arrancar imprime el portal y la **huella del secreto** (los ocho primeros caracteres de
los 64 hex): es la credencial con la que se registran las APK, guardada entera en
`hub/data/hub-secret.json`. La huella sirve para comprobar dos equipos comparten el mismo
secreto; el valor completo no se imprime, porque el arranque del servicio queda copiado en
el log. **Antes del primer uso**, una sola vez:

```bash
node server.js --set-password            # o --set-password TU_USUARIO
node server.js --init-auth USUARIO CONTRASENA   # sin consola interactiva, para scripts
```

En Linux/Raspberry, servicio `systemd` (`kioskcast.service` con `Restart=always`) y
`ufw allow 8421/tcp`, `ufw allow 8422/udp`. En Windows manual, el mismo servicio con NSSM.
El detalle completo, con los ficheros de unidad y los comandos de NSSM, está en `LEEME.txt`.

## 14. Gestionar el servicio

```powershell
Get-Service KioskCastHub
Restart-Service KioskCastHub     # corta la emisión unos segundos
Stop-Service KioskCastHub
Get-Content C:\KioskCast\hub\data\hub-servicio.log -Tail 50
```

- Hay que estar en una **consola de administrador**. Desde una sesión normal,
  `Restart-Service` falla con «No se puede abrir el servicio…».
- Con el servicio en marcha **no** se lance `node server.js` a mano: falla con `EADDRINUSE`
  porque el 8421 ya está ocupado.
- Comprobación de que las TV están conectadas de verdad, sin abrir el panel:

```powershell
Get-NetTCPConnection -LocalPort 8421 -State Established | Select-Object RemoteAddress
```

Aparece una línea por pantalla conectada (más `::1`/`127.0.0.1` por el navegador del hub).

## 15. Actualizar el hub

Parar el servicio, sustituir los ficheros de `hub\` **excepto** `data\`, `public\media\`,
`node_modules`, `bin`, `runtime` y `settings.json`, y reiniciar el servicio. Lo que se lleva
el repo no es lo que está instalado: **el hub instalado es la producción**. Antes de afirmar
que «el cambio X no funciona», comprobar qué `server.js` está cargando el proceso en escucha
comparándolo contra el repo.

## 16. Instalar la APK en las pantallas

**Desde el panel (hub 2.27, recomendado cuando el TV tiene modo desarrollador)**: pestaña
**Montaje** → **Encender el control ADB** → **Escanear la red**. El hub busca los aparatos con el
puerto 5555 abierto, se listan como tarjetas y, sobre cada una, **Montar** hace de una vez lo que
antes se hacía a mano: instalar la APK subida al hub, conceder los dos permisos y arrancar la app.
Quedan además **Informe** (modelo, Android, qué app está al frente), **Captura** (foto de la
pantalla aunque el agente no conteste), **Permisos** y **Soltar** (force-stop, la salida de
emergencia del kiosco). La APK se sube en esa misma pestaña.

El hub no lleva adb dentro: lo busca en el PATH y, si no está, descarga los platform-tools de
Google a `hub\bin` (unos 12 MB, una sola vez). Con la función apagada no se lanza ningún proceso
de ADB en el PC. Los detalles y las trampas están en *Arquitectura y protocolo*, apartado
«Montaje por ADB».

**Por USB** (sin red ADB): copiar el `.apk` de `tv-app/dist/` a un pendrive, instalarlo en la
TV (permite «orígenes desconocidos») y abrir KioskCast una vez.

**Por ADB sobre la red, desde un terminal** (lo de arriba, a mano): en la TV, «ADB por red» en
Opciones de desarrollador.

```bash
adb connect <IP-de-la-TV>:5555
adb install -r tv-app\dist\kioskcast-tv-2.17-debug.apk
adb shell am start -n com.servitecbaq.kioskcast/.MainActivity
```

El primer `adb connect` a un TV nuevo muestra en la pantalla de la TV un diálogo de
autorización RSA: hay que aceptarlo una vez.

**Permisos que se conceden una sola vez por TV** (sin recompilar nada):

```bash
adb shell appops set com.servitecbaq.kioskcast SYSTEM_ALERT_WINDOW allow   # la emisión se ve encima de otra app
adb shell appops set com.servitecbaq.kioskcast GET_USAGE_STATS allow       # el panel sabe qué app está al frente
```

Sin `SYSTEM_ALERT_WINDOW` la emisión **se oye pero no se ve** cuando el TV está usando otra
app, y el candado «Sujetar kiosco» no puede cerrar la pantalla. Es el fallo más frecuente.
`GET_USAGE_STATS` es opcional: sin él la app reporta solo su propio nombre.

Ambos sobreviven a `install -r` y **se pierden al desinstalar**. Se comprueban con
`adb shell appops get com.servitecbaq.kioskcast SYSTEM_ALERT_WINDOW`.

## 17. La firma de la APK: por qué no se puede instalar encima de otra PC

Las APK se firman con el `debug.keystore` de la máquina que las compila
(`%USERPROFILE%\.android\debug.keystore`). Android **no deja** instalar una APK encima de
otra firmada con un certificado distinto: `INSTALL_FAILED_UPDATE_INCOMPATIBLE`. La única
salida es desinstalar, y al desinstalar se pierden las preferencias de la app
(`device_id`, `hub_secret`, `hub_host`, `hub_port`, `kiosk_hold`): la pantalla queda
desemparejada y hay que volver a enlazarla con su código de cuatro dígitos (manual de uso,
capítulo 7.1). Lo mismo pasa al borrarla del panel: el `DELETE /api/screens/:id` es definitivo
y el TV, al volver a anunciarse, entra como pantalla nueva.

**La regla es compilar y repartir siempre con el mismo keystore** (el `debug.keystore`
de la máquina habitual, o el mismo fichero copiado a todas las que compilen): así una
APK compilada en cualquiera de ellas actualiza con `install -r` a las pantallas de la
flota. Si una TV lleva todavía una APK firmada con otra clave, ese salto es **una vez
por aparato** y cuesta un desinstalar/reinstalar.

Para no perder el emparejamiento en ese salto, el técnico puede restaurar las preferencias:

```bash
# antes de desinstalar
adb shell run-as com.servitecbaq.kioskcast cat shared_prefs/kioskcast.xml > respaldo.xml
adb uninstall com.servitecbaq.kioskcast
adb install kioskcast-tv-2.17-debug.apk
adb shell "run-as com.servitecbaq.kioskcast mkdir -p shared_prefs"
adb push respaldo.xml /data/local/tmp/kioskcast.xml
adb shell "run-as com.servitecbaq.kioskcast sh -c 'cp /data/local/tmp/kioskcast.xml shared_prefs/kioskcast.xml && chmod 660 shared_prefs/kioskcast.xml'"
adb shell rm /data/local/tmp/kioskcast.xml
adb shell appops set com.servitecbaq.kioskcast SYSTEM_ALERT_WINDOW allow
```

Comprobar la firma de un APK antes de instalar:

```bash
apksigner verify --print-certs kioskcast-tv-2.17-debug.apk
```

Y qué versión hay montada en una TV (el hub no la guarda):

```bash
adb shell dumpsys package com.servitecbaq.kioskcast | grep version
```

## 18. Qué aporta cada versión de la app

| Versión | Qué cambió para el que opera |
|---|---|
| **2.13** | El acuse de emisión es honesto: si el códec no arranca, el panel lee el motivo y la pantalla lo muestra, en vez de reintentar en silencio sobre un cuadro congelado. |
| **2.14** | Los fallos de reproducción llegan al hub (`playback`), no solo al TV. |
| **2.15** | **Aviso discreto**: con emisión en pantalla, un corte del hub se anuncia con un rectángulo pequeño arriba a la derecha, sin tapar el kiosco con el panel de reconexión. |
| **2.16** | Al reconectar, si la emisión no se paró, **no vuelve el panel grande** encima del vídeo. |
| **2.17** | El canal con el hub **ya no se rinde** (antes, cuatro fallos en ~7 s dejaban el kiosco ciego durante horas) y, tras **3 minutos** sin contacto, libera la pantalla. |
| **2.19** | Eliminar un TV del hub es **borrarlo**: al volver a abrir la app se anuncia como una pantalla nueva y no manda nada hasta que en el panel se escriban los cuatro dígitos que él muestra (caducan a los 15 min y salen solos). |
| **2.20** | El código de enlace **aguanta los 15 minutos enteros**. Antes, a los 30 s el propio TV mandaba su señal de vida, el hub la leía como un hello inválido y lo cortaba; el TV volvía con un número nuevo y el que usted estaba leyendo ya no existía («ninguna pantalla espera con ese código»). En Pantallas ya no hay recuadro de pendientes: eso lo cuenta el Registro. |
| **2.21** | Al enlazar se puede escribir una **ubicación** (*Recepción*, *Vitrina norte*) y la **chincheta** de la tarjeta la cambia después sin dar de baja el TV (`PATCH /api/screens/:id`). La ubicación es el nombre de la pantalla en la tarjeta, en los grupos y en el Registro; el nombre de fábrica del TV queda en el aviso al pasar el ratón y ya no pisa la ubicación en cada hello. Sin ubicación, manda el nombre del aparato. |
| **2.22** | El **⏸ reanuda**. Antes era de una sola dirección: congelaba la imagen y no había modo de soltarla desde el panel, había que parar y re-emitir. Ahora el hub guarda el estado de pausa que manda el TV (`paused` en el heartbeat) y el botón se ve **ámbar con un ▶** mientras la pantalla está congelada, de modo que el mismo pulsado la suelta. Si no hay emisión, el ⏸ no hace nada y queda anotado en el Registro. Necesita la APK 2.22: con una anterior el hub no sabe si está en pausa y el botón sigue pausando a secas. |
| **2.23** | **Borrar un televisor deja ver su código.** Al eliminar la pantalla el TV volvía a pedir enlace, pero si estaba emitiendo seguía haciéndolo por encima: la ventana del kiosco tapa la pantalla donde va el código, así que nadie veía los cuatro dígitos y la pantalla no volvía al hub. En cuanto el hub anuncia que hay que volver a enlazar, el TV corta la emisión, suelta el candado del kiosco y baja la superposición; entonces el código se lee. Vive en la APK (versionCode 25): con una APK anterior el borrado sigue dejando el código tapado. |
| **2.24** | **Al borrar la pantalla, el TV se libera en el acto y el mando vuelve a funcionar.** Dos cosas estorbaban. La primera era de la 2.23: el aviso de enlace se atendía en el hilo de red, y al intentar cortar la emisión desde ahí Android rechazaba la llamada; el corte se quedaba a medias, el socket moría con él y el TV reconectaba una vez por segundo —el código nacía y caducaba sin que nadie lo leyera, y la pantalla seguía ocupada. Ahora los eventos del canal se entregan en el hilo principal y cada paso de la liberación va aparte, así que ninguno deja atrás el candado del kiosco. La segunda: el hub cortaba con 4002 el socket de una pantalla pendiente que avisaba de una pieza que no pintó o contestaba un comando tarde; ya lo tolera. Y el TV, cuando el hub le cierra la puerta con 4006 —que es exactamente «te borré»—, suelta emisión, candado y superposición sin esperar a la reconexión ni a los 50 minutos. Vive en la APK (versionCode 26) y en el hub 2.24.0; con una APK anterior el borrado sigue dejando el código tapado. |
| **2.25** | **El código no tapa la búsqueda del hub.** Con la 2.23 el número de cuatro dígitos pasó a llenar la pantalla del TV, y eso resultó ser un problema cuando el servidor está en otro segmento: el panel con el campo de la IP y el botón **Buscar hub en la red** quedaba cubierto, y no había forma de decirle a la pantalla a cuál hub ir. Ahora el código vive **dentro del panel de ajuste** (debajo del aviso, por encima del campo de la IP) mientras la app haya conectado sola con el servidor que tenía guardado; apenas usted pulsa **Buscar hub en la red** o escribe la IP y **Conectar**, el número del hub correcto pasa a llenar la pantalla, que es cuando ya no estorba nada. Si hub y TV no están en la misma red, el estado dice además que lo que apareció solo puede ser del servidor equivocado. Vive en la APK (versionCode 27); el hub no cambia. |

## 19. Autoarranque y por qué el candado manda

En algunos TVs (medido en un TCL Android 11) el firmware **veta** el arranque automático de
las apps instaladas por el usuario: el broadcast `BOOT_COMPLETED` no se entrega
(`TclAppBoot … isAllow='false'`) y poner el appop `APP_AUTO_START` en `allow` no lo evita.
La vía que sí levanta el kiosco es ser la pantalla de inicio:

```bash
adb shell cmd package set-home-activity com.servitecbaq.kioskcast/.MainActivity
```

pero en ese aparato dura un arranque: el launcher de serie se reafirma al siguiente, y una
reinstalación también lo borra. **No se puede prometer el autoarranque puro** en esos
modelos; es comportamiento del firmware, no un defecto de la APK.

Lo que sí funciona sin tocar el aparato es el **candado** (§8): con la app en ejecución, el
hub recupera la pantalla aunque el TV esté usando otra app. El agente es un **servicio en
primer plano** desde la 2.5, así que sigue atendiendo aunque se cierre KioskCast.

## 20. Vías de imagen para aparatos raros

Por defecto el vídeo va por Media3 sobre una `TextureView` (`tex`). Hay aparatos —cualquiera
con **Windows Subsystem for Android**— cuyo decodificador reproduce y suena a 30 fps pero no
entrega un píxel a ninguna superficie visible: la ventana queda negra a ojo y en cualquier
captura. Para esos está la vía `web` (Chromium decodifica por CPU y pinta en una vista
normal), que desde la 2.11 es la elegida por defecto en WSA y queda guardada en el aparato.

Se fuerza a mano sin recompilar:

```bash
adb -s <aparato> shell am start -n com.servitecbaq.kioskcast/.MainActivity --es superficie web
```

Valores: `web` (navegador), `tex` (normal), `sv`, `mp`, `img`, `capa` — estos cuatro son
mandos de diagnóstico, no para producción. Con `web` y el candado a la vez, la captura de
pantalla devuelve el motivo en vez de la miniatura: Android no deja fotografiar al navegador
desde la superposición. En el TV se ve igual.

## 21. Diagnóstico rápido

| Síntoma | Causa más probable | Cómo comprobarlo |
|---|---|---|
| La TV no encuentra el hub con «Buscar» | UDP 8422 bloqueado, o TV y hub en VLANs distintas / aislamiento de AP activado | escribir la IP a mano en el panel de la TV; desde el TV abrir `http://<IP>:8421` |
| Pantalla «desconectada» en el panel | TCP 8421 bloqueado, o el launcher del fabricante matando la app por memoria | `Get-NetTCPConnection -LocalPort 8421 -State Established`; dejar KioskCast como launcher |
| La emisión suena pero no se ve | falta `SYSTEM_ALERT_WINDOW` | `adb shell appops get …`; `adb logcat -s KioskCast` dice «sin permiso de superposición» |
| El panel siempre dice `com.servitecbaq.kioskcast` aunque veas otra app | falta `GET_USAGE_STATS`; además el evento de uso se escribe con retardo (~5 s) | conceder el appop y esperar |
| «Ver apps» sale vacía | APK anterior a la 2.1 (sin `QUERY_ALL_PACKAGES`) | `dumpsys package … \| grep version` |
| «Captura de pantalla» no trae imagen | pantalla dormida o ventana minimizada (pasa en WSA); o APK anterior a la 2.1 | leer el motivo en **Registro**; despertar el TV / restaurar la ventana |
| Una pieza no se reproduce en una TV | ficha en rojo (el decodificador se rinde por perfil/nivel o tamaño·fps) | **Medios**: recodificar con ↻; mientras la pieza esté mal, la pantalla se queda con lo último que había |
| Registro: «sin piezas descargables» | la TV no alcanza el hub | comprobar que la IP del portal es la de la LAN (no VPN) y que el TV abre `http://<IP>:8421/media/` |
| Acuse con ⚠ en un `PLAY_LOOP` | la APK dijo por qué no arranca (códec, archivo o permisos) | el motivo se lee tal cual en **Registro** y en la pantalla del TV |
| El kiosco se quedó ciego tras un corte largo | liberación a los 3 min (§10.3): es el diseño | volver a emitir; si pasa a menudo, revisar por qué se corta el hub |
| «sin respuesta … a PLAY_LOOP» en Registro | **falso negativo frecuente**: el comando se envió mientras el WebSocket estaba en un corte y el hub no esperó el acuse | mirar `current_hash` de la pantalla: si coincide con la primera pieza de la lista, se reprodujo |

## 22. Copias de seguridad y qué no se versiona

Hay que guardar (y **nunca** subir a git):

- `hub/data/` — base de datos (cuentas, pantallas, listas, grupos, logs), secreto del hub y
  las capturas.
- `hub/public/media/` — los vídeos e imágenes subidos.
- `hub/settings.json`, `auth.json`, `hub-secret.json` — credenciales.
- `hub/bin/`, `hub/runtime/`, `node_modules/` — se vuelven a bajar, no se copian.

Recodificación y análisis se rehacen solos; lo que no se recupera de ninguna forma es
`data/` y `public/media/`.

## 23. Dónde mirar cuando algo no cuadra

| Sitio | Contenido |
|---|---|
| **Registro** del panel | conexiones, comandos y acuses, con hora `HH:mm:ss` (solo admin) |
| `hub/data/kioskcast.db` | tablas `screens`, `media`, `groups`, `playlists`, `logs`, `users`, `permisos` |
| `hub/data/hub-servicio.log` | arranque del servicio y errores (rota a 2 MB) |
| `adb logcat -s KioskCast` | lo que ve la app del TV: vía de imagen, decodificadores, permisos |
| `tv-app/dist/` | la APK de trabajo, la que se reparte |
| `LEEME.txt` | despliegue completo, comandos de servicio, systemd y NSSM |
| `docs/arquitectura-protocolo.md` | el protocolo: mensajes, acciones y fronteras del sistema |

---

## 24. Licencia

El sistema está bajo **GPL-3.0** (texto en `LICENSE`, aviso en `NOTICE`), con Servitecbaq como
titular. Para el día a día esto significa tres cosas:

- Se puede instalar, usar, copiar y modificar **gratis**, sin pedir permiso ni pagar nada.
- Quien reparta KioskCast —o una versión suya con cambios— tiene que publicar esos cambios
  bajo la misma licencia. Nadie puede meterlo cerrado dentro de su propio producto.
- No hay garantía de ningún tipo. Lo que se rompa en un equipo ajeno no es responsabilidad
  nuestra, y por eso el despliegue lo hace o lo aprueba el técnico del cliente (§16).

Los vídeos e imágenes del cliente no son parte del programa: la licencia cubre el código, no su
contenido. El ffmpeg que se descarga la primera vez que hay que recodificar tampoco es nuestro:
es una build estática de terceros, también GPL-3.0.

## Lo que KioskCast no hace (para no prometerlo)

- No funciona por internet ni a través de nubes: es red local.
- No controla el volumen maestro del TV, ni el encendido/apagado del aparato.
- No arranca solo en firmwares que vetan el autoarranque (§19).
- No fotografía la ventana de otra app sin aceptar un aviso en el propio TV.
- No reproduce vídeo por encima de 1080p60 / 4K30 en paneles de gama baja: la ficha lo dice
  antes de emitir (§4).
