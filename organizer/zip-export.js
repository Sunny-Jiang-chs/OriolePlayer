import { outputName, pickExportParent, assertUnusedOutput, prepareExportFiles, readExportFile } from './io.js';
import { exportMetadata } from './recipe.js';
import { exportProgress } from './transfer.js';

export function zipFilename(name) {
  const base = outputName(name);
  return /\.zip$/i.test(base) ? base : `${base}.cgscene.zip`;
}

// These are the current Android import limits, including the three metadata files.
const MAX_FILES = 100000;
const MAX_BYTES = 16 * 1024 ** 3;
// Avoid ZIP64 *entry* descriptors: Java's sequential reader can misread them
// when the actual compressed sizes fit in 32 bits. ZIP64 directory offsets
// still allow an archive containing many smaller files to exceed 4 GB.
const MAX_ENTRY_BYTES = 4_000_000_000;

export async function exportZipSelection(source, result, { name, onProgress = () => {}, signal } = {}) {
  if (!result.package.scenes.length) throw new Error('请至少保留一个场景。');
  const fileName = zipFilename(name);
  // Keep the picker before the first async I/O so browser user activation survives.
  const parent = await pickExportParent(source, signal);
  await assertUnusedOutput(parent, fileName, 'file');
  const progress = exportProgress(onProgress);
  const { plan, totalBytes } = await prepareExportFiles(source, result, progress, signal);
  const metadata = exportMetadata(source, result);
  const json = (value) => new Blob([JSON.stringify(value) + '\n'], { type: 'application/json' });
  const manifest = json(result.package), recipe = json(metadata.recipe);
  const report = json({ ...metadata.report, complete: true, container: 'zip',
    retainedMediaFiles: plan.length, retainedMediaBytes: totalBytes });
  if (plan.length + 3 > MAX_FILES || totalBytes + manifest.size + recipe.size + report.size > MAX_BYTES) {
    throw new Error('所选数据超过 App 的导入上限（100,000 个文件或解压后 16 GB）。请分批选择场景导出。');
  }
  if (plan.some((entry) => entry.expected.size > MAX_ENTRY_BYTES) || [manifest, recipe, report].some((blob) => blob.size > MAX_ENTRY_BYTES)) {
    throw new Error('有单个文件超过 4,000,000,000 字节，请改用文件夹导出；当前 App 的 ZIP 流式导入不兼容这种大文件条目。');
  }
  const { ZipWriter, BlobReader } = await import('./vendor/zipjs/zip.js');
  signal?.throwIfAborted();
  // Check again after preflight, before creating the new file.
  await assertUnusedOutput(parent, fileName, 'file');
  const handle = await parent.getFileHandle(fileName, { create: true });
  if ((await handle.getFile()).size) throw new Error('输出文件中已有内容，请使用其他名称。');
  const writable = await handle.createWritable();
  let files = 0, bytes = 0;
  try {
    // Sequential entries preserve backpressure and avoid per-entry buffering.
    // Deflate (not STORE + data descriptor) is readable by Java ZipInputStream.
    const archive = new ZipWriter(writable, { useWebWorkers: false, level: 6,
      bufferedWrite: false, dataDescriptor: true, dataDescriptorSignature: true, preventClose: true });
    progress({ phase: 'copy', files, bytes, totalFiles: plan.length, totalBytes });
    for (const entry of plan) {
      signal?.throwIfAborted();
      const file = await readExportFile(source, entry, signal);
      await archive.add(entry.path, new BlobReader(file), { signal, onprogress: (copied) => {
        progress({ phase: 'copy', files, bytes: bytes + copied, totalFiles: plan.length, totalBytes });
      } });
      bytes += file.size; files++;
      progress({ phase: 'copy', files, bytes, totalFiles: plan.length, totalBytes }, files === plan.length);
    }
    progress({ phase: 'metadata', files, bytes, totalFiles: plan.length, totalBytes });
    await source.verifyUnchanged?.({ signal });
    await archive.add('selection.json', new BlobReader(recipe), { signal });
    await archive.add('selection-report.json', new BlobReader(report), { signal });
    // package.json is at the ZIP root and written after all dependencies.
    await archive.add('package.json', new BlobReader(manifest), { signal });
    signal?.throwIfAborted();
    await archive.close();
    signal?.throwIfAborted();
    // Commit the filesystem write only after the ZIP central directory exists.
    await writable.close();
    return { fileName, files, bytes };
  } catch (error) {
    try { await writable.abort(); } catch {}
    const failure = new Error(`${error.name === 'AbortError' ? 'ZIP 导出已取消' : error.message}。ZIP 未完成保存，所选位置可能保留一个空文件；下次请使用新名称。当前筛选选择已保留。`, { cause: error });
    if (error.name === 'AbortError') failure.name = 'AbortError';
    throw failure;
  }
}
