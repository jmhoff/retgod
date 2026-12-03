# Claude Code instructions for Ret god

Family recipe app on Cloudflare (Worker + D1 + KV + private R2 + Gemini via the AI binding), built on the
same patterns as Frosti (`jmhoff/freezer-app`). The plan is the Claude Docs doc "Ret god – plan (udkast)"
(https://claude.ai/artifact/FKuvnynjmHBgbG2cYZraUn) — read it before larger changes and keep it in sync
when a decision changes.

## Layout

- `src/index.ts` — Worker entry: `www` → bare domain, `/api/*` routes, everything else → static assets
  (`run_worker_first: true`, so the Worker decides what is public). Security headers in `src/security.ts`.
- `src/routes/` — API routes. `src/services/gemini.ts` — the only way to call Gemini (`env.AI.run`, as in the-lads: through AI Gateway, billed by Cloudflare, no API key).
- `shared/` — code used by both Worker and frontend: `recipe.ts` (the recipe schema, `validateRecipe()`,
  formatting, the editable text form `recipeToText()`/`parseRecipeText()`, `diffLines()`), `render.ts`
  (the recipe body as HTML for the share page and the app).
- `src/services/recipes.ts` — recipes as versions (whole recipe JSON per version, newest shown), tags,
  the FTS5 index (`recipes_fts`, rowid = `recipes.rowid`, updated by the app on every save) and deletion
  (photo files in R2 too). `src/import/` — fetch (Browser Rendering fallback), clean-up without AI,
  structuring with Gemini (validate, retry once). Import from photos (`POST …/import-photo`, up to 4
  pictures): Gemini transcribes word for word, then structures; the pictures wait in R2 `pending/<id>/`
  (owner + collection in KV `upload:<id>`, 1 day) and move to `sources/<recipe id>/<n>` on save. `src/routes/share.ts` — `/d/<token>` pages.
- Cook mode shows the ingredients each step uses: `src/import/steps.ts` asks Gemini once per version
  (numbers only, never recipe text) and stores them in `recipe_versions.step_ingredients`
  (`GET /api/recipes/:id/step-ingredients`); until then, or without AI, `guessStepIngredients()`
  (`shared/recipe.ts`) guesses from the step text. Test cases in `test/testset/steps/`.
- `frontend/app.ts` (entry, routing `/`, `/ny`, `/opskrift/<id>`) + `frontend/views/*` → `public/app.js`
  (built by `build.mjs`, **gitignored**; never edit it).
- `public/` — app shell (`index.html`, `app.css`). `public/fonts/` is copied from npm at build (gitignored).
- PWA: `public/manifest.webmanifest`, icons in `public/icons/` (committed; redraw with
  `node scripts/make-icons.mjs`), service worker `sw/sw.ts` → `public/sw.js` (gitignored). The service
  worker stores only the app shell (`sw/routes.ts`), network first — never `/api/*` or `/d/*`, so no
  private data or photos are kept on the device. Add new shell files (fonts, locales) to `SHELL`.
- `migrations/` — D1 migrations, `NNN_description.sql`. Never edit one that has run in production.
- `test/` — vitest. `test/integration.ts` runs the Worker against real in-memory D1 and KV
  (`getPlatformProxy`) with all migrations and a fake EMAIL binding; `test/helpers.ts` has plain fakes.

## Accounts and access

- Login is a 6-digit code by email only (`src/routes/auth.ts`). Codes, session tokens and invite tokens
  are stored only as SHA-256 hashes (KV / D1). Session cookie `__Host-session` (HttpOnly, Secure, Lax;
  plain `session` without Secure when `APP_ENV=local`). Login attempts are in D1 so counting tries and
  using up a code are atomic. `/api/auth/start` answers the same whether or not the address has access.
- Members see each other's names, never each other's email addresses.
- Invite-only: existing users, the `OWNER_EMAIL` secret, or someone holding a valid invitation link.
  The owner gets the first collection ("Familien") on first login.
- Every API write must come from our own Origin and send JSON (`src/index.ts`, `readJson()`). The
  exceptions are the multipart uploads (photos, import from photos), which instead require
  `X-Requested-With: retgod` (`requireUploadHeaders()`).
- Collection access: `requireRole()` in `src/services/collections.ts` — 404 for non-members (ids cannot be
  probed), 403 for members doing owner things. Owners rename and withdraw invitations; any member invites.
- Local: `npm run dev` sets `OWNER_EMAIL=ejer@retgod.test`; with no EMAIL binding the code is printed to
  the console.

## Commands

```bash
npm run dev         # build + wrangler dev --local on :8787
npm run typecheck   # merges locales first, then tsc for backend and frontend
npm run lint
npm test
npm run build       # locales + fonts + public/app.js
```

Deploys run from Cloudflare Workers Builds: `preview` branch → `npm run deploy:preview`,
`main` → `npm run deploy`. Both apply D1 migrations before `wrangler deploy`. Work on a feature branch
and open PRs against `preview`.

## Rules

- **Language:** Danish first; i18n from the start. No user-facing text in code: `data-i18n*` in
  `index.html`, `t()` in TypeScript. Keys live in split files `public/locales/{lang}/{section}.json`
  (frontend) and `src/locales/{lang}/{section}.json` (backend) with `text` + English `context`. Every key
  must exist in every language — `scripts/merge-locales.mjs` fails the build otherwise. Write natural
  Danish, not translated English.
- **The personal tone is kept.** The AI never changes recipe content on its own; changes are proposals the
  user approves. Raw import text is kept; every change is a new version.
- **Photos are private.** The R2 bucket has no public access. Every photo response goes through the
  Worker after a session or share-link check, with `Cache-Control: private`. Never add a public R2 URL.
- **AI:** only through `generateJson()` (AI binding, JSON answers, a `tag` per caller). Never log prompts or recipe text.
- **Design tokens:** colours, radii, font sizes only via the variables in `:root` of `public/app.css`.
  Exceptions: `theme-color` in `index.html` and `src/routes/share.ts` (a meta tag cannot read CSS variables; keep it equal to
  `--color-bg`), the brand name in `<title>`, which stays as the fallback if texts fail to load, and
  the login email (`src/services/email.ts`: email clients ignore stylesheets — keep its values equal to
  the tokens by hand).
  Body text ≥ 17px, tap targets ≥ 44px, zoom always allowed. No emojis in the UI.
- **No `alert()`/`confirm()`/`prompt()`.** Use `confirmAction()`, `showToast()` and `<dialog class="sheet">` (`frontend/ui.ts`).
- **User data into the DOM only via `textContent`**, never `innerHTML` — the one exception is the output
  of `renderRecipeBody()` (`shared/render.ts`), which escapes every value; keep it so (`test/shared.test.ts`).
- **Versions:** every content change is a new version via `saveVersion()` with the `base_version` the user
  saw; a stale one is refused (`VERSION_CONFLICT`), never overwritten. The prompt field only proposes;
  saving happens when the user approves the diff.
- **Deleting:** a recipe by its creator (or the owner once the creator has left); a collection by its owner.
  Both delete the photo files in R2 (dish photos and import source pictures) and the search entries —
  keep that when adding data.
- **AI test set:** after changing an AI prompt (`src/locales/*/ai.json`) or the model, run `npm run testset`
  (needs `wrangler login`) and commit `test/testset/results/`.
- **CSP** allows only `'self'`: no inline scripts or styles, no CDNs. Self-host anything new.
- `/api/health` is public: it returns the environment name (`local`/`preview`/`prod`) and booleans only —
  never ids, resource names or error text.
