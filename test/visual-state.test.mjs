import test from "node:test";
import assert from "node:assert/strict";
import { normalizeVisualState, playbackIdentity, dependencyUri } from "../format/visual-state.js";
import { pageReferences, visualAssetUris } from "../format/package-utils.js";
import { normalizePackage } from "../format/package-model.js";
const asset = { id: "model", kind: "live2d", status: "available", uri: "model/main.model3.json", dependencies: ["model/main.moc3", "model/motion.json"] };
const assets = new Map([["model", asset]]);
const layer = { id: "subject", assetId: "model", status: "available", playback: { instanceId: "take-1", motion: "model/motion.json", loop: true } };
test("full snapshots clear absent layers; continuity does not depend on parameter changes", () => {
  const a = normalizeVisualState({ layers: [layer] }, assets).layers[0];
  const b = normalizeVisualState({ layers: [{ ...layer, x: 50, playback: { ...layer.playback, rate: 2, parameters: { P: 0.5 } } }] }, assets).layers[0];
  assert.equal(playbackIdentity(a), playbackIdentity(b));
  assert.notEqual(playbackIdentity(a), playbackIdentity({ ...b, playback: { ...b.playback, instanceId: "take-2" } }));
  assert.deepEqual(normalizeVisualState({ layers: [] }, assets).layers, []);
  assert.deepEqual(a.playback.parameters, {});
});
test("unknown assets, duplicate layers and undeclared model files fail before playback", () => {
  assert.throws(() => normalizeVisualState({ layers: [layer, layer] }, assets));
  assert.throws(() => normalizeVisualState({ layers: [{ ...layer, assetId: "unknown" }] }, assets));
  assert.throws(() => normalizeVisualState({ layers: [{ ...layer, playback: { motion: "elsewhere.json" } }] }, assets));
  assert.throws(() => dependencyUri(asset, "../../secret"));
  assert.throws(() => dependencyUri(asset, "https://example.com/model"));
  assert.throws(() => dependencyUri(asset, "undeclared.png"));
  assert.equal(dependencyUri(asset, "main.moc3"), "model/main.moc3");
});
test("packaging includes the layer model and all declared model dependencies", () => {
  assert.deepEqual([...pageReferences({ visualState: { layers: [layer] } }).visuals], ["model"]);
  assert.deepEqual(visualAssetUris(asset), ["model/main.model3.json", "model/main.moc3", "model/motion.json"]);
});
test("1.2 retains explicit navigation and requires known snapshot assets", () => {
  const p = { schemaVersion: "1.2.0", project: { id: "x", title: "x" }, assets: { visuals: [asset], audio: [] }, scenes: [{ id: "s", pages: [{ id: "p", order: 0, text: { speaker: "", body: "x" }, visual: { assetId: null, status: "unresolved" }, visualState: { layers: [layer] }, audioEvents: [], choices: [], next: null }] }] };
  assert.equal(normalizePackage(structuredClone(p)).scenes[0].mappedPages, 1);
  delete p.scenes[0].pages[0].next;
  assert.throws(() => normalizePackage(p), /next/);
});

test("snapshot clearing and layer roles override legacy preview metadata", () => {
  const p = { schemaVersion: "1.2.0", project: { id: "x", title: "x" }, assets: { visuals: [asset], audio: [] },
    scenes: [{ id: "s", pages: [{ id: "p", order: 0, text: { speaker: "", body: "" },
      visual: { assetId: "model", status: "available", role: "event-cg" },
      visualState: { layers: [] }, audioEvents: [], choices: [], next: null }] }] };
  const result = normalizePackage(p).scenes[0];
  assert.equal(result.mappedPages, 0);
  assert.equal(result.eventCgPages, 0);
  const page = p.scenes[0].pages[0];
  page.visualState.layers = [{ ...layer, role: "background" }];
  assert.equal(normalizePackage(p).scenes[0].eventCgPages, 0);
  page.visualState.layers[0].role = "event-cg";
  assert.equal(normalizePackage(p).scenes[0].eventCgPages, 1);
  assert.equal(p.scenes[0].eventCgKnown, true);
  delete page.visualState;
  assert.throws(() => normalizePackage(p), /visualState/);
});

test("model dependency paths retain literal percent and non-ASCII filenames", () => {
  const a = { uri: "model/main.model3.json", dependencies: ["model/%E7%BA%B9%E7%90%86%25.png"] };
  assert.equal(dependencyUri(a, "纹理%.png"), a.dependencies[0]);
  assert.throws(() => normalizeVisualState({ layers: [{ ...layer, playback: null }] }, assets));
});
