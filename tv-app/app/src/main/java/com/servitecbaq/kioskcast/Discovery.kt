// Copyright (C) 2026 Servitecbaq (David Fragozo). Software libre bajo la GNU General Public
// License v3 o, a su elección, versión posterior — ver LICENSE y NOTICE. SIN NINGUNA GARANTÍA.
package com.servitecbaq.kioskcast

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress

/**
 * Descubrimiento del hub por UDP. El TV emite KC_DISCOVER; el hub contesta con su
 * dirección y el secreto del handshake WebSocket. La variante unicast sirve para
 * probar una IP concreta (conexión manual) sin depender del broadcast.
 */
object Discovery {
    const val UDP_PORT = 8422
    private const val PROBE = "KC_DISCOVER"

    suspend fun broadcast(timeoutMs: Long = 6000): Hub? = withContext(Dispatchers.IO) {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            try {
                DatagramSocket().use { sock ->
                    sock.broadcast = true
                    sock.soTimeout = 1500
                    val payload = PROBE.toByteArray(Charsets.UTF_8)
                    val bcast = InetAddress.getByName("255.255.255.255")
                    while (System.currentTimeMillis() < deadline) {
                        sock.send(DatagramPacket(payload, payload.size, bcast, UDP_PORT))
                        val buf = ByteArray(1024)
                        val pkt = DatagramPacket(buf, buf.size)
                        sock.receive(pkt)
                        parseReply(String(pkt.data, 0, pkt.length))?.let { return@withContext it }
                    }
                }
            } catch (_: Exception) {
                // sin respuesta en esta ronda: reintentar hasta el plazo
            }
        }
        null
    }

    suspend fun unicast(host: String, timeoutMs: Long = 3000): Hub? = withContext(Dispatchers.IO) {
        try {
            DatagramSocket().use { sock ->
                sock.soTimeout = 1200
                val payload = PROBE.toByteArray(Charsets.UTF_8)
                val deadline = System.currentTimeMillis() + timeoutMs
                while (System.currentTimeMillis() < deadline) {
                    sock.send(DatagramPacket(payload, payload.size, InetAddress.getByName(host), UDP_PORT))
                    val buf = ByteArray(1024)
                    val pkt = DatagramPacket(buf, buf.size)
                    sock.receive(pkt)
                    parseReply(String(pkt.data, 0, pkt.length))?.let { return@withContext it }
                }
            }
        } catch (_: Exception) {
        }
        null
    }

    private fun parseReply(text: String): Hub? {
        return try {
            val j = JSONObject(text)
            if (j.optString("type") != "kioskcast-hub") return null
            val host = j.optString("host").trim()
            val secret = j.optString("secret").trim()
            if (host.isEmpty() || secret.isEmpty()) return null
            Hub(j.optString("name", "hub"), host, j.optInt("httpPort", 8421), secret)
        } catch (_: Exception) {
            null
        }
    }
}
