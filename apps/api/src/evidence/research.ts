import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { MAX_EVIDENCE_REVIEWS, type EvidenceReviewRecord as RecordRow } from './evidence.types';
import { extractResearchKeywords } from './evidence.service';
import type { Marketplace } from '@producttruth/shared-contracts';

const paths = {
  amazon: 'amazon/sony-wh1000xm5-sample.json',
  flipkart: 'flipkart/nothing-phone-2a-sample.json',
};
const fixtureSchema = z.object({
  isSample: z.literal(true),
  marketplace: z.enum(['amazon', 'flipkart']),
  productName: z.string(),
  productExternalId: z.string(),
  reviews: z.array(
    z.object({
      reviewId: z.string(),
      title: z.string(),
      text: z.string(),
      rating: z.number(),
      reviewDate: z.string(),
      verifiedPurchase: z.boolean().nullable().optional(),
    }),
  ),
});
export function sample(source: Marketplace): RecordRow[] {
  const fixture = paths[source];
  const file = [
    resolve(process.cwd(), 'fixtures', fixture),
    resolve(process.cwd(), '../../fixtures', fixture),
  ].find(existsSync);
  if (!file) throw new Error(`Sample fixture for ${source} is unavailable.`);
  const f = fixtureSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  if (f.marketplace !== source) throw Error('Invalid fixture provenance');
  return f.reviews.map((r) => ({
    reviewId: r.reviewId,
    sourceId: source,
    productName: f.productName,
    productId: f.productExternalId,
    rating: r.rating,
    reviewDate: r.reviewDate,
    snippet: r.title + '. ' + r.text,
    verifiedPurchase: r.verifiedPurchase ?? null,
    sourceUrl: null,
    isSample: true,
    overlap: 0,
  }));
}
const themes: [string, RegExp][] = [
  ['Battery life', /battery|charge|charging/i],
  ['Sound', /audio|bass|sound|music/i],
  ['Noise cancellation', /anc\b|noise|cancellation/i],
  ['Comfort', /comfort|earcup|headband|fit\b/i],
  ['Camera', /camera|photo|video/i],
  ['Display', /display|screen|amoled/i],
  ['Heat', /heat|warm|thermal/i],
  ['Connectivity', /connection|bluetooth|disconnect|pairing/i],
  ['Performance', /lag|performance|speed|gaming/i],
  ['Value', /price|value|expensive/i],
  ['Durability', /broke|broken|durability|hinge|crack/i],
];
export function plan(question: string, previous: string, selected: Marketplace[] = []) {
  const q = question.toLowerCase().replace(/https?:\/\/\S+/g, '');
  const prior = previous.toLowerCase();
  const comparison = /compare|versus|\bvs\b|both|difference/.test(q);
  const explicitSample = /\b(sample|demo|synthetic|fixture)s?\b/.test(q);
  const follow =
    /\b(it|its|that|them|their|these|those|previous|first|second|both|more)\b|^what about|^and |^how about|^(weaknesses|strengths|complaints|why|battery|camera|display)\??$/.test(
      q,
    );
  const useSample =
    explicitSample || (follow && /\b(sample|demo|synthetic|fixture)s?\b/.test(prior));
  const identify = (s: string): Marketplace[] => [
    ...(/amazon/.test(s) || (useSample && /headphones|headset|\bfirst\b/.test(s))
      ? ['amazon' as const]
      : []),
    ...(/flipkart/.test(s) || (useSample && /\b(smart)?phones?\b|\bsecond\b/.test(s))
      ? ['flipkart' as const]
      : []),
  ];
  let targets = identify(q);
  if (!targets.length && follow && !comparison) targets = identify(prior);
  const sources = (selected.length ? selected : (['amazon', 'flipkart'] as Marketplace[])).filter(
    (s) => !targets.length || targets.includes(s),
  );
  const topic = themes.filter(([, re]) => re.test(q));
  const neg =
    /complaint|weak|bad|poor|problem|issue|negative|drawback|pain point|dislike|worst|cons\b/i.test(
      q,
    );
  const pos = /strength|best|positive|praise|pros\b/i.test(q);
  const negative = neg && !pos,
    positive = pos && !neg;
  return {
    sources: [...new Set(sources)],
    useSample,
    comparison,
    follow,
    topic,
    negative,
    positive,
    keywords: extractResearchKeywords(q),
  };
}
type Plan = ReturnType<typeof plan>;
const rowSchema = z
  .object({
    reviewId: z.string().min(1),
    sourceId: z.enum(['amazon', 'flipkart']),
    productId: z.string(),
    productName: z.string(),
    snippet: z.string().trim().min(1),
    rating: z.number().min(0).max(5).nullable(),
    isSample: z.boolean(),
  })
  .passthrough();
export function validateRecords(rows: RecordRow[], p: Plan) {
  const seen = new Set<string>();
  const ids = new Set<string>();
  const valid = rows.filter((r) => {
    if (!rowSchema.safeParse(r).success || !p.sources.includes(r.sourceId)) return false;
    const fingerprint = r.snippet.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    if (seen.has(fingerprint) || ids.has(r.reviewId)) return false;
    if (p.topic.length && !p.topic.some(([, re]) => re.test(r.snippet))) return false;
    if ((p.negative && (r.rating ?? 5) > 3) || (p.positive && (r.rating ?? 0) < 4)) return false;
    seen.add(fingerprint);
    ids.add(r.reviewId);
    return true;
  });
  if (valid.length <= MAX_EVIDENCE_REVIEWS) return valid;
  const groups = new Map<string, RecordRow[]>();
  for (const row of valid) {
    const key = row.productId + ':' + row.sourceId;
    const bucket = groups.get(key) ?? [];
    bucket.push(row);
    groups.set(key, bucket);
  }
  for (const group of groups.values()) {
    group.sort(
      (a, b) =>
        b.overlap - a.overlap ||
        (b.qualityScore ?? 0) - (a.qualityScore ?? 0) ||
        b.snippet.length - a.snippet.length,
    );
  }
  const balanced: RecordRow[] = [];
  for (let i = 0; balanced.length < MAX_EVIDENCE_REVIEWS; i++)
    for (const group of groups.values())
      if (group[i] && balanced.length < MAX_EVIDENCE_REVIEWS) balanced.push(group[i]!);
  return balanced;
}
const clean = (s: string) => s.replace(/[\u005B*`<>_#|\\]/g, '').replace(/\s+/g, ' ');
export function report(rows: RecordRow[], p: Plan, brief: boolean) {
  if (!rows.length) return '';
  const groups = [...new Set(rows.map((r) => r.productId + ':' + r.sourceId))];
  const output = [
    rows.some((r) => r.isSample)
      ? '**Synthetic sample included** — not verified customer feedback.'
      : '**Stored review evidence**',
  ];
  const ref = (r: RecordRow) => `[${rows.indexOf(r) + 1}]`;
  const means: number[] = [];
  for (const id of groups) {
    const records = rows.filter((r) => r.productId + ':' + r.sourceId === id);
    const first = records[0]!;
    const ratings = records.flatMap((r) => (r.rating === null ? [] : [r.rating]));
    const mean = ratings.reduce((a, b) => a + b, 0) / ratings.length;
    means.push(mean);
    const high = records.filter((r) => Number(r.rating) >= 4),
      low = records.filter((r) => r.rating !== null && r.rating <= 2);
    output.push(
      `### ${clean(first.productName)} · ${first.sourceId === 'amazon' ? 'Amazon' : 'Flipkart'}`,
      `**${records.length} matching review${records.length === 1 ? '' : 's'}**${ratings.length ? ` · ${mean.toFixed(1)}/5 average · ${high.length} positive (4–5★), ${low.length} critical (1–2★)` : ''}. ${records.map(ref).join(' ')}`,
    );
    const frequent = themes
      .map(([label, re]) => ({ label, matches: records.filter((r) => re.test(r.snippet)) }))
      .filter((x) => x.matches.length >= 2)
      .sort((a, b) => b.matches.length - a.matches.length)
      .slice(0, brief ? 1 : 3);
    if (!brief && high.length && low.length) {
      const conflict = themes.find(
        ([, re]) => high.some((r) => re.test(r.snippet)) && low.some((r) => re.test(r.snippet)),
      );
      if (conflict)
        output.push(
          `**Mixed evidence:** ${conflict[0]} appears in both high-rated ${ref(high.find((r) => conflict[1].test(r.snippet))!)} and low-rated ${ref(low.find((r) => conflict[1].test(r.snippet))!)} reviews. Ratings describe the whole product, not necessarily this feature.`,
        );
    }
    if (frequent.length)
      output.push(
        '**Recurring topics**\n' +
          frequent
            .map(
              (x) =>
                `- ${x.label}: ${x.matches.length} mentions ${x.matches.slice(0, 2).map(ref).join(' ')}`,
            )
            .join('\n'),
      );
    const examples = [high[0], low[0], records.find((r) => r.rating === 3)].filter(
      (r): r is RecordRow => !!r,
    );
    if (examples.length)
      output.push(
        '**Reported opinions**\n' +
          examples
            .slice(0, brief ? 1 : 3)
            .map(
              (r) =>
                `- ${r.rating}★ “${clean(r.snippet).slice(0, 180)}${clean(r.snippet).length > 180 ? '…' : ''}” ${ref(r)}`,
            )
            .join('\n'),
      );
    if (high.length && low.length)
      output.push('Ratings disagree: both favorable and critical experiences appear in this set.');
  }
  if (p.comparison && groups.length < 2)
    output.push('**Incomplete comparison:** only one product and source combination matched.');
  if (groups.length === 2 && means.every(Number.isFinite))
    output.push(
      `**Comparison:** The average ratings differ by ${Math.abs(means[0]! - means[1]!).toFixed(1)} points. These are separate review sets, not independent confirmation or a controlled test.`,
    );
  output.push(
    '**Interpretation** — ' +
      (rows.some((r) => r.isSample)
        ? 'Use these patterns to frame questions, not to make a purchase decision.'
        : p.negative || p.positive
          ? 'The selection is filtered by rating and cannot establish how common these opinions are.'
          : 'These selected reviews may not represent all buyers. Check recent reviews, price and warranty before deciding.'),
  );
  return output.join('\n\n');
}
