import type { Metadata, Viewport } from 'next';
import './globals.css';
import { UiConfigLoader } from '@/components/UiConfigLoader';

export const metadata: Metadata = {
  title: 'Airport Dubai · Projector HUD',
  description: 'Real-time runway, aircraft turnaround, and fuel telemetry HUD',
};

export const viewport: Viewport = {
  themeColor: '#090c12',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Chakra+Petch:wght@600;700&family=Inter:wght@600;700;800;900&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>
        <UiConfigLoader />
        {children}
      </body>
    </html>
  );
}
