import type { Metadata } from 'next';
import { AuthProvider } from '@/lib/auth-context';
import '../styles/globals.css';

export const metadata: Metadata = {
  title: 'EMPIRIC — Evidence-Backed Research & Trust Intelligence',
  description:
    'Research and product intelligence grounded in connected evidence, transparent citations, and clear uncertainty.',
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
