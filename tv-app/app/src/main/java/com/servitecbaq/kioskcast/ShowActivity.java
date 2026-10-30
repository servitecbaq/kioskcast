package com.servitecbaq.kioskcast;

import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Point;
import android.media.AudioManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.util.TypedValue;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.ImageView;
import android.widget.TextView;
import android.widget.VideoView;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * The kiosk screen. Leaving it is not something the remote decides: when another app comes to the front,
 * the service brings this back a few seconds later, until the owner releases it from the hub or
 * force-stops the app in Settings.
 *
 * Images are decoded straight down to the panel instead of at full size — 918 MB of RAM and a phone photo
 * asking for 40 MB of bitmap do not mix.
 */
public class ShowActivity extends Activity {
    private static final String TAG = "KioskCast/show";
    private static final int MAX_BYTES = 64 * 1024 * 1024;

    private static volatile boolean shown;
    private static volatile boolean foreground;
    private static volatile long leftAt;

    static boolean alive() { return shown; }
    /** Without this the watchdog relaunches the canvas every tick while it is already on screen. */
    static boolean visible() { return foreground; }

    /** When the screen last went away, so the watchdog knows it is not a quick app switch. */
    static long leftAt() { return leftAt; }

    private final Handler main = new Handler(Looper.getMainLooper());
    private ImageView image;
    private VideoView video;
    private TextView caption;
    private AudioManager audio;
    private Thread loader;
    private boolean audioFocus;
    private volatile boolean looping;
    private int dwell = 8;

    private final Runnable next = this::askNext;

    private final BroadcastReceiver command = new BroadcastReceiver() {
        @Override public void onReceive(Context ctx, Intent intent) {
            String raw = intent.getStringExtra(KioskService.CMD_EXTRA);
            try {
                handleCmd(raw == null ? new JSONObject().put(KioskService.ACTION, KioskService.CLEAR)
                    : new JSONObject(raw));
            } catch (Exception e) {
                Log.w(TAG, "comando inválido", e);
            }
        }
    };

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        setContentView(R.layout.show);
        image = findViewById(R.id.image);
        video = findViewById(R.id.video);
        caption = findViewById(R.id.caption);
        caption.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        audio = (AudioManager) getSystemService(Context.AUDIO_SERVICE);

        IntentFilter f = new IntentFilter(KioskService.ACTION_CMD);
        if (android.os.Build.VERSION.SDK_INT >= 33) registerReceiver(command, f, Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(command, f);
        shown = true;
        handle(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handle(intent);
    }

    @Override
    protected void onResume() {
        super.onResume();
        foreground = true;
    }

    @Override
    protected void onStop() {
        foreground = false;
        leftAt = SystemClock.uptimeMillis();
        super.onStop();
    }

    private void handle(Intent intent) {
        String raw = intent == null ? null : intent.getStringExtra(KioskService.CMD_EXTRA);
        if (raw == null) { waiting(); return; }
        try {
            handleCmd(new JSONObject(raw));
        } catch (Exception e) {
            Log.w(TAG, "comando inválido", e);
        }
    }

    private void handleCmd(JSONObject cmd) throws Exception {
        String action = cmd.optString(KioskService.ACTION);
        // Releasing the kiosk hands the TV back to the launcher, not to our own status screen.
        if (KioskService.EXIT.equals(action)) { finishAndRemoveTask(); return; }
        if (KioskService.CLEAR.equals(action)) { blank(); return; }
        if (KioskService.PAUSE.equals(action)) { if (video.isPlaying()) video.pause(); return; }
        if (KioskService.PLAY.equals(action)) { video.start(); return; }
        String url = cmd.optString("url");
        if (url.isEmpty()) { waiting(); return; }
        // A playlist item ends on purpose so the hub can hand over the next one.
        main.removeCallbacks(next);
        looping = cmd.optBoolean("loop");
        dwell = cmd.optInt("dwell", dwell);
        String name = cmd.optString("name");
        if ("image".equals(cmd.optString("kind"))) showImage(url, name);
        else showVideo(url, name);
    }

    /**
     * Asking the hub for the following piece. The flag goes down first: if the hub does not answer, the
     * item that comes back is the same one and the next finish will ask again instead of spinning here.
     */
    private void askNext() {
        if (!looping) return;
        looping = false;
        startService(new Intent(this, KioskService.class)
            .putExtra(KioskService.ACTION, KioskService.NEXT));
    }

    /** What the owner sees while the hub has not sent anything yet. */
    private void waiting() {
        blank();
        caption.setText(R.string.waiting);
    }

    private void showVideo(String url, String name) {
        stopLoader();
        image.setVisibility(View.GONE);
        image.setImageBitmap(null);
        video.setVisibility(View.VISIBLE);
        video.setOnPreparedListener(mp -> {
            mp.setLooping(!looping);
            requestAudio();
            video.start();
        });
        // No caption over the picture: the kiosk shows the content, not the file it came from.
        video.setOnCompletionListener(mp -> main.postDelayed(next, 600));
        video.setOnErrorListener((mp, what, extra) -> { say("El TV no pudo reproducir " + name); return true; });
        video.setVideoPath(url);
    }

    private void showImage(String url, String name) {
        stopLoader();
        video.setVisibility(View.GONE);
        video.pause();
        final int[] panel = panel();
        loader = new Thread(() -> {
            File tmp = new File(getCacheDir(), "kiosk-" + System.currentTimeMillis());
            try {
                download(url, tmp);
                Bitmap bmp = decodeDownscaled(tmp, panel[0], panel[1]);
                main.post(() -> {
                    image.setVisibility(View.VISIBLE);
                    image.setImageBitmap(bmp);
                    if (looping) main.postDelayed(next, dwell * 1000L);
                });
            } catch (Exception e) {
                Log.w(TAG, "no se pudo mostrar la imagen", e);
                main.post(() -> say("No se pudo cargar " + name));
            } finally {
                tmp.delete();
            }
        }, "kiosk-load");
        loader.start();
    }

    private int[] panel() {
        Point p = new Point();
        getWindowManager().getDefaultDisplay().getRealSize(p);
        return new int[] { Math.max(p.x, 1), Math.max(p.y, 1) };
    }

    /** Halves the decode resolution until the bitmap fits the panel; keeps the cost under ~8 MB. */
    private Bitmap decodeDownscaled(File file, int maxW, int maxH) {
        String path = file.getAbsolutePath();
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(path, bounds);
        int sample = 1;
        while (bounds.outWidth / (sample * 2L) >= maxW || bounds.outHeight / (sample * 2L) >= maxH) sample *= 2;
        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inSampleSize = sample;
        Bitmap bmp = BitmapFactory.decodeFile(path, opts);
        if (bmp == null) throw new IllegalStateException("decodificación fallida");
        return bmp;
    }

    private void download(String url, File into) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(10000);
        c.setReadTimeout(60000);
        int code = c.getResponseCode();
        if (code < 200 || code >= 300) throw new IllegalStateException("HTTP " + code);
        if (c.getContentLengthLong() > MAX_BYTES) throw new IllegalStateException("archivo demasiado grande");
        try (InputStream in = c.getInputStream(); FileOutputStream out = new FileOutputStream(into)) {
            byte[] buf = new byte[64 * 1024];
            long total = 0;
            int n;
            while ((n = in.read(buf)) > 0) {
                total += n;
                if (total > MAX_BYTES) throw new IllegalStateException("archivo demasiado grande");
                out.write(buf, 0, n);
            }
        } finally {
            c.disconnect();
        }
        if (into.length() == 0) throw new IllegalStateException("respuesta vacía");
    }

    private void blank() {
        stopLoader();
        main.removeCallbacks(next);
        looping = false;
        video.setVisibility(View.GONE);
        video.pause();
        image.setVisibility(View.GONE);
        image.setImageBitmap(null);
        caption.setText("");
    }

    private void requestAudio() {
        if (audioFocus) return;
        audioFocus = audio.requestAudioFocus(null, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN)
            == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
    }

    private void say(String text) {
        main.post(() -> {
            video.setVisibility(View.GONE);
            image.setVisibility(View.GONE);
            caption.setText(text);
        });
    }

    private void stopLoader() {
        if (loader != null) {
            loader.interrupt();
            loader = null;
        }
    }

    /**
     * The remote is a viewer, not an operator: play, pause, seek and every menu key are swallowed so
     * nobody can stall or jump through what the kiosk is showing. BACK is the one thing it keeps, and
     * it lets go of the kiosk for real — watchdog off, back to the launcher — rather than hiding the
     * screen and having it snap back four seconds later.
     */
    @Override
    public boolean onKeyDown(int keyCode, KeyEvent ev) {
        if (keyCode == KeyEvent.KEYCODE_BACK) {
            startService(new Intent(this, KioskService.class).putExtra(KioskService.ACTION, KioskService.STOP));
            return true;
        }
        // Sound is not the timeline: the volume wheel keeps working like everywhere else.
        if (isVolume(keyCode)) return super.onKeyDown(keyCode, ev);
        return true;
    }

    @Override
    public boolean onKeyLongPress(int keyCode, KeyEvent ev) {
        return true;
    }

    @Override
    public boolean onKeyUp(int keyCode, KeyEvent ev) {
        return isVolume(keyCode) ? super.onKeyUp(keyCode, ev) : true;
    }

    private static boolean isVolume(int keyCode) {
        return keyCode == KeyEvent.KEYCODE_VOLUME_UP || keyCode == KeyEvent.KEYCODE_VOLUME_DOWN
            || keyCode == KeyEvent.KEYCODE_VOLUME_MUTE;
    }

    @Override
    protected void onDestroy() {
        shown = false;
        stopLoader();
        main.removeCallbacks(next);
        if (audioFocus) audio.abandonAudioFocus(null);
        try { unregisterReceiver(command); } catch (Exception ignored) { }
        super.onDestroy();
    }
}
