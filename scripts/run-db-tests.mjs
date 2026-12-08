import { execSync } from 'node:child_process';

try {
  execSync('pnpm exec vitest run --project integration supabase/tests', {
    stdio: 'inherit',
    shell: true,
  });
} catch {
  process.exit(1);
}
