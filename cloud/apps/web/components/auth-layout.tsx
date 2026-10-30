import type { ReactNode } from 'react';
import { Brand } from './brand';
import { ThemeToggle } from './theme-toggle';

interface Props {
  title: string;
  subtitle: string;
  children: ReactNode;
  footer: ReactNode;
}

export function AuthLayout({ title, subtitle, children, footer }: Props) {
  return (
    <main className="relative grid min-h-dvh place-items-center px-4 py-10">
      <div className="absolute right-4 top-4">
        <ThemeToggle />
      </div>

      <section className="w-full max-w-[400px]">
        <div className="mb-6">
          <Brand />
        </div>

        <div className="rounded-[var(--r3)] border border-line bg-panel p-6 shadow-[var(--sombra)]">
          <h1 className="text-lg font-semibold">{title}</h1>
          <p className="mb-5 mt-1 text-sm text-dim">{subtitle}</p>
          {children}
        </div>

        <p className="mt-5 text-center text-sm text-dim">{footer}</p>
      </section>
    </main>
  );
}
