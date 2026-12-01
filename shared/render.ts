// The recipe body as HTML, used by the share page (server) and the recipe view (browser), so
// the two always look the same. Every value from the recipe goes through esc(); callers may
// insert the result with innerHTML because of that — keep it so (test/render.test.ts).
import { formatDuration, formatIngredientAmount, formatNumber, formatYield, type DurationWords, type Recipe } from './recipe.ts';

export interface RenderLabels {
  ingredients: string;
  steps: string;
  notes: string;
  note: string;
  tip: string;
  about: string;
  gaps: string;
  /** Text of the per-item "remove" button on gaps; only the app passes it (not the share page). */
  removeGap?: string;
  equipment: string;
  approx: string;
  doneWhen: string;
  source: string;
  words: DurationWords;
}

export function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const paragraphs = (text: string) =>
  text
    .split(/\n{2,}/)
    .map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`)
    .join('');

function temperature(t: { value: number; approx: boolean }, labels: RenderLabels): string {
  return `${t.approx ? `${labels.approx} ` : ''}${formatNumber(t.value)}°`;
}

/** Facts shown as chips under the title: yield, times, oven temperature. */
export function recipeFacts(recipe: Recipe, labels: RenderLabels): string[] {
  const facts: string[] = [];
  const y = formatYield(recipe.yield);
  if (y) facts.push(y);
  const times = [recipe.times.active, ...recipe.times.waiting].filter((d): d is string => Boolean(d)).map((d) => formatDuration(d, labels.words));
  if (times.length) facts.push(times.join(' + '));
  if (recipe.times.note) facts.push(recipe.times.note);
  const firstTemp = recipe.stepGroups.flatMap((g) => g.steps).find((s) => s.temperature)?.temperature;
  if (firstTemp) facts.push(temperature(firstTemp, labels));
  return facts;
}

export function renderRecipeBody(recipe: Recipe, labels: RenderLabels): string {
  const out: string[] = [];

  const facts = recipeFacts(recipe, labels);
  if (facts.length) out.push(`<ul class="facts">${facts.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>`);
  if (recipe.description) out.push(`<div class="recipe-description">${paragraphs(recipe.description)}</div>`);

  if (recipe.gaps.length) {
    const remove = (i: number) =>
      labels.removeGap ? ` <button class="gap-remove" type="button" data-gap-index="${i}">${esc(labels.removeGap)}</button>` : '';
    out.push(
      `<div class="gaps" role="note"><p class="gaps-label">${esc(labels.gaps)}</p><ul>${recipe.gaps
        .map((g, i) => `<li><span>${esc(g)}</span>${remove(i)}</li>`)
        .join('')}</ul></div>`,
    );
  }
  for (const note of recipe.notes) {
    out.push(`<div class="note-card"><p class="note-label">${esc(labels.note)}</p>${paragraphs(note)}</div>`);
  }

  if (recipe.ingredientGroups.length) {
    const groups = recipe.ingredientGroups
      .map((group) => {
        const heading = group.name ? `<h3>${esc(group.name)}</h3>` : '';
        const name = (item: (typeof group.items)[number]) =>
          `${esc(item.name)}${item.note ? ` <span class="ingredient-note">(${esc(item.note)})</span>` : ''}`;
        // A group without any amounts (e.g. "Forslag til fyld") reads better as a short list.
        if (group.items.every((item) => formatIngredientAmount(item) === '')) {
          return `${heading}<ul class="ingredients-plain">${group.items.map((item) => `<li>${name(item)}</li>`).join('')}</ul>`;
        }
        return `${heading}<ul class="ingredients">${group.items
          .map((item) => {
            const amount = formatIngredientAmount(item);
            // No amount: the name takes the whole line instead of leaving the amount column empty.
            return amount
              ? `<li><span class="amount">${esc(amount)}</span><span class="ingredient">${name(item)}</span></li>`
              : `<li class="no-amount"><span class="ingredient">${name(item)}</span></li>`;
          })
          .join('')}</ul>`;
      })
      .join('');
    out.push(`<section class="recipe-section"><h2>${esc(labels.ingredients)}</h2>${groups}</section>`);
  }
  if (recipe.equipment.length) {
    out.push(`<p class="equipment"><strong>${esc(labels.equipment)}:</strong> ${esc(recipe.equipment.join(', '))}</p>`);
  }

  if (recipe.stepGroups.length) {
    const groups = recipe.stepGroups
      .map(
        (group) =>
          `${group.name ? `<h3>${esc(group.name)}</h3>` : ''}<ol class="steps">${group.steps
            .map((step) => {
              const meta = [
                step.temperature ? temperature(step.temperature, labels) : null,
                step.duration
                  ? step.duration.max && step.duration.max !== step.duration.min
                    ? `${formatDuration(step.duration.min, labels.words)}–${formatDuration(step.duration.max, labels.words)}`
                    : formatDuration(step.duration.min, labels.words)
                  : null,
                step.doneWhen ? `${labels.doneWhen} ${step.doneWhen}` : null,
              ].filter(Boolean);
              return `<li><p>${esc(step.text)}</p>${meta.length ? `<p class="step-meta">${esc(meta.join(' · '))}</p>` : ''}</li>`;
            })
            .join('')}</ol>`,
      )
      .join('');
    out.push(`<section class="recipe-section"><h2>${esc(labels.steps)}</h2>${groups}</section>`);
  }

  // Tips at the bottom, as cards like the notes.
  for (const tip of recipe.tips) {
    out.push(`<div class="note-card tip-card"><p class="note-label">${esc(labels.tip)}</p>${paragraphs(tip)}</div>`);
  }

  // The longer text last, in smaller, quieter type: background reading, not needed while cooking.
  if (recipe.about) {
    out.push(`<section class="recipe-about"><h2>${esc(labels.about)}</h2>${paragraphs(recipe.about)}</section>`);
  }

  if (recipe.source.label || recipe.source.url) {
    const url = recipe.source.url && /^https?:\/\//i.test(recipe.source.url) ? recipe.source.url : null;
    const label = recipe.source.label ?? url ?? '';
    const link = url ? `<a href="${esc(url)}" rel="noopener noreferrer nofollow" target="_blank">${esc(label)}</a>` : esc(label);
    out.push(`<p class="recipe-source">${esc(labels.source)}: ${link}</p>`);
  }
  return out.join('\n');
}
