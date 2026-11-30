// New recipe (design E/D flow): paste text or a link → "Læs opskriften" → preview with the
// holes marked and the AI's suggestions → save as version 1 (raw text kept). Or write it yourself.
import type { Recipe } from '../../shared/recipe.ts';
import { renderRecipeBody } from '../../shared/render.ts';
import { api, errorMessage } from '../api.ts';
import { prepareForImport, UnreadableImageError } from '../photos.ts';
import { renderLabels } from '../labels.ts';
import { navigate } from '../router.ts';
import { currentCollection } from '../state.ts';
import { $, el, showToast, t, whileBusy } from '../ui.ts';
import { openEditor, parseTagInput } from './editor.ts';

interface Proposal {
  recipe: Recipe;
  tags: string[];
  suggestions: string[];
  source: { kind: 'text' | 'url' | 'photo'; url: string | null; text: string; upload_id?: string; image_count?: number };
}

type Mode = 'text' | 'url' | 'photo';
const MAX_PHOTOS = 4;
let mode: Mode = 'text';
let proposal: Proposal | null = null;
let photos: { file: File; url: string }[] = [];

function setMode(next: Mode): void {
  mode = next;
  for (const m of ['text', 'url', 'photo'] as const) {
    $(`tab-${m}`).setAttribute('aria-selected', String(next === m));
    $(`panel-${m}`).hidden = next !== m;
  }
  $('add-error').textContent = '';
}

function renderPhotos(): void {
  $('import-photo-list').replaceChildren(
    ...photos.map((photo, i) => {
      const item = el('li', 'photo-tile');
      const img = el('img');
      img.src = photo.url; // blob: URL of the picked file, never uploaded as is
      img.alt = t('add.photoAlt', { n: i + 1 });
      const remove = el('button', 'btn btn-secondary btn-small', t('add.photoRemove'));
      remove.type = 'button';
      remove.addEventListener('click', () => {
        URL.revokeObjectURL(photo.url);
        photos.splice(i, 1);
        renderPhotos();
      });
      item.append(img, remove);
      return item;
    }),
  );
}

function clearPhotos(): void {
  for (const photo of photos) URL.revokeObjectURL(photo.url);
  photos = [];
  renderPhotos();
}

async function readPhotos(collectionId: string): Promise<Proposal> {
  const form = new FormData();
  for (const photo of photos) form.append('images', await prepareForImport(photo.file), 'side');
  return api<Proposal>('POST', `/api/collections/${collectionId}/import-photo`, form);
}

function showInput(): void {
  $('add-input').hidden = false;
  $('add-preview').hidden = true;
}

function renderPreview(): void {
  if (!proposal) return;
  $('add-input').hidden = true;
  $('add-preview').hidden = false;
  $('preview-title').textContent = proposal.recipe.title;
  // renderRecipeBody escapes every value from the recipe (shared/render.ts).
  $('preview-body').innerHTML = renderRecipeBody(proposal.recipe, renderLabels());
  $<HTMLInputElement>('preview-tags').value = proposal.tags.join(', ');
  $('preview-error').textContent = '';
  $('add-suggestions').hidden = proposal.suggestions.length === 0;
  $('add-suggestion-list').replaceChildren(...proposal.suggestions.map((s) => el('li', '', s)));
  // Photo imports: show how the pictures were read, so misreadings can be caught before saving.
  const fromPhotos = proposal.source.kind === 'photo' && proposal.source.text.length > 0;
  $('preview-transcript').hidden = !fromPhotos;
  $('preview-transcript-text').textContent = fromPhotos ? proposal.source.text : '';
  window.scrollTo(0, 0);
}

export function showAdd(): void {
  const collection = currentCollection();
  if (!collection) return navigate('/', true);
  $('add-target').textContent = t('add.target', { name: collection.name });
  if (!proposal) showInput();
}

async function save(recipe: Recipe, tags: string[], source: Proposal['source'] | null): Promise<void> {
  const collection = currentCollection();
  if (!collection) return;
  const { id } = await api<{ id: string }>('POST', `/api/collections/${collection.id}/recipes`, { recipe, tags, source });
  proposal = null;
  $<HTMLTextAreaElement>('import-text').value = '';
  $<HTMLInputElement>('import-url').value = '';
  clearPhotos();
  showToast(t('add.saved', { title: recipe.title }));
  navigate(`/opskrift/${id}`, true);
}

export function bindAdd(): void {
  // In the preview, "Fjern" on an item under "Det står der ikke" only changes the proposal.
  $('preview-body').addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('.gap-remove');
    if (!button || !proposal) return;
    const index = Number(button.dataset.gapIndex);
    proposal = { ...proposal, recipe: { ...proposal.recipe, gaps: proposal.recipe.gaps.filter((_, i) => i !== index) } };
    renderPreview();
  });

  $('tab-text').addEventListener('click', () => setMode('text'));
  $('tab-url').addEventListener('click', () => setMode('url'));
  $('tab-photo').addEventListener('click', () => setMode('photo'));

  const photoInput = $<HTMLInputElement>('import-photo-input');
  photoInput.addEventListener('change', () => {
    const picked = Array.from(photoInput.files ?? []);
    photoInput.value = '';
    $('add-error').textContent = photos.length + picked.length > MAX_PHOTOS ? t('add.tooManyPhotos') : '';
    for (const file of picked.slice(0, MAX_PHOTOS - photos.length)) photos.push({ file, url: URL.createObjectURL(file) });
    renderPhotos();
  });

  $('btn-import').addEventListener('click', () => {
    const collection = currentCollection();
    if (!collection) return;
    const text = $<HTMLTextAreaElement>('import-text').value;
    const url = $<HTMLInputElement>('import-url').value.trim();
    if (mode === 'text' && !text.trim()) return void ($('add-error').textContent = t('add.needText'));
    if (mode === 'url' && !url) return void ($('add-error').textContent = t('add.needUrl'));
    if (mode === 'photo' && photos.length === 0) return void ($('add-error').textContent = t('add.needPhoto'));
    void whileBusy($<HTMLButtonElement>('btn-import'), async () => {
      $('add-error').textContent = '';
      $('add-working').textContent = t(mode === 'photo' ? 'add.workingPhoto' : 'add.working');
      $('add-working').hidden = false;
      try {
        proposal =
          mode === 'photo'
            ? await readPhotos(collection.id)
            : await api<Proposal>('POST', `/api/collections/${collection.id}/import`, mode === 'text' ? { text } : { url });
        renderPreview();
      } catch (error) {
        $('add-error').textContent = error instanceof UnreadableImageError ? t('photos.unreadable') : errorMessage(error);
      } finally {
        $('add-working').hidden = true;
      }
    });
  });

  $('btn-save-import').addEventListener('click', () => {
    if (!proposal) return;
    const current = proposal;
    void whileBusy($<HTMLButtonElement>('btn-save-import'), async () => {
      try {
        await save(current.recipe, parseTagInput($<HTMLInputElement>('preview-tags').value), current.source);
      } catch (error) {
        $('preview-error').textContent = errorMessage(error);
      }
    });
  });

  $('btn-edit-import').addEventListener('click', () => {
    if (!proposal) return;
    openEditor({
      recipe: proposal.recipe,
      tags: null,
      title: t('editor.title'),
      save: async (recipe) => {
        if (!proposal) return;
        proposal = { ...proposal, recipe };
        renderPreview();
      },
    });
  });

  $('btn-restart-import').addEventListener('click', () => {
    proposal = null;
    showInput();
  });

  $('btn-write-yourself').addEventListener('click', () => {
    openEditor({ recipe: null, tags: [], title: t('editor.newTitle'), save: (recipe, tags) => save(recipe, tags ?? [], null) });
  });
}
