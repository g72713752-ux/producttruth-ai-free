import type { NextApiResponse } from 'next';
import { toReviewQueryError } from './hf-duckdb';

export function firstQueryValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export function allowGetOnly(req: { method?: string }, res: NextApiResponse): boolean {
  if (req.method === 'GET') return true;
  res.setHeader('Allow', 'GET');
  res.status(405).json({ errorCode: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.' });
  return false;
}

export function sendReviewError(res: NextApiResponse, error: unknown): void {
  const mapped = toReviewQueryError(error);
  res.status(mapped.status).json({ errorCode: mapped.code, message: mapped.message });
}
