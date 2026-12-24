'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  Bot,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  Moon,
  Plus,
  Scale,
  SearchCheck,
  Settings,
  ShieldAlert,
  Sun,
  X,
} from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/primitives';

const NAV_ITEMS = [
  { href: '/assistant', label: 'Trust Agent', icon: Bot },
  { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { href: '/analyze', label: 'Analyze', icon: SearchCheck },
  { href: '/compare', label: 'Compare', icon: Scale },
  { href: '/reviews', label: 'Reviews', icon: MessageSquare },
  { href: '/settings', label: 'Settings', icon: Settings },
];

function pageTitle(pathname: string) {
  if (pathname === '/' || pathname.startsWith('/assistant')) return 'Trust Agent';
  if (pathname.startsWith('/dashboard')) return 'Dashboard';
  if (pathname.startsWith('/analyze')) return 'Analyze';
  if (pathname.startsWith('/analysis')) return 'Analysis pipeline';
  if (pathname.startsWith('/products')) return 'Product report';
  if (pathname.startsWith('/compare')) return 'Compare';
  if (pathname.startsWith('/reviews')) return 'Review archive';
  if (pathname.startsWith('/settings')) return 'Account settings';
  if (pathname.startsWith('/admin')) return 'Admin console';
  if (pathname.startsWith('/overview')) return 'About EMPIRIC';
  return 'Workspace';
}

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

  async function handleLogout() {
    await logout();
    setMobileOpen(false);
    router.push('/login');
  }

  if (requireAuth && loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-slate-500 dark:bg-slate-950 dark:text-slate-400">
        <p className="text-sm">Verifying EMPIRIC session...</p>
      </div>
    );
  }

  if (requireAuth && !user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 dark:bg-slate-950">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <span className="mx-auto mb-4 grid h-12 w-12 place-items-center rounded-xl bg-sky-50 text-sky-600 dark:bg-sky-950 dark:text-sky-400">
            <Bot className="h-6 w-6" />
          </span>
          <h1 className="text-xl font-semibold">Sign in required</h1>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
            Authenticate to access your EMPIRIC intelligence workspace, saved reports, and Trust
            Agent conversations.
          </p>
          <div className="mt-6 flex justify-center gap-3">
            <Link href="/login">
              <Button>Sign In</Button>
            </Link>
            <Link href="/signup">
              <Button variant="outline">Create Account</Button>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (requireAdmin && user?.role !== 'admin') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 dark:bg-slate-950">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <ShieldAlert className="mx-auto mb-4 h-10 w-10 text-red-600" />
          <h1 className="text-xl font-semibold">Administrator Access Required</h1>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
            This console is restricted to authorized EMPIRIC administrators.
          </p>
          <Link href="/dashboard" className="mt-6 inline-flex">
            <Button variant="outline">Return to Dashboard</Button>
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-dvh overflow-hidden bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100">
      {mobileOpen && (
        <button
          className="fixed inset-0 z-40 bg-black/40 lg:hidden"
          aria-label="Close navigation"
          onClick={() => setMobileOpen(false)}
        />
      )}
      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-50 flex w-[277px] flex-col overflow-y-auto border-r border-slate-200 bg-slate-50 px-4 pb-4 transition-transform lg:static lg:z-auto lg:w-[clamp(244px,19vw,280px)] lg:shrink-0 lg:translate-x-0 dark:border-slate-800 dark:bg-slate-950',
          mobileOpen ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        <div className="flex items-center gap-2.5 px-2 pb-7 pt-6 text-[21px] font-bold tracking-[0.035em]">
          <Link href="/" className="flex items-center gap-2.5">
            <img src="/mark.svg" alt="" width="28" height="31" />
            <span>EMPIRIC</span>
          </Link>
          <button
            title="Close navigation"
            className="ml-auto text-slate-500 hover:text-sky-600 lg:hidden dark:text-slate-400"
            onClick={() => setMobileOpen(false)}
          >
            <X size={18} />
          </button>
        </div>

        <Link
          href="/analyze"
          onClick={() => setMobileOpen(false)}
          className="flex min-h-11 items-center justify-center gap-2.5 rounded-[10px] bg-sky-500 px-3.5 py-3 text-sm font-medium text-white shadow-sm transition-colors hover:bg-sky-600 hover:text-white"
        >
          <Plus className="h-[19px] w-[19px]" />
          New analysis
        </Link>

        <h4 className="mx-3 mb-2.5 mt-7 flex text-[11px] font-semibold uppercase tracking-[0.085em] text-slate-400 dark:text-slate-500">
          Workspace
        </h4>
        <nav className="flex flex-col gap-1" aria-label="Primary navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active =
              item.href === '/assistant'
                ? pathname === '/' || pathname === '/assistant'
                : pathname === item.href || pathname.startsWith(`${item.href}/`);
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setMobileOpen(false)}
                className={cn(
                  'flex min-h-[42px] items-center gap-3 rounded-[9px] px-3 py-2.5 text-sm transition-colors',
                  active
                    ? 'bg-sky-50 font-semibold text-sky-600 dark:bg-sky-950 dark:text-sky-400'
                    : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100',
                )}
              >
                <Icon className="h-[18px] w-[18px] stroke-[1.8]" />
                {item.label}
              </Link>
            );
          })}
          {user?.role === 'admin' && (
            <Link
              href="/admin/overview"
              onClick={() => setMobileOpen(false)}
              className={cn(
                'flex min-h-[42px] items-center gap-3 rounded-[9px] px-3 py-2.5 text-sm transition-colors',
                pathname.startsWith('/admin')
                  ? 'bg-sky-50 font-semibold text-sky-600 dark:bg-sky-950 dark:text-sky-400'
                  : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100',
              )}
            >
              <ShieldAlert className="h-[18px] w-[18px] stroke-[1.8]" />
              Admin
            </Link>
          )}
        </nav>

        <div className="mt-auto border-t border-slate-200 pt-4 dark:border-slate-800">
          {user ? (
            <>
              <div className="flex items-center gap-3 px-1 py-2">
                <b className="grid h-9 w-9 place-items-center rounded-full bg-sky-100 text-sm font-semibold text-sky-700 dark:bg-sky-950 dark:text-sky-300">
                  {user.email[0]?.toUpperCase() || 'U'}
                </b>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px] font-medium">
                    {user.email.split('@')[0]}
                  </span>
                  <small className="block truncate text-xs font-normal text-slate-500 dark:text-slate-400">
                    {user.email}
                  </small>
                </span>
              </div>
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="mt-2 flex w-full items-center gap-2.5 rounded-[9px] px-3 py-2.5 text-sm text-slate-600 transition-colors hover:bg-slate-100 hover:text-sky-600 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <LogOut className="h-[18px] w-[18px]" />
                Logout
              </button>
            </>
          ) : (
            <div className="flex flex-col gap-2 px-1">
              <Link href="/login">
                <Button variant="ghost" size="sm" className="w-full">
                  Login
                </Button>
              </Link>
              <Link href="/signup">
                <Button size="sm" className="w-full">
                  Get started
                </Button>
              </Link>
            </div>
          )}
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="flex h-[72px] flex-none items-center gap-3 border-b border-slate-200/70 bg-white px-5 sm:px-8 dark:border-slate-800 dark:bg-slate-900">
          <button
            className="grid h-9 w-9 place-items-center rounded-lg text-slate-600 hover:bg-slate-100 lg:hidden dark:text-slate-300 dark:hover:bg-slate-800"
            onClick={() => setMobileOpen(true)}
            aria-label="Toggle navigation"
          >
            <Menu className="h-5 w-5" />
          </button>
          <strong className="truncate text-[15px] font-semibold">{pageTitle(pathname)}</strong>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-[11.5px] font-medium text-emerald-600 dark:bg-emerald-950 dark:text-emerald-300">
            <i className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            Ready
          </span>
          <div className="ml-auto flex items-center gap-3">
            {user && (
              <span className="hidden max-w-44 truncate text-xs text-slate-500 sm:inline dark:text-slate-400">
                {user.email}
              </span>
            )}
            <button
              type="button"
              className="border-l border-slate-200 pl-4 text-slate-500 transition-colors hover:text-sky-600 dark:border-slate-800 dark:text-slate-400"
              onClick={toggleTheme}
              aria-label="Toggle color theme"
              title="Toggle theme"
            >
              {theme === 'light' ? (
                <Moon className="h-[18px] w-[18px]" />
              ) : (
                <Sun className="h-[18px] w-[18px]" />
              )}
            </button>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-7xl px-4 py-8 sm:px-6">{children}</div>
        </main>
      </div>
    </div>
  );
}
