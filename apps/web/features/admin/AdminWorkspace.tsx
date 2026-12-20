'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api-client';
import { AppShell } from '@/components/layout/AppShell';
import { Badge, Button, Card, Input } from '@/components/ui/primitives';

export type AdminSection =
  | 'overview'
  | 'users'
  | 'jobs'
  | 'scraping'
  | 'providers'
  | 'quotas'
  | 'usage'
  | 'datasets'
  | 'logs'
  | 'system-health';

const ADMIN_TABS: Array<{ id: AdminSection; href: string; label: string }> = [
  { id: 'overview', href: '/admin/overview', label: 'Overview' },
  { id: 'users', href: '/admin/users', label: 'Users' },
  { id: 'jobs', href: '/admin/jobs', label: 'Jobs' },
  { id: 'scraping', href: '/admin/scraping', label: 'Scraping' },
  { id: 'providers', href: '/admin/providers', label: 'Providers' },
  { id: 'quotas', href: '/admin/quotas', label: 'Quotas' },
  { id: 'usage', href: '/admin/usage', label: 'Usage' },
  { id: 'datasets', href: '/admin/datasets', label: 'Datasets' },
  { id: 'logs', href: '/admin/logs', label: 'Audit Logs' },
  { id: 'system-health', href: '/admin/system-health', label: 'System Health' },
];

export function AdminWorkspace({ activeSection }: { activeSection: AdminSection }) {
  const [overview, setOverview] = useState<{
    totalUsers: number;
    totalJobs: number;
    completedJobs: number;
    failedJobs: number;
    partialJobs: number;
    reviewsCollected: number;
    reviewsQualified: number;
    duplicateRate: number;
    suspiciousRate: number;
    spendTodayUsd: number;
    killSwitch: { enabled: boolean; reason: string | null };
  } | null>(null);
  const [jobs, setJobs] = useState<
    Array<{ id: string; status: string; progress: number; mode: string; created_at: string }>
  >([]);
  const [users, setUsers] = useState<
    Array<{ id: string; email: string; roles: string[]; createdAt: string }>
  >([]);
  const [providers, setProviders] = useState<
    Array<{ providerType: string; providerName: string; enabled: boolean }>
  >([]);
  const [auditLogs, setAuditLogs] = useState<
    Array<{ id: string; action: string; target_type: string; created_at: string }>
  >([]);
  const [health, setHealth] = useState<Record<string, unknown> | null>(null);
  const [killReason, setKillReason] = useState('Maintenance pause');
  const [quotaForm, setQuotaForm] = useState({
    reviewsPerProduct: 20,
    productsPerDay: 2,
    concurrentJobs: 1,
    dailyReviews: 40,
  });
  const [notice, setNotice] = useState<string | null>(null);

  const { user } = useAuth();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setFailure('');
    setNotice(null);
    try {
      await action();
    } catch (e) {
      setFailure(e instanceof Error ? e.message : 'Could not complete the admin request.');
    } finally {
      setBusy(false);
    }
  }
  async function refresh() {
    const [ov, jb, us, pr, lg, hl, quota] = await Promise.all([
      apiFetch<typeof overview>('/admin/overview'),
      apiFetch<{ items: typeof jobs }>('/admin/jobs'),
      apiFetch<{ items: typeof users }>('/admin/users'),
      apiFetch<{ providers: typeof providers }>('/admin/providers'),
      apiFetch<{ items: typeof auditLogs }>('/admin/audit-logs'),
      apiFetch<Record<string, unknown>>('/admin/system-health'),
      apiFetch<{ policy: typeof quotaForm }>('/data-lab/quota'),
    ]);
    setOverview(ov);
    setJobs(jb.items);
    setUsers(us.items);
    setProviders(pr.providers);
    setAuditLogs(lg.items);
    setHealth(hl);
    setQuotaForm({
      reviewsPerProduct: quota.policy.reviewsPerProduct,
      productsPerDay: quota.policy.productsPerDay,
      concurrentJobs: quota.policy.concurrentJobs,
      dailyReviews: quota.policy.dailyReviews,
    });
  }

  useEffect(() => {
    if (user?.role === 'admin') void perform(refresh);
  }, [user]);

  async function toggleKillSwitch(enable: boolean) {
    if (enable) {
      await apiFetch('/admin/scraping/kill-switch', {
        method: 'POST',
        body: JSON.stringify({ reason: killReason }),
      });
      setNotice('Global scraping kill switch activated.');
    } else {
      await apiFetch('/admin/scraping/resume', { method: 'POST' });
      setNotice('Global scraping resumed.');
    }
    await refresh();
  }

  async function handleSaveQuotas(e: React.FormEvent) {
    e.preventDefault();
    await apiFetch('/admin/quotas', {
      method: 'PATCH',
      body: JSON.stringify(quotaForm),
    });
    setNotice('Free-tier quotas updated.');
    await refresh();
  }

  return (
    <AppShell requireAdmin>
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-2xl font-bold">ProductTruth Admin Console</h1>
            <p className="text-xs text-slate-500">
              Operational telemetry, provider health, quota enforcement, and kill-switch controls
            </p>
          </div>
          {overview && (
            <Badge tone={overview.killSwitch.enabled ? 'danger' : 'success'}>
              Scraping: {overview.killSwitch.enabled ? 'KILL SWITCH ACTIVE' : 'Operational'}
            </Badge>
          )}
        </div>

        <nav className="flex flex-wrap gap-1.5 border-b border-slate-200 pb-3 dark:border-slate-800">
          {ADMIN_TABS.map((t) => (
            <Link key={t.id} href={t.href}>
              <Button size="sm" variant={activeSection === t.id ? 'primary' : 'ghost'}>
                {t.label}
              </Button>
            </Link>
          ))}
        </nav>

        {failure && (
          <p className="text-sm text-red-600" role="alert">
            {failure}{' '}
            <button className="underline" onClick={() => perform(refresh)}>
              Retry
            </button>
          </p>
        )}
        {busy && <p role="status">Updating console…</p>}
        {notice && (
          <div className="rounded-lg bg-sky-50 p-3 text-xs text-sky-900 dark:bg-sky-950/40 dark:text-sky-200">
            {notice}
          </div>
        )}

        {overview && (activeSection === 'overview' || activeSection === 'usage') && (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card>
              <div className="text-xs text-slate-500">Users / Jobs</div>
              <div className="mt-1 text-2xl font-bold">
                {overview.totalUsers} / {overview.totalJobs}
              </div>
              <div className="text-xs text-slate-500">
                Completed {overview.completedJobs} • Failed {overview.failedJobs}
              </div>
            </Card>
            <Card>
              <div className="text-xs text-slate-500">Reviews (Collected / Qualified)</div>
              <div className="mt-1 text-2xl font-bold">
                {overview.reviewsCollected} / {overview.reviewsQualified}
              </div>
            </Card>
            <Card>
              <div className="text-xs text-slate-500">Duplicate / Suspicious Rate</div>
              <div className="mt-1 text-2xl font-bold">
                {overview.duplicateRate}% / {overview.suspiciousRate}%
              </div>
            </Card>
            <Card>
              <div className="text-xs text-slate-500">Spend Today (USD)</div>
              <div className="mt-1 text-2xl font-bold">${overview.spendTodayUsd}</div>
            </Card>
          </div>
        )}

        {(activeSection === 'scraping' || activeSection === 'overview') && (
          <Card className="space-y-3">
            <h2 className="text-base font-semibold">Global Scraping Kill Switch</h2>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                value={killReason}
                onChange={(e) => setKillReason(e.target.value)}
                className="max-w-sm"
                placeholder="Reason for kill switch..."
              />
              <Button
                variant="danger"
                size="sm"
                disabled={busy || !overview}
                onClick={() => void perform(() => toggleKillSwitch(true))}
              >
                Activate Kill Switch
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={busy || !overview}
                onClick={() => void perform(() => toggleKillSwitch(false))}
              >
                Resume Scraping
              </Button>
            </div>
          </Card>
        )}

        {(activeSection === 'jobs' || activeSection === 'overview') && (
          <Card className="space-y-3">
            <h2 className="text-base font-semibold">Job Queue Metadata</h2>
            <div className="space-y-2">
              {jobs.slice(0, 12).map((j) => (
                <div
                  key={j.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-800"
                >
                  <div>
                    <span className="font-mono">{j.id}</span> • Mode: {j.mode} • {j.progress}%
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge tone="info">{j.status}</Badge>
                    {j.status === 'FAILED' && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={async () => {
                          await apiFetch(`/admin/jobs/${j.id}/retry`, { method: 'POST' });
                          await refresh();
                        }}
                      >
                        Retry
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </Card>
        )}

        {activeSection === 'quotas' && (
          <Card className="space-y-4">
            <h2 className="text-base font-semibold">Configure Free-Tier Scraping Quotas</h2>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!busy && overview) void perform(() => handleSaveQuotas(e));
              }}
              className="grid gap-3 sm:grid-cols-4"
            >
              <div>
                <label className="text-xs">Reviews / Product</label>
                <Input
                  type="number"
                  value={quotaForm.reviewsPerProduct}
                  onChange={(e) =>
                    setQuotaForm((q) => ({ ...q, reviewsPerProduct: Number(e.target.value) }))
                  }
                />
              </div>
              <div>
                <label className="text-xs">Products / Day</label>
                <Input
                  type="number"
                  value={quotaForm.productsPerDay}
                  onChange={(e) =>
                    setQuotaForm((q) => ({ ...q, productsPerDay: Number(e.target.value) }))
                  }
                />
              </div>
              <div>
                <label className="text-xs">Concurrent Jobs</label>
                <Input
                  type="number"
                  value={quotaForm.concurrentJobs}
                  onChange={(e) =>
                    setQuotaForm((q) => ({ ...q, concurrentJobs: Number(e.target.value) }))
                  }
                />
              </div>
              <div>
                <label className="text-xs">Daily Reviews Cap</label>
                <Input
                  type="number"
                  value={quotaForm.dailyReviews}
                  onChange={(e) =>
                    setQuotaForm((q) => ({ ...q, dailyReviews: Number(e.target.value) }))
                  }
                />
              </div>
              <Button disabled={busy || !overview} type="submit">
                Update Quotas
              </Button>
            </form>
          </Card>
        )}

        {activeSection === 'users' && (
          <Card className="space-y-3">
            <h2 className="text-base font-semibold">Registered Users</h2>
            {users.map((u) => (
              <div
                key={u.id}
                className="flex items-center justify-between rounded border border-slate-200 p-3 text-xs dark:border-slate-800"
              >
                <span>{u.email}</span>
                <Badge tone="neutral">{u.roles.join(', ')}</Badge>
              </div>
            ))}
          </Card>
        )}

        {(activeSection === 'providers' || activeSection === 'datasets') && (
          <Card className="space-y-3">
            <h2 className="text-base font-semibold">Configured Providers</h2>
            {providers.map((p) => (
              <div
                key={`${p.providerType}-${p.providerName}`}
                className="flex items-center justify-between rounded border border-slate-200 p-3 text-xs dark:border-slate-800"
              >
                <span>
                  {p.providerType.toUpperCase()} / {p.providerName}
                </span>
                <Badge tone={p.enabled ? 'success' : 'neutral'}>
                  {p.enabled ? 'Enabled' : 'Disabled'}
                </Badge>
              </div>
            ))}
          </Card>
        )}

        {activeSection === 'logs' && (
          <Card className="space-y-3">
            <h2 className="text-base font-semibold">Administrative Audit Logs</h2>
            {auditLogs.map((l) => (
              <div
                key={l.id}
                className="flex items-center justify-between rounded border border-slate-200 p-3 text-xs dark:border-slate-800"
              >
                <span>
                  {l.action} ({l.target_type})
                </span>
                <span className="text-slate-500">{l.created_at}</span>
              </div>
            ))}
          </Card>
        )}

        {activeSection === 'system-health' && (
          <Card className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">System &amp; Local Chromium Health</h2>
              {Boolean(
                health &&
                typeof health === 'object' &&
                'browser' in health &&
                health.browser &&
                typeof health.browser === 'object' &&
                'healthy' in health.browser,
              ) && (
                <Badge
                  tone={(health!.browser as { healthy: boolean }).healthy ? 'success' : 'danger'}
                >
                  {(health!.browser as { healthy: boolean }).healthy
                    ? 'Browser Ready'
                    : 'Browser Unhealthy'}
                </Badge>
              )}
            </div>
            <pre className="overflow-auto rounded-lg bg-slate-950 p-4 text-xs text-slate-100">
              {JSON.stringify(health, null, 2)}
            </pre>
          </Card>
        )}
      </div>
    </AppShell>
  );
}
