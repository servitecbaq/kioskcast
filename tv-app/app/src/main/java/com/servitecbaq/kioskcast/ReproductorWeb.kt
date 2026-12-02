// Copyright (C) 2026 Servitecbaq (David Fragozo). Software libre bajo la GNU General Public
// License v3 o, a su elección, versión posterior — ver LICENSE y NOTICE. SIN NINGUNA GARANTÍA.
package com.servitecbaq.kioskcast

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.view.View
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.media3.common.util.UnstableApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import org.json.JSONObject
import kotlin.coroutines.resume

/**
 * Vídeo por Chromium. Medido en WSA (Android 13): el único decodificador de `video/avc` que
 * existe para las apps es `OMX.android.latte.h264.decoder` — también con el registro ancho
 * (`MediaCodecList(ALL_CODECS)`) y con `debug.stagefright.ccodec=4`, porque el XML del
 * fabricante está recortado a mano y la `.so` de serie quedó sin registrar. Ese decodificador
 * entrega sus fotogramas a una capa del host: ni la `TextureView`, ni el `SurfaceView`, ni la
 * ventana de Windows reciben un píxel, y la salida a memoria la rechaza
 * (`setPortMode ... DynamicANWBuffer failed w/ err -1010`).
 *
 * El WebView es otra pila entera: Chromium decodifica por CPU y pinta en una `View` normal, así
 * que su imagen sí viaja por el framebuffer de siempre. De paso sirve para cualquier página que
 * el hub mande (una reunión en curso, un tablero), que Media3 no sabría reproducir.
 */
@UnstableApi
class ReproductorWeb(private val context: Context) {

    private var vista: WebView? = null
    @Volatile private var alCierre: (() -> Unit)? = null

    /** Lo pone LoopPlayer: el contenedor donde vive la textura y el ImageView. */
    var marco: ViewGroup? = null

    @SuppressLint("SetJavaScriptEnabled")
    private fun crear(): WebView = WebView(context).apply {
        settings.javaScriptEnabled = true
        settings.mediaPlaybackRequiresUserGesture = false
        settings.allowFileAccess = true
        setBackgroundColor(0xFF000000.toInt())
        addJavascriptInterface(Puente(), "kc")
        vista = this
    }

    private inner class Puente {
        @JavascriptInterface fun terminado() = cerrar()
        @JavascriptInterface fun fallo(codigo: Int) {
            avisa("el navegador no puede con el vídeo ($codigo)")
            cerrar()
        }
    }

    private fun cerrar() {
        val c = alCierre
        alCierre = null
        c?.invoke()
    }

    /** Se ancla donde pinta el vídeo; sin ventana no hay nada que mostrar. */
    fun anclar(): Boolean {
        val en = marco ?: return false
        val v = vista ?: crear()
        if (v.parent !== en) {
            (v.parent as? ViewGroup)?.removeView(v)
            en.addView(v, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        }
        return true
    }

    fun desanclar() {
        val v = vista ?: return
        (v.parent as? ViewGroup)?.removeView(v)
    }

    /** El marco comparte contenedor con la textura y el ImageView: hay que turnarse. */
    fun visible(ver: Boolean) {
        vista?.visibility = if (ver) View.VISIBLE else View.GONE
    }

    /**
     * Lo que pinta el navegador. La imagen de Chromium no aparece al dibujar la jerarquía sobre
     * un Canvas (sale negro, medido en el TCL con el kiosco sujeto; con capa de software tampoco
     * se la alcanza) y el único método que la fotografía, `createSnapshot()`, se quedó fuera del
     * SDK: se intenta por reflejo y, si el sistema lo vetoa, mejor avisar y dejar el panel sin
     * vista previa que mentirle con un fotograma negro.
     */
    suspend fun fotograma(): Bitmap? = withContext(Dispatchers.Main) {
        val v = vista ?: return@withContext null
        if (v.width < 2 || v.height < 2) return@withContext null
        runCatching {
            WebView::class.java.getMethod("createSnapshot").invoke(v) as? Bitmap
        }.onFailure { avisa("el navegador no se dejó fotografiar: ${it.message}") }.getOrNull()
    }

    /** Deja la página en blanco: corta la reproducción y libera la superficie del navegador. */
    private fun soltar(v: WebView) {
        runCatching { v.loadUrl("about:blank") }
    }

    suspend fun reproducirUri(uri: String) = withContext(Dispatchers.Main) {
        if (!anclar()) return@withContext
        val v = vista!!
        suspendCancellableCoroutine<Unit> { cont ->
            alCierre = { if (cont.isActive) cont.resume(Unit) }
            cont.invokeOnCancellation {
                alCierre = null
                // El hub cortó la emisión: el navegador seguiría sonando detrás.
                v.post { soltar(v) }
            }
            v.loadDataWithBaseURL("file:///android_asset/", pagina(uri), "text/html", "utf-8", null)
        }
        alCierre = null
        soltar(v)
    }

    fun liberar() {
        vista?.let { soltar(it); desanclar(); it.destroy() }
        vista = null
    }

    private fun pagina(uri: String): String =
        PAGINA.replace("@@URI@@", JSONObject.quote(uri))

    private fun avisa(mensaje: String) = android.util.Log.w("KioskCast", "web: $mensaje")

    companion object {
        private const val PAGINA = """
<!doctype html><html><head><meta charset="utf-8">
<style>html,body{margin:0;height:100%;background:#000;overflow:hidden}
video{width:100%;height:100%;object-fit:contain;display:block}</style></head>
<body><video src=@@URI@@ autoplay playsinline></video>
<script>
var v = document.querySelector('video');
v.onended = function () { kc.terminado(); };
v.onerror = function () { kc.fallo(v.error ? v.error.code : -1); };
</script></body></html>
"""
    }
}
