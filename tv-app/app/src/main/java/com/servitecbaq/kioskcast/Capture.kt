// Copyright (C) 2026 Servitecbaq (David Fragozo). Software libre bajo la GNU General Public
// License v3 o, a su elección, versión posterior — ver LICENSE y NOTICE. SIN NINGUNA GARANTÍA.
package com.servitecbaq.kioskcast

import android.graphics.Bitmap
import android.util.Base64
import java.io.ByteArrayOutputStream

/**
 * JPEG en base64 para las capturas que pide el panel. Se reescala a un ancho razonable:
 * un fotograma de 1080p crudo son varios megabytes y el WebSocket del hub no está para eso.
 */
fun jpegBase64(src: Bitmap, maxWidth: Int, quality: Int): String {
    val scale = minOf(1f, maxWidth.toFloat() / src.width)
    val shot = if (scale < 1f) {
        Bitmap.createScaledBitmap(
            src, (src.width * scale).toInt().coerceAtLeast(1),
            (src.height * scale).toInt().coerceAtLeast(1), true
        )
    } else {
        src
    }
    val out = ByteArrayOutputStream()
    shot.compress(Bitmap.CompressFormat.JPEG, quality, out)
    if (shot !== src) shot.recycle()
    return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
}
