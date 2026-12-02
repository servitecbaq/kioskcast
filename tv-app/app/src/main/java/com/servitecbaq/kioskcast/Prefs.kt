// Copyright (C) 2026 Servitecbaq (David Fragozo). Software libre bajo la GNU General Public
// License v3 o, a su elección, versión posterior — ver LICENSE y NOTICE. SIN NINGUNA GARANTÍA.
package com.servitecbaq.kioskcast

import android.content.Context
import android.os.Build
import android.provider.Settings
import java.util.UUID

/** Estado persistente del TV: último hub que respondió y su identidad ante el hub. */
class Prefs(context: Context) {
    private val sp = context.getSharedPreferences("kioskcast", Context.MODE_PRIVATE)

    var hubHost: String
        get() = sp.getString("hub_host", "") ?: ""
        set(v) = sp.edit().putString("hub_host", v).apply()

    var hubPort: Int
        get() = sp.getInt("hub_port", 8421)
        set(v) = sp.edit().putInt("hub_port", v).apply()

    var hubSecret: String
        get() = sp.getString("hub_secret", "") ?: ""
        set(v) = sp.edit().putString("hub_secret", v).apply()

    /**
     * Kiosco sujetado por el hub: la pantalla es nuestra hasta que el panel lo suelte, se
     * esté usando lo que se esté usando. Se guarda porque el agente puede morir y volver
     * (reinicio del proceso, actualización) y no debe soltar el TV por el camino.
     */
    var kioscoSujetado: Boolean
        get() = sp.getBoolean("kiosk_hold", false)
        set(v) = sp.edit().putBoolean("kiosk_hold", v).apply()

    /**
     * Decodificar el vídeo por software aunque el aparato anuncie uno por hardware. Es la
     * salida para los aparatos cuyo decodificador de serie pinta en una capa que el
     * compositor no muestra (WSA con `latte`: suena y va a 30 fps, la ventana queda negra).
     */
    var decodificadorSoftware: Boolean
        get() = sp.getBoolean("sw_decode", false)
        set(v) = sp.edit().putBoolean("sw_decode", v).apply()

    /**
     * Cómo se pinta el vídeo: `tex` (la textura de siempre), `sv` (un `SurfaceView`, para los
     * aparatos cuyo decodificador entrega la imagen en una capa que la textura no muestrea),
     * `mp` (el reproductor clásico de Android sobre ese mismo SurfaceView), `img` (fotogramas
     * en un ImageView), `capa` (ImageReader sobre el ImageView) o `web` (el navegador: otra
     * pila de decodificación, la que sí pinta en WSA). Se guarda porque decide el reproductor
     * al montar las vistas, no la ventana, y debe sobrevivir a que el agente se caiga.
     */
    var superficieDeVideo: String
        get() = sp.getString("video_surface_mode", viaPorDefecto) ?: viaPorDefecto
        set(v) = sp.edit().putString("video_surface_mode", v).apply()

    /**
     * La vía que pinta mientras nadie la haya elegido. En WSA el único decodificador de vídeo
     * que existe para las apps es `OMX.android.latte.h264.decoder` (medido en 2.10, también con
     * el registro ancho), y sus fotogramas no llegan ni a la textura, ni al SurfaceView, ni a la
     * ventana de Windows: ahí sólo el navegador pinta. En un TV de serie Media3 decodifica por
     * hardware, que es lo que interesa.
     */
    private val viaPorDefecto: String
        get() = if (Build.MODEL.orEmpty().contains("Subsystem for Android", true)) "web" else "tex"

    fun save(hub: Hub) {
        hubHost = hub.host
        hubPort = hub.httpPort
        hubSecret = hub.secret
    }

    fun clearHub() {
        sp.edit().remove("hub_host").remove("hub_port").remove("hub_secret").apply()
    }

    val deviceId: String by lazy {
        var id = sp.getString("device_id", null)
        if (id.isNullOrBlank()) {
            id = Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID)
                ?: UUID.randomUUID().toString()
            sp.edit().putString("device_id", id).apply()
        }
        id
    }
}
