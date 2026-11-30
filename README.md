# Ret god

Familiens opskrifter samlet ét sted — en Cloudflare Worker på [retgod.dk](https://retgod.dk).
Planen ligger i Claude Docs: *Ret god – plan (udkast)*.

## Udvikling

```bash
npm install
npm run dev          # bygger, og starter Worker'en på http://localhost:8787
npm run db:migrate   # migrationer på den lokale D1
npm run typecheck && npm run lint && npm test
npm run testset      # eksempelopskrifterne gennem den rigtige import (kræver wrangler login)
```

Log ind lokalt med `ejer@retgod.test`: koden skrives i terminalen, hvor `npm run dev` kører
(der sendes ingen mails lokalt).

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

Deploy-scripts bygger, sørger for at D1 og KV findes, kører nye D1-migrationer og deployer. Fejler en migration, deployes intet.

## Første opsætning i Cloudflare

Gøres én gang, med en konto der må redigere Workers, D1, KV, R2 og DNS.

1. **Domænet.** retgod.dk skal være en zone i Cloudflare (Dashboard → *Add a domain*; registreres
   det andetsteds, peges navneserverne på Cloudflare). Worker'en overtager `retgod.dk`,
   `www.retgod.dk` og `preview.retgod.dk` som custom domains — der må ikke ligge andre DNS-poster
   på de tre navne.

2. **Ressourcer** oprettes automatisk ved deploy: `scripts/ensure-resources.mjs` opretter
   D1-databasen (Vesteuropa), hvis den mangler, og finder eller opretter KV-namespacet
   `retgod-sessions` / `retgod-preview-sessions` og skriver dets id ind til deployet.
   `wrangler deploy` opretter R2-buckets. Der skal ingen id'er i `wrangler.jsonc`.

3. **Fotos skal forblive private.** Slå hverken *Public access*, `r2.dev`-domænet eller et eget
   domæne til på de to buckets. Kun Worker'en læser dem gennem sin binding.
   Tilføj en *Object lifecycle rule* på begge buckets: slet objekter med præfikset `pending/` efter
   1 dag. Der ligger billeder fra en foto-import, indtil opskriften gemmes; bliver den aldrig gemt,
   rydder reglen op.

4. **AI:** Gemini kaldes gennem Cloudflares AI-binding (`"ai"` i `wrangler.jsonc`, via AI Gateway),
   som i the-lads. Afregning sker hos Cloudflare, så der skal ingen `GEMINI_API_KEY` sættes.
   Kaldene kan ses i Dashboard → AI → AI Gateway, mærket med tags som `recipe-import`.

5. **Login-mails:** koderne sendes med Cloudflare Email Service. Onboard retgod.dk som
   afsenderdomæne (Dashboard → Email → Email Sending); afsenderen er `login@retgod.dk`.
   Indtil da svarer login `EMAIL_UNAVAILABLE`.

6. **Ejeren:** den eneste, der kan logge ind uden invitation, og som får den første samling.
   Sættes som secret, så mailadressen ikke ligger i repoet:

   ```bash
   npx wrangler secret put OWNER_EMAIL --env preview
   npx wrangler secret put OWNER_EMAIL --env prod
   ```

7. **Grene:** `main` (produktion) og `preview` findes. Arbejde går som i Frosti: feature-gren → PR til
   `preview` → test på preview.retgod.dk → `preview` ind i `main`.

8. **Workers Builds** (Dashboard → Workers → *Import a repository* → `jmhoff/retgod`), én pr. miljø:
   - `retgod-preview`: gren `preview`, build-kommando `npm ci`, deploy-kommando `npm run deploy:preview`
   - `retgod`: gren `main`, build-kommando `npm ci`, deploy-kommando `npm run deploy`

9. **Tjek:** `https://preview.retgod.dk/api/health` skal svare `"ok": true` med alle checks `true`.
