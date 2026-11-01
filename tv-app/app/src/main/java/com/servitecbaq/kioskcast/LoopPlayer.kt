package com.servitecbaq.kioskcast

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.graphics.SurfaceTexture
import android.graphics.drawable.AnimatedImageDrawable
import android.net.Uri
import android.os.Build
import android.util.Log
import android.view.Surface
import android.view.TextureView
import android.view.View
import android.widget.ImageView
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.AspectRatioFrameLayout
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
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

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val player = ExoPlayer.Builder(context.applicationContext).build().apply {
        repeatMode = Player.REPEAT_MODE_ONE
    }
    private var job: Job? = null
    private var paused = false
    @Volatile private var anim: AnimatedImageDrawable? = null

    // Salida visible: la pone la Activity y se va con ella. `piece` es lo que decidió el
    // secuenciador y sobrevive a detach(), para que al volver se vea lo mismo que suena.
    private var frame: AspectRatioFrameLayout? = null
    private var texture: TextureView? = null
    private var imageView: ImageView? = null
    private var surface: Surface? = null
    private var piece = PIECE_NONE

    var currentHash: String? = null
        private set

    private val surfaceListener = object : TextureView.SurfaceTextureListener {
        override fun onSurfaceTextureAvailable(st: SurfaceTexture, w: Int, h: Int) {
            Log.i(TAG, "superficie disponible ${w}x$h")
            hook(st)
        }

        override fun onSurfaceTextureDestroyed(st: SurfaceTexture): Boolean {
            Log.i(TAG, "superficie destruida")
            unhook()
            return true
        }

        override fun onSurfaceTextureSizeChanged(st: SurfaceTexture, w: Int, h: Int) {}
        override fun onSurfaceTextureUpdated(st: SurfaceTexture) {}
    }

    init {
        player.addListener(object : Player.Listener {
            override fun onVideoSizeChanged(size: VideoSize) {
                if (size.height > 0 && size.width > 0) {
                    frame?.setAspectRatio(size.width * 1f / size.height)
                }
            }
        })
    }

    /** La Activity del kiosco se pone delante: a partir de aquí se ve lo que suene. */
    fun attach(frame: AspectRatioFrameLayout, texture: TextureView, imageView: ImageView) {
        // La textura anterior (la ventana que se fue, o la superposición) sigue con nuestro
        // listener puesto: si se destruye después, desengancha el Surface que acabamos de
        // montar en las vistas nuevas. Se suelta antes de cambiar de sede.
        if (this.texture !== texture) this.texture?.surfaceTextureListener = null
        this.frame = frame
        this.texture = texture
        this.imageView = imageView
        texture.surfaceTextureListener = surfaceListener
        texture.surfaceTexture?.let { hook(it) }
        paint()
    }

    /** La Activity se va: se suelta la superficie, pero el reproductor no se toca. */
    fun detach() {
        texture?.surfaceTextureListener = null
        unhook()
        frame = null
        texture = null
        imageView = null
    }

    /** Ganancia del reproductor (0-100). Es lo que el panel mueve; ver AgentService. */
    fun setVolume(percent: Int) {
        player.volume = percent.coerceIn(0, 100) / 100f
    }

    /**
     * El fotograma que la TextureView tiene ahora mismo, o null si no hay vídeo en pantalla.
     * Hay que llamarla en el hilo de UI (TextureView.getBitmap lo exige).
     *
     * Sirve para la captura: con el vídeo en SurfaceView la ventana no lo trae, porque se
     * compone en una capa aparte; la textura sí guarda el fotograma que entregó el decodificador.
     */
    fun videoFrame(): Bitmap? {
        val t = texture ?: return null
        if (piece != PIECE_VIDEO || !t.isAvailable) return null
        return try {
            t.bitmap
        } catch (_: Exception) {
            null
        }
    }

    /** Hay emisión en marcha (aunque ahora mismo no haya ventana donde pintarla). */
    fun isLooping(): Boolean = job?.isActive == true

    fun playLoop(items: List<MediaCache.Local>) {
        stop()
        if (items.isEmpty()) return
        paused = false
        job = scope.launch {
            var i = 0
            while (isActive) {
                val item = items[i % items.size]
                currentHash = item.hash
                if (item.type == "video") {
                    playVideo(item.file, item.hash)
                } else {
                    showImage(item.file)
                }
                i++
            }
        }
    }

    private suspend fun playVideo(file: File, hash: String) {
        piece = PIECE_VIDEO
        paint()
        player.setMediaItem(MediaItem.Builder().setUri(Uri.fromFile(file)).setMediaId(hash).build())
        player.prepare()
        player.play()
        awaitVideoEnd()
        player.stop()
        player.clearMediaItems()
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

    private suspend fun awaitVideoEnd() = suspendCancellableCoroutine { cont ->
        val listener = object : Player.Listener {
            override fun onPlaybackStateChanged(playbackState: Int) {
                if (playbackState == Player.STATE_ENDED) {
                    player.removeListener(this)
                    if (cont.isActive) cont.resume(Unit)
                }
            }

            override fun onPlayerError(error: PlaybackException) {
                player.removeListener(this)
                if (cont.isActive) cont.resume(Unit)
            }
        }
        player.addListener(listener)
        cont.invokeOnCancellation { player.removeListener(listener) }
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
        if (piece == PIECE_VIDEO && player.isPlaying) player.pause()
        // AnimatedImageDrawable no tiene pausa: stop() vuelve al fotograma 0 y start() reanuda el ciclo.
        anim?.stop()
    }

    fun resume() {
        if (!paused) return
        paused = false
        if (piece == PIECE_VIDEO && player.playbackState == Player.STATE_READY) player.play()
        anim?.start()
    }

    fun stop() {
        job?.cancel()
        job = null
        paused = false
        piece = PIECE_NONE
        player.stop()
        player.clearMediaItems()
        currentHash = null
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
        unhook()
        surface = Surface(st)
        player.setVideoSurface(surface)
        Log.i(TAG, "surface entregada al reproductor")
    }

    private fun unhook() {
        player.setVideoSurface(null)
        surface?.release()
        surface = null
    }

    /** Vuelca `piece` sobre las vistas, si es que hay alguna delante. */
    private fun paint() {
        frame?.visibility = if (piece == PIECE_VIDEO) View.VISIBLE else View.GONE
        imageView?.visibility = if (piece == PIECE_IMAGE) View.VISIBLE else View.GONE
    }

    private companion object {
        const val TAG = "KioskCast"
        /** Ventana que se le da a cada imagen: las animadas se mueven a su propia velocidad. */
        const val IMAGE_MS = 8_000L
        const val PIECE_NONE = 0
        const val PIECE_VIDEO = 1
        const val PIECE_IMAGE = 2
    }
}
