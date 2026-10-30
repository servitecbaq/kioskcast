import { prisma } from '@kioskcast/db';

/**
 * Lo que ve la consola en vivo. El estado no se guarda: se deriva del último latido, igual que en el
 * hub. Un hub empuja cada 15 s y mantiene abierta una consulta de comandos, así que un minuto sin
 * señales es «desconectado» sin margen para dudas.
 */

export const ONLINE_MS = 60_000;

/** Lo que el hub manda de cada TV y la nube no necesita interpretar. */
interface Stored {
  model?: string | null;
  ip?: string | null;
  watch?: boolean | null;
  loop?: { count: number; dwell: number } | null;
  apps?: string[] | null;
}

export interface ScreenView {
  id: string;
  name: string;
  online: boolean;
  mode: string | null;
  lastSeenAt: Date | null;
  hub: { id: string; name: string; online: boolean } | null;
  model: string | null;
  ip: string | null;
  watch: boolean | null;
  loop: { count: number; dwell: number } | null;
  apps: string[] | null;
}

const fresh = (at: Date | null, now: number): boolean => at !== null && now - at.getTime() < ONLINE_MS;

export async function listScreens(orgId: string): Promise<ScreenView[]> {
  const rows = await prisma.screen.findMany({
    where: { orgId },
    select: {
      id: true,
      name: true,
      mode: true,
      lastSeenAt: true,
      lastState: true,
      hub: { select: { id: true, name: true, lastSeenAt: true } },
    },
    orderBy: { name: 'asc' },
  });

  const now = Date.now();
  return rows.map((row) => {
    const state = (row.lastState ?? {}) as Stored;
    return {
      id: row.id,
      name: row.name,
      online: fresh(row.lastSeenAt, now),
      mode: row.mode,
      lastSeenAt: row.lastSeenAt,
      hub: row.hub
        ? { id: row.hub.id, name: row.hub.name, online: fresh(row.hub.lastSeenAt, now) }
        : null,
      model: state.model ?? null,
      ip: state.ip ?? null,
      watch: state.watch ?? null,
      loop: state.loop ?? null,
      apps: state.apps ?? null,
    };
  });
}

export interface HubView {
  id: string;
  name: string;
  online: boolean;
  lastSeenAt: Date | null;
  createdAt: Date;
  screens: number;
}

export function hubViews(
  rows: { id: string; name: string; lastSeenAt: Date | null; createdAt: Date; _count: { screens: number } }[],
  now = Date.now(),
): HubView[] {
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    online: fresh(row.lastSeenAt, now),
    lastSeenAt: row.lastSeenAt,
    createdAt: row.createdAt,
    screens: row._count.screens,
  }));
}

/* -------------------------------------------------------------------------------------------- */
/* Bus de la consola: una sala por organización, en memoria del proceso.                          */
/* -------------------------------------------------------------------------------------------- */

export type Listener = (event: string, data: unknown) => void;

const rooms = new Map<string, Set<Listener>>();

export function subscribe(orgId: string, listener: Listener): () => void {
  const room = rooms.get(orgId) ?? new Set<Listener>();
  room.add(listener);
  rooms.set(orgId, room);
  return () => {
    room.delete(listener);
    if (room.size === 0) rooms.delete(orgId);
  };
}

export function publish(orgId: string, event: string, data: unknown): void {
  for (const listener of rooms.get(orgId) ?? []) listener(event, data);
}

/** Vuelve a leer las pantallas y se las manda a quien tenga la consola abierta. */
export async function broadcastScreens(orgId: string): Promise<void> {
  if (!rooms.has(orgId)) return;
  try {
    publish(orgId, 'screens', await listScreens(orgId));
  } catch (error) {
    // Una consola que no recibe esta foto se pone al día con la siguiente; el hub no se enteró.
    console.error('no se pudo difundir el estado de las pantallas:', error);
  }
}

export function resetLive(): void {
  rooms.clear();
}
