import Link from 'next/link';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { Brand } from '@/components/brand';
import { CreateScreen } from '@/components/create-screen';
import { LogoutButton } from '@/components/logout-button';
import { ThemeToggle } from '@/components/theme-toggle';
import { API_URL } from '@/lib/api';

interface Me {
  user: { name: string; role: string };
  org: { name: string; plan: string };
}

interface Screen {
  id: string;
  name: string;
  lastSeenAt: string | null;
}

type Result<T> = { ok: true; data: T } | { ok: false };

/** El servidor no comparte cookie con el navegador: se reenvía a mano y sin caché. */
async function get<T>(path: string, token: string): Promise<Result<T>> {
  const res = await fetch(`${API_URL}${path}`, {
    headers: { cookie: `kc_session=${token}` },
    cache: 'no-store',
  }).catch(() => null);

  if (!res) return { ok: false };
  if (res.status === 401) redirect('/login');
  if (!res.ok) return { ok: false };
  return { ok: true, data: (await res.json()) as T };
}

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

function Unreachable() {
  return (
    <main className="grid min-h-dvh place-items-center px-4">
      <div className="max-w-[420px] rounded-[var(--r3)] border border-line bg-panel p-6 text-center shadow-[var(--sombra)]">
        <h1 className="text-base font-semibold">No se pudo cargar la consola</h1>
        <p className="mt-1 text-sm text-dim">
          El servidor no respondió. Comprueba que la API esté levantada y vuelve a intentarlo.
        </p>
        <Link href="/screens" className="mt-4 inline-block text-sm font-medium text-accenttxt hover:underline">
          Reintentar
        </Link>
      </div>
    </main>
  );
}

export default async function ScreensPage() {
  const token = (await cookies()).get('kc_session')?.value;
  if (!token) redirect('/login');

  const [me, list] = await Promise.all([
    get<Me>('/api/auth/me', token),
    get<{ screens: Screen[] }>('/api/screens', token),
  ]);

  if (!me.ok || !list.ok) return <Unreachable />;

  const { user, org } = me.data;
  const screens = list.data.screens;

  return (
    <div className="min-h-dvh">
      <header className="border-b border-line bg-panel">
        <div className="mx-auto flex h-14 max-w-[960px] items-center gap-3 px-4">
          <Brand />
          <span className="text-dim" aria-hidden="true">
            /
          </span>
          <span className="min-w-0 truncate text-sm text-dim">{org.name}</span>
          <div className="ml-auto flex items-center gap-1">
            <span className="mr-1 hidden text-xs text-dim sm:block">{user.name}</span>
            <ThemeToggle />
            <LogoutButton />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[960px] px-4 py-8">
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <h1 className="text-xl font-semibold">Pantallas</h1>
            <p className="mt-0.5 text-sm text-dim">
              {screens.length === 0
                ? 'Ninguna conectada todavía.'
                : `${screens.length} ${screens.length === 1 ? 'pantalla' : 'pantallas'} en esta organización.`}
            </p>
          </div>
          <div className="ml-auto">
            <CreateScreen />
          </div>
        </div>

        {screens.length === 0 ? (
          <div className="mt-6 rounded-[var(--r3)] border border-dashed border-line bg-panel px-6 py-14 text-center">
            <span className="mx-auto mb-4 grid h-12 w-12 place-items-center rounded-xl bg-panel2 text-dim">
              <TvIcon className="h-6 w-6" />
            </span>
            <h2 className="text-base font-semibold">Todavía no hay pantallas</h2>
            <p className="mx-auto mt-1 max-w-[400px] text-sm text-dim">
              Crea una con el botón de arriba. Cuando enciendas el TV con la app, aparecerá aquí con
              su estado.
            </p>
          </div>
        ) : (
          <ul className="mt-6 divide-y divide-line overflow-hidden rounded-[var(--r3)] border border-line bg-panel">
            {screens.map((screen) => (
              <li key={screen.id} className="flex items-center gap-3 px-4 py-3">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-panel2 text-dim">
                  <TvIcon className="h-[18px] w-[18px]" />
                </span>
                <span className="min-w-0 flex-1 truncate font-medium">{screen.name}</span>
                <span className="shrink-0 rounded-full border border-line px-2 py-0.5 text-xs text-dim">
                  {screen.lastSeenAt ? 'Conectada' : 'Sin conectar'}
                </span>
              </li>
            ))}
          </ul>
        )}
      </main>
    </div>
  );
}
