#!/usr/bin/env node
import { readFile, realpath, stat, mkdir, copyFile, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { analyzePackage, buildSelection, safeRelativePath } from "./core.js";
import { readRecipe, filesToCopy, exportMetadata } from "./recipe.js";
import { forEachConcurrent, PREFLIGHT_CONCURRENCY, COPY_CONCURRENCY } from "./transfer.js";

export async function exportPackage({ input, output, recipe, mode, dryRun = false, onProgress = () => {} }) {
  let sourcePath = path.resolve(input);
  if ((await stat(sourcePath)).isDirectory()) sourcePath = path.join(sourcePath, "package.json");
  sourcePath = await realpath(sourcePath);
  const root = path.dirname(sourcePath);
  const data = await readFile(sourcePath);
  const source = { package: JSON.parse(data.toString("utf8").replace(/^\uFEFF/, "")),
    fingerprint: createHash("sha256").update(data).digest("hex") };
  const analysis = analyzePackage(source.package);
  let selected;
  if (recipe) selected = readRecipe(JSON.parse(await readFile(recipe, "utf8")), source);
  else if (mode === "cg-only") selected = analysis.scenes.filter((s) => s.status === "has-cg").map((s) => s.id);
  else if (mode === "exclude-no-cg") selected = analysis.scenes.filter((s) => s.status !== "no-cg").map((s) => s.id);
  else throw new Error("请选择 --recipe、--exclude-no-cg 或 --cg-only。");
  if (!selected.length) throw new Error("筛选结果为空，未创建输出目录。");
  const result = buildSelection(source.package, selected);
  const plan = filesToCopy(result.package, safeRelativePath);
  let totalBytes = 0;
  const inside = (base, candidate) => {
    const rel = path.relative(base, candidate);
    return !rel || (!rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel));
  };
  await forEachConcurrent(plan, PREFLIGHT_CONCURRENCY, async (entry) => {
    entry.source = await realpath(path.join(root, entry.path));
    if (!inside(root, entry.source)) throw new Error(`资源路径越出原数据包：${entry.path}`);
    const info = await stat(entry.source);
    if (!info.isFile()) throw new Error(`资源不是文件：${entry.path}`);
    entry.size = info.size; entry.modified = info.mtimeMs;
    totalBytes += info.size;
  });
  const metadata = exportMetadata(source, result);
  const report = { ...metadata.report, retainedMediaFiles: plan.length, retainedMediaBytes: totalBytes };
  if (dryRun) return { ...report, dryRun: true };
  if (!output) throw new Error("需要 --output <新目录>。");
  const destination = path.resolve(output);
  // Resolve the existing ancestor before any mkdir, guarding junction parents.
  let ancestor = destination;
  for (;;) {
    try { ancestor = await realpath(ancestor); break; }
    catch (error) {
      if (error.code !== "ENOENT") throw error;
      const next = path.dirname(ancestor);
      if (next === ancestor) throw error;
      ancestor = next;
    }
  }
  if (inside(root, ancestor) || inside(destination, root)) throw new Error("输出目录必须与原数据包分开，不能互相嵌套。");
  await mkdir(path.dirname(destination), { recursive: true });
  const actualParent = await realpath(path.dirname(destination));
  if (inside(root, actualParent)) throw new Error("输出目录指向原数据包内部。");
  await mkdir(destination); // Exclusive: no overwrite, including empty existing dirs.
  const directories = new Map();
  function ensureDirectory(directory) {
    if (!directories.has(directory)) directories.set(directory, mkdir(directory, { recursive: true }));
    return directories.get(directory);
  }
  let count = 0;
  try {
    await writeFile(path.join(destination, "selection-report.json"), JSON.stringify({ ...report, complete: false }, null, 2), { flag: "wx" });
    await forEachConcurrent(plan, COPY_CONCURRENCY, async (entry, _index, signal) => {
      const now = await stat(entry.source);
      if (now.size !== entry.size || now.mtimeMs !== entry.modified) throw new Error(`源文件在导出期间改变：${entry.path}`);
      const target = path.join(destination, entry.path);
      await ensureDirectory(path.dirname(target));
      signal.throwIfAborted();
      await copyFile(entry.source, target, constants.COPYFILE_EXCL);
      if ((await stat(target)).size !== entry.size) throw new Error(`复制大小不符：${entry.path}`);
      count++;
      if (count % 500 === 0 || count === plan.length) onProgress({ files: count, totalFiles: plan.length });
    });
    await writeFile(path.join(destination, "selection.json"), JSON.stringify(metadata.recipe, null, 2) + "\n", { flag: "wx" });
    await writeFile(path.join(destination, "selection-report.json"), JSON.stringify({ ...report, complete: true }, null, 2) + "\n");
    await writeFile(path.join(destination, "package.json"), JSON.stringify(result.package) + "\n", { flag: "wx" });
  } catch (error) {
    throw new Error(`${error.message}；输出目录可能不完整：${destination}。原包未修改，重试请换新目录。`);
  }
  return { ...report, output: destination, complete: true };
}

async function main() {
  const args = process.argv.slice(2), values = {};
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (["--input", "--output", "--recipe"].includes(key)) {
      if (!args[i + 1] || args[i + 1].startsWith("--")) throw new Error(`缺少参数值：${key}`);
      values[key.slice(2)] = args[++i];
    } else if (["--exclude-no-cg", "--cg-only", "--dry-run", "--help"].includes(key)) values[key.slice(2)] = true;
    else throw new Error(`未知参数：${key}`);
  }
  if (values.help) {
    console.log("node organizer/cli.mjs --input <package folder> --output <new folder> (--recipe <selection.json> | --exclude-no-cg | --cg-only) [--dry-run]");
    return;
  }
  if (!values.input) throw new Error("需要 --input。");
  if ([values.recipe, values["exclude-no-cg"], values["cg-only"]].filter(Boolean).length !== 1) throw new Error("--recipe、--exclude-no-cg、--cg-only 必须选择一个。");
  const report = await exportPackage({ ...values, mode: values["cg-only"] ? "cg-only" : "exclude-no-cg",
    dryRun: Boolean(values["dry-run"]), onProgress: ({ files, totalFiles }) => console.log(`Copy ${files}/${totalFiles}`) });
  // Counts and decisions only; never print dialogue, titles or media bytes.
  console.log(JSON.stringify({ sourceScenes: report.sourceScenes, selectedScenes: report.selectedScenes,
    excludedScenes: report.excludedScenes, selectedPages: report.selectedPages,
    retainedMediaFiles: report.retainedMediaFiles, retainedMediaBytes: report.retainedMediaBytes,
    severedTransitions: report.severedTransitions?.length || 0, output: report.output, dryRun: report.dryRun }, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
