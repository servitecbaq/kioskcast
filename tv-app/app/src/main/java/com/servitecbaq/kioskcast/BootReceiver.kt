// Copyright (C) 2026 Servitecbaq (David Fragozo). Software libre bajo la GNU General Public
// License v3 o, a su elección, versión posterior — ver LICENSE y NOTICE. SIN NINGUNA GARANTÍA.
package com.servitecbaq.kioskcast

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Al encender el TV, el agente (canal WebSocket + reproductor) arranca solo. La ventana se
 * abre además como mejor esfuerzo: sin ella la emisora igual suena y obedece, sólo que el
 * vídeo no se ve hasta que alguien abre KioskCast.
 */
class BootReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        context.startForegroundService(Intent(context, AgentService::class.java))
        context.startActivity(
            Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        )
    }
}
