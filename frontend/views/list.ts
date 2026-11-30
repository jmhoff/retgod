// The recipe list (design E): search, tag chips, photo cards, "Ny opskrift".
// Searching can widen to every collection; then results are grouped by collection.
import { formatYield, type Amount } from '../../shared/recipe.ts';
import { api, errorMessage } from '../api.ts';
import { collectionById, currentCollection, state } from '../state.ts';
import { $, el, iconElement, t } from '../ui.ts';

interface ListItem {
  id: string;
  collection_id: string;
  title: string;
  primary_photo_id: string | null;
  tags: string[];
  yield: Amount[];
  source_label: string | null;
}

let activeTag: string | null = null;
let searchAll = false;
let requestSeq = 0;
let searchTimer: ReturnType<typeof setTimeout> | undefined;

function card(item: ListItem, wide: boolean): HTMLAnchorElement {
  const link = el('a', `recipe-card${wide ? ' recipe-card-wide' : ''}`);
  link.href = `/opskrift/${item.id}`;
  link.setAttribute('data-link', '');

  const media = el('div', 'recipe-card-media');
  if (item.primary_photo_id) {
    const img = el('img', 'recipe-card-photo');
    img.src = `/api/photos/${item.primary_photo_id}/thumb`;
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    media.append(img);
  } else {
    media.classList.add('no-photo');
    const label = el('span', 'no-photo-label');
    label.append(iconElement('camera'), document.createTextNode(t('list.noPhoto')));
    media.append(label, el('span', 'no-photo-title', item.title.split(/\s+/)[0] ?? item.title));
  }

  const text = el('div', 'recipe-card-text');
  text.append(el('span', 'recipe-card-title', item.title));
  const meta = [item.source_label ? t('recipe.from', { source: item.source_label }) : null, formatYield(item.yield) || null, ...item.tags]
    .filter(Boolean)
    .join(' · ');
  if (meta) text.append(el('span', 'recipe-card-meta', meta));
  link.append(media, text);
  return link;
}

function renderGrid(items: ListItem[], grouped: boolean): void {
  const grid = $('recipe-grid');
  grid.replaceChildren();
  if (!grouped) {
    items.forEach((item, i) => grid.append(card(item, i === 0)));
    return;
  }
  const byCollection = new Map<string, ListItem[]>();
  for (const item of items) byCollection.set(item.collection_id, [...(byCollection.get(item.collection_id) ?? []), item]);
  for (const [collectionId, group] of byCollection) {
    grid.append(el('h2', 'grid-heading', collectionById(collectionId)?.name ?? ''));
    group.forEach((item) => grid.append(card(item, false)));
  }
}

async function renderTags(collectionId: string): Promise<void> {
  const chips = $('tag-chips');
  const { tags } = await api<{ tags: { name: string; count: number }[] }>('GET', `/api/collections/${collectionId}/tags`);
  if (activeTag && !tags.some((tag) => tag.name === activeTag)) activeTag = null;
  const chip = (label: string, tag: string | null) => {
    const button = el('button', 'chip', label);
    button.type = 'button';
    button.setAttribute('aria-pressed', String(activeTag === tag));
    button.addEventListener('click', () => {
      activeTag = tag;
      void refreshList();
    });
    return button;
  };
  chips.replaceChildren(...(tags.length ? [chip(t('list.all'), null), ...tags.map((tag) => chip(`${tag.name} ${tag.count}`, tag.name))] : []));
  chips.hidden = tags.length === 0 || searchAll;
}

export async function refreshList(): Promise<void> {
  const collection = currentCollection();
  const hasCollections = Boolean(state.me?.collections.length);
  $('no-collection').hidden = hasCollections;
  $('list-tools').hidden = !collection;
  $('btn-new-recipe').hidden = !collection;
  if (!collection) {
    $('recipe-grid').replaceChildren();
    $('list-empty').hidden = true;
    $('list-status').textContent = '';
    return;
  }

  const q = $<HTMLInputElement>('search-input').value.trim();
  const wide = searchAll && q.length > 0;
  const seq = ++requestSeq;
  $('list-status').textContent = t('list.loading');
  try {
    const [{ recipes }] = await Promise.all([
      wide
        ? api<{ recipes: ListItem[] }>('GET', `/api/search?q=${encodeURIComponent(q)}`)
        : api<{ recipes: ListItem[] }>(
            'GET',
            `/api/collections/${collection.id}/recipes?${new URLSearchParams({ ...(q ? { q } : {}), ...(activeTag ? { tag: activeTag } : {}) })}`,
          ),
      renderTags(collection.id),
    ]);
    if (seq !== requestSeq) return; // a newer search has started
    renderGrid(recipes, wide);
    const searching = q.length > 0 || activeTag !== null;
    $('list-empty').hidden = recipes.length > 0 || searching;
    $('list-status').textContent = searching && recipes.length === 0 ? t('list.noHits', { q: q || activeTag || '' }) : '';

    // "Search all your collections": offered while searching; stands out when nothing was found here.
    const allButton = $<HTMLButtonElement>('btn-search-all');
    allButton.hidden = !q || (state.me?.collections.length ?? 0) < 2;
    allButton.textContent = searchAll ? t('list.searchHere', { name: collection.name }) : t('list.searchAll');
    allButton.classList.toggle('btn-primary', !searchAll && recipes.length === 0);
    allButton.classList.toggle('btn-secondary', searchAll || recipes.length > 0);
  } catch (error) {
    if (seq === requestSeq) $('list-status').textContent = errorMessage(error);
  }
}

export function resetListFilters(): void {
  activeTag = null;
  searchAll = false;
  $<HTMLInputElement>('search-input').value = '';
}

export function bindList(): void {
  const input = $<HTMLInputElement>('search-input');
  input.addEventListener('input', () => {
    clearTimeout(searchTimer);
    if (!input.value.trim()) searchAll = false;
    searchTimer = setTimeout(() => void refreshList(), 200);
  });
  $('btn-search-all').addEventListener('click', () => {
    searchAll = !searchAll;
    void refreshList();
  });
}
