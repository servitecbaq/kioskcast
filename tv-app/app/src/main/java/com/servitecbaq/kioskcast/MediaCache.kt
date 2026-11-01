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

    /** Devuelve las piezas en orden, omitiendo las que no se pudieron conseguir. */
    suspend fun ensure(items: List<PlayItem>, hubHost: String): List<Local> = withContext(Dispatchers.IO) {
        dir.mkdirs()
        val out = ArrayList<Local>(items.size)
        for (item in items) {
            val f = fileFor(item.hash)
            if (f.isFile && f.length() > 0) {
                out.add(Local(item.name, item.hash, item.type, f))
                continue
            }
            if (!urlAllowed(item.url, hubHost)) continue
            if (download(item)) out.add(Local(item.name, item.hash, item.type, fileFor(item.hash)))
        }
        // Solo si bajó todo lo pedido se poda lo que ya no está en la lista; si algo
        // falló, se conserva todo para no romper la lista que sigue sonando.
        if (out.size == items.size) prune(items.map { it.hash }.toSet())
        writeManifest(out)
        out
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

    private fun download(item: PlayItem): Boolean {
        val tmp = File(dir, item.hash + ".part")
        return try {
            val request = Request.Builder().url(item.url).build()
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
