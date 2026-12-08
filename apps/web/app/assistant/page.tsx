'use client';

import React, { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { AppShell } from '@/components/layout/AppShell';
import { Badge, Button, Card, Input } from '@/components/ui/primitives';

interface ProductItem {
  id: string;
  name: string;
}

interface AssistantAnswer {
  conversationId: string;
  message: {
    id: string;
    content: string;
    insufficient_evidence: boolean;
  };
  verifiedCitations: Array<{
    reviewId: string;
    rating: number | null;
    snippet: string;
  }>;
}

export default function AssistantPage() {
  const [products, setProducts] = useState<ProductItem[]>([]);
  const [selectedProductId, setSelectedProductId] = useState('');
  const [question, setQuestion] = useState('');
  const [conversationId, setConversationId] = useState<string | undefined>(undefined);
  const [history, setHistory] = useState<
    Array<{
      question: string;
      answer: string;
      insufficient: boolean;
      citations: AssistantAnswer['verifiedCitations'];
    }>
  >([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    apiFetch<{ items: ProductItem[] }>('/products').then((res) => {
      setProducts(res.items);
      if (res.items[0]) setSelectedProductId(res.items[0].id);
    });
  }, []);

  async function handleAsk(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedProductId || !question.trim()) return;
    setLoading(true);
    try {
      const res = await apiFetch<AssistantAnswer>('/assistant/ask', {
        method: 'POST',
        body: JSON.stringify({
          conversationId,
          productIds: [selectedProductId],
          question,
        }),
      });
      setConversationId(res.conversationId);
      setHistory((prev) => [
        ...prev,
        {
          question,
          answer: res.message.content,
          insufficient: res.message.insufficient_evidence,
          citations: res.verifiedCitations,
        },
      ]);
      setQuestion('');
    } finally {
      setLoading(false);
    }
  }

  return (
    <AppShell>
      <div className="mx-auto max-w-4xl space-y-6">
        <div>
          <h1 className="text-2xl font-bold">Evidence-Grounded Shopping Assistant</h1>
          <p className="text-sm text-slate-500">
            Every claim is backed by stored review citations. Insufficient evidence is reported
            explicitly.
          </p>
        </div>

        <Card className="space-y-4">
          <div className="space-y-1">
            <label htmlFor="assistant-product" className="text-xs font-semibold uppercase">
              Target Product
            </label>
            <select
              id="assistant-product"
              value={selectedProductId}
              onChange={(e) => {
                setSelectedProductId(e.target.value);
                setConversationId(undefined);
              }}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
            >
              {products.length === 0 && <option value="">No analyzed products available</option>}
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <form onSubmit={handleAsk} className="flex gap-2">
            <Input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask about battery life, durability, recent complaints..."
            />
            <Button type="submit" disabled={loading || !selectedProductId}>
              {loading ? 'Analyzing Evidence...' : 'Ask'}
            </Button>
          </form>
        </Card>

        <div className="space-y-4">
          {history.map((turn, idx) => (
            <Card key={idx} className="space-y-3">
              <div className="text-sm font-semibold">Q: {turn.question}</div>
              <p className="text-sm text-slate-700 dark:text-slate-300">{turn.answer}</p>
              {turn.insufficient && <Badge tone="warning">Insufficient Evidence Notice</Badge>}
              {turn.citations.length > 0 && (
                <div className="space-y-1 rounded-lg bg-slate-50 p-3 text-xs dark:bg-slate-800/60">
                  <div className="font-semibold">Verified Review Citations:</div>
                  {turn.citations.map((c) => (
                    <div key={c.reviewId}>
                      • [{c.reviewId.slice(0, 8)}] ({c.rating ?? '?'}★) &ldquo;{c.snippet}&rdquo;
                    </div>
                  ))}
                </div>
              )}
            </Card>
          ))}
        </div>
      </div>
    </AppShell>
  );
}
