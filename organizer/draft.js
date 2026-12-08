import { makeRecipe, readRecipe } from './recipe.js';

const keyFor = (source) => `cgscene-organizer.selection.${source.fingerprint}`;

// Tab-scoped recovery, using the same exact-manifest contract as saved recipes.
// Never store package contents, media, filesystem permissions or handles here.
export function readDraft(source, storage) {
  try {
    storage ??= globalThis.sessionStorage;
    const draft = JSON.parse(storage.getItem(keyFor(source)));
    if (!draft) return null;
    return { selectedSceneIds: readRecipe(draft.recipe, source),
      outputName: typeof draft.outputName === 'string' ? draft.outputName : '' };
  } catch { return null; }
}

export function writeDraft(source, selectedSceneIds, outputName, storage) {
  try {
    storage ??= globalThis.sessionStorage;
    storage.setItem(keyFor(source), JSON.stringify({ recipe: makeRecipe(source, selectedSceneIds), outputName }));
    return true;
  } catch { return false; }
}
