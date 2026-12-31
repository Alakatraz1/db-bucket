import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    'client/index': 'src/client/index.ts',
    'server/index': 'src/server/index.ts',
    'adapters/mongodb': 'src/adapters/mongodb.ts',
    'adapters/postgres': 'src/adapters/postgres.ts',
    'adapters/sqlite': 'src/adapters/sqlite.ts',
    'adapters/prisma': 'src/adapters/prisma.ts',
  },
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  treeshake: true,
  splitting: false,
  target: 'es2022',
  external: ['mongodb', 'bson', 'pg', 'better-sqlite3', '@prisma/client'],
  outExtension({ format }) {
    return {
      js: format === 'cjs' ? '.cjs' : '.js',
    };
  },
});
