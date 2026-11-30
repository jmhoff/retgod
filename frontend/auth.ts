// Login (email → code) and the name step after the first login.
import { api, ApiClientError, errorMessage } from './api.ts';
import { loadMe, state, storage } from './state.ts';
import { $, showToast, submitButton, t, whileBusy } from './ui.ts';

export const PENDING_INVITE_KEY = 'retgod_pending_invite';
const LAST_EMAIL_KEY = 'retgod_last_email';

let loginAttempt: { id: string; email: string } | null = null;
let afterLogin: () => Promise<void> = async () => {};

type Screen = 'loading' | 'login' | 'name' | 'app';
export function showScreen(screen: Screen): void {
  for (const name of ['loading', 'login', 'name', 'app'] as const) $(`screen-${name}`).hidden = name !== screen;
}

export function setLoginError(message: string): void {
  $('login-error').textContent = message;
}

function showEmailStep(): void {
  $('form-email').hidden = false;
  $('form-code').hidden = true;
  setLoginError('');
}

export async function showLogin(): Promise<void> {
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

async function requestCode(email: string): Promise<void> {
  const result = await api<{ attempt_id: string }>('POST', '/api/auth/start', { email, invite: storage.get(PENDING_INVITE_KEY) ?? undefined });
  loginAttempt = { id: result.attempt_id, email };
  storage.set(LAST_EMAIL_KEY, email);
}

export function bindAuth(onLoggedIn: () => Promise<void>): void {
  afterLogin = onLoggedIn;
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
        const result = await api<{ join_error: string | null }>('POST', '/api/auth/verify', { attempt_id: loginAttempt.id, code: codeInput.value });
        // The server joined the invitation's collection during login (or says why it could not).
        storage.set(PENDING_INVITE_KEY, null);
        loginAttempt = null;
        await loadMe();
        await afterLogin();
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
  // Six digits typed or pasted (or filled in from the mail suggestion): log in right away.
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

  const nameForm = $<HTMLFormElement>('form-name');
  nameForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void whileBusy(submitButton(nameForm), async () => {
      try {
        await saveName($<HTMLInputElement>('input-name').value);
        await afterLogin();
      } catch (error) {
        $('name-error').textContent = errorMessage(error);
      }
    });
  });
}

export async function saveName(name: string): Promise<void> {
  state.me = await api('PATCH', '/api/me', { name });
}
