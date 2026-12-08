'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  BarChart3,
  CheckCircle2,
  Database,
  Scale,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { Badge, Button, Card, Input } from '@/components/ui/primitives';

export default function LandingPage() {
  const [previewUrl, setPreviewUrl] = useState('https://www.amazon.in/dp/B09XS7JWHH');
  const detectedMarketplace = previewUrl.includes('amazon.')
    ? 'Amazon'
    : previewUrl.includes('flipkart.')
      ? 'Flipkart'
      : 'Enter an Amazon or Flipkart URL';

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <header className="border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-6">
          <div className="flex items-center gap-2 font-bold">
            <BarChart3 className="h-5 w-5 text-sky-600" />
            <span>ProductTruth AI</span>
          </div>
          <nav className="flex items-center gap-3">
            <Link href="/login">
              <Button variant="ghost" size="sm">
                Log In
              </Button>
            </Link>
            <Link href="/signup">
              <Button size="sm">Get Started Free</Button>
            </Link>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-20 px-6 py-16">
        {/* Hero */}
        <section className="grid gap-10 lg:grid-cols-2 lg:items-center">
          <div className="space-y-6">
            <Badge tone="info">Evidence-Backed Product Intelligence</Badge>
            <h1 className="text-4xl font-bold tracking-tight sm:text-5xl">
              Know what buyers actually experience — not just star averages.
            </h1>
            <p className="text-base leading-relaxed text-slate-600 dark:text-slate-400">
              ProductTruth AI separates raw marketplace feedback, deterministic statistics, and AI
              aspect classification into an auditable Product Truth Score with full review
              provenance.
            </p>
            <div className="flex flex-col gap-3 sm:flex-row">
              <Input
                value={previewUrl}
                onChange={(e) => setPreviewUrl(e.target.value)}
                aria-label="Product URL preview"
                placeholder="Paste an Amazon or Flipkart product URL..."
              />
              <Link href={`/analyze?url=${encodeURIComponent(previewUrl)}`}>
                <Button size="lg" className="w-full sm:w-auto">
                  Analyze <ArrowRight className="h-4 w-4" />
                </Button>
              </Link>
            </div>
            <p className="text-xs text-slate-500">
              Detected marketplace: <strong>{detectedMarketplace}</strong> • Supports Amazon
              (IN/US/UK) and Flipkart (IN)
            </p>
          </div>

          {/* Explicitly Labeled Sample Analysis Preview */}
          <Card className="space-y-4 border-sky-200 dark:border-sky-900">
            <div className="flex items-center justify-between">
              <Badge tone="warning">EXPLICITLY LABELED SAMPLE DEMONSTRATION</Badge>
              <span className="text-xs text-slate-500">Score v1.0.0</span>
            </div>
            <div>
              <h2 className="text-lg font-semibold">
                Sample Wireless Noise Cancelling Headphones (Demo Dataset)
              </h2>
              <p className="text-xs text-slate-500">
                22 sample fixture reviews • Not a live marketplace scrape
              </p>
            </div>
            <div className="grid grid-cols-3 gap-3 rounded-lg bg-slate-50 p-4 dark:bg-slate-800/60">
              <div>
                <div className="text-xs text-slate-500">Truth Score</div>
                <div className="text-2xl font-bold text-emerald-600">79.4</div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Confidence</div>
                <div className="text-2xl font-bold">74.2%</div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Suspicion</div>
                <div className="text-sm font-semibold text-emerald-600">LOW</div>
              </div>
            </div>
            <div className="space-y-1.5 text-xs text-slate-600 dark:text-slate-300">
              <div>• Battery satisfaction: 91/100 (8 positive mentions)</div>
              <div>• Audio &amp; ANC: 86/100 (7 positive, 1 mixed)</div>
              <div>• Reported concern: Earcup warmth &amp; touch sensor sensitivity in cold</div>
            </div>
          </Card>
        </section>

        {/* Truth Score Formula */}
        <section className="space-y-6">
          <div className="max-w-2xl space-y-2">
            <h2 className="text-2xl font-bold">How the Deterministic Truth Score Works</h2>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              AI classifies review sentiment and aspects, but never invents the final score. Every
              score is reproducible from stored inputs using versioned deterministic weights.
            </p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            {[
              ['Customer Experience', '35%', 'Blends normalized ratings with text sentiment'],
              ['Aspect Satisfaction', '25%', 'Category-specific attributes weighted by support'],
              [
                'Experience Consistency',
                '15%',
                'Measures rating dispersion (separate from positivity)',
              ],
              ['Recent Experience', '15%', 'Explicit 90-day window; marked unavailable if sparse'],
              ['Evidence Quality', '10%', 'Completeness, specificity, and duplicate filtering'],
            ].map(([title, weight, desc]) => (
              <Card key={title} className="space-y-2">
                <div className="text-xs font-semibold text-sky-600">{weight}</div>
                <h3 className="font-semibold">{title}</h3>
                <p className="text-xs text-slate-600 dark:text-slate-400">{desc}</p>
              </Card>
            ))}
          </div>
        </section>

        {/* Features */}
        <section className="grid gap-6 md:grid-cols-3">
          <Card className="space-y-2">
            <ShieldCheck className="h-6 w-6 text-emerald-600" />
            <h3 className="font-semibold">Transparent Suspicious-Pattern Signals</h3>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Flags repeated promotional templates, duplicate clusters, review bursts, and
              rating-text contradictions without unverified accusations.
            </p>
          </Card>
          <Card className="space-y-2">
            <Scale className="h-6 w-6 text-sky-600" />
            <h3 className="font-semibold">Evidence-Backed Product Comparison</h3>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Compare compatible products side by side across Truth Score, evidence confidence,
              aspect scores, and recurring complaints.
            </p>
          </Card>
          <Card className="space-y-2">
            <Database className="h-6 w-6 text-amber-600" />
            <h3 className="font-semibold">ProductTruth Data Lab</h3>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Explore sample datasets without API keys or run quota-controlled Stagehand browser
              collection with full provenance exports.
            </p>
          </Card>
        </section>

        {/* FAQ & CTA */}
        <section className="grid gap-8 md:grid-cols-2">
          <div className="space-y-4">
            <h2 className="text-2xl font-bold">Frequently Asked Questions</h2>
            <div className="space-y-3 text-sm">
              <div>
                <h3 className="font-semibold">
                  Does ProductTruth AI invent or summarize unverified claims?
                </h3>
                <p className="text-slate-600 dark:text-slate-400">
                  No. Every insight and assistant answer cites persisted review IDs, and products
                  with fewer than 10 qualified reviews are marked ineligible rather than scored.
                </p>
              </div>
              <div>
                <h3 className="font-semibold">
                  Can I test the platform without external AI or cloud browser keys?
                </h3>
                <p className="text-slate-600 dark:text-slate-400">
                  Yes. Sample Mode in both the Analyzer and Data Lab runs the complete
                  normalization, quality, intelligence, and scoring pipeline on labeled fixture
                  datasets, and Stagehand supports local Chromium execution.
                </p>
              </div>
            </div>
          </div>

          <Card className="flex flex-col justify-between space-y-4 bg-slate-900 text-white dark:bg-slate-800">
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-sky-400">
                <Sparkles className="h-4 w-4" />
                <span className="text-xs font-semibold uppercase">
                  Ready to Inspect Real Evidence
                </span>
              </div>
              <h2 className="text-2xl font-bold">Create your ProductTruth AI account</h2>
              <p className="text-sm text-slate-300">
                Run sample analyses immediately or configure Stagehand browser scraping &amp; AI
                providers for production intelligence.
              </p>
            </div>
            <div className="flex items-center gap-3">
              <Link href="/signup">
                <Button className="bg-sky-500 text-slate-950 hover:bg-sky-400">
                  Create Free Account
                </Button>
              </Link>
              <span className="flex items-center gap-1 text-xs text-slate-300">
                <CheckCircle2 className="h-4 w-4 text-emerald-400" /> No credit card required
              </span>
            </div>
          </Card>
        </section>
      </main>
    </div>
  );
}
