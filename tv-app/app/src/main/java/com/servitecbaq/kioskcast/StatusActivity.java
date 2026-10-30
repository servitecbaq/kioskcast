package com.servitecbaq.kioskcast;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.widget.Button;
import android.widget.TextView;

/**
 * The tile the owner opens from the dock: it starts the poller and shows what it can see, so a TV that
 * never gets a command still explains why. A hub can be pinned from a PC with
 * {@code adb shell am start -n com.servitecbaq.kioskcast/.StatusActivity --es host 192.168.40.87}.
 */
public class StatusActivity extends Activity {
    private TextView line;
    private final Handler tick = new Handler(Looper.getMainLooper());

    private final Runnable refresh = new Runnable() {
        @Override public void run() {
            line.setText(KioskService.stateOf(StatusActivity.this));
            tick.postDelayed(this, 1500);
        }
    };

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        Intent in = getIntent();
        String host = in == null ? null : in.getStringExtra("host");
        if (host != null && !host.isEmpty()) {
            int port = in.getIntExtra("port", HubClient.DEFAULT_PORT);
            new HubClient(this).pin(host, port);
        }
        String token = in == null ? null : in.getStringExtra("token");

        Intent svc = new Intent(this, KioskService.class);
        if (token != null) svc.putExtra("token", token);
        startService(svc);

        setContentView(R.layout.status);
        line = findViewById(R.id.line);
        Button release = findViewById(R.id.release);
        Button rearm = findViewById(R.id.rearm);
        findViewById(R.id.retry).setOnClickListener((v) -> {
            new HubClient(this).forget();
            startService(new Intent(this, KioskService.class));
        });
        release.setOnClickListener((v) -> command(KioskService.STOP));
        rearm.setOnClickListener((v) -> command(KioskService.WATCH));
    }

    private void command(String action) {
        startService(new Intent(this, KioskService.class).putExtra(KioskService.ACTION, action));
    }

    @Override
    protected void onResume() {
        super.onResume();
        tick.post(refresh);
    }

    @Override
    protected void onPause() {
        tick.removeCallbacks(refresh);
        super.onPause();
    }
}
