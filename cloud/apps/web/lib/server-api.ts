import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { API_URL } from './api';

export type Result<T> = { ok: true; data: T } | { ok: false };

/** Sin cookie válida no hay página: se manda al acceso antes de pedir nada a la API. */
export async function sessionToken(): Promise<string> {
  const token = (await cookies()).get('kc_session')?.value;
  if (!token) redirect('/login');
  return token;
}

/**
 * El servidor de Next no comparte cookie con el navegador: se reenvía a mano y sin caché. Un 401
 * significa que la sesión caducó, así que también termina en el acceso.
 */
export async function getJson<T>(path: string, token: string): Promise<Result<T>> {
  const res = await fetch(`${API_URL}${path}`, {
    headers: { cookie: `kc_session=${token}` },
    cache: 'no-store',
  }).catch(() => null);

  if (!res) return { ok: false };
  if (res.status === 401) redirect('/login');
  if (!res.ok) return { ok: false };
  return { ok: true, data: (await res.json()) as T };
}
