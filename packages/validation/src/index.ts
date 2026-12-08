import { z } from 'zod';
import { ANALYSIS_MODES, SUPPORTED_MARKETPLACES } from '@producttruth/shared-contracts';

export const AnalyzeProductRequestSchema = z.object({
  url: z.string().trim().min(10).max(2048),
  mode: z.enum(ANALYSIS_MODES).default('standard'),
  reviewLimit: z.number().int().min(10).max(200).default(20),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
});

export type AnalyzeProductRequest = z.infer<typeof AnalyzeProductRequestSchema>;

export const PaginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export type PaginationQuery = z.infer<typeof PaginationQuerySchema>;

export const MarketplaceFilterSchema = z.enum(SUPPORTED_MARKETPLACES);
