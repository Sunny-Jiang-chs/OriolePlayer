import test from "node:test";
import assert from "node:assert/strict";
import { analyzePackage, buildSelection, cgPageRatio, excludeBelowCgRatio, excludeShortScenes, safeRelativePath, validatePackage } from "./core.js";

const media = (id, namespace = "images", extra = {}) => ({ id, uri: `${namespace}/${id}.bin`, status: "available", ...extra });
const play = (id, bus = "sfx") => ({ action: "play", bus, assetId: id });
function page(id, role = "event-cg", extra = {}) {
  return { id, order: 0, text: { speaker: "", body: "fixture" },
    visual: { status: "available", assetId: "shared", ...(role ? { role } : {}) },
    audioEvents: [], choices: [], next: null, ...extra };
}
function pkg(scenes = [{ id: "keep", pages: [page("same")] }]) {
  return { schemaVersion: "1.1.0", project: { id: "fixture", title: "fixture" },
    assets: { visuals: [media("shared")], audio: [] }, scenes };
}

test("CG classification respects explicit roles, asset readiness and placeholders", () => {
  const input = pkg([
    { id: "cg", pages: [page("p")] },
    { id: "ordinary", pages: [page("p", "background")] },
    { id: "untyped", pages: [page("p", null)] },
    { id: "mixed", pages: [page("p", "background"), page("q", null, { order: 1 })] },
    { id: "missing", pages: [page("p", "event-cg", { visual: { role: "event-cg", status: "missing", assetId: "absent" } })] },
    { id: "special", pages: [page("p", "event-cg", { presentation: { mode: "special", status: "unresolved" } })] },
    { id: "preview", pages: [page("p", "event-cg", { visual: { role: "event-cg", status: "available", assetId: "shared", sourceKind: "scene-preview" } })] },
    { id: "catalog", source: { catalog: true }, pages: [page("p")] },
    { id: "source-role", pages: [page("p", null, { source: { visualState: { role: "event-cg" } } })] },
    { id: "available-page-missing-file", pages: [page("p", "event-cg", { visual: { role: "event-cg", status: "available", assetId: "absent" } })] },
  ]);
  input.assets.visuals.push(media("absent", "images", { status: "missing" }));
  const result = analyzePackage(input);
  assert.deepEqual(result.scenes.map((scene) => scene.status), ["has-cg", "no-cg", "unknown", "unknown", "unknown", "unknown", "unknown", "catalog", "has-cg", "unknown"]);
  assert.equal(result.totals.hasCgScenes, 2);
  assert.equal(result.totals.cgPages, 2);
  assert.equal(result.scenes[0].firstCgPageId, "p");
});

test("older scene declarations require a usable first page and a consistent positive count", () => {
  const scene = (id, eventCg, p = page("p", null)) => ({ id, source: { eventCg }, pages: [p] });
  const input = pkg([
    scene("positive", { pageCount: 1, firstPageId: "p" }),
    scene("by-order", { pageCount: 1, firstPageOrder: 0 }),
    scene("zero", { pageCount: 0 }),
    scene("too-many", { pageCount: 2, firstPageId: "p" }),
    scene("wrong-first", { pageCount: 1, firstPageId: "no" }),
    scene("typed-background", { pageCount: 1, firstPageId: "p" }, page("p", "background")),
  ]);
  assert.deepEqual(analyzePackage(input).scenes.map((item) => item.status), ["has-cg", "has-cg", "unknown", "unknown", "unknown", "no-cg"]);
});

test("classification never uses content, title or filename clues", () => {
  const input = pkg([{ id: "x", title: "CG", category: "event-cg", pages: [page("p", null)] }]);
  input.assets.visuals[0].uri = "CG/event-cg.png";
  input.scenes[0].pages[0].text.body = "event-cg";
  assert.equal(analyzePackage(input).scenes[0].status, "unknown");
});

test("CG ratio batch action only cancels selected known-role scenes and leaves unknown context", () => {
  const scenes = [
    { id: "high", status: "has-cg", pages: 4, cgPages: 3 },
    { id: "low", status: "has-cg", pages: 10, cgPages: 1 },
    { id: "none", status: "no-cg", pages: 3, cgPages: 0 },
    { id: "unknown", status: "unknown", pages: 10, cgPages: 0 },
    { id: "empty", status: "no-cg", pages: 0, cgPages: 0 },
    { id: "catalog", status: "catalog", pages: 100, cgPages: 0 },
  ];
  assert.equal(cgPageRatio(scenes[0]), 0.75);
  assert.equal(cgPageRatio(scenes[1]), 0.1);
  assert.equal(cgPageRatio(scenes[3]), null);
  assert.equal(cgPageRatio(scenes[4]), null);
  const original = new Set(scenes.map((scene) => scene.id));
  const result = excludeBelowCgRatio(original, { scenes }, 0.25);
  assert.deepEqual([...result.selected], ["high", "unknown", "empty", "catalog"]);
  assert.deepEqual(result.affected.map((item) => item.id), ["low", "none"]);
  assert.deepEqual([...original], ["high", "low", "none", "unknown", "empty", "catalog"]);
  assert.throws(() => excludeBelowCgRatio(original, scenes, 25), /0 到 1/);
});

test("short-scene rule counts nonempty dialogue pages, excludes generated notices and respects a strict threshold", () => {
  const texts = ['one. two!', '  \n ', 'narration\ncontinued', 'generated notice'];
  const input = pkg([
    { id: 'mixed', pages: texts.map((body, order) => page(`p${order}`, null, {
      order, text: { speaker: '', body }, ...(order === 3 ? { source: { generatedNotice: true } } : {}),
    })) },
    { id: 'empty', pages: [] },
    { id: 'equal', pages: [0, 1, 2].map((order) => page(`p${order}`, 'event-cg', { order })) },
    { id: 'already-excluded', pages: [page('p')] },
  ]);
  const before = JSON.stringify(input), analysis = analyzePackage(input);
  assert.deepEqual(analysis.scenes.map((s) => s.dialogueCount), [2, 0, 3, 1]);
  const selected = new Set(['mixed', 'empty', 'equal']);
  const filtered = excludeShortScenes(selected, analysis, 3);
  assert.deepEqual([...filtered.selected], ['equal']);
  assert.deepEqual(filtered.affected.map((s) => s.id), ['mixed', 'empty']);
  assert.deepEqual([...selected], ['mixed', 'empty', 'equal']);
  assert.equal(JSON.stringify(input), before);
  assert.equal(analysis.scenes[0].status, 'unknown'); // Length filtering is not CG classification.
  assert.equal(excludeShortScenes(selected, analysis, 0).affected.length, 0);
  for (const value of [-1, 1.5, NaN, Infinity]) assert.throws(() => excludeShortScenes(selected, analysis, value), /整数/);
});

test("special-performance placeholders are unknown and explicit visual roles outrank provenance", () => {
  const scene = (id, role, sourceRole, extra = {}) => ({ id, source: { eventCg: { pageCount: 0 } }, pages: [page("p", role, {
    source: { visualState: { role: sourceRole, reason: ["untrusted-adapter-reason"] } }, ...extra,
  })] });
  const input = pkg([
    scene("special", "special-performance", "special-performance", { presentation: { mode: "special", status: "unresolved" } }),
    scene("unrendered", "special-performance", "event-cg"),
    scene("background", "background", "event-cg"),
    scene("standing", "standing", "event-cg"),
    scene("transition", "transition", "event-cg"),
    scene("other", "other", "event-cg"),
    scene("explicit-cg", "event-cg", "background"),
    scene("no-role", null, null, { presentation: { mode: "special", status: "unresolved" } }),
    scene("known-background-placeholder", "background", "background", { presentation: { mode: "special", status: "unresolved" } }),
  ]);
  assert.deepEqual(analyzePackage(input).scenes.map((item) => item.status), ["unknown", "unknown", "no-cg", "no-cg", "no-cg", "no-cg", "has-cg", "unknown", "no-cg"]);
});

test("malformed JSON inputs produce validation errors rather than unexpected exceptions", () => {
  for (const input of [null, {}, [], 5, "text", { schemaVersion: "1.1.0", scenes: [{}] }]) {
    assert.doesNotThrow(() => validatePackage(input));
    assert.equal(validatePackage(input).valid, false);
  }
  for (const next of [5, "invalid", [], {}, { targetPageId: [], status: "unknown" }, { targetPageId: null, audioEvents: {} }]) {
    const input = pkg([{ id: "a", pages: [page("p", "event-cg", { next })] }]);
    assert.doesNotThrow(() => validatePackage(input));
    assert.equal(validatePackage(input).valid, false);
  }
});

test("selection retains complete pages and every runtime sound dependency in independent namespaces", () => {
  const input = pkg([
    { id: "keep", entryPageId: "same", pages: [page("same", "event-cg", {
      audioEvents: [play("shared", "voice")],
      audioState: { bgmAssetId: "bgm", buses: { ambient: { assetId: "ambient", loop: true } } },
      seekAudioState: { bgmAssetId: "seek-bgm", buses: { rain: { assetId: "seek-rain", loop: true } }, onceKeys: ["seen"] },
      next: { targetSceneId: "drop", targetPageId: "same", status: "resolved", audioEvents: [play("transition")] },
      choices: [{ label: "choice", enabled: true, targetPageId: "same", audioEvents: [play("choice")] }],
      source: { assetId: "unused", audioEvents: [play("unused")] },
    })] },
    { id: "drop", pages: [page("same", "background", { audioEvents: [play("unused")] })] },
  ]);
  input.assets.audio = ["shared", "bgm", "ambient", "seek-bgm", "seek-rain", "transition", "choice", "unused"].map((id) => media(id, "audio"));
  input.assets.visuals.push(media("unused"), media("bgm"));
  input.source = { replayEntries: [{ transition: { targetSceneId: "drop", targetPageId: "same" } }] };
  const before = JSON.stringify(input);
  const result = buildSelection(input, ["keep"]);
  assert.equal(JSON.stringify(input), before);
  assert.deepEqual(result.package.assets.visuals.map((item) => item.id), ["shared"]);
  assert.deepEqual(result.package.assets.audio.map((item) => item.id), ["shared", "bgm", "ambient", "seek-bgm", "seek-rain", "transition", "choice"]);
  const kept = result.package.scenes[0].pages[0];
  assert.deepEqual(kept.text, input.scenes[0].pages[0].text);
  assert.deepEqual(kept.seekAudioState, input.scenes[0].pages[0].seekAudioState);
  assert.deepEqual(kept.next.audioEvents, [play("transition")]);
  assert.equal(kept.next.targetPageId, null);
  assert.equal(kept.next.status, "unresolved");
  assert.equal(kept.choices[0].targetPageId, "same");
  assert.equal(kept.choices[0].enabled, true);
  assert.equal(result.report.severedTransitions[0].reason, "excluded-scene");
  assert.equal(result.report.retainedAudioAssets, 7);
  assert.equal(result.package.source.selection.sourceMetadataPolicy, "provenance-only");
  assert.equal(validatePackage(result.package).valid, true);
});

test("page IDs resolve within their target scene, never globally", () => {
  const input = pkg([
    { id: "a", pages: [page("p", "event-cg", { choices: [
      { label: "missing local", enabled: true, targetPageId: "q" },
      { label: "valid other scene", enabled: true, targetSceneId: "b", targetPageId: "q" },
      { label: "absent source scene", enabled: true, targetSceneId: "missing", targetPageId: "p" },
    ] })] },
    { id: "b", pages: [page("q")] },
  ]);
  const result = buildSelection(input, ["a", "b"]);
  const choices = result.package.scenes[0].pages[0].choices;
  assert.equal(choices[0].enabled, false);
  assert.equal(choices[0].targetPageId, null);
  assert.equal(choices[1].enabled, true);
  assert.equal(choices[1].targetPageId, "q");
  assert.equal(choices[2].enabled, false);
  assert.deepEqual(result.report.severedTransitions.map((item) => item.reason), ["missing-target-page", "missing-source-scene"]);
});

test("whole-scene export preserves legacy 1.0 sequential pages and deterministic package identity", () => {
  const input = pkg([{ id: "a", pages: [page("p"), page("q", "background", { order: 1 })] }, { id: "b", pages: [page("p")] }]);
  input.schemaVersion = "1.0.0";
  for (const scene of input.scenes) for (const item of scene.pages) delete item.next;
  const one = buildSelection(input, ["a"]);
  assert.equal(one.package.schemaVersion, "1.0.0");
  assert.deepEqual(one.package.scenes[0].pages, input.scenes[0].pages);
  assert.equal(one.report.selectedPages, 2);
  assert.equal(buildSelection(input, ["a", "b"]).package.project.id, buildSelection(input, ["b", "a", "b"]).package.project.id);
  assert.equal(buildSelection(input, []).report.selectedScenes, 0);
  assert.throws(() => buildSelection(input, ["missing"]), /不存在/);
});

test("validation rejects duplicate IDs and missing runtime assets but permits namespaces to overlap", () => {
  const input = pkg();
  input.assets.audio.push(media("shared", "audio"));
  assert.equal(validatePackage(input).valid, true);
  input.scenes[0].pages[0].seekAudioState = { buses: { rain: { assetId: "missing", loop: true } } };
  assert.equal(validatePackage(input).valid, false);
  delete input.scenes[0].pages[0].seekAudioState;
  input.scenes[0].pages.push(page("same", "background", { order: 1 }));
  assert.equal(validatePackage(input).valid, false);
});

test("safe paths decode filename characters once while forbidding escaping or reserved output names", () => {
  assert.equal(safeRelativePath("media/a%23b%25c.png"), "media/a#b%c.png");
  assert.equal(safeRelativePath("media/%252f.png"), "media/%2f.png");
  assert.equal(safeRelativePath("media/日本語%20name.ogg"), "media/日本語 name.ogg");
  assert.equal(safeRelativePath("media\\file.ogg"), "media/file.ogg");
  for (const uri of ["", "../x", "media/%2e%2e/x", "%2e/x", "media/%2Ftmp", "media/%5Cx", "C:/x", "https://a/x", "//host/x", "/x", "a//b", "a/", "a#b", "a?b", "a%", "a/%00b", "a/%3ab", "a/CON.png", "a/nul", "a/lpt1.ogg", "a/file.", "a/file%20", "package.json", "PACKAGE.JSON", "package.json/asset", "selection.json", "selection-report.json"]) {
    assert.throws(() => safeRelativePath(uri), undefined, uri);
  }
});

test("summaries count available per-page voice plays, including separate voice buses", () => {
  const input = pkg([{ id: "voice", pages: [page("p", "event-cg", { audioEvents: [play("v", "voice:2")] }), page("q", "event-cg", { order: 1, audioEvents: [{ action: "stop", bus: "voice" }, play("v", "bgm")] })] }]);
  input.assets.audio = [media("v", "audio")];
  assert.equal(analyzePackage(input).totals.voicedPages, 1);
});
