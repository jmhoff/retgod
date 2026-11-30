# Import test set

The five example recipes from the plan (rabarbertærte, andelår, brownies, kransekagetop,
pulled chicken) go here as raw input, exactly as they arrived — the mail with headers, the
pasted note, or the web address:

- `<name>.txt` — pasted text (a mail, a note)
- `<name>.url` — one line with the web address

Run them through the real import (clean-up + Gemini through the AI binding) with:

```bash
npx wrangler login            # the AI binding always runs remote
npm run testset
```

Each result is written to `results/<name>.json` (the structured recipe, tags, suggestions and
the schema check). Commit the results: the diff after a prompt or model change shows whether
the import got better or worse. The run fails if a result does not pass the schema.
