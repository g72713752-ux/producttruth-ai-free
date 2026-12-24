import type { NextApiRequest, NextApiResponse } from 'next';
import { getReviewsByProduct } from '@/lib/reviews/hf-duckdb';
import { allowGetOnly, firstQueryValue, sendReviewError } from '@/lib/reviews/http';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!allowGetOnly(req, res)) return;
  try {
    const platform = firstQueryValue(req.query.platform) ?? '';
    const productId = firstQueryValue(req.query.productId) ?? '';
    const result = await getReviewsByProduct(platform, productId, {
      page: firstQueryValue(req.query.page),
      limit: firstQueryValue(req.query.limit),
      minRating: firstQueryValue(req.query.minRating),
      sortBy: firstQueryValue(req.query.sortBy),
    });
    res.setHeader('Cache-Control', 'private, max-age=30, stale-while-revalidate=60');
    res.status(200).json(result);
  } catch (error) {
    sendReviewError(res, error);
  }
}
