import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: [
            'packages/**/*.unit.test.ts',
            'apps/api/**/*.unit.test.ts',
            'apps/worker/**/*.unit.test.ts',
            'apps/web/**/*.unit.test.ts',
          ],
          environment: 'node',
        },
      },
      {
        test: {
          name: 'integration',
          include: [
            'packages/**/*.int.test.ts',
            'apps/api/**/*.int.test.ts',
            'apps/worker/**/*.int.test.ts',
            'supabase/tests/**/*.int.test.ts',
          ],
          environment: 'node',
          testTimeout: 30000,
          hookTimeout: 30000,
        },
      },
    ],
  },
});
