// Bounded I/O shared by the browser exporter and the local CLI.
export const PREFLIGHT_CONCURRENCY = 12;
export const COPY_CONCURRENCY = 4;

export async function forEachConcurrent(items, limit, task, { signal } = {}) {
  signal?.throwIfAborted();
  if (!Number.isInteger(limit) || limit < 1) throw new Error("Invalid concurrency limit");
  const controller = new AbortController();
  const cancel = () => controller.abort(signal.reason);
  signal?.addEventListener("abort", cancel, { once: true });
  let cursor = 0;
  let failure;
  async function worker() {
    while (!controller.signal.aborted && cursor < items.length) {
      const index = cursor++;
      try {
        await task(items[index], index, controller.signal);
      } catch (error) {
        if (!controller.signal.aborted) {
          failure = error;
          controller.abort(error);
        }
      }
    }
  }
  try {
    // Drain in-flight writes before reporting failure or allowing another export.
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    if (failure) throw failure;
    controller.signal.throwIfAborted();
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}

export function exportProgress(onProgress, intervalMs = 100) {
  const started = performance.now();
  let phase;
  let phaseStarted = started;
  let previous = -Infinity;
  return (progress, force = false) => {
    const now = performance.now();
    if (progress.phase !== phase) {
      phase = progress.phase;
      phaseStarted = now;
      force = true;
    }
    if (!force && now - previous < intervalMs) return;
    previous = now;
    const elapsedMs = now - started;
    const seconds = (now - phaseStarted) / 1000;
    onProgress({ ...progress, elapsedMs,
      bytesPerSecond: phase === "copy" && seconds > 0 ? progress.bytes / seconds : 0,
      filesPerSecond: seconds > 0 ? progress.files / seconds : 0 });
  };
}

// Cache pending directory lookups too: concurrent files in a shared directory
// should cause one traversal, not one traversal per file. File snapshots stay fresh.
export function directoryAccess(root, { create = false } = {}) {
  const directories = new Map([["", Promise.resolve(root)]]);
  function directory(name) {
    if (!directories.has(name)) {
      const slash = name.lastIndexOf("/");
      const parent = slash < 0 ? "" : name.slice(0, slash);
      const leaf = name.slice(slash + 1);
      const pending = directory(parent).then((handle) => handle.getDirectoryHandle(leaf, { create }));
      directories.set(name, pending);
      pending.catch(() => { if (directories.get(name) === pending) directories.delete(name); });
    }
    return directories.get(name);
  }
  return {
    async fileHandle(name) {
      const slash = name.lastIndexOf("/");
      const parent = await directory(slash < 0 ? "" : name.slice(0, slash));
      return parent.getFileHandle(name.slice(slash + 1), { create });
    },
    clear() { directories.clear(); directories.set("", Promise.resolve(root)); },
  };
}
