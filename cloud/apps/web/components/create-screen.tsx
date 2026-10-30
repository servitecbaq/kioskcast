'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8787';

export function CreateScreen() {
  const router = useRouter();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);

    try {
      const res = await fetch(`${API}/api/screens`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name }),
      });

      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(body?.error ?? 'No se pudo crear la pantalla.');
        setBusy(false);
        return;
      }

      setName('');
      setBusy(false);
      router.refresh();
    } catch {
      setError('No hay conexión con el servidor.');
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <div className="flex gap-2">
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
          maxLength={60}
          placeholder="Nombre de la pantalla"
          aria-label="Nombre de la pantalla"
          className="h-10 w-full min-w-0 rounded-[var(--r2)] border border-linestrong bg-field px-3 text-txt placeholder:text-dim sm:w-64"
        />
        <button
          type="submit"
          disabled={busy || name.trim() === ''}
          className="h-10 shrink-0 rounded-[var(--r2)] bg-accent px-4 text-sm font-medium text-accentink transition hover:brightness-110 disabled:opacity-50"
        >
          {busy ? 'Creando…' : 'Añadir'}
        </button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      )}
    </form>
  );
}
