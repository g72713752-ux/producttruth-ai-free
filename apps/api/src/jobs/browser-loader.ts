import type * as WorkerBrowserPackage from '@producttruth/worker/browser';

type WorkerBrowserExports = typeof WorkerBrowserPackage;

export async function loadWorkerBrowserPackage(): Promise<WorkerBrowserExports> {
  try {
    // Prefer native dynamic import so compiled NestJS CJS loads ESM exports reliably.
    const nativeImport = new Function('specifier', 'return import(specifier)') as (
      specifier: string,
    ) => Promise<WorkerBrowserExports>;
    return await nativeImport('@producttruth/worker/browser');
  } catch {
    // Vitest VM contexts disable new Function('import(...)'); fall back to bundler/vite import.
    return (await import('@producttruth/worker/browser')) as WorkerBrowserExports;
  }
}
