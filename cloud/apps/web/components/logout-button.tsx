'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8787';

export function LogoutButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function logout() {
    setBusy(true);
    await fetch(`${API}/api/auth/logout`, { method: 'POST', credentials: 'include' }).catch(() => null);
    router.replace('/login');
    router.refresh();
  }

  return (
    <button
      type="button"
      onClick={logout}
      disabled={busy}
      className="h-9 rounded-lg px-2 text-sm text-dim transition-colors hover:text-txt disabled:opacity-60"
    >
      Salir
    </button>
  );
}
