import Link from 'next/link';
import { ConsoleHeader } from '@/components/console-header';
import { CreateHub, RotateToken } from '@/components/hubs';
import { getJson, sessionToken } from '@/lib/server-api';
import type { HubView } from '@/lib/types';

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
        <Link href="/hubs" className="mt-4 inline-block text-sm font-medium text-accenttxt hover:underline">
          Reintentar
        </Link>
      </div>
    </main>
  );
}

const when = (iso: string | null): string =>
  iso ? new Date(iso).toLocaleString('es-CO', { dateStyle: 'short', timeStyle: 'short' }) : 'nunca';

export default async function HubsPage() {
  const token = await sessionToken();

  const [me, list] = await Promise.all([
    getJson<Me>('/api/auth/me', token),
    getJson<{ hubs: HubView[] }>('/api/hubs', token),
  ]);

  if (!me.ok || !list.ok) return <Unreachable />;

  const { user, org } = me.data;
  const hubs = list.data.hubs;

  return (
    <div className="min-h-dvh">
      <ConsoleHeader orgName={org.name} userName={user.name} current="hubs" />

      <main className="mx-auto max-w-[960px] px-4 py-8">
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <h1 className="text-xl font-semibold">Hubs</h1>
            <p className="mt-0.5 text-sm text-dim">
              El PC de la tienda que reparte el contenido a los televisores por la red local.
            </p>
          </div>
          <div className="ml-auto w-full sm:w-auto">
            <CreateHub />
          </div>
        </div>

        {hubs.length === 0 ? (
          <div className="mt-6 rounded-[var(--r3)] border border-dashed border-line bg-panel px-6 py-12">
            <h2 className="text-center text-base font-semibold">Enlaza tu primer hub</h2>
            <ol className="mx-auto mt-4 max-w-[560px] list-decimal space-y-2 pl-6 text-sm text-dim">
              <li>Añade el hub con el nombre de la tienda.</li>
              <li>Copia el token y las variables que aparecen una sola vez.</li>
              <li>
                Arranca el hub en ese PC con las variables puestas: sus televisores aparecerán en{' '}
                <Link href="/screens" className="font-medium text-accenttxt hover:underline">
                  Pantallas
                </Link>
                .
              </li>
            </ol>
          </div>
        ) : (
          <ul className="mt-6 divide-y divide-line overflow-hidden rounded-[var(--r3)] border border-line bg-panel">
            {hubs.map((hub) => (
              <li key={hub.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <span className="min-w-0 flex-1 basis-40">
                  <span className="block truncate font-medium">{hub.name}</span>
                  <span className="block text-xs text-dim">
                    {hub.screens} {hub.screens === 1 ? 'pantalla' : 'pantallas'} · último contacto: {when(hub.lastSeenAt)}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5 rounded-full border border-line px-2 py-0.5 text-xs text-dim">
                  <span
                    aria-hidden="true"
                    className={`inline-block h-2 w-2 rounded-full ${hub.online ? 'bg-ok' : 'bg-dim'}`}
                  />
                  {hub.online ? 'En línea' : 'Desconectado'}
                </span>
                <RotateToken hub={hub} />
              </li>
            ))}
          </ul>
        )}
      </main>
    </div>
  );
}
