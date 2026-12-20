'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  BarChart3,
  Bot,
  Database,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Scale,
  SearchCheck,
  Settings,
  ShieldAlert,
  Sun,
  X,
} from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { cn } from '@/lib/utils';
import { Badge, Button } from '@/components/ui/primitives';

const NAV_ITEMS = [
  { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { href: '/analyze', label: 'Analyze', icon: SearchCheck },
  { href: '/compare', label: 'Compare', icon: Scale },
  { href: '/assistant', label: 'Agent', icon: Bot },
  { href: '/data-lab', label: 'Data Lab', icon: Database },
  { href: '/settings', label: 'Settings', icon: Settings },
];

export function AppShell({
  children,
  requireAuth = true,
  requireAdmin = false,
}: {
  children: React.ReactNode;
  requireAuth?: boolean;
  requireAdmin?: boolean;
}) {
  const { user, loading, theme, toggleTheme, logout } = useAuth();
  const pathname = usePathname() ?? '';
  const router = useRouter();
  const [mobileOpen, setMobileOpen] = useState(false);

  if (requireAuth && loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <p className="text-sm text-slate-500">Verifying ProductTruth session...</p>
      </div>
    );
  }

  if (requireAuth && !user) {
    return (
      <div className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center px-6 text-center">
        <BarChart3 className="mb-4 h-10 w-10 text-sky-600" />
        <h1 className="text-xl font-semibold">Sign in required</h1>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
          Authenticate to access your ProductTruth intelligence workspace, saved reports, and Data
          Lab quotas.
        </p>
        <div className="mt-6 flex gap-3">
          <Link href="/login">
            <Button>Sign In</Button>
          </Link>
          <Link href="/signup">
            <Button variant="outline">Create Account</Button>
          </Link>
        </div>
      </div>
    );
  }

  if (requireAdmin && user?.role !== 'admin') {
    return (
      <div className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center px-6 text-center">
        <ShieldAlert className="mb-4 h-10 w-10 text-red-600" />
        <h1 className="text-xl font-semibold">Administrator Access Required</h1>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
          This console is restricted to authorized ProductTruth AI administrators.
        </p>
        <Link href="/dashboard" className="mt-6">
          <Button variant="outline">Return to Dashboard</Button>
        </Link>
      </div>
    );
  }

  return (
    <div className="workspace min-h-screen bg-slate-50 dark:bg-slate-950">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur dark:border-slate-800 dark:bg-slate-900/95">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6">
          <div className="flex items-center gap-6">
            <Link href={user ? '/dashboard' : '/'} className="flex items-center gap-2 font-bold">
              <img src="/mark.svg" alt="" width="28" />
              <span>ProductTruth AI</span>
            </Link>
            <nav className="hidden items-center gap-1 xl:flex" aria-label="Primary navigation">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
                return (
                  <Link
                    key={item.href}
                    aria-current={pathname === item.href ? 'page' : undefined}
                    href={item.href}
                    className={cn(
                      'flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors',
                      active
                        ? 'bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-200'
                        : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800',
                    )}
                  >
                    <Icon className="h-4 w-4" />
                    {item.label}
                  </Link>
                );
              })}
              {user?.role === 'admin' && (
                <Link
                  href="/admin/overview"
                  className={cn(
                    'flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium',
                    pathname.startsWith('/admin')
                      ? 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200'
                      : 'text-amber-700 hover:bg-amber-50 dark:text-amber-400',
                  )}
                >
                  <ShieldAlert className="h-4 w-4" />
                  Admin
                </Link>
              )}
            </nav>
          </div>

          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={toggleTheme} aria-label="Toggle color theme">
              {theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
            </Button>
            {user ? (
              <div className="hidden items-center gap-2 sm:flex">
                <Badge
                  className="max-w-36 truncate block"
                  tone={user.role === 'admin' ? 'warning' : 'info'}
                >
                  {user.email}
                </Badge>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    logout();
                    router.push('/login');
                  }}
                >
                  <LogOut className="h-4 w-4" />
                  Logout
                </Button>
              </div>
            ) : (
              <div className="hidden items-center gap-2 sm:flex">
                <Link href="/login">
                  <Button variant="ghost" size="sm">
                    Login
                  </Button>
                </Link>
                <Link href="/signup">
                  <Button size="sm">Get started</Button>
                </Link>
              </div>
            )}
            <Button
              variant="ghost"
              size="sm"
              className="xl:hidden"
              onClick={() => setMobileOpen((o) => !o)}
              aria-label="Toggle menu"
              aria-expanded={mobileOpen}
            >
              {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </Button>
          </div>
        </div>

        {mobileOpen && (
          <div className="border-t border-slate-200 bg-white px-4 py-3 xl:hidden dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-col gap-1">
              {NAV_ITEMS.map((item) => (
                <Link
                  key={item.href}
                  aria-current={pathname === item.href ? 'page' : undefined}
                  href={item.href}
                  onClick={() => setMobileOpen(false)}
                  className="rounded-lg px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  {item.label}
                </Link>
              ))}
              {user?.role === 'admin' && (
                <Link className="px-3 py-2 text-sm font-medium" href="/admin/overview">
                  Admin
                </Link>
              )}
              {user && (
                <button
                  type="button"
                  onClick={() => {
                    logout();
                    setMobileOpen(false);
                    router.push('/login');
                  }}
                  className="rounded-lg px-3 py-2 text-left text-sm font-medium text-red-600"
                >
                  Logout ({user.email})
                </button>
              )}
            </div>
          </div>
        )}
      </header>

      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">{children}</main>
    </div>
  );
}
