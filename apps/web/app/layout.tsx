import type { Metadata } from 'next';
import '@fontsource-variable/inter/wght.css';
import { AuthProvider } from '@/lib/auth-context';
import '../styles/globals.css';

export const metadata: Metadata = {
  title: 'ProductTruth AI — Evidence-Backed Product Intelligence',
  description:
    'Deterministic Product Truth Scores, suspicious-pattern signals, and evidence-grounded review intelligence for online marketplaces.',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="min-h-screen antialiased">
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  );
}
