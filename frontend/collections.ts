// Collection switcher, one collection's sheet (members, invitations, owner settings,
// deletion) and the account sheet.
import { api, ApiClientError, errorMessage } from './api.ts';
import { saveName, showLogin } from './auth.ts';
import { currentCollection, emit, loadMe, state, type Role } from './state.ts';
import {
  $,
  closeDialog,
  confirmAction,
  copyText,
  formatDate,
  iconElement,
  openDialog,
  shareOrCopy,
  showToast,
  submitButton,
  t,
  whileBusy,
} from './ui.ts';

interface Member {
  id: string;
  name: string | null;
  /** Only your own; other members' addresses are not shared. */
  email: string | null;
  role: Role;
}

export function renderCollectionName(): void {
  $('current-collection-name').textContent = currentCollection()?.name ?? '';
}

function renderCollectionList(): void {
  const list = $('collection-list');
  list.replaceChildren();
  for (const collection of state.me?.collections ?? []) {
    const isCurrent = collection.id === state.me?.current_collection_id;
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
  $('btn-collection-settings').hidden = !currentCollection();
}

export async function switchCollection(id: string, quiet = false): Promise<void> {
  if (id === state.me?.current_collection_id) return closeDialog('dlg-collections');
  try {
    state.me = await api('PATCH', '/api/me', { current_collection_id: id });
    renderCollectionName();
    closeDialog('dlg-collections');
    emit('collection-changed');
    if (!quiet) showToast(t('collections.switched', { name: currentCollection()?.name ?? '' }));
  } catch (error) {
    showToast(errorMessage(error), 'error');
  }
}

export function openCollections(): void {
  renderCollectionList();
  openDialog('dlg-collections');
}

export async function openCollectionSheet(): Promise<void> {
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
    $('member-list').replaceChildren(
      ...data.members.map((member) => {
        const item = document.createElement('li');
        item.className = 'list-row';
        const text = document.createElement('span');
        text.className = 'list-text';
        const name = document.createElement('span');
        name.className = 'list-title';
        const label = member.name ?? member.email ?? t('collections.unnamed');
        name.textContent = member.id === state.me?.user.id ? `${label} (${t('collections.you')})` : label;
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

export function bindCollections(): void {
  $('btn-collections').addEventListener('click', openCollections);
  $('btn-create-first-collection').addEventListener('click', () => {
    openCollections();
    $<HTMLInputElement>('input-new-collection').focus();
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
        renderCollectionName();
        closeDialog('dlg-collections');
        emit('collection-changed');
        showToast(t('collections.created', { name: currentCollection()?.name ?? name }));
      } catch (error) {
        showToast(errorMessage(error), 'error');
      }
    });
  });

  $('btn-create-invite').addEventListener('click', () => {
    const collection = currentCollection();
    if (!collection) return;
    void whileBusy($<HTMLButtonElement>('btn-create-invite'), async () => {
      try {
        const invite = await api<{ url: string; expires_at: string }>('POST', `/api/collections/${collection.id}/invites`);
        $<HTMLInputElement>('invite-url').value = invite.url;
        $('invite-expiry').textContent = t('collections.inviteExpiry', { date: formatDate(invite.expires_at) });
        $('invite-result').hidden = false;
        if (collection.role === 'owner') void refreshMembers(collection.id);
      } catch (error) {
        showToast(errorMessage(error), 'error');
      }
    });
  });
  $('btn-share-invite').addEventListener('click', () => {
    const name = currentCollection()?.name ?? '';
    void shareOrCopy($<HTMLInputElement>('invite-url').value, t('app.name'), t('collections.shareText', { collection: name }), 'invite-url');
  });
  $('btn-copy-invite').addEventListener('click', () => void copyText($<HTMLInputElement>('invite-url').value, 'invite-url'));

  const renameForm = $<HTMLFormElement>('form-rename-collection');
  renameForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const collection = currentCollection();
    if (!collection) return;
    void whileBusy(submitButton(renameForm), async () => {
      try {
        await api('PATCH', `/api/collections/${collection.id}`, { name: $<HTMLInputElement>('input-collection-name').value });
        await loadMe();
        renderCollectionName();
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

  $('btn-delete-collection').addEventListener('click', () => {
    const collection = currentCollection();
    if (!collection) return;
    confirmAction(
      t('collections.deleteConfirmTitle', { name: collection.name }),
      t('collections.deleteConfirmMessage'),
      t('collections.deleteConfirmOk'),
      async () => {
        try {
          await api('DELETE', `/api/collections/${collection.id}`);
          await loadMe();
          closeDialog('dlg-collection');
          renderCollectionName();
          emit('collection-changed');
          showToast(t('collections.deleted', { name: collection.name }));
        } catch (error) {
          showToast(errorMessage(error), 'error');
        }
      },
    );
  });

  // Account
  $('btn-account').addEventListener('click', () => {
    $('account-email').textContent = state.me?.user.email ?? '';
    $<HTMLInputElement>('input-account-name').value = state.me?.user.name ?? '';
    openDialog('dlg-account');
  });
  const accountForm = $<HTMLFormElement>('form-account-name');
  accountForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void whileBusy(submitButton(accountForm), async () => {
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
      state.me = null;
      closeDialog('dlg-account');
      emit('logged-out');
      history.replaceState(null, '', '/');
      await showLogin();
    });
  });
}
