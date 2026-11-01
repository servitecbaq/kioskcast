package com.servitecbaq.kioskcast

import android.content.Context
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
