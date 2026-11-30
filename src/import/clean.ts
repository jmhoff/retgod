// Import step 2 — clean up without AI: mail noise out, recipe data out of web pages.
// Plain string work (no HTMLRewriter), so it runs and is tested in Node too.

/** Mail clutter: headers, "show quoted text", quote markers, addresses, signatures. */
export function cleanEmailText(text: string): string {
  const headerLine = /^\s*(fra|from|sendt|sent|til|to|cc|emne|subject|dato|date|svar|reply-to)\s*:/i;
  const noiseLine = /^\s*(skjul citeret tekst|vis citeret tekst|show quoted text|hide quoted text|sendt fra min \w+|sent from my \w+|get outlook for \w+|hent outlook til \w+)\s*$/i;
  // "Den 3. maj skrev Mor <mor@x.dk>:" / "On Mon, … wrote:"
  const wroteLine = /^\s*(den|on)\s.+\b(skrev|wrote)\b.*:\s*$/i;
  const lines: string[] = [];
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (/^--\s*$/.test(raw)) break; // signature separator: the rest is signature
    if (headerLine.test(raw) || noiseLine.test(raw) || wroteLine.test(raw)) continue;
    const line = raw
      .replace(/^(\s*>)+\s?/, '')
      .replace(/<?[\w.+-]+@[\w-]+(\.[\w-]+)+>?/g, '')
      .replace(/[ \t]+$/g, '');
    lines.push(line);
  }
  return lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (match, code: string) => {
    if (code[0] === '#') {
      const n = code[1]?.toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : match;
    }
    return ENTITIES[code.toLowerCase()] ?? match;
  });
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d|tr)>/gi, '\n').replace(/<[^>]+>/g, ' '))
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

type Json = unknown;

function findRecipeNode(node: Json): Record<string, unknown> | null {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findRecipeNode(item);
      if (found) return found;
    }
    return null;
  }
  const obj = node as Record<string, unknown>;
  const type = obj['@type'];
  if (type === 'Recipe' || (Array.isArray(type) && type.includes('Recipe'))) return obj;
  return findRecipeNode(obj['@graph']) ?? findRecipeNode(obj.mainEntity);
}

const asText = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return stripTags(value);
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(asText).filter(Boolean).join('\n');
  if (typeof value === 'object') {
    const o = value as Record<string, unknown>;
    if (o['@type'] === 'HowToSection') return [asText(o.name), asText(o.itemListElement)].filter(Boolean).join('\n');
    return asText(o.text ?? o.name ?? '');
  }
  return '';
};

/** schema.org/Recipe from JSON-LD, as readable text for the AI. */
export function recipeFromJsonLd(html: string): string | null {
  const scripts = html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
  for (const match of scripts) {
    let data: Json;
    try {
      data = JSON.parse(match[1] ?? '');
    } catch {
      continue;
    }
    const recipe = findRecipeNode(data);
    if (!recipe) continue;
    const parts = [
      asText(recipe.name),
      asText(recipe.description),
      recipe.recipeYield ? `Yield: ${asText(recipe.recipeYield)}` : '',
      recipe.prepTime ? `Prep time: ${asText(recipe.prepTime)}` : '',
      recipe.cookTime ? `Cook time: ${asText(recipe.cookTime)}` : '',
      recipe.totalTime ? `Total time: ${asText(recipe.totalTime)}` : '',
      recipe.recipeIngredient ? `Ingredients:\n${asText(recipe.recipeIngredient)}` : '',
      recipe.recipeInstructions ? `Instructions:\n${asText(recipe.recipeInstructions)}` : '',
    ];
    const text = parts.filter(Boolean).join('\n\n');
    if (text.length > 40) return text;
  }
  return null;
}

/** The page's main text without menus, comments, ratings and scripts. */
export function mainText(html: string): string {
  let body = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|nav|header|footer|aside|form|iframe|template)\b[\s\S]*?<\/\1>/gi, ' ');
  const main = body.match(/<(article|main)\b[\s\S]*?<\/\1>/i);
  if (main) body = main[0];
  return stripTags(body);
}

export function pageTitle(html: string): string | null {
  const og = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i);
  const title = og?.[1] ?? html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  return title ? decodeEntities(title).trim() : null;
}

/** Recipe text from a page: JSON-LD when the site has it, else the main text. */
export function textFromHtml(html: string): string {
  return recipeFromJsonLd(html) ?? mainText(html);
}
