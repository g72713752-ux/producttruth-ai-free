import type { NextApiRequest, NextApiResponse } from 'next';
import { searchReviews } from '@/lib/reviews/hf-duckdb';
import { allowGetOnly, firstQueryValue, sendReviewError } from '@/lib/reviews/http';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!allowGetOnly(req, res)) return;
  try {
    const query = firstQueryValue(req.query.q) ?? firstQueryValue(req.query.query) ?? '';
    const platform = firstQueryValue(req.query.platform);
    const limit = firstQueryValue(req.query.limit);
    const result = await searchReviews(query, {
      ...(platform ? { platform } : {}),
      ...(limit ? { limit } : {}),
    });
    res.setHeader('Cache-Control', 'private, max-age=30, stale-while-revalidate=60');
    res.status(200).json(result);
  } catch (error) {
    sendReviewError(res, error);
  }
}
