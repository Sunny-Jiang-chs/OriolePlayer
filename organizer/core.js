/** Pure data operations shared by the desktop organizer and command-line exporter. */
import { safeRelativePath, pageReferences } from "../format/package-utils.js";
import { hasExplicitFlow, normalizeVisualState, validateVisualAsset } from "../format/visual-state.js";
export { safeRelativePath, pageReferences } from "../format/package-utils.js";
const VERSIONS = new Set(["1.0.0", "1.1.0", "1.2.0"]);
const STATUSES = new Set(["available", "missing", "unresolved"]);
const ROLES = new Set(["event-cg", "background", "standing", "character", "overlay", "effect", "ui", "transition", "special-performance", "other"]);
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const clone = (value) => JSON.parse(JSON.stringify(value));

/** Validate structural/runtime references without reading media or mutating the package.
 * Missing transition destinations are repairable warnings. Missing media IDs are errors.
 */
export function validatePackage(input) {
  const errors = [];
  const warnings = [];
  const error = (message) => errors.push(message);
  if (!object(input)) return { valid: false, errors: ["数据包必须是对象"], warnings };
  if (!VERSIONS.has(input.schemaVersion)) error("支持的数据格式为 1.0.0 / 1.1.0 / 1.2.0");
  if (!input.project?.id || typeof input.project.id !== "string" || typeof input.project.title !== "string") error("缺少 project.id/title");
  function index(items, label) {
    const result = new Map();
    if (!Array.isArray(items)) { error(`${label} 必须是数组`); return result; }
    for (const item of items) {
      if (!object(item) || typeof item.id !== "string" || !item.id) { error(`${label} 存在无效 ID`); continue; }
      if (result.has(item.id)) error(`${label} 存在重复 ID：${item.id}`);
      result.set(item.id, item);
    }
    return result;
  }
  const visuals = index(input.assets?.visuals, "assets.visuals");
  const audio = index(input.assets?.audio, "assets.audio");
  const scenes = index(input.scenes, "scenes");
  const pageIndexes = new Map();
  for (const [namespace, assets] of [["visuals", visuals], ["audio", audio]]) {
    for (const asset of assets.values()) {
      if (namespace === "visuals") {
        try {
          validateVisualAsset(asset);
          if (input.schemaVersion !== "1.2.0" && asset.kind && asset.kind !== "image") error("动态资源需要 schema 1.2.0");
        } catch (cause) { error(`${namespace}/${asset.id}：${cause.message}`); }
      }
      if (!STATUSES.has(asset.status)) error(`${namespace}/${asset.id} 的 status 无效`);
      if (typeof asset.uri !== "string" || (asset.status === "available" && !asset.uri)) error(`${namespace}/${asset.id} 缺少 uri`);
      else if (asset.uri) {
        try { safeRelativePath(asset.uri); }
        catch (cause) { error(`${namespace}/${asset.id}：${cause.message}`); }
      }
    }
  }
  for (const scene of scenes.values()) {
    const pages = index(scene.pages, `场景 ${scene.id} pages`);
    pageIndexes.set(scene.id, pages);
    if (scene.entryPageId && !pages.has(scene.entryPageId)) error(`场景 ${scene.id} 的 entryPageId 不存在`);
    const orders = new Set();
    for (const page of pages.values()) {
      const label = `${scene.id}/${page.id}`;
      if (!Number.isInteger(page.order) || page.order < 0 || orders.has(page.order)) error(`${label} 的 order 无效或重复`);
      orders.add(page.order);
      if (!object(page.text) || typeof page.text.body !== "string" || typeof page.text.speaker !== "string") error(`${label} 缺少 text.speaker/body`);
      if (!object(page.visual) || !STATUSES.has(page.visual.status)) error(`${label} 的 visual 无效`);
      if (page.visual?.assetId !== undefined && page.visual.assetId !== null && typeof page.visual.assetId !== "string") error(`${label} 的 visual.assetId 无效`);
      if (!Array.isArray(page.audioEvents) || !Array.isArray(page.choices)) { error(`${label} 缺少 audioEvents/choices 数组`); continue; }
      if (hasExplicitFlow(input.schemaVersion) && !own(page, "next")) error(`${label} 缺少明确后继 next`);
      if (page.visualState !== undefined) {
        if (input.schemaVersion !== "1.2.0") error(`${label} 的 visualState 需要 schema 1.2.0`);
        try { normalizeVisualState(page.visualState, visuals); }
        catch (cause) { error(`${label}：${cause.message}`); }
      } else if (["video", "live2d"].includes(visuals.get(page.visual?.assetId)?.kind)) {
        error(`${label} 的动态画面需要 visualState`);
      }
      for (const [kind, state] of [["audioState", page.audioState], ["seekAudioState", page.seekAudioState]]) {
        if (state !== undefined && !object(state)) { error(`${label} 的 ${kind} 无效`); continue; }
        if (state?.buses !== undefined && !object(state.buses)) error(`${label} 的 ${kind}.buses 无效`);
      }
      const extraEvents = [];
      for (const [position, transition] of [["next", page.next], ...page.choices.map((choice, i) => [`choices[${i}]`, choice])]) {
        if (transition === null || transition === undefined) {
          if (position !== "next") error(`${label} 的 ${position} 无效`);
          continue;
        }
        if (!object(transition)) { error(`${label} 的 ${position} 无效`); continue; }
        if (position === "next" && !own(transition, "targetPageId")) error(`${label} 的 next 缺少 targetPageId`);
        if (transition.status !== undefined && !["resolved", "end", "unresolved", "choice"].includes(transition.status)) error(`${label} 的 ${position}.status 无效`);
        if (position !== "next" && (typeof transition.label !== "string" || typeof transition.enabled !== "boolean")) error(`${label} 的 ${position} 缺少 label/enabled`);
        for (const key of ["targetSceneId", "targetPageId"]) if (transition[key] !== undefined && transition[key] !== null && typeof transition[key] !== "string") error(`${label} 的 ${position}.${key} 无效`);
        if (transition.audioEvents !== undefined && !Array.isArray(transition.audioEvents)) error(`${label} 的 ${position}.audioEvents 必须是数组`);
        else extraEvents.push(...(transition.audioEvents || []));
      }
      for (const event of [...page.audioEvents, ...extraEvents]) {
        if (!object(event) || !["play", "stop", "volume"].includes(event.action) || !event.bus || typeof event.bus !== "string") error(`${label} 存在无效声音事件`);
      }
      try {
        const refs = pageReferences(page);
        for (const id of refs.visuals) if (!visuals.has(id)) error(`${label} 画面引用不存在：${id}`);
        for (const id of refs.audio) if (!audio.has(id)) error(`${label} 声音引用不存在：${id}`);
      } catch { error(`${label} 的资源引用结构无效`); }
    }
  }
  for (const scene of scenes.values()) for (const page of pageIndexes.get(scene.id).values()) {
    for (const transition of [page.next, ...(Array.isArray(page.choices) ? page.choices : [])]) {
      if (!object(transition)) continue;
      const targetSceneId = transition.targetSceneId || scene.id;
      if ((transition.targetSceneId && !scenes.has(targetSceneId)) || (transition.targetPageId && !pageIndexes.get(targetSceneId)?.has(transition.targetPageId))) {
        warnings.push(`${scene.id}/${page.id} 的目标不存在；导出时将暂停该连接`);
      }
    }
  }
  return { valid: errors.length === 0, errors, warnings };
}

function requireValid(input) {
  const result = validatePackage(input);
  if (!result.valid) throw new Error(`数据包错误：${result.errors.slice(0, 8).join("；")}${result.errors.length > 8 ? `；另有 ${result.errors.length - 8} 项` : ""}`);
  return result;
}

function pageRole(page) {
  // The portable runtime field takes precedence over older provenance metadata.
  return page.visual?.role ?? page.source?.visualState?.role ?? null;
}

function visibleLayers(page) {
  return (page.visualState?.layers || []).filter((layer) => layer.visible !== false && layer.opacity !== 0);
}

function availableLayers(page, assets) {
  if (page.presentation?.mode === "special") return [];
  return visibleLayers(page).filter((layer) => layer.status === "available" && assets.get(layer.assetId)?.status === "available");
}

function drawable(page, assets) {
  if (page.visualState) return availableLayers(page, assets).length > 0;
  return page.presentation?.mode !== "special" && page.visual.sourceKind !== "scene-preview"
    && page.visual.status === "available" && assets.get(page.visual.assetId)?.status === "available";
}

function unknownVisual(page, assets) {
  if (!page.visualState) return !ROLES.has(pageRole(page)) || pageRole(page) === "special-performance"
    || (pageRole(page) === "event-cg" && !drawable(page, assets));
  if (page.presentation?.mode === "special" || page.source?.unresolvedVisuals?.length) return true;
  const available = new Set(availableLayers(page, assets));
  return visibleLayers(page).some((layer) => !ROLES.has(layer.role) || layer.role === "special-performance"
    || (layer.role === "event-cg" && !available.has(layer)));
}

/** Classify by adapter evidence, never by titles, dialogue or resource filenames. */
export function analyzePackage(input) {
  requireValid(input);
  const assets = new Map(input.assets.visuals.map((asset) => [asset.id, asset]));
  const audioAssets = new Map(input.assets.audio.map((asset) => [asset.id, asset]));
  const scenes = input.scenes.map((scene) => {
    const pages = [...scene.pages].sort((a, b) => a.order - b.order);
    const visible = pages.filter((page) => drawable(page, assets));
    const cg = visible.filter((page) => page.visualState
      ? availableLayers(page, assets).some((layer) => layer.role === "event-cg") : pageRole(page) === "event-cg");
    const dynamic = visible.filter((page) => availableLayers(page, assets).some((layer) => ["live2d", "video"].includes(assets.get(layer.assetId)?.kind)));
    const catalog = Boolean(scene.source?.catalog);
    // An unresolved special performance can hide a failed event-CG mapping.
    // Only explicit non-CG roles are enough to safely remove a whole scene.
    const unknownPages = pages.filter((page) => unknownVisual(page, assets));
    let cgPages = catalog ? 0 : cg.length;
    let firstCgPageId = cgPages ? cg[0].id : null;
    let reason = cgPages ? "适配器标明事件 CG，且页面和画面资源均可用" : "";
    const declared = scene.source?.eventCg;
    // Older adapters sometimes only publish a scene-level count. Accept a positive,
    // internally consistent declaration only when no page-level role is provided.
    if (!catalog && !pages.some((page) => page.visualState || pageRole(page)) && object(declared)
      && Number.isInteger(declared.pageCount) && declared.pageCount > 0 && declared.pageCount <= visible.length) {
      const first = pages.find((page) => declared.firstPageId ? page.id === declared.firstPageId
        : Number.isInteger(declared.firstPageOrder) && page.order === declared.firstPageOrder);
      if (first && drawable(first, assets)) {
        cgPages = declared.pageCount;
        firstCgPageId = first.id;
        reason = "使用旧适配器的事件 CG 计数和首张页面声明（图片引用可用）";
      }
    }
    const status = catalog ? "catalog" : cgPages ? "has-cg" : unknownPages.length ? "unknown" : "no-cg";
    if (!reason) reason = status === "catalog" ? "原始资源目录，不是剧情场景"
      : status === "unknown" ? "部分页面缺少明确画面角色、特别演出未还原，或事件 CG 尚未成功映射"
        : "所有页面已明确标为其他画面角色，未发现事件 CG";
    return {
      id: scene.id, title: scene.title || scene.id, category: scene.category || "",
      pages: pages.length, dialogueCount: pages.filter((page) => page.text.body.trim().length > 0 && page.source?.generatedNotice !== true).length,
      cgPages, visualPages: visible.length, dynamicPages: dynamic.length,
      voicedPages: pages.filter((page) => page.audioEvents.some((event) => event.action === "play"
        && /^voice(?::|$)/.test(event.bus) && audioAssets.get(event.assetId)?.status === "available")).length,
      status, firstCgPageId, reason,
    };
  });
  const totals = { scenes: scenes.length, pages: 0, dialogueCount: 0, cgPages: 0, visualPages: 0, dynamicPages: 0, voicedPages: 0,
    hasCgScenes: 0, noCgScenes: 0, unknownScenes: 0, catalogScenes: 0 };
  const statusKey = { "has-cg": "hasCgScenes", "no-cg": "noCgScenes", unknown: "unknownScenes", catalog: "catalogScenes" };
  for (const scene of scenes) {
    for (const key of ["pages", "dialogueCount", "cgPages", "visualPages", "dynamicPages", "voicedPages"]) totals[key] += scene[key];
    totals[statusKey[scene.status]] += 1;
  }
  return { scenes, totals };
}

/**
 * Return the proportion of pages with an explicit, available event-CG role.
 * The null result is deliberate: an unknown/catalog scene is not evidence of
 * zero CG and must never be removed by a ratio batch action.
 * `scene` may be a raw scene only when its pages carry the standard role fields,
 * or an analyzePackage summary with `status`, `pages` and `cgPages`.
 */
export function cgPageRatio(scene) {
  if (!object(scene) || !["has-cg", "no-cg"].includes(scene.status)) return null;
  const pages = Number(scene.pages);
  const cgPages = Number(scene.cgPages);
  if (!Number.isFinite(pages) || pages <= 0 || !Number.isFinite(cgPages) || cgPages < 0 || cgPages > pages) return null;
  return cgPages / pages;
}

/**
 * Cancel selected scenes whose confirmed event-CG page ratio is below a
 * decimal threshold in [0, 1]. Unknown and catalog scenes are left selected.
 * Returns a new selection and an audit list; the input Set/array is untouched.
 */
export function excludeBelowCgRatio(selectedSceneIds, scenesOrAnalysis, threshold) {
  if (!(threshold >= 0 && threshold <= 1 && Number.isFinite(threshold))) {
    throw new Error("CG 占比阈值必须是 0 到 1 之间的数字");
  }
  if (!Array.isArray(selectedSceneIds) && !(selectedSceneIds instanceof Set)) {
    throw new Error("selectedSceneIds 必须是场景 ID 数组或 Set");
  }
  const source = Array.isArray(scenesOrAnalysis) ? scenesOrAnalysis : scenesOrAnalysis?.scenes;
  if (!Array.isArray(source)) throw new Error("需要分析场景列表");
  const selected = new Set(selectedSceneIds);
  const affected = [];
  for (const scene of source) {
    const ratio = cgPageRatio(scene);
    if (ratio !== null && ratio < threshold && selected.delete(scene.id)) {
      affected.push({ id: scene.id, ratio, pages: Number(scene.pages), cgPages: Number(scene.cgPages) });
    }
  }
  return { selected, affected, threshold };
}

/** An explicit length rule, independent of CG classification or text meaning. */
export function excludeShortScenes(selectedSceneIds, scenesOrAnalysis, threshold) {
  if (!Number.isSafeInteger(threshold) || threshold < 0) throw new Error("句数阈值必须是大于或等于 0 的整数");
  if (!Array.isArray(selectedSceneIds) && !(selectedSceneIds instanceof Set)) throw new Error("需要场景 ID 数组或 Set");
  const scenes = Array.isArray(scenesOrAnalysis) ? scenesOrAnalysis : scenesOrAnalysis?.scenes;
  if (!Array.isArray(scenes)) throw new Error("需要分析场景列表");
  const selected = new Set(selectedSceneIds), affected = [];
  for (const scene of scenes) {
    if (Number.isSafeInteger(scene.dialogueCount) && scene.dialogueCount >= 0 && scene.dialogueCount < threshold && selected.delete(scene.id)) {
      affected.push({ id: scene.id, dialogueCount: scene.dialogueCount });
    }
  }
  return { selected, affected, threshold };
}

function selectionHash(sceneIds) {
  let hash = 2166136261;
  for (const character of JSON.stringify(sceneIds)) { hash ^= character.codePointAt(0); hash = Math.imul(hash, 16777619); }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** Keep whole scenes and their runtime media. Source bytes and input objects stay untouched. */
export function buildSelection(input, selectedSceneIds) {
  const validation = requireValid(input);
  if (!Array.isArray(selectedSceneIds) || selectedSceneIds.some((id) => typeof id !== "string")) throw new Error("selectedSceneIds 必须是场景 ID 数组");
  const known = new Set(input.scenes.map((scene) => scene.id));
  for (const id of selectedSceneIds) if (!known.has(id)) throw new Error(`选择的场景不存在：${id}`);
  const selected = new Set(selectedSceneIds);
  // Do not serialize and clone the pages of scenes that will be discarded.
  const output = clone({ ...input, scenes: input.scenes.filter((scene) => selected.has(scene.id)) });
  const scenePages = new Map(output.scenes.map((scene) => [scene.id, new Set(scene.pages.map((page) => page.id))]));
  const severedTransitions = [];
  const visualRefs = new Set();
  const audioRefs = new Set();
  for (const scene of output.scenes) for (const page of scene.pages) {
    for (const [position, transition] of [["next", page.next], ...page.choices.map((choice, index) => [`choices[${index}]`, choice])]) {
      if (!transition) continue;
      const targetSceneId = transition.targetSceneId || scene.id;
      const missingScene = transition.targetSceneId && !scenePages.has(targetSceneId);
      const missingPage = transition.targetPageId && !scenePages.get(targetSceneId)?.has(transition.targetPageId);
      if (!missingScene && !missingPage) continue;
      severedTransitions.push({ sceneId: scene.id, pageId: page.id, position,
        targetSceneId, targetPageId: transition.targetPageId ?? null,
        previousStatus: transition.status ?? null, reason: !known.has(targetSceneId) ? "missing-source-scene"
          : !selected.has(targetSceneId) ? "excluded-scene" : "missing-target-page" });
      transition.targetSceneId = null;
      transition.targetPageId = null;
      transition.status = "unresolved";
      if (position !== "next") transition.enabled = false;
    }
    const refs = pageReferences(page);
    for (const id of refs.visuals) visualRefs.add(id);
    for (const id of refs.audio) audioRefs.add(id);
  }
  output.assets.visuals = output.assets.visuals.filter((asset) => visualRefs.has(asset.id));
  output.assets.audio = output.assets.audio.filter((asset) => audioRefs.has(asset.id));
  const orderedIds = output.scenes.map((scene) => scene.id);
  const digest = selectionHash(orderedIds);
  output.project.id = `${input.project.id}-selection-${digest}`;
  output.source ??= {};
  output.source.selection = {
    tool: "cgscene-organizer", version: 1, sourceProjectId: input.project.id,
    sourceSceneCount: input.scenes.length, selectedSceneIds: orderedIds, selectionHash: digest,
    scope: "whole-scenes", sourceMetadataPolicy: "provenance-only",
    note: "source 内的原始回放登记和源引用仅作溯源；播放入口以 scenes 和页面连接为准。",
  };
  const report = {
    sourceProjectId: input.project.id, outputProjectId: output.project.id,
    sourceScenes: input.scenes.length, selectedScenes: output.scenes.length,
    excludedScenes: input.scenes.length - output.scenes.length,
    selectedSceneIds: orderedIds, excludedSceneIds: input.scenes.filter((scene) => !selected.has(scene.id)).map((scene) => scene.id),
    sourcePages: input.scenes.reduce((sum, scene) => sum + scene.pages.length, 0),
    selectedPages: output.scenes.reduce((sum, scene) => sum + scene.pages.length, 0),
    retainedVisualAssets: output.assets.visuals.length, retainedAudioAssets: output.assets.audio.length,
    removedVisualAssets: input.assets.visuals.length - output.assets.visuals.length,
    removedAudioAssets: input.assets.audio.length - output.assets.audio.length,
    severedTransitions, warnings: validation.warnings,
    sourceMetadataPolicy: "provenance-only", selectionHash: digest,
  };
  requireValid(output);
  return { package: output, report };
}
