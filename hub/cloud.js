/**
 * Enlace con la nube. Sin `KIOSKCAST_CLOUD_URL` y `KIOSKCAST_CLOUD_TOKEN` este módulo no hace nada:
 * el hub sigue siendo un kiosco de LAN, como hasta ahora.
 *
 * Dos tareas, en paralelo y con reintento propio:
 *   · empujar cada 15 s lo que el hub ve (los TVs, su estado, su lista montada);
 *   · mantener abierta una consulta larga de comandos y acusar cada uno.
 *
 * Si la nube no responde, el hub no deja de servir a los televisores: espera y vuelve. Las órdenes
 * viven en memoria y con caducidad; un comando de hace una hora no se ejecuta al reconectar.
 */

const PUSH_MS = 15_000;
const WAIT_S = 25;
const BACKOFF_MAX_MS = 30_000;

/**
 * @param {object} options
 * @param {string} options.url          base de la API (p. ej. https://api.kioskcast.app)
 * @param {string} options.token        token del hub, tal cual lo dio la consola
 * @param {() => object[]} options.snapshot  lo que hay que contar de los TVs
 * @param {(id: string, action: string) => boolean} options.command  aplica una orden; false si ese TV ya no existe
 */
export function startCloud({ url, token, snapshot, command }) {
  const configured = Boolean(url && token);
  if (!configured) return { configured, stop() {} };

  const base = url.replace(/\/+$/, '');
  const auth = { authorization: `Bearer ${token}` };
  const json = { ...auth, 'content-type': 'application/json' };

  let stopped = false;
  let online = null; // null = aún sin veredicto; evita repetir el mismo aviso cada 15 s
  let backoff = 1000;
  let pushTimer = null;

  function mark(ok, detail) {
    if (stopped || online === ok) return;
    online = ok;
    if (ok) console.log('nube: enlazada con', base);
    else console.warn(`nube: sin enlace (${detail}); reintentando`);
  }

  async function pushState() {
    if (stopped) return;
    try {
      const res = await fetch(`${base}/api/edge/state`, {
        method: 'POST',
        headers: json,
        body: JSON.stringify({ screens: snapshot() }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(trailer(res.status, await res.text().catch(() => '')));
      mark(true);
    } catch (e) {
      mark(false, e.message);
    }
    if (!stopped) pushTimer = setTimeout(pushState, PUSH_MS);
  }

  async function ack(id, ok, error) {
    try {
      await fetch(`${base}/api/edge/ack`, {
        method: 'POST',
        headers: json,
        body: JSON.stringify({ id, ok, ...(error ? { error } : {}) }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (e) {
      // La consola lo dará por perdido a los 15 s; el hub ya hizo lo suyo.
    }
  }

  async function run(cmd) {
    let ok = false;
    let error;
    try {
      ok = command(cmd.screenId, cmd.action) === true;
      if (!ok) error = 'ese TV ya no está registrado en el hub';
    } catch (e) {
      error = String((e && e.message) || e).slice(0, 200);
    }
    await ack(cmd.id, ok, error);
    console.log(`nube: ${cmd.action} → ${cmd.screenId}: ${ok ? 'aplicado' : error}`);
    // El estado cambia con el comando: que la consola lo vea ya, no en el siguiente empujón.
    if (ok) pushState();
  }

  async function listen() {
    while (!stopped) {
      try {
        const res = await fetch(`${base}/api/edge/commands?wait=${WAIT_S}`, {
          headers: auth,
          signal: AbortSignal.timeout((WAIT_S + 10) * 1000),
        });
        if (res.status === 401) throw new Error('token del hub rechazado');
        if (!res.ok) throw new Error(trailer(res.status, await res.text().catch(() => '')));
        mark(true);
        backoff = 1000;
        const body = await res.json().catch(() => ({}));
        if (body && body.command) await run(body.command);
      } catch (e) {
        mark(false, e.message);
        await pause(backoff);
        backoff = Math.min(backoff * 2, BACKOFF_MAX_MS);
      }
    }
  }

  function pause(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  pushState();
  listen();

  return {
    configured,
    stop() {
      stopped = true;
      if (pushTimer) clearTimeout(pushTimer);
    },
  };
}

function trailer(status, body) {
  const text = String(body || '').trim();
  return text ? `${status} ${text.slice(0, 120)}` : `HTTP ${status}`;
}
