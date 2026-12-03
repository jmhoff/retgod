// Cook mode (plan, step 9): the ingredients as a checklist, then one step at a time in big
// text, and the screen kept on with the Screen Wake Lock API while it is open. Each step lists
// the ingredients it uses: linked by the AI once per version (GET …/step-ingredients), guessed
// from the step text until that answer is here (or if the AI is not available).
import {
  countSteps,
  flatIngredients,
  formatDuration,
  formatIngredientAmount,
  formatNumber,
  guessStepIngredients,
  normaliseStepLinks,
  type Ingredient,
  type Recipe,
  type Step,
  type StepLinks,
} from '../../shared/recipe.ts';
import { api } from '../api.ts';
import { renderLabels } from '../labels.ts';
import { $, el, openDialog, t } from '../ui.ts';

interface Page {
  group: string | null;
  step: Step;
  ingredients: Ingredient[];
}

let recipe: Recipe | null = null;
let pages: Page[] = [];
/** -1 = the ingredient checklist; 0… = steps. */
let index = -1;
const checked = new Set<string>();
let wakeLock: WakeLockSentinel | null = null;
/** "<recipe id>:<version>" of the recipe in cook mode. */
let cookKey: string | null = null;
/** The AI's links per recipe version, kept for the session so reopening is instant. */
const linked = new Map<string, StepLinks>();
const asking = new Set<string>();

/** The AI's links if they fit this recipe, else the guess from the step text. */
function stepLinks(forRecipe: Recipe, key: string): StepLinks {
  const ai = linked.get(key);
  const checked = ai ? normaliseStepLinks(ai, countSteps(forRecipe), flatIngredients(forRecipe).length) : null;
  return checked ?? guessStepIngredients(forRecipe);
}

function buildPages(forRecipe: Recipe, key: string): Page[] {
  const items = flatIngredients(forRecipe);
  const links = stepLinks(forRecipe, key);
  let n = 0;
  return forRecipe.stepGroups.flatMap((group) =>
    group.steps.map((step) => ({
      group: group.name,
      step,
      ingredients: (links[n++] ?? []).map((i) => items[i]).filter((item): item is Ingredient => item !== undefined),
    })),
  );
}

/** Asks the server for the AI's links (once per version); the open page updates when they come. */
function fetchLinks(recipeId: string, version: number): void {
  const key = `${recipeId}:${version}`;
  if (linked.has(key) || asking.has(key)) return;
  asking.add(key);
  api<{ version: number; steps: StepLinks | null }>('GET', `/api/recipes/${recipeId}/step-ingredients`)
    .then((res) => {
      if (!res.steps || res.version !== version) return;
      linked.set(key, res.steps);
      if (recipe && cookKey === key && $<HTMLDialogElement>('dlg-cook').open) {
        pages = buildPages(recipe, key);
        render();
      }
    })
    .catch(() => undefined) // Offline or failed: the guess stays.
    .finally(() => asking.delete(key));
}

async function keepAwake(): Promise<void> {
  if (!('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    $('cook-awake').hidden = false;
    wakeLock.addEventListener('release', () => {
      wakeLock = null;
    });
  } catch {
    // Refused (battery saver, no permission): cook mode works without it.
    $('cook-awake').hidden = true;
  }
}

function releaseAwake(): void {
  void wakeLock?.release().catch(() => undefined);
  wakeLock = null;
}

/** The amount, unless it only repeats the name ("Peber, Peber" in an imported list). */
function amountOf(item: Ingredient): string {
  const amount = formatIngredientAmount(item);
  return amount.trim().toLowerCase() === item.name.trim().toLowerCase() ? '' : amount;
}

function stepMeta(step: Step): string {
  const labels = renderLabels();
  const parts: string[] = [];
  if (step.temperature) parts.push(`${step.temperature.approx ? `${labels.approx} ` : ''}${formatNumber(step.temperature.value)}°`);
  if (step.duration) {
    const { min, max } = step.duration;
    parts.push(max && max !== min ? `${formatDuration(min, labels.words)}–${formatDuration(max, labels.words)}` : formatDuration(min, labels.words));
  }
  if (step.doneWhen) parts.push(`${labels.doneWhen} ${step.doneWhen}`);
  return parts.join(' · ');
}

function renderChecklist(): void {
  if (!recipe) return;
  const list = $('cook-ingredient-list');
  list.replaceChildren();
  recipe.ingredientGroups.forEach((group, gi) => {
    if (group.name) list.append(el('li', 'cook-group', group.name));
    group.items.forEach((item, ii) => {
      const key = `${gi}:${ii}`;
      const row = el('li');
      const label = el('label', 'cook-check');
      const box = el('input');
      box.type = 'checkbox';
      box.checked = checked.has(key);
      box.addEventListener('change', () => {
        if (box.checked) checked.add(key);
        else checked.delete(key);
      });
      const amount = amountOf(item);
      label.append(box, el('span', 'cook-amount', amount), el('span', 'cook-name', item.note ? `${item.name} (${item.note})` : item.name));
      row.append(label);
      list.append(row);
    });
  });
}

function renderStepIngredients(items: Ingredient[]): void {
  const list = $('cook-step-ingredient-list');
  list.replaceChildren(
    ...items.map((item) => {
      const row = el('li');
      const amount = amountOf(item);
      if (amount) row.append(el('span', 'cook-amount', amount), ' ');
      row.append(el('span', 'cook-name', item.note ? `${item.name} (${item.note})` : item.name));
      return row;
    }),
  );
  $('cook-step-ingredients').hidden = items.length === 0;
}

function render(): void {
  if (!recipe) return;
  const onChecklist = index < 0;
  const hasIngredients = recipe.ingredientGroups.some((g) => g.items.length > 0);
  $('cook-recipe').textContent = recipe.title;
  $('cook-checklist').hidden = !onChecklist && $('btn-cook-ingredients').getAttribute('aria-expanded') !== 'true';
  $('cook-step').hidden = onChecklist;
  $('btn-cook-ingredients').hidden = onChecklist || !hasIngredients;

  if (onChecklist) {
    $('cook-title').textContent = t('cook.gather');
    $('cook-progress').textContent = t('cook.start0');
  } else {
    const page = pages[index];
    $('cook-title').textContent = page?.group ?? '';
    $('cook-title').hidden = !page?.group;
    $('cook-progress').textContent = t('cook.progress', { n: index + 1, total: pages.length });
    $('cook-step-text').textContent = page ? page.step.text : t('cook.noSteps');
    $('cook-step-meta').textContent = page ? stepMeta(page.step) : '';
    renderStepIngredients(page?.ingredients ?? []);
  }
  if (onChecklist) $('cook-title').hidden = false;

  const prev = $<HTMLButtonElement>('btn-cook-prev');
  prev.disabled = index <= (hasIngredients ? -1 : 0);
  const next = $<HTMLButtonElement>('btn-cook-next');
  next.textContent = onChecklist ? t('cook.begin') : index >= pages.length - 1 ? t('cook.done') : t('cook.next');
  $('cook-step').scrollTop = 0;
}

function go(delta: number): void {
  if (!recipe) return;
  const hasIngredients = recipe.ingredientGroups.some((g) => g.items.length > 0);
  const next = index + delta;
  if (next >= pages.length) {
    ($('dlg-cook') as HTMLDialogElement).close();
    return;
  }
  index = Math.max(hasIngredients ? -1 : 0, next);
  render();
  $('btn-cook-next').focus();
}

/** Opens cook mode for a recipe (already scaled, if the user scaled it). */
export function openCook(forRecipe: Recipe, sameRecipe: boolean, recipeId: string, version: number): void {
  if (!sameRecipe) checked.clear();
  recipe = forRecipe;
  cookKey = `${recipeId}:${version}`;
  pages = buildPages(forRecipe, cookKey);
  fetchLinks(recipeId, version);
  const hasIngredients = forRecipe.ingredientGroups.some((g) => g.items.length > 0);
  index = sameRecipe && index < pages.length ? index : hasIngredients ? -1 : 0;
  $('btn-cook-ingredients').setAttribute('aria-expanded', 'false');
  renderChecklist();
  render();
  openDialog('dlg-cook');
  void keepAwake();
}

export function bindCook(): void {
  const dialog = $<HTMLDialogElement>('dlg-cook');
  $('btn-cook-next').addEventListener('click', () => go(1));
  $('btn-cook-prev').addEventListener('click', () => go(-1));
  $('btn-cook-ingredients').addEventListener('click', () => {
    const button = $('btn-cook-ingredients');
    const open = button.getAttribute('aria-expanded') !== 'true';
    button.setAttribute('aria-expanded', String(open));
    $('cook-checklist').hidden = !open;
  });
  dialog.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowRight') go(1);
    if (event.key === 'ArrowLeft') go(-1);
  });
  dialog.addEventListener('close', releaseAwake);
  // The browser drops the wake lock when the tab is hidden; take it again on return.
  document.addEventListener('visibilitychange', () => {
    if (dialog.open && document.visibilityState === 'visible' && !wakeLock) void keepAwake();
  });
}
