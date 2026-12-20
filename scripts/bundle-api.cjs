const ts = require('typescript');
const { build } = require('esbuild');
const fs = require('node:fs');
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
        builder.onResolve({ filter: /^@producttruth\/[a-z-]+$/ }, ({ path }) => ({
          path: require('node:path').resolve('packages', path.split('/')[1], 'src/index.ts'),
        }));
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
