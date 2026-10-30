'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import type { HubView } from '@/lib/types';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8787';

interface Credentials {
  hub: HubView;
  token: string;
}

/** El token no se guarda en claro: esta tarjeta es la única vez que se puede leer. */
function TokenCard({ token, onClose }: { token: string; onClose: () => void }) {
  const [copied, setCopied] = useState<string | null>(null);

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
    } catch {
      setCopied('No se pudo copiar: selecciona el texto a mano.');
    }
  }

  return (
    <div className="basis-full rounded-[var(--r2)] border border-warn/40 bg-warn/10 p-3">
      <p className="text-sm font-medium text-warn">Copia el token ahora: no se vuelve a mostrar.</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <code className="min-w-0 flex-1 basis-60 overflow-x-auto rounded bg-field px-2 py-1.5 font-mono text-xs">
          {token}
        </code>
        <button
          type="button"
          onClick={() => copy(token, 'token')}
          className="h-8 rounded-[var(--r2)] border border-line bg-panel px-3 text-sm hover:bg-panel2"
        >
          Copiar token
        </button>
      </div>

      <p className="mt-3 text-sm text-dim">En el PC de la tienda, antes de arrancar el hub:</p>
      <pre className="mt-1 overflow-x-auto rounded bg-field px-2 py-1.5 font-mono text-xs">
        {`set KIOSKCAST_CLOUD_URL=${API}\nset KIOSKCAST_CLOUD_TOKEN=${token}`}
      </pre>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() =>
            copy(`set KIOSKCAST_CLOUD_URL=${API}\nset KIOSKCAST_CLOUD_TOKEN=${token}`, 'variables')
          }
          className="h-8 rounded-[var(--r2)] border border-line bg-panel px-3 text-sm hover:bg-panel2"
        >
          Copiar variables
        </button>
        <button type="button" onClick={onClose} className="h-8 px-2 text-sm text-dim hover:text-txt">
          Ya lo apunté
        </button>
        {copied && (
          <span role="status" className="text-xs text-dim">
            {copied === 'token' || copied === 'variables' ? 'Copiado.' : copied}
          </span>
        )}
      </div>
    </div>
  );
}

export function CreateHub() {
  const router = useRouter();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<Credentials | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);

    try {
      const res = await fetch(`${API}/api/hubs`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      const body = (await res.json().catch(() => null)) as (Credentials & { error?: string }) | null;
      if (!res.ok || !body) {
        setError(body?.error ?? 'No se pudo crear el hub.');
        return;
      }
      setCreated(body);
      setName('');
      router.refresh();
    } catch {
      setError('No hay conexión con el servidor.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col items-stretch gap-2 sm:items-end">
      <form onSubmit={submit} className="flex gap-2">
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
          maxLength={60}
          placeholder="Nombre del hub"
          aria-label="Nombre del hub"
          className="h-10 w-full min-w-0 rounded-[var(--r2)] border border-linestrong bg-field px-3 text-txt placeholder:text-dim sm:w-56"
        />
        <button
          type="submit"
          disabled={busy || name.trim().length < 2}
          className="h-10 shrink-0 rounded-[var(--r2)] bg-accent px-4 text-sm font-medium text-accentink transition hover:brightness-110 disabled:opacity-50"
        >
          {busy ? 'Creando…' : 'Añadir hub'}
        </button>
      </form>
      {error && (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      )}
      {created && <TokenCard token={created.token} onClose={() => setCreated(null)} />}
    </div>
  );
}

export function RotateToken({ hub }: { hub: HubView }) {
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function rotate() {
    if (!confirm(`¿Cambiar el token de ${hub.name}? El hub dejará de conectar hasta que uses el nuevo.`)) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`${API}/api/hubs/${hub.id}/token`, {
        method: 'POST',
        credentials: 'include',
      });
      const body = (await res.json().catch(() => null)) as { token?: string; error?: string } | null;
      if (!res.ok || !body?.token) setError(body?.error ?? 'No se pudo cambiar el token.');
      else setToken(body.token);
    } catch {
      setError('No hay conexión con el servidor.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={rotate}
        disabled={busy}
        className="h-8 rounded-[var(--r2)] border border-line px-2.5 text-xs text-dim transition-colors hover:bg-panel2 hover:text-txt disabled:opacity-50"
      >
        {busy ? 'Cambiando…' : 'Nuevo token'}
      </button>
      {error && (
        <p role="alert" className="basis-full text-sm text-bad">
          {error}
        </p>
      )}
      {token && <TokenCard token={token} onClose={() => setToken(null)} />}
    </>
  );
}
