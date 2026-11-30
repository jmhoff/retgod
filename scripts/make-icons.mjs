// Draws the app icons (public/icons/*.png) from the brand mark: "R." in Bricolage Grotesque on
// the havtorn accent. The PNGs are committed; run this again only when the mark or a token changes
// (node scripts/make-icons.mjs — uses the Playwright/Chromium on the machine).
// Colours: keep equal to --color-accent, --color-text and --color-accent-text in public/app.css.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

// Not a dependency of the project: the globally installed Playwright is enough.
const { chromium } = createRequire(import.meta.url)('playwright');

const font = readFileSync(
  'node_modules/@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-wght-normal.woff2',
).toString('base64');

const ICONS = [
  // [file, size, glyph size as a share of the canvas]
  ['icon-192.png', 192, 0.62],
  ['icon-512.png', 512, 0.62],
  // Maskable: the platform may crop to a circle of 80 %, so the mark stays well inside it.
  ['maskable-512.png', 512, 0.46],
  ['apple-touch-icon.png', 180, 0.62],
  ['favicon-48.png', 48, 0.78],
];

const browser = await chromium.launch();
const page = await browser.newPage();
for (const [file, size, share] of ICONS) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<!doctype html><style>
    @font-face { font-family: B; src: url(data:font/woff2;base64,${font}) format('woff2'); font-weight: 200 800; }
    html, body { margin: 0; width: ${size}px; height: ${size}px; background: #F4C07A; }
    body { display: grid; place-items: center; }
    span { font: 800 ${Math.round(size * share)}px/1 B; letter-spacing: -0.04em; color: #2A2622; transform: translateX(${size * 0.02}px); }
    i { font-style: normal; color: #A15F12; }
  </style><span>R<i>.</i></span>`);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `public/icons/${file}`, omitBackground: false });
}
await browser.close();
