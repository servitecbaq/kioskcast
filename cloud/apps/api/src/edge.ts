import { randomUUID } from 'node:crypto';

/**
 * Puente de comandos entre la consola y el hub. Vive en memoria a propósito: un comando dura lo que
 * tarda un TV en recibirlo, y si la nube se reinicia el usuario vuelve a pulsar el botón. Guardar la
 * cola en disco obligaría a decidir qué hacer con un comando de hace una hora.
 */

export interface EdgeCommand {
  id: string;
  screenId: string;
  action: string;
}

interface Poller {
  resolve: (command: EdgeCommand | null) => void;
  timer: NodeJS.Timeout;
}

interface Started {
  resolve: (result: { ok: boolean; error?: string }) => void;
  timer: NodeJS.Timeout;
}

const pollers = new Map<string, Poller>();
const queues = new Map<string, EdgeCommand[]>();
const started = new Map<string, Started>();

/** Un hub no puede acumular comandos sin fin si dejó de responder. */
const MAX_QUEUE = 50;

function deliver(hubId: string, command: EdgeCommand): boolean {
  const poller = pollers.get(hubId);
  if (!poller) return false;
  pollers.delete(hubId);
  clearTimeout(poller.timer);
  poller.resolve(command);
  return true;
}

/**
 * Encola un comando y espera el acuse. Devuelve `queued: false` cuando el hub no tiene una consulta
 * abierta: el llamador decide si eso es un error (la consola lo trata como «hub sin conexión»).
 */
export function dispatch(
  hubId: string,
  screenId: string,
  action: string,
  timeoutMs: number,
): { id: string; queued: boolean; result: Promise<{ ok: boolean; error?: string }> } {
  const id = `cmd_${randomUUID()}`;
  const result = new Promise<{ ok: boolean; error?: string }>((resolve) => {
    const timer = setTimeout(() => {
      started.delete(id);
      resolve({ ok: false, error: 'el hub no acusó el comando a tiempo' });
    }, timeoutMs);
    started.set(id, { resolve, timer });
  });

  const command: EdgeCommand = { id, screenId, action };
  if (deliver(hubId, command)) return { id, queued: true, result };

  const queue = queues.get(hubId) ?? [];
  if (queue.length >= MAX_QUEUE) {
    clearTimeout(started.get(id)?.timer);
    started.delete(id);
    return { id, queued: false, result: Promise.resolve({ ok: false, error: 'demasiados comandos sin responder' }) };
  }
  queue.push(command);
  queues.set(hubId, queue);
  return { id, queued: false, result };
}

/** La consulta del hub: entrega al instante lo que haya en cola o espera hasta `waitMs`. */
export function poll(hubId: string, waitMs: number): Promise<EdgeCommand | null> {
  const queue = queues.get(hubId);
  const next = queue?.shift();
  if (queue && queue.length === 0) queues.delete(hubId);
  if (next) return Promise.resolve(next);

  // Un hub no abre dos consultas a la vez; si pasara, la vieja se cierra con «nada» en vez de colgarse.
  const previous = pollers.get(hubId);
  if (previous) {
    clearTimeout(previous.timer);
    previous.resolve(null);
  }

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pollers.delete(hubId);
      resolve(null);
    }, waitMs);
    pollers.set(hubId, { resolve, timer });
  });
}

export function acknowledge(id: string, ok: boolean, error?: string): boolean {
  const entry = started.get(id);
  if (!entry) return false;
  clearTimeout(entry.timer);
  started.delete(id);
  entry.resolve(ok ? { ok } : { ok, error: error ?? 'el hub no pudo con el televisor' });
  return true;
}

/** Al cerrar el proceso no hay que dejar temporizadores vivos. */
export function reset(): void {
  for (const poller of pollers.values()) {
    clearTimeout(poller.timer);
    poller.resolve(null);
  }
  for (const entry of started.values()) clearTimeout(entry.timer);
  pollers.clear();
  queues.clear();
  started.clear();
}
