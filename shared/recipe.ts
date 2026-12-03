// The recipe schema — the content of one version — shared by the Worker (validation, share
// page, search index) and the frontend (view, editor, diff). No runtime dependencies.

export interface Amount {
  amount: number | null;
  unit: string | null;
}

export interface Ingredient {
  /** Number, or the low end of a range ("2–3"). Null when the amount is text or missing. */
  amount: number | null;
  /** High end of a range. */
  amountMax: number | null;
  unit: string | null;
  name: string;
  /** Amount as words when it is not a number ("efter behov", "en knivspids"). */
  text: string | null;
  /** Extra detail ("fx Guanaja 70 %"). */
  note: string | null;
}

export interface IngredientGroup {
  name: string | null;
  items: Ingredient[];
}

export interface Step {
  text: string;
  method: string | null;
  temperature: { value: number; approx: boolean } | null;
  /** ISO 8601 durations, e.g. PT12H. */
  duration: { min: string; max: string | null } | null;
  doneWhen: string | null;
}

export interface StepGroup {
  name: string | null;
  steps: Step[];
}

export interface Recipe {
  title: string;
  description: string | null;
  yield: Amount[];
  times: { active: string | null; waiting: string[]; note: string | null };
  equipment: string[];
  ingredientGroups: IngredientGroup[];
  stepGroups: StepGroup[];
  notes: string[];
  /** Good advice, any number, shown as cards at the bottom (make ahead, storage, serving …). */
  tips: string[];
  /** A longer text at the very bottom: the story or the thinking behind the recipe. Paragraphs. */
  about: string | null;
  /** What the import could not find (shown as holes, never filled in by the AI). */
  gaps: string[];
  source: { kind: 'person' | 'web' | 'book' | 'other' | null; label: string | null; url: string | null };
}

export const LIMITS = {
  title: 200,
  shortText: 300,
  longText: 4000,
  aboutText: 20_000,
  listItems: 60,
  groups: 20,
  itemsPerGroup: 100,
  totalBytes: 100_000,
};

// ─── Validation ───────────────────────────────────────────────────────────────

export type ValidationResult = { ok: true; recipe: Recipe } | { ok: false; errors: string[] };

const ISO_DURATION = /^P(?!$)(\d+(?:[.,]\d+)?Y)?(\d+(?:[.,]\d+)?M)?(\d+(?:[.,]\d+)?W)?(\d+(?:[.,]\d+)?D)?(T(?=\d)(\d+(?:[.,]\d+)?H)?(\d+(?:[.,]\d+)?M)?(\d+(?:[.,]\d+)?S)?)?$/;

/**
 * Checks and normalises a recipe from the AI, the editor or the API. Missing optional fields
 * get their empty value; wrong types and oversized values are errors (so the AI can be asked
 * again with them, and nothing malformed is ever stored).
 */
export function validateRecipe(input: unknown): ValidationResult {
  const errors: string[] = [];
  const obj = (value: unknown, path: string): Record<string, unknown> => {
    if (value === undefined || value === null) return {};
    if (typeof value !== 'object' || Array.isArray(value)) {
      errors.push(`${path} must be an object`);
      return {};
    }
    return value as Record<string, unknown>;
  };
  const arr = (value: unknown, path: string, max: number): unknown[] => {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) {
      errors.push(`${path} must be an array`);
      return [];
    }
    if (value.length > max) errors.push(`${path} has more than ${max} entries`);
    return value.slice(0, max);
  };
  const str = (value: unknown, path: string, max: number, required = false): string | null => {
    if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
      if (required) errors.push(`${path} is required`);
      return null;
    }
    if (typeof value !== 'string') {
      errors.push(`${path} must be a string`);
      return null;
    }
    const s = value.trim();
    if (s.length > max) errors.push(`${path} is longer than ${max} characters`);
    return s;
  };
  const num = (value: unknown, path: string): number | null => {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1_000_000) {
      errors.push(`${path} must be a non-negative number`);
      return null;
    }
    return value;
  };
  const duration = (value: unknown, path: string): string | null => {
    const s = str(value, path, 40);
    if (s !== null && !ISO_DURATION.test(s)) {
      errors.push(`${path} must be an ISO 8601 duration such as PT30M`);
      return null;
    }
    return s;
  };

  const root = obj(input, 'recipe');
  const title = str(root.title, 'title', LIMITS.title, true) ?? '';
  const times = obj(root.times, 'times');
  const source = obj(root.source, 'source');
  const sourceKind = source.kind ?? null;
  if (sourceKind !== null && !['person', 'web', 'book', 'other'].includes(sourceKind as string)) {
    errors.push('source.kind must be person, web, book, other or null');
  }
  const sourceUrl = str(source.url, 'source.url', 2000);
  if (sourceUrl && !/^https?:\/\//i.test(sourceUrl)) errors.push('source.url must be an http(s) URL');

  const recipe: Recipe = {
    title,
    description: str(root.description, 'description', LIMITS.longText),
    yield: arr(root.yield, 'yield', 5).map((y, i) => {
      const o = obj(y, `yield[${i}]`);
      return { amount: num(o.amount, `yield[${i}].amount`), unit: str(o.unit, `yield[${i}].unit`, 60) };
    }),
    times: {
      active: duration(times.active, 'times.active'),
      waiting: arr(times.waiting, 'times.waiting', 5)
        .map((w, i) => duration(w, `times.waiting[${i}]`))
        .filter((w): w is string => w !== null),
      note: str(times.note, 'times.note', LIMITS.shortText),
    },
    equipment: arr(root.equipment, 'equipment', LIMITS.listItems)
      .map((e, i) => str(e, `equipment[${i}]`, LIMITS.shortText))
      .filter((e): e is string => e !== null),
    ingredientGroups: arr(root.ingredientGroups, 'ingredientGroups', LIMITS.groups).map((g, gi) => {
      const group = obj(g, `ingredientGroups[${gi}]`);
      return {
        name: str(group.name, `ingredientGroups[${gi}].name`, LIMITS.shortText),
        items: arr(group.items, `ingredientGroups[${gi}].items`, LIMITS.itemsPerGroup).map((it, ii) => {
          const p = `ingredientGroups[${gi}].items[${ii}]`;
          const item = obj(it, p);
          const amount = num(item.amount, `${p}.amount`);
          let amountMax = num(item.amountMax, `${p}.amountMax`);
          if (amount === null || (amountMax !== null && amountMax <= amount)) amountMax = null;
          return {
            amount,
            amountMax,
            unit: str(item.unit, `${p}.unit`, 60),
            name: str(item.name, `${p}.name`, LIMITS.shortText, true) ?? '',
            text: str(item.text, `${p}.text`, LIMITS.shortText),
            note: str(item.note, `${p}.note`, LIMITS.shortText),
          };
        }),
      };
    }),
    stepGroups: arr(root.stepGroups, 'stepGroups', LIMITS.groups).map((g, gi) => {
      const group = obj(g, `stepGroups[${gi}]`);
      return {
        name: str(group.name, `stepGroups[${gi}].name`, LIMITS.shortText),
        steps: arr(group.steps, `stepGroups[${gi}].steps`, LIMITS.itemsPerGroup).map((s, si) => {
          const p = `stepGroups[${gi}].steps[${si}]`;
          const step = obj(s, p);
          const temp = step.temperature === null || step.temperature === undefined ? null : obj(step.temperature, `${p}.temperature`);
          const dur = step.duration === null || step.duration === undefined ? null : obj(step.duration, `${p}.duration`);
          const tempValue = temp ? num(temp.value, `${p}.temperature.value`) : null;
          const durMin = dur ? duration(dur.min, `${p}.duration.min`) : null;
          return {
            text: str(step.text, `${p}.text`, LIMITS.longText, true) ?? '',
            method: str(step.method, `${p}.method`, 60),
            temperature: tempValue === null ? null : { value: tempValue, approx: temp?.approx === true },
            duration: durMin === null ? null : { min: durMin, max: dur ? duration(dur.max, `${p}.duration.max`) : null },
            doneWhen: str(step.doneWhen, `${p}.doneWhen`, LIMITS.shortText),
          };
        }),
      };
    }),
    notes: arr(root.notes, 'notes', LIMITS.listItems)
      .map((n, i) => str(n, `notes[${i}]`, LIMITS.longText))
      .filter((n): n is string => n !== null),
    tips: Array.isArray(root.tips)
      ? arr(root.tips, 'tips', LIMITS.listItems)
          .map((tip, i) => str(tip, `tips[${i}]`, LIMITS.longText))
          .filter((tip): tip is string => tip !== null)
      : legacyTips(root.tips),
    about: str(root.about, 'about', LIMITS.aboutText),
    gaps: arr(root.gaps, 'gaps', LIMITS.listItems)
      .map((g, i) => str(g, `gaps[${i}]`, LIMITS.shortText))
      .filter((g): g is string => g !== null),
    source: {
      kind: (sourceKind as Recipe['source']['kind']) ?? null,
      label: str(source.label, 'source.label', LIMITS.shortText),
      url: sourceUrl,
    },
  };
  // Drop empty groups the editor may leave behind.
  recipe.ingredientGroups = recipe.ingredientGroups.filter((g) => g.items.length > 0 || g.name);
  recipe.stepGroups = recipe.stepGroups.filter((g) => g.steps.length > 0 || g.name);

  if (JSON.stringify(recipe).length > LIMITS.totalBytes) errors.push('recipe is too large');
  return errors.length ? { ok: false, errors } : { ok: true, recipe };
}

/**
 * Versions saved before tips became a list held { makeAhead, storage, serving }. They are read
 * as a list of the same texts, so nothing is lost and old versions still show and restore.
 */
function legacyTips(value: unknown): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  const o = value as Record<string, unknown>;
  return [o.makeAhead, o.storage, o.serving].filter((v): v is string => typeof v === 'string' && v.trim() !== '').map((v) => v.trim());
}

// ─── Formatting ───────────────────────────────────────────────────────────────

const FRACTIONS: [number, string][] = [
  [0.125, '⅛'],
  [0.25, '¼'],
  [0.5, '½'],
  [0.75, '¾'],
  [1 / 3, '⅓'],
  [2 / 3, '⅔'],
];

/** 1.5 → "1½", 0.25 → "¼", 2 → "2", 1.2 → "1,2" (Danish decimal comma). */
export function formatNumber(value: number, decimalComma = true): string {
  const whole = Math.floor(value);
  const rest = value - whole;
  if (rest < 0.001) return String(whole);
  for (const [fraction, glyph] of FRACTIONS) {
    if (Math.abs(rest - fraction) < 0.01) return `${whole === 0 ? '' : whole}${glyph}`;
  }
  const s = String(Math.round(value * 100) / 100);
  return decimalComma ? s.replace('.', ',') : s;
}

/** "2 spsk.", "2–3", "efter behov", "" */
export function formatIngredientAmount(item: Ingredient): string {
  if (item.amount === null) return item.text ?? '';
  const n = item.amountMax !== null ? `${formatNumber(item.amount)}–${formatNumber(item.amountMax)}` : formatNumber(item.amount);
  return item.unit ? `${n} ${item.unit}` : n;
}

export function formatYield(y: Amount[]): string {
  return y
    .map((a) => [a.amount === null ? null : formatNumber(a.amount), a.unit].filter(Boolean).join(' '))
    .filter(Boolean)
    .join(' / ');
}

export interface DurationWords {
  minute: (n: number) => string;
  hour: (n: number) => string;
  day: (n: number) => string;
}

/** PT1H30M → "1 time 30 min", P2D → "2 døgn" (word functions come from the locale). */
export function formatDuration(iso: string, words: DurationWords): string {
  const m = iso.match(/^P(?:(\d+(?:[.,]\d+)?)D)?(?:T(?:(\d+(?:[.,]\d+)?)H)?(?:(\d+(?:[.,]\d+)?)M)?)?$/);
  if (!m) return iso;
  const toNum = (s: string | undefined) => (s ? Number(s.replace(',', '.')) : 0);
  const parts: string[] = [];
  const [d, h, min] = [toNum(m[1]), toNum(m[2]), toNum(m[3])];
  if (d) parts.push(words.day(d));
  if (h) parts.push(words.hour(h));
  if (min) parts.push(words.minute(min));
  return parts.join(' ') || iso;
}

// ─── Text form (editor, diff, search index) ──────────────────────────────────

export interface TextLabels {
  ingredients: string;
  steps: string;
  notes: string;
  equipment: string;
  yield: string;
  time: string;
  tips: string;
  about: string;
  gaps: string;
  source: string;
}

/**
 * Multi-line values (a note in two paragraphs, a long description) keep their line breaks:
 * every line after the first is indented by two spaces, blank lines included, so the parser
 * can put them back together. Without this, opening and saving the editor would change text.
 */
const CONT = '  ';
const multiline = (prefix: string, value: string) =>
  value
    .split('\n')
    .map((line, i) => (i === 0 ? `${prefix}${line}` : `${CONT}${line}`))
    .join('\n');

function ingredientLine(item: Ingredient): string {
  const amount = item.amount === null ? '' : formatIngredientAmount(item);
  const parts = [amount, item.name].filter(Boolean).join(' ');
  const text = item.amount === null && item.text ? `, ${item.text}` : '';
  const note = item.note ? ` (${item.note})` : '';
  return `${parts}${text}${note}`;
}

function timeLine(recipe: Recipe, words: DurationWords): string {
  const parts = [
    recipe.times.active ? formatDuration(recipe.times.active, words) : null,
    ...recipe.times.waiting.map((w) => formatDuration(w, words)),
    recipe.times.note,
  ].filter(Boolean);
  return parts.join(', ');
}

/**
 * The recipe as plain, editable text — what the manual editor shows and what the
 * "proposed change" diff compares. parseRecipeText() reads it back.
 */
export function recipeToText(recipe: Recipe, labels: TextLabels, words: DurationWords): string {
  const lines: string[] = [`# ${recipe.title}`];
  if (recipe.description) lines.push('', multiline('', recipe.description));
  const meta: string[] = [];
  if (recipe.yield.length) meta.push(`${labels.yield}: ${formatYield(recipe.yield)}`);
  const time = timeLine(recipe, words);
  if (time) meta.push(`${labels.time}: ${time}`);
  if (recipe.equipment.length) meta.push(`${labels.equipment}: ${recipe.equipment.join(', ')}`);
  if (meta.length) lines.push('', ...meta);

  if (recipe.ingredientGroups.length) {
    lines.push('', `## ${labels.ingredients}`);
    for (const group of recipe.ingredientGroups) {
      if (group.name) lines.push(`### ${group.name}`);
      for (const item of group.items) lines.push(ingredientLine(item));
    }
  }
  if (recipe.stepGroups.length) {
    lines.push('', `## ${labels.steps}`);
    for (const group of recipe.stepGroups) {
      if (group.name) lines.push(`### ${group.name}`);
      group.steps.forEach((step, i) => lines.push(multiline(`${i + 1}. `, step.text)));
    }
  }
  if (recipe.notes.length) {
    lines.push('', `## ${labels.notes}`);
    for (const note of recipe.notes) lines.push(multiline('- ', note));
  }
  if (recipe.tips.length) {
    lines.push('', `## ${labels.tips}`);
    for (const tip of recipe.tips) lines.push(multiline('- ', tip));
  }
  if (recipe.about) {
    // Free text in paragraphs, written as is: blank lines separate paragraphs, no indenting.
    lines.push('', `## ${labels.about}`, recipe.about);
  }
  if (recipe.gaps.length) {
    lines.push('', `## ${labels.gaps}`);
    for (const gap of recipe.gaps) lines.push(`- ${gap}`);
  }
  if (recipe.source.label || recipe.source.url) {
    lines.push('', `${labels.source}: ${[recipe.source.label, recipe.source.url].filter(Boolean).join(' – ')}`);
  }
  return lines.join('\n');
}

const UNITS = [
  'g', 'kg', 'mg', 'l', 'dl', 'cl', 'ml', 'spsk.', 'spsk', 'tsk.', 'tsk', 'knsp.', 'knsp', 'stk.', 'stk', 'fed', 'dåse', 'dåser',
  'pk.', 'pk', 'pakke', 'pakker', 'bundt', 'bdt.', 'skive', 'skiver', 'kop', 'kopper', 'håndfuld', 'nip', 'tbsp', 'tsp', 'cup', 'cups',
  'oz', 'lb', 'pinch', 'clove', 'cloves', 'slice', 'slices', 'can', 'cans',
  // Small, inexact amounts and herb measures.
  'drys', 'knivspids', 'stænk', 'skvæt', 'dråbe', 'dråber', 'kvist', 'kviste', 'stilk', 'stilke', 'dash', 'sprig', 'sprigs',
];
const UNICODE_FRACTIONS: Record<string, number> = { '¼': 0.25, '½': 0.5, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3 };

function parseNumber(token: string): number | null {
  const m = token.match(/^(\d+)?([¼½¾⅓⅔])$/);
  if (m) return Number(m[1] ?? 0) + (UNICODE_FRACTIONS[m[2] ?? ''] ?? 0);
  const frac = token.match(/^(\d+)\/(\d+)$/);
  if (frac) return Number(frac[2]) ? Number(frac[1]) / Number(frac[2]) : null;
  if (/^\d+(?:[.,]\d+)?$/.test(token)) return Number(token.replace(',', '.'));
  return null;
}

/** "2–3 spsk. sort peber (groft stødt)" → an Ingredient. Lines without an amount keep it all in name. */
export function parseIngredientLine(line: string): Ingredient {
  let rest = line.trim();
  let note: string | null = null;
  const noteMatch = rest.match(/\s*\(([^()]*)\)\s*$/);
  if (noteMatch) {
    note = noteMatch[1]?.trim() || null;
    rest = rest.slice(0, noteMatch.index).trim();
  }
  const m = rest.match(/^(\d+(?:[.,]\d+)?|\d*[¼½¾⅓⅔]|\d+\/\d+)(?:\s*[-–]\s*(\d+(?:[.,]\d+)?|\d*[¼½¾⅓⅔]|\d+\/\d+))?\s+(.*)$/);
  if (!m) {
    const comma = rest.lastIndexOf(', ');
    if (comma > 0) return { amount: null, amountMax: null, unit: null, name: rest.slice(0, comma), text: rest.slice(comma + 2), note };
    return { amount: null, amountMax: null, unit: null, name: rest, text: null, note };
  }
  const amount = parseNumber(m[1] ?? '');
  const amountMax = m[2] ? parseNumber(m[2]) : null;
  let name = (m[3] ?? '').trim();
  let unit: string | null = null;
  const firstWord = name.split(/\s+/)[0] ?? '';
  if (UNITS.includes(firstWord.toLowerCase()) && name.length > firstWord.length) {
    unit = firstWord;
    name = name.slice(firstWord.length).trim();
  }
  return { amount, amountMax, unit, name, text: null, note };
}

/**
 * Reads the editor text back into a recipe. Lines that did not change keep their full
 * structure from `previous` (step temperatures, ingredient notes …); changed lines are parsed.
 */
export function parseRecipeText(text: string, previous: Recipe, labels: TextLabels, words: DurationWords): Recipe {
  const prevIngredients = new Map<string, Ingredient>();
  for (const g of previous.ingredientGroups) for (const it of g.items) prevIngredients.set(ingredientLine(it), it);
  const prevSteps = new Map<string, Step>();
  for (const g of previous.stepGroups) for (const s of g.steps) prevSteps.set(s.text, s);

  const recipe: Recipe = {
    ...previous,
    title: previous.title,
    description: null,
    equipment: [],
    ingredientGroups: [],
    stepGroups: [],
    notes: [],
    tips: [],
    about: null,
    gaps: [],
  };
  let section: 'head' | 'ingredients' | 'steps' | 'notes' | 'tips' | 'about' | 'gaps' | 'other' = 'head';
  const description: string[] = [];
  const about: string[] = [];
  /** Where an indented continuation line goes: appended to the value last written. */
  let continueWith: ((line: string) => void) | null = null;
  let otherHeading = '';
  let yieldSeen = false;
  let timeSeen = false;
  let sourceSeen = false;
  const prefix = (line: string, label: string) => (line.toLowerCase().startsWith(`${label.toLowerCase()}:`) ? line.slice(label.length + 1).trim() : null);

  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (raw.startsWith(CONT) && continueWith) {
      continueWith(raw.slice(CONT.length).trimEnd());
      continue;
    }
    const line = raw.trim();
    continueWith = null;
    if (!line) {
      if (section === 'about') about.push('');
      continue;
    }
    if (line.startsWith('# ')) {
      recipe.title = line.slice(2).trim();
      continue;
    }
    if (line.startsWith('## ')) {
      const heading = line.slice(3).trim().toLowerCase();
      otherHeading = line.slice(3).trim();
      section =
        heading === labels.ingredients.toLowerCase()
          ? 'ingredients'
          : heading === labels.steps.toLowerCase()
            ? 'steps'
            : heading === labels.notes.toLowerCase()
              ? 'notes'
              : heading === labels.tips.toLowerCase()
                ? 'tips'
                : heading === labels.about.toLowerCase()
                  ? 'about'
                  : heading === labels.gaps.toLowerCase()
                    ? 'gaps'
                    : 'other';
      continue;
    }
    if (line.startsWith('### ') && section !== 'about') {
      const name = line.slice(4).trim();
      if (section === 'ingredients') recipe.ingredientGroups.push({ name, items: [] });
      if (section === 'steps') recipe.stepGroups.push({ name, steps: [] });
      continue;
    }

    const src = prefix(line, labels.source);
    if (src !== null) {
      sourceSeen = true;
      const [label, url] = src.split(' – ');
      const isUrl = (s: string | undefined) => Boolean(s && /^https?:\/\//.test(s));
      recipe.source = {
        ...previous.source,
        label: isUrl(label) ? null : (label?.trim() ?? null) || null,
        url: isUrl(url) ? url!.trim() : isUrl(label) ? label!.trim() : null,
      };
      continue;
    }

    if (section === 'head') {
      const y = prefix(line, labels.yield);
      const tm = prefix(line, labels.time);
      const eq = prefix(line, labels.equipment);
      if (y !== null) {
        yieldSeen = true;
        recipe.yield =
          y === formatYield(previous.yield)
            ? previous.yield
            : y.split(' / ').map((part) => {
                const p = parseIngredientLine(part);
                return p.amount === null ? { amount: null, unit: part.trim() } : { amount: p.amount, unit: [p.unit, p.name].filter(Boolean).join(' ') || null };
              });
      } else if (tm !== null) {
        timeSeen = true;
        recipe.times = tm === timeLine(previous, words) ? previous.times : { active: null, waiting: [], note: tm };
      } else if (eq !== null) {
        recipe.equipment = eq.split(',').map((e) => e.trim()).filter(Boolean);
      } else {
        description.push(line);
        continueWith = (more) => description.push(more);
      }
    } else if (section === 'ingredients') {
      if (recipe.ingredientGroups.length === 0) recipe.ingredientGroups.push({ name: null, items: [] });
      const item = prevIngredients.get(line) ?? parseIngredientLine(line.replace(/^[-•*]\s*/, ''));
      recipe.ingredientGroups[recipe.ingredientGroups.length - 1]!.items.push(item);
    } else if (section === 'steps') {
      if (recipe.stepGroups.length === 0) recipe.stepGroups.push({ name: null, steps: [] });
      const stepText = line.replace(/^\d+[.)]\s*/, '').replace(/^[-•*]\s*/, '');
      const group = recipe.stepGroups[recipe.stepGroups.length - 1]!;
      group.steps.push({ text: stepText, method: null, temperature: null, duration: null, doneWhen: null });
      const index = group.steps.length - 1;
      // Look the step up again once its continuation lines are in, so unchanged steps keep their data.
      const settle = () => {
        const textNow = group.steps[index]!.text;
        group.steps[index] = prevSteps.get(textNow) ?? { ...group.steps[index]!, text: textNow };
      };
      settle();
      continueWith = (more) => {
        group.steps[index] = { ...group.steps[index]!, text: `${group.steps[index]!.text}\n${more}` };
        settle();
      };
    } else if (section === 'notes' || section === 'tips') {
      const list = section === 'notes' ? recipe.notes : recipe.tips;
      list.push(line.replace(/^[-•*]\s*/, ''));
      const index = list.length - 1;
      continueWith = (more) => (list[index] = `${list[index]}\n${more}`);
    } else if (section === 'about') {
      about.push(line);
    } else if (section === 'gaps') {
      recipe.gaps.push(line.replace(/^[-•*]\s*/, ''));
    } else {
      // A section the parser does not know: keep its lines as notes rather than lose them.
      recipe.notes.push(otherHeading ? `${otherHeading}: ${line}` : line);
    }
  }
  recipe.description = description.join('\n').trim() || null;
  recipe.about = about.join('\n').replace(/\n{3,}/g, '\n\n').trim() || null;
  const trimEnd = (s: string) => s.replace(/\s+$/, '');
  recipe.notes = recipe.notes.map(trimEnd);
  recipe.tips = recipe.tips.map(trimEnd);
  for (const g of recipe.stepGroups) g.steps = g.steps.map((s) => (s.text === trimEnd(s.text) ? s : { ...s, text: trimEnd(s.text) }));
  if (!yieldSeen) recipe.yield = [];
  if (!timeSeen) recipe.times = { active: null, waiting: [], note: null };
  if (!sourceSeen) recipe.source = { ...previous.source, label: null, url: null };
  return recipe;
}

/** Text for the search index. */
export function searchFields(recipe: Recipe): { ingredients: string; steps: string; notes: string } {
  return {
    ingredients: recipe.ingredientGroups.flatMap((g) => [g.name ?? '', ...g.items.map((i) => `${i.name} ${i.note ?? ''}`)]).join(' '),
    steps: recipe.stepGroups.flatMap((g) => [g.name ?? '', ...g.steps.map((s) => s.text)]).join(' '),
    notes: [recipe.description ?? '', ...recipe.notes, ...recipe.tips, recipe.about ?? '', recipe.source.label ?? '']
      .join(' ')
      .trim(),
  };
}

// ─── Line diff (for "proposed change") ───────────────────────────────────────

export type DiffLine = { kind: 'same' | 'added' | 'removed'; text: string };

/** Longest-common-subsequence line diff. Recipes are short, so O(n·m) is fine. */
export function diffLines(before: string[], after: string[]): DiffLine[] {
  const n = before.length;
  const m = after.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i]![j] = before[i] === after[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (before[i] === after[j]) {
      out.push({ kind: 'same', text: before[i]! });
      i++;
      j++;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) {
      out.push({ kind: 'removed', text: before[i++]! });
    } else {
      out.push({ kind: 'added', text: after[j++]! });
    }
  }
  while (i < n) out.push({ kind: 'removed', text: before[i++]! });
  while (j < m) out.push({ kind: 'added', text: after[j++]! });
  return out;
}

export function emptyRecipe(title = ''): Recipe {
  return {
    title,
    description: null,
    yield: [],
    times: { active: null, waiting: [], note: null },
    equipment: [],
    ingredientGroups: [],
    stepGroups: [],
    notes: [],
    tips: [],
    about: null,
    gaps: [],
    source: { kind: null, label: null, url: null },
  };
}

// ─── Scaling (view only; never saved) ────────────────────────────────────────

/**
 * Rounds a scaled amount to something you can measure: 437.5 g → 440 g, 2.6 → 2½, 0.3 → ¼.
 * Below 1 only quarters (¼ ½ ¾), with ⅛ as the smallest — nobody measures ⅜ tsk.
 */
export function roundAmount(value: number): number {
  if (value >= 100) return Math.round(value / 5) * 5;
  if (value >= 10) return Math.round(value);
  const quarters = Math.round(value * 4) / 4;
  return quarters === 0 ? 0.125 : quarters;
}

/**
 * The recipe with every numeric amount and the yield multiplied by `factor`. Amounts given in
 * words ("efter behov"), times, temperatures and notes stay as they are.
 */
export function scaleRecipe(recipe: Recipe, factor: number): Recipe {
  if (!Number.isFinite(factor) || factor <= 0 || factor === 1) return recipe;
  const scale = (n: number | null) => (n === null ? null : roundAmount(n * factor));
  return {
    ...recipe,
    yield: recipe.yield.map((y) => ({ ...y, amount: scale(y.amount) })),
    ingredientGroups: recipe.ingredientGroups.map((g) => ({
      ...g,
      items: g.items.map((item) => ({ ...item, amount: scale(item.amount), amountMax: scale(item.amountMax) })),
    })),
  };
}

/**
 * The amounts the portion control steps through. With a small numeric yield (servings, pieces)
 * it steps one at a time; otherwise by common factors. Returns factors relative to the recipe.
 */
export function scaleSteps(recipe: Recipe): number[] {
  const base = recipe.yield.find((y) => y.amount !== null)?.amount ?? null;
  if (base !== null && base >= 1 && base <= 12 && Number.isInteger(base)) {
    const max = Math.max(base * 4, 12);
    return Array.from({ length: max }, (_, i) => (i + 1) / base);
  }
  return [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4];
}

// ─── Ingredients per step (cook mode) ─────────────────────────────────────────
//
// Which ingredients each step uses. Not part of the recipe: the AI links them once per version
// (src/import/steps.ts, stored beside the version) and guessStepIngredients() stands in until
// then. Both use the same shape: one list per step, in reading order across step groups, of
// indexes into flatIngredients().

export type StepLinks = number[][];

/** All ingredients in reading order across groups: the numbering StepLinks uses. */
export function flatIngredients(recipe: Recipe): Ingredient[] {
  return recipe.ingredientGroups.flatMap((group) => group.items);
}

export function countSteps(recipe: Recipe): number {
  return recipe.stepGroups.reduce((n, group) => n + group.steps.length, 0);
}

/**
 * Checks links from the AI or the database against the recipe: one list per step, each index
 * a real ingredient, no repeats, sorted. Anything else is null (the guess is used instead).
 */
export function normaliseStepLinks(value: unknown, stepCount: number, ingredientCount: number): StepLinks | null {
  if (!Array.isArray(value) || value.length !== stepCount) return null;
  const links: StepLinks = [];
  for (const step of value) {
    if (!Array.isArray(step)) return null;
    const indexes = new Set<number>();
    for (const n of step) {
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n >= ingredientCount) return null;
      indexes.add(n);
    }
    links.push([...indexes].sort((a, b) => a - b));
  }
  return links;
}

/**
 * Endings a Danish (or English) noun can take in a step: "smør" → "smørret", "æg" → "æggene",
 * "løg" → "løgene", "tomat" → "tomaterne", "egg" → "eggs". The last letter may be doubled first.
 * A fixed list rather than any prefix, so "mel" finds "melet" but not "mellem".
 */
const STEP_ENDINGS = '(?:e|en|et|ene|er|erne|n|ne|t|r|rne|s|es)?';
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** "Tomatpuré" and "tomatpure" are the same word to a cook. Æ and ø have no accent to drop. */
const fold = (s: string) => s.normalize('NFD').replace(/[̀-̂̈]/g, '').normalize('NFC').toLowerCase();
/** A step that says "the rest of the ingredients" uses everything no earlier step has used. */
const REST = /(?<!\p{L})(?:resten|resterende|øvrige|the rest|remaining)(?!\p{L})/iu;

/** The words a step may use for an ingredient: the whole name, and its last word ("koldt smør" → "smør"). */
function ingredientTerms(name: string): string[] {
  const terms = new Set<string>();
  for (const part of fold(name).split(/\s+(?:og|eller|and|or)\s+|\s*[,/]\s*/)) {
    const words = part.trim().split(/\s+/).filter(Boolean);
    if (!words.length) continue;
    terms.add(words.join(' '));
    const last = words[words.length - 1] ?? '';
    if (words.length > 1 && last.length >= 3) terms.add(last);
  }
  return [...terms];
}

function mentions(text: string, term: string): boolean {
  const last = term.slice(-1);
  const pattern = `(?<!\\p{L})${escapeRegExp(term)}(?:${escapeRegExp(last)})?${STEP_ENDINGS}(?!\\p{L})`;
  return new RegExp(pattern, 'u').test(text);
}

/** The ingredients one step names, as indexes into flatIngredients(). */
function namedIn(recipe: Recipe, groupName: string | null, text: string): number[] {
  const folded = fold(text);
  const sameGroup = groupName?.trim().toLowerCase() ?? null;
  const byTerm = new Map<string, { index: number; preferred: boolean }[]>();
  let index = 0;
  for (const group of recipe.ingredientGroups) {
    const preferred = sameGroup !== null && group.name?.trim().toLowerCase() === sameGroup;
    for (const item of group.items) {
      const position = index++;
      // The longest term that fits decides which list the ingredient competes in.
      const term = ingredientTerms(item.name)
        .sort((a, b) => b.length - a.length)
        .find((candidate) => mentions(folded, candidate));
      if (!term) continue;
      const list = byTerm.get(term) ?? [];
      list.push({ index: position, preferred });
      byTerm.set(term, list);
    }
  }
  const found: number[] = [];
  for (const list of byTerm.values()) {
    const preferred = list.filter((entry) => entry.preferred);
    found.push(...(preferred.length ? preferred : list).map((entry) => entry.index));
  }
  return found.sort((a, b) => a - b);
}

/**
 * A guess at the ingredients of every step, from their names in the step text. When the same
 * word fits ingredients in several groups ("smør" in both the dough and the filling), the group
 * named like the step's group wins. "Resten af ingredienserne" takes all not used before.
 */
export function guessStepIngredients(recipe: Recipe): StepLinks {
  const total = flatIngredients(recipe).length;
  const used = new Set<number>();
  const links: StepLinks = [];
  for (const group of recipe.stepGroups) {
    for (const step of group.steps) {
      const found = new Set(namedIn(recipe, group.name, step.text));
      if (REST.test(step.text)) {
        for (let i = 0; i < total; i++) if (!used.has(i)) found.add(i);
      }
      const list = [...found].sort((a, b) => a - b);
      list.forEach((i) => used.add(i));
      links.push(list);
    }
  }
  return links;
}
