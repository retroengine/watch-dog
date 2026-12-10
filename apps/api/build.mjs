// Section M12 step 1: one ES module per entry point in dist/. npm dependencies stay external and are
// installed in the image; workspace packages (TypeScript source) are bundled in.
import { build } from 'esbuild';
import { readFile, rm } from 'node:fs/promises';
import { URL } from 'node:url';

const pkg = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'));
const external = Object.keys(pkg.dependencies ?? {}).filter((name) => !name.startsWith('@watchdog/'));

await rm(new URL('./dist', import.meta.url), { recursive: true, force: true });
await build({
  // Migrations are a deploy step, never run on start: `node apps/api/dist/migrate.js`.
  entryPoints: { main: 'src/main.ts', migrate: 'src/migrate.ts', 'make-admin': 'scripts/make-admin.ts' },
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  sourcemap: true,
  external: [...external, 'pg-native'],
  // Lets bundled CommonJS code call require() inside an ES module.
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  logLevel: 'warning',
});
