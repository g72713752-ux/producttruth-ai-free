import type * as StagehandPackage from '@producttruth/worker/stagehand';

type StagehandExports = typeof StagehandPackage;

export async function loadStagehandPackage(): Promise<StagehandExports> {
  try {
    // Native ESM dynamic import works cleanly from compiled Node CommonJS (dist/main.js)
    // without triggering ERR_PACKAGE_PATH_NOT_EXPORTED on ESM-only Stagehand dependencies.
    const nativeImport = new Function('specifier', 'return import(specifier)') as (
      specifier: string,
    ) => Promise<StagehandExports>;
    return await nativeImport('@producttruth/worker/stagehand');
  } catch {
    // VM-based test runners (Vitest) throw ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING on new Function;
    // direct import() is intercepted natively by Vitest's module graph.
    return (await import('@producttruth/worker/stagehand')) as StagehandExports;
  }
}
