import { spawnSync } from 'node:child_process';
import { existsSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = process.cwd();
const outPath = resolve(root, 'packages/database-types/src/generated.ts');
const tmpPath = `${outPath}.tmp`;

try {
  const result = spawnSync('pnpm', ['exec', 'supabase', 'gen', 'types', 'typescript', '--local'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  if (result.status !== 0 || !result.stdout || !result.stdout.trim()) {
    throw new Error(
      `supabase gen types failed (exit ${result.status ?? 'null'}): ${result.error?.message ?? 'empty output'}`,
    );
  }
  writeFileSync(tmpPath, result.stdout, 'utf8');
  renameSync(tmpPath, outPath);
  console.log(`Generated Supabase types at ${outPath}`);
} catch (error) {
  rmSync(tmpPath, { force: true });
  console.error(
    'Failed to run `supabase gen types typescript --local`. Ensure Docker and local Supabase are running (`pnpm supabase:start`).',
  );
  if (error instanceof Error && error.message) console.error(error.message);
  if (existsSync(outPath)) {
    console.log(`Existing generated types preserved at ${outPath}.`);
  }
  process.exit(1);
}
