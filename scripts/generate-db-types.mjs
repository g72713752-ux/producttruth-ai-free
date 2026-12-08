import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const root = process.cwd();
const outPath = resolve(root, 'packages/database-types/src/generated.ts');

try {
  execSync(`pnpm exec supabase gen types typescript --local > "${outPath}"`, {
    stdio: 'inherit',
    shell: true,
  });
  console.log(`Generated Supabase types at ${outPath}`);
} catch (error) {
  console.error(
    'Failed to run `supabase gen types typescript --local`. Ensure Docker and local Supabase are running (`pnpm supabase:start`).',
  );
  if (existsSync(outPath)) {
    console.log(`Existing generated types preserved at ${outPath}.`);
  }
  process.exit(1);
}
