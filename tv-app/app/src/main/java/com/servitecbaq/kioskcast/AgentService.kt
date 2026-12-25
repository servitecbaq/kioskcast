// Copyright (C) 2026 Servitecbaq (David Fragozo). Software libre bajo la GNU General Public
// License v3 o, a su elección, versión posterior — ver LICENSE y NOTICE. SIN NINGUNA GARANTÍA.
package com.servitecbaq.kioskcast

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.PixelFormat
import android.os.Binder
import android.os.Build
import android.os.IBinder
import android.provider.Settings
import android.util.Log
import android.view.SurfaceView
import android.view.TextureView
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.TextView
import androidx.media3.ui.AspectRatioFrameLayout
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/**
 * El agente de verdad: el canal WebSocket y el reproductor viven aquí, no en la Activity,
 * para que el hub pueda seguir mandando emisión, volumen o lanzar apps aunque alguien esté
 * usando otra cosa en el TV. Sin esto, en cuanto la Activity se iba la emisora quedaba
 * desconectada hasta que alguien abría KioskCast a mano.
 *
 * Es servicio en primer plano porque Android da prioridad a los procesos con notificación:
 * un servicio ordinario se mata con la memoria justa del TV. La ventana la pone la Activity
 * cuando aparece (MainActivity encaja sus vistas en LoopPlayer); sin ella el bucle sigue su
 * sitio en cabezal y sólo suena.
 */
class AgentService : Service(), HubWsClient.Events {

    /** Lo que la Activity le debe al agente; null mientras nadie mire la pantalla. */
    interface Ui {
        fun status(text: String)
        fun panel(visible: Boolean)
        /** Aviso discreto en la esquina de la pantalla; null lo quita. */
        fun warn(text: String?)
        /**
         * El código que hay que escribir en el panel; null cuando ya estamos enlazados.
         * `grande` dice si el hub lo eligió alguien delante del TV en este arranque (botón
         * «Buscar hub» o IP escrita a mano): sólo entonces el código ocupa la pantalla entera.
         * Si la app conectó sola con el hub guardado, el número va dentro del panel de ajuste,
         * porque puede ser el hub de otro segmento y lo que hace falta poder tocar es la IP.
         */
        fun pairing(codigo: String?, grande: Boolean)
        fun bringToFront()
        fun inForeground(): Boolean
        /** Foto JPEG de lo que pinta el kiosco: {base64, error}. */
        suspend fun snap(): Pair<String?, String?>
    }

    inner class LocalBinder : Binder() {
        val agent: AgentService get() = this@AgentService
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private lateinit var prefs: Prefs
    private lateinit var cache: MediaCache
    lateinit var loop: LoopPlayer
        private set

    private var ws: HubWsClient? = null
    private var connectedHost: String? = null
    private var ui: Ui? = null
    private var overlay: OverlayViews? = null
    // Ventana recién lanzada por orden del panel: no la tapamos con la superposición.
    private var acaboDeLanzar = false
    // Kiosco sujetado por el hub: el vigilante no deja la pantalla hasta que se suelta.
    private var kioscoSujetado = false
    // Última lista de huellas que mandó el hub, o null si nunca la ha mandado. Con la emisión
    // parada es la que decide qué sobra en la caché: la pieza que se salvó por estar sonando ya
    // no tiene nada que salvar. Null importa: sin índice conocido no se borra nada.
    @Volatile private var hashesDelHub: List<String>? = null
    private var vigilante: Job? = null
    // Cuenta atrás que se arma al perder el hub; si al vencer nadie ha vuelto, libera la pantalla.
    private var cuentaSinHub: Job? = null
    private val wm by lazy { getSystemService(Context.WINDOW_SERVICE) as WindowManager }

    /** Las vistas que se montan cuando la emisión tiene que tapar lo que esté en el TV. */
    private class OverlayViews(
        val root: View,
        val frame: AspectRatioFrameLayout,
        val texture: TextureView,
        val surface: SurfaceView,
        val image: ImageView,
        val aviso: TextView,
    )

    // El panel de configuración se monta cuando quiere, y tiene que enseñar lo que ya pasó.
    var lastStatus: String = "Buscando hub…"
        private set
    var lastPanel = true
        private set
    /** Texto del aviso de esquina, o null si no hay nada que avisar discretamente. */
    var lastWarn: String? = null
        private set
    /** Código de enlace que el hub nos tiene apuntado; null si ya somos pantalla del hub. */
    var lastPairing: String? = null
        private set
    /** Si el hub de esta conexión lo eligió alguien a mano (o con el botón) en este arranque. */
    private var hubElegidoAqui = false

    override fun onCreate() {
        super.onCreate()
        prefs = Prefs(this)
        cache = MediaCache(this)
        loop = LoopPlayer(this).apply {
            // La pieza en curso es lo que distingue una pantalla de otra en el panel: si sólo
            // se cuenta en el heartbeat, dos kioscos con el mismo listado parecen gemelos.
            alCambiarPieza = { ws?.sendState() }
            // El bucle se fue solo porque ninguna pieza arranca: que se vea el motivo en el
            // kiosco en vez de un cuadro congelado del vídeo anterior.
            alSinImagen = { motivo ->
                if (!kioscoSujetado) hideOverlay()
                showStatus("Este TV no puede reproducir la emisión:\n$motivo")
                showPanel(true)
                ws?.sendState()
            }
            // Una pieza que no se pudo reproducir no puede quedar como «al aire» en el panel:
            // el estado sigue diciendo que está en curso aunque no haya ni un cuadro.
            alFallarPieza = { hash, motivo ->
                Log.w(TAG, "pieza $hash no se reprodujo: $motivo")
                ws?.sendPlayback(hash, motivo)
            }
        }
        launchForeground()
        // Si el proceso murió con el kiosco sujetado, al volver lo retoma: el TV no se
        // libera solo porque el agente se cayera.
        kioscoSujetado = prefs.kioscoSujetado
        if (kioscoSujetado) vigilar()
        scope.launch { arranque() }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int = START_STICKY

    override fun onBind(intent: Intent?): IBinder = LocalBinder()

    override fun onDestroy() {
        vigilante?.cancel()
        ws?.stop()
        hideOverlay()
        loop.release()
        scope.cancel()
        super.onDestroy()
    }

    /** La Activity se pone a la escucha: se le reenvía el estado que ya había. */
    fun takeUi(target: Ui) {
        ui = target
        hideOverlay()
        target.status(lastStatus)
        target.panel(lastPanel)
        target.warn(lastWarn)
        target.pairing(lastPairing, hubElegidoAqui)
    }

    fun dropUi(target: Ui) {
        if (ui === target) ui = null
    }

    /**
     * La ventana del kiosco se fue (BACK, HOME, otra app por encima) con la emisión en marcha:
     * se retoma la superposición para que el TV no se quede sólo con el audio. No se hace
     * cuando acabamos de lanzar una app por orden del panel: ahí lo que se quiere ver es esa
     * app, no la emisora tapándola.
     */
    fun windowLeft() {
        if (acaboDeLanzar) return
        if (!loop.isLooping() && !kioscoSujetado) return
        // Se añade la ventana después del cierre de la Activity: montarla dentro de su onStop
        // deja la TextureView sin capa (medido en el TCL: la superposición pintaba su fondo,
        // pero el reproductor nunca recibía superficie).
        scope.launch {
            delay(400)
            showOverlay()
        }
    }

    /**
     * El hub sujeta o suelta el kiosco. Sujetado significa que la pantalla es nuestra pase lo
     * que pase en el TV: si alguien cierra KioskCast o abre otra app, el vigilante la vuelve a
     * tapar. Sin el permiso de superposición no se puede tapar nada (Android no deja subir la
     * Activity desde segundo plano en estos TV), así que el vigilante insiste con la ventana
     * unos segundos y el panel lo ve en el estado.
     */
    fun sujetarKiosco(on: Boolean) {
        if (kioscoSujetado == on) {
            if (on) bringToFront()
            return
        }
        kioscoSujetado = on
        prefs.kioscoSujetado = on
        if (on) {
            acaboDeLanzar = false
            bringToFront()
            showPanel(false)
            vigilar()
            Log.i(TAG, "kiosco sujetado por el hub")
        } else {
            vigilante?.cancel()
            vigilante = null
            if (!loop.isLooping()) {
                hideOverlay()
                ui?.bringToFront()
                showPanel(true)
            }
            Log.i(TAG, "kiosco soltado por el hub")
        }
        ws?.sendState()
    }

    /** Comprueba cada dos segundos que seguimos encima; si no, vuelve a por la pantalla. */
    private fun vigilar() {
        if (vigilante?.isActive == true) return
        vigilante = scope.launch {
            var ciclos = 0
            while (kioscoSujetado) {
                delay(2_000)
                if (!kioscoSujetado) break
                ciclos++
                // Si el panel acaba de pedir abrir una app, esa app se ve: la tregua la gestiona
                // LaunchApp, que al minuto devuelve el kiosco.
                if (acaboDeLanzar) continue
                if (ui?.inForeground() == true) continue
                if (overlay != null) continue
                // La primera vez que perdemos la ventana hay que esperar a que se cierre del
                // todo (los 400 ms de windowLeft); si aún así no se puede tapar, se insiste
                // con traer el kiosco al frente, pero sin spam: uno cada ~16 s.
                if (!showOverlay() && ciclos % 8 == 0) bringToFront()
            }
        }
    }

    /** Pide al hub que vuelva a descubrir la red (el botón «Buscar hub» y RELOAD_AGENT). */
    fun redescubrir() {
        scope.launch { buscar() }
    }

    /** Intenta una IP escrita a mano en el panel. */
    fun probarHost(texto: String) {
        scope.launch { conectarManual(texto) }
    }

    fun volumen(): JSONObject = volumeJson()

    // ---------------------------------------------------------------- conexión

    private suspend fun arranque() {
        hubElegidoAqui = false
        val guardado = prefs.hubHost
        if (guardado.isNotEmpty()) {
            showStatus("Probando «$guardado»…")
            val hub = Discovery.unicast(guardado)
                ?: if (prefs.hubSecret.isNotEmpty()) Hub("hub", prefs.hubHost, prefs.hubPort, prefs.hubSecret) else null
            if (hub != null) {
                conectar(hub)
                return
            }
            prefs.clearHub()
        }
        val hub = Discovery.broadcast()
        if (hub == null) {
            showStatus("No encontré ningún hub en la red.\nPulsa «Buscar hub en la red» o escribe su IP.")
            return
        }
        prefs.save(hub)
        conectar(hub)
    }

    private fun conectar(hub: Hub) {
        ws?.stop()
        connectedHost = hub.host
        showStatus("Conectando a ${hub.host}:${hub.httpPort}…")
        ws = HubWsClient(
            scope,
            prefs.deviceId,
            "${Build.MANUFACTURER} ${Build.MODEL}".trim(),
            hub.host,
            hub.httpPort,
            hub.secret,
            this
        ).also { it.start() }
    }

    private suspend fun buscar() {
        showStatus("Buscando hub en la red…")
        val hub = Discovery.broadcast()
        if (hub != null) {
            hubElegidoAqui = true
            prefs.save(hub)
            showStatus("Hub encontrado en ${hub.host}.")
            conectar(hub)
        } else {
            showStatus("No encontré ningún hub en la red.")
        }
    }

    private suspend fun conectarManual(texto: String) {
        val limpio = texto.trim()
        if (limpio.isEmpty()) {
            showStatus("Escribe la IP del hub primero.")
            return
        }
        val host = limpio.substringBefore(':').trim()
        val puerto = limpio.substringAfter(':', "8421").toIntOrNull() ?: 8421
        showStatus("Probando $host…")
        val hub = Discovery.unicast(host)
            ?: if (prefs.hubSecret.isNotEmpty() && prefs.hubHost == host) Hub("hub", host, puerto, prefs.hubSecret) else null
        if (hub != null) {
            hubElegidoAqui = true
            prefs.save(hub)
            conectar(hub)
        } else {
            showStatus("El hub no responde en $host (puerto UDP 8422).")
        }
    }

    // ---------------------------------------------------------------- eventos del canal

    override fun onConnected() {
        cuentaSinHub?.cancel()
        cuentaSinHub = null
        showStatus("Conectado a ${connectedHost ?: "hub"}. Esperando emisión.")
        // El hub volvió, pero el bucle nunca paró: el reencuentro no tiene que tapar la emisión
        // con el panel grande ni dejar el aviso de la esquina colgado.
        if (loop.isLooping() || loop.currentHash != null) {
            showAviso(null)
            showPanel(false)
        } else {
            showPanel(true)
        }
        // volumen y app en primer plano: mejor enseñarlos ya que esperar al heartbeat
        ws?.sendState()
    }

    override fun onDisconnected(willRetry: Boolean) {
        val motivo = if (willRetry) "Sin hub · reintentando" else "Sin hub"
        showStatus(if (willRetry) "Se perdió el hub; reintentando…" else "Se perdió el hub.")
        perdidaDeHub(motivo)
        liberaLaPantallaSiNadieManda()
    }

    override fun onDead() {
        showStatus("Sin contacto con el hub; buscando de nuevo…")
        perdidaDeHub("Sin hub · buscando")
        scope.launch { arranque() }
    }

    /**
     * El hub nos ve pero todavía no nos deja mandar: hasta que alguien escriba el código de la
     * pantalla, esto es lo único que hay que enseñar. Se tapa el panel de ajuste porque ya no
     * toca buscar el hub — el hub está ahí, lo que falta es el enlace.
     */
    override fun onPairing(codigo: String, caducaEnMs: Long) {
        lastPairing = codigo
        cuentaSinHub?.cancel()
        cuentaSinHub = null
        // El hub ya no nos tiene apuntados: lo que estuviera sonando quedó sin dueño, y su ventana
        // superpuesta va por encima de la Activity, o sea por encima del código. Borrar un TV a
        // media emisión lo dejaba fuera de alcance — nadie veía el número que hay que escribir.
        sueltaLaPantalla()
        // Con el hub elegido a mano delante del TV, el código es lo único que hace falta y va a
        // pantalla entera. Con el hub que la app encontró sola puede ser el equivocado —el
        // servidor está en otro segmento—, y tapar el botón «Buscar hub» y el campo de la IP con
        // un número deja a quien está delante del TV sin manera de corregirlo.
        showPanel(!hubElegidoAqui)
        showStatus(
            if (hubElegidoAqui) "Conectado a ${connectedHost ?: "hub"}. Esperando enlace."
            else "Conectado a ${connectedHost ?: "hub"}, que la app encontró sola.\n" +
                "Si el hub de verdad está en otra red, escribe su IP o pulsa «Buscar hub en la red»."
        )
        ui?.pairing(codigo, hubElegidoAqui)
        // El código sirve de poco si lo está tapando otra app: quien lo escribe está delante
        // del televisor y necesita verlo. Si la Activity se cerró no hay `ui`, y hay que
        // levantarla desde el servicio; al volver, takeUi() reenvía el código guardado.
        ui?.bringToFront() ?: startFromService()
    }

    override fun onEnlazada() {
        if (lastPairing == null) return
        lastPairing = null
        ui?.pairing(null, false)
    }

    /**
     * El hub nos borró de su lista (o nos devolvió a pendiente): ya nadie manda sobre esta
     * pantalla, así que se libera en el mismo instante del cierre, sin esperar a la reconexión ni
     * a los 50 minutos. Es lo que devuelve el mando al TV cuando alguien quita la pantalla a
     * media emisión.
     */
    override fun onRevoked() {
        Log.i(TAG, "el hub dejó de mandarnos: se libera la pantalla")
        sueltaLaPantalla()
        showStatus("El hub borró esta pantalla; esperando un nuevo enlace.")
    }

    override fun foregroundApp(): String = appAlFrente()

    override fun currentHash(): String? = loop.currentHash

    override fun volume(): JSONObject = volumeJson()

    override fun kioskHold(): Boolean = kioscoSujetado

    override fun paused(): Boolean = loop.paused

    /** `http://host:puerto` del hub al que estamos conectados: la dirección que SÍ vemos. */
    private fun httpBase(): String =
        connectedHost?.let { "http://$it:${prefs.hubPort}" } ?: ""

    /**
     * El hub manda las huellas que tiene ahora mismo. Todo lo que la caché guarda y ya no
     * está ahí se tira: es un vídeo que el panel borró, y mientras ocupe su sitio puede
     * volver a sonar. Si lo borrado es justo lo que está en pantalla, se para el bucle —
     * seguir mostrándolo sería mentir con lo que el hub ya no tiene.
     */
    override fun onMediaIndex(hashes: List<String>) {
        val enCurso = loop.currentHash
        val set = hashes.toSet()
        hashesDelHub = hashes
        scope.launch {
            cache.podar(set, enCurso)
            if (enCurso != null && enCurso !in set && loop.isLooping()) {
                loop.stop()
                // El `podar` de arriba salvó la pieza en curso a propósito; parado el bucle ya
                // no hay nada sonando que proteger, así que lo borrado se tira en este momento.
                cache.podar(set)
                showStatus("El hub borró la pieza en curso; emisión parada.")
                showPanel(true)
            }
        }
    }

    override suspend fun onCommand(cmd: HubWsClient.Command): Pair<Boolean, String?> = when (cmd) {
        is HubWsClient.Command.PlayLoop -> {
            val local = cache.ensure(cmd.playlist, connectedHost ?: "", httpBase())
            if (local.isEmpty()) {
                showStatus("No se pudo descargar ninguna pieza de la emisión.")
                false to "sin piezas descargables"
            } else {
                acaboDeLanzar = false
                // La superficie tiene que estar montada antes de preparar el códec, así que el
                // kiosco sube primero; si la pieza resulta indecodificable, se vuelve a bajar.
                bringToFront()
                // La respuesta se espera de verdad: si el TV no puede decodificar la primera
                // pieza, el panel tiene que verlo en el ack, no un «reproduciendo» falso.
                val arranque = loop.iniciar(local)
                if (arranque != null) {
                    hideOverlay()
                    showStatus("Este TV no puede reproducir la emisión:\n$arranque")
                    showPanel(true)
                    false to arranque
                } else {
                    bringToFront()
                    val mensaje = if (local.size < cmd.playlist.size) {
                        "solo ${local.size} de ${cmd.playlist.size} piezas"
                    } else null
                    showStatus("Reproduciendo ${local.size} pieza(s) en bucle.")
                    showPanel(false)
                    true to mensaje
                }
            }
        }
        is HubWsClient.Command.Stop -> {
            acaboDeLanzar = false
            loop.stop()
            // Ya no hay emisión: lo que el hub borró y se salvó por estar sonando puede irse.
            // Sin índice recibido (`null`) no se toca nada — borrar a ciegas tiraría la caché.
            hashesDelHub?.let { cache.podar(it.toSet()) }
            // Con el kiosco sujetado la pantalla sigue nuestra: se para el bucle, no la retención.
            if (!kioscoSujetado) hideOverlay()
            ui?.bringToFront()
            showStatus("Parado; esperando emisión.")
            showPanel(true)
            true to null
        }
        is HubWsClient.Command.Pause -> {
            // El mismo botón va y viene: si ya está congelado, reanuda. Antes sólo pausaba y la
            // emisión no volvía hasta parar y re-emitir desde el panel.
            if (!loop.isLooping()) {
                showStatus("No hay ninguna emisión que pausar.")
                false to "sin emisión en curso"
            } else if (loop.paused) {
                loop.resume()
                showStatus("Emisión reanudada.")
                true to null
            } else {
                loop.pause()
                showStatus("En pausa.")
                true to null
            }
        }
        is HubWsClient.Command.ReloadAgent -> {
            // se ackea antes de soltar el canal: el re-arranque espera un segundo
            scope.launch { delay(1000); arranque() }
            true to null
        }
        is HubWsClient.Command.ListApps -> {
            ws?.send(appsMessage(cmd.id))
            true to null
        }
        is HubWsClient.Command.LaunchApp -> {
            val r = launchApp(cmd.pkg)
            acaboDeLanzar = r.first
            // UsageStats tarda en escribir el cambio de actividad: se informa dos veces.
            scope.launch {
                delay(1500); ws?.sendState()
                delay(4500); ws?.sendState()
                if (acaboDeLanzar) {
                    // A la app lanzada se le da un minuto; si el kiosco no volvió, la emisón
                    // retoma la pantalla.
                    delay(54_000)
                    acaboDeLanzar = false
                    windowLeft()
                }
            }
            r
        }
        is HubWsClient.Command.Volume -> applyVolume(cmd)
        is HubWsClient.Command.ScreenSnap -> {
            val (b64, error) = shot()
            if (b64 == null) false to error
            else {
                ws?.send(JSONObject()
                    .put("type", "shot")
                    .put("id", cmd.id)
                    .put("mime", "image/jpeg")
                    .put("data", b64))
                true to null
            }
        }
        is HubWsClient.Command.Kiosk -> {
            sujetarKiosco(cmd.on)
            true to if (cmd.on) null else "kiosco soltado"
        }
    }

    // ---------------------------------------------------------------- utilidades

    /**
     * Sube la emisión a la pantalla. Con la ventana del kiosco delante no hay que hacer nada;
     * si no, hay tres vías y se prueban en este orden:
     *
     * 1. Ventana superpuesta: es la única que pinta de verdad encima de la app que el TV esté
     *    usando, y necesita el permiso «aparecer sobre otras apps» (adb o Ajustes). Sin él,
     *    nada.
     * 2. startActivity: en Android 10+ se acepta pero el launcher se queda con el foco, así que
     *    solo sirve en aparatos antiguos o con la restricción levantada.
     * 3. Notificación con intent a pantalla completa: Android la reserva para llamadas y
     *    alarmas, y en el TCL tampoco le da el foco; queda como aviso que alguien puede tocar.
     *
     * Si ninguna funciona, la emisón sigue sonando en cabezal y se ve en cuanto abren KioskCast.
     */
    private fun bringToFront() {
        val target = ui
        if (target != null && target.inForeground()) return
        Log.i(TAG, "la emisión llama al kiosco")
        if (showOverlay()) return
        target?.bringToFront() ?: startFromService()
        raiseNotification()
    }

    /**
     * Ventana superpuesta con las vistas del reproductor. Se usa solo cuando la Activity no
     * está delante; al volver ella, takeUi() suelta estas vistas y las de la ventana mandan.
     */
    private fun showOverlay(): Boolean {
        if (overlay != null) return true
        if (!Settings.canDrawOverlays(this)) {
            Log.i(TAG, "sin permiso de superposición: la emisión no puede tapar la app del TV")
            return false
        }
        val root = FrameLayout(this).apply { setBackgroundColor(resources.getColor(R.color.canvas, null)) }
        val frame = AspectRatioFrameLayout(this).apply { resizeMode = AspectRatioFrameLayout.RESIZE_MODE_FIT }
        val texture = TextureView(this)
        frame.addView(texture, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        val surface = SurfaceView(this).apply { visibility = View.GONE }
        frame.addView(surface, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        val image = ImageView(this).apply {
            scaleType = ImageView.ScaleType.FIT_CENTER
            visibility = View.GONE
        }
        root.addView(frame, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        root.addView(image, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        val aviso = crearAviso()
        root.addView(aviso)
        val params = WindowManager.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        )
        return try {
            wm.addView(root, params)
            overlay = OverlayViews(root, frame, texture, surface, image, aviso)
            loop.attach(frame, texture, surface, image)
            Log.i(TAG, "emisión en ventana superpuesta")
            true
        } catch (e: Exception) {
            Log.w(TAG, "no se pudo poner la ventana superpuesta: ${e.message}")
            false
        }
    }

    private fun hideOverlay() {
        val o = overlay ?: return
        overlay = null
        loop.detach()
        try {
            wm.removeView(o.root)
        } catch (_: Exception) {
        }
    }

    /** Sin ventana abierta: lo intenta el propio servicio (pocos aparatos lo dejan). */
    private fun startFromService() {
        val launch = packageManager.getLaunchIntentForPackage(packageName) ?: return
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        try {
            startActivity(launch)
        } catch (e: Exception) {
            Log.w(TAG, "startActivity desde el agente rechazada: ${e.message}")
        }
    }

    /**
     * Foto de lo que se esté viendo. Si la superposición está montada, ésa es la pantalla: la
     * ventana del kiosco sigue viva debajo pero ya no pinta, y PixelCopy de una ventana tapada
     * devuelve negro (medido en el TCL con el navegador por delante). Sin superposición es lo
     * que enseñe la Activity, y si no hay ninguna de las dos, el error.
     */
    private suspend fun shot(): Pair<String?, String?> {
        if (overlay != null) return overlayShot()
        val target = ui ?: return null to "el kiosco no tiene ventana abierta"
        val (b64, error) = target.snap()
        if (b64 != null) return b64 to null
        return null to error
    }

    /**
     * La superposición no es una ventana de la app, así que PixelCopy por la ventana no la
     * alcanza. El vídeo se lo pide el reproductor a su propia superficie (bitmap de la textura,
     * o PixelCopy del SurfaceView según cómo se esté pintando): dibujar la jerarquía sobre un
     * Canvas normal sale negro, medido en el TCL. Para la imagen sí vale dibujarla, que es
     * dibujo ordinario.
     */
    private suspend fun overlayShot(): Pair<String?, String?> = withContext(Dispatchers.Main) {
        val o = overlay ?: return@withContext null to "el kiosco no tiene ventana abierta"
        val frame = loop.videoFrame()
        if (frame != null) {
            try {
                return@withContext jpegBase64(frame, SNAP_MAX_W, SNAP_JPEG_QUALITY) to null
            } catch (e: Exception) {
                return@withContext null to (e.message ?: "no se pudo codificar el fotograma")
            } finally {
                frame.recycle()
            }
        }
        val w = o.root.width
        val h = o.root.height
        if (w < 2 || h < 2) return@withContext null to "la superposición todavía no pinta"
        if (loop.fotoSinCapa()) return@withContext null to "vídeo del navegador: sin vista previa"
        val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        try {
            o.root.draw(Canvas(bmp))
            jpegBase64(bmp, SNAP_MAX_W, SNAP_JPEG_QUALITY) to null
        } catch (e: Exception) {
            null to (e.message ?: "no se pudo codificar la superposición")
        } finally {
            bmp.recycle()
        }
    }

    private fun raiseNotification() {
        val launch = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.createNotificationChannel(
            NotificationChannel(RAISE_CHANNEL, "Llamar al kiosco", NotificationManager.IMPORTANCE_HIGH)
        )
        val nota = Notification.Builder(this, RAISE_CHANNEL)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle("KioskCast")
            .setContentText("La emisión quiere ocupar la pantalla.")
            .setContentIntent(launch)
            .setFullScreenIntent(launch, true)
            .setAutoCancel(true)
            .build()
        nm.notify(RAISE_NOTIF, nota)
    }

    private fun appsMessage(id: String): JSONObject {
        val arr = JSONArray()
        val pm = packageManager
        val found = LinkedHashMap<String, String>()
        // Los dos launcher: un TV registra LEANBACK_LAUNCHER, pero WSA y muchos aparatos
        // sólo ponen CATEGORY_LAUNCHER y entonces la lista salía vacía.
        for (category in arrayOf(Intent.CATEGORY_LEANBACK_LAUNCHER, Intent.CATEGORY_LAUNCHER)) {
            val intent = Intent(Intent.ACTION_MAIN).addCategory(category)
            pm.queryIntentActivities(intent, 0).forEach {
                val pkg = it.activityInfo.packageName
                if (!found.containsKey(pkg)) found[pkg] = it.loadLabel(pm).toString()
            }
        }
        found.entries.sortedBy { it.value.lowercase() }.forEach {
            arr.put(JSONObject().put("pkg", it.key).put("label", it.value))
        }
        return JSONObject().put("type", "apps").put("id", id).put("apps", arr)
    }

    private fun launchApp(pkg: String): Pair<Boolean, String?> {
        val launch = packageManager.getLaunchIntentForPackage(pkg)
            ?: return false to "«$pkg» no tiene actividad lanzable"
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return try {
            startActivity(launch)
            true to pkg
        } catch (e: Exception) {
            false to (e.message ?: "el aparato no dejó abrir «$pkg»")
        }
    }

    /**
     * Volumen = ganancia del propio reproductor (0-100 %), no el stream del sistema.
     * El stream no se puede mover desde un kiosco en todos los aparatos: en WSA el grupo
     * AUDIO_STREAM_MUSIC está clavado (ni adjustStreamVolume ni las teclas del teclado lo
     * mueven) y en varios TV solo obedece al mando del fabricante. La ganancia del
     * reproductor sí se aplica en cualquier sitio y es justo lo que se controla en un
     * kiosco: lo que suena por nuestra emisora.
     */
    private var volPercent = 100
    private var volAntesDeSilencio = 100

    private fun volumeJson(): JSONObject = JSONObject()
        .put("level", volPercent)
        .put("max", 100)
        .put("muted", volPercent == 0)

    private fun applyVolume(cmd: HubWsClient.Command.Volume): Pair<Boolean, String?> {
        val paso = cmd.steps.coerceIn(1, 25) * 5
        when (cmd.op) {
            "up" -> volPercent = (volPercent + paso).coerceAtMost(100)
            "down" -> volPercent = (volPercent - paso).coerceAtLeast(0)
            "mute" -> {
                if (volPercent > 0) volAntesDeSilencio = volPercent
                volPercent = 0
            }
            "unmute" -> if (volPercent == 0) volPercent = volAntesDeSilencio.coerceAtLeast(1)
            "set" -> volPercent = cmd.value.coerceIn(0, 100)
            else -> return false to "orden de volumen desconocida: ${cmd.op}"
        }
        loop.setVolume(volPercent)
        return true to "volumen $volPercent%"
    }

    /**
     * Desde Android 10 getRunningTasks solo ve nuestras propias tareas, así que sin
     * UsageStats el panel creería que KioskCast está siempre delante. El acceso a uso
     * se concede una vez por instalación (adb o Ajustes → acceso a uso de aplicaciones);
     * sin él se cae al comportamiento antiguo en vez de romperse.
     */
    private fun appAlFrente(): String {
        // La ventana lo sabe antes que nadie: UsageStats escribe sus eventos con retraso
        // y, al volver de una app lanzada, aún no habría registrado el resume.
        if (ui?.inForeground() == true) return packageName
        usageStatsForeground()?.let { return it }
        return packageName
    }

    private fun usageAccessGranted(): Boolean = try {
        val appops = getSystemService(Context.APP_OPS_SERVICE) as android.app.AppOpsManager
        val mode = if (Build.VERSION.SDK_INT >= 29) {
            appops.unsafeCheckOpNoThrow(
                android.app.AppOpsManager.OPSTR_GET_USAGE_STATS,
                android.os.Process.myUid(),
                packageName
            )
        } else {
            @Suppress("DEPRECATION")
            appops.checkOpNoThrow(
                android.app.AppOpsManager.OPSTR_GET_USAGE_STATS,
                android.os.Process.myUid(),
                packageName
            )
        }
        mode == android.app.AppOpsManager.MODE_ALLOWED
    } catch (_: Exception) {
        false
    }

    private fun usageStatsForeground(): String? {
        if (!usageAccessGranted()) return null
        return try {
            val usm = getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
            val now = System.currentTimeMillis()
            val events = usm.queryEvents(now - USAGE_LOOKBACK_MS, now)
            val ev = UsageEvents.Event()
            var last: String? = null
            while (events.hasNextEvent()) {
                events.getNextEvent(ev)
                if (ev.eventType == UsageEvents.Event.ACTIVITY_RESUMED) last = ev.packageName
            }
            last
        } catch (_: Exception) {
            null
        }
    }

    private fun showStatus(texto: String) {
        lastStatus = texto
        ui?.status(texto)
    }

    /** El rectángulo discreto de la esquina: lo monta la Activity o lo lleva la superposición. */
    private fun crearAviso(): TextView = TextView(this).apply {
        setBackgroundResource(R.drawable.badge_aviso)
        setTextColor(0xFFF1C40F.toInt())
        textSize = 13f
        val d = resources.displayMetrics.density
        val h = (12 * d).toInt()
        val v = (5 * d).toInt()
        setPadding(h, v, h, v)
        visibility = if (lastWarn == null) View.GONE else View.VISIBLE
        lastWarn?.let { text = it }
        layoutParams = FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply {
            gravity = android.view.Gravity.TOP or android.view.Gravity.END
            topMargin = (20 * resources.displayMetrics.density).toInt()
            marginEnd = (24 * resources.displayMetrics.density).toInt()
        }
    }

    private fun showAviso(texto: String?) {
        lastWarn = texto
        ui?.warn(texto)
        overlay?.aviso?.let {
            it.text = texto ?: ""
            it.visibility = if (texto == null) View.GONE else View.VISIBLE
        }
    }

    private fun showPanel(visible: Boolean) {
        lastPanel = visible
        ui?.panel(visible)
        // Las dos cosas no van a la vez: si el panel grande tapa la pantalla, sobra el aviso.
        if (visible) showAviso(null)
    }

    /**
     * Se perdió el hub. Si hay emisión en pantalla no se le roba al cliente la pantalla entera
     * por algo que no puede arreglar: un aviso en la esquina y a seguir. El panel grande solo
     * cuando no hay nada que enseñar, que es cuando sí hace falta alguien que escriba la IP.
     */
    private fun perdidaDeHub(motivo: String) {
        if (loop.isLooping() || loop.currentHash != null) {
            showAviso(motivo)
            showPanel(false)
        } else {
            showPanel(true)
        }
    }

    /**
     * El hub no tiene por qué volver: el PC se apaga y la emisora seguiría tapando la pantalla
     * por su cuenta, con el mando sin destinatario y el panel sin enterarse (así se quedó el
     * TCL, 50 minutos y contando). A los SIN_HUB_LIBERA_MS sin contacto se suelta la pantalla:
     * se apaga el bucle, cae la superposición y se quita el candado. Es la única puerta que
     * queda cuando quien manda ya no escucha.
     *
     * Y si no había nada que liberar —ni emisión, ni superposición, ni candado— no se hace
     * nada: por un corte de wifi no hay que sacar un panel encima de lo que el TV esté haciendo.
     */
    private fun liberaLaPantallaSiNadieManda() {
        if (cuentaSinHub?.isActive == true) return
        cuentaSinHub = scope.launch {
            delay(SIN_HUB_LIBERA_MS)
            cuentaSinHub = null
            if (!loop.isLooping() && overlay == null && !kioscoSujetado) return@launch
            Log.w(TAG, "sin hub desde ${(SIN_HUB_LIBERA_MS / 1000) / 60} min y la pantalla seguía nuestra: se libera")
            sueltaLaPantalla()
            if (appAlFrente() == packageName) showPanel(true) else bringToFront()
        }
    }

    /**
     * Deja de ocupar la pantalla: apaga el bucle, quita el candado del kiosco, tumba la
     * superposición y cierra el vigilante. Sin el candado, el vigilante no vuelve a pedir la
     * ventana, así que lo que se ve a partir de aquí es lo que el TV quiera enseñar.
     */
    private fun sueltaLaPantalla() {
        // Cada paso va aparte: si el reproductor o la ventana ya estaban a medio desmontar, la
        // excepción no puede dejar atrás el candado del kiosco ni el vigilante —eso es justo lo
        // que deja el TV sin respuesta al mando.
        runCatching { loop.stop() }
        kioscoSujetado = false
        prefs.kioscoSujetado = false
        vigilante?.cancel()
        vigilante = null
        runCatching { showAviso(null) }
        runCatching { hideOverlay() }
    }

    private fun launchForeground() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26) {
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, "KioskCast", NotificationManager.IMPORTANCE_MIN)
            )
        }
        val nota = Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle("KioskCast")
            .setContentText(lastStatus)
            .setOngoing(true)
            .build()
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIF_ID, nota, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(NOTIF_ID, nota)
        }
    }

    private companion object {
        const val TAG = "KioskCast"
        const val CHANNEL_ID = "kioskcast-agente"
        const val NOTIF_ID = 1
        const val RAISE_CHANNEL = "kioskcast-llamada"
        const val RAISE_NOTIF = 2
        const val SNAP_MAX_W = 960
        const val SNAP_JPEG_QUALITY = 60
        const val USAGE_LOOKBACK_MS = 60_000L
        const val SIN_HUB_LIBERA_MS = 180_000L
    }
}
