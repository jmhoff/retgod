import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { client, OWNER, startApp, type TestApp } from './integration.ts';

let app: TestApp;
beforeAll(async () => {
  app = await startApp();
}, 30_000);
afterAll(async () => {
  await app?.dispose();
});

async function ownerWithCollection() {
  const owner = client(app);
  const login = await owner.login(OWNER);
  expect(login.status).toBe(200);
  const me = await owner.call('GET', '/api/me');
  return { owner, collectionId: me.data!.current_collection_id as string };
}

async function inviteLink(owner: ReturnType<typeof client>, collectionId: string): Promise<string> {
  const res = await owner.call('POST', `/api/collections/${collectionId}/invites`);
  expect(res.status).toBe(201);
  return new URL(res.data!.url).searchParams.get('token')!;
}

describe('login', () => {
  it('lets the owner in and gives them the first collection', async () => {
    const { owner } = await ownerWithCollection();
    const me = await owner.call('GET', '/api/me');
    expect(me.data!.user.email).toBe(OWNER);
    expect(me.data!.collections).toEqual([
      expect.objectContaining({ name: 'Familien', role: 'owner', member_count: 1, language: 'da' }),
    ]);
  });

  it('sets a __Host- session cookie that scripts cannot read', async () => {
    const c = client(app);
    const start = await c.call('POST', '/api/auth/start', { email: OWNER });
    const code = app.sent.at(-1)!.subject.match(/\d{6}/)![0];
    const res = await c.call('POST', '/api/auth/verify', { attempt_id: start.data!.attempt_id, code });
    expect(res.headers.get('Set-Cookie')).toMatch(/^__Host-session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=\d+$/);
  });

  it('answers strangers like everyone else but sends them nothing, and no code works', async () => {
    const before = app.sent.length;
    const c = client(app);
    const res = await c.call('POST', '/api/auth/start', { email: 'fremmed@example.test' });
    expect(res.status).toBe(200);
    expect(Object.keys(res.data!).sort()).toEqual(['attempt_id', 'expires_in']);
    expect(app.sent.length).toBe(before);
    const verify = await c.call('POST', '/api/auth/verify', { attempt_id: res.data!.attempt_id, code: '123456' });
    expect(verify.data!.error.code).toBe('INVALID_LOGIN_CODE');
  });

  it('counts parallel guesses and lets a code be used only once', async () => {
    const c = client(app);
    const start = await c.call('POST', '/api/auth/start', { email: OWNER });
    const attempt_id = start.data!.attempt_id;
    const real = app.sent.at(-1)!.subject.match(/\d{6}/)![0];
    const wrong = real === '000000' ? '111111' : '000000';
    const guesses = await Promise.all(Array.from({ length: 12 }, () => client(app).call('POST', '/api/auth/verify', { attempt_id, code: wrong })));
    expect(guesses.filter((g) => g.data!.error.code === 'INVALID_LOGIN_CODE').length).toBeLessThanOrEqual(4);
    expect((await c.call('POST', '/api/auth/verify', { attempt_id, code: real })).data!.error.code).toBe('LOGIN_CODE_EXPIRED');

    const again = await c.call('POST', '/api/auth/start', { email: OWNER });
    const code = app.sent.at(-1)!.subject.match(/\d{6}/)![0];
    const both = await Promise.all([0, 1].map(() => client(app).call('POST', '/api/auth/verify', { attempt_id: again.data!.attempt_id, code })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
  });

  it('uses a plain, non-Secure cookie locally (http)', async () => {
    const { sessionCookie } = await import('../src/services/sessions.ts');
    expect(sessionCookie({ ...app.env, APP_ENV: 'local' }, 'x'.repeat(43))).toMatch(/^session=x{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+$/);
  });

  it('counts down wrong codes and expires the attempt after five', async () => {
    const c = client(app);
    const start = await c.call('POST', '/api/auth/start', { email: OWNER });
    const attempt_id = start.data!.attempt_id;
    const real = app.sent.at(-1)!.subject.match(/\d{6}/)![0];
    const wrong = real === '000000' ? '111111' : '000000';
    for (let left = 4; left >= 1; left--) {
      const res = await c.call('POST', '/api/auth/verify', { attempt_id, code: wrong });
      expect(res.data!.error).toMatchObject({ code: 'INVALID_LOGIN_CODE', attempts_left: left });
    }
    expect((await c.call('POST', '/api/auth/verify', { attempt_id, code: wrong })).data!.error.code).toBe('LOGIN_CODE_EXPIRED');
    expect((await c.call('POST', '/api/auth/verify', { attempt_id, code: real })).data!.error.code).toBe('LOGIN_CODE_EXPIRED');
    expect(c.loggedIn).toBe(false);
  });

  it('logs out for good', async () => {
    const { owner } = await ownerWithCollection();
    expect((await owner.call('POST', '/api/auth/logout')).status).toBe(200);
    expect((await owner.call('GET', '/api/me')).status).toBe(401);
  });

  it('refuses writes from other websites', async () => {
    const res = await client(app).call('POST', '/api/auth/start', { email: OWNER }, { Origin: 'https://evil.example' });
    expect(res.status).toBe(403);
    expect(res.data!.error.code).toBe('FORBIDDEN_ORIGIN');
  });

  it('only accepts JSON bodies', async () => {
    const res = await client(app).call('POST', '/api/auth/start', undefined, { 'Content-Type': 'application/x-www-form-urlencoded' });
    expect(res.status).toBe(415);
  });
});

describe('invitations', () => {
  it('lets an invited person in, into the right collection, as a member', async () => {
    const { owner, collectionId } = await ownerWithCollection();
    const token = await inviteLink(owner, collectionId);
    await owner.call('PATCH', '/api/me', { name: 'Jacob' });

    const guest = client(app);
    const lookup = await guest.call('POST', '/api/invites/lookup', { token });
    expect(lookup.data).toEqual({ collection_name: 'Familien', invited_by: 'Jacob' });

    const login = await guest.login('mormor@example.test', token);
    expect(login.data).toMatchObject({ ok: true, new_user: true, joined_collection_id: collectionId });

    const me = await guest.call('GET', '/api/me');
    expect(me.data!.current_collection_id).toBe(collectionId);
    expect(me.data!.collections[0]).toMatchObject({ role: 'member', member_count: 2 });

    // Members see names, and only their own email address.
    const members = (await guest.call('GET', `/api/collections/${collectionId}/members`)).data!.members;
    expect(members.find((m: { name: string }) => m.name === 'Jacob').email).toBeNull();
    expect(members.find((m: { name: string | null }) => m.name === null).email).toBe('mormor@example.test');

    // Now a user, they can log in again without the link.
    expect((await client(app).login('mormor@example.test')).status).toBe(200);
  });

  it('keeps members from owner actions and strangers out entirely', async () => {
    const { owner, collectionId } = await ownerWithCollection();
    const member = client(app);
    await member.login('bror@example.test', await inviteLink(owner, collectionId));

    expect((await member.call('PATCH', `/api/collections/${collectionId}`, { name: 'Mine' })).status).toBe(403);
    expect((await member.call('DELETE', `/api/collections/${collectionId}/invites`)).status).toBe(403);
    // Members may invite.
    expect((await member.call('POST', `/api/collections/${collectionId}/invites`)).status).toBe(201);

    const stranger = client(app);
    await stranger.login('nabo@example.test', await inviteLink(owner, collectionId));
    await stranger.call('POST', '/api/collections', { name: 'Naboerne' });
    const theirs = (await stranger.call('GET', '/api/me')).data!.current_collection_id as string;
    expect((await member.call('GET', `/api/collections/${theirs}/members`)).status).toBe(404);
    expect((await member.call('PATCH', '/api/me', { current_collection_id: theirs })).status).toBe(404);
  });

  it('stops working once withdrawn, also mid-login', async () => {
    const { owner, collectionId } = await ownerWithCollection();
    const token = await inviteLink(owner, collectionId);

    const guest = client(app);
    const start = await guest.call('POST', '/api/auth/start', { email: 'kusine@example.test', invite: token });
    expect(start.status).toBe(200);

    expect((await owner.call('DELETE', `/api/collections/${collectionId}/invites`)).data!.revoked).toBeGreaterThan(0);
    expect((await guest.call('POST', '/api/invites/lookup', { token })).status).toBe(404);

    const code = app.sent.at(-1)!.subject.match(/\d{6}/)![0];
    const verify = await guest.call('POST', '/api/auth/verify', { attempt_id: start.data!.attempt_id, code });
    expect(verify.data!.error.code).toBe('NOT_INVITED');
    expect(guest.loggedIn).toBe(false);
  });

  it('still logs you in when the invitation cannot be used (too many collections)', async () => {
    const { owner, collectionId } = await ownerWithCollection();
    const busy = client(app);
    await busy.login('travl@example.test', await inviteLink(owner, collectionId));
    for (let i = 1; i < 20; i++) expect((await busy.call('POST', '/api/collections', { name: `Samling ${i}` })).status).toBe(201);

    const other = client(app);
    await other.login('arrangoer@example.test', await inviteLink(owner, collectionId));
    await other.call('POST', '/api/collections', { name: 'Klubben' });
    const club = (await other.call('GET', '/api/me')).data!.current_collection_id as string;

    const again = client(app);
    const res = await again.login('travl@example.test', await inviteLink(other, club));
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({ joined_collection_id: null, join_error: 'TOO_MANY_COLLECTIONS' });
    expect((await again.call('GET', '/api/me')).status).toBe(200);
  });

  it('lets a logged-in user join another collection with a link', async () => {
    const { owner, collectionId } = await ownerWithCollection();
    const other = client(app);
    await other.login('ven@example.test', await inviteLink(owner, collectionId));
    await other.call('POST', '/api/collections', { name: 'Madklubben' });
    const club = (await other.call('GET', '/api/me')).data!.current_collection_id as string;

    const res = await owner.call('POST', '/api/invites/accept', { token: await inviteLink(other, club) });
    expect(res.data).toEqual({ collection_id: club, collection_name: 'Madklubben' });
    const me = await owner.call('GET', '/api/me');
    expect(me.data!.current_collection_id).toBe(club);
    expect(me.data!.collections.map((c: { name: string }) => c.name)).toEqual(['Familien', 'Madklubben']);
  });
});

describe('collections and names', () => {
  it('creates, switches and renames', async () => {
    const { owner, collectionId } = await ownerWithCollection();
    const created = await owner.call('POST', '/api/collections', { name: '  Svigerfamilien  ' });
    expect(created.status).toBe(201);
    let me = await owner.call('GET', '/api/me');
    expect(me.data!.current_collection_id).toBe(created.data!.id);

    me = await owner.call('PATCH', '/api/me', { current_collection_id: collectionId });
    expect(me.data!.current_collection_id).toBe(collectionId);

    expect((await owner.call('PATCH', `/api/collections/${created.data!.id}`, { name: 'Svigers' })).status).toBe(200);
  });

  it('validates names', async () => {
    const { owner } = await ownerWithCollection();
    for (const name of ['', '   ', 'x'.repeat(61), 'a\u0000b', 42]) {
      expect((await owner.call('PATCH', '/api/me', { name })).data!.error.code).toBe('INVALID_NAME');
    }
    expect((await owner.call('PATCH', '/api/me', { name: '  Jacob   Hoff ' })).data!.user.name).toBe('Jacob Hoff');
  });

  it('answers unknown routes and methods properly', async () => {
    const { owner } = await ownerWithCollection();
    expect((await owner.call('GET', '/api/nope')).status).toBe(404);
    const res = await owner.call('PUT', '/api/me', {});
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('GET, HEAD, PATCH');
  });
});
