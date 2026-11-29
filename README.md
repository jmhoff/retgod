# Ret godt

Familiens opskrifter samlet ét sted — en Cloudflare Worker på [retgod.dk](https://retgod.dk).
Planen ligger i Claude Docs: *Ret godt – plan (udkast)*.

## Udvikling

```bash
npm install
npm run dev          # bygger, og starter Worker'en på http://localhost:8787
npm run db:migrate   # migrationer på den lokale D1
npm run typecheck && npm run lint && npm test
```

Lokalt er der ingen AI-binding (den kører altid remote og kræver `wrangler login`); `/api/health`
viser `"ai": false`, og resten virker.

## Miljøer

| | Preview | Produktion |
|---|---|---|
| Gren | `preview` | `main` |
| Worker | `retgod-preview` | `retgod` |
| Domæne | preview.retgod.dk | retgod.dk (www → retgod.dk) |
| D1 | `retgod-db-preview` | `retgod-db` |
| KV (sessioner) | `retgod-sessions-preview` | `retgod-sessions` |
| R2 (fotos, privat) | `retgod-photos-preview` | `retgod-photos` |
| AI | AI-binding | AI-binding |
| Deploy | `npm run deploy:preview` | `npm run deploy` |

Deploy-scripts bygger, kører nye D1-migrationer og deployer. Fejler en migration, deployes intet.

## Første opsætning i Cloudflare

Gøres én gang, med en konto der må redigere Workers, D1, KV, R2 og DNS.

1. **Domænet.** retgod.dk skal være en zone i Cloudflare (Dashboard → *Add a domain*; registreres
   det andetsteds, peges navneserverne på Cloudflare). Worker'en overtager `retgod.dk`,
   `www.retgod.dk` og `preview.retgod.dk` som custom domains — der må ikke ligge andre DNS-poster
   på de tre navne.

2. **Ressourcer** (indsæt de udskrevne id'er i `wrangler.jsonc` i stedet for `REPLACE_WITH_…`):

   ```bash
   npx wrangler d1 create retgod-db-preview
   npx wrangler d1 create retgod-db
   npx wrangler kv namespace create retgod-sessions-preview
   npx wrangler kv namespace create retgod-sessions
   npx wrangler r2 bucket create retgod-photos-preview
   npx wrangler r2 bucket create retgod-photos
   ```

3. **Fotos skal forblive private.** Slå hverken *Public access*, `r2.dev`-domænet eller et eget
   domæne til på de to buckets. Kun Worker'en læser dem gennem sin binding.

4. **AI:** Gemini kaldes gennem Cloudflares AI-binding (`"ai"` i `wrangler.jsonc`, via AI Gateway),
   som i the-lads. Afregning sker hos Cloudflare, så der skal ingen `GEMINI_API_KEY` sættes.
   Kaldene kan ses i Dashboard → AI → AI Gateway, mærket med tags som `recipe-import`.

5. **Grene:** `main` (produktion) og `preview` findes. Arbejde går som i Frosti: feature-gren → PR til
   `preview` → test på preview.retgod.dk → `preview` ind i `main`.

6. **Workers Builds** (Dashboard → Workers → *Import a repository* → `jmhoff/retgod`), én pr. miljø:
   - `retgod-preview`: gren `preview`, build-kommando `npm ci`, deploy-kommando `npm run deploy:preview`
   - `retgod`: gren `main`, build-kommando `npm ci`, deploy-kommando `npm run deploy`

7. **Tjek:** `https://preview.retgod.dk/api/health` skal svare `"ok": true` med alle checks `true`.
