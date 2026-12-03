// Cook mode (plan, step 9): the ingredients as a checklist, then one step at a time in big
// text, and the screen kept on with the Screen Wake Lock API while it is open.
import { formatDuration, formatIngredientAmount, formatNumber, stepIngredients, type Ingredient, type Recipe, type Step } from '../../shared/recipe.ts';
import { renderLabels } from '../labels.ts';
import { $, el, openDialog, t } from '../ui.ts';

interface Page {
  group: string | null;
  step: Step;
  /** The ingredients the step mentions (a guess from the text; see stepIngredients()). */
  ingredients: Ingredient[];
}

let recipe: Recipe | null = null;
let pages: Page[] = [];
/** -1 = the ingredient checklist; 0… = steps. */
let index = -1;
const checked = new Set<string>();
let wakeLock: WakeLockSentinel | null = null;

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
      const amount = formatIngredientAmount(item);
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
      const amount = formatIngredientAmount(item);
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
export function openCook(forRecipe: Recipe, sameRecipe: boolean): void {
  if (!sameRecipe) checked.clear();
  recipe = forRecipe;
  pages = forRecipe.stepGroups.flatMap((group, gi) =>
    group.steps.map((step, si) => ({ group: group.name, step, ingredients: stepIngredients(forRecipe, gi, si) })),
  );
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
