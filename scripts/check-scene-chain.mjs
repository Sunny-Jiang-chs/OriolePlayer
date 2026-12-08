#!/usr/bin/env node
// Development-only handoff check. Inputs are restricted to the two author/SDK samples.
import assert from "node:assert/strict";
import { File } from "node:buffer";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = fileURLToPath(new URL("../", import.meta.url));
const runFile = promisify(execFile);
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const parse = bytes => JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, ""));
const cases = [
  { name: "animation", sample: "animation-demo", ids: ["animation"], pages: 6, files: 12, visuals: ["wanko", "background"], audio: [] },
  { name: "video", sample: "animation-demo", ids: ["video"], pages: 4, files: 1, visuals: ["video"], audio: [] },
  { name: "legacy", sample: "example", ids: ["platform", "waiting"], pages: 3, files: 4, visuals: ["station-day", "station-evening"], audio: ["quiet-platform", "arrival"] }
];
const report = {
  format: "cgscene-chain-check", version: 1, status: "running", startedAt: new Date().toISOString(),
  output: null, checks: [], cases: [], sources: [], schema: { status: "not-run" },
  notVerified: ["Browser rendering and audio scheduling", "Android directory/ZIP import", "ZIP export",
    "1.1-specific flow", "Voice, auxiliary loops, seekAudioState and transition audio: absent from these samples"]
};
const snapshots = [];
const errorMessage = error => error.code === "ERR_ASSERTION" ? (error.generatedMessage ? "Assertion failed" : error.message.split("\n")[0]) : error.message;

async function check(name, action) {
  try {
    const value = await action();
    report.checks.push({ name, status: "passed" });
    return value;
  } catch (error) {
    report.checks.push({ name, status: "failed", error: errorMessage(error) });
    throw error;
  }
}

function options() {
  const args = process.argv.slice(2), result = { python: process.env.PYTHON || "python", requireSchema: false };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--require-schema") result.requireSchema = true;
    else if (args[i] === "--require-animation") result.requireAnimation = true;
    else if (args[i] === "--help") result.help = true;
    else if (args[i] === "--python" && args[i + 1] && !args[i + 1].startsWith("--")) result.python = args[++i];
    else throw new Error(`Unknown or incomplete argument: ${args[i]}`);
  }
  return result;
}

// Resolve before opening a file: no asset or sample junction may redirect into other datasets.
async function containedFile(base, relative) {
  const candidate = path.join(base, relative);
  const resolved = await realpath(candidate);
  const rel = path.relative(base, resolved);
  if (!rel || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`File leaves the allowed sample/output directory: ${relative}`);
  }
  return resolved;
}

async function listFiles(directory, prefix = "") {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    assert.ok(!entry.isSymbolicLink(), "Export must not contain symbolic links");
    const relative = prefix + entry.name;
    if (entry.isDirectory()) files.push(...await listFiles(path.join(directory, entry.name), `${relative}/`));
    else files.push(relative);
  }
  return files.sort();
}

// The loader adds indexes and visual defaults; every original field must survive.
function assertPreserved(expected, actual) {
  if (expected && typeof expected === "object") {
    assert.ok(actual && typeof actual === "object", "Loader dropped a data object");
    if (Array.isArray(expected)) {
      assert.ok(Array.isArray(actual), "Loader changed an array");
      assert.equal(actual.length, expected.length, "Loader changed an array length");
    }
    for (const key of Object.keys(expected)) {
      assert.ok(Object.hasOwn(actual, key), `Loader dropped field: ${key}`);
      assertPreserved(expected[key], actual[key]);
    }
  } else assert.deepEqual(actual, expected, "Loader changed a retained field");
}

async function schemaCheck(settings) {
  const script = `import json, sys
try:
    import jsonschema
except ModuleNotFoundError as error:
    if error.name != "jsonschema": raise
    print(json.dumps({"status": "skipped", "reason": "Python jsonschema is not installed"}))
    sys.exit(0)
request = json.load(sys.stdin)
with open(request["schema"], encoding="utf-8-sig") as stream: schema = json.load(stream)
validator_type = jsonschema.validators.validator_for(schema)
validator_type.check_schema(schema)
validator = validator_type(schema)
results = []
for item in request["manifests"]:
    with open(item["path"], encoding="utf-8-sig") as stream: data = json.load(stream)
    errors = [{"path": list(e.absolute_path), "validator": e.validator} for e in validator.iter_errors(data)]
    results.append({"name": item["name"], "status": "failed" if errors else "passed", "errors": errors})
print(json.dumps({"status": "failed" if any(r["errors"] for r in results) else "passed", "manifests": results}))
`;
  const request = {
    schema: path.join(root, "schema/cgscene-package.schema.json"),
    manifests: [...snapshots.map(s => ({ name: `source:${s.name}`, path: s.manifest })),
      ...report.cases.map(c => ({ name: c.name, path: path.join(c.output, "package.json") }))]
  };
  let result;
  try {
    // execFile has no shell; Python -B avoids bytecode writes in the workspace.
    const pending = runFile(settings.python, ["-B", "-c", script], { cwd: root, timeout: 20000, maxBuffer: 1024 * 1024, windowsHide: true });
    pending.child.stdin.end(JSON.stringify(request));
    result = JSON.parse((await pending).stdout);
  } catch (error) {
    if (error.code !== "ENOENT") {
      report.schema = { status: "failed", reason: "Schema validator could not complete", error: errorMessage(error) };
      throw error;
    }
    result = { status: "skipped", reason: `Python executable not found: ${settings.python}` };
  }
  report.schema = { ...result, python: settings.python, schema: request.schema };
  if (result.status === "skipped") {
    report.checks.push({ name: "json-schema", status: "skipped", reason: result.reason });
    if (settings.requireSchema) await check("required-schema-available", () => { throw new Error(`Schema validation required: ${result.reason}`); });
  } else await check("json-schema", () => assert.equal(result.status, "passed", "Schema validation failed; see schema.manifests"));
}

async function run(settings) {
  assert.ok(Number(process.versions.node.split(".")[0]) >= 20, "Node.js 20+ is required");
  const tmp = path.join(root, "tmp");
  await mkdir(tmp, { recursive: true });
  assert.equal(path.relative(tmp, await realpath(tmp)), "", "tmp must not redirect outside the project");
  report.output = await mkdtemp(path.join(tmp, "scene-chain-"));
  const { exportPackage, makeRecipe, safeRelativePath, loadDirectoryPackage, dependencyUri } = await check("load-real-entrypoints", async () => ({
    ...await import("../organizer/cli.mjs"), ...await import("../organizer/recipe.js"),
    ...await import("../format/package-utils.js"),
    ...await import("../player/package-loader.js"),
    ...await import("../format/visual-state.js")
  }));

  const samples = [["example", "1.0.0", "author-example", ["platform", "crossing", "waiting"], 4]];
  const animationRoot = path.join(root, "datasets", "animation-demo");
  try {
    await realpath(animationRoot);
    samples.push(["animation-demo", "1.2.0", "animation-demo", ["animation", "video"], 10]);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    const reason = "Generate the optional SDK sample with npm run demo:animation to check video and Live2D.";
    if (settings.requireAnimation) throw new Error(reason);
    report.checks.push({ name: "sample:animation-demo", status: "skipped", reason });
  }
  for (const [name, version, id, sceneIds, count] of samples) await check(`sample:${name}`, async () => {
    const input = path.join(root, "datasets", name);
    assert.equal(path.relative(input, await realpath(input)), "", "Sample directory must not be redirected");
    const manifest = await containedFile(input, "package.json");
    const bytes = await readFile(manifest), pkg = parse(bytes);
    assert.equal(pkg.schemaVersion, version, "Sample schema changed; review the fixture before updating expectations");
    assert.equal(pkg.project.id, id, "Unexpected sample identity");
    assert.deepEqual(pkg.scenes.map(s => s.id), sceneIds, "Sample scenes changed");
    assert.equal(pkg.scenes.reduce((n, s) => n + s.pages.length, 0), count, "Sample page count changed");
    // Check all declared input paths before the exporter can read/copy them.
    for (const asset of [...pkg.assets.visuals, ...pkg.assets.audio]) {
      assert.equal(asset.status, "available", "Sample asset status changed");
      for (const uri of [asset.uri, ...(asset.dependencies || [])]) await containedFile(input, safeRelativePath(uri));
    }
    snapshots.push({ name, input, manifest, bytes, pkg });
    report.sources.push({ name, manifest, sha256: digest(bytes) });
  });

  for (const spec of cases.filter(item => snapshots.some(sample => sample.name === item.sample))) {
    const source = snapshots.find(s => s.name === spec.sample);
    const output = path.join(report.output, spec.name), recipePath = path.join(report.output, `${spec.name}.selection.json`);
    const item = { name: spec.name, status: "running", output };
    report.cases.push(item);
    const recipe = makeRecipe({ package: source.pkg, fingerprint: digest(source.bytes) }, spec.ids);
    await writeFile(recipePath, JSON.stringify(recipe, null, 2) + "\n", { flag: "wx" });
    const exported = await check(`${spec.name}:export`, () => exportPackage({ input: source.input, output, recipe: recipePath }));
    const manifestBytes = await readFile(path.join(output, "package.json")), pkg = parse(manifestBytes);
    const expectedAssets = {
      visuals: source.pkg.assets.visuals.filter(a => spec.visuals.includes(a.id)),
      audio: source.pkg.assets.audio.filter(a => spec.audio.includes(a.id))
    };
    // Independent source-derived file list; do not verify filesToCopy against itself.
    const uris = [...new Set([...expectedAssets.visuals, ...expectedAssets.audio].flatMap(a => [a.uri, ...(a.dependencies || [])]))];
    await check(`${spec.name}:whole-scenes-and-navigation`, () => {
      assert.equal(pkg.schemaVersion, source.pkg.schemaVersion, "Format version must remain unchanged");
      assert.deepEqual(pkg.assets, expectedAssets, "Retained asset records differ");
      const expectedScenes = structuredClone(source.pkg.scenes.filter(s => spec.ids.includes(s.id)));
      if (spec.name === "legacy") {
        const severed = expectedScenes[0].pages[1].choices[0];
        assert.equal(severed.targetSceneId, "crossing", "Legacy sample branch changed");
        Object.assign(severed, { targetSceneId: null, targetPageId: null, status: "unresolved", enabled: false });
        assert.deepEqual(exported.severedTransitions, [{ sceneId: "platform", pageId: "platform-02", position: "choices[0]",
          targetSceneId: "crossing", targetPageId: "crossing-01", previousStatus: null, reason: "excluded-scene" }], "Severed branch report differs");
      } else assert.deepEqual(exported.severedTransitions, [], "Dynamic sample must retain its internal connections");
      assert.deepEqual(pkg.scenes, expectedScenes, "Retained pages, text, audio, dynamic snapshots or navigation changed");
      assert.equal(exported.complete, true, "Export did not complete");
      assert.equal(exported.selectedScenes, spec.ids.length, "Unexpected scene count");
      assert.equal(exported.selectedPages, spec.pages, "Unexpected page count");
      assert.equal(exported.retainedMediaFiles, spec.files, "Unexpected copied file count");
      assert.equal(uris.length, spec.files, "Sample media closure changed");
    });
    await check(`${spec.name}:metadata-and-file-list`, async () => {
      assert.deepEqual(parse(await readFile(path.join(output, "selection.json"))), recipe, "Exported recipe differs");
      const saved = parse(await readFile(path.join(output, "selection-report.json")));
      assert.equal(saved.complete, true, "Saved export report is incomplete");
      assert.equal(saved.sourceManifestSha256, digest(source.bytes), "Source fingerprint differs");
      assert.deepEqual(saved.severedTransitions, exported.severedTransitions, "Saved navigation report differs");
      assert.deepEqual(await listFiles(output), ["package.json", "selection.json", "selection-report.json", ...uris.map(safeRelativePath)].sort(), "Export file list differs");
    });
    const files = [], hashes = new Map();
    await check(`${spec.name}:copied-bytes`, async () => {
      for (const uri of ["package.json", ...uris]) {
        const relative = uri === "package.json" ? uri : safeRelativePath(uri);
        const bytes = await readFile(await containedFile(output, relative));
        if (uri !== "package.json") {
          const original = await readFile(await containedFile(source.input, relative));
          assert.equal(digest(bytes), digest(original), `Copied bytes differ: ${relative}`);
          hashes.set(uri, digest(original));
        }
        const file = new File([bytes], path.basename(relative));
        Object.defineProperty(file, "webkitRelativePath", { value: `${spec.name}/${relative}` });
        files.push(file);
      }
    });
    await check(`${spec.name}:player-directory-loader`, async () => {
      const loaded = await loadDirectoryPackage(files);
      try {
        assert.equal(loaded.data.schemaVersion, source.pkg.schemaVersion, "Loader changed format version");
        assert.deepEqual(loaded.data.scenes.map(s => s.id), spec.ids, "Loader scene order differs");
        assert.equal(loaded.data.scenes.reduce((n, s) => n + s.pages.length, 0), spec.pages, "Loader page count differs");
        assertPreserved(pkg.scenes, loaded.data.scenes);
        assertPreserved(pkg.assets, loaded.data.assets);
        if (spec.name === "legacy") for (const scene of loaded.data.scenes) for (const page of scene.pages) {
          assert.ok(!Object.hasOwn(page, "next"), "Loader added explicit flow to legacy pages");
        }
        for (const uri of uris) {
          const response = await fetch(loaded.resolve(uri));
          assert.ok(response.ok, `Loader cannot read: ${uri}`);
          assert.equal(digest(Buffer.from(await response.arrayBuffer())), hashes.get(uri), `Loader returned different bytes: ${uri}`);
        }
        if (spec.name === "animation") {
          const model = loaded.data.assets.visualById.get("wanko");
          assert.equal(model.dependencies.length, 10, "SDK model dependency set changed");
          const setting = await (await fetch(loaded.resolve(model.uri))).json();
          const refs = setting.FileReferences;
          const paths = [refs.Moc, ...refs.Textures, refs.Physics, refs.Pose, refs.DisplayInfo,
            ...(refs.Expressions || []).map(e => e.File), ...Object.values(refs.Motions || {}).flat().map(m => m.File)].filter(Boolean);
          for (const relative of paths) assert.ok(hashes.has(dependencyUri(model, relative)), "model3 reference absent from exported dependency closure");
          for (const page of loaded.data.scenes[0].pages) for (const layer of page.visualState.layers) {
            for (const key of ["motion", "expression"]) if (layer.playback[key]) assert.ok(hashes.has(layer.playback[key]), "Page playback file absent from exported dependency closure");
          }
        }
      } finally { loaded.dispose(); }
    });
    await check(`${spec.name}:recipe-replay-and-overwrite-refusal`, async () => {
      const replay = await exportPackage({ input: source.input, recipe: path.join(output, "selection.json"), dryRun: true });
      assert.equal(replay.selectedPages, spec.pages, "Recipe replay page count differs");
      assert.equal(replay.retainedMediaFiles, spec.files, "Recipe replay resource count differs");
      await assert.rejects(exportPackage({ input: source.input, output, recipe: recipePath }), { code: "EEXIST" });
      assert.equal(digest(await readFile(path.join(output, "package.json"))), digest(manifestBytes), "Overwrite attempt changed output");
    });
    if (spec.name === "animation") await check("animation:missing-directory-dependency-rejected", async () => {
      const uri = expectedAssets.visuals[0].dependencies.find(u => u.endsWith(".png"));
      assert.ok(uri, "SDK texture dependency missing from fixture");
      const missing = await loadDirectoryPackage(files.filter(f => f.webkitRelativePath !== `${spec.name}/${safeRelativePath(uri)}`));
      try { assert.throws(() => missing.resolve(uri), /数据包缺少文件/); }
      finally { missing.dispose(); }
    });
    Object.assign(item, { status: "passed", schemaVersion: pkg.schemaVersion, scenes: spec.ids.length, pages: spec.pages,
      mediaFiles: uris.length, modelDependencies: spec.name === "animation" ? 10 : 0, severedTransitions: exported.severedTransitions.length });
  }
  await schemaCheck(settings);
}

let settings;
try {
  settings = options();
  if (settings.help) {
    console.log("node scripts/check-scene-chain.mjs [--python <executable>] [--require-schema] [--require-animation]\nUses the bundled datasets/example and, when available, the local datasets/animation-demo. Writes a unique project tmp/scene-chain-* directory.\nDefault: missing Python/jsonschema is reported as skipped. --require-schema makes it a failure.");
  } else await run(settings);
} catch (error) {
  report.status = "failed";
  report.error = errorMessage(error);
  for (const item of report.cases) if (item.status === "running") item.status = "failed";
}
if (!settings?.help) {
  for (const source of snapshots) {
    try { await check(`source-unchanged:${source.name}`, async () => assert.equal(digest(await readFile(source.manifest)), digest(source.bytes), "Source manifest changed during the check")); }
    catch (error) { report.status = "failed"; report.error ||= errorMessage(error); }
  }
  if (report.status !== "failed") report.status = report.checks.some(check => check.status === "skipped") ? "passed-with-skips" : "passed";
  report.finishedAt = new Date().toISOString();
  report.summary = Object.fromEntries(["passed", "failed", "skipped"].map(status => [status, report.checks.filter(c => c.status === status).length]));
  if (report.output) {
    report.resultFile = path.join(report.output, "result.json");
    try { await writeFile(report.resultFile, JSON.stringify(report, null, 2) + "\n", { flag: "wx" }); }
    catch (error) { report.status = "failed"; report.error = `Cannot save result: ${errorMessage(error)}`; }
  }
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.status === "failed" ? 1 : 0;
}
