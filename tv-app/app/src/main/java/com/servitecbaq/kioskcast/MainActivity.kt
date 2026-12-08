// Copyright (C) 2026 Servitecbaq (David Fragozo). Software libre bajo la GNU General Public
// License v3 o, a su elección, versión posterior — ver LICENSE y NOTICE. SIN NINGUNA GARANTÍA.
package com.servitecbaq.kioskcast

import android.app.Activity
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.graphics.Bitmap
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import android.view.PixelCopy
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import android.view.inputmethod.InputMethodManager
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.resume

/**
 * La ventana del kiosco: inmersiva, pantalla siempre encendida y, cuando no hay emisión,
 * un panel mínimo con el estado, «Buscar hub» y la IP manual.
 *
 * No reproduce ni habla con el hub: eso lo hace AgentService, que sigue vivo aunque esta
 * Activity se cierre. Aquí solo se enganchan las vistas al reproductor del agente (para
 * que el vídeo se vea) y se le prestan las funciones que necesitan una ventana: traer el
 * kiosco al frente y fotografiarlo.
 */
class MainActivity : Activity() {

    private var agent: AgentService? = null
    @Volatile private var visible = false
    private lateinit var status: TextView
    private lateinit var panel: View
    private lateinit var aviso: TextView
    private lateinit var enlace: View
    private lateinit var enlaceCodigo: TextView
    private lateinit var enlaceInline: View
    private lateinit var enlaceCodigoInline: TextView
    private val prefs by lazy { Prefs(this) }

    private companion object {
        const val TAG = "KioskCast"
        const val SNAP_MAX_W = 960
        const val SNAP_JPEG_QUALITY = 60
        const val SNAP_TIMEOUT_MS = 6_000L
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        immersive()
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        aplicarFlags(intent)

        panel = findViewById(R.id.setup_panel)
        status = findViewById(R.id.status)
        aviso = findViewById(R.id.warn_badge)
        enlace = findViewById(R.id.pairing_panel)
        enlaceCodigo = findViewById(R.id.pairing_code)
        enlaceInline = findViewById(R.id.pairing_inline)
        enlaceCodigoInline = findViewById(R.id.pairing_code_inline)

        findViewById<Button>(R.id.btn_buscar).setOnClickListener { agent?.redescubrir() }
        findViewById<Button>(R.id.btn_conectar).setOnClickListener {
            agent?.probarHost(findViewById<EditText>(R.id.ip_field).text.toString())
        }

        showStatus("Buscando hub…")
        // Android 13+ calla las notificaciones sin permiso en ejecución, y por ese conducto
        // llega la llamada de la emisión cuando otra app tiene la pantalla. Un toque y ya está.
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) !=
                android.content.pm.PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 1)
        }
        // startForegroundService antes de bindService: el agente se sostiene solo con su
        // notificación, así que la emisora no depende de que esta ventana esté abierta.
        val deServicio = Intent(this, AgentService::class.java).setPackage(packageName)
        startForegroundService(deServicio)
        bindService(deServicio, connection, Context.BIND_AUTO_CREATE)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        aplicarFlags(intent)
    }

    override fun onDestroy() {
        try {
            unbindService(connection)
        } catch (_: Exception) {
        }
        agent?.dropUi(ui)
        agent?.loop?.detach()
        agent = null
        super.onDestroy()
    }

    override fun onResume() {
        super.onResume()
        visible = true
        // Si la emisión iba en ventana superpuesta, ahora la pinta esta ventana: se le quita.
        handOverToWindow()
    }

    override fun onPause() {
        visible = false
        super.onPause()
    }

    override fun onStop() {
        super.onStop()
        // Cerraron el kiosco con la emisión puesta: que la superposición la recupere.
        agent?.windowLeft()
    }

    // ---------------------------------------------------------------- trato con el agente

    /**
     * Los dos mandos de la vía del vídeo, por si hace falta probarlos sin recompilar:
     * `am start --es decodificador sw` fuerza el códec por software (con `auto` se quita) y
     * `--es superficie tex|sv|mp|img|capa|web` elige la vía de imagen: textura, SurfaceView,
     * el reproductor clásico, fotogramas, ImageReader o el navegador. Se guardan porque lo que
     * decide el reproductor debe sobrevivir a que esta ventana se cierre.
     */
    private fun aplicarFlags(intent: Intent) {
        intent.getStringExtra("decodificador")?.let {
            val sw = it.equals("sw", true) || it.equals("software", true)
            if (prefs.decodificadorSoftware != sw) {
                prefs.decodificadorSoftware = sw
                Log.i(TAG, "decodificador por software: $sw")
            }
        }
        intent.getStringExtra("superficie")?.let {
            val modo = when (it.lowercase()) {
                "tex", "texture", "textura" -> "tex"
                "sv", "surfaceview" -> "sv"
                "mp", "mediaplayer", "clasico" -> "mp"
                "img", "fotograma", "fotogramas" -> "img"
                "capa", "imagereader" -> "capa"
                "web", "navegador", "chromium" -> "web"
                else -> null
            }
            if (modo != null && prefs.superficieDeVideo != modo) {
                prefs.superficieDeVideo = modo
                Log.i(TAG, "superficie de vídeo: $modo")
            }
        }
    }

    private val connection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName, service: IBinder) {
            agent = (service as AgentService.LocalBinder).agent
            handOverToWindow()
        }

        override fun onServiceDisconnected(name: ComponentName) {
            agent = null
        }
    }

    /** El agente manda y nos toca pintar: le pasamos nuestras vistas y él suelta la superposición. */
    private fun handOverToWindow() {
        val a = agent ?: return
        a.takeUi(ui)
        a.loop.attach(
            findViewById(R.id.video_frame),
            findViewById(R.id.video_view),
            findViewById(R.id.video_surface),
            findViewById(R.id.image_view),
        )
    }

    private val ui = object : AgentService.Ui {
        override fun status(text: String) = showStatus(text)

        override fun panel(visible: Boolean) = showPanel(visible)

        override fun warn(text: String?) = showAviso(text)

        override fun pairing(codigo: String?, grande: Boolean) = showEnlace(codigo, grande)

        override fun bringToFront() = bringSelfToFront()

        override fun inForeground(): Boolean = visible

        override suspend fun snap(): Pair<String?, String?> = captureJpeg()
    }

    // ---------------------------------------------------------------- utilidades de ventana

    private fun bringSelfToFront() {
        if (visible) return
        val launch = packageManager.getLaunchIntentForPackage(packageName)
        if (launch == null) {
            Log.w(TAG, "sin actividad lanzable para $packageName")
            return
        }
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        try {
            startActivity(launch)
            Log.i(TAG, "kiosco traído al frente")
        } catch (e: Exception) {
            Log.w(TAG, "startActivity rechazada: ${e.message}")
        }
    }

    /**
     * Captura lo que está pintando KioskCast. PixelCopy sólo fotografía lo nuestro sin pedir
     * permiso. Con el vídeo en textura basta con la ventana; en SurfaceView va en una capa
     * aparte y se le pide el fotograma al reproductor (ver LoopPlayer.videoFrame). Panel e
     * imágenes siempre van por la ventana. Ver la pantalla entera —otra app tapando el kiosco—
     * exigiría MediaProjection y su cuadro de consentimiento, que solo se puede pulsar a pie
     * de pantalla.
     */
    private suspend fun captureJpeg(): Pair<String?, String?> {
        if (!visible) {
            return null to "KioskCast no está en pantalla (otra app la tiene); vuelve a abrirlo y repite"
        }
        val view = window.decorView
        if (!view.isShown || view.width < 2 || view.height < 2) {
            return null to "la ventana del kiosco todavía no pinta nada"
        }
        val bmp = withContext(Dispatchers.Main) { agent?.loop?.videoFrame() }
            ?: copyBitmap(view.width, view.height) { b, l, h -> PixelCopy.request(window, b, l, h) }
        if (bmp == null) return null to "PixelCopy no devolvió fotograma"
        return try {
            jpegBase64(bmp, SNAP_MAX_W, SNAP_JPEG_QUALITY) to null
        } catch (e: Exception) {
            null to (e.message ?: "no se pudo codificar la captura")
        } finally {
            bmp.recycle()
        }
    }

    private suspend fun copyBitmap(
        w: Int,
        h: Int,
        request: (Bitmap, PixelCopy.OnPixelCopyFinishedListener, Handler) -> Unit
    ): Bitmap? {
        val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val ok = withTimeoutOrNull(SNAP_TIMEOUT_MS) {
            suspendCancellableCoroutine { cont ->
                val listener = PixelCopy.OnPixelCopyFinishedListener { result ->
                    if (cont.isActive) cont.resume(result == PixelCopy.SUCCESS)
                }
                try {
                    request(bmp, listener, Handler(Looper.getMainLooper()))
                } catch (_: Exception) {
                    if (cont.isActive) cont.resume(false)
                }
            }
        } == true
        if (!ok) bmp.recycle()
        return if (ok) bmp else null
    }

    private fun showStatus(texto: String) {
        runOnUiThread { status.text = texto }
    }

    private fun showAviso(texto: String?) {
        runOnUiThread {
            if (texto == null) aviso.visibility = View.GONE
            else {
                aviso.text = texto
                aviso.visibility = View.VISIBLE
            }
        }
    }

    /**
     * El código de enlace. Grande y solo cuando el hub lo eligió alguien delante del TV; chico y
     * dentro del panel cuando la app conectó sola con el que tenía guardado, porque puede ser el
     * hub de otro segmento y entonces lo que hace falta a mano es el campo de la IP y el botón.
     */
    private fun showEnlace(codigo: String?, grande: Boolean) {
        runOnUiThread {
            if (codigo == null) {
                enlace.visibility = View.GONE
                enlaceInline.visibility = View.GONE
            } else if (grande) {
                enlaceCodigo.text = codigo
                enlaceInline.visibility = View.GONE
                enlace.visibility = View.VISIBLE
            } else {
                enlaceCodigoInline.text = codigo
                enlace.visibility = View.GONE
                enlaceInline.visibility = View.VISIBLE
            }
        }
    }

    private fun showPanel(visible: Boolean) {
        runOnUiThread {
            panel.visibility = if (visible) View.VISIBLE else View.GONE
            if (!visible) {
                findViewById<EditText>(R.id.ip_field).clearFocus()
                getSystemService(InputMethodManager::class.java)
                    .hideSoftInputFromWindow(window.decorView.windowToken, 0)
            }
        }
    }

    private fun immersive() {
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false)
            window.insetsController?.hide(WindowInsets.Type.systemBars())
        } else {
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = (View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                or View.SYSTEM_UI_FLAG_FULLSCREEN
                or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION)
        }
    }
}
