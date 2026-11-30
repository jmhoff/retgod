// Builds everything the Worker serves from public/ that is not committed:
//   1. merges split locale files (fails the build on missing translations)
//   2. copies the self-hosted fonts from npm packages into public/fonts/
//   3. compiles frontend/app.ts → public/app.js and sw/sw.ts → public/sw.js
//      (minified; --watch: unminified with source maps)
import * as esbuild from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';

const watch = process.argv.includes('--watch');

execFileSync('node', ['scripts/merge-locales.mjs'], { stdio: 'inherit' });

// Latin subset covers Danish (æ ø å) and English. Fonts are OFL-licensed (Fontsource).
const FONTS = {
  'bricolage-grotesque.woff2': '@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-wght-normal.woff2',
  'hanken-grotesk.woff2': '@fontsource-variable/hanken-grotesk/files/hanken-grotesk-latin-wght-normal.woff2',
  'hanken-grotesk-italic.woff2': '@fontsource-variable/hanken-grotesk/files/hanken-grotesk-latin-wght-italic.woff2',
};
mkdirSync('public/fonts', { recursive: true });
for (const [target, source] of Object.entries(FONTS)) {
  copyFileSync(`node_modules/${source}`, `public/fonts/${target}`);
}

let timestamp;
try {
  timestamp = execFileSync('git', ['log', '-1', '--format=%cI'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
} catch {
  timestamp = new Date().toISOString();
}

/** @type {esbuild.BuildOptions} */
const config = {
  // The service worker must live at /sw.js so its scope is the whole app.
  entryPoints: [
    { in: 'frontend/app.ts', out: 'app' },
    { in: 'sw/sw.ts', out: 'sw' },
  ],
  bundle: true,
  format: 'iife',
  outdir: 'public',
  target: 'es2022',
  minify: !watch,
  sourcemap: watch ? 'inline' : false,
  define: { __BUILD_TIMESTAMP__: JSON.stringify(timestamp) },
  logLevel: 'info',
};

if (watch) {
  const ctx = await esbuild.context(config);
  await ctx.watch();
} else {
  await esbuild.build(config);
}
