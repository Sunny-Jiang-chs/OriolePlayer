import { visualAssetUris } from "../format/package-utils.js";
// A reusable selection records decisions against one exact source manifest.
export const RECIPE_FORMAT = "cgscene-selection";

export function makeRecipe(source, selectedSceneIds) {
  const requested = new Set(selectedSceneIds);
  const known = new Set(source.package.scenes.map((scene) => scene.id));
  for (const id of requested) if (!known.has(id)) throw new Error(`筛选方案包含不存在的场景：${id}`);
  return {
    format: RECIPE_FORMAT, version: 1,
    source: { manifestSha256: source.fingerprint, projectId: source.package.project.id,
      schemaVersion: source.package.schemaVersion },
    granularity: "scene",
    selectedSceneIds: source.package.scenes.filter((scene) => requested.has(scene.id)).map((scene) => scene.id)
  };
}

export function readRecipe(recipe, source) {
  if (recipe?.format !== RECIPE_FORMAT || recipe.version !== 1 || recipe.granularity !== "scene" ||
      !Array.isArray(recipe.selectedSceneIds) || recipe.selectedSceneIds.some((id) => typeof id !== "string")) {
    throw new Error("这不是支持的场景筛选方案（cgscene-selection v1）。");
  }
  if (!source.fingerprint || recipe.source?.manifestSha256 !== source.fingerprint ||
      recipe.source?.projectId !== source.package.project.id || recipe.source?.schemaVersion !== source.package.schemaVersion) {
    throw new Error("筛选方案对应的数据包版本与当前文件不同。请打开原数据包，或在当前版本重新选择。");
  }
  return makeRecipe(source, recipe.selectedSceneIds).selectedSceneIds;
}

export function filesToCopy(pkg, safeRelativePath) {
  const files = new Map();
  const folded = new Map();
  const uris = [
    ...pkg.assets.visuals.filter((asset) => asset.status === "available").flatMap(visualAssetUris),
    ...pkg.assets.audio.filter((asset) => asset.status === "available").map((asset) => asset.uri)
  ];
  for (const uri of uris) {
    const name = safeRelativePath(uri);
    const lower = name.toLocaleLowerCase("en-US");
    if (folded.has(lower) && folded.get(lower) !== name) throw new Error(`资源路径大小写冲突：${name}`);
    folded.set(lower, name);
    if (!files.has(name)) files.set(name, { path: name, uri });
  }
  // A file path cannot also be a parent directory of another asset.
  for (const name of files.keys()) {
    const pieces = name.split("/");
    for (let i = 1; i < pieces.length; i++) {
      if (folded.has(pieces.slice(0, i).join("/").toLocaleLowerCase("en-US"))) {
        throw new Error(`资源文件与目录冲突：${name}`);
      }
    }
  }
  return [...files.values()];
}

export function exportMetadata(source, result) {
  const recipe = makeRecipe(source, result.package.scenes.map((scene) => scene.id));
  return { recipe, report: { ...result.report, format: "cgscene-selection-report", version: 1,
    sourceManifestSha256: source.fingerprint, granularity: "scene", mediaMode: "copy",
    createdAt: new Date().toISOString() } };
}
