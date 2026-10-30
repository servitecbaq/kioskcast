'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8787';

export function SignupForm() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);

    const data = new FormData(event.currentTarget);
    try {
      const res = await fetch(`${API}/api/auth/signup`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          orgName: data.get('orgName'),
          name: data.get('name'),
          email: data.get('email'),
          password: data.get('password'),
        }),
      });

      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(body?.error ?? 'No se pudo crear la cuenta. Inténtalo otra vez.');
        setBusy(false);
        return;
      }

      router.replace('/screens');
      router.refresh();
    } catch {
      setError('No hay conexión con el servidor.');
      setBusy(false);
    }
  }

  const field =
    'h-11 w-full rounded-[var(--r2)] border border-linestrong bg-field px-3 text-txt placeholder:text-dim';
  const label = 'mb-1 block text-xs font-medium uppercase tracking-wider text-dim';

  return (
    <form onSubmit={submit} className="space-y-4">
      <div>
        <label htmlFor="orgName" className={label}>
          Organización
        </label>
        <input id="orgName" name="orgName" required autoComplete="organization" autoFocus placeholder="Tienda Centro" className={field} />
      </div>

      <div>
        <label htmlFor="name" className={label}>
          Tu nombre
        </label>
        <input id="name" name="name" required autoComplete="name" className={field} />
      </div>

      <div>
        <label htmlFor="email" className={label}>
          Correo
        </label>
        <input id="email" name="email" type="email" required autoComplete="email" className={field} />
      </div>

      <div>
        <label htmlFor="password" className={label}>
          Contraseña
        </label>
        <input
          id="password"
          name="password"
          type="password"
          required
          minLength={8}
          autoComplete="new-password"
          aria-describedby="password-hint"
          className={field}
        />
        <p id="password-hint" className="mt-1 text-xs text-dim">
          Ocho caracteres como mínimo.
        </p>
      </div>

      {error && (
        <p role="alert" className="rounded-[var(--r2)] border border-bad px-3 py-2 text-sm text-bad">
          {error}
        </p>
      )}

      <button
        type="submit"
        disabled={busy}
        className="h-11 w-full rounded-[var(--r2)] bg-accent font-medium text-accentink transition hover:brightness-110 disabled:opacity-60"
      >
        {busy ? 'Creando…' : 'Crear cuenta'}
      </button>
    </form>
  );
}
