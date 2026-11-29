// Ret godt — frontend entry. Compiled to public/app.js by build.mjs (never edit that file).
import { api, ApiClientError, errorMessage } from './api.ts';
import { loadTranslations, t, updateUI } from './i18n.ts';
import {
  $,
  closeDialog,
  confirmAction,
  formatDate,
  iconElement,
  initDialogs,
  openDialog,
  renderIcons,
  showToast,
  submitButton,
  whileBusy,
} from './ui.ts';

declare const __BUILD_TIMESTAMP__: string;

// ─── State ────────────────────────────────────────────────────────────────────

type Role = 'owner' | 'member';
interface Collection {
  id: string;
  name: string;
  language: string;
  role: Role;
  member_count: number;
}
interface Me {
  user: { id: string; email: string; name: string | null };
  collections: Collection[];
  current_collection_id: string | null;
}
interface Member {
  id: string;
  name: string | null;
  /** Only your own; other members' addresses are not shared. */
  email: string | null;
  role: Role;
}

let me: Me | null = null;
let loginAttempt: { id: string; email: string } | null = null;

const PENDING_INVITE_KEY = 'retgod_pending_invite';
const LAST_EMAIL_KEY = 'retgod_last_email';

/** localStorage can be unavailable (private mode, blocked storage); the app works without it. */
const storage = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string | null): void {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch {
      /* ignore */
    }
  },
};

const currentCollection = (): Collection | null => me?.collections.find((c) => c.id === me?.current_collection_id) ?? null;

// ─── Screens ──────────────────────────────────────────────────────────────────

type Screen = 'loading' | 'login' | 'name' | 'app';
function showScreen(screen: Screen): void {
  for (const name of ['loading', 'login', 'name', 'app'] as const) {
    $(`screen-${name}`).hidden = name !== screen;
  }
}

async function loadMe(): Promise<Me | null> {
  try {
    me = await api<Me>('GET', '/api/me');
    return me;
  } catch (error) {
    if (error instanceof ApiClientError && error.status === 401) {
      me = null;
      return null;
    }
    throw error;
  }
}

/** After login or on start: accept a pending invitation, then show the right screen. */
async function enterApp(): Promise<void> {
  const invite = storage.get(PENDING_INVITE_KEY);
  if (invite && me) {
    storage.set(PENDING_INVITE_KEY, null);
    try {
      const joined = await api<{ collection_id: string; collection_name: string }>('POST', '/api/invites/accept', { token: invite });
      await loadMe();
      showToast(t('collections.joined', { name: joined.collection_name }));
    } catch (error) {
      showToast(errorMessage(error), 'error');
    }
  }
  if (!me) return showLogin();
  if (!me.user.name) {
    showScreen('name');
    $<HTMLInputElement>('input-name').focus();
    return;
  }
  renderApp();
  showScreen('app');
}

// ─── Login ────────────────────────────────────────────────────────────────────

function setLoginError(message: string): void {
  $('login-error').textContent = message;
}

async function showLogin(): Promise<void> {
  showScreen('login');
  showEmailStep();
  const email = storage.get(LAST_EMAIL_KEY);
  if (email) $<HTMLInputElement>('input-email').value = email;

  const notice = $('login-invite');
  notice.hidden = true;
  const invite = storage.get(PENDING_INVITE_KEY);
  if (!invite) return;
  try {
    const info = await api<{ collection_name: string; invited_by: string | null }>('POST', '/api/invites/lookup', { token: invite });
    notice.textContent = info.invited_by
      ? t('auth.invitedBy', { name: info.invited_by, collection: info.collection_name })
      : t('auth.invitedTo', { collection: info.collection_name });
    notice.hidden = false;
  } catch (error) {
    if (error instanceof ApiClientError && error.code === 'INVITE_INVALID') storage.set(PENDING_INVITE_KEY, null);
    setLoginError(errorMessage(error));
  }
}

function showEmailStep(): void {
  $('form-email').hidden = false;
  $('form-code').hidden = true;
  setLoginError('');
}

async function requestCode(email: string): Promise<void> {
  const result = await api<{ attempt_id: string }>('POST', '/api/auth/start', {
    email,
    invite: storage.get(PENDING_INVITE_KEY) ?? undefined,
  });
  loginAttempt = { id: result.attempt_id, email };
  storage.set(LAST_EMAIL_KEY, email);
}

function bindLogin(): void {
  const emailForm = $<HTMLFormElement>('form-email');
  emailForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const email = $<HTMLInputElement>('input-email').value.trim();
    void whileBusy(submitButton(emailForm), async () => {
      setLoginError('');
      try {
        await requestCode(email);
        $('code-sent').textContent = t('auth.codeSent', { email });
        emailForm.hidden = true;
        $('form-code').hidden = false;
        const codeInput = $<HTMLInputElement>('input-code');
        codeInput.value = '';
        codeInput.focus();
      } catch (error) {
        setLoginError(errorMessage(error));
      }
    });
  });

  const codeForm = $<HTMLFormElement>('form-code');
  const codeInput = $<HTMLInputElement>('input-code');
  const verify = () =>
    whileBusy(submitButton(codeForm), async () => {
      if (!loginAttempt) return showEmailStep();
      setLoginError('');
      try {
        const result = await api<{ join_error: string | null }>('POST', '/api/auth/verify', {
          attempt_id: loginAttempt.id,
          code: codeInput.value,
        });
        // The server joined the invitation's collection during login (or says why it could not).
        storage.set(PENDING_INVITE_KEY, null);
        loginAttempt = null;
        await loadMe();
        await enterApp();
        if (result.join_error) showToast(errorMessage(new ApiClientError(409, result.join_error)), 'error');
      } catch (error) {
        const left = error instanceof ApiClientError ? error.extra.attempts_left : undefined;
        setLoginError(typeof left === 'number' ? t('auth.attemptsLeft', { count: left }) : errorMessage(error));
        codeInput.select();
      }
    });
  codeForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void verify();
  });
  // Six digits typed or pasted (or filled in from the SMS/mail suggestion): log in right away.
  codeInput.addEventListener('input', () => {
    codeInput.value = codeInput.value.replace(/\D/g, '').slice(0, 6);
    if (codeInput.value.length === 6) void verify();
  });

  $('btn-resend').addEventListener('click', () => {
    if (!loginAttempt) return showEmailStep();
    const { email } = loginAttempt;
    void whileBusy($<HTMLButtonElement>('btn-resend'), async () => {
      try {
        await requestCode(email);
        setLoginError('');
        showToast(t('auth.codeResent'));
      } catch (error) {
        setLoginError(errorMessage(error));
      }
    });
  });
  $('btn-other-email').addEventListener('click', () => {
    loginAttempt = null;
    showEmailStep();
    $<HTMLInputElement>('input-email').focus();
  });
}

// ─── Name ─────────────────────────────────────────────────────────────────────

async function saveName(name: string): Promise<void> {
  me = await api<Me>('PATCH', '/api/me', { name });
}

function bindName(): void {
  const form = $<HTMLFormElement>('form-name');
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void whileBusy(submitButton(form), async () => {
      try {
        await saveName($<HTMLInputElement>('input-name').value);
        await enterApp();
      } catch (error) {
        $('name-error').textContent = errorMessage(error);
      }
    });
  });
}

// ─── App: header and collection switcher ─────────────────────────────────────

function renderApp(): void {
  $('current-collection-name').textContent = currentCollection()?.name ?? '';
}

function renderCollectionList(): void {
  const list = $('collection-list');
  list.replaceChildren();
  for (const collection of me?.collections ?? []) {
    const isCurrent = collection.id === me?.current_collection_id;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'list-button';
    if (isCurrent) button.setAttribute('aria-current', 'true');

    const text = document.createElement('span');
    text.className = 'list-text';
    const name = document.createElement('span');
    name.className = 'list-title';
    name.textContent = collection.name;
    const meta = document.createElement('span');
    meta.className = 'list-meta';
    meta.textContent = `${t('collections.memberCount', { count: collection.member_count })} · ${t(
      collection.role === 'owner' ? 'collections.roleOwner' : 'collections.roleMember',
    )}`;
    text.append(name, meta);
    button.append(text);
    if (isCurrent) {
      const check = iconElement('check');
      check.setAttribute('aria-label', t('collections.current'));
      check.setAttribute('role', 'img');
      button.append(check);
    }
    button.addEventListener('click', () => void switchCollection(collection.id));

    const item = document.createElement('li');
    item.append(button);
    list.append(item);
  }
}

async function switchCollection(id: string): Promise<void> {
  if (id === me?.current_collection_id) return closeDialog('dlg-collections');
  try {
    me = await api<Me>('PATCH', '/api/me', { current_collection_id: id });
    renderApp();
    closeDialog('dlg-collections');
    showToast(t('collections.switched', { name: currentCollection()?.name ?? '' }));
  } catch (error) {
    showToast(errorMessage(error), 'error');
  }
}

function bindCollections(): void {
  $('btn-collections').addEventListener('click', () => {
    renderCollectionList();
    openDialog('dlg-collections');
  });
  $('btn-collection-settings').addEventListener('click', () => {
    closeDialog('dlg-collections');
    void openCollectionSheet();
  });
  $('btn-invite-empty').addEventListener('click', () => void openCollectionSheet());

  const form = $<HTMLFormElement>('form-new-collection');
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const input = $<HTMLInputElement>('input-new-collection');
    void whileBusy(submitButton(form), async () => {
      try {
        const name = input.value;
        await api('POST', '/api/collections', { name });
        await loadMe();
        input.value = '';
        renderApp();
        closeDialog('dlg-collections');
        showToast(t('collections.created', { name: currentCollection()?.name ?? name }));
      } catch (error) {
        showToast(errorMessage(error), 'error');
      }
    });
  });
}

// ─── One collection: members, invitations, owner settings ────────────────────

async function openCollectionSheet(): Promise<void> {
  const collection = currentCollection();
  if (!collection) return;
  $('dlg-collection-title').textContent = collection.name;
  $('invite-result').hidden = true;
  $('member-list').replaceChildren();
  $('owner-settings').hidden = collection.role !== 'owner';
  $<HTMLInputElement>('input-collection-name').value = collection.name;
  openDialog('dlg-collection');
  await refreshMembers(collection.id);
}

async function refreshMembers(collectionId: string): Promise<void> {
  try {
    const data = await api<{ members: Member[]; active_invites: number }>('GET', `/api/collections/${collectionId}/members`);
    const list = $('member-list');
    list.replaceChildren(
      ...data.members.map((member) => {
        const item = document.createElement('li');
        item.className = 'list-row';
        const text = document.createElement('span');
        text.className = 'list-text';
        const name = document.createElement('span');
        name.className = 'list-title';
        const label = member.name ?? member.email ?? t('collections.unnamed');
        name.textContent = member.id === me?.user.id ? `${label} (${t('collections.you')})` : label;
        const meta = document.createElement('span');
        meta.className = 'list-meta';
        meta.textContent = t(member.role === 'owner' ? 'collections.roleOwner' : 'collections.roleMember');
        text.append(name, meta);
        item.append(text);
        return item;
      }),
    );
    $('active-invites').textContent = t('collections.activeInvites', { count: data.active_invites });
  } catch (error) {
    showToast(errorMessage(error), 'error');
  }
}

async function copyInvite(): Promise<void> {
  const input = $<HTMLInputElement>('invite-url');
  try {
    await navigator.clipboard.writeText(input.value);
    showToast(t('collections.copied'));
  } catch {
    // No clipboard access: select the text so it can be copied by hand.
    input.focus();
    input.select();
  }
}

function bindCollectionSheet(): void {
  $('btn-create-invite').addEventListener('click', () => {
    const collection = currentCollection();
    if (!collection) return;
    void whileBusy($<HTMLButtonElement>('btn-create-invite'), async () => {
      try {
        const invite = await api<{ url: string; expires_at: string }>('POST', `/api/collections/${collection.id}/invites`);
        $<HTMLInputElement>('invite-url').value = invite.url;
        $('invite-expiry').textContent = t('collections.inviteExpiry', { date: formatDate(invite.expires_at) });
        $('btn-share-invite').hidden = typeof navigator.share !== 'function';
        $('invite-result').hidden = false;
        if (collection.role === 'owner') void refreshMembers(collection.id);
      } catch (error) {
        showToast(errorMessage(error), 'error');
      }
    });
  });

  $('btn-share-invite').addEventListener('click', () => {
    const url = $<HTMLInputElement>('invite-url').value;
    const name = currentCollection()?.name ?? '';
    navigator.share({ title: t('app.name'), text: t('collections.shareText', { collection: name }), url }).catch((error: unknown) => {
      // AbortError = the user closed the share sheet.
      if (!(error instanceof DOMException && error.name === 'AbortError')) void copyInvite();
    });
  });
  $('btn-copy-invite').addEventListener('click', () => void copyInvite());

  const renameForm = $<HTMLFormElement>('form-rename-collection');
  renameForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const collection = currentCollection();
    if (!collection) return;
    void whileBusy(submitButton(renameForm), async () => {
      try {
        await api('PATCH', `/api/collections/${collection.id}`, { name: $<HTMLInputElement>('input-collection-name').value });
        await loadMe();
        renderApp();
        $('dlg-collection-title').textContent = currentCollection()?.name ?? '';
        showToast(t('collections.renamed'));
      } catch (error) {
        showToast(errorMessage(error), 'error');
      }
    });
  });

  $('btn-revoke-invites').addEventListener('click', () => {
    const collection = currentCollection();
    if (!collection) return;
    confirmAction(t('collections.revokeConfirmTitle'), t('collections.revokeConfirmMessage'), t('collections.revokeConfirmOk'), async () => {
      try {
        await api('DELETE', `/api/collections/${collection.id}/invites`);
        $('invite-result').hidden = true;
        showToast(t('collections.revoked'));
        await refreshMembers(collection.id);
      } catch (error) {
        showToast(errorMessage(error), 'error');
      }
    });
  });
}

// ─── Account ──────────────────────────────────────────────────────────────────

function bindAccount(): void {
  $('btn-account').addEventListener('click', () => {
    $('account-email').textContent = me?.user.email ?? '';
    $<HTMLInputElement>('input-account-name').value = me?.user.name ?? '';
    openDialog('dlg-account');
  });

  const form = $<HTMLFormElement>('form-account-name');
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void whileBusy(submitButton(form), async () => {
      try {
        await saveName($<HTMLInputElement>('input-account-name').value);
        showToast(t('account.nameSaved'));
        closeDialog('dlg-account');
      } catch (error) {
        showToast(errorMessage(error), 'error');
      }
    });
  });

  $('btn-logout').addEventListener('click', () => {
    void whileBusy($<HTMLButtonElement>('btn-logout'), async () => {
      try {
        await api('POST', '/api/auth/logout');
      } catch (error) {
        // Already logged out on the server is fine; anything else is shown.
        if (!(error instanceof ApiClientError && error.status === 401)) return showToast(errorMessage(error), 'error');
      }
      me = null;
      closeDialog('dlg-account');
      await showLogin();
    });
  });
}

// ─── Start ────────────────────────────────────────────────────────────────────

/** /join?token=… — keep the token through login, and take it out of the address bar. */
function captureInvite(): void {
  const url = new URL(location.href);
  const token = url.searchParams.get('token');
  if (url.pathname === '/join' && token) storage.set(PENDING_INVITE_KEY, token);
  if (url.pathname === '/join') history.replaceState(null, '', '/');
}

/** On preview and local builds, show when the build's last commit was made. */
function showBuildInfo(): void {
  const host = location.hostname;
  const isPreview = host.startsWith('preview.') || host === 'localhost' || host === '127.0.0.1';
  const el = document.getElementById('preview-build-info');
  if (!isPreview || !el || !__BUILD_TIMESTAMP__) return;
  const time = new Date(__BUILD_TIMESTAMP__).toLocaleString(document.documentElement.lang, { dateStyle: 'short', timeStyle: 'short' });
  el.textContent = t('app.previewBuild', { time });
  el.hidden = false;
}

async function init(): Promise<void> {
  captureInvite();
  try {
    // Danish for now; later the language of the chosen collection.
    await loadTranslations('da');
  } catch (error) {
    // Without texts, filling the markup would show raw keys ("app.name"); keep the page as it is.
    console.error(error);
    return;
  }
  updateUI();
  renderIcons();
  initDialogs();
  showBuildInfo();
  bindLogin();
  bindName();
  bindCollections();
  bindCollectionSheet();
  bindAccount();

  try {
    await loadMe();
  } catch (error) {
    showScreen('login');
    setLoginError(errorMessage(error));
    return;
  }
  await enterApp();
}

void init();
