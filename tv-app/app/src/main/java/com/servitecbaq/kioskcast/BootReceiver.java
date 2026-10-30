package com.servitecbaq.kioskcast;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Brings the poller up after a boot so a hub can paint without anyone touching the remote. TV boxes wake
 * with QUICKBOOT_POWERON more often than BOOT_COMPLETED, so both are listed.
 */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context ctx, Intent intent) {
        ctx.startForegroundService(new Intent(ctx, KioskService.class));
    }
}
