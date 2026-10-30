import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'KioskCast',
  description: 'Gestiona las pantallas de tu tienda desde un solo sitio',
};

/* Antes de pintar: si no, quien tiene el sistema en claro ve un parpadeo oscuro al abrir. */
const themeScript = `(() => {
  const guardado = localStorage.getItem('kioskcast-tema');
  const claro = guardado ? guardado === 'claro' : matchMedia('(prefers-color-scheme: light)').matches;
  document.documentElement.dataset.theme = claro ? 'light' : 'dark';
})();`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="es" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
