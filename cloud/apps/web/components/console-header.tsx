import Link from 'next/link';
import { Brand } from '@/components/brand';
import { LogoutButton } from '@/components/logout-button';
import { ThemeToggle } from '@/components/theme-toggle';

const TABS = [
  { href: '/screens', label: 'Pantallas' },
  { href: '/hubs', label: 'Hubs' },
] as const;

export function ConsoleHeader({
  orgName,
  userName,
  current,
}: {
  orgName: string;
  userName: string;
  current: 'screens' | 'hubs';
}) {
  return (
    <header className="border-b border-line bg-panel">
      <div className="mx-auto flex h-14 max-w-[960px] items-center gap-3 px-4">
        <Brand />
        <span className="text-dim" aria-hidden="true">
          /
        </span>
        <span className="hidden min-w-0 truncate text-sm text-dim sm:block">{orgName}</span>

        <nav aria-label="Secciones" className="ml-2 flex items-center gap-1 sm:ml-4">
          {TABS.map((tab) => {
            const active = tab.href === `/${current}`;
            return (
              <Link
                key={tab.href}
                href={tab.href}
                aria-current={active ? 'page' : undefined}
                className={
                  active
                    ? 'rounded-lg bg-accentsoft px-2.5 py-1 text-sm font-medium text-accenttxt'
                    : 'rounded-lg px-2.5 py-1 text-sm text-dim transition-colors hover:text-txt'
                }
              >
                {tab.label}
              </Link>
            );
          })}
        </nav>

        <div className="ml-auto flex items-center gap-1">
          <span className="mr-1 hidden text-xs text-dim md:block">{userName}</span>
          <ThemeToggle />
          <LogoutButton />
        </div>
      </div>
    </header>
  );
}
