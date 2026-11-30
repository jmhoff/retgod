// Small UI helpers: icons, toasts, sheets (<dialog>) and a confirmation sheet.
import { t } from './i18n.ts';

// Thin stroke icons, inline SVG (CSP allows no external images we do not host). currentColor.
const ICONS: Record<string, string> = {
  chevron: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
  person: '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"/></svg>',
  close: '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5 9-10"/></svg>',
  search: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>',
  plus: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  shield: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M12 3l7 3v6c0 4-3 7.5-7 9-4-1.5-7-5-7-9V6z"/></svg>',
  back: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>',
  camera: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M4 8h3l2-2.5h6L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
  share: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15V4M8 8l4-4 4 4M5 13v7h14v-7"/></svg>',
  minus: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 12h14"/></svg>',
  pot: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10h16v6a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4z"/><path d="M2 10h2M20 10h2M9 6c0-1 1-1 1-2M14 6c0-1 1-1 1-2"/></svg>',
  more: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>',
};

export function renderIcons(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('[data-icon]').forEach((el) => {
    el.innerHTML = ICONS[el.dataset.icon ?? ''] ?? '';
  });
}

export function iconElement(name: string): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = 'icon';
  span.innerHTML = ICONS[name] ?? '';
  return span;
}

export function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} is missing`);
  return el as T;
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
/**
 * The toast is a popover, so it lands in the top layer above an open <dialog>
 * (showing it again moves it to the top of that layer).
 */
export function showToast(message: string, kind: 'info' | 'error' = 'info'): void {
  const toast = $('toast');
  toast.textContent = message;
  toast.classList.toggle('toast-error', kind === 'error');
  if (toast.matches(':popover-open')) toast.hidePopover();
  toast.showPopover();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    if (toast.matches(':popover-open')) toast.hidePopover();
  }, 3500);
}

/** Wires every <dialog>: [data-close] buttons and taps on the backdrop close it. */
export function initDialogs(): void {
  document.querySelectorAll<HTMLDialogElement>('dialog').forEach((dialog) => {
    dialog.addEventListener('click', (event) => {
      const target = event.target as HTMLElement;
      if (target === dialog || target.closest('[data-close]')) dialog.close();
    });
  });
}

export function openDialog(id: string): HTMLDialogElement {
  const dialog = $<HTMLDialogElement>(id);
  if (!dialog.open) dialog.showModal();
  return dialog;
}

export function closeDialog(id: string): void {
  const dialog = $<HTMLDialogElement>(id);
  if (dialog.open) dialog.close();
}

/** The app's confirmation sheet (never confirm()). Runs onConfirm and closes when done. */
export function confirmAction(title: string, message: string, okLabel: string, onConfirm: () => Promise<void>): void {
  $('dlg-confirm-title').textContent = title;
  $('dlg-confirm-message').textContent = message;
  const ok = $<HTMLButtonElement>('dlg-confirm-ok');
  ok.textContent = okLabel;
  ok.onclick = async () => {
    ok.disabled = true;
    try {
      await onConfirm();
      closeDialog('dlg-confirm');
    } finally {
      ok.disabled = false;
    }
  };
  openDialog('dlg-confirm');
}

/** Disables a form's submit button while `work` runs, so nothing is sent twice. */
export async function whileBusy(button: HTMLButtonElement | null, work: () => Promise<void>): Promise<void> {
  if (button?.disabled) return;
  if (button) button.disabled = true;
  try {
    await work();
  } finally {
    if (button) button.disabled = false;
  }
}

export function submitButton(form: HTMLFormElement): HTMLButtonElement | null {
  return form.querySelector<HTMLButtonElement>('button[type="submit"]');
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(document.documentElement.lang, { day: 'numeric', month: 'long', year: 'numeric' });
}

/** Share a link with the phone's share sheet, else copy it. */
export async function shareOrCopy(url: string, title: string, text: string, inputId: string): Promise<void> {
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, text, url });
      return;
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
    }
  }
  await copyText(url, inputId);
}

export async function copyText(text: string, inputId: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    showToast(t('collections.copied'));
  } catch {
    // No clipboard access: select the text so it can be copied by hand.
    const input = $<HTMLInputElement>(inputId);
    input.focus();
    input.select();
  }
}

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString(document.documentElement.lang, { dateStyle: 'medium', timeStyle: 'short' });
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export { t };
