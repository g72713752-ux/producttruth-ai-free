import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  serverExternalPackages: ['@duckdb/node-api', '@duckdb/node-bindings'],
  allowedDevOrigins:
    process.env.NEXT_ALLOWED_DEV_ORIGINS?.split(',')
      .map((origin) => origin.trim())
      .filter(Boolean) ?? [],
  async rewrites() {
    const base = process.env.API_INTERNAL_URL || 'http://127.0.0.1:4000';
    return [{ source: '/api/v1/:path*', destination: `${base}/api/v1/:path*` }];
  },
  transpilePackages: [
    '@producttruth/shared-contracts',
    '@producttruth/validation',
    '@producttruth/scoring-engine',
  ],
};

export default nextConfig;
