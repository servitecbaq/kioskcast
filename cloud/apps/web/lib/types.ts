export interface HubRef {
  id: string;
  name: string;
  online: boolean;
}

/** Lo que la API manda en JSON: las fechas llegan como texto ISO. */
export interface ScreenView {
  id: string;
  name: string;
  online: boolean;
  mode: string | null;
  lastSeenAt: string | null;
  hub: HubRef | null;
  model: string | null;
  ip: string | null;
  watch: boolean | null;
  loop: { count: number; dwell: number } | null;
  apps: string[] | null;
}

export interface HubView {
  id: string;
  name: string;
  online: boolean;
  lastSeenAt: string | null;
  createdAt: string;
  screens: number;
}
