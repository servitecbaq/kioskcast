// Copyright (C) 2026 Servitecbaq (David Fragozo). Software libre bajo la GNU General Public
// License v3 o, a su elección, versión posterior — ver LICENSE y NOTICE. SIN NINGUNA GARANTÍA.
package com.servitecbaq.kioskcast

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume

/**
 * Canal WebSocket con el hub. El handshake lleva X-Kiosk-Secret (sin él, el hub no
 * nos deja entrar como TV). Heartbeat cada 30 s con la app en primer plano y el
 * hash de la pieza actual; reconexión con espera exponencial (1 s → 60 s) que no se
 * rinde nunca, y que a partir del cuarto fallo avisa con onDead() cada ocho pasadas
 * para que se busque un hub que cambió de IP. Los reintentos siguen aunque la
 * búsqueda no encuentre nada.
 *
 * Estar en la misma red y tener el secreto no basta para mandar: el hub apunta esta
 * pantalla si ya la conoce, y si no la deja pendiente de enlace hasta que alguien
 * escriba en el panel el código de cuatro dígitos que nosotros enseñamos. Por eso el
 * `hello` lleva siempre `pairCode`: al borrar la pantalla del hub vuelven a pedirnos
 * código, y de ahí sale el `pairing` que pinta la pantalla de enlace.
 */
class HubWsClient(
    private val scope: CoroutineScope,
    private val deviceId: String,
    private val deviceName: String,
    private val host: String,
    private val port: Int,
    private val secret: String,
    private val events: Events
) {

    interface Events {
        fun onConnected()
        fun onDisconnected(willRetry: Boolean)
        fun onDead()
        suspend fun onCommand(cmd: Command): Pair<Boolean, String?>
        fun foregroundApp(): String
        fun currentHash(): String?
        /** Nivel de volumen como JSONObject {level,max,muted}; vacío si el aparato no lo expone. */
        fun volume(): JSONObject
        /** Si el hub tiene el kiosco sujetado (pantalla retenida hasta soltarlo). */
        fun kioskHold(): Boolean
        /** Si el bucle está en pausa: el mismo botón ⏸ sirve para reanudar. */
        fun paused(): Boolean
        /**
         * Lista de huellas que hoy existen en el hub. Cambia con cada subida y cada borrado,
         * y al conectar: es lo que permite a la pantalla tirar de su caché el vídeo que el
         * panel ya no tiene (si no, seguiría sonando un contenido borrado).
         */
        fun onMediaIndex(hashes: List<String>) {}
        /**
         * El hub nos conoce pero todavía no nos deja mandar: hay que escribir en el panel el
         * `codigo` que se está mostrando. `caducaEnMs` es lo que tarda en cambiar solo.
         */
        fun onPairing(codigo: String, caducaEnMs: Long) {}
        /** Ya somos una pantalla del hub: se quita la pantalla de enlace. */
        fun onEnlazada() {}
        /**
         * El hub nos cerró la puerta con 4006: nos borró de su lista o nos devolvió a pendiente.
         * Es distinto de un corte de red —aquí sí sabemos que nadie nos manda nada— y la pantalla
         * tiene que quedar libre en el acto, con el mando de nuevo en la mano.
         */
        fun onRevoked() {}
    }

    sealed class Command {
        data class PlayLoop(val playlist: List<PlayItem>) : Command()
        object Stop : Command()
        object Pause : Command()
        object ReloadAgent : Command()
        data class ListApps(val id: String) : Command()
        data class LaunchApp(val pkg: String) : Command()
        data class Volume(val op: String, val value: Int, val steps: Int) : Command()
        data class ScreenSnap(val id: String) : Command()
        data class Kiosk(val on: Boolean) : Command()
    }

    private val client = OkHttpClient.Builder()
        .pingInterval(15, TimeUnit.SECONDS)
        .build()

    private var ws: WebSocket? = null
    private var heartbeatJob: Job? = null
    private var closedByUs = false
    private var failures = 0

    /**
     * El hub nos tiene apuntados y manda. Sin esto seguimos enseñando código de enlace aunque
     * alguien ya nos haya enrolado, y un parpadeo de la red no lo borra: el `registered` de la
     * reconexión vuelve a ponerlo.
     */
    @Volatile private var enlazada = false

    /** El código que llevamos en el último `hello`; se saca uno nuevo en cada conexión sin enrolar. */
    @Volatile private var codigo = ""

    // Sin `String.format`: según el idioma del Android puede sacar dígitos que no son ASCII y el
    // hub no vería cuatro números.
    private fun nuevoCodigo(): String =
        java.security.SecureRandom().nextInt(10000).toString().padStart(4, '0')

    fun start() {
        scope.launch { loop() }
    }

    fun stop() {
        closedByUs = true
        heartbeatJob?.cancel()
        try { ws?.close(1000, "apagando") } catch (_: Exception) {}
    }

    /** Envía un mensaje suelto (p. ej. la lista de apps pedida con LIST_APPS). */
    fun send(obj: JSONObject) {
        try { ws?.send(obj.toString()) } catch (_: Exception) {}
    }

    /**
     * Estado del momento. El heartbeat ordinario no empuja nada al panel; éste sí, así
     * que se usa después de un comando de control (lanzar una app, mudar el volumen)
     * para que el botón y su efecto se vean juntos.
     */
    fun sendState() = send(status("state"))

    /**
     * Una pieza no se pudo reproducir. Va aparte del estado porque éste sigue diciendo que
     * hay emisión (el bucle pasará a la siguiente): sin este aviso el fallo sólo se ve en el
     * log del TV, y el panel da por buena una pantalla que está en negro.
     */
    fun sendPlayback(hash: String, motivo: String) = send(JSONObject()
        .put("type", "playback")
        .put("currentHash", hash)
        .put("message", motivo))

    private fun status(type: String): JSONObject = JSONObject()
        .put("type", type)
        .put("foregroundApp", events.foregroundApp())
        .put("currentHash", events.currentHash() ?: JSONObject.NULL)
        .put("volume", events.volume())
        .put("kioskHold", events.kioskHold())
        .put("paused", events.paused())

    private suspend fun loop() {
        while (!closedByUs) {
            val attempt = connectAndHold()
            if (closedByUs) return
            heartbeatJob?.cancel()
            val backoff = minOf(60_000L, 1000L shl minOf(attempt - 1, 6))
            events.onDisconnected(attempt < 4)
            // Antes, al cuarto fallo esta rutina se salía y el canal moría para siempre. Medido
            // en el TCL: bastó un corte de quince segundos para que el kiosco se quedara
            // emitiendo bajo la superposición, ciego de vuelta al panel y sin que el mando
            // mandara nada, durante horas. Los reintentos ya no terminan; cada ocho pasadas
            // se avisa con onDead() para que se busque un hub que cambió de IP.
            if (attempt >= 4 && (attempt - 4) % 8 == 0) events.onDead()
            delay(backoff)
        }
    }

    /** Conecta y no vuelve hasta que el socket muere; devuelve fallos consecutivos. */
    private suspend fun connectAndHold(): Int = suspendCancellableCoroutine { cont ->
        val request = Request.Builder()
            .url("ws://$host:$port/ws")
            .header("X-Kiosk-Secret", secret)
            .build()

        val listener = object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                ws = webSocket
                failures = 0
                // El número se saca una sola vez y se conserva entre reconexiones: si cada
                // intento de conectar sacara uno nuevo, el administrador estaría leyendo un
                // código en la pantalla que dejó de existir hace diez segundos. Sólo lo
                // cambiamos cuando el hub nos dice que ése ya no vale (4006/4007).
                if (!enlazada && codigo.isEmpty()) codigo = nuevoCodigo()
                webSocket.send(JSONObject()
                    .put("type", "hello")
                    .put("deviceId", deviceId)
                    .put("name", deviceName)
                    .put("pairCode", codigo)
                    .toString())
                // El hilo de OkHttp no es el del reproductor ni el de las vistas: entregar aquí
                // mismo los eventos hacía que el agente tocara ExoPlayer o WindowManager desde
                // el hilo equivocado, la llamada se cortaba a mitad y el socket moría con ella.
                // Todo lo que enseña algo o suelta la pantalla va al hilo principal.
                scope.launch { events.onConnected() }
                heartbeatJob = scope.launch {
                    while (true) {
                        delay(30_000)
                        send(status("heartbeat"))
                    }
                }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                handle(text)
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                heartbeatJob?.cancel()
                ws = null
                failures++
                if (cont.isActive) cont.resume(failures)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                heartbeatJob?.cancel()
                ws = null
                enlazada = false
                // 4006/4007: el hub nos quitó de su lista o caducó el código. No es un fallo de
                // red, es la puerta de enlace cerrándose — hay que reconectar enseguida y con un
                // código nuevo (por eso se tira el que había), no esperar el backoff acumulada.
                if (code == 4006 || code == 4007) codigo = ""
                if (code == 4006) scope.launch { events.onRevoked() }
                if (closedByUs || code == 4006 || code == 4007) failures = 0 else failures++
                if (cont.isActive) cont.resume(failures)
            }
        }
        client.newWebSocket(request, listener)
    }

    private fun handle(text: String) {
        val m = try { JSONObject(text) } catch (_: Exception) { return }
        val tipo = m.optString("type")
        // La respuesta al hello dice en qué punto estamos: `registered` manda el hub cuando ya
        // nos tiene apuntados, `pairing` cuando nos deja esperando a que alguien escriba el
        // código. Con cualquiera de los dos se limpia el contador de fallos: si no, al volver de
        // una espera larga de enlace el aviso de «hub perdido» saldría con las cuentas viejas.
        if (tipo == "registered") {
            enlazada = true
            failures = 0
            scope.launch { events.onEnlazada() }
            return
        }
        if (tipo == "pairing") {
            enlazada = false
            failures = 0
            codigo = m.optString("code").ifEmpty { codigo }
            val ms = m.optLong("caducaEn", 15 * 60_000L)
            scope.launch { events.onPairing(codigo, ms) }
            return
        }
        if (tipo == "media_index") {
            val arr = m.optJSONArray("hashes") ?: JSONArray()
            val hashes = ArrayList<String>(arr.length())
            for (i in 0 until arr.length()) {
                val h = arr.optString(i)
                if (h.isNotEmpty()) hashes.add(h)
            }
            scope.launch { events.onMediaIndex(hashes) }
            return
        }
        if (m.optString("type") != "command") return
        val id = m.optString("id")
        val cmd = parseCommand(m) ?: return
        scope.launch {
            val (ok, msg) = try {
                events.onCommand(cmd)
            } catch (e: Exception) {
                false to (e.message ?: "fallo en el TV")
            }
            val ack = JSONObject().put("type", "ack").put("id", id).put("ok", ok)
            if (msg != null) ack.put("message", msg)
            send(ack)
            // Todo comando cambia algo que el panel enseña (la pieza en curso, el estado del
            // bucle); sin esto hay que esperar hasta el heartbeat de 30 s.
            sendState()
        }
    }

    private fun parseCommand(m: JSONObject): Command? = when (m.optString("action")) {
        "PLAY_LOOP" -> {
            val arr = m.optJSONArray("playlist") ?: JSONArray()
            val items = ArrayList<PlayItem>(arr.length())
            for (i in 0 until arr.length()) {
                val it = arr.optJSONObject(i) ?: continue
                val name = it.optString("name")
                val url = it.optString("url")
                val hash = it.optString("hash")
                if (name.isEmpty() || hash.isEmpty()) continue
                if (url.isEmpty() && it.optString("path").isEmpty()) continue
                items.add(PlayItem(name, url, hash, it.optString("type", "other"), it.optString("path", "")))
            }
            if (items.isEmpty()) null
            else Command.PlayLoop(items)
        }
        "STOP" -> Command.Stop
        "PAUSE" -> Command.Pause
        "RELOAD_AGENT" -> Command.ReloadAgent
        "LIST_APPS" -> Command.ListApps(m.optString("id"))
        "LAUNCH_APP" -> {
            val pkg = m.optString("pkg")
            if (pkg.isEmpty()) null else Command.LaunchApp(pkg)
        }
        "VOLUME" -> Command.Volume(
            m.optString("op", "up"),
            m.optInt("value", -1),
            m.optInt("steps", 1).coerceIn(1, 25)
        )
        "SCREEN_SNAP" -> Command.ScreenSnap(m.optString("id"))
        "KIOSCO" -> Command.Kiosk(m.optBoolean("on", true))
        else -> null
    }
}
