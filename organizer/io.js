import { safeRelativePath, validatePackage } from "./core.js";
import { makeRecipe, readRecipe, filesToCopy, exportMetadata } from "./recipe.js";
import { directoryAccess, forEachConcurrent, exportProgress, PREFLIGHT_CONCURRENCY, COPY_CONCURRENCY } from "./transfer.js";

function pickFiles(directory = false) {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.hidden = true;
    if (directory) { input.webkitdirectory = true; input.multiple = true; }
    else input.accept = ".json,application/json";
    const done = (files) => { input.remove(); resolve(files); };
    input.addEventListener("change", () => done([...input.files]), { once: true });
    input.addEventListener("cancel", () => done([]), { once: true });
    document.body.append(input);
    input.click();
  });
}

async function hashBytes(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function fingerprint(file) {
  const bytes = await file.arrayBuffer();
  return { fingerprint: await hashBytes(bytes),
    package: JSON.parse(new TextDecoder().decode(bytes).replace(/^\uFEFF/, "")) };
}

export async function openSource() {
  let source;
  if (typeof window.showDirectoryPicker === "function") {
    let handle;
    try { handle = await window.showDirectoryPicker({ id: "cgscene-source", mode: "read" }); }
    catch (error) {
      if (error.name === "AbortError") return null;
      throw error;
    }
    const access = directoryAccess(handle);
    let file;
    try { file = await (await access.fileHandle("package.json")).getFile(); }
    catch (error) {
      if (error.name === "NotFoundError") throw new Error("打开来源数据包失败：所选文件夹的根目录没有 package.json。请选择已提取的数据包目录；导出的保存位置稍后单独选择。");
      throw new Error(`无法读取来源目录中的 package.json：${error.message || error.name}。请检查文件与读取权限。`);
    }
    source = { ...await fingerprint(file), name: handle.name, handle,
      readFile: async (uri) => (await access.fileHandle(safeRelativePath(uri))).getFile(),
      dispose() { access.clear(); } };
  } else {
    const files = await pickFiles(true);
    if (!files.length) return null;
    const base = (files[0].webkitRelativePath || "").split("/")[0];
    const byPath = new Map(files.map((file) => [file.webkitRelativePath, file]));
    const manifest = byPath.get(base + "/package.json");
    if (!manifest) throw new Error("打开来源数据包失败：所选文件夹的根目录没有 package.json。请选择已提取的数据包目录；导出的保存位置稍后单独选择。");
    source = { ...await fingerprint(manifest), name: base,
      async readFile(uri) {
        const file = byPath.get(base + "/" + safeRelativePath(uri));
        if (!file) throw new Error(`数据包缺少文件：${uri}`);
        return file;
      }, dispose() { byPath.clear(); } };
  }
  const validation = validatePackage(source.package);
  if (!validation.valid) throw new Error("数据包结构无效：" + validation.errors.slice(0, 3).join("；"));
  return source;
}

// The same local service used for previews can also supply export bytes.
// Only the destination needs a filesystem picker; HEAD avoids reading every
// media payload twice, and the manifest fingerprint pins the selection.
export async function openUrlSource(value) {
  const url = new URL(value, location.href);
  if (url.origin !== location.origin || !["http:", "https:"].includes(url.protocol)) {
    throw new Error("整理器只接受当前本地网页服务中的数据包链接，请通过“打开数据包”选择其他目录。");
  }
  async function request(target, { method = "GET", signal } = {}) {
    try { return await fetch(target, { method, signal, redirect: "error", cache: "no-store" }); }
    catch (error) {
      if (signal?.aborted || error.name === "AbortError") throw error;
      throw new Error("无法读取本地数据包服务，请保持启动窗口运行后重试；当前筛选选择仍保留。", { cause: error });
    }
  }
  function mediaUrl(uri) {
    return new URL(safeRelativePath(uri).split("/").map(encodeURIComponent).join("/"), url);
  }
  function metadata(response) {
    const length = response.headers.get("Content-Length");
    const size = length === null ? null : Number(length);
    return { size: Number.isSafeInteger(size) && size >= 0 ? size : null,
      etag: response.headers.get("ETag"), httpModified: response.headers.get("Last-Modified") };
  }
  function requireOk(response, label) {
    if (!response.ok) throw new Error(`${label}不可用 (${response.status})。请检查本地服务与来源文件，当前筛选选择仍保留。`);
  }
  const response = await request(url);
  requireOk(response, "数据包清单");
  const manifest = await response.blob();
  const source = { ...await fingerprint(manifest), name: decodeURIComponent(url.pathname.split("/").at(-2) || "package"),
    async statFile(uri, { signal } = {}) {
      const response = await request(mediaUrl(uri), { method: "HEAD", signal });
      if (![405, 501].includes(response.status)) {
        requireOk(response, `来源文件 ${uri}`);
        const info = metadata(response);
        // Content-Length can describe the compressed wire payload instead.
        if (info.size !== null && !response.headers.get("Content-Encoding")) return info;
      }
      const file = await source.readFile(uri, { signal });
      return { size: file.size };
    },
    async readFile(uri, { signal, expected } = {}) {
      const media = await request(mediaUrl(uri), { signal });
      requireOk(media, `来源文件 ${uri}`);
      const actual = metadata(media);
      if (expected && ["etag", "httpModified"].some((key) => expected[key] && expected[key] !== actual[key])) {
        await media.body?.cancel();
        throw new Error(`导出期间源文件发生变化：${uri}`);
      }
      return media.blob();
    },
    async verifyUnchanged({ signal } = {}) {
      const response = await request(url, { signal });
      requireOk(response, "数据包清单");
      if (await hashBytes(await response.arrayBuffer()) !== source.fingerprint) {
        throw new Error("来源 package.json 已发生变化，无法沿用旧清单导出。请先保存筛选方案，再重新打开数据包核对。");
      }
      signal?.throwIfAborted();
    }, dispose() {} };
  const validation = validatePackage(source.package);
  if (!validation.valid) throw new Error("数据包结构无效：" + validation.errors.slice(0, 3).join("；"));
  return source;
}

export function saveRecipe(source, selectedSceneIds) {
  downloadJson(makeRecipe(source, selectedSceneIds), "selection.json");
}

export async function importRecipe(source) {
  const files = await pickFiles();
  return files.length ? readRecipe(JSON.parse(await files[0].text()), source) : null;
}

function downloadJson(value, name) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2) + "\n"], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function writeFile(access, name, content, signal) {
  signal?.throwIfAborted();
  const file = await access.fileHandle(name);
  signal?.throwIfAborted();
  const writable = await file.createWritable();
  try {
    if (content instanceof Blob) await content.stream().pipeTo(writable, { signal });
    else { await writable.write(content); signal?.throwIfAborted(); await writable.close(); }
  } catch (error) { try { await writable.abort(); } catch {} throw error; }
}

export function outputName(name) {
  const value = String(name || "").trim();
  if (!value || /[\\/:*?"<>|\x00-\x1f]/.test(value) || /[. ]$/.test(value) ||
      /^(\.{1,2}|con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value)) {
    throw new Error("请输入有效的输出名称。");
  }
  return value;
}

export async function pickExportParent(source, signal) {
  if (typeof window.showDirectoryPicker !== "function") {
    throw new Error("此浏览器不支持写入文件夹。请用桌面 Chrome / Edge 打开此页，或保存筛选方案后用 organizer/cli.mjs 导出。");
  }
  const parent = await window.showDirectoryPicker({ id: "cgscene-export", mode: "readwrite" });
  signal?.throwIfAborted();
  if (source.handle && await source.handle.resolve(parent) !== null) {
    throw new Error("请将新数据包放在原数据包之外，可选择原包的上一级目录。");
  }
  return parent;
}

export async function assertUnusedOutput(parent, name, kind = "directory") {
  try {
    await parent[kind === "file" ? "getFileHandle" : "getDirectoryHandle"](name);
  } catch (error) {
    if (error.name === "NotFoundError") return;
    if (error.name !== "TypeMismatchError") throw error;
  }
  throw new Error("输出名称已经存在，请换一个新名称，避免覆盖已有文件。");
}

export async function prepareExportFiles(source, result, progress, signal) {
  const plan = filesToCopy(result.package, safeRelativePath);
  let totalBytes = 0, checkedFiles = 0;
  progress({ phase: "preflight", files: 0, totalFiles: plan.length, bytes: 0, totalBytes });
  await source.verifyUnchanged?.({ signal });
  await forEachConcurrent(plan, PREFLIGHT_CONCURRENCY, async (entry, _index, taskSignal) => {
    const file = source.statFile ? await source.statFile(entry.uri, { signal: taskSignal })
      : await source.readFile(entry.uri, { signal: taskSignal });
    taskSignal.throwIfAborted();
    entry.expected = { size: file.size, lastModified: file.lastModified, etag: file.etag, httpModified: file.httpModified };
    totalBytes += file.size;
    checkedFiles++;
    progress({ phase: "preflight", files: checkedFiles, totalFiles: plan.length, bytes: 0, totalBytes }, checkedFiles === plan.length);
  }, { signal });
  signal?.throwIfAborted();
  return { plan, totalBytes };
}

export async function readExportFile(source, entry, signal) {
  const file = await source.readFile(entry.uri, { signal, expected: entry.expected });
  signal?.throwIfAborted();
  if (file.size !== entry.expected.size || file.lastModified !== entry.expected.lastModified) throw new Error(`导出期间源文件发生变化：${entry.path}`);
  return file;
}

export async function exportSelection(source, result, { name, onProgress = () => {}, signal } = {}) {
  if (!result.package.scenes.length) throw new Error("请至少保留一个场景。");
  const directoryName = outputName(name);
  const parent = await pickExportParent(source, signal);
  await assertUnusedOutput(parent, directoryName);
  const progress = exportProgress(onProgress);
  const { plan, totalBytes } = await prepareExportFiles(source, result, progress, signal);
  const target = await parent.getDirectoryHandle(directoryName, { create: true });
  // Recheck for concurrent creation before writing any file.
  for await (const _ of target.keys()) throw new Error("输出目录中已有文件，请选择其他名称。");
  const output = directoryAccess(target, { create: true });
  let bytes = 0, files = 0;
  const metadata = exportMetadata(source, result);
  try {
    await writeFile(output, "selection-report.json", JSON.stringify({ ...metadata.report, complete: false }, null, 2), signal);
    progress({ phase: "copy", files, totalFiles: plan.length, bytes, totalBytes });
    await forEachConcurrent(plan, COPY_CONCURRENCY, async (entry, _index, taskSignal) => {
      const file = await readExportFile(source, entry, taskSignal);
      await writeFile(output, entry.path, file, taskSignal);
      bytes += file.size; files++;
      progress({ phase: "copy", files, totalFiles: plan.length, bytes, totalBytes }, files === plan.length);
    }, { signal });
    progress({ phase: "metadata", files, totalFiles: plan.length, bytes, totalBytes });
    await source.verifyUnchanged?.({ signal });
    await writeFile(output, "selection.json", JSON.stringify(metadata.recipe, null, 2) + "\n", signal);
    await writeFile(output, "selection-report.json", JSON.stringify({ ...metadata.report, complete: true,
      retainedMediaFiles: files, retainedMediaBytes: bytes }, null, 2) + "\n", signal);
    // The manifest appears only after all referenced files have been copied.
    await writeFile(output, "package.json", JSON.stringify(result.package) + "\n", signal);
    return { directoryName, files, bytes };
  } catch (error) {
    const reason = error.name === "AbortError" ? "导出已取消" : error.message;
    const failure = new Error(`${reason}。新目录“${directoryName}”可能保留不完整文件，下次请使用新的目录名；原数据包未修改。`);
    if (error.name === "AbortError") failure.name = "AbortError";
    throw failure;
  }
}
