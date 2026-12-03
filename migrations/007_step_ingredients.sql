-- Which ingredients each step uses, linked by the AI once per version for cook mode
-- (src/import/steps.ts). Not part of the recipe: JSON number[][] — one list per step in
-- reading order, of indexes into the version's ingredients in reading order. NULL until linked.
ALTER TABLE recipe_versions ADD COLUMN step_ingredients TEXT;
