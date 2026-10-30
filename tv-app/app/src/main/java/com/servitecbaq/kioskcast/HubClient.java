package com.servitecbaq.kioskcast;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import java.net.InetAddress;

/**
 * Finds the hub by mDNS and remembers the last address that worked, so a TV that boots before the PC
 * still gets somewhere to dial. A hub can also be pinned by hand with
 * {@code adb shell am start -n com.servitecbaq.kioskcast/.StatusActivity --es host 192.168.40.87}.
 */
public final class HubClient {
    private static final String TAG = "KioskCast/hub";
    static final String SERVICE_TYPE = "_kioskcast._tcp.";
    static final int DEFAULT_PORT = 8420;

    private static final int RESOLVES = 4;

    /** A pin nobody has answered for this long belongs to a network this TV already left. */
    private static final long PIN_TRUST_MS = 60_000;

    private final NsdManager nsd;
    private final SharedPreferences prefs;
    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile String pinned;
    private volatile boolean browsing;
    private volatile NsdManager.DiscoveryListener listener;

    /**
     * NsdManager rejects a listener that is already resolving, so every service found needs its own.
     * The resolve also fails on this box with SERVICE_MISSING when it races the announcement, so it is
     * retried a couple of times instead of waiting for the next browse.
     */
    private NsdManager.ResolveListener newResolve(int attempt) {
        final int tries = attempt;
        return new NsdManager.ResolveListener() {
            @Override public void onResolveFailed(NsdServiceInfo info, int code) {
                if (tries >= RESOLVES) { Log.w(TAG, "resolve fallido " + code); return; }
                Log.i(TAG, "reintento el resolve (" + code + ")");
                main.postDelayed(() -> {
                    try { nsd.resolveService(info, newResolve(tries + 1)); }
                    catch (Exception e) { Log.w(TAG, "resolve lanzó", e); }
                }, 1500L * tries);
            }
            @Override public void onServiceResolved(NsdServiceInfo info) { remember(hostOf(info) + ":" + info.getPort()); }
        };
    }

    public HubClient(Context ctx) {
        prefs = ctx.getSharedPreferences("kiosk", Context.MODE_PRIVATE);
        nsd = (NsdManager) ctx.getSystemService(Context.NSD_SERVICE);
    }

    /**
     * A hand-set address wins over mDNS while it answers; see {@link #current()}. It deliberately does
     * not touch {@code seen}: overwriting what mDNS reported would leave the TV with nothing to fall
     * back to the moment this address stops answering.
     */
    public void pin(String host, int port) {
        pinned = (host == null || host.isEmpty()) ? null : host + ":" + port;
        if (pinned == null) {
            prefs.edit().remove("pin").remove("pinOk").apply();
            return;
        }
        prefs.edit().putString("pin", pinned).putLong("pinOk", System.currentTimeMillis()).apply();
        Log.i(TAG, "hub fijado a mano en " + pinned);
    }

    public void forget() {
        pinned = null;
        prefs.edit().remove("pin").remove("pinOk").remove("seen").apply();
    }

    public synchronized void startBrowse() {
        if (browsing) return;
        browsing = true;
        final NsdManager.DiscoveryListener[] holder = new NsdManager.DiscoveryListener[1];
        holder[0] = new NsdManager.DiscoveryListener() {
            @Override public void onStartDiscoveryFailed(String t, int c) { Log.w(TAG, "browse fallido " + c); browsing = false; }
            @Override public void onStopDiscoveryFailed(String t, int c) { }
            @Override public void onDiscoveryStarted(String t) { Log.i(TAG, "buscando hubs"); }
            @Override public void onDiscoveryStopped(String t) { if (listener == holder[0]) { browsing = false; listener = null; } }
            @Override public void onServiceFound(NsdServiceInfo info) {
                try { nsd.resolveService(info, newResolve(1)); }
                catch (Exception e) { Log.w(TAG, "resolve lanzó", e); }
            }
            @Override public void onServiceLost(NsdServiceInfo info) { }
        };
        listener = holder[0];
        try {
            nsd.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener);
        } catch (Exception e) {
            browsing = false;
            listener = null;
            Log.w(TAG, "no se pudo iniciar el browse mDNS", e);
        }
    }

    /**
     * mDNS keeps a dead registration on this box: a hub that restarts is never announced again to a
     * client that is already browsing. The browse is torn down and started fresh — but only now and
     * then, because a brand-new browse answers SERVICE_MISSING until its cache has matured.
     */
    public synchronized void rebrowse() {
        try { if (browsing && listener != null) nsd.stopServiceDiscovery(listener); }
        catch (Exception e) { browsing = false; listener = null; Log.w(TAG, "no se pudo detener el browse", e); }
    }

    private static String hostOf(NsdServiceInfo info) {
        InetAddress a = info.getHost();
        return a != null ? a.getHostAddress() : "";
    }

    private void remember(String addr) {
        if (addr.startsWith(":")) return;
        if (!addr.equals(prefs.getString("seen", ""))) Log.i(TAG, "hub visto en " + addr);
        prefs.edit().putString("seen", addr).apply();
    }

    /**
     * An address we actually exchanged traffic with. mDNS wedges on this TV, so what worked last is
     * worth more than whatever the discovery daemon is willing to answer next.
     */
    public void confirmed(String addr) {
        remember(addr);
        if (addr.equals(pinAddress())) prefs.edit().putLong("pinOk", System.currentTimeMillis()).apply();
    }

    private String pinAddress() {
        return pinned != null ? pinned : prefs.getString("pin", null);
    }

    /**
     * Address to dial. A pin keeps priority only while the hub behind it answers: a TV carried to
     * another network would otherwise spend its life dialling the hub it was pinned to on the old one,
     * ignoring the one mDNS is reporting in front of it.
     */
    public String current() {
        String pin = pinAddress();
        String seen = prefs.getString("seen", null);
        if (pin == null) return seen;
        long since = prefs.getLong("pinOk", 0L);
        boolean answering = since != 0L && System.currentTimeMillis() - since < PIN_TRUST_MS;
        return (answering || seen == null) ? pin : seen;
    }

    /** Wait for mDNS to surface a hub, keeping whatever we already know. Null after the timeout. */
    public String await(long timeoutMs) {
        startBrowse();
        long deadline = System.currentTimeMillis() + timeoutMs;
        while (System.currentTimeMillis() < deadline) {
            String a = current();
            if (a != null) return a;
            try { Thread.sleep(200); } catch (InterruptedException e) { return null; }
        }
        return current();
    }

    /** Splits {@code host:port}, defaulting the port when a bare address was typed in. */
    static String[] split(String addr) {
        int i = addr.lastIndexOf(':');
        if (i > 0) {
            int port = DEFAULT_PORT;
            try { port = Integer.parseInt(addr.substring(i + 1)); }
            catch (NumberFormatException ignored) { }
            return new String[] { addr.substring(0, i), String.valueOf(port) };
        }
        return new String[] { addr, String.valueOf(DEFAULT_PORT) };
    }
}
