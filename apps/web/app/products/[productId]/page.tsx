'use client';

import React, { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { apiFetch } from '@/lib/api-client';
import { AppShell } from '@/components/layout/AppShell';
import { ProductReport, type ReportPayload } from '@/components/report/ProductReport';
import { Card, Skeleton } from '@/components/ui/primitives';

export default function ProductReportPage() {
  const params = useParams<{ productId: string }>()!;
  const [report, setReport] = useState<ReportPayload | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<ReportPayload>(`/products/${params.productId}/report`)
      .then(setReport)
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load report'));
  }, [params.productId]);

  async function handleSave() {
    setError(null);
    try {
      await apiFetch(`/products/${params.productId}/save`, { method: 'POST' });
      setNotice('Product saved to your dashboard.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save product.');
    }
  }

  return (
    <AppShell>
      {notice && (
        <div className="mb-4 rounded-lg bg-emerald-50 p-3 text-xs text-emerald-800">{notice}</div>
      )}
      {error && <Card className="border-red-300 bg-red-50 text-sm text-red-700">{error}</Card>}
      {!report && !error ? (
        <div className="space-y-4">
          <Skeleton className="h-28" />
          <Skeleton className="h-64" />
        </div>
      ) : (
        report && <ProductReport report={report} onSaveToggle={handleSave} />
      )}
    </AppShell>
  );
}
