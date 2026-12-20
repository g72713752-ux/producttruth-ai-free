import { createHash } from 'node:crypto';

export function computePageFingerprint(params: {
  url: string;
  title: string;
  reviewSnippets: string[];
}): string {
  // Hash extracted review content independently of page query params when reviews exist,
  // so repeated pages returning identical reviews (?page=2, ?page=3) terminate cleanly.
  const normalized =
    params.reviewSnippets.length > 0
      ? params.reviewSnippets.map((s) => s.trim().replace(/\s+/g, ' ').slice(0, 160)).join('|')
      : [params.url.split('#')[0] ?? params.url, params.title.trim()].join('|');
  return createHash('sha256').update(normalized).digest('hex');
}

export function computeEvidenceHash(text: string): string {
  return createHash('sha256').update(text.trim().replace(/\s+/g, ' ')).digest('hex');
}
