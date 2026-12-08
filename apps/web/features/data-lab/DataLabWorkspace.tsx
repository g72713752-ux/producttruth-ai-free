'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { apiFetch, getApiBaseUrl, getStoredToken } from '@/lib/api-client';
import { AppShell } from '@/components/layout/AppShell';
import { Badge, Button, Card, Input } from '@/components/ui/primitives';

export type DataLabTab =
  | 'overview'
  | 'datasets'
  | 'scraper'
  | 'explorer'
  | 'playground'
  | 'history'
  | 'exports'
  | 'settings';

const DATA_LAB_TABS: Array<{ id: DataLabTab; href: string; label: string }> = [
  { id: 'overview', href: '/data-lab', label: 'Overview' },
  { id: 'datasets', href: '/data-lab/datasets', label: 'Datasets' },
  { id: 'scraper', href: '/data-lab/scraper', label: 'Scraper' },
  { id: 'explorer', href: '/data-lab/explorer', label: 'Explorer' },
  { id: 'playground', href: '/data-lab/playground', label: 'Playground' },
  { id: 'history', href: '/data-lab/history', label: 'History' },
  { id: 'exports', href: '/data-lab/exports', label: 'Exports' },
  { id: 'settings', href: '/data-lab/settings', label: 'BYOK Settings' },
];

interface DatasetSummary {
  id: string;
  name: string;
  description: string | null;
  marketplace: string;
  mode: string;
  is_sample: boolean;
  review_count: number;
}

interface QuotaInfo {
  policy: {
    reviewsPerProduct: number;
    productsPerDay: number;
    concurrentJobs: number;
    dailyReviews: number;
  };
  usageToday: {
    productsScrapedToday: number;
    reviewsScrapedToday: number;
    activeConcurrentJobs: number;
  };
  globalBudgetUsd: number;
  globalSpendTodayUsd: number;
  killSwitchEnabled: boolean;
  byokConfigured: boolean;
  byokMaskedHint: string | null;
  encryptionAvailable: boolean;
}

export function DataLabWorkspace({ activeTab }: { activeTab: DataLabTab }) {
  const [quota, setQuota] = useState<QuotaInfo | null>(null);
  const [datasets, setDatasets] = useState<DatasetSummary[]>([]);
  const [selectedDatasetId, setSelectedDatasetId] = useState('');
  const [datasetPreview, setDatasetPreview] = useState<{
    records: Record<string, unknown>[];
    csvPreview: string;
  } | null>(null);
  const [previewFormat, setPreviewFormat] = useState<'json' | 'csv'>('json');
  const [searchFilter, setSearchFilter] = useState('');
  const [scrapeUrl, setScrapeUrl] = useState('https://www.amazon.in/dp/B09XS7JWHH');
  const [scrapeMode, setScrapeMode] = useState<'sample' | 'standard' | 'byok'>('sample');
  const [scrapeLimit, setScrapeLimit] = useState(20);
  const [scrapeStatus, setScrapeStatus] = useState<string | null>(null);
  const [history, setHistory] = useState<{
    jobs: Array<{ id: string; mode: string; status: string; progress: number; created_at: string }>;
  }>({ jobs: [] });
  const [byokToken, setByokToken] = useState('');
  const [byokConsent, setByokConsent] = useState(false);
  const [byokMessage, setByokMessage] = useState<string | null>(null);
  const [exportMessage, setExportMessage] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([
      apiFetch<QuotaInfo>('/data-lab/quota'),
      apiFetch<{ items: DatasetSummary[] }>('/data-lab/datasets'),
      apiFetch<{ jobs: typeof history.jobs }>('/data-lab/history'),
    ]).then(([q, d, h]) => {
      setQuota(q);
      setDatasets(d.items);
      if (d.items[0]) setSelectedDatasetId(d.items[0].id);
      setHistory(h);
    });
  }, []);

  useEffect(() => {
    if (!selectedDatasetId) return;
    apiFetch<{ records: Record<string, unknown>[]; csvPreview: string }>(
      `/data-lab/datasets/${selectedDatasetId}`,
    ).then(setDatasetPreview);
  }, [selectedDatasetId]);

  async function handleRunScrape(e: React.FormEvent) {
    e.preventDefault();
    setScrapeStatus(null);
    try {
      const res = await apiFetch<{ jobId: string; status: string }>('/data-lab/scrape', {
        method: 'POST',
        body: JSON.stringify({ url: scrapeUrl, mode: scrapeMode, reviewLimit: scrapeLimit }),
      });
      setScrapeStatus(`Job ${res.jobId} queued (${res.status}).`);
    } catch (err) {
      setScrapeStatus(err instanceof Error ? err.message : 'Scrape blocked');
    }
  }

  async function handleExport(format: 'json' | 'csv') {
    if (!selectedDatasetId) return;
    const res = await apiFetch<{ exportId: string; filename: string; downloadPath: string }>(
      '/data-lab/export',
      {
        method: 'POST',
        body: JSON.stringify({ datasetId: selectedDatasetId, format }),
      },
    );
    const token = getStoredToken();
    const apiOrigin = getApiBaseUrl().replace(/\/api\/v1$/, '');
    const dl = await fetch(`${apiOrigin}${res.downloadPath}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    const text = await dl.text();
    const blob = new Blob([text], { type: format === 'csv' ? 'text/csv' : 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = res.filename;
    a.click();
    URL.revokeObjectURL(url);
    setExportMessage(`Exported ${res.filename}`);
  }

  async function handleSaveByok(e: React.FormEvent) {
    e.preventDefault();
    setByokMessage(null);
    try {
      const res = await apiFetch<{ maskedHint: string }>('/data-lab/credentials/apify', {
        method: 'POST',
        body: JSON.stringify({ apiToken: byokToken, consentAccepted: byokConsent }),
      });
      setByokToken('');
      setByokMessage(`Saved encrypted Apify key (${res.maskedHint}).`);
      const q = await apiFetch<QuotaInfo>('/data-lab/quota');
      setQuota(q);
    } catch (err) {
      setByokMessage(err instanceof Error ? err.message : 'Failed to store credential');
    }
  }

  async function handleDeleteByok() {
    await apiFetch('/data-lab/credentials/apify', { method: 'DELETE' });
    const q = await apiFetch<QuotaInfo>('/data-lab/quota');
    setQuota(q);
    setByokMessage('BYOK Apify credential deleted.');
  }

  const filteredRecords = (datasetPreview?.records ?? []).filter((r) =>
    searchFilter ? JSON.stringify(r).toLowerCase().includes(searchFilter.toLowerCase()) : true,
  );

  return (
    <AppShell>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold">ProductTruth Data Lab</h1>
          <p className="text-sm text-slate-500">
            Explore explicitly labeled sample datasets, test quota-controlled live scraping, or
            connect an encrypted BYOK Apify credential.
          </p>
        </div>

        <nav className="flex flex-wrap gap-1.5 border-b border-slate-200 pb-3 dark:border-slate-800">
          {DATA_LAB_TABS.map((t) => (
            <Link key={t.id} href={t.href}>
              <Button size="sm" variant={activeTab === t.id ? 'primary' : 'ghost'}>
                {t.label}
              </Button>
            </Link>
          ))}
        </nav>

        {quota && (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card>
              <div className="text-xs text-slate-500">Mode 1: Sample Data</div>
              <div className="mt-1 font-semibold text-emerald-600">Always Available</div>
              <div className="text-xs text-slate-500">No external API keys required</div>
            </Card>
            <Card>
              <div className="text-xs text-slate-500">Mode 2: Free Live Quota</div>
              <div className="mt-1 text-lg font-bold">
                {quota.usageToday.productsScrapedToday} / {quota.policy.productsPerDay} products
              </div>
              <div className="text-xs text-slate-500">
                Max {quota.policy.reviewsPerProduct}/product •{' '}
                {quota.usageToday.reviewsScrapedToday}/{quota.policy.dailyReviews} daily
              </div>
            </Card>
            <Card>
              <div className="text-xs text-slate-500">Mode 3: BYOK Apify</div>
              <div className="mt-1 font-semibold">
                {quota.byokConfigured ? `Connected (${quota.byokMaskedHint})` : 'Not Connected'}
              </div>
              <div className="text-xs text-slate-500">
                Encryption: {quota.encryptionAvailable ? 'AES-256-GCM Ready' : 'Key Unconfigured'}
              </div>
            </Card>
            <Card>
              <div className="text-xs text-slate-500">Global Kill Switch</div>
              <div className="mt-1 font-semibold">
                {quota.killSwitchEnabled ? 'PAUSED' : 'Operational'}
              </div>
              <div className="text-xs text-slate-500">
                Spend today: ${quota.globalSpendTodayUsd} / ${quota.globalBudgetUsd}
              </div>
            </Card>
          </div>
        )}

        {(activeTab === 'overview' || activeTab === 'datasets') && (
          <Card className="space-y-4">
            <h2 className="text-lg font-semibold">Available Datasets</h2>
            <div className="grid gap-3 md:grid-cols-2">
              {datasets.map((d) => (
                <div
                  key={d.id}
                  className="flex flex-col justify-between gap-2 rounded-lg border border-slate-200 p-4 dark:border-slate-800"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <Badge tone={d.is_sample ? 'warning' : 'info'}>
                        {d.is_sample ? 'SAMPLE DATA' : d.mode.toUpperCase()}
                      </Badge>
                      <Badge tone="neutral">{d.marketplace.toUpperCase()}</Badge>
                    </div>
                    <h3 className="mt-2 font-semibold">{d.name}</h3>
                    <p className="text-xs text-slate-500">{d.description}</p>
                  </div>
                  <div className="flex items-center justify-between pt-2 text-xs">
                    <span>{d.review_count} records</span>
                    <Button size="sm" variant="outline" onClick={() => setSelectedDatasetId(d.id)}>
                      Inspect Records
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </Card>
        )}

        {(activeTab === 'scraper' || activeTab === 'playground' || activeTab === 'overview') && (
          <Card className="space-y-4">
            <h2 className="text-lg font-semibold">Collection &amp; Truth Engine Playground</h2>
            <form onSubmit={handleRunScrape} className="grid gap-3 md:grid-cols-4">
              <Input
                value={scrapeUrl}
                onChange={(e) => setScrapeUrl(e.target.value)}
                placeholder="Amazon or Flipkart URL"
                className="md:col-span-2"
              />
              <select
                value={scrapeMode}
                onChange={(e) => setScrapeMode(e.target.value as 'sample' | 'standard' | 'byok')}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="sample">Sample Mode</option>
                <option value="standard">Free Live Scraping</option>
                <option value="byok">BYOK Apify</option>
              </select>
              <Button type="submit">Run Pipeline</Button>
            </form>
            <div className="flex items-center gap-3 text-xs">
              <label htmlFor="dl-limit">Limit:</label>
              <input
                id="dl-limit"
                type="number"
                min={10}
                max={100}
                value={scrapeLimit}
                onChange={(e) => setScrapeLimit(Number(e.target.value))}
                className="w-20 rounded border border-slate-300 px-2 py-1 dark:border-slate-700 dark:bg-slate-950"
              />
              {scrapeStatus && <span className="font-medium text-sky-600">{scrapeStatus}</span>}
            </div>
          </Card>
        )}

        {(activeTab === 'explorer' || activeTab === 'exports' || activeTab === 'datasets') && (
          <Card className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-semibold">Dataset Explorer &amp; Export</h2>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" onClick={() => setPreviewFormat('json')}>
                  JSON Preview
                </Button>
                <Button size="sm" variant="outline" onClick={() => setPreviewFormat('csv')}>
                  CSV Preview
                </Button>
                <Button size="sm" onClick={() => void handleExport('json')}>
                  Export JSON
                </Button>
                <Button size="sm" variant="secondary" onClick={() => void handleExport('csv')}>
                  Export CSV
                </Button>
              </div>
            </div>
            {exportMessage && <p className="text-xs text-emerald-600">{exportMessage}</p>}
            <Input
              value={searchFilter}
              onChange={(e) => setSearchFilter(e.target.value)}
              placeholder="Filter records by keyword..."
            />
            <pre className="max-h-96 overflow-auto rounded-lg bg-slate-950 p-4 text-xs text-slate-100">
              {previewFormat === 'json'
                ? JSON.stringify(filteredRecords.slice(0, 10), null, 2)
                : (datasetPreview?.csvPreview ?? '')}
            </pre>
          </Card>
        )}

        {activeTab === 'history' && (
          <Card className="space-y-3">
            <h2 className="text-lg font-semibold">Data Lab Execution History</h2>
            {history.jobs.length === 0 ? (
              <p className="text-sm text-slate-500">No collection jobs recorded yet.</p>
            ) : (
              <ul className="space-y-2 text-sm">
                {history.jobs.map((j) => (
                  <li
                    key={j.id}
                    className="flex items-center justify-between rounded-lg border border-slate-200 p-3 dark:border-slate-800"
                  >
                    <Link href={`/analysis/${j.id}`} className="font-mono text-xs hover:underline">
                      {j.id}
                    </Link>
                    <div className="flex items-center gap-2">
                      <Badge tone="neutral">{j.mode}</Badge>
                      <Badge tone="info">{j.status}</Badge>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        )}

        {activeTab === 'settings' && (
          <Card className="space-y-4">
            <h2 className="text-lg font-semibold">Bring Your Own Apify Account (BYOK)</h2>
            <p className="text-xs text-slate-500">
              Credentials are encrypted server-side with AES-256-GCM, masked in all responses, and
              restricted strictly to approved ProductTruth Actors.
            </p>
            <form onSubmit={handleSaveByok} className="space-y-3">
              <Input
                type="password"
                value={byokToken}
                onChange={(e) => setByokToken(e.target.value)}
                placeholder="apify_api_..."
                required
              />
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={byokConsent}
                  onChange={(e) => setByokConsent(e.target.checked)}
                />
                I consent to encrypted server-side storage and approved Actor execution on my Apify
                account.
              </label>
              <div className="flex gap-2">
                <Button type="submit" disabled={!byokConsent || !byokToken}>
                  Save Encrypted Token
                </Button>
                {quota?.byokConfigured && (
                  <Button type="button" variant="danger" onClick={handleDeleteByok}>
                    Disconnect Credential
                  </Button>
                )}
              </div>
              {byokMessage && <p className="text-xs text-sky-600">{byokMessage}</p>}
            </form>
          </Card>
        )}
      </div>
    </AppShell>
  );
}
