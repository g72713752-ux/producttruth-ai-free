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
        builder.onResolve({ filter: /^playwright-core$/ }, ({ path: id }) => ({
          path: require.resolve(id, { paths: [path.resolve('apps/worker')] }),
          external: true,
        }));
        builder.onResolve({ filter: /^mem0ai\/oss$/ }, ({ path: id }) => ({
          path: require.resolve(id, { paths: [path.resolve('apps/worker')] }),
          external: true,
        }));
        builder.onResolve({ filter: /^@producttruth\/[a-z-]+(?:\/[a-z-]+)?$/ }, ({ path: id }) => {
          const [, packageName, subpath] = id.match(/^@producttruth\/([a-z-]+)(?:\/([a-z-]+))?$/);
          const sourceRoot =
            packageName === 'worker'
              ? path.resolve('apps/worker/src')
              : path.resolve('packages', packageName, 'src');
          return {
            path: subpath
              ? path.resolve(sourceRoot, subpath, 'index.ts')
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
}).catch(() => process.exit(1));
