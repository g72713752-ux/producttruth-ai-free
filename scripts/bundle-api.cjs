const ts = require('typescript');
const { build } = require('esbuild');
const fs = require('node:fs');
const path = require('node:path');
build({
  entryPoints: ['scripts/embedded-api.ts'],
  outfile: '.local-data/api.cjs',
  platform: 'node',
  target: 'node22',
  bundle: true,
  packages: 'external',
  plugins: [
    {
      name: 'nest-typescript',
      setup(builder) {
        builder.onResolve({ filter: /^@producttruth\/[a-z-]+(?:\/[a-z-]+)?$/ }, ({ path: id }) => {
          const [, packageName, subpath] = id.match(/^@producttruth\/([a-z-]+)(?:\/([a-z-]+))?$/);
          const sourceRoot =
            packageName === 'worker'
              ? path.resolve('apps/worker/src')
              : path.resolve('packages', packageName, 'src');
          const subpathFile = subpath ? path.resolve(sourceRoot, `${subpath}.ts`) : undefined;
          return {
            path: subpath
              ? fs.existsSync(subpathFile)
                ? subpathFile
                : path.resolve(sourceRoot, subpath, 'index.ts')
              : path.resolve(sourceRoot, packageName === 'worker' ? 'main.ts' : 'index.ts'),
          };
        });
        builder.onLoad({ filter: /\.ts$/ }, ({ path }) => ({
          contents: ts.transpileModule(fs.readFileSync(path, 'utf8'), {
            compilerOptions: {
              target: ts.ScriptTarget.ES2022,
              module: ts.ModuleKind.ESNext,
              experimentalDecorators: true,
              emitDecoratorMetadata: true,
            },
          }).outputText,
          loader: 'js',
        }));
      },
    },
  ],
}).catch((error) => {
  console.error('Failed to bundle embedded API:', error);
  process.exit(1);
});
