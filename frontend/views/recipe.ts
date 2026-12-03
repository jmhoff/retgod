// One recipe (design E): photo hero, title, body, the prompt field at the bottom, and the
// sheets for editing, history, photos, sharing, the original text and deletion.
import { diffLines, formatNumber, formatYield, recipeToText, scaleRecipe, scaleSteps, type Recipe } from '../../shared/recipe.ts';
import { renderRecipeBody } from '../../shared/render.ts';
import { api, ApiClientError, errorMessage } from '../api.ts';
import { durationWords, renderLabels, textLabels } from '../labels.ts';
import { UnreadableImageError, uploadPhoto } from '../photos.ts';
import { goBack, navigate } from '../router.ts';
import {
  $,
  closeDialog,
  confirmAction,
  copyText,
  el,
  formatDate,
  formatDateTime,
  iconElement,
  openDialog,
  shareOrCopy,
  showToast,
  t,
  whileBusy,
} from '../ui.ts';
import { bindCook, openCook } from './cook.ts';
import { openEditor } from './editor.ts';

interface Photo {
  id: string;
  width: number;
  height: number;
  can_delete: boolean;
}
interface RecipeData {
  id: string;
  collection_id: string;
  version: number;
  recipe: Recipe;
  tags: string[];
  photos: Photo[];
  primary_photo_id: string | null;
  can_delete: boolean;
  updated_at: string;
  updated_by_name: string | null;
  share: { active: boolean; created_at: string | null };
  has_source: boolean;
}

let current: RecipeData | null = null;
/** Portion scaling for the open recipe: view only, never saved. */
let factor = 1;
let cookedRecipeId: string | null = null;
let pendingAnswer: { question: string; answer: string; baseVersion: number } | null = null;
let pendingProposal: { recipe: Recipe; message: string; baseVersion: number } | null = null;

const asText = (recipe: Recipe) => recipeToText(recipe, textLabels(), durationWords()).split('\n');

function renderDiff(containerId: string, before: Recipe, after: Recipe): boolean {
  const diff = diffLines(asText(before), asText(after));
  const container = $(containerId);
  container.replaceChildren(
    ...diff.map((line) => {
      const row = el(line.kind === 'removed' ? 'del' : line.kind === 'added' ? 'ins' : 'span', `diff-line diff-${line.kind}`, line.text || ' ');
      return row;
    }),
  );
  return diff.some((line) => line.kind !== 'same');
}

// ─── Rendering ───────────────────────────────────────────────────────────────

function renderHero(data: RecipeData): void {
  const hero = $('recipe-hero');
  hero.replaceChildren();
  const count = $('hero-count');
  if (data.photos.length === 0) {
    const empty = el('div', 'hero-empty');
    const label = el('span', 'no-photo-label');
    label.append(iconElement('camera'), document.createTextNode(t('list.noPhoto')));
    empty.append(label);
    hero.append(empty);
    count.hidden = true;
    return;
  }
  for (const photo of data.photos) {
    const img = el('img', 'hero-photo');
    img.src = `/api/photos/${photo.id}/large`;
    img.alt = t('recipe.photoAlt', { title: data.recipe.title });
    img.width = photo.width;
    img.height = photo.height;
    img.decoding = 'async';
    hero.append(img);
  }
  const update = () => {
    const index = Math.round(hero.scrollLeft / Math.max(1, hero.clientWidth));
    count.textContent = t('recipe.photoCount', { n: Math.min(index + 1, data.photos.length), total: data.photos.length });
  };
  count.hidden = data.photos.length < 2;
  hero.scrollLeft = 0;
  hero.onscroll = update;
  update();
}

function render(data: RecipeData): void {
  current = data;
  document.title = `${data.recipe.title} · ${t('app.name')}`;
  renderHero(data);
  $('recipe-title').textContent = data.recipe.title;
  const meta = [data.recipe.source.label ? t('recipe.from', { source: data.recipe.source.label }) : null, ...data.tags].filter(Boolean);
  $('recipe-meta').textContent = meta.join(' · ');
  $('recipe-meta').hidden = meta.length === 0;
  renderBody();
  $('recipe-version').textContent = data.updated_by_name
    ? t('recipe.version', { version: data.version, date: formatDate(data.updated_at), name: data.updated_by_name })
    : t('recipe.versionNoName', { version: data.version, date: formatDate(data.updated_at) });
  $('menu-delete').hidden = !data.can_delete;
  if (!pendingAnswer) $('ask-answer').hidden = true;
}

function renderBody(): void {
  if (!current) return;
  const scaled = scaleRecipe(current.recipe, factor);
  // renderRecipeBody escapes every value from the recipe (shared/render.ts).
  $('recipe-body').innerHTML = renderRecipeBody(scaled, renderLabels());
  const steps = scaleSteps(current.recipe);
  const yieldText = formatYield(scaled.yield);
  const hasNumericYield = current.recipe.yield.some((y) => y.amount !== null);
  $('btn-scale-reset').textContent =
    hasNumericYield && yieldText ? yieldText : factor === 1 ? t('scale.whole') : t('scale.factor', { factor: formatNumber(factor) });
  $<HTMLButtonElement>('btn-scale-down').disabled = factor <= steps[0]!;
  $<HTMLButtonElement>('btn-scale-up').disabled = factor >= steps[steps.length - 1]!;
  const hasAmounts = current.recipe.ingredientGroups.some((g) => g.items.some((i) => i.amount !== null));
  (document.querySelector('.scaler') as HTMLElement).hidden = !hasAmounts;
  $('scale-note').hidden = factor === 1;
  $('scale-note').textContent = t('scale.note');
}

function stepScale(direction: 1 | -1): void {
  if (!current) return;
  const steps = scaleSteps(current.recipe);
  const next = direction > 0 ? steps.find((s) => s > factor + 1e-9) : [...steps].reverse().find((s) => s < factor - 1e-9);
  if (next === undefined) return;
  factor = next;
  renderBody();
}

async function load(id: string): Promise<void> {
  render(await api<RecipeData>('GET', `/api/recipes/${id}`));
}

export async function showRecipe(id: string): Promise<void> {
  if (current?.id !== id) {
    current = null;
    factor = 1;
    pendingAnswer = null;
    $('recipe-title').textContent = '';
    $('recipe-body').replaceChildren();
    $('recipe-hero').replaceChildren();
    $('ask-answer').hidden = true;
  }
  try {
    await load(id);
  } catch (error) {
    showToast(errorMessage(error), 'error');
    if (error instanceof ApiClientError && error.status === 404) navigate('/', true);
  }
}

/** Saves a new version; on a conflict, shows the newest version instead and says why. */
async function saveVersion(recipe: Recipe, baseVersion: number, kind: 'manual' | 'prompt', prompt: string | null): Promise<boolean> {
  if (!current) return false;
  try {
    await api('PUT', `/api/recipes/${current.id}`, { recipe, base_version: baseVersion, kind, prompt });
    await load(current.id);
    return true;
  } catch (error) {
    showToast(errorMessage(error), 'error');
    if (error instanceof ApiClientError && error.code === 'VERSION_CONFLICT') await load(current.id);
    return false;
  }
}

// ─── The prompt field ────────────────────────────────────────────────────────

function bindAsk(): void {
  const form = $<HTMLFormElement>('form-ask');
  const input = $<HTMLTextAreaElement>('ask-input');
  // Enter makes a new line; Ctrl/Cmd+Enter sends. The field grows with its text (up to max-height in CSS).
  const fit = (): void => {
    input.style.height = 'auto';
    input.style.height = `${input.scrollHeight}px`;
  };
  input.addEventListener('input', fit);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const message = input.value.trim();
    if (!current || !message) return;
    const data = current;
    void whileBusy(form.querySelector('button'), async () => {
      pendingAnswer = null;
      $('ask-answer').hidden = false;
      $('ask-question').textContent = t('ask.youAsked', { q: message });
      $('ask-text').textContent = t('ask.thinking');
      $('btn-answer-note').hidden = true;
      try {
        const result = await api<
          { kind: 'edit'; recipe: Recipe; summary: string; base_version: number } | { kind: 'answer'; answer: string; base_version: number }
        >('POST', `/api/recipes/${data.id}/ask`, { message, base_version: data.version });
        input.value = '';
        fit();
        if (result.kind === 'answer') {
          pendingAnswer = { question: message, answer: result.answer, baseVersion: result.base_version };
          $('ask-text').textContent = result.answer;
          $('btn-answer-note').hidden = false;
          return;
        }
        $('ask-answer').hidden = true;
        pendingProposal = { recipe: result.recipe, message, baseVersion: result.base_version };
        $('proposal-summary').textContent = result.summary;
        const changed = renderDiff('proposal-diff', data.recipe, result.recipe);
        $('btn-proposal-accept').hidden = !changed;
        if (!changed) $('proposal-summary').textContent = t('ask.noChange');
        openDialog('dlg-proposal');
      } catch (error) {
        $('ask-text').textContent = errorMessage(error);
        if (error instanceof ApiClientError && error.code === 'VERSION_CONFLICT') await load(data.id);
      }
    });
  });

  $('btn-answer-note').addEventListener('click', () => {
    if (!current || !pendingAnswer) return;
    const { question, answer, baseVersion } = pendingAnswer;
    const recipe = { ...current.recipe, notes: [...current.recipe.notes, answer] };
    void whileBusy($<HTMLButtonElement>('btn-answer-note'), async () => {
      if (await saveVersion(recipe, baseVersion, 'prompt', question)) {
        pendingAnswer = null;
        $('ask-answer').hidden = true;
        showToast(t('ask.noteSaved'));
      }
    });
  });
  $('btn-answer-close').addEventListener('click', () => {
    pendingAnswer = null;
    $('ask-answer').hidden = true;
  });

  $('btn-proposal-accept').addEventListener('click', () => {
    if (!pendingProposal) return;
    const { recipe, message, baseVersion } = pendingProposal;
    void whileBusy($<HTMLButtonElement>('btn-proposal-accept'), async () => {
      if (await saveVersion(recipe, baseVersion, 'prompt', message)) {
        pendingProposal = null;
        closeDialog('dlg-proposal');
        showToast(t('ask.accepted'));
      }
    });
  });
  $('dlg-proposal').addEventListener('close', () => {
    pendingProposal = null;
  });
}

// ─── History ─────────────────────────────────────────────────────────────────

interface VersionEntry {
  version: number;
  kind: 'import' | 'manual' | 'prompt' | 'restore';
  prompt: string | null;
  created_at: string;
  created_by_name: string | null;
}

let historyVersion: number | null = null;

async function openHistory(): Promise<void> {
  if (!current) return;
  const data = current;
  $('history-list').replaceChildren();
  $('history-list').hidden = false;
  $('history-version').hidden = true;
  openDialog('dlg-history');
  try {
    const { versions } = await api<{ versions: VersionEntry[] }>('GET', `/api/recipes/${data.id}/versions`);
    $('history-list').replaceChildren(
      ...versions.map((v) => {
        const button = el('button', 'list-button');
        button.type = 'button';
        const text = el('span', 'list-text');
        text.append(el('span', 'list-title', v.version === data.version ? `${t('history.entry', { version: v.version })} · ${t('history.current')}` : t('history.entry', { version: v.version })));
        // The first version is how the recipe came in, whether imported or written by hand.
        const kind = t(v.version === 1 ? 'history.kind_import' : `history.kind_${v.kind}`);
        const date = formatDateTime(v.created_at);
        text.append(
          el('span', 'list-meta', v.created_by_name ? t('history.metaBy', { kind, date, name: v.created_by_name }) : t('history.meta', { kind, date })),
        );
        if (v.prompt) text.append(el('span', 'list-meta list-quote', `»${v.prompt}«`));
        button.append(text);
        button.addEventListener('click', () => void showVersion(v.version));
        const item = el('li');
        item.append(button);
        return item;
      }),
    );
  } catch (error) {
    showToast(errorMessage(error), 'error');
  }
}

async function showVersion(version: number): Promise<void> {
  if (!current) return;
  try {
    const { recipe } = await api<{ recipe: Recipe }>('GET', `/api/recipes/${current.id}/versions/${version}`);
    historyVersion = version;
    $('history-list').hidden = true;
    $('history-version').hidden = false;
    $('history-version-title').textContent = t('history.compare', { version });
    // current → that version: what restoring would change.
    const changed = renderDiff('history-diff', current.recipe, recipe);
    if (!changed) $('history-diff').replaceChildren(el('p', 'hint', t('history.same')));
    $('btn-restore').hidden = !changed || version === current.version;
  } catch (error) {
    showToast(errorMessage(error), 'error');
  }
}

function bindHistory(): void {
  $('btn-history-back').addEventListener('click', () => {
    $('history-list').hidden = false;
    $('history-version').hidden = true;
  });
  $('btn-restore').addEventListener('click', () => {
    if (!current || historyVersion === null) return;
    const data = current;
    const version = historyVersion;
    void whileBusy($<HTMLButtonElement>('btn-restore'), async () => {
      try {
        await api('POST', `/api/recipes/${data.id}/restore`, { version, base_version: data.version });
        await load(data.id);
        closeDialog('dlg-history');
        showToast(t('history.restored', { version }));
      } catch (error) {
        showToast(errorMessage(error), 'error');
        if (error instanceof ApiClientError && error.code === 'VERSION_CONFLICT') await load(data.id);
      }
    });
  });
}

// ─── Photos ──────────────────────────────────────────────────────────────────

async function uploadFiles(files: FileList | null): Promise<void> {
  if (!current || !files?.length) return;
  const id = current.id;
  showToast(t('recipe.uploading'));
  let failed = false;
  for (const file of Array.from(files)) {
    try {
      await uploadPhoto(id, file);
    } catch (error) {
      failed = true;
      showToast(error instanceof UnreadableImageError ? t('photos.unreadable') : errorMessage(error), 'error');
    }
  }
  await load(id);
  renderPhotoGrid();
  if (!failed) showToast(t('recipe.uploaded'));
}

function renderPhotoGrid(): void {
  if (!current) return;
  const data = current;
  const grid = $('photo-grid');
  if (data.photos.length === 0) {
    grid.replaceChildren(el('li', 'hint', t('photos.empty')));
    return;
  }
  grid.replaceChildren(
    ...data.photos.map((photo) => {
      const item = el('li', 'photo-tile');
      const img = el('img');
      img.src = `/api/photos/${photo.id}/thumb`;
      img.alt = t('recipe.photoAlt', { title: data.recipe.title });
      img.loading = 'lazy';
      item.append(img);
      const actions = el('div', 'photo-actions');
      if (photo.id === data.primary_photo_id) {
        actions.append(el('span', 'badge', t('photos.primary')));
      } else {
        const primary = el('button', 'btn btn-secondary btn-small', t('photos.makePrimary'));
        primary.type = 'button';
        primary.addEventListener('click', () =>
          void whileBusy(primary, async () => {
            try {
              await api('PUT', `/api/recipes/${data.id}/primary-photo`, { photo_id: photo.id });
              await load(data.id);
              renderPhotoGrid();
            } catch (error) {
              showToast(errorMessage(error), 'error');
            }
          }),
        );
        actions.append(primary);
      }
      if (photo.can_delete) {
        const del = el('button', 'btn btn-danger btn-small', t('photos.delete'));
        del.type = 'button';
        del.addEventListener('click', () =>
          confirmAction(t('photos.deleteConfirmTitle'), t('photos.deleteConfirmMessage'), t('photos.delete'), async () => {
            try {
              await api('DELETE', `/api/photos/${photo.id}`);
              await load(data.id);
              renderPhotoGrid();
              showToast(t('photos.deleted'));
            } catch (error) {
              showToast(errorMessage(error), 'error');
            }
          }),
        );
        actions.append(del);
      }
      item.append(actions);
      return item;
    }),
  );
}

// ─── Share ───────────────────────────────────────────────────────────────────

function renderShare(): void {
  if (!current) return;
  const share = current.share;
  $('share-status').hidden = !share.active;
  if (share.active && share.created_at) $('share-status').textContent = t('share.active', { date: formatDate(share.created_at) });
  $('btn-share-create').textContent = share.active ? t('share.createNew') : t('share.create');
  $('btn-share-revoke').hidden = !share.active;
}

function bindShare(): void {
  $('btn-share').addEventListener('click', () => {
    $('share-result').hidden = true;
    renderShare();
    openDialog('dlg-share');
  });
  $('btn-share-create').addEventListener('click', () => {
    if (!current) return;
    const data = current;
    void whileBusy($<HTMLButtonElement>('btn-share-create'), async () => {
      try {
        const { url } = await api<{ url: string }>('POST', `/api/recipes/${data.id}/share`);
        $<HTMLInputElement>('share-url').value = url;
        $('share-result').hidden = false;
        data.share = { active: true, created_at: new Date().toISOString() };
        renderShare();
        $('share-status').hidden = true;
      } catch (error) {
        showToast(errorMessage(error), 'error');
      }
    });
  });
  $('btn-share-send').addEventListener('click', () => {
    if (!current) return;
    void shareOrCopy($<HTMLInputElement>('share-url').value, current.recipe.title, t('share.shareText', { title: current.recipe.title }), 'share-url');
  });
  $('btn-share-copy').addEventListener('click', () => void copyText($<HTMLInputElement>('share-url').value, 'share-url'));
  $('btn-share-revoke').addEventListener('click', () => {
    if (!current) return;
    const data = current;
    void whileBusy($<HTMLButtonElement>('btn-share-revoke'), async () => {
      try {
        await api('DELETE', `/api/recipes/${data.id}/share`);
        data.share = { active: false, created_at: null };
        $('share-result').hidden = true;
        renderShare();
        showToast(t('share.revoked'));
      } catch (error) {
        showToast(errorMessage(error), 'error');
      }
    });
  });
}

// ─── Menu: edit, photos, history, source, delete ─────────────────────────────

function bindMenu(): void {
  $('btn-recipe-menu').addEventListener('click', () => openDialog('dlg-recipe-menu'));

  $('menu-edit').addEventListener('click', () => {
    if (!current) return;
    const data = current;
    closeDialog('dlg-recipe-menu');
    openEditor({
      recipe: data.recipe,
      tags: data.tags,
      title: t('editor.title'),
      save: async (recipe, tags) => {
        // `current`, not `data`: after a failed try it has been reloaded, so a retry is based on
        // the newest version (the conflict message has told the user someone else saved).
        try {
          const now = current ?? data;
          if (JSON.stringify(recipe) !== JSON.stringify(now.recipe)) {
            await api('PUT', `/api/recipes/${now.id}`, { recipe, base_version: now.version, kind: 'manual' });
            await load(now.id);
          }
          const latest = current ?? now;
          if (tags && tags.join('\u0000') !== latest.tags.join('\u0000')) {
            await api('PUT', `/api/recipes/${latest.id}/tags`, { tags });
            await load(latest.id);
          }
          showToast(t('recipe.saved'));
        } catch (error) {
          await load(data.id).catch(() => undefined);
          throw error;
        }
      },
    });
  });

  $('menu-photos').addEventListener('click', () => {
    closeDialog('dlg-recipe-menu');
    renderPhotoGrid();
    openDialog('dlg-photos');
  });

  $('menu-history').addEventListener('click', () => {
    closeDialog('dlg-recipe-menu');
    void openHistory();
  });

  $('menu-source').addEventListener('click', () => {
    if (!current) return;
    const data = current;
    closeDialog('dlg-recipe-menu');
    $('source-text').textContent = '';
    $('source-images').replaceChildren();
    $('source-meta').textContent = data.has_source ? '' : t('recipe.noSource');
    openDialog('dlg-source');
    if (!data.has_source) return;
    void api<{ kind: string; url: string | null; raw_text: string; image_count: number; created_at: string }>('GET', `/api/recipes/${data.id}/source`)
      .then((source) => {
        const date = formatDate(source.created_at);
        $('source-meta').textContent =
          source.kind === 'photo'
            ? t('recipe.sourceFromPhoto', { date })
            : source.url
              ? t('recipe.sourceFromUrl', { url: source.url, date })
              : t('recipe.sourceFromText', { date });
        $('source-images').replaceChildren(
          ...Array.from({ length: source.image_count }, (_, i) => {
            const img = el('img', 'source-image');
            img.src = `/api/recipes/${data.id}/source/images/${i}`;
            img.alt = t('add.photoAlt', { n: i + 1 });
            img.loading = 'lazy';
            return img;
          }),
        );
        $('source-text').textContent = source.raw_text;
      })
      .catch((error: unknown) => showToast(errorMessage(error), 'error'));
  });

  $('menu-delete').addEventListener('click', () => {
    if (!current) return;
    const data = current;
    closeDialog('dlg-recipe-menu');
    confirmAction(
      t('recipe.deleteConfirmTitle', { title: data.recipe.title }),
      t('recipe.deleteConfirmMessage'),
      t('recipe.deleteConfirmOk'),
      async () => {
        try {
          await api('DELETE', `/api/recipes/${data.id}`);
          current = null;
          showToast(t('recipe.deleted'));
          goBack('/');
        } catch (error) {
          showToast(errorMessage(error), 'error');
        }
      },
    );
  });
}

/** "Fjern" next to an item under "Det står der ikke": saved as a new version, like any change. */
function bindGapRemoval(): void {
  $('recipe-body').addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('.gap-remove');
    if (!button || !current) return;
    const index = Number(button.dataset.gapIndex);
    const data = current;
    if (!Number.isInteger(index) || index < 0 || index >= data.recipe.gaps.length) return;
    const recipe = { ...data.recipe, gaps: data.recipe.gaps.filter((_, i) => i !== index) };
    void whileBusy(button, async () => {
      if (await saveVersion(recipe, data.version, 'manual', null)) showToast(t('recipe.gapRemoved'));
    });
  });
}

export function bindRecipe(): void {
  bindCook();
  bindGapRemoval();
  $('btn-scale-up').addEventListener('click', () => stepScale(1));
  $('btn-scale-down').addEventListener('click', () => stepScale(-1));
  $('btn-scale-reset').addEventListener('click', () => {
    factor = 1;
    renderBody();
  });
  $('btn-cook').addEventListener('click', () => {
    if (!current) return;
    openCook(scaleRecipe(current.recipe, factor), cookedRecipeId === current.id, current.id, current.version);
    cookedRecipeId = current.id;
  });
  bindAsk();
  bindHistory();
  bindShare();
  bindMenu();
  for (const id of ['photo-input', 'photo-input-sheet']) {
    const input = $<HTMLInputElement>(id);
    input.addEventListener('change', () => {
      void uploadFiles(input.files).finally(() => {
        input.value = '';
      });
    });
  }
}
