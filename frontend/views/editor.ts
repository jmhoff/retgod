// The editor sheet: the recipe as plain text (shared/recipe.ts recipeToText/parseRecipeText),
// plus its tags. Used for new recipes, for checking an import and for later edits.
import { emptyRecipe, parseRecipeText, recipeToText, validateRecipe, type Recipe } from '../../shared/recipe.ts';
import { ApiClientError, errorMessage } from '../api.ts';
import { durationWords, textLabels } from '../labels.ts';
import { $, closeDialog, openDialog, t, whileBusy } from '../ui.ts';

export const parseTagInput = (value: string): string[] =>
  value
    .split(',')
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

let onSave: ((recipe: Recipe, tags: string[] | null) => Promise<void>) | null = null;
let base: Recipe = emptyRecipe();
let initialText = '';
let hasRecipe = false;

export function openEditor(args: {
  recipe: Recipe | null;
  tags: string[] | null;
  title: string;
  save: (recipe: Recipe, tags: string[] | null) => Promise<void>;
}): void {
  base = args.recipe ?? { ...emptyRecipe(t('editor.titlePlaceholder')) };
  onSave = args.save;
  $('dlg-editor-title').textContent = args.title;
  hasRecipe = args.recipe !== null;
  initialText = args.recipe
    ? recipeToText(base, textLabels(), durationWords())
    : `# ${t('editor.titlePlaceholder')}\n\n## ${t('recipe.labels.ingredients')}\n\n\n## ${t('recipe.labels.steps')}\n\n`;
  $<HTMLTextAreaElement>('editor-text').value = initialText;
  $('editor-tags-field').hidden = args.tags === null;
  $<HTMLInputElement>('editor-tags').value = (args.tags ?? []).join(', ');
  $('editor-error').textContent = '';
  openDialog('dlg-editor');
}

export function bindEditor(): void {
  $('btn-editor-save').addEventListener('click', () => {
    void whileBusy($<HTMLButtonElement>('btn-editor-save'), async () => {
      const text = $<HTMLTextAreaElement>('editor-text').value;
      // Text not touched (e.g. only tags changed): keep the recipe exactly as it was.
      const recipe = hasRecipe && text === initialText ? base : parseRecipeText(text, base, textLabels(), durationWords());
      const checked = validateRecipe(recipe);
      if (!recipe.title || !text.split('\n').some((line) => line.trim().startsWith('# '))) {
        $('editor-error').textContent = t('editor.needTitle');
        return;
      }
      if (!checked.ok) {
        $('editor-error').textContent = t('errors.INVALID_RECIPE');
        return;
      }
      const tags = $('editor-tags-field').hidden ? null : parseTagInput($<HTMLInputElement>('editor-tags').value);
      try {
        await onSave?.(checked.recipe, tags);
        closeDialog('dlg-editor');
      } catch (error) {
        $('editor-error').textContent = error instanceof ApiClientError ? errorMessage(error) : t('errors.INTERNAL');
      }
    });
  });
}
