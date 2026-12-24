import { execFileSync } from 'node:child_process';
import { PHASE_PRODUCTION_BUILD, PHASE_DEVELOPMENT_SERVER } from 'next/constants';
export default function config(phase: string) {
  if ([PHASE_PRODUCTION_BUILD, PHASE_DEVELOPMENT_SERVER].includes(phase))
    execFileSync(process.execPath, ['scripts/bundle-api.cjs'], { stdio: 'inherit' });
  return {
    experimental: { cpus: 3 },
    serverExternalPackages: ['@duckdb/node-api', '@duckdb/node-bindings'],
  };
}
