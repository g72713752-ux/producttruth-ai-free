import type { NextApiRequest, NextApiResponse } from 'next';
import { getProductReviewStats } from '@/lib/reviews/hf-duckdb';
import { allowGetOnly, firstQueryValue, sendReviewError } from '@/lib/reviews/http';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!allowGetOnly(req, res)) return;
  try {
    const platform = firstQueryValue(req.query.platform) ?? '';
    const productId = firstQueryValue(req.query.productId) ?? '';
    const result = await getProductReviewStats(platform, productId);
    res.setHeader('Cache-Control', 'private, max-age=60, stale-while-revalidate=120');
    res.status(200).json(result);
  } catch (error) {
    sendReviewError(res, error);
  }
}
