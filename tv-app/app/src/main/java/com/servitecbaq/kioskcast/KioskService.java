package com.servitecbaq.kioskcast;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.Charset;
import java.util.List;

/**
 * Keeps one long-running HTTP request open per hub and does whatever comes back on it. Long polling
 * instead of a WebSocket: the hub decides when a command is ready, and the TV needs no extra library
 * on a 918 MB device.
 *
 * It also runs the kiosk watchdog: if something else is on screen for more than a few seconds, the
 * canvas goes back. The owner releases that with the "stop" command, or by force-stopping the app in
 * Settings — which is the only way out that does not need the PC.
 */
public class KioskService extends Service {
    private static final String TAG = "KioskCast/svc";
    private static final String CHANNEL = "kioskcast";
    private static final int NOTIFICATION = 1;
    private static final Charset UTF8 = Charset.forName("UTF-8");
    private static final long GRACE_MS = 4000;
    private static final long TICK_MS = 2000;

    static final String ACTION = "action";
    static final String ACTION_CMD = "com.servitecbaq.kioskcast.CMD";
    static final String CMD_EXTRA = "cmd";
    static final String CLEAR = "clear";
    static final String PAUSE = "pause";
    static final String PLAY = "play";
    static final String STOP = "stop";
    static final String WATCH = "watch";
    static final String EXIT = "exit";
    static final String OPEN = "open";
    static final String SCAN = "scan";
    static final String NEXT = "next";

    private Thread worker;
    private volatile boolean running;
    private HubClient hubs;
    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile String lastCmd;
    private volatile JSONArray apps;

    private final Runnable watchdog = new Runnable() {
        @Override public void run() {
            try {
                if (!ShowActivity.visible() && watching() && ShowActivity.leftAt() > 0
                    && SystemClock.uptimeMillis() - ShowActivity.leftAt() > GRACE_MS) {
                    bringBack(lastCmd);
                }
            } catch (Exception e) {
                Log.w(TAG, "vigía fallando", e);
            }
            main.postDelayed(this, TICK_MS);
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        hubs = new HubClient(this);
        channels();
        startForeground(NOTIFICATION, build("KioskCast", "Buscando un hub…"));
        main.postDelayed(watchdog, TICK_MS);
    }

    private void channels() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        nm.createNotificationChannel(new NotificationChannel(
            CHANNEL, "KioskCast", NotificationManager.IMPORTANCE_MIN));
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null) {
            String token = intent.getStringExtra("token");
            if (token != null) prefs().edit().putString("token", token).apply();
            String action = intent.getStringExtra(ACTION);
            if (action != null) {
                try {
                    apply(new JSONObject().put(ACTION, action));
                } catch (Exception e) {
                    Log.w(TAG, "acción " + action + " inválida", e);
                }
            }
        }
        synchronized (this) {
            if (running) return START_STICKY;
            running = true;
        }
        worker = new Thread(this::loop, "kiosk-poll");
        worker.start();
        return START_STICKY;
    }

    private android.content.SharedPreferences prefs() {
        return getSharedPreferences("kiosk", MODE_PRIVATE);
    }

    private boolean watching() {
        return prefs().getBoolean("watch", true);
    }

    private void loop() {
        int idle = 0;
        while (running) {
            String addr = hubs.await(15000);
            if (addr == null) {
                setStatus("sin hub: buscando _kioskcast._tcp");
                // Re-arm discovery only after a couple of minutes idle: a browse that keeps being
                // restarted never gets its cache warm enough to answer a resolve on this TV.
                if (++idle >= 8) { hubs.rebrowse(); idle = 0; }
                sleep(2000);
                continue;
            }
            if (register(addr)) {
                idle = 0;
                if (poll(addr)) continue;   // the hub closed the stream: re-open it
            }
            setStatus("no hay respuesta de " + addr);
            hubs.startBrowse();             // the remembered address may be a stale DHCP lease
            // The address we keep failing on may be a pin left over from a network we have already
            // left, and a browse that is still running never re-answers a hub it cached. Force a fresh
            // discovery, on the same "not too often" rule as the empty case, so the hub really in front
            // of the TV can overwrite it without adb and without anyone opening the status screen.
            if (++idle >= 6) { hubs.rebrowse(); idle = 0; }
            sleep(5000);
        }
    }

    private String token() {
        String t = prefs().getString("token", "");
        return t == null ? "" : t;
    }

    private String deviceId() {
        String id = Settings.Secure.getString(getContentResolver(), Settings.Secure.ANDROID_ID);
        return id == null || id.isEmpty() ? Build.MODEL.replaceAll("\\W", "") : id;
    }

    private boolean register(String addr) {
        try {
            String[] hp = HubClient.split(addr);
            String token = token();
            JSONObject body = new JSONObject()
                .put("id", deviceId()).put("name", Build.MODEL)
                .put("model", Build.MANUFACTURER + " " + Build.MODEL)
                .put("watch", watching()).put("apps", launchable());
            String path = token.isEmpty() ? "" : "?token=" + Uri.encode(token);
            String reply = request("POST", "http://" + hp[0] + ":" + hp[1] + "/tv/register" + path,
                body.toString());
            boolean ok = reply != null && new JSONObject(reply).optBoolean("ok");
            if (ok) hubs.confirmed(addr);
            setStatus(ok ? "conectado a " + addr : "el hub rechazó el registro (falta el token)");
            return ok;
        } catch (Exception e) {
            Log.w(TAG, "registro contra " + addr + " falló", e);
            return false;
        }
    }

    /** True when we should re-poll right away; false when the hub looks gone. */
    private boolean poll(String addr) {
        String[] hp = HubClient.split(addr);
        String token = token();
        try {
            String path = "/tv/poll?id=" + Uri.encode(deviceId()) + "&wait=45"
                + (token.isEmpty() ? "" : "&token=" + Uri.encode(token));
            String reply = request("GET", "http://" + hp[0] + ":" + hp[1] + path, null);
            setStatus("conectado a " + addr + (watching() ? "" : " · kiosk soltado"));
            if (reply == null) return true;   // 204, nothing to do
            JSONObject cmd = new JSONObject(reply).optJSONObject("cmd");
            if (cmd != null) apply(cmd);
            return true;
        } catch (Exception e) {
            Log.w(TAG, "poll falló", e);
            return false;
        }
    }

    /**
     * The canvas got to the end of a playlist item and wants the following one. Off the main thread,
     * and a hub that does not answer simply keeps the current item on screen — the item it re-opens is
     * still a loop item, so it will ask again when it finishes and the chain resumes by itself.
     */
    private void fetchNext() {
        new Thread(() -> {
            String addr = hubs.current();
            if (addr == null) addr = hubs.await(6000);
            if (addr == null) { main.post(() -> bringBack(lastCmd)); return; }
            String[] hp = HubClient.split(addr);
            String token = token();
            String path = "/tv/next?id=" + Uri.encode(deviceId())
                + (token.isEmpty() ? "" : "&token=" + Uri.encode(token));
            for (int i = 0; i < 3; i++) {
                try {
                    String reply = request("GET", "http://" + hp[0] + ":" + hp[1] + path, null);
                    if (reply == null) return;   // 204: the loop was stopped while this one played
                    JSONObject cmd = new JSONObject(reply).optJSONObject("cmd");
                    if (cmd != null) { main.post(() -> { try { apply(cmd); } catch (Exception ignored) { } }); return; }
                    return;
                } catch (Exception e) {
                    Log.w(TAG, "el siguiente del bucle no llegó", e);
                    sleep(1500);
                }
            }
            main.post(() -> bringBack(lastCmd));
        }, "kiosk-next").start();
    }

    private void apply(JSONObject cmd) throws Exception {
        String action = cmd.optString(ACTION);
        if (SCAN.equals(action)) { apps = null; return; }   // the loop re-registers straight away
        if (NEXT.equals(action)) { fetchNext(); return; }
        if (OPEN.equals(action)) { openApp(cmd.optString("pkg")); return; }
        if (STOP.equals(action) || WATCH.equals(action)) {
            boolean arming = WATCH.equals(action);
            prefs().edit().putBoolean("watch", arming).apply();
            if (arming) {
                // Re-arming has to paint too: the watchdog only reacts to a screen that was left, and a
                // service that just started has never had one.
                if (!ShowActivity.alive()) bringBack(lastCmd);
                setStatus("kiosk rearmado");
            } else {
                paint(new JSONObject().put(ACTION, EXIT));
                setStatus("kiosk soltado: ya no se rearma");
            }
            return;
        }
        if (CLEAR.equals(action) && !ShowActivity.alive()) return;   // nothing painted, nothing to clear
        if (!action.equals("show")) paint(cmd);
        else {
            lastCmd = cmd.toString();
            paint(cmd);
        }
    }

    /** Live commands go to the open canvas; otherwise the canvas is started with them. */
    private void paint(JSONObject cmd) {
        if (ShowActivity.alive()) {
            sendBroadcast(new Intent(ACTION_CMD).setPackage(getPackageName())
                .putExtra(CMD_EXTRA, cmd.toString()));
            return;
        }
        bringBack(cmd.optString("url").isEmpty() ? lastCmd : cmd.toString());
    }

    /**
     * Apps the remote could open, KioskCast included. Cached: walking a hundred packages is not free on
     * a 918 MB panel, and a "scan" from the portal drops it.
     */
    private JSONArray launchable() {
        JSONArray cached = apps;
        if (cached != null) return cached;
        PackageManager pm = getPackageManager();
        java.util.List<JSONObject> found = new java.util.ArrayList<>();
        java.util.HashSet<String> seen = new java.util.HashSet<>();
        for (String cat : new String[] { Intent.CATEGORY_LEANBACK_LAUNCHER, Intent.CATEGORY_LAUNCHER }) {
            for (ResolveInfo ri : pm.queryIntentActivities(
                new Intent(Intent.ACTION_MAIN).addCategory(cat), 0)) {
                String pkg = ri.activityInfo.packageName;
                if (!seen.add(pkg)) continue;
                try {
                    found.add(new JSONObject().put("pkg", pkg).put("name",
                        String.valueOf(pm.getApplicationLabel(ri.activityInfo.applicationInfo))));
                } catch (Exception e) { }
            }
        }
        found.sort((a, b) -> a.optString("name").compareToIgnoreCase(b.optString("name")));
        JSONArray out = new JSONArray();
        for (JSONObject o : found) out.put(o);
        apps = out;
        return out;
    }

    private Intent launchOf(String pkg) {
        PackageManager pm = getPackageManager();
        for (String cat : new String[] { Intent.CATEGORY_LEANBACK_LAUNCHER, Intent.CATEGORY_LAUNCHER }) {
            List<ResolveInfo> hits = pm.queryIntentActivities(
                new Intent(Intent.ACTION_MAIN).addCategory(cat).setPackage(pkg), 0);
            if (!hits.isEmpty()) {
                return new Intent(Intent.ACTION_MAIN).addCategory(cat)
                    .setComponent(new ComponentName(pkg, hits.get(0).activityInfo.name))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            }
        }
        return null;
    }

    /**
     * Opening someone else's app stands the watchdog down first — otherwise it would snatch the screen
     * back four seconds later and the control would look broken. "KioskCast" re-arms instead.
     */
    private void openApp(String pkg) {
        if (pkg.isEmpty()) return;
        if (getPackageName().equals(pkg)) {
            prefs().edit().putBoolean("watch", true).apply();
            bringBack(lastCmd);
            setStatus("kiosk rearmado");
            return;
        }
        prefs().edit().putBoolean("watch", false).apply();
        Intent launch = launchOf(pkg);
        if (launch == null) { setStatus("no sé abrir " + pkg); return; }
        try {
            startActivity(launch);
            setStatus("abriendo " + pkg + " · kiosco soltado");
        } catch (Exception e) {
            Log.w(TAG, "no se pudo abrir " + pkg, e);
            setStatus("no se pudo abrir " + pkg);
        }
    }

    private void bringBack(String cmdJson) {
        Intent show = new Intent(this, ShowActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP
                | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
        if (cmdJson != null) show.putExtra(CMD_EXTRA, cmdJson);
        try {
            startActivity(show);
        } catch (Exception e) {
            Log.w(TAG, "no se pudo reabrir el kiosk", e);
        }
    }

    /** Body as text, or null for 204. Anything else throws. */
    private String request(String method, String url, String body) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setRequestMethod(method);
        c.setConnectTimeout(8000);
        // A poll stays open for 45 s on purpose; keep the read window wider.
        c.setReadTimeout(70000);
        c.setRequestProperty("Accept", "application/json");
        if (body != null) {
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            try (OutputStream out = c.getOutputStream()) { out.write(body.getBytes(UTF8)); }
        }
        int code = c.getResponseCode();
        InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
        String text = in == null ? null : read(in);
        c.disconnect();
        if (code == 204) return null;
        if (code >= 400) throw new java.io.IOException("HTTP " + code + " " + text);
        return text;
    }

    private static String read(InputStream in) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        in.close();
        return new String(out.toByteArray(), UTF8);
    }

    private static void sleep(long ms) {
        try { Thread.sleep(ms); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
    }

    private void setStatus(String s) {
        prefs().edit().putString("status", s).apply();
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        nm.notify(NOTIFICATION, build("KioskCast", s));
    }

    private Notification build(String title, String text) {
        Intent open = new Intent(this, StatusActivity.class);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CHANNEL)
            .setContentTitle(title)
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
            .setContentIntent(pi)
            .setOngoing(true)
            .build();
    }

    @Override
    public void onDestroy() {
        running = false;
        main.removeCallbacks(watchdog);
        if (worker != null) worker.interrupt();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;   // the status screen reads the shared state instead of binding
    }

    static String stateOf(Context ctx) {
        return ctx.getSharedPreferences("kiosk", Context.MODE_PRIVATE).getString("status", "sin iniciar");
    }
}
