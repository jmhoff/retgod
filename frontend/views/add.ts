// New recipe (design E/D flow): paste text or a link → "Læs opskriften" → preview with the
// holes marked and the AI's suggestions → save as version 1 (raw text kept). Or write it yourself.
import type { Recipe } from '../../shared/recipe.ts';
import { renderRecipeBody } from '../../shared/render.ts';
import { api, errorMessage } from '../api.ts';
import { renderLabels } from '../labels.ts';
import { navigate } from '../router.ts';
import { currentCollection } from '../state.ts';
import { $, el, showToast, t, whileBusy } from '../ui.ts';
import { openEditor, parseTagInput } from './editor.ts';

interface Proposal {
  recipe: Recipe;
  tags: string[];
  suggestions: string[];
  source: { kind: 'text' | 'url'; url: string | null; text: string };
}

let mode: 'text' | 'url' = 'text';
let proposal: Proposal | null = null;

function setMode(next: 'text' | 'url'): void {
  mode = next;
  $('tab-text').setAttribute('aria-selected', String(next === 'text'));
  $('tab-url').setAttribute('aria-selected', String(next === 'url'));
  $('panel-text').hidden = next !== 'text';
  $('panel-url').hidden = next !== 'url';
  $('add-error').textContent = '';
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
  showToast(t('add.saved', { title: recipe.title }));
  navigate(`/opskrift/${id}`, true);
}

export function bindAdd(): void {
  $('tab-text').addEventListener('click', () => setMode('text'));
  $('tab-url').addEventListener('click', () => setMode('url'));

  $('btn-import').addEventListener('click', () => {
    const collection = currentCollection();
    if (!collection) return;
    const text = $<HTMLTextAreaElement>('import-text').value;
    const url = $<HTMLInputElement>('import-url').value.trim();
    if (mode === 'text' && !text.trim()) return void ($('add-error').textContent = t('add.needText'));
    if (mode === 'url' && !url) return void ($('add-error').textContent = t('add.needUrl'));
    void whileBusy($<HTMLButtonElement>('btn-import'), async () => {
      $('add-error').textContent = '';
      $('add-working').hidden = false;
      try {
        proposal = await api<Proposal>('POST', `/api/collections/${collection.id}/import`, mode === 'text' ? { text } : { url });
        renderPreview();
      } catch (error) {
        $('add-error').textContent = errorMessage(error);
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
