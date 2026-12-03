import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { client, OWNER, startApp, type TestApp } from './integration.ts';
import { brownies } from './fixtures.ts';
import { fakeAi, type AiCall } from './helpers.ts';

let app: TestApp;
beforeAll(async () => {
  app = await startApp();
}, 30_000);
afterAll(async () => {
  await app?.dispose();
});

const WEBP = new Uint8Array([...new TextEncoder().encode('RIFF'), 0, 0, 0, 0, ...new TextEncoder().encode('WEBPVP8 '), 1, 2, 3, 4]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0]);

async function family() {
  const owner = client(app);
  await owner.login(OWNER);
  const collectionId = (await owner.call('GET', '/api/me')).data!.current_collection_id as string;
  const invite = await owner.call('POST', `/api/collections/${collectionId}/invites`);
  const token = new URL(invite.data!.url).searchParams.get('token')!;
  const member = client(app);
  await member.login(`m${Math.random().toString(36).slice(2)}@example.test`, token);
  return { owner, member, collectionId };
}

async function create(c: ReturnType<typeof client>, collectionId: string, recipe = brownies(), tags = ['Bagværk']) {
  const res = await c.call('POST', `/api/collections/${collectionId}/recipes`, { recipe, tags });
  expect(res.status).toBe(201);
  return res.data!.id as string;
}

async function upload(c: ReturnType<typeof client>, recipeId: string, bytes: Uint8Array = WEBP) {
  const form = new FormData();
  form.set('large', new Blob([bytes.slice().buffer as ArrayBuffer], { type: 'image/webp' }), 'l');
  form.set('thumb', new Blob([bytes.slice().buffer as ArrayBuffer], { type: 'image/webp' }), 't');
  form.set('width', '2048');
  form.set('height', '1536');
  return c.call('POST', `/api/recipes/${recipeId}/photos`, form);
}

describe('recipes', () => {
  it('creates, reads, lists and searches', async () => {
    const { owner, member, collectionId } = await family();
    const id = await create(member, collectionId);

    const got = await owner.call('GET', `/api/recipes/${id}`);
    expect(got.data).toMatchObject({ version: 1, tags: ['Bagværk'], can_delete: false, photos: [], share: { active: false } });
    expect(got.data!.recipe.ingredientGroups[0].items[1]).toMatchObject({ amount: 0.5, unit: 'tsk.' });
    expect((await member.call('GET', `/api/recipes/${id}`)).data!.can_delete).toBe(true);

    const list = await owner.call('GET', `/api/collections/${collectionId}/recipes`);
    expect(list.data!.recipes.find((r: { id: string }) => r.id === id)).toMatchObject({ title: 'Brownies med valnødder', tags: ['Bagværk'], source_label: 'Meyer' });

    const find = async (q: string) =>
      (await owner.call('GET', `/api/collections/${collectionId}/recipes?q=${encodeURIComponent(q)}`)).data!.recipes.map((r: { id: string }) => r.id);
    expect(await find('valn')).toContain(id); // prefix
    expect(await find('GUANAJA')).toContain(id); // ingredient note, any case
    expect(await find('vandbad')).toContain(id); // steps
    expect(await find('muffins')).toContain(id); // notes
    expect(await find('bagværk')).toContain(id); // tags
    expect(await find('rabarber')).not.toContain(id);
    expect(await find('" OR *')).toEqual([]); // FTS syntax is neutralised, not an error

    const byTag = await owner.call('GET', `/api/collections/${collectionId}/recipes?tag=Bagv%C3%A6rk`);
    expect(byTag.data!.recipes.map((r: { id: string }) => r.id)).toContain(id);
    const tags = await owner.call('GET', `/api/collections/${collectionId}/tags`);
    expect(tags.data!.tags).toContainEqual({ name: 'Bagværk', count: expect.any(Number) });

    const all = await owner.call('GET', `/api/search?q=valn%C3%B8dder`);
    expect(all.data!.recipes[0]).toMatchObject({ id, collection_id: collectionId });
  });

  it('keeps every version, refuses stale saves and restores', async () => {
    const { owner, collectionId } = await family();
    const id = await create(owner, collectionId);
    const v2 = { ...brownies(), title: 'Brownies (mormors)' };
    expect((await owner.call('PUT', `/api/recipes/${id}`, { recipe: v2, base_version: 1, kind: 'manual' })).data).toEqual({ version: 2 });
    const stale = await owner.call('PUT', `/api/recipes/${id}`, { recipe: brownies(), base_version: 1, kind: 'manual' });
    expect(stale.status).toBe(409);
    expect(stale.data!.error).toMatchObject({ code: 'VERSION_CONFLICT', current_version: 2 });

    // Search follows the newest version.
    expect((await owner.call('GET', `/api/collections/${collectionId}/recipes?q=mormors`)).data!.recipes).toHaveLength(1);

    expect((await owner.call('POST', `/api/recipes/${id}/restore`, { version: 1, base_version: 2 })).data).toEqual({ version: 3 });
    const history = await owner.call('GET', `/api/recipes/${id}/versions`);
    expect(history.data!.versions.map((v: { version: number; kind: string }) => `${v.version}:${v.kind}`)).toEqual(['3:restore', '2:manual', '1:manual']);
    expect((await owner.call('GET', `/api/recipes/${id}`)).data!.recipe.title).toBe('Brownies med valnødder');
    expect((await owner.call('GET', `/api/recipes/${id}/versions/2`)).data!.recipe.title).toBe('Brownies (mormors)');
  });

  it('rejects malformed recipes with the problems listed', async () => {
    const { owner, collectionId } = await family();
    const bad = { ...brownies(), title: '', times: { active: '30 minutter', waiting: [], note: null } };
    const res = await owner.call('POST', `/api/collections/${collectionId}/recipes`, { recipe: bad });
    expect(res.status).toBe(400);
    expect(res.data!.error.problems).toEqual(expect.arrayContaining(['title is required', expect.stringContaining('times.active')]));
  });

  it('lets only the creator delete (the owner once the creator is gone), and deletes everything', async () => {
    const { owner, member, collectionId } = await family();
    const id = await create(owner, collectionId);
    expect((await upload(owner, id)).status).toBe(201);
    const photoId = (await owner.call('GET', `/api/recipes/${id}`)).data!.photos[0].id;

    expect((await member.call('DELETE', `/api/recipes/${id}`)).status).toBe(403);
    expect((await owner.call('DELETE', `/api/recipes/${id}`)).status).toBe(200);
    expect((await owner.call('GET', `/api/recipes/${id}`)).status).toBe(404);
    expect(await app.env.PHOTOS.head(`photos/${photoId}/large`)).toBeNull();
    expect((await owner.call('GET', `/api/collections/${collectionId}/recipes?q=valn`)).data!.recipes.map((r: { id: string }) => r.id)).not.toContain(id);
  });

  it('deletes a whole collection with recipes and photo files, owner only', async () => {
    const { owner, member } = await family();
    const created = await owner.call('POST', '/api/collections', { name: 'Til sletning' });
    const collectionId = created.data!.id as string;
    await owner.call('POST', `/api/collections/${collectionId}/invites`).then(async (inv) => {
      await member.call('POST', '/api/invites/accept', { token: new URL(inv.data!.url).searchParams.get('token') });
    });
    const id = await create(member, collectionId);
    await upload(member, id);
    const photoId = (await member.call('GET', `/api/recipes/${id}`)).data!.photos[0].id;

    expect((await member.call('DELETE', `/api/collections/${collectionId}`)).status).toBe(403);
    expect((await owner.call('DELETE', `/api/collections/${collectionId}`)).status).toBe(200);
    expect((await member.call('GET', `/api/recipes/${id}`)).status).toBe(404);
    expect(await app.env.PHOTOS.head(`photos/${photoId}/thumb`)).toBeNull();
    const me = (await member.call('GET', '/api/me')).data!;
    expect(me.collections.map((c: { id: string }) => c.id)).not.toContain(collectionId);
    expect(me.current_collection_id).not.toBe(collectionId);
  });
});

describe('photos', () => {
  it('accepts only real JPEG/WebP and serves them to members only, privately', async () => {
    const { owner, member, collectionId } = await family();
    const id = await create(owner, collectionId);
    expect((await upload(owner, id, new TextEncoder().encode('<svg onload=alert(1)>'))).data!.error.code).toBe('INVALID_PHOTO');
    expect((await upload(member, id, JPEG)).status).toBe(201);
    expect((await upload(owner, id)).status).toBe(201);

    const recipe = (await member.call('GET', `/api/recipes/${id}`)).data!;
    expect(recipe.photos).toHaveLength(2);
    const [first, second] = recipe.photos;
    expect(recipe.primary_photo_id).toBe(first.id); // the first upload
    expect(first.can_delete).toBe(true);
    expect(second.can_delete).toBe(false); // the owner's photo

    const res = await member.call('GET', `/api/photos/${first.id}/thumb`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/jpeg');
    expect(res.headers.get('Cache-Control')).toContain('private');

    const stranger = client(app);
    expect((await stranger.call('GET', `/api/photos/${first.id}/thumb`)).status).toBe(401);

    expect((await member.call('PUT', `/api/recipes/${id}/primary-photo`, { photo_id: second.id })).status).toBe(200);
    expect((await member.call('DELETE', `/api/photos/${second.id}`)).status).toBe(403);
    expect((await owner.call('DELETE', `/api/photos/${second.id}`)).status).toBe(200);
    expect((await owner.call('GET', `/api/recipes/${id}`)).data!.primary_photo_id).toBe(first.id);
  });
});

describe('share links', () => {
  it('shows the newest version to anyone with the link, escaped, until withdrawn', async () => {
    const { owner, collectionId } = await family();
    const evil = { ...brownies(), title: '<script>alert(1)</script> Brownies' };
    const id = await create(owner, collectionId, evil);
    await upload(owner, id);
    const photoId = (await owner.call('GET', `/api/recipes/${id}`)).data!.photos[0].id;

    const link = (await owner.call('POST', `/api/recipes/${id}/share`)).data!.url as string;
    const path = new URL(link).pathname;
    const anon = client(app);
    const html = await (await import('../src/index.ts')).default.fetch(new Request(`https://retgod.dk${path}`), app.env);
    const body = await html.text();
    expect(html.status).toBe(200);
    expect(html.headers.get('X-Robots-Tag')).toContain('noindex');
    expect(body).not.toContain('<script>alert(1)</script>');
    expect(body).toContain('&lt;script&gt;alert(1)&lt;/script&gt; Brownies');
    expect(body).toContain('&lt;b&gt;Ikke HTML&lt;/b&gt;');
    expect(body).toContain(`og:image" content="https://retgod.dk${path}/foto/${photoId}/large"`);
    expect((await anon.call('GET', `${path}/foto/${photoId}/large`)).status).toBe(200);

    // Newest version.
    await owner.call('PUT', `/api/recipes/${id}`, { recipe: { ...brownies(), title: 'Nye brownies' }, base_version: 1, kind: 'manual' });
    const again = await (await import('../src/index.ts')).default.fetch(new Request(`https://retgod.dk${path}`), app.env);
    expect(await again.text()).toContain('Nye brownies');

    // A new link withdraws the old one; withdrawing stops page and photos.
    const second = new URL((await owner.call('POST', `/api/recipes/${id}/share`)).data!.url).pathname;
    expect((await anon.call('GET', `${path}/foto/${photoId}/large`)).status).toBe(404);
    expect((await owner.call('DELETE', `/api/recipes/${id}/share`)).status).toBe(200);
    const gone = await (await import('../src/index.ts')).default.fetch(new Request(`https://retgod.dk${second}`), app.env);
    expect(gone.status).toBe(404);
  });
});

describe('import and the prompt field (AI faked)', () => {
  it('cleans mail text, structures it and retries once on a bad answer', async () => {
    const { owner, collectionId } = await family();
    const replies = [{ recipe: { title: 42 } }, { recipe: brownies(), tags: ['Bagværk', 'x'.repeat(80)], suggestions: ['Står der 200 g?'] }];
    const calls: AiCall[] = [];
    app.env.AI = fakeAi(async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(replies[calls.length - 1]) }] } }] }), calls);

    const text = 'Fra: Bror <bror@example.test>\nEmne: brownies\n\n> Hej!\n> 750 g chokolade\n> smelt den\n\nSendt fra min iPhone';
    const res = await owner.call('POST', `/api/collections/${collectionId}/import`, { text });
    expect(res.status).toBe(200);
    expect(res.data!.recipe.title).toBe('Brownies med valnødder');
    expect(res.data!.tags).toEqual(['Bagværk']);
    expect(res.data!.suggestions).toEqual(['Står der 200 g?']);
    expect(res.data!.source).toEqual({ kind: 'text', url: null, text });
    expect(calls).toHaveLength(2);
    const sent = JSON.stringify(calls[0]!.input);
    expect(sent).not.toContain('bror@example.test');
    expect(sent).not.toContain('Sendt fra min iPhone');
    expect(JSON.stringify(calls[1]!.input)).toContain('title must be a string');

    // Saving keeps the raw text.
    const id = await owner
      .call('POST', `/api/collections/${collectionId}/recipes`, { recipe: res.data!.recipe, tags: res.data!.tags, source: res.data!.source })
      .then((r) => r.data!.id);
    expect((await owner.call('GET', `/api/recipes/${id}/source`)).data!.raw_text).toBe(text);
    expect((await owner.call('GET', `/api/recipes/${id}/versions`)).data!.versions[0].kind).toBe('import');
  });

  it('proposes edits without saving, and answers questions', async () => {
    const { owner, collectionId } = await family();
    const id = await create(owner, collectionId);
    const edited = { ...brownies(), notes: [...brownies().notes, 'Dejen kan fryses.'] };
    app.env.AI = fakeAi({ candidates: [{ content: { parts: [{ text: JSON.stringify({ kind: 'edit', recipe: edited, summary: 'Tilføjede en note.' }) }] } }] });
    const edit = await owner.call('POST', `/api/recipes/${id}/ask`, { message: 'skriv at dejen kan fryses', base_version: 1 });
    expect(edit.data).toMatchObject({ kind: 'edit', summary: 'Tilføjede en note.', base_version: 1 });
    expect((await owner.call('GET', `/api/recipes/${id}`)).data!.version).toBe(1); // nothing saved yet

    const saved = await owner.call('PUT', `/api/recipes/${id}`, { recipe: edit.data!.recipe, base_version: 1, kind: 'prompt', prompt: 'skriv at dejen kan fryses' });
    expect(saved.data).toEqual({ version: 2 });
    expect((await owner.call('GET', `/api/recipes/${id}/versions`)).data!.versions[0]).toMatchObject({ kind: 'prompt', prompt: 'skriv at dejen kan fryses' });

    app.env.AI = fakeAi({ candidates: [{ content: { parts: [{ text: '{"kind":"answer","answer":"Ja, ristede hasselnødder."}' }] } }] });
    const answer = await owner.call('POST', `/api/recipes/${id}/ask`, { message: 'hasselnødder?', base_version: 2 });
    expect(answer.data).toEqual({ kind: 'answer', answer: 'Ja, ristede hasselnødder.', base_version: 2 });
    expect((await owner.call('POST', `/api/recipes/${id}/ask`, { message: 'x', base_version: 1 })).status).toBe(409);
  });

  it('links ingredients to steps once per version, and falls back quietly', async () => {
    const { owner, member, collectionId } = await family();
    const id = await create(owner, collectionId);
    // A bad answer is retried once; a second bad one leaves the guess to the app and saves nothing.
    const calls: AiCall[] = [];
    app.env.AI = fakeAi({ candidates: [{ content: { parts: [{ text: '{"steps":[{"step":1,"ingredients":[9]}]}' }] } }] }, calls);
    expect((await owner.call('GET', `/api/recipes/${id}/step-ingredients`)).data).toEqual({ version: 1, steps: null });
    expect(calls).toHaveLength(2);
    expect(JSON.stringify(calls[1]!.input)).toContain('1 til 3');

    const good = { steps: [{ step: 1, ingredients: [1, 2] }, { step: 2, ingredients: [] }] };
    app.env.AI = fakeAi({ candidates: [{ content: { parts: [{ text: JSON.stringify(good) }] } }] }, calls);
    expect((await member.call('GET', `/api/recipes/${id}/step-ingredients`)).data).toEqual({ version: 1, steps: [[0, 1], []] });
    expect(calls).toHaveLength(3);
    expect(calls[2]!.options?.tags).toEqual(['recipe-steps']);
    // Saved: asked again, no AI call.
    expect((await owner.call('GET', `/api/recipes/${id}/step-ingredients`)).data).toEqual({ version: 1, steps: [[0, 1], []] });
    expect(calls).toHaveLength(3);

    // A new version is linked afresh; without AI the answer is null (the app guesses).
    await owner.call('PUT', `/api/recipes/${id}`, { recipe: { ...brownies(), title: 'Brownies' }, base_version: 1, kind: 'manual' });
    app.env.AI = undefined;
    expect((await owner.call('GET', `/api/recipes/${id}/step-ingredients`)).data).toEqual({ version: 2, steps: null });

    // Non-members cannot probe it: a recipe in a collection the member is not in.
    const other = (await owner.call('POST', '/api/collections', { name: 'Andet' })).data!.id as string;
    const hidden = await create(owner, other);
    expect((await member.call('GET', `/api/recipes/${hidden}/step-ingredients`)).status).toBe(404);
  });

  it('says so when AI is not set up', async () => {
    const { owner, collectionId } = await family();
    app.env.AI = undefined;
    const res = await owner.call('POST', `/api/collections/${collectionId}/import`, { text: 'Pandekager: 3 æg, 3 dl mælk, 2 dl mel. Rør og steg.' });
    expect(res.data!.error.code).toBe('AI_UNAVAILABLE');
  });
});

describe('search index and safety details', () => {
  it('keeps tags and text in the index whatever order saves and tag changes happen in', async () => {
    const { owner, collectionId } = await family();
    const id = await create(owner, collectionId);
    const find = async (q: string) => (await owner.call('GET', `/api/collections/${collectionId}/recipes?q=${q}`)).data!.recipes.length;
    await owner.call('PUT', `/api/recipes/${id}/tags`, { tags: ['Julefrokost'] });
    await owner.call('PUT', `/api/recipes/${id}`, { recipe: { ...brownies(), title: 'Chokoladekage' }, base_version: 1, kind: 'manual' });
    expect(await find('julefrokost')).toBe(1);
    expect(await find('chokoladekage')).toBe(1);
    await owner.call('PUT', `/api/recipes/${id}/tags`, { tags: [] });
    expect(await find('julefrokost')).toBe(0);
    expect(await find('chokoladekage')).toBe(1);
  });

  it('answers a malformed primary-photo request with 400, and refuses uploads without the header', async () => {
    const { owner, collectionId } = await family();
    const id = await create(owner, collectionId);
    expect((await owner.call('PUT', `/api/recipes/${id}/primary-photo`, {})).status).toBe(400);
    const form = new FormData();
    form.set('large', new Blob([WEBP.slice().buffer as ArrayBuffer]), 'l');
    const res = await owner.call('POST', `/api/recipes/${id}/photos`, form, { 'X-Requested-With': '' });
    expect(res.status).toBe(403);
  });
});

describe('import from photos (AI faked)', () => {
  const photoForm = (...images: Uint8Array[]) => {
    const form = new FormData();
    for (const image of images) form.append('images', new Blob([image.slice().buffer as ArrayBuffer]), 'side.jpg');
    return form;
  };

  it('reads the photos, keeps them and the transcript with the saved recipe, and deletes them with it', async () => {
    const { owner, member, collectionId } = await family();
    const calls: AiCall[] = [];
    const transcript = 'Mormors boller\n500 g mel\n[note: brug lunkent vand]';
    app.env.AI = fakeAi(
      { candidates: [{ content: { parts: [{ text: JSON.stringify({ transcript, recipe: brownies(), tags: ['Bagværk'], suggestions: [] }) }] } }] },
      calls,
    );
    const res = await owner.call('POST', `/api/collections/${collectionId}/import-photo`, photoForm(JPEG, WEBP));
    expect(res.status).toBe(200);
    expect(res.data!.source).toMatchObject({ kind: 'photo', text: transcript, image_count: 2 });
    const parts = (calls[0]!.input.contents as { parts: Record<string, unknown>[] }[])[0]!.parts;
    expect(parts.slice(0, 2).map((p) => (p.inlineData as { mimeType: string }).mimeType)).toEqual(['image/jpeg', 'image/webp']);
    expect(JSON.stringify(calls[0]!.input.systemInstruction)).toContain('transcript');

    // Someone else cannot attach those photos to a recipe of theirs.
    const stolen = await member.call('POST', `/api/collections/${collectionId}/recipes`, { recipe: res.data!.recipe, source: res.data!.source });
    expect(stolen.status).toBe(400);

    const saved = await owner.call('POST', `/api/collections/${collectionId}/recipes`, { recipe: res.data!.recipe, tags: res.data!.tags, source: res.data!.source });
    const id = saved.data!.id as string;
    expect((await owner.call('GET', `/api/recipes/${id}/source`)).data).toMatchObject({ kind: 'photo', raw_text: transcript, image_count: 2 });
    const image = await member.call('GET', `/api/recipes/${id}/source/images/1`);
    expect(image.status).toBe(200);
    expect(image.headers.get('Content-Type')).toBe('image/webp');
    expect((await member.call('GET', `/api/recipes/${id}/source/images/2`)).status).toBe(404);
    expect((await client(app).call('GET', `/api/recipes/${id}/source/images/0`)).status).toBe(401);
    expect(await app.env.PHOTOS.head(`pending/${res.data!.source.upload_id}/0`)).toBeNull();

    // The upload can be used once.
    expect((await owner.call('POST', `/api/collections/${collectionId}/recipes`, { recipe: res.data!.recipe, source: res.data!.source })).status).toBe(400);

    expect((await owner.call('DELETE', `/api/recipes/${id}`)).status).toBe(200);
    expect(await app.env.PHOTOS.head(`sources/${id}/0`)).toBeNull();
    expect(await app.env.PHOTOS.head(`sources/${id}/1`)).toBeNull();
  });

  it('refuses non-images, too many photos and uploads without the header', async () => {
    const { owner, collectionId } = await family();
    app.env.AI = fakeAi({});
    expect((await owner.call('POST', `/api/collections/${collectionId}/import-photo`, photoForm(new TextEncoder().encode('<svg/>')))).data!.error.code).toBe('INVALID_PHOTO');
    expect((await owner.call('POST', `/api/collections/${collectionId}/import-photo`, photoForm(JPEG, JPEG, JPEG, JPEG, JPEG))).data!.error.code).toBe('INVALID_PHOTO');
    expect((await owner.call('POST', `/api/collections/${collectionId}/import-photo`, photoForm(JPEG), { 'X-Requested-With': '' })).status).toBe(403);
  });
});

describe('older saved versions', () => {
  it('reads a version saved with tips as an object, and restores it in the new shape', async () => {
    const { owner, collectionId } = await family();
    const id = await create(owner, collectionId);
    const legacy = { ...brownies(), tips: { makeAhead: 'Kan laves dagen før.', storage: null, serving: 'Server med is.' } };
    await app.env.DB.prepare('UPDATE recipe_versions SET data = ? WHERE recipe_id = ? AND version = 1').bind(JSON.stringify(legacy), id).run();
    const got = await owner.call('GET', `/api/recipes/${id}`);
    expect(got.data!.recipe.tips).toEqual(['Kan laves dagen før.', 'Server med is.']);
    await owner.call('PUT', `/api/recipes/${id}`, { recipe: { ...got.data!.recipe, title: 'Ny' }, base_version: 1, kind: 'manual' });
    expect((await owner.call('POST', `/api/recipes/${id}/restore`, { version: 1, base_version: 2 })).status).toBe(200);
    expect((await owner.call('GET', `/api/recipes/${id}`)).data!.recipe.tips).toEqual(['Kan laves dagen før.', 'Server med is.']);
  });
});
