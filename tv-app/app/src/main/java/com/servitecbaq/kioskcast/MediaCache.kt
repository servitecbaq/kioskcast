// Copyright (C) 2026 Servitecbaq (David Fragozo). Software libre bajo la GNU General Public
// License v3 o, a su elección, versión posterior — ver LICENSE y NOTICE. SIN NINGUNA GARANTÍA.
package com.servitecbaq.kioskcast

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.URI
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

/**
 * Caché offline-first. Cada pieza vive en un archivo cuyo nombre es su SHA-256:
 * si el hash ya está en disco, no se descarga nada (la comparación la decide el
 * hash, no el nombre del medio). Las URLs solo se aceptan si apuntan al hub
 * registrado; si una pieza no se puede bajar, la lista anterior sigue sonando.
 */
class MediaCache(private val context: Context) {

    data class Local(val name: String, val hash: String, val type: String, val file: File)

    private val dir = File(context.getExternalFilesDir(null) ?: context.filesDir, "media")
    private val manifest = File(dir, "manifest.json")

    private val client = OkHttpClient.Builder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS)
        .build()

    /**
     * Devuelve las piezas en orden, omitiendo las que no se pudieron conseguir.
     * `base` es el `http://host:puerto` del hub al que estamos conectados de verdad: si la
     * pieza trae `path`, se baja por ahí en vez de por la URL que escribió el hub, porque
     * esa URL sale de la IP que el hub creyó tener y puede no ser la que nosotros usamos
     * (dos tarjetas, DHCP cambiado) — y si no cuadra, la descarga se rechaza y la pantalla
     * se queda con la emisión anterior, aunque el panel ya la haya borrado.
     */
    suspend fun ensure(items: List<PlayItem>, hubHost: String, base: String): List<Local> = withContext(Dispatchers.IO) {
        dir.mkdirs()
        limpiarPartes()
        val out = ArrayList<Local>(items.size)
        for (item in items) {
            val f = fileFor(item.hash)
            if (f.isFile && f.length() > 0) {
                out.add(Local(item.name, item.hash, item.type, f))
                continue
            }
            val url = if (item.path.isNotEmpty() && base.isNotEmpty()) base + item.path else item.url
            if (!urlAllowed(url, hubHost)) continue
            if (download(item, url)) out.add(Local(item.name, item.hash, item.type, fileFor(item.hash)))
        }
        // Solo si bajó todo lo pedido se poda lo que ya no está en la lista; si algo
        // falló, se conserva todo para no romper la lista que sigue sonando.
        if (out.size == items.size) prune(items.map { it.hash }.toSet())
        writeManifest(out)
        out
    }

    /**
     * Tira lo que el hub ya no tiene. `conservar` salva la pieza en curso: borrar el
     * archivo que Media3 está leyendo cortaría la reproducción a media emisión.
     */
    suspend fun podar(hashes: Set<String>, conservar: String? = null) = withContext(Dispatchers.IO) {
        dir.listFiles()?.forEach { f ->
            if (f.name == manifest.name || f.name == conservar) return@forEach
            if (f.name.endsWith(".part") || f.name !in hashes) f.delete()
        }
    }

    /** Los `.part` de descargas cortadas (se fue el WiFi a mitad de un vídeo) no se reusan nunca. */
    private fun limpiarPartes() {
        dir.listFiles()?.forEach { if (it.name.endsWith(".part")) it.delete() }
    }

    private fun fileFor(hash: String) = File(dir, hash)

    /** La pieza solo se descarga del hub registrado, nunca de otra máquina. */
    private fun urlAllowed(url: String, hubHost: String): Boolean {
        return try {
            val host = URI(url).host ?: return false
            host.equals(hubHost, ignoreCase = true)
        } catch (_: Exception) {
            false
        }
    }

    private fun download(item: PlayItem, url: String): Boolean {
        val tmp = File(dir, item.hash + ".part")
        return try {
            val request = Request.Builder().url(url).build()
            client.newCall(request).execute().use { resp ->
                if (!resp.isSuccessful) return false
                val body = resp.body ?: return false
                val digest = MessageDigest.getInstance("SHA-256")
                tmp.outputStream().use { out ->
                    body.byteStream().use { input ->
                        val buf = ByteArray(8192)
                        while (true) {
                            val n = input.read(buf)
                            if (n < 0) break
                            out.write(buf, 0, n)
                            digest.update(buf, 0, n)
                        }
                    }
                }
                val hex = digest.digest().joinToString("") { "%02x".format(it) }
                if (hex != item.hash) {
                    tmp.delete()
                    return false
                }
                if (!tmp.renameTo(fileFor(item.hash))) return false
            }
            true
        } catch (_: Exception) {
            tmp.delete()
            false
        }
    }

    private fun prune(keep: Set<String>) {
        dir.listFiles()?.forEach { f ->
            if (f.name != manifest.name && f.name !in keep) f.delete()
        }
    }

    private fun writeManifest(items: List<Local>) {
        try {
            val arr = JSONArray()
            items.forEach { arr.put(JSONObject().put("name", it.name).put("hash", it.hash).put("type", it.type)) }
            manifest.writeText(JSONObject().put("items", arr).toString())
        } catch (_: Exception) {
        }
    }
}
