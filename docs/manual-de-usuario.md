# KioskCast — Manual de uso

Manual para quien enciende, monta y emite. Escrito el 2026-12-02 sobre el hub **2.25.0**
y la app de las pantallas **2.25**, y actualizado con lo que cambió después del 2.19.

No hace falta saber programar ni tocar ningún ajuste raro. Si algo del texto no coincide
con lo que ve su pantalla, mire primero la versión: se lee abajo a la izquierda del panel
y en el archivo `LEEME.txt` de la carpeta del hub.

> **Sobre las imágenes de este manual.** Todas las capturas están hechas sobre un KioskCast
> de demostración con contenido inventado: la «Cafetería El Roble», sus carteles y sus tres
> TVs no existen. Sirven para ver dónde se pulsa, no como ejemplo de contenido.

![KioskCast](img/manual-usuario/cinema-at-home_rp9i.svg)

## Índice rápido

1. Qué es esto y qué piezas tiene
2. Lo que necesita tener preparado
3. Instalar el hub en el PC (el archivo `.exe`)
4. Qué va a decir Windows al abrirlo, y por qué
5. Abrir el panel y entrar
6. Instalar la app en el televisor
7. Que el televisor hable con el hub
8. Subir sus vídeos e imágenes
9. Montar una lista de reproducción
10. Agrupar pantallas
11. Emitir: poner contenido en las pantallas
12. Los botones de cada pantalla
13. Ver qué está mostrando un televisor
14. Repartir el mando: usuarios y permisos
15. El registro (por si alguien pregunta)
16. Copia de seguridad
17. Si algo no funciona
18. Palabras que aparecen en este manual
19. Licencia y créditos

[[page]]

# 1. Qué es esto y qué piezas tiene

KioskCast pone contenido en televisores y pantallas desde un PC de su red: ofertas, menús,
videos de marca, avisos. No necesita internet: todo se mueve por la red local del local.

Son tres piezas que trabajan juntas:

- **El hub.** Un programa que se instala en un PC con Windows. Guarda los archivos y manda
  las órdenes. Se instala con el `KioskCast-Setup.exe` y queda funcionando aunque nadie
  abra nada: se levanta solo cada vez que se enciende el PC.
- **El panel.** La pantalla de control, que se abre en el navegador de cualquier equipo de
  la misma red. Desde ahí se suben los archivos y se decide qué se emite en cada pantalla.
- **La app del televisor.** Se instala en cada TV Android (Android 8 o más nuevo). El TV se
  busca solo el hub en la red, pero no entra en él hasta que usted escribe en el panel el código
  de cuatro dígitos que el propio TV pone en pantalla (capítulo 7.1). Después baja el contenido y
  lo reproduce en bucle.

![Las tres piezas](img/manual-usuario/devices_odm4.svg)

Si se corta el internet, todo sigue funcionando. Si se apaga el PC del hub, las pantallas
siguen con lo último que recibieron durante tres minutos y luego se sueltan (vuelve a
mandar la app normal del TV).

[[page]]

# 2. Lo que necesita tener preparado

| Qué | Detalle |
|---|---|
| Un PC con Windows 10 o 11 | Es donde se instala el hub. Basta un equipo de oficina corriente. |
| El archivo `KioskCast-Setup.exe` | Lo entrega Servitecbaq. Pesa unos 27 MB. |
| Uno o varios TV Android | Android 8 o más nuevo. Vale cualquier Smart TV Android económico. |
| La app `kioskcast-tv-2.19-release.apk` | También la entrega Servitecbaq. Se lleva al TV en un pendrive. |
| Un pendrive formateado en FAT32 | Para llevar la app al televisor. |
| Que el PC y los TV estén en la misma red | Mismo router o mismo conmutador. Si uno va por cable y otro por Wi‑Fi pero son la misma red, vale. |

Un detalle que evita más de una tarde perdida: **el PC del hub debe tener una dirección fija
en la red**. Si el router le cambia la dirección al encender, los televisores se quedan sin
hub. Pida a quien administre la red que reserve la dirección del PC del hub en el router
(también llamado «DHCP estático»).

[[page]]

# 3. Instalar el hub en el PC (el archivo `.exe`)

1. Copie `KioskCast-Setup.exe` al PC donde quiere dejar el hub (Escritorio o Descargas).
2. Haga doble clic. Windows le pedirá permiso de administrador: acepte con **Sí**. Lo pide
   porque el hub se registra como servicio de Windows y abre dos puertos en el cortafuegos.
3. **Bienvenida** → **Siguiente**.
4. **Carpeta de destino**. Puede dejar la que viene (`C:\KioskCast\hub`) y pulsar
   **Siguiente**.
5. **Configuración de Acceso al Portal KioskCast**. Aquí decide cómo se entra al panel:
   - **Usuario administrador**: minúsculas, números, punto, guion o guion bajo; entre 2 y 32
     caracteres. El instalador trae uno escrito por defecto: cámbielo por el suyo.
   - **Contraseña del portal**: mínimo 6 caracteres, sin acentos ni eñe. Escríbala dos veces.
   Anote usuario y contraseña en un papel guardado en el local. Sin esa cuenta nadie entra al
   panel, ni siquiera quien reinstale el programa.
6. **Siguiente** y **Instalar**. Tarda medio minuto.
7. Al terminar, deje marcada **Abrir el panel de KioskCast en el navegador** y pulse
   **Finalizar**. Se le abre el navegador con la pantalla de acceso.

![Pantalla de acceso del panel](img/manual-usuario/01-acceso.png)

Si en algún momento actualiza KioskCast, vuelva a ejecutar el instalador nuevo encima del
antiguo: no le volverá a pedir usuario y contraseña (los respeta) y no tocará sus archivos
ni su configuración.

[[page]]

# 4. Qué va a decir Windows al abrirlo, y por qué

Al hacer doble clic es muy probable que aparezca una pantalla azul de SmartScreen con el
título **«No se pudo validar el publicador»** o «Windows ha protegido a su PC». No es un
virus ni un fallo del instalador.

![Por qué aparece el aviso](img/manual-usuario/safe_0mei.svg)

**Por qué sale.** Windows avisa de cualquier programa que no lleve un certificado de firma
de código pagado a una autoridad de certificación. KioskCast es software libre y se entrega
sin ese certificado: el coste anual de firmarlo no se sostiene en un producto libre, y la
firma no hace el programa más seguro, solo más caro. Lo que sí puede comprobar es que el
archivo no ha sido alterado: pida a Servitecbaq el código SHA‑256 que acompaña al instalador
y compárelo con el suyo. En una consola de Windows:

```
certutil -hashfile Descargas\KioskCast-Setup.exe SHA256
```

El valor que imprime debe ser idéntico al del correo o al del archivo `KioskCast-Setup.txt`
que se entrega junto al instalador.

**Qué pulsar.** En el aviso, pulse **Más información** y después **Ejecutar de todos modos**.
Con eso basta una vez.

**Si el aviso no trae botón «Ejecutar de todos modos»** es que en ese PC está activado el
*Control inteligente de aplicaciones* (Smart App Control), un modo de Windows 11 que bloquea
de raíz todo lo que no esté firmado o sea conocido, sin dejar excepciones. Para instalar:

1. **Inicio → Configuración → Privacidad y seguridad → Seguridad de Windows**.
2. **Control de aplicaciones y del explorador → Control inteligente de aplicaciones**.
3. Elija **Desactivado** y confirme. Vuelva a intentar el instalador.

En las versiones recientes de Windows 11 se puede volver a activar desde ese mismo menú; en
las más antiguas, desactivarlo es definitivo y solo vuelve con una reinstalación de Windows.
Si ese PC no es suyo, pídaselo a quien lo administre antes de tocarlo.

[[page]]

# 5. Abrir el panel y entrar

El panel es una página web que sirve el propio hub. Se abre desde cualquier equipo de la
misma red:

- En el PC del hub: `http://localhost:8421`
- Desde otro PC o desde el móvil: `http://<IP-del-PC-del-hub>:8421`, por ejemplo
  `http://192.168.1.40:8421`

Para saber la IP del PC del hub, abra una consola y escriba `ipconfig`; busque
«Dirección IPv4» en el adaptador que esté usando.

Al entrar verá las seis secciones de la barra izquierda:

![Panel, sección Pantallas](img/manual-usuario/02-pantallas.png)

| Sección | Para qué sirve |
|---|---|
| **Pantallas** | Ver los TVs conectados y mandarles órdenes. |
| **Grupos** | Reunir varias pantallas para emitirles a la vez. |
| **Medios** | Subir, revisar y borrar vídeos e imágenes. |
| **Listas** | Guardar un orden de piezas que se emite seguido. |
| **Registro** | La bitácora de todo lo que ha pasado. |
| **Usuarios** | Cuentas para el resto del equipo y lo que puede cada una. |

«Usuarios» solo se ve si está dentro con la cuenta administradora.

[[page]]

# 6. Instalar la app en el televisor

La app no está en la Play Store: se lleva uno mismo. Hay dos caminos.

## 6.1 Con un pendrive (el más sencillo)

1. En el PC, copie `kioskcast-tv-2.19-release.apk` a un pendrive (formateado en FAT32).
2. Pinche el pendrive en el TV.
3. En el TV, abra el explorador de archivos que traiga (o **Ajustes → Aplicaciones**) y
   busque el archivo `.apk`.
4. Al pulsarlo, el TV avisará de que es una «fuente desconocida» o «orígenes desconocidos».
   Acepte; en algunos TV hay que activarlo antes en **Ajustes → Seguridad → Orígenes
   desconocidos**.
5. Termine la instalación y **abra KioskCast una vez** desde el cajón de aplicaciones. Con
   eso queda lista: el hub la irá a buscar cuando se encienda el TV.

## 6.2 Por red, desde el PC (si el TV no deja instalar por USB)

Se hace con `adb`, la herramienta de diagnóstico de Android. Sirve cuando el TV tiene
activada la «depuración por Android Debug Bridge» (en los TV Android suele estar en
**Ajustes → Preferencias del sistema → Depuración Android**).

```
adb connect 192.168.1.55:5555
adb install -r kioskcast-tv-2.19-release.apk
```

Sustituya `192.168.1.55` por la IP del televisor. Este paso lo hace normalmente Servitecbaq
en el montaje, no el cliente.

## 6.3 Dos permisos que el TV pide (o no pide)

- **Notificaciones.** La primera vez que abre KioskCast el TV pregunta si puede enviar
  notificaciones. Diga que **Permitir**: la app trabaja en segundo plano y, sin ese permiso,
  Android la cierra antes de tiempo.
- **Aparecer sobre otras aplicaciones.** Este Android **no lo pregunta nunca**: hay que
  concederlo a mano en **Ajustes → Aplicaciones → KioskCast → Aparecer sobre otras
  aplicaciones → Permitir**. Si se olvida, el sonido se oye pero la imagen no tapa lo que
  hubiera en pantalla: el TV se queda con su menú de fondo. Es el fallo más frecuente.

[[page]]

# 7. Que el televisor hable con el hub

Abra KioskCast en el TV. Verá un panel con una línea de estado:

- `Probando «192.168.1.40»…` — recuerda un servidor de antes y lo comprueba; si no responde, lo
  olvida y pregunta a la red.
- `No encontré ningún hub en la red. Pulsa «Buscar hub en la red» o escribe su IP.` — la pregunta
  automática no dio con nadie (el hub está apagado, o está en otro segmento).
- `Buscando hub en la red…` y luego `Hub encontrado en 192.168.1.40.` — cuando es usted el que ha
  pulsado el botón.
- `Conectado a 192.168.1.40, que la app encontró sola. Si el hub de verdad está en otra red,
  escribe su IP o pulsa «Buscar hub en la red».` — el TV ya ve a un hub, pero lo encontró él, sin
  que usted lo eligiera: puede ser un servidor recordado o cualquier hub del mismo segmento. Aquí
  el código sale **dentro del panel**, no a pantalla entera (7.1).
- `Conectado a 192.168.1.40. Esperando enlace.` — ése ya es el hub que usted eligió con el botón o
  con la IP, y el código está a pantalla entera. Falta escribirlo en el panel.
- `Conectado a 192.168.1.40. Esperando emisión.` — la pantalla ya forma parte del hub.

![TV conectado](img/manual-usuario/connected_0xor.svg)

## 7.1 El código de enlace

Cuando el televisor está esperando enlace, ese número de cuatro dígitos es lo que hay que escribir en
el panel del hub. En grande sale con el aviso debajo: *Escribe estos cuatro dígitos en el panel del
hub, en «Añadir TV»*.

El número **a pantalla entera** sale después de que usted haya encontrado el hub —con el botón
**Buscar hub en la red** o escribiendo su IP en el campo **Conectar**—. Mientras el TV haya conectado
solo —con el servidor que recordaba, o con el primero que encontró en su red—, el código se ve
**dentro del panel de ajuste**, debajo del aviso y por encima del campo de la IP, sin tapar el botón:
si el hub está en otra red, ese número es del servidor equivocado y lo que hace falta a mano es poder
escribir la IP buena. En cuanto la busque o la escriba, el código del hub correcto pasa a llenar la
pantalla, y cambia: el que se ve a pantalla entera es siempre el del servidor al que acaba de apuntar
el televisor.

En el panel se hace desde **Añadir TV**, el botón que está en la cabecera de **Pantallas**: teclee
los cuatro dígitos que está mostrando el televisor y pulse **Enlazar**. El diálogo lista las
pantallas que están esperando en ese momento, con su modelo y los minutos que le quedan al código.
Antes del código hay una caja llamada **Ubicación**: ahí se escribe el nombre con el que usted
quiere llamar a esa pantalla —*Recepción*, *Mostrador*, *Vitrina norte*— y es el nombre que llevará
a partir de ahora. La vista de Pantallas no tiene ningún recuadro de pendientes —qué pantalla llamó a la puerta y
cuándo lo cuenta el **Registro de eventos** (capítulo 15)—. Al enlazar, el televisor aparece con su
tarjeta y su pantalla vuelve a lo que tocara.

![Diálogo Añadir TV](img/manual-usuario/17-enlace-codigo.png)

- La **ubicación manda sobre el nombre del aparato**. Los televisores se anuncian con el nombre que
  traen de fábrica (suele ser el modelo, y cuatro aparatos iguales salen con cuatro nombres
  idénticos); con la ubicación escrita, la tarjeta se llama como usted la bautizó y el nombre de
  fábrica queda a la vista al pasar el ratón por encima del título.
- Si deja la caja en blanco, la pantalla se queda con el nombre que se pone el televisor. Y si se
  equivoca o mañana muda el mostrador de sitio, la **chincheta** de la tarjeta la cambia usted
  cuando quiera, sin dar de baja el TV ni volver a leer su código (capítulo 12).
- La ubicación no se pierde cuando el TV se reconecta: el aparato vuelve a mandar su nombre de
  fábrica en cada aviso, pero ése ya no pisa el nombre que usted escribió.
- Se usa en todos lados: en la tarjeta, en los grupos, en las listas de emisión y en el
  **Registro de eventos**, que a partir del alta habla de la pantalla por su ubicación.

![Tarjeta con la ubicación por delante](img/manual-usuario/18-tarjeta-ubicacion.png)

Y se cambia cuando quiera con la **chincheta** de la tarjeta, sin dar de baja el televisor:

![Chincheta: cambiar la ubicación](img/manual-usuario/19-ubicacion-tarjeta.png)

- El número lo inventa el propio televisor y **caduca a los 15 minutos**. Si nadie lo escribe,
  sale otro solo, sin tocar el TV: si le da error, vuelva a mirar la pantalla porque el código
  que usted tecleó ya no es ese.
- El código no se guarda en ningún sitio y el panel no lo enseña nunca. Es la prueba de que
  alguien estaba delante del televisor leyéndolo, igual que el PIN de un Chromecast.
- La contraseña del portal **no** se escribe en el TV. Cuando el hub contesta a la búsqueda le
  entrega su clave interna de la casa, y con esa queda autorizado; el código es lo que faltaba
  para que además usted lo admita.
- Si el panel avisa de que «dos pantallas reclaman el mismo código», reinicie la app del
  televisor que sobre: sacará un número nuevo.

## 7.2 Si el TV no encuentra el hub

Si en cambio aparece `No encontré ningún hub en la red.`, hay dos salidas:

1. Pulse el botón **Buscar hub en la red**. Vuelve a preguntar por la red.
2. Escriba la IP del PC del hub en la caja «IP del hub (p. ej. 192.168.1.87)» y pulse
   **Conectar**. Se usa cuando el TV y el PC están en redes distintas (por ejemplo, uno por
   cable y otro por un Wi‑Fi separado) y la búsqueda por broadcast no llega.

El puerto no se escribe: siempre es el 8421. Si escribe la IP a mano, el TV hace la misma
pregunta directamente a esa dirección.

Una vez enlazado, el TV se queda registrado. Si se apaga y se vuelve a encender, se conecta solo
y **sin pedir código**. El código solo se vuelve a pedir si alguien elimina la pantalla del hub
(capítulo 12.1). Si el hub cambia de IP, el TV la reintentará y, si ya no responde, borrará el
recuerdo y volverá a buscar; en ese caso vuelva al paso 2.

[[page]]

# 8. Subir sus vídeos e imágenes

Se hace en **Medios**. Hay dos maneras: arrastrar los archivos al recuadro punteado, o
pulsar **Subir archivos** y elegirlos.

![Sección Medios](img/manual-usuario/07-medios.png)

- **Formatos admitidos:** MP4 para vídeo; PNG, JPG, JPEG, GIF, WEBP y APNG para imagen.
- **Tamaño máximo:** 2 GB por archivo.
- **Qué tarda:** un archivo pequeño sube al instante. Uno grande depende de su tamaño, y el
  hub lo analiza al terminar.

Cada archivo queda con una **huella SHA‑256** (la columna de la derecha). Es su DNI: los
televisores la usan para saber si la copia que tienen descargada es la misma o hay que
volver a bajarla. Por eso, si edita un cartel y lo vuelve a subir con el mismo nombre, el
hub lo guarda como archivo nuevo y los TV lo renovan solos.

## 8.1 La ficha de los vídeos

En la columna **Ficha** los vídeos muestran algo como `1920x1080@30 High@L4`: resolución,
cuadros por segundo y perfil del códec. El hub lo calcula leyendo el propio archivo y
decide si un televisor Android corriente lo puede reproducir:

| Lo que se ve | Qué significa |
|---|---|
| Ficha normal, sin marca | **Bien.** El TV lo reproduce sin esfuerzo. |
| Ficha con un ✘ y aviso rojo | El vídeo es muy pesado para un TV corriente (por ejemplo 4K a 60). Puede ir lento o no ir. |
| `sin analizar` | El hub no entendió el contenedor. Suele ser un MP4 truncado o un formato que no es MP4. Vuelva a exportar. |

Para los casos marcados existe el botón **Recodificar** en la fila: el hub descarga su
propio conversor y saca una versión apta para TV. Tarda según el tamaño del archivo y
muestra el progreso en la misma tabla.

## 8.2 Borrar

La papelera de cada fila borra el archivo del hub. Los TV dejan de mostrarlo en la siguiente
emisión. Si una lista o un grupo lo estaba usando, la lista queda con esa pieza fuera.

[[page]]

# 9. Montar una lista de reproducción

Una **lista** es un orden de piezas que se emite seguido. Es lo que usted elige cuando pulsa
«Emitir».

Vaya a **Listas** y pulse **Nueva lista**.

![Editar una lista](img/manual-usuario/09-lista-editor.png)

1. **Nombre**: algo que se entienda seis meses después («Rotación de mañana», «Promo navidad»).
2. **Medios**: marque las casillas. **El orden en que las marca es el orden de emisión**, así
   que marque de arriba abajo en el orden que quiere ver.
3. **Guardar**.

Cuánto dura cada pieza:

- Un **vídeo** dura lo que dure el vídeo.
- Una **imagen** se muestra **8 segundos**.

No hay un campo «segundos por imagen»: si quiere más tiempo de cartel, repítalo en la lista
o conviértalo en vídeo.

![Listas guardadas](img/manual-usuario/08-listas.png)

Para cambiar una lista existente, ábrala desde su fila y vuelva a marcar las piezas. Guardar
sustituye el contenido de esa lista; no crea una nueva.

[[page]]

# 10. Agrupar pantallas

Un **grupo** es un conjunto de TV al que se le emite de una vez. Con dos o tres pantallas no
hace falta; con ocho, se agradece.

![Sección Grupos](img/manual-usuario/10-grupos.png)

Pulse **Nuevo grupo**, escriba el nombre (por ejemplo «Vitrina», «Interior», «Local») y
marque las pantallas que entran.

![Crear un grupo](img/manual-usuario/11-grupo-editor.png)

Una pantalla puede estar en varios grupos a la vez. Grupos solo los ve y los crea la cuenta
administradora.

[[page]]

# 11. Emitir: poner contenido en las pantallas

Emitir es decirle a unas pantallas que bajen una lista o unas piezas y las pongan. Hay tres
caminos, y los tres abren el mismo diálogo:

- **Emitir en todas** (arriba a la derecha en Pantallas) — a todos los TV conectados.
- **Emitir en seleccionadas** — primero marque la casilla de cada tarjeta, luego el botón.
- El botón **▶** de una tarjeta — solo a ese TV.

![Diálogo Emitir](img/manual-usuario/04-emitir.png)

En el diálogo elija:

1. **Qué**: una lista guardada, o piezas sueltas marcándolas en la lista de medios (hay un
   filtro para encontrarlas por nombre).
2. **Dónde**: todas las pantallas, un grupo, o las pantallas concretas que marque.
3. **Emitir**.

Los TV reciben la orden al segundo y bajan lo que no tengan en su caché; cuando terminan,
su propia pantalla pasa a `Reproduciendo N pieza(s) en bucle.` y el punto de la tarjeta
queda en verde con la huella de la pieza en curso. Si algún archivo no se puede bajar, el
TV avisa con `No se pudo descargar ninguna pieza de la emisión.` y el hub lo anota en el
Registro.

Para **parar** una emisión: el botón **■** (cuadrado rojo) de la tarjeta, o **Emitir** con
otra cosa encima. Pausar con **⏸** deja la imagen congelada, no la quita, y el mismo botón la
reanuda: al pausar, el **⏸** se convierte en un **▶ ámbar** que significa «esta pantalla está
congelada, este pulsado la suelta». Con una APK anterior a la 2.22 el botón solo pausaba, y
había que parar y re-emitir para recuperar la imagen.

[[page]]

# 12. Los botones de cada pantalla

Cada tarjeta de la sección Pantallas tiene su fila de botones a la derecha.

![Tarjeta de una pantalla](img/manual-usuario/03-tarjeta.png)

| Botón | Qué hace |
|---|---|
| **▶** (verde) | Emitir en esa pantalla (abre el diálogo del capítulo 11). |
| **⏸** / **▶** (ámbar) | Pausar la pieza en curso. Cuando la pantalla ya está congelada el botón se ve ámbar con un ▶, y ese pulsado la reanuda. |
| **■** | Parar el bucle. El TV vuelve a su app normal. **No suelta el bloqueo de kiosco.** |
| **candado** | Sujetar el kiosco: el TV se queda pegado a KioskCast, aunque alguien pulse Inicio. Se vuelve a pulsar para soltarlo. |
| **altavoz − / silencio / +** | Bajar, silenciar o subir el volumen del contenido en ese TV. |
| **cámara** | Pedirle una foto de lo que está pintando ahora mismo (capítulo 13). |
| **rejilla** | Ver las apps instaladas en el TV y abrir una. |
| **recargar** | Reiniciar el agente del TV. Se usa cuando algo se ha quedado colgado. |
| **chincheta** | Cambiar la ubicación de la pantalla, o sea su nombre. Solo la ve el administrador; se explica en el capítulo 7.1. |
| **papelera** | Eliminar ese TV del hub. Solo lo ve el administrador; se explica abajo. |

Las tarjetas también dicen, en sus etiquetas, la IP del TV, el modelo, a qué grupos
pertenece, qué app tiene delante, su volumen y la huella de la pieza que está sonando. El
punto verde del título significa que está en línea; rojo, que el hub no tiene noticias
suyas. Al pasar el ratón por el título, si la pantalla tiene ubicación escrita, el aviso dice
cómo se anuncia el televisor.

![Apps instaladas en un TV](img/manual-usuario/05-apps.png)

El botón de la rejilla abre la lista de aplicaciones detectadas en el TV y permite lanzar
una. Sirve para ir a Ajustes, a YouTube o a lo que haga falta sin coger el mando del TV. Si
la lista viene vacía, pulse **Repetir petición**: el TV tarda unos segundos en responder la
primera vez.

## 12.1 Eliminar un televisor del hub

La papelera de la tarjeta borra ese TV del hub: se va del panel, de los grupos, de los permisos
de quien lo tuviera concedido y de las listas que lo apuntaban, y se le tira la última captura
guardada. El registro queda con una entrada diciendo quién lo hizo y cuándo. Es definitivo, no hay
lista de retirados.

**No basta con apagarlo o desinstalarle la app.** Un televisor se anuncia solo al hub cada vez que
arranca la app, y para eso solo necesita la contraseña de la casa — la misma que llevan todos los
aparatos de la instalación. Por eso el anuncio no vuelve a colarlo: la pantalla eliminada se
reconoce como nueva, y sin el código que ella misma pone en pantalla no entra.

Al eliminarla, si el TV estaba encendido se le corta la conexión y en un par de segundos vuelve a
pedir enlace con su código de cuatro dígitos, donde lo cuenta el capítulo 7.1: a pantalla entera si
usted había elegido el hub en esa sesión del TV, dentro del panel de ajuste si no. Si estaba
emitiendo, la
emisión se corta en ese momento y la pantalla se libera: la ventana del kiosco va por encima de
todo, así que mientras siguiera sonando taparía justamente el código que hay que leer. El mando del
televisor vuelve a ser suyo en el mismo instante de la papelera —no hay que reiniciar el TV ni
esperar a que se canse de emitir. Para devolverlo al hub
se hace igual que con uno recién instalado: **Añadir TV**, teclear el código, **Enlazar**. Y si no
lo enlaza nadie, ese televisor no recibe ninguna emisión, aunque siga encendido y con la
contraseña buena.

Si lo que quiere es que un TV desaparezca un rato pero seguir teniéndolo a mano, no le dé a la
papelera: pare la emisión con **■** y, si es suyo, apáguelo. Cambiarle el nombre o moverlo de
grupo tampoco exige eliminarlo: se hace desde su propia tarjeta.

[[page]]

# 13. Ver qué está mostrando un televisor

Pulse el botón de la **cámara** en la tarjeta del TV. Al cabo de uno o dos segundos se abre
una ventana con la foto exacta de lo que ese televisor está pintando en ese instante.

![Captura de un TV](img/manual-usuario/06-captura-tv.png)

Sirve para comprobar desde el mostrador que la vitrina está con la promo de hoy, o para
mandarle esa foto a quien corresponda cuando algo se ve raro. Si el TV no responde, el panel
avisa con «no devolvió ninguna captura».

[[page]]

# 14. Repartir el mando: usuarios y permisos

La cuenta administradora es la que escribió al instalar. Para que otra persona del equipo
abra el panel sin darle la llave maestra, se crean cuentas.

![Sección Usuarios](img/manual-usuario/12-usuarios.png)

Pulse **Nuevo usuario**:

![Crear un usuario](img/manual-usuario/13-usuario-nuevo.png)

- **Nombre**: minúsculas, números, punto, guion o guion bajo, entre 2 y 32 caracteres.
- **Contraseña**: el panel propone una generada; puede escribirla usted. Mínimo 6
  caracteres. Es la única vez que se ve en claro: anótela y entréguela.

Qué puede hacer cada cuenta, según lo que se marque:

| Casilla | Qué abre |
|---|---|
| **Administrador** | Todo: usuarios, grupos, contenido y pantallas. |
| **Gestionar contenido** | Subir, borrar y recodificar archivos; montar listas. No toca cuentas ni grupos. |
| Nada marcado | Entra, ve las pantallas que tenga concedidas y emite en ellas. |

Las pantallas concretas que ve cada cuenta se deciden en el botón del monitor de su fila:

![Permisos por pantalla](img/manual-usuario/14-usuario-permisos.png)

Cada pantalla se concede con un nivel:

- **Ver**: la ve en la lista y su estado, sin botones.
- **Usar**: puede emitir y mandarle órdenes.

Si una cuenta no tiene ninguna pantalla concedida, al entrar no ve nada: es normal, no es un
fallo. Las otras acciones de la fila son **llave** (ponerle contraseña nueva), **escudo**
(sube o baja de administrador), **candado** (apaga la cuenta sin borrarla: no puede entrar
hasta que se vuelva a encender) y **papelera** (la elimina con sus concesiones).

[[page]]

# 15. El registro (por si alguien pregunta)

**Registro** es la bitácora. Ahí queda anotado quién subió un archivo, quién emitió, desde
qué IP se intentó entrar, cuándo se conectó o se cayó un TV, qué pantalla pidió enlace y quién
la admitió o la eliminó del hub, y qué piezas se han descartado por no servir para un televisor.

![Registro](img/manual-usuario/15-registro.png)

Es la primera cosa que hay que mirar cuando algo «no funciona»: casi siempre el motivo ya
está escrito ahí. Se guardan las últimas entradas; las viejas se van solas para no llenar el
disco.

[[page]]

# 16. Copia de seguridad

Todo lo suyo está en dos carpetas dentro de la carpeta del hub (`C:\KioskCast\hub`):

- `data\` — la base de datos con usuarios, listas, grupos, registro y las pantallas
  registradas.
- `public\media\` — sus vídeos e imágenes.

Copiar esas dos carpetas a otro disco, una vez por semana, es toda la copia de seguridad que
hace falta. **No copie `data\auth.json` ni el archivo de la llave fuera del PC del hub**:
son credenciales.

Al desinstalar KioskCast desde Windows, esas dos carpetas **no se borran** a propósito: si
vuelve a instalar, recupera contenido y listas. Si quiere borrarlas de verdad, hay que
quitarlas a mano después de desinstalar.

![Copia de seguridad](img/manual-usuario/checklist_bwxa.svg)

[[page]]

# 17. Si algo no funciona

**El TV no aparece en Pantallas.**

1. Compruebe que el TV está encendido y con KioskCast abierta al menos una vez.
2. Mire la línea de estado del TV: si dice `No encontré ningún hub en la red`, escriba la IP
   del PC del hub y pulse **Conectar** (capítulo 7).
3. Si dice `Esperando enlace` y el TV tiene los cuatro dígitos a la vista, no está roto: está
   esperando que usted los escriba en el panel (**Añadir TV**). Es lo que pasa la primera vez y
   también después de haber eliminado esa pantalla. Si los ve **dentro del panel de ajuste** en vez
   de a pantalla entera, es que el TV conectó solo con un servidor que recordaba o con el primero de
   su red: pulse **Buscar hub en la red** (o escriba la IP del hub) y el código del servidor correcto
   pasará a llenar la pantalla.
4. Verifique que PC y TV están en la misma red. Si el router tiene dos bandas o dos redes
   (una por cable y otra Wi‑Fi de invitados), no se ven.
5. Si el PC del hub cambió de IP, actualícela en el TV o reserve la dirección en el router.
6. Si nada: apague el TV 30 segundos y vuelva a encenderlo.

**«Código mal» o «ninguna pantalla espera con ese código» al enlazar.**

El número de la pantalla cambia cada 15 minutos. Vaya al TV, lea el que está mostrando ahora y
vuelva a teclearlo. Si el diálogo **Añadir TV** ya no lista ese televisor, reinicie la app
del TV: volverá a anunciarse con un código nuevo en un par de segundos.

**Suena pero no se ve nada / se ve el menú del TV detrás.**

Falta el permiso *Aparecer sobre otras aplicaciones* en el TV (capítulo 6.3). Es el caso más
frecuente y se arregla en Ajustes.

**«Sin hub · reintentando» en una esquina del TV.**

El TV perdió al hub. Mientras tanto sigue reproduciendo lo último que tiene descargado. Si
el hub no vuelve en tres minutos, el TV se libera y muestra su app normal. Compruebe que el
PC del hub está encendido y que el servicio no está parado.

**Un vídeo no se ve, o va a tirones.**

Mire su ficha en **Medios**. Con ✘ es que pide demasiado al televisor: pulse
**Recodificar** y espere. Con `sin analizar`, el archivo no es un MP4 válido: expórtelo de
nuevo.

**Windows bloquea el instalador sin dejar pasar.**

Capítulo 4. Con *Control inteligente de aplicaciones* activado no hay botón de excepción.

**El panel no abre desde otro equipo.**

Que el PC del hub esté encendido y en la misma red, y que la dirección sea la correcta con
su puerto: `http://<IP>:8421`. Si la red es nueva, el cortafuegos puede no tener la regla:
reinstalar el hub vuelve a abrirla los puertos TCP 8421 y UDP 8422.

**Ha olvidado la contraseña del portal.**

Abra una consola en la carpeta del hub y escriba `node server.js --set-password`. Le deja una
cuenta nueva administradora. Las demás cuentas siguen igual.

**El TV se queda pegado a KioskCast y quiere salir.**

Suelte el candado desde su tarjeta en el panel. Si el panel no está a mano, en el PC del hub
con `adb`: `adb shell am force-stop com.servitecbaq.kioskcast`.

![Dudas frecuentes](img/manual-usuario/alert_w756.svg)

[[page]]

# 18. Palabras que aparecen en este manual

- **Hub** — el programa que corre en el PC de Windows y guarda el contenido.
- **Panel** — la página web de control, abierta en un navegador.
- **Agente** — la app que corre en el televisor.
- **Medio / pieza** — un vídeo o una imagen sueltos.
- **Lista** — un orden de piezas que se emite seguido.
- **Grupo** — un conjunto de televisores.
- **Emitir** — mandar una lista o unas piezas a unas pantallas.
- **Kiosco / sujetar** — que el TV no deje salir de KioskCast.
- **Huella SHA‑256** — el código que identifica un archivo exacto; cambia si cambia un pixel.
- **Ficha** — la resumen técnico de un vídeo (resolución, cuadros por segundo, códec).
- **adb** — herramienta de diagnóstico de Android; la usa quien monta, no el cliente.

[[page]]

# 19. Licencia y créditos

KioskCast es **software libre bajo la licencia GPL‑3.0**. Puede usarlo, copiarlo, estudiar
cómo funciona y modificarlo, y tiene derecho a pedir el código fuente a quien se lo entregue.
Se distribuye **sin ninguna garantía**: lo usa bajo su responsabilidad.

Las ilustraciones de este manual son de [unDraw](https://undraw.co), usadas bajo su licencia
libre. Las capturas de pantalla están hechas sobre un KioskCast de demostración con datos
inventados; ningún dato real de ningún cliente aparece en este documento.

KioskCast y este manual — Servitecbaq, 2026. <https://servitecbaq.com>
