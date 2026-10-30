'use client';

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import type { ScreenView } from '@/lib/types';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8787';

type Tone = 'ok' | 'bad';

interface IconProps {
  children: ReactNode;
}

function Icon({ children }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-4 w-4"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

const ACTIONS = [
  { id: 'pause', label: 'Pausar', icon: <><path d="M9 5v14M15 5v14" /></> },
  { id: 'play', label: 'Seguir', icon: <><path d="M7 4.5v15l12-7.5z" /></> },
  { id: 'stop', label: 'Parar', icon: <><rect x="6" y="6" width="12" height="12" rx="1.5" /></> },
  { id: 'watch', label: 'Rearmar kiosco', icon: <><path d="M12 3l7 3v5c0 4.2-2.9 7.7-7 9-4.1-1.3-7-4.8-7-9V6z" /><path d="M9 12l2 2 4-4" /></> },
  { id: 'scan', label: 'Buscar el hub otra vez', icon: <><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></> },
] as const;

function TvIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M9 20h6M12 16v4" />
    </svg>
  );
}

function Dot({ online }: { online: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-block h-2 w-2 shrink-0 rounded-full ${online ? 'bg-ok' : 'bg-dim'}`}
    />
  );
}

export function LiveScreens({ initial }: { initial: ScreenView[] }) {
  const [screens, setScreens] = useState<ScreenView[]>(initial);
  const [live, setLive] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ tone: Tone; text: string } | null>(null);

  useEffect(() => {
    const source = new EventSource(`${API}/api/events`, { withCredentials: true });
    source.onopen = () => setLive(true);
    source.onerror = () => setLive(false);
    source.addEventListener('screens', (event) => {
      try {
        setScreens(JSON.parse((event as MessageEvent).data) as ScreenView[]);
      } catch {
        // Una foto incompleta se descarta: la siguiente llega en segundos.
      }
    });
    return () => source.close();
  }, []);

  async function send(screen: ScreenView, action: string) {
    setBusy(`${screen.id}:${action}`);
    setNote(null);
    try {
      const res = await fetch(`${API}/api/screens/${screen.id}/command`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) setNote({ tone: 'bad', text: body?.error ?? 'No se pudo enviar el comando.' });
      else setNote({ tone: 'ok', text: `${screen.name}: comando aplicado.` });
    } catch {
      setNote({ tone: 'bad', text: 'No hay conexión con el servidor.' });
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <div className="mt-1 flex items-center gap-2 text-xs text-dim" aria-live="polite">
        <Dot online={live} />
        {live ? 'En vivo' : 'Reconectando…'}
      </div>

      {note && (
        <p
          role={note.tone === 'bad' ? 'alert' : 'status'}
          className={`mt-4 rounded-[var(--r2)] border px-3 py-2 text-sm ${
            note.tone === 'bad'
              ? 'border-bad/40 bg-bad/10 text-bad'
              : 'border-ok/40 bg-ok/10 text-ok'
          }`}
        >
          {note.text}
        </p>
      )}

      {screens.length === 0 ? (
        <div className="mt-6 rounded-[var(--r3)] border border-dashed border-line bg-panel px-6 py-14 text-center">
          <span className="mx-auto mb-4 grid h-12 w-12 place-items-center rounded-xl bg-panel2 text-dim">
            <TvIcon className="h-6 w-6" />
          </span>
          <h2 className="text-base font-semibold">Todavía no hay pantallas</h2>
          <p className="mx-auto mt-1 max-w-[420px] text-sm text-dim">
            Las pantallas aparecen solas cuando un hub se enlaza con la nube y los televisores se
            registran en él.
          </p>
          <Link
            href="/hubs"
            className="mt-4 inline-block text-sm font-medium text-accenttxt hover:underline"
          >
            Enlazar un hub
          </Link>
        </div>
      ) : (
        <ul className="mt-6 divide-y divide-line overflow-hidden rounded-[var(--r3)] border border-line bg-panel">
          {screens.map((screen) => {
            const status = screen.online
              ? 'En línea'
              : screen.hub && !screen.hub.online
                ? 'Hub desconectado'
                : 'Sin respuesta';
            return (
              <li key={screen.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-panel2 text-dim">
                  <TvIcon className="h-[18px] w-[18px]" />
                </span>

                <span className="min-w-0 flex-1 basis-40">
                  <span className="block truncate font-medium">{screen.name}</span>
                  <span className="block truncate text-xs text-dim">
                    {[screen.hub?.name, screen.ip, screen.model].filter(Boolean).join(' · ') ||
                      'sin datos del televisor'}
                  </span>
                </span>

                <span className="flex shrink-0 flex-wrap items-center gap-2 text-xs">
                  {screen.mode === 'loop' && (
                    <span className="rounded-full border border-line px-2 py-0.5 text-dim">
                      bucle{screen.loop ? ` · ${screen.loop.count} ${screen.loop.count === 1 ? 'pieza' : 'piezas'}` : ''}
                    </span>
                  )}
                  <span className="flex items-center gap-1.5 rounded-full border border-line px-2 py-0.5 text-dim">
                    <Dot online={screen.online} />
                    {status}
                  </span>
                </span>

                <span className="flex shrink-0 items-center rounded-[var(--r2)] border border-line">
                  {ACTIONS.map((action, index) => (
                    <button
                      key={action.id}
                      type="button"
                      title={action.label}
                      aria-label={`${action.label} en ${screen.name}`}
                      disabled={!screen.online || busy !== null}
                      onClick={() => send(screen, action.id)}
                      className={`grid h-8 w-8 place-items-center text-dim transition-colors hover:bg-panel2 hover:text-txt disabled:opacity-40 ${
                        index === 0 ? 'rounded-l-[var(--r2)]' : ''
                      } ${index === ACTIONS.length - 1 ? 'rounded-r-[var(--r2)]' : 'border-r border-line'}`}
                    >
                      <Icon>{action.icon}</Icon>
                    </button>
                  ))}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
