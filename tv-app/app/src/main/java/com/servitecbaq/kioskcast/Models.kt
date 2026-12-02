// Copyright (C) 2026 Servitecbaq (David Fragozo). Software libre bajo la GNU General Public
// License v3 o, a su elección, versión posterior — ver LICENSE y NOTICE. SIN NINGUNA GARANTÍA.
package com.servitecbaq.kioskcast

/** Hub encontrado por descubrimiento UDP: host al que se conecta el TV. */
data class Hub(
    val name: String,
    val host: String,
    val httpPort: Int,
    val secret: String
)

/**
 * Pieza de una lista de emisión tal como la manda el hub. `path` es la misma dirección
 * pero sin host ni puerto (lleva la huella en la query); con él se baja la pieza del hub
 * al que estamos conectados de verdad, aunque el hub haya cambiado de IP o tenga varias
 * tarjetas. `url` queda para los agentes que no lo entienden.
 */
data class PlayItem(
    val name: String,
    val url: String,
    val hash: String,
    val type: String,
    val path: String = ""
)
