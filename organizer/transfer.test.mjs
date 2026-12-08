import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as turn } from "node:timers/promises";
import { directoryAccess, forEachConcurrent } from "./transfer.js";
import { openSource, openUrlSource, exportSelection } from "./io.js";
import { buildSelection } from "./core.js";
import { exportZipSelection } from "./zip-export.js";
import { ZipReader, BlobReader, TextWriter, ZipWriter, BlobWriter } from "./vendor/zipjs/zip.js";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

test("bounded copying processes every entry once without unbounded I/O", async () => {
  let active = 0, peak = 0;
  const completed = [];
  await forEachConcurrent(Array.from({ length: 31 }, (_, i) => i), 4, async (item) => {
    active++; peak = Math.max(peak, active);
    await turn();
    completed.push(item);
    active--;
  });
  assert.equal(peak, 4);
  assert.equal(active, 0);
  assert.deepEqual(completed.sort((a, b) => a - b), Array.from({ length: 31 }, (_, i) => i));
});

test("failure stops scheduling, aborts and drains in-flight work before returning", async () => {
  const error = new Error("disk write failed");
  const started = [];
  let active = 0;
  await assert.rejects(forEachConcurrent([0, 1, 2, 3, 4, 5], 3, async (item, _index, signal) => {
    started.push(item); active++;
    try {
      await turn();
      if (item === 0) throw error;
      await turn();
      assert.equal(signal.aborted, true);
      signal.throwIfAborted();
    } finally { active--; }
  }), (cause) => cause === error);
  assert.deepEqual(started, [0, 1, 2]);
  assert.equal(active, 0);
});

test("user cancellation drains running tasks and preserves AbortError", async () => {
  const controller = new AbortController();
  const started = [];
  await assert.rejects(forEachConcurrent([0, 1, 2, 3], 2, async (item, _index, signal) => {
    started.push(item);
    await turn();
    if (item === 0) controller.abort();
    signal.throwIfAborted();
  }, { signal: controller.signal }), { name: "AbortError" });
  assert.deepEqual(started, [0, 1]);
});

test("concurrent directory access shares lookups but requests fresh file handles", async () => {
  let directoryCalls = 0, fileCalls = 0;
  const handle = {
    async getDirectoryHandle() { directoryCalls++; await turn(); return handle; },
    async getFileHandle(name) { fileCalls++; return { name }; },
  };
  const access = directoryAccess(handle);
  await Promise.all(Array.from({ length: 20 }, (_, i) => access.fileHandle(`media/audio/${i}.bin`)));
  assert.equal(directoryCalls, 2);
  assert.equal(fileCalls, 20);
  await access.fileHandle("media/audio/0.bin");
  assert.equal(directoryCalls, 2);
  assert.equal(fileCalls, 21);
});

// Synthetic File System Access handles; no game media or browser permissions needed.
class MemoryDirectory {
  directories = new Map();
  files = new Map();
  constructor(storage, prefix = "") { this.storage = storage; this.prefix = prefix; }
  async getDirectoryHandle(name, { create = false } = {}) {
    if (this.files.has(name)) throw new DOMException("file exists", "TypeMismatchError");
    if (!this.directories.has(name)) {
      if (!create) throw new DOMException("not found", "NotFoundError");
      this.directories.set(name, new MemoryDirectory(this.storage, this.prefix + name + "/"));
    }
    return this.directories.get(name);
  }
  async *keys() { yield* this.directories.keys(); yield* this.files.keys(); }
  async getFileHandle(name, { create = false } = {}) {
    if (this.directories.has(name)) throw new DOMException("directory exists", "TypeMismatchError");
    if (!this.files.has(name) && !create) throw new DOMException("not found", "NotFoundError");
    this.files.set(name, true);
    const path = this.prefix + name;
    const storage = this.storage;
    return { async getFile() { return storage.writes.get(path) || new Blob(); }, async createWritable() {
      const chunks = [];
      const stream = new WritableStream({
        async write(value) {
          await turn();
          if (storage.failPath === path) throw new Error("synthetic disk failure");
          chunks.push(value);
        },
        close() { storage.writes.set(path, new Blob(chunks)); },
      });
      stream.write = async (value) => {
        const writer = stream.getWriter();
        try { await writer.write(value); } finally { writer.releaseLock(); }
      };
      stream.close = async () => {
        const writer = stream.getWriter();
        try { await writer.close(); } finally { writer.releaseLock(); }
      };
      return stream;
    } };
  }
}

function syntheticSource() {
  const audio = Array.from({ length: 9 }, (_, i) => ({ id: `a${i}`, status: "available", uri: `media/a${i}.bin` }));
  const pkg = { schemaVersion: "1.1.0", project: { id: "test", title: "test" },
    assets: { visuals: [], audio }, scenes: [{ id: "keep", pages: [{ id: "p", order: 0,
      text: { speaker: "", body: "fixture" }, visual: { role: "background", status: "unresolved", assetId: null },
      audioEvents: audio.map((asset) => ({ action: "play", bus: "sfx", assetId: asset.id })),
      choices: [], next: null }] }] };
  const reads = new Map();
  const source = { package: pkg, fingerprint: "synthetic", async readFile(uri) {
    reads.set(uri, (reads.get(uri) || 0) + 1);
    await turn();
    return new File([`synthetic:${uri}`], uri, { lastModified: 1234 });
  } };
  return { source, reads, result: buildSelection(pkg, ["keep"]) };
}

test("browser export copies deduplicated bytes, writes manifest last and reports final counts", async (t) => {
  const storage = { writes: new Map() };
  const parent = new MemoryDirectory(storage);
  mockWindow(t, parent);
  const { source, reads, result } = syntheticSource();
  result.package.assets.audio.push({ ...result.package.assets.audio[0], id: "duplicate-path" });
  const progress = [];
  const exported = await exportSelection(source, result, { name: "selected", onProgress: (item) => progress.push(item) });
  assert.equal(exported.files, 9);
  assert.equal(reads.size, 9);
  assert.ok([...reads.values()].every((count) => count === 2));
  for (const asset of source.package.assets.audio) {
    assert.equal(await storage.writes.get(`selected/${asset.uri}`).text(), `synthetic:${asset.uri}`);
  }
  assert.equal([...storage.writes.keys()].at(-1), "selected/package.json");
  assert.equal(JSON.parse(await storage.writes.get("selected/selection-report.json").text()).complete, true);
  const finalCopy = progress.filter((item) => item.phase === "copy").at(-1);
  assert.equal(finalCopy.files, 9);
  assert.equal(finalCopy.bytes, exported.bytes);
  assert.equal(finalCopy.bytes, finalCopy.totalBytes);
  assert.equal(progress.filter((item) => item.phase === "preflight").at(-1).files, 9);
});

test("ZIP export preserves whole scenes, UTF-8 model dependencies and audio with a root manifest", async (t) => {
  const storage = { writes: new Map() }, parent = new MemoryDirectory(storage);
  mockWindow(t, parent);
  const { source } = syntheticSource();
  source.package.schemaVersion = '1.2.0';
  source.package.assets.visuals = [{ id: 'model', kind: 'live2d', status: 'available', uri: 'model/main.model3.json',
    dependencies: ['model/main.moc3', 'model/配件.bin'] }];
  source.package.scenes[0].pages[0].visualState = { layers: [{ id: 'main', role: 'event-cg', status: 'available', assetId: 'model' }] };
  source.package.scenes.push({ id: 'dropped', pages: [] });
  const exported = await exportZipSelection(source, buildSelection(source.package, ['keep']), { name: 'selected' });
  assert.equal(exported.fileName, 'selected.cgscene.zip');
  assert.equal(exported.files, 12);
  const blob = storage.writes.get(exported.fileName);
  const archive = new ZipReader(new BlobReader(blob), { useWebWorkers: false });
  try {
    const entries = await archive.getEntries();
    assert.equal(entries.length, 15);
    assert.equal(entries.at(-1).filename, 'package.json');
    assert.ok(entries.every((entry) => entry.compressionMethod === 8)); // Android's sequential inflater.
    const read = async (name) => entries.find((entry) => entry.filename === name).getData(new TextWriter(), { checkSignature: true });
    const manifest = JSON.parse(await read('package.json'));
    assert.deepEqual(manifest.scenes, source.package.scenes.slice(0, 1));
    assert.deepEqual(JSON.parse(await read('selection.json')).selectedSceneIds, ['keep']);
    assert.equal(JSON.parse(await read('selection-report.json')).complete, true);
    for (const entry of entries.filter((entry) => entry.filename.includes('/'))) {
      assert.equal(await read(entry.filename), `synthetic:${entry.filename}`);
    }
  } finally { await archive.close(); }
  await assert.rejects(exportZipSelection(source, buildSelection(source.package, ['keep']), { name: 'selected' }), /已经存在/);
  assert.equal(storage.writes.get(exported.fileName), blob);
  const tmp = fileURLToPath(new URL('../tmp/', import.meta.url));
  await mkdir(tmp, { recursive: true });
  const task = await mkdtemp(path.join(tmp, 'organizer-zip-'));
  await writeFile(path.join(task, exported.fileName), new Uint8Array(await blob.arrayBuffer()));
  // A small forced-ZIP64 fixture exercises the same decoder without creating GBs.
  const zip64 = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  await zip64.add('package.json', new BlobReader(new Blob(['{"fixture":true}'])));
  await writeFile(path.join(task, 'zip64.zip'), new Uint8Array(await (await zip64.close(undefined, { zip64: true })).arrayBuffer()));
  console.log(`Synthetic ZIP fixtures: ${task}`);
});

test("ZIP cancellation and a write failure never commit an archive", async (t) => {
  const storage = { writes: new Map() }, parent = new MemoryDirectory(storage);
  mockWindow(t, parent);
  const { source, result } = syntheticSource();
  const controller = new AbortController();
  await assert.rejects(exportZipSelection(source, result, { name: 'cancelled', signal: controller.signal,
    onProgress: (progress) => { if (progress.phase === 'copy' && progress.bytes > 0) controller.abort(); },
  }), { name: 'AbortError' });
  assert.equal(storage.writes.has('cancelled.cgscene.zip'), false);
  storage.failPath = 'failure.cgscene.zip';
  await assert.rejects(exportZipSelection(source, result, { name: 'failure' }), /synthetic disk failure/);
  assert.equal(storage.writes.has('failure.cgscene.zip'), false);
});

test("ZIP supports HTTP source and rejects missing files and Android size overflow before creating a ZIP", async (t) => {
  localHttpFixture(t);
  const storage = { writes: new Map() }, parent = new MemoryDirectory(storage);
  mockWindow(t, parent);
  const source = await openUrlSource('/datasets/test/package.json');
  const result = buildSelection(source.package, ['keep']);
  await exportZipSelection(source, result, { name: 'http.zip' });
  assert.ok(storage.writes.has('http.zip'));
  source.statFile = async () => { throw new Error('missing synthetic dependency'); };
  await assert.rejects(exportZipSelection(source, result, { name: 'missing' }), /missing synthetic dependency/);
  assert.equal(parent.files.has('missing.cgscene.zip'), false);
  source.statFile = async () => ({ size: 17 * 1024 ** 3 });
  await assert.rejects(exportZipSelection(source, result, { name: 'oversize' }), /16 GB/);
  assert.equal(parent.files.has('oversize.cgscene.zip'), false);
  source.statFile = async (uri) => ({ size: uri.endsWith('a0.bin') ? 4_000_000_001 : 1 });
  await assert.rejects(exportZipSelection(source, result, { name: 'huge-entry' }), /单个文件/);
  assert.equal(parent.files.has('huge-entry.cgscene.zip'), false);
});

function mockWindow(t, parent) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { showDirectoryPicker: async () => parent } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else delete globalThis.window;
  });
}

function mockGlobal(t, key, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, value });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, key, previous);
    else delete globalThis[key];
  });
}

function localHttpFixture(t, override = () => null) {
  const { source: original } = syntheticSource();
  original.package.scenes.push({ id: "excluded", pages: [] });
  const requests = [];
  mockGlobal(t, "location", { href: "http://127.0.0.1:8780/organizer/index.html", origin: "http://127.0.0.1:8780" });
  mockGlobal(t, "fetch", async (url, options) => {
    options.signal?.throwIfAborted();
    const uri = new URL(url).pathname.slice("/datasets/test/".length);
    requests.push({ uri, ...options });
    const replacement = await override(uri, options, requests);
    if (replacement) return replacement;
    if (uri === "package.json") return new Response(JSON.stringify(original.package));
    const payload = `synthetic:${uri}`;
    return new Response(options.method === "HEAD" ? null : payload, { headers: {
      "Content-Length": String(new Blob([payload]).size), "ETag": '"fixture-v1"',
    } });
  });
  return { requests, original };
}

test("HTTP export asks only for the destination and fetches each retained media payload once", async (t) => {
  const { requests } = localHttpFixture(t);
  const storage = { writes: new Map() };
  const parent = new MemoryDirectory(storage);
  const pickers = [];
  mockGlobal(t, "window", { showDirectoryPicker: async (options) => { pickers.push(options); return parent; } });
  const source = await openUrlSource("/datasets/test/package.json");
  const result = buildSelection(source.package, ["keep"]);
  await exportSelection(source, result, { name: "selected" });
  assert.deepEqual(pickers, [{ id: "cgscene-export", mode: "readwrite" }]);
  const exported = JSON.parse(await storage.writes.get("selected/package.json").text());
  assert.deepEqual(exported.scenes.map((scene) => scene.id), ["keep"]);
  assert.deepEqual(source.package.scenes.map((scene) => scene.id), ["keep", "excluded"]);
  assert.equal(requests.filter((item) => item.uri.startsWith("media/") && item.method === "HEAD").length, 9);
  assert.equal(requests.filter((item) => item.uri.startsWith("media/") && item.method === "GET").length, 9);
  assert.ok(requests.every((item) => item.cache === "no-store" && item.redirect === "error"));
  assert.equal([...storage.writes.keys()].at(-1), "selected/package.json");
  assert.deepEqual(JSON.parse(await storage.writes.get("selected/selection.json").text()).selectedSceneIds, ["keep"]);
});

test("HTTP preflight failure preserves the selection and creates no output directory", async (t) => {
  localHttpFixture(t, (uri) => uri.endsWith("a1.bin") ? new Response(null, { status: 404 }) : null);
  const parent = new MemoryDirectory({ writes: new Map() });
  mockWindow(t, parent);
  const source = await openUrlSource("/datasets/test/package.json");
  const result = buildSelection(source.package, ["keep"]);
  await assert.rejects(exportSelection(source, result, { name: "missing" }), /来源文件.*404/);
  assert.equal(parent.directories.size, 0);
  assert.deepEqual(result.package.scenes.map((scene) => scene.id), ["keep"]);
});

test("HTTP source changed during copying never publishes an old manifest", async (t) => {
  const { original } = localHttpFixture(t);
  const storage = { writes: new Map() };
  mockWindow(t, new MemoryDirectory(storage));
  const source = await openUrlSource("/datasets/test/package.json");
  await assert.rejects(exportSelection(source, buildSelection(source.package, ["keep"]), {
    name: "changed", onProgress: (progress) => {
      if (progress.phase === "copy") original.package.project.title = "changed fixture";
    },
  }), /package.json 已发生变化/);
  assert.equal(storage.writes.has("changed/package.json"), false);
  assert.equal(JSON.parse(await storage.writes.get("changed/selection-report.json").text()).complete, false);
});

test("HTTP export cancels in-flight fetches and rejects changed media validators", async (t) => {
  let cancelFetch = false, changeMedia = false;
  const controller = new AbortController();
  localHttpFixture(t, (uri, options) => {
    if (options.method !== "GET" || !uri.startsWith("media/")) return null;
    if (cancelFetch) {
      assert.ok(options.signal);
      controller.abort();
      options.signal.throwIfAborted();
    }
    if (changeMedia) return new Response(`synthetic:${uri}`, { headers: { ETag: '"fixture-v2"' } });
    return null;
  });
  const storage = { writes: new Map() };
  mockWindow(t, new MemoryDirectory(storage));
  const source = await openUrlSource("/datasets/test/package.json");
  const result = buildSelection(source.package, ["keep"]);
  cancelFetch = true;
  await assert.rejects(exportSelection(source, result, { name: "cancelled", signal: controller.signal }), { name: "AbortError" });
  assert.equal(storage.writes.has("cancelled/package.json"), false);
  cancelFetch = false; changeMedia = true;
  await assert.rejects(exportSelection(source, result, { name: "changed" }), /源文件发生变化/);
  assert.equal(storage.writes.has("changed/package.json"), false);
});

test("HTTP preflight falls back when HEAD is unsupported or has no decoded length", async (t) => {
  localHttpFixture(t, (uri, options) => options.method === "HEAD"
    ? new Response(null, { status: uri.endsWith("a0.bin") ? 405 : 200 }) : null);
  const storage = { writes: new Map() };
  mockWindow(t, new MemoryDirectory(storage));
  const source = await openUrlSource("/datasets/test/package.json");
  const exported = await exportSelection(source, buildSelection(source.package, ["keep"]), { name: "fallback" });
  assert.equal(exported.files, 9);
});

test("source picker distinguishes a missing manifest from denied read permission", async (t) => {
  let reason = "NotFoundError";
  mockWindow(t, { async getFileHandle() { throw new DOMException("fixture error", reason); } });
  await assert.rejects(openSource(), /打开来源数据包失败.*没有 package.json/);
  reason = "NotAllowedError";
  await assert.rejects(openSource(), (error) => /读取权限/.test(error.message) && !/没有 package.json/.test(error.message));
});

test("browser write failure leaves incomplete report and never publishes the package", async (t) => {
  const storage = { writes: new Map(), failPath: "selected/media/a1.bin" };
  mockWindow(t, new MemoryDirectory(storage));
  const { source, result } = syntheticSource();
  await assert.rejects(exportSelection(source, result, { name: "selected" }), /synthetic disk failure/);
  assert.equal(storage.writes.has("selected/package.json"), false);
  assert.equal(JSON.parse(await storage.writes.get("selected/selection-report.json").text()).complete, false);
  const count = storage.writes.size;
  await turn();
  assert.equal(storage.writes.size, count); // No background workers remain after rejection.
});

test("browser cancellation stops copying and source changes still reject export", async (t) => {
  const storage = { writes: new Map() };
  mockWindow(t, new MemoryDirectory(storage));
  const { source, result } = syntheticSource();
  const controller = new AbortController();
  await assert.rejects(exportSelection(source, result, { name: "cancelled", signal: controller.signal,
    onProgress: (progress) => { if (progress.phase === "copy") controller.abort(); },
  }), { name: "AbortError" });
  assert.equal(storage.writes.has("cancelled/package.json"), false);

  const originalRead = source.readFile;
  let changed = false;
  source.readFile = async (uri) => {
    const file = await originalRead(uri);
    return changed ? new File(["changed"], uri, { lastModified: 9999 }) : file;
  };
  await assert.rejects(exportSelection(source, result, { name: "changed",
    onProgress: (progress) => { if (progress.phase === "copy") changed = true; },
  }), /源文件发生变化/);
  assert.equal(storage.writes.has("changed/package.json"), false);
});
