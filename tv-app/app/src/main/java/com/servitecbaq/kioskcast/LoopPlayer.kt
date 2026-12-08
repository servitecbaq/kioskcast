// Copyright (C) 2026 Servitecbaq (David Fragozo). Software libre bajo la GNU General Public
// License v3 o, a su elección, versión posterior — ver LICENSE y NOTICE. SIN NINGUNA GARANTÍA.
package com.servitecbaq.kioskcast

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.graphics.ImageFormat
import android.graphics.SurfaceTexture
import android.graphics.drawable.AnimatedImageDrawable
import android.media.AudioAttributes
import android.media.Image
import android.media.ImageReader
import android.media.MediaCodec
import android.media.MediaCodecList
import android.media.MediaMetadataRetriever
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.PixelCopy
import android.view.Surface
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.TextureView
import android.view.View
import android.widget.ImageView
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.mediacodec.MediaCodecInfo
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector
import androidx.media3.ui.AspectRatioFrameLayout
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File
import kotlin.coroutines.coroutineContext
import kotlin.coroutines.resume

/**
 * Bucle mixto vídeo/imagen sobre la lista local ya cacheada. Cada pieza dura lo que
 * dice su propio contenido: el vídeo suena completo y la imagen animada (GIF, WebP o
 * APNG) se mueve a la velocidad de fotogramas del archivo. Media3 no sabe aguantar
 * una imagen fija, así que el orden lo lleva un secuenciador propio: ExoPlayer para el
 * vídeo e ImageView para la imagen, que repite la lista sin fin. La pausa congela tanto
 * el vídeo como el contador de la imagen.
 *
 * Vive en AgentService y puede trabajar sin vistas: mientras nadie mira el kiosco el bucle
 * sigue su sitio en cabezal y sólo suena. attach() le entrega la pantalla en cuanto la
 * Activity vuelve a estar delante.
 */
class LoopPlayer(context: Context) {

    private val contexto = context.applicationContext
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val prefs = Prefs(context.applicationContext)
    @Volatile private var ganancia = 1f
    // El reproductor se tira y se vuelve a montar cuando el códec del aparato se traba: un
    // mismo ExoPlayer no se recupera de ese atasco (medido en un MediaTek: creaba el códec,
    // no entregaba un sólo cuadro y tampoco daba error).
    private var player = crearReproductor()
    private var job: Job? = null
    // El panel necesita saber si ya está en pausa para que el mismo botón reanude: sin esto el
    // ⏸ era de una sola dirección y la emisión no volvía hasta parar y re-emitir.
    var paused = false
        private set
    @Volatile private var anim: AnimatedImageDrawable? = null

    // Salida visible: la pone la Activity y se va con ella. `piece` es lo que decidió el
    // secuenciador y sobrevive a detach(), para que al volver se vea lo mismo que suena.
    private var frame: AspectRatioFrameLayout? = null
    private var texture: TextureView? = null
    private var surfaceView: SurfaceView? = null
    private var web: ReproductorWeb? = null
    private var holderCallback: SurfaceHolder.Callback? = null
    private var imageView: ImageView? = null
    private var surface: Surface? = null
    private var surfaceNuestra = false
    private var holder: SurfaceHolder? = null
    private var modo = MODO_TEX
    private var piece = PIECE_NONE
    @Volatile private var clasico: MediaPlayer? = null
    private var lector: ImageReader? = null
    private var scratch: IntArray? = null
    private var cuadros = 0L

    var currentHash: String? = null
        private set

    /** Se resuelve con el resultado de la primera pieza (null = arrancó); lo crea iniciar(). */
    private var arranque: CompletableDeferred<String?>? = null

    /** Aviso cuando el bucle se va: ninguna pieza de la lista es reproducible en este TV. */
    var alSinImagen: ((String) -> Unit)? = null

    /** Aviso cuando cambia la pieza en curso: el panel necesita verla sin esperar al heartbeat. */
    var alCambiarPieza: (() -> Unit)? = null

    /** Una pieza no se pudo reproducir (hash, motivo): el hub lo registra aunque siga «en curso». */
    var alFallarPieza: ((String, String) -> Unit)? = null

    private val surfaceListener = object : TextureView.SurfaceTextureListener {
        override fun onSurfaceTextureAvailable(st: SurfaceTexture, w: Int, h: Int) {
            Log.i(TAG, "superficie disponible ${w}x$h")
            hook(st)
        }

        override fun onSurfaceTextureDestroyed(st: SurfaceTexture): Boolean {
            Log.i(TAG, "superficie destruida")
            entregar(null)
            return true
        }

        override fun onSurfaceTextureSizeChanged(st: SurfaceTexture, w: Int, h: Int) {}
        override fun onSurfaceTextureUpdated(st: SurfaceTexture) {}
    }

    init {
        // La vía se elige aquí y no en attach(): el reproductor puede estar sonando sin
        // ventana delante, y el tamaño del vídeo (que monta el lector) llega por ese canal.
        modo = when (prefs.superficieDeVideo.lowercase()) {
            "sv", "surfaceview" -> MODO_SV
            "mp", "mediaplayer", "clasico" -> MODO_MP
            "img", "fotograma", "fotogramas" -> MODO_IMG
            "capa", "imagereader" -> MODO_CAPA
            "web", "navegador", "chromium" -> MODO_WEB
            else -> MODO_TEX
        }
        Log.i(TAG, "vía de vídeo: " + when (modo) {
            MODO_SV -> "Media3 en SurfaceView"
            MODO_MP -> "MediaPlayer en SurfaceView"
            MODO_IMG -> "fotogramas en el ImageView"
            MODO_CAPA -> "ImageReader en el ImageView"
            MODO_WEB -> "Chromium en el marco"
            else -> "Media3 en TextureView"
        })
        Log.i(TAG, "anunciados para video/avc: " + runCatching {
            MediaCodecSelector.DEFAULT.getDecoderInfos("video/avc", false, false).map { it.name }
        }.getOrDefault(listOf("(consulta fallida)")))
        Log.i(TAG, "registro completo de video/avc: " + Decodificadores.todos("video/avc")
            .map { it.name }.ifEmpty { listOf("(ninguno)") })
        Decodificadores.probar()
    }

    /** Un reproductor nuevo con el mismo selector de códecs y el tamaño del vídeo enganchado. */
    private fun crearReproductor(): ExoPlayer = ExoPlayer.Builder(contexto)
        .setRenderersFactory(
            DefaultRenderersFactory(contexto).setMediaCodecSelector(Decodificadores)
        )
        .build().apply {
            // Sin REPEAT_MODE_ONE: con él ExoPlayer no llega nunca a STATE_ENDED y la espera de
            // fin de pieza no volvía, así que el bucle se quedaba clavado en el primer vídeo.
            // La repetición de la lista la lleva playLoop, que vuelve a montar cada pieza.
            volume = ganancia
            addListener(object : Player.Listener {
                override fun onVideoSizeChanged(size: VideoSize) {
                    if (size.height > 0 && size.width > 0) {
                        frame?.setAspectRatio(size.width * 1f / size.height)
                        // El analizador del hub mira la tasa de píxeles y deja pasar 1440p30;
                        // este decodificador se traba con High@L5 (medido en un Apollo 4K).
                        if (size.width > 1920 || size.height > 1080) {
                            Log.w(TAG, "vídeo ${size.width}x${size.height}: por encima de 1080p, " +
                                "el decodificador de este TV puede no pintarlo")
                        }
                    }
                    if (modo == MODO_CAPA) montarLector(size.width, size.height)
                }
            })
        }

    /** La Activity del kiosco se pone delante: a partir de aquí se ve lo que suene. */
    fun attach(
        frame: AspectRatioFrameLayout,
        texture: TextureView,
        surfaceView: SurfaceView,
        imageView: ImageView,
    ) {
        // La textura anterior (la ventana que se fue, o la superposición) sigue con nuestro
        // listener puesto: si se destruye después, desengancha el Surface que acabamos de
        // montar en las vistas nuevas. Se suelta antes de cambiar de sede.
        if (this.texture !== texture) this.texture?.surfaceTextureListener = null
        if (this.surfaceView !== surfaceView) soltarHolder()
        this.frame = frame
        this.texture = texture
        this.surfaceView = surfaceView
        this.imageView = imageView
        modo = when (prefs.superficieDeVideo.lowercase()) {
            "sv", "surfaceview" -> MODO_SV
            "mp", "mediaplayer", "clasico" -> MODO_MP
            "img", "fotograma", "fotogramas" -> MODO_IMG
            "capa", "imagereader" -> MODO_CAPA
            "web", "navegador", "chromium" -> MODO_WEB
            else -> MODO_TEX
        }
        Log.i(TAG, "vía de vídeo: " + when (modo) {
            MODO_SV -> "Media3 en SurfaceView"
            MODO_MP -> "MediaPlayer en SurfaceView"
            MODO_IMG -> "fotogramas en el ImageView"
            MODO_CAPA -> "ImageReader en el ImageView"
            MODO_WEB -> "Chromium en el marco"
            else -> "Media3 en TextureView"
        })
        if (modo == MODO_SV || modo == MODO_MP) {
            texture.surfaceTextureListener = null
            montarHolder(surfaceView)
        } else {
            soltarHolder()
            texture.surfaceTextureListener = null
            if (modo == MODO_TEX) {
                texture.surfaceTextureListener = surfaceListener
                texture.surfaceTexture?.let { hook(it) }
            }
        }
        paint()
    }

    /** La Activity se va: se suelta la superficie, pero el reproductor no se toca. */
    fun detach() {
        texture?.surfaceTextureListener = null
        soltarHolder()
        entregar(null)
        cerrarLector()
        web?.desanclar()
        web?.marco = null
        frame = null
        texture = null
        surfaceView = null
        imageView = null
    }

    private fun cerrarLector() {
        val r = lector ?: return
        lector = null
        runCatching { r.setOnImageAvailableListener(null, null) }
        runCatching { r.close() }
    }

    /**
     * La capa del SurfaceView es del aparato: se apunta para poder dársela al que reproduzca y
     * se suelta la referencia, pero nunca se libera (al recrearse la superficie, el propio
     * SurfaceView vuelve a usarla).
     */
    private fun montarHolder(sv: SurfaceView) {
        sv.setZOrderOnTop(true)
        val cb = object : SurfaceHolder.Callback {
            override fun surfaceCreated(h: SurfaceHolder) {
                Log.i(TAG, "surfaceview creado ${h.surfaceFrame}")
                holder = h
                if (modo == MODO_SV) entregar(h.surface)
            }

            override fun surfaceChanged(h: SurfaceHolder, format: Int, w: Int, h2: Int) {
                holder = h
                // create y changed llegan juntas; si ya la tiene puesta, no se la quito para
                // volver a entregarla (el reproductor reinicia el códec cada vez).
                if (modo == MODO_SV && surface !== h.surface) entregar(h.surface)
            }

            override fun surfaceDestroyed(h: SurfaceHolder) {
                Log.i(TAG, "surfaceview destruido")
                if (holder === h) holder = null
                entregar(null)
            }
        }
        holderCallback = cb
        sv.holder.addCallback(cb)
        holder = sv.holder
        if (modo == MODO_SV && sv.holder.surface.isValid) entregar(sv.holder.surface)
    }

    private fun soltarHolder() {
        val sv = surfaceView
        val cb = holderCallback
        holderCallback = null
        holder = null
        if (sv != null && cb != null) sv.holder.removeCallback(cb)
    }

    /**
     * La vía `capa`: el decodificador pinta en la superficie de un `ImageReader` en vez de en
     * una ventana, y nosotros copiamos el YUV a un Bitmap para mostrarlo en el ImageView. Es la
     * única salida que le queda a un aparato cuyo códec acepta una superficie pero no la lleva
     * a ninguna parte: si el códec escribe de verdad en la memoria del aparato, el fotograma
     * ya está en un sitio que sí podemos pintar y capturar.
     */
    private fun montarLector(w: Int, h: Int) {
        if (w <= 0 || h <= 0) return
        lector?.let { if (it.width == w && it.height == h) return }
        runCatching { lector?.close() }
        lector = null
        val r = try {
            ImageReader.newInstance(w, h, ImageFormat.YUV_420_888, 3)
        } catch (e: Exception) {
            Log.w(TAG, "no se pudo abrir el ImageReader ${w}x$h: ${e.message}")
            return
        }
        r.setOnImageAvailableListener({ reader ->
            val img = try { reader.acquireLatestImage() } catch (e: Exception) { null }
            if (img != null) {
                val bmp = try { aRgb(img) } catch (e: Exception) {
                    Log.w(TAG, "fotograma ilegible: ${e.message}")
                    null
                }
                img.close()
                if (bmp != null) {
                    cuadros++
                    if (cuadros == 1L) Log.i(TAG, "primer fotograma de la capa: ${bmp.width}x${bmp.height}")
                    val destino = imageView
                    if (destino != null) {
                        if (Looper.myLooper() == Looper.getMainLooper()) destino.setImageBitmap(bmp)
                        else Handler(Looper.getMainLooper()).post { destino.setImageBitmap(bmp) }
                    }
                }
            }
        }, Handler(Looper.getMainLooper()))
        lector = r
        entregar(r.surface)
        Log.i(TAG, "lector abierto en ${w}x$h")
    }

    /** YUV420 (planar o semiplanar) a ARGB, con la matriz BT.601 de siempre. */
    private fun aRgb(img: Image): Bitmap? {
        if (img.format != ImageFormat.YUV_420_888) return null
        val w = img.width
        val h = img.height
        val yp = img.planes[0]
        val up = img.planes[1]
        val vp = img.planes[2]
        val y = yp.buffer
        val u = up.buffer
        val v = vp.buffer
        val uPix = up.pixelStride
        val vPix = vp.pixelStride
        val vRow = vp.rowStride
        val uRow = up.rowStride
        val n = w * h
        val px = if (scratch == null || scratch!!.size != n) IntArray(n).also { scratch = it } else scratch!!
        var i = 0
        for (fila in 0 until h) {
            val baseY = fila * yp.rowStride
            val baseU = (fila / 2) * uRow
            val baseV = (fila / 2) * vRow
            for (col in 0 until w) {
                val yy = (y.get(baseY + col).toInt() and 0xFF) - 16
                val cc = col / 2
                val uu = (u.get(baseU + cc * uPix).toInt() and 0xFF) - 128
                val vv = (v.get(baseV + cc * vPix).toInt() and 0xFF) - 128
                var r = (298 * yy + 409 * vv + 128) shr 8
                var g = (298 * yy - 100 * uu - 208 * vv + 128) shr 8
                var b = (298 * yy + 516 * uu + 128) shr 8
                r = if (r < 0) 0 else if (r > 255) 255 else r
                g = if (g < 0) 0 else if (g > 255) 255 else g
                b = if (b < 0) 0 else if (b > 255) 255 else b
                px[i++] = -0x1000000 or (r shl 16) or (g shl 8) or b
            }
        }
        return Bitmap.createBitmap(px, w, h, Bitmap.Config.ARGB_8888)
    }

    /** Ganancia del reproductor (0-100). Es lo que el panel mueve; ver AgentService. */
    fun setVolume(percent: Int) {
        ganancia = percent.coerceIn(0, 100) / 100f
        player.volume = ganancia
        clasico?.let { runCatching { it.setVolume(ganancia, ganancia) } }
    }

    /**
     * El fotograma que se está viendo, o null si no hay vídeo en pantalla. Hay que llamarla
     * en el hilo de UI.
     *
     * Con `TextureView` basta con pedirle su bitmap. Con `SurfaceView` la capa va aparte y
     * dibujarla sobre un Canvas sale negro: se la fotografía PixelCopy, que es la única vía
     * sin permisos que ve una superficie ajena a nuestra jerarquía de vistas. En `img` no hay
     * capa de vídeo (el fotograma va al ImageView) y la ventana ya lo trae. En `web` pasa lo
     * mismo con la capa de Chromium: se la pide al propio navegador.
     */
    suspend fun videoFrame(): Bitmap? {
        if (piece != PIECE_VIDEO) return null
        if (modo == MODO_WEB) return web?.fotograma()
        if (modo == MODO_SV || modo == MODO_MP) return ofSurfaceView()
        val t = texture ?: return null
        if (modo != MODO_TEX || !t.isAvailable) return null
        return try {
            t.bitmap
        } catch (_: Exception) {
            null
        }
    }

    /**
     * true cuando lo que suena es vídeo y ninguna vía sabe fotografiarlo. Le sirve a la
     * superposición para decir «sin vista previa» en vez de dibujar la jerarquía y mandar un
     * cuadro negro que parece un fallo de la emisión.
     */
    fun fotoSinCapa(): Boolean = piece == PIECE_VIDEO && modo == MODO_WEB

    private suspend fun ofSurfaceView(): Bitmap? = withContext(Dispatchers.Main) {
        val sv = surfaceView ?: return@withContext null
        val w = sv.width
        val h = sv.height
        if (w < 2 || h < 2 || !sv.holder.surface.isValid) return@withContext null
        val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val ok = withTimeoutOrNull(FRAME_TIMEOUT_MS) {
            suspendCancellableCoroutine { cont ->
                val listener = PixelCopy.OnPixelCopyFinishedListener { r ->
                    if (cont.isActive) cont.resume(r == PixelCopy.SUCCESS)
                }
                try {
                    PixelCopy.request(sv, bmp, listener, Handler(Looper.getMainLooper()))
                } catch (_: Exception) {
                    if (cont.isActive) cont.resume(false)
                }
            }
        } == true
        if (!ok) {
            bmp.recycle()
            return@withContext null
        }
        bmp
    }

    /** Hay emisión en marcha (aunque ahora mismo no haya ventana donde pintarla). */
    fun isLooping(): Boolean = job?.isActive == true

    fun playLoop(items: List<MediaCache.Local>) {
        stop()
        if (items.isEmpty()) return
        paused = false
        job = scope.launch {
            var i = 0
            // Fallos por pieza dentro de esta emisión: tras FALLOS_MAX_PIEZA pasadas la pieza se
            // da por perdida y se salta, para no dejar el bucle girando sobre un códec que no la
            // trae. Si ninguna es reproducible el aparato no admite este contenido: la emisión se
            // va fuera con el motivo, en vez de congelar el último fotograma y castigar al códec.
            val fallos = HashMap<String, Int>()
            while (isActive) {
                val item = items[i % items.size]
                i++
                if ((fallos[item.hash] ?: 0) >= FALLOS_MAX_PIEZA) {
                    if (items.all { (fallos[it.hash] ?: 0) >= FALLOS_MAX_PIEZA }) {
                        val motivo = "ninguna pieza se pudo reproducir en este TV"
                        Log.e(TAG, "emisión parada: $motivo")
                        anunciar(motivo)
                        alSinImagen?.invoke(motivo)
                        break
                    }
                    continue
                }
                if (currentHash != item.hash) {
                    currentHash = item.hash
                    alCambiarPieza?.invoke()
                }
                Decodificadores.soloSoftware = prefs.decodificadorSoftware
                val error = if (item.type == "video") {
                    playVideo(item.file, item.hash)
                } else {
                    anunciar(null)
                    showImage(item.file)
                    null
                }
                if (error != null) {
                    fallos[item.hash] = (fallos[item.hash] ?: 0) + 1
                    Log.w(TAG, "pieza «${item.name}» sin imagen: $error")
                    delay(REINTENTO_MS)
                }
            }
            // Nos vamos con la pantalla despejada: el cuadro que dejó el vídeo anterior no es
            // parte de esta emisión y confundiría a quien mire el kiosco.
            stop()
        }
    }

    /**
     * Arranca el bucle y espera a saber si la primera pieza llega a pantalla. Devuelve el
     * motivo cuando no arranca (vídeo que el decodificador del aparato no admite, archivo
     * dañado) o null si suena / aguantó el plazo. Sirve para que el panel reciba la verdad
     * en el mismo ack en vez de un «reproduciendo» que nunca se vio.
     */
    suspend fun iniciar(items: List<MediaCache.Local>): String? {
        if (items.isEmpty()) return "la emisión no trae piezas"
        val promesa = CompletableDeferred<String?>()
        arranque = promesa
        playLoop(items)
        // null por timeout = la primera pieza tardó más de lo que se espera de un fallo de
        // decodificador: se asume que va bien, que es lo que pasa con un vídeo normal.
        return withTimeoutOrNull(ARRANQUE_TIMEOUT_MS) { promesa.await() }
    }

    private fun anunciar(error: String?) {
        val p = arranque ?: return
        arranque = null
        p.complete(error)
    }

    private suspend fun playVideo(file: File, hash: String): String? {
        piece = PIECE_VIDEO
        paint()
        return when (modo) {
            MODO_MP -> conClasico(file, hash)
            MODO_IMG -> conFotogramas(file, hash)
            MODO_WEB -> { conWeb(file); anunciar(null); null }
            else -> conMedia3(file, hash)
        }
    }

    /** La vía del navegador: Chromium decodifica por CPU y su imagen sí llega al framebuffer. */
    private suspend fun conWeb(file: File) {
        val w = web ?: ReproductorWeb(contexto).also { web = it }
        w.marco = frame
        w.reproducirUri(Uri.fromFile(file).toString())
    }

    private suspend fun conMedia3(file: File, hash: String): String? {
        var causa = "la pieza no llegó a terminarse"
        for (intento in 0 until INTENTOS_PIEZA) {
            if (!coroutineContext.isActive) return null
            if (intento > 0) delay(REINTENTO_PIEZA_MS)
            player.setMediaItem(MediaItem.Builder().setUri(Uri.fromFile(file)).setMediaId(hash).build())
            player.prepare()
            player.play()
            val arranqueError = awaitVideoStart()
            // El ack del hub espera por la PRIMERA pieza: lo que conteste ese primer intento es
            // lo que se ve en el panel, con el vigilante de atasco cubriendo el resto.
            if (intento == 0) anunciar(arranqueError)
            if (arranqueError != null) {
                causa = arranqueError
                Log.w(TAG, "pieza $hash sin arrancar: $causa (intento ${intento + 1}/$INTENTOS_PIEZA)")
                alFallarPieza?.invoke(hash, causa)
                reiniciarReproductor(causa)
                continue
            }
            val error = awaitVideoEnd()
            if (error == null) {
                player.stop()
                player.clearMediaItems()
                return null
            }
            causa = error
            Log.w(TAG, "pieza $hash: $causa (intento ${intento + 1}/$INTENTOS_PIEZA)")
            alFallarPieza?.invoke(hash, causa)
            // Aquí NO se llama a stop(): con el códec trabado esa espera es la que colgaba la app.
            // Un ExoPlayer vivo no se recupera; se tira y se monta otro sobre la misma superficie.
            reiniciarReproductor(causa)
        }
        return causa
    }

    /**
     * El vídeo en fotogramas de un `ImageView`: el decodificador trabaja por su cuenta
     * (`MediaMetadataRetriever`, que saca la imagen a memoria en vez de a una superficie) y
     * el sonido lo pone Media3 con la pista de vídeo apagada. Es la vía de los aparatos donde
     * ningún camino de superficie recibe píxeles; se paga en fluidez, no en silencio.
     */
    private suspend fun conFotogramas(file: File, hash: String): String? {
        var causa = "la pieza no llegó a terminarse"
        for (intento in 0 until INTENTOS_PIEZA) {
            if (!coroutineContext.isActive) return null
            if (intento > 0) delay(REINTENTO_PIEZA_MS)
            // Se reaplica en cada intento: el reproductor nuevo nace con todas las pistas
            // activas, y aquí la de vídeo tiene que ir apagada.
            pistaDeVideo(conVideo = false)
            val bomba = scope.launch { bombeo(file) }
            player.setMediaItem(MediaItem.Builder().setUri(Uri.fromFile(file)).setMediaId(hash).build())
            player.prepare()
            player.play()
            val arranqueError = awaitVideoStart()
            if (intento == 0) anunciar(arranqueError)
            if (arranqueError != null) {
                causa = arranqueError
                bomba.cancel()
                pistaDeVideo(conVideo = true)
                Log.w(TAG, "pieza $hash (fotogramas) sin arrancar: $causa (intento ${intento + 1}/$INTENTOS_PIEZA)")
                alFallarPieza?.invoke(hash, causa)
                reiniciarReproductor(causa)
                continue
            }
            val error = awaitVideoEnd()
            bomba.cancel()
            pistaDeVideo(conVideo = true)
            if (error == null) {
                player.stop()
                player.clearMediaItems()
                withContext(Dispatchers.Main) { imageView?.setImageDrawable(null) }
                return null
            }
            causa = error
            Log.w(TAG, "pieza $hash (fotogramas): $causa (intento ${intento + 1}/$INTENTOS_PIEZA)")
            alFallarPieza?.invoke(hash, causa)
            reiniciarReproductor(causa)
        }
        return causa
    }

    /** Le quita (o le devuelve) la pista de vídeo al reproductor de Media3. */
    private fun pistaDeVideo(conVideo: Boolean) {
        player.trackSelectionParameters = player.trackSelectionParameters.buildUpon()
            .setDisabledTrackTypes(if (conVideo) emptySet() else setOf(C.TRACK_TYPE_VIDEO))
            .build()
    }

    private suspend fun bombeo(file: File) = withContext(Dispatchers.IO) {
        val mmr = MediaMetadataRetriever()
        try {
            mmr.setDataSource(file.absolutePath)
            val dur = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
            var t = 0L
            var nulas = 0
            while (isActive && t < dur) {
                val bmp = mmr.getFrameAtTime(t, MediaMetadataRetriever.OPTION_CLOSEST)
                if (bmp == null) {
                    nulas++
                    if (nulas == 1) Log.w(TAG, "el decodificador no entrega fotogramas en $t ms")
                } else {
                    withContext(Dispatchers.Main) { imageView?.setImageBitmap(bmp) }
                }
                t += IMG_PASO_MS
            }
        } catch (e: Exception) {
            Log.w(TAG, "sin fotogramas: ${e.message}")
        } finally {
            mmr.release()
        }
    }

    /**
     * El vídeo con `MediaPlayer`, la otra pila que trae Android: NuPlayer por dentro en vez de
     * ExoPlayer, con su propio camino de salida a la superficie. Se usa en los aparatos donde
     * Media3 decodifica y suena pero no pinta nada; la superficie es el mismo SurfaceView.
     */
    private suspend fun conClasico(file: File, hash: String): String? {
        val h = esperarSuperficie() ?: run {
            Log.w(TAG, "el SurfaceView no da superficie: la pieza suena sin imagen")
            null
        }
        var error: String? = null
        val mp = MediaPlayer()
        clasico = mp
        try {
            mp.setAudioAttributes(
                AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MOVIE).build()
            )
            if (h != null) mp.setSurface(h.surface)
            mp.setOnVideoSizeChangedListener { _, w, alt ->
                if (w > 0 && alt > 0) frame?.setAspectRatio(w * 1f / alt)
            }
            mp.setDataSource(file.absolutePath)
            // El objeto nativo no existe hasta setDataSource: antes de ahí cualquier invoke
            // revienta con «wrong state 1, mPlayer(0x0)» (medido).
            mp.setVideoScalingMode(MediaPlayer.VIDEO_SCALING_MODE_SCALE_TO_FIT)
            suspendCancellableCoroutine { cont ->
                mp.setOnCompletionListener { if (cont.isActive) cont.resume(Unit) }
                mp.setOnPreparedListener {
                    anunciar(null)
                    mp.setVolume(ganancia, ganancia)
                    it.start()
                }
                mp.setOnErrorListener { _, what, extra ->
                    Log.w(TAG, "MediaPlayer error $what/$extra")
                    error = "MediaPlayer no pudo decodificar la pieza (error $what/$extra)"
                    anunciar(error)
                    if (cont.isActive) cont.resume(Unit)
                    true
                }
                cont.invokeOnCancellation { runCatching { mp.stop() } }
                try {
                    mp.prepareAsync()
                } catch (e: Exception) {
                    Log.w(TAG, "MediaPlayer no arranca: ${e.message}")
                    error = "MediaPlayer no arranca: ${e.message ?: e.javaClass.simpleName}"
                    anunciar(error)
                    if (cont.isActive) cont.resume(Unit)
                }
            }
        } catch (e: Exception) {
            error = "MediaPlayer rechazó el archivo: ${e.message ?: e.javaClass.simpleName}"
            anunciar(error)
        } finally {
            clasico = null
            runCatching { mp.reset() }
            runCatching { mp.release() }
        }
        error?.let { alFallarPieza?.invoke(hash, it) }
        return error
    }

    /** El SurfaceView sólo tiene superficie visible y medido; si aún no la tiene, se espera. */
    private suspend fun esperarSuperficie(): SurfaceHolder? {
        if (holder?.surface?.isValid == true) return holder
        var intentos = 0
        while (intentos++ < 40) {
            delay(50)
            if (holder?.surface?.isValid == true) return holder
        }
        return null
    }

    private suspend fun showImage(file: File) {
        val target = imageView
        piece = PIECE_IMAGE
        paint()
        if (target != null) {
            val animated = decodeAnimated(file)
            if (animated != null) {
                animated.repeatCount = AnimatedImageDrawable.REPEAT_INFINITE
                target.setImageDrawable(animated)
                anim = animated
            } else {
                target.setImageBitmap(loadBitmap(file))
            }
            // AnimatedImageDrawable no pinta su primer fotograma hasta que arranca.
            anim?.start()
        }
        dwellPausable(IMAGE_MS)
        anim?.stop()
        anim = null
        target?.setImageDrawable(null)
    }

    /**
     * Si el archivo trae fotogramas (GIF, WebP o APNG animados) se le pone un
     * AnimatedImageDrawable, que anima a la velocidad que marca el propio archivo. Android no
     * expone la duración total de esa animación — ImageInfo solo dice isAnimated() —, así que la
     * pieza se retira al cumplir IMAGE_MS. Una imagen fija se decodifica con BitmapFactory, que
     * sí permite reescalar por potencias de 2.
     */
    private fun decodeAnimated(file: File): AnimatedImageDrawable? {
        if (Build.VERSION.SDK_INT < 28) return null
        return try {
            var animada = false
            val drawable = ImageDecoder.decodeDrawable(ImageDecoder.createSource(file)) { _, info, _ ->
                animada = info.isAnimated
            }
            if (animada) drawable as? AnimatedImageDrawable else null
        } catch (_: Exception) {
            null
        }
    }

    /**
     * Espera a que el reproductor se ponga READY. Devuelve el motivo si el códec rechazó el
     * vídeo antes de pintar nada, y null en cuanto el primer fotograma está servido.
     */
    private suspend fun awaitVideoStart(): String? = withTimeoutOrNull(ARRANQUE_TIMEOUT_MS) {
        suspendCancellableCoroutine { cont ->
            val listener = object : Player.Listener {
                override fun onPlaybackStateChanged(playbackState: Int) {
                    if (playbackState == Player.STATE_READY || playbackState == Player.STATE_ENDED) {
                        player.removeListener(this)
                        if (cont.isActive) cont.resume(null)
                    }
                }

                override fun onPlayerError(error: PlaybackException) {
                    player.removeListener(this)
                    if (cont.isActive) cont.resume(motivo(error))
                }
            }
            player.addListener(listener)
            cont.invokeOnCancellation { player.removeListener(listener) }
        }
    }

    /**
     * Espera a que el vídeo termine, falle o se quede quieto. Devuelve null si terminó bien y,
     * si no, el motivo. El vigilante cubre el fallo mudo del decodificador del aparato: el
     * reproductor dice READY, no da error y la posición no avanza (pantalla negra).
     */
    private suspend fun awaitVideoEnd(): String? = suspendCancellableCoroutine { cont ->
        val main = Handler(Looper.getMainLooper())
        var terminado = false
        var ultimaPos = -1L
        var quietoDesde = SystemClock.elapsedRealtime()
        var listener: Player.Listener? = null
        var vigilante: Runnable? = null

        fun acabar(causa: String?) {
            if (terminado) return
            terminado = true
            vigilante?.let { main.removeCallbacks(it) }
            listener?.let { player.removeListener(it) }
            if (cont.isActive) cont.resume(causa)
        }

        listener = object : Player.Listener {
            override fun onPlaybackStateChanged(playbackState: Int) {
                if (playbackState == Player.STATE_ENDED) acabar(null)
            }

            override fun onPlayerError(error: PlaybackException) = acabar(motivo(error))
        }
        vigilante = object : Runnable {
            override fun run() {
                if (terminado) return
                if (player.playbackState == Player.STATE_READY && player.playWhenReady && !paused) {
                    val pos = player.currentPosition
                    if (pos != ultimaPos) {
                        ultimaPos = pos
                        quietoDesde = SystemClock.elapsedRealtime()
                    } else if (SystemClock.elapsedRealtime() - quietoDesde >= STALL_MS) {
                        acabar("sin imagen: $pos ms sin avanzar")
                        return
                    }
                } else {
                    ultimaPos = -1L
                    quietoDesde = SystemClock.elapsedRealtime()
                }
                main.postDelayed(this, STALL_POLL_MS)
            }
        }
        player.addListener(listener!!)
        main.postDelayed(vigilante!!, STALL_POLL_MS)
        cont.invokeOnCancellation {
            terminado = true
            vigilante?.let { main.removeCallbacks(it) }
            listener?.let { player.removeListener(it) }
        }
    }

    /**
     * Tira el reproductor y monta otro sobre la misma superficie. Es lo único que suelta un
     * códec de hardware trabado sin reiniciar el aparato; la superficie es la que ya teníamos,
     * así que no se libera ni se vuelve a crear.
     */
    private fun reiniciarReproductor(causa: String) {
        Log.w(TAG, "reproductor reiniciado por $causa")
        val viejo = player
        runCatching { viejo.setVideoSurface(null) }
        runCatching { viejo.release() }
        player = crearReproductor()
        surface?.let {
            player.setVideoSurface(it)
            Log.i(TAG, "surface entregada al reproductor nuevo")
        }
    }

    /** El motivo legible de un fallo de reproducción: sin esto el panel solo ve «no suena». */
    private fun motivo(error: PlaybackException): String {
        val v = player.videoSize
        val dims = if (v.width > 0) "${v.width}x${v.height}" else ""
        val causa = (error.cause?.message ?: error.message ?: error.errorCodeName)
            .lineSequence().firstOrNull()?.take(160) ?: error.errorCodeName
        Log.w(TAG, "Error de reproducción ${error.errorCodeName}: $causa")
        return when (error.errorCode) {
            PlaybackException.ERROR_CODE_DECODING_FORMAT_EXCEEDS_CAPABILITIES ->
                "el vídeo va por encima de lo que este TV decodifica (${dims.ifEmpty { causa }})"
            PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED,
            PlaybackException.ERROR_CODE_DECODER_INIT_FAILED,
            PlaybackException.ERROR_CODE_DECODING_FAILED ->
                "este TV no tiene decodificador para el vídeo (${dims.ifEmpty { causa }})"
            PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND,
            PlaybackException.ERROR_CODE_IO_NO_PERMISSION,
            PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED ->
                "el archivo está dañado o incompleto ($causa)"
            else -> if (dims.isEmpty()) causa else "$causa ($dims)"
        }
    }

    /** Espera el tiempo dado, pero la pausa congela el contador de la imagen. */
    private suspend fun dwellPausable(ms: Long) {
        var remaining = ms
        while (remaining > 0 && coroutineContext.isActive) {
            delay(200)
            if (!paused) remaining -= 200
        }
    }

    private fun loadBitmap(file: File): Bitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.absolutePath, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        var sample = 1
        val maxDim = 4096
        while (bounds.outWidth / (sample * 2) >= maxDim || bounds.outHeight / (sample * 2) >= maxDim) {
            sample *= 2
        }
        return BitmapFactory.decodeFile(file.absolutePath, BitmapFactory.Options().apply {
            inSampleSize = sample
        })
    }

    fun pause() {
        if (paused) return
        paused = true
        if (piece == PIECE_VIDEO) {
            if (player.isPlaying) player.pause()
            clasico?.let { runCatching { if (it.isPlaying) it.pause() } }
        }
        // AnimatedImageDrawable no tiene pausa: stop() vuelve al fotograma 0 y start() reanuda el ciclo.
        anim?.stop()
    }

    fun resume() {
        if (!paused) return
        paused = false
        if (piece == PIECE_VIDEO) {
            if (player.playbackState == Player.STATE_READY) player.play()
            clasico?.let { runCatching { it.start() } }
        }
        anim?.start()
    }

    fun stop() {
        job?.cancel()
        job = null
        paused = false
        piece = PIECE_NONE
        player.stop()
        player.clearMediaItems()
        clasico?.let { c -> runCatching { c.stop() }; runCatching { c.release() } }
        clasico = null
        if (currentHash != null) {
            currentHash = null
            alCambiarPieza?.invoke()
        }
        anim?.stop()
        anim = null
        imageView?.setImageDrawable(null)
        // GONE para que el TextureView suelte la SurfaceTexture (el listener desengancha
        // el Surface del reproductor) y no quede el último fotograma tapando el panel.
        paint()
    }

    fun release() {
        stop()
        detach()
        scope.cancel()
        player.release()
    }

    private fun hook(st: SurfaceTexture) {
        entregar(Surface(st), nuestra = true)
    }

    /**
     * Le da al reproductor la capa donde pintar. La de la `TextureView` es nuestra (la creamos
     * aquí) y hay que liberarla; la del `SurfaceView` es del aparato: solo se suelta la
     * referencia, porque si la liberamos el aparato no puede volver a usarla al recrearse.
     */
    private fun entregar(nueva: Surface?, nuestra: Boolean = false) {
        player.setVideoSurface(null)
        if (surfaceNuestra) surface?.release()
        surface = nueva
        surfaceNuestra = nuestra
        if (nueva != null) {
            player.setVideoSurface(nueva)
            Log.i(TAG, "surface entregada al reproductor")
        }
    }

    /** Vuelca `piece` sobre las vistas, si es que hay alguna delante. */
    private fun paint() {
        val video = piece == PIECE_VIDEO
        val capa = video && (modo == MODO_SV || modo == MODO_MP)
        val imagen = video && (modo == MODO_IMG || modo == MODO_CAPA)
        frame?.visibility = if (video && !imagen) View.VISIBLE else View.GONE
        texture?.visibility = if (video && modo == MODO_TEX) View.VISIBLE else View.GONE
        surfaceView?.visibility = if (capa) View.VISIBLE else View.GONE
        imageView?.visibility = if (piece == PIECE_IMAGE || imagen) View.VISIBLE else View.GONE
        web?.visible(video && modo == MODO_WEB)
    }

    private companion object {
        const val TAG = "KioskCast"
        /** Ventana que se le da a cada imagen: las animadas se mueven a su propia velocidad. */
        const val IMAGE_MS = 8_000L
        /** Lo que se espera a que PixelCopy responda por la capa del SurfaceView. */
        const val FRAME_TIMEOUT_MS = 5_000L
        /** Paso del bombeo de fotogramas de la vía `img` (5 por segundo). */
        const val IMG_PASO_MS = 200L
        /** Lo que se espera entre una pieza que falló y la siguiente de la lista. */
        const val REINTENTO_MS = 1_200L
        /** Intentos por pieza antes de darla por perdida en esta pasada. */
        const val INTENTOS_PIEZA = 2
        /** Aire entre un intento y el siguiente, para que el códec suelte el anterior. */
        const val REINTENTO_PIEZA_MS = 2_000L
        /** Quietud de la posición que ya se cuenta como atasco (READY, playWhenReady y sin avanzar). */
        const val STALL_MS = 25_000L
        const val STALL_POLL_MS = 5_000L
        /** Pasadas fallidas antes de saltarse la pieza durante el resto de la emisión. */
        const val FALLOS_MAX_PIEZA = 2
        /** Plazo para saber si la primera pieza llega a pantalla antes de responder al hub. */
        const val ARRANQUE_TIMEOUT_MS = 6_000L
        const val PIECE_NONE = 0
        const val PIECE_VIDEO = 1
        const val PIECE_IMAGE = 2
        const val MODO_TEX = 0
        const val MODO_SV = 1
        const val MODO_MP = 2
        const val MODO_IMG = 3
        const val MODO_CAPA = 4
        const val MODO_WEB = 5
    }
}

/**
 * Decodificador elegido a mano. Hay aparatos que anuncian un único decodificador de vídeo de
 * serie y ese decodificador pinta en una capa que la `TextureView` no muestrea: suena y va a
 * 30 fps medidos, pero la ventana queda negra. Si el aparato además tiene un decodificador por
 * software, su fotograma sí sale por la textura y este selector lo impone.
 *
 * Medido en WSA (Android 13): `/vendor/etc/media_codecs_google_video.xml` está recortado a mano
 * — dejaron los `OMX.google.*` codificadores y los decodificadores `latte` del host, y borraron
 * los decodificadores de vídeo de serie. Por eso la lista anunciada para `video/avc` trae sólo
 * `OMX.android.latte.h264.decoder`, que escribe en una capa D3D del host: ni la textura, ni el
 * SurfaceView, ni la ventana de Windows reciben un píxel. Queda buscar el componente en el
 * registro íntegro, que sí ve las `.so` (`libstagefright_soft_avcdec.so` sigue en la partición).
 * Si no quedara ningún decodificador por software se vuelve a la lista completa: un kiosco mudo
 * es peor que negro.
 */
private object Decodificadores : MediaCodecSelector {
    @Volatile
    var soloSoftware = false

    private fun porSoftware(info: MediaCodecInfo) =
        info.name.startsWith("c2.android.") || info.name.startsWith("OMX.google.")

    /**
     * El registro íntegro, sin el tamizado del XML del fabricante. En WSA ese XML recortó los
     * decodificadores de vídeo de serie y dejó sólo los `latte` (medido: a `video/avc` le
     * acompaña únicamente `OMX.android.latte.h264.decoder`), pero la `.so` del decodificador
     * de software sigue en la partición: `-vnd` conserva `libstagefright_soft_avcdec.so` y el
     * propio `OMX.google.aac.decoder` se instancia sin problema.
     */
    private fun envolver(
        info: android.media.MediaCodecInfo,
        mimeType: String
    ): MediaCodecInfo? = runCatching {
        val caps = info.getCapabilitiesForType(mimeType)
        val softwareOnly = info.isSoftwareOnly
        MediaCodecInfo.newInstance(
            info.name, mimeType, mimeType, caps,
            caps.isFeatureSupported(android.media.MediaCodecInfo.CodecCapabilities.FEATURE_AdaptivePlayback),
            caps.isFeatureSupported(android.media.MediaCodecInfo.CodecCapabilities.FEATURE_TunneledPlayback),
            caps.isFeatureSupported(android.media.MediaCodecInfo.CodecCapabilities.FEATURE_SecurePlayback),
            !softwareOnly, softwareOnly
        )
    }.getOrNull()

    fun todos(mimeType: String): List<MediaCodecInfo> = runCatching {
        MediaCodecList(MediaCodecList.ALL_CODECS).codecInfos
            .filter { it.name.endsWith(".decoder") &&
                it.supportedTypes.any { t -> t.equals(mimeType, true) } }
            .mapNotNull { envolver(it, mimeType) }
    }.getOrDefault(emptyList())

    /** Si el registro ancho también viene vacío, la vía estaba realmente cerrada. */
    private fun software(mimeType: String): List<MediaCodecInfo> =
        todos(mimeType).filter(::porSoftware)

    private var probado = false

    /** Un `createByCodecName` de verdad: el registro puede nombrar un componente que el almacén OMX no levante. */
    fun probar() {
        if (probado) return
        probado = true
        software("video/avc").forEach { info ->
            val r = runCatching { MediaCodec.createByCodecName(info.name).release() }
            Log.i("KioskCast", "a mano por software ${info.name}: " +
                (r.exceptionOrNull()?.let { "${it.javaClass.simpleName}: ${it.message}" } ?: "se levanta"))
        }
    }

    override fun getDecoderInfos(
        mimeType: String,
        requiresSecureDecoder: Boolean,
        requiresTunnelingDecoder: Boolean
    ): List<MediaCodecInfo> {
        val todos = MediaCodecSelector.DEFAULT
            .getDecoderInfos(mimeType, requiresSecureDecoder, requiresTunnelingDecoder)
        if (!soloSoftware || mimeType.startsWith("audio")) return todos
        val sw = todos.filter(::porSoftware).ifEmpty { software(mimeType) }
        Log.i("KioskCast", "$mimeType -> por software: ${sw.map { it.name }.ifEmpty { listOf("(ninguno)") }}")
        return if (sw.isEmpty()) todos else sw
    }
}
