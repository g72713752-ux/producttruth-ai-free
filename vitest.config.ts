import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        resolve: {
          alias: [
            {
              find: /^@producttruth\/worker\/(.+)$/,
              replacement: process.cwd() + '/apps/worker/src/$1',
            },
            {
              find: /^@producttruth\/([a-z-]+)$/,
              replacement: process.cwd() + '/packages/$1/src/index.ts',
            },
            {
              find: /^@\/(.+)$/,
              replacement: process.cwd() + '/apps/web/$1',
            },
          ],
        },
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
        resolve: {
          alias: [
            {
              find: /^@producttruth\/worker\/(.+)$/,
              replacement: process.cwd() + '/apps/worker/src/$1',
            },
            {
              find: /^@producttruth\/([a-z-]+)$/,
              replacement: process.cwd() + '/packages/$1/src/index.ts',
            },
            {
              find: /^@\/(.+)$/,
              replacement: process.cwd() + '/apps/web/$1',
            },
          ],
        },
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
