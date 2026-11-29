// Small UI helpers: icons, toasts, sheets (<dialog>) and a confirmation sheet.
import { t } from './i18n.ts';

// Thin stroke icons, inline SVG (CSP allows no external images we do not host). currentColor.
const ICONS: Record<string, string> = {
  chevron: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
  person: '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"/></svg>',
  close: '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5 9-10"/></svg>',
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

export { t };
