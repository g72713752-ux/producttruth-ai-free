import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  transpilePackages: [
    '@producttruth/shared-contracts',
    '@producttruth/validation',
    '@producttruth/scoring-engine',
  ],
};

export default nextConfig;
