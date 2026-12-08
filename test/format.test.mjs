import test from "node:test";
import assert from "node:assert/strict";
import { normalizePackage, SCHEMA_VERSION } from "../format/package-model.js";
import { safeRelativePath, pageReferences } from "../format/package-utils.js";

test("older player module paths expose the same format implementation", async () => {
  for (const name of ["package-model", "package-utils", "visual-state"]) {
    const current = await import(`../format/${name}.js`);
    const legacy = await import(`../player/vendor/cgscene/${name}.js`);
    assert.deepEqual(Object.keys(legacy), Object.keys(current));
    for (const key of Object.keys(current)) assert.equal(legacy[key], current[key]);
  }
});

test("1.0 sequential pages and 1.1 explicit transitions still load", () => {
  for (const schemaVersion of ["1.0.0", "1.1.0"]) {
    const page = { id: "p", order: 0, text: { speaker: "", body: "fixture" },
      visual: { assetId: null, status: "unresolved" }, audioEvents: [], choices: [] };
    if (schemaVersion === "1.1.0") page.next = null;
    const input = { schemaVersion, project: { id: "legacy", title: "Fixture" },
      assets: { visuals: [], audio: [] }, scenes: [{ id: "s", pages: [page] }] };
    assert.equal(normalizePackage(input).scenes[0].pageById.get("p"), page);
  }
});

test("shared package model keeps the existing in-place sorting and index contract", () => {
  const page = (id, order) => ({ id, order, text: { speaker: "", body: "fixture" },
    visual: { assetId: "image", status: "available", role: "event-cg" }, audioEvents: [], choices: [], next: null });
  const input = { schemaVersion: SCHEMA_VERSION, project: { id: "fixture", title: "fixture" },
    assets: { visuals: [{ id: "image", uri: "media/image.bin", status: "available" }], audio: [] },
    scenes: [{ id: "scene", pages: [page("second", 1), page("first", 0)] }] };
  const output = normalizePackage(input);
  assert.equal(output, input);
  assert.equal(output.scenes[0].pages[0].id, "first");
  assert.equal(output.scenes[0].pageById.get("first"), output.scenes[0].pages[0]);
  assert.equal(output.assets.visualById.get("image"), output.assets.visuals[0]);
  assert.equal(output.sceneById.get("scene"), output.scenes[0]);
  assert.equal(output.scenes[0].eventCgPages, 2);
});

test("shared references include navigation and transition audio but exclude provenance IDs", () => {
  const refs = pageReferences({ visual: { assetId: "same" }, audioEvents: [{ assetId: "same" }],
    next: { audioEvents: [{ assetId: "next" }] }, choices: [{ audioEvents: [{ assetId: "choice" }] }],
    audioState: { bgmAssetId: "bgm", buses: { ambient: { assetId: "ambient" } } },
    seekAudioState: { bgmAssetId: "seek", buses: { rain: { assetId: "rain" } } }, source: { assetId: "unused" } });
  assert.deepEqual([...refs.visuals], ["same"]);
  assert.deepEqual([...refs.audio], ["same", "next", "choice", "bgm", "ambient", "seek", "rain"]);
  assert.equal(safeRelativePath("media/a%23b%25.png"), "media/a#b%.png");
  for (const uri of ["../x", "x/%2fetc", "package.json", "selection.json", "selection-report.json", "C:/x"]) assert.throws(() => safeRelativePath(uri));
});
