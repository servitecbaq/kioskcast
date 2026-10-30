import Link from 'next/link';
import { ConsoleHeader } from '@/components/console-header';
import { LiveScreens } from '@/components/live-screens';
import { getJson, sessionToken } from '@/lib/server-api';
import type { ScreenView } from '@/lib/types';

interface Me {
  user: { name: string; role: string };
  org: { name: string; plan: string };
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
  const token = await sessionToken();

  const [me, list] = await Promise.all([
    getJson<Me>('/api/auth/me', token),
    getJson<{ screens: ScreenView[] }>('/api/screens', token),
  ]);

  if (!me.ok || !list.ok) return <Unreachable />;

  const { user, org } = me.data;
  const screens = list.data.screens;

  return (
    <div className="min-h-dvh">
      <ConsoleHeader orgName={org.name} userName={user.name} current="screens" />

      <main className="mx-auto max-w-[960px] px-4 py-8">
        <h1 className="text-xl font-semibold">Pantallas</h1>
        <p className="mt-0.5 text-sm text-dim">
          {screens.length === 0
            ? 'Ninguna conectada todavía.'
            : `${screens.length} ${screens.length === 1 ? 'pantalla' : 'pantallas'} en esta organización.`}
        </p>

        <LiveScreens initial={screens} />
      </main>
    </div>
  );
}
