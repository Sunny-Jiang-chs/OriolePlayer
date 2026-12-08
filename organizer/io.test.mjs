import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdir, mkdtemp, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { exportPackage } from "./cli.mjs";
import { makeRecipe, readRecipe, filesToCopy } from "./recipe.js";
import { safeRelativePath } from "./core.js";
import { normalizePackage } from "../format/package-model.js";
import { readDraft, writeDraft } from "./draft.js";

const workspace = fileURLToPath(new URL("../tmp/", import.meta.url));

test("tab draft restores exact selections including empty choices and rejects another manifest", () => {
  const values = new Map();
  const storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  const source = { fingerprint: "fixture-hash", package: {
    schemaVersion: "1.2.0", project: { id: "fixture" }, scenes: [{ id: "keep" }, { id: "skip" }],
  } };
  assert.equal(readDraft(source, storage), null);
  assert.equal(writeDraft(source, ["keep"], "curated", storage), true);
  assert.deepEqual(readDraft(source, storage), { selectedSceneIds: ["keep"], outputName: "curated" });
  assert.equal(readDraft({ ...source, fingerprint: "new-manifest" }, storage), null);
  assert.equal(writeDraft(source, [], "empty", storage), true);
  assert.deepEqual(readDraft(source, storage).selectedSceneIds, []);
  const corrupted = JSON.parse([...values.values()][0]);
  corrupted.recipe.selectedSceneIds = ["unknown-scene"];
  values.set([...values.keys()][0], JSON.stringify(corrupted));
  assert.equal(readDraft(source, storage), null);
  const blocked = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("quota"); } };
  assert.equal(writeDraft(source, ["keep"], "curated", blocked), false);
  assert.equal(readDraft(source, blocked), null);
});

test("whole-scene export copies runtime media, replays recipe and leaves source intact", async () => {
  await mkdir(workspace, { recursive: true });
  const task = await mkdtemp(path.join(workspace, "organizer-smoke-"));
  const sourceRoot = path.join(task, "source");
  await mkdir(path.join(sourceRoot, "media"), { recursive: true });
  const audio = (id) => ({ id, uri: `media/${id}.bin`, status: "available" });
  const page = (id, order, role) => ({ id, order, text: { speaker: "", body: "Synthetic test page" },
    visual: { assetId: null, status: "unresolved", ...(role ? { role } : {}) }, audioEvents: [], choices: [], next: null });
  const intro = page("intro", 0, "background");
  const cg = page("cg", 1, "event-cg");
  intro.next = { targetPageId: "cg", status: "resolved" };
  cg.visual = { role: "event-cg", assetId: "still", status: "available" };
  cg.next = { targetSceneId: "ordinary", targetPageId: "only", status: "resolved",
    audioEvents: [{ action: "play", bus: "sfx", assetId: "end-sound" }] };
  cg.seekAudioState = { bgmAssetId: "music" };
  const pkg = { schemaVersion: "1.1.0", project: { id: "organizer-synthetic", title: "合成整理示例" },
    assets: { visuals: [{ id: "still", uri: "media/still.bin", status: "available" }],
      audio: [audio("end-sound"), audio("music"), audio("unused")] },
    scenes: [{ id: "cg", title: "含 CG 场景", pages: [intro, cg] },
      { id: "ordinary", title: "普通背景场景", pages: [page("only", 0, "background")] },
      { id: "unknown", title: "待核对场景", pages: [page("only", 0)] }] };
  const manifest = JSON.stringify(pkg);
  await writeFile(path.join(sourceRoot, "package.json"), manifest);
  for (const asset of [...pkg.assets.visuals, ...pkg.assets.audio]) {
    await writeFile(path.join(sourceRoot, asset.uri), Buffer.from("synthetic payload: " + asset.id));
  }
  const output = path.join(task, "selected");
  const report = await exportPackage({ input: sourceRoot, output, mode: "cg-only" });
  assert.equal(report.selectedScenes, 1);
  assert.equal(report.selectedPages, 2); // The no-CG intro is still inside the selected scene.
  assert.equal(report.retainedMediaFiles, 3);
  assert.equal(report.severedTransitions.length, 1);
  const result = JSON.parse(await readFile(path.join(output, "package.json"), "utf8"));
  assert.doesNotThrow(() => normalizePackage(structuredClone(result)));
  assert.equal(result.scenes[0].pages[1].next.status, "unresolved");
  assert.deepEqual((await readdir(path.join(output, "media"))).sort(), ["end-sound.bin", "music.bin", "still.bin"]);
  assert.equal(await readFile(path.join(sourceRoot, "package.json"), "utf8"), manifest);
  const replay = await exportPackage({ input: sourceRoot, recipe: path.join(output, "selection.json"), dryRun: true });
  assert.equal(replay.selectedPages, 2);
  assert.equal(replay.retainedMediaFiles, 3);
  await assert.rejects(exportPackage({ input: sourceRoot, output, mode: "cg-only" }), /EEXIST/);
  await assert.rejects(exportPackage({ input: sourceRoot, output: path.join(sourceRoot, "nested"), mode: "cg-only" }), /嵌套|原数据包/);
  console.log(`Synthetic package for UI smoke: ${path.relative(fileURLToPath(new URL("../", import.meta.url)), path.join(sourceRoot, "package.json")).replaceAll("\\", "/")}`);
});

test("recipe rejects another source and paths cannot alias output metadata or parent files", () => {
  const source = { fingerprint: createHash("sha256").update("original").digest("hex"),
    package: { project: { id: "source" }, schemaVersion: "1.1.0", scenes: [{ id: "scene" }] } };
  const recipe = makeRecipe(source, ["scene"]);
  assert.deepEqual(readRecipe(recipe, source), ["scene"]);
  assert.throws(() => readRecipe(recipe, { ...source, fingerprint: "different" }), /版本/);
  assert.throws(() => makeRecipe(source, ["missing"]), /不存在/);
  assert.throws(() => filesToCopy({ assets: { visuals: [
    { id: "a", status: "available", uri: "media" }, { id: "b", status: "available", uri: "media/image.bin" }
  ], audio: [] } }, safeRelativePath), /冲突/);
});
