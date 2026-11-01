package com.servitecbaq.kioskcast

/** Hub encontrado por descubrimiento UDP: host al que se conecta el TV. */
data class Hub(
    val name: String,
    val host: String,
    val httpPort: Int,
    val secret: String
)

/** Pieza de una lista de emisión tal como la manda el hub. */
data class PlayItem(
    val name: String,
    val url: String,
    val hash: String,
    val type: String
)
