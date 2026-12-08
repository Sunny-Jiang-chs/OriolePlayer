let cubism;
async function loadCubism() {
  if (!cubism) cubism = (async () => {
    if (!globalThis.Live2DCubismCore) await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = new URL('../../player/vendor/cubism/live2dcubismcore.min.js', import.meta.url).href;
      script.onload = resolve; script.onerror = () => { script.remove(); reject(new Error('本地 Cubism 运行时未安装')); };
      document.head.append(script);
    });
    return import('./thumbnail.js');
  })().catch((error) => { cubism = null; throw error; });
  return cubism;
}

function canvas(width, height) {
  const node = document.createElement('canvas');
  node.width = Math.max(1, Math.round(width)); node.height = Math.max(1, Math.round(height));
  return node;
}
function blobOf(node) {
  return new Promise((resolve, reject) => node.toBlob((blob) => blob ? resolve(blob) : reject(new Error('缩略图编码失败')), 'image/webp', .86));
}
function mediaReady(video, event, change, signal) {
  return new Promise((resolve, reject) => {
    const done = (error) => {
      video.removeEventListener(event, ready); video.removeEventListener('error', failed);
      signal.removeEventListener('abort', aborted); error ? reject(error) : resolve();
    };
    const ready = () => done(), failed = () => done(new Error('视频预览解码失败'));
    const aborted = () => done(signal.reason || new DOMException('Aborted', 'AbortError'));
    video.addEventListener(event, ready, { once: true }); video.addEventListener('error', failed, { once: true });
    signal.addEventListener('abort', aborted, { once: true });
    if (signal.aborted) aborted(); else change();
  });
}
function fitImage(ctx, image, width, height, fit) {
  const iw = image.videoWidth || image.width, ih = image.videoHeight || image.height;
  const scale = (fit === 'cover' ? Math.max : Math.min)(width / iw, height / ih);
  ctx.drawImage(image, (width - iw * scale) / 2, (height - ih * scale) / 2, iw * scale, ih * scale);
}

// All pixels stay inside the user's local browser; only a still is cached.
export async function renderPreview(preview, source, signal) {
  signal.throwIfAborted();
  if (preview.uri) {
    const bitmap = await createImageBitmap(await source.readFile(preview.uri, { signal }));
    try {
      signal.throwIfAborted();
      const scale = Math.min(1, 512 / bitmap.width, 288 / bitmap.height), output = canvas(bitmap.width * scale, bitmap.height * scale);
      output.getContext('2d').drawImage(bitmap, 0, 0, output.width, output.height);
      return await blobOf(output);
    } finally { bitmap.close(); }
  }
  const snapshot = preview.snapshot, scale = Math.min(512 / snapshot.width, 288 / snapshot.height);
  const output = canvas(snapshot.width * scale, snapshot.height * scale), ctx = output.getContext('2d');
  ctx.fillStyle = snapshot.background; ctx.fillRect(0, 0, output.width, output.height);
  ctx.scale(output.width / snapshot.width, output.height / snapshot.height);
  for (const layer of [...snapshot.layers].sort((a, b) => a.zIndex - b.zIndex)) {
    if (!layer.visible || !layer.opacity) continue;
    signal.throwIfAborted();
    const asset = preview.assets.get(layer.assetId);
    if (layer.status !== 'available' || asset?.status !== 'available') throw new Error('此页含未解析图层，无法生成完整预览');
    ctx.save();
    ctx.globalAlpha = layer.opacity;
    ctx.translate(layer.x + layer.width / 2, layer.y + layer.height / 2);
    ctx.rotate(layer.rotation * Math.PI / 180); ctx.translate(-layer.width / 2, -layer.height / 2);
    ctx.beginPath(); ctx.rect(0, 0, layer.width, layer.height); ctx.clip();
    try {
      if (asset.kind === 'live2d') {
        const runtime = await loadCubism(); signal.throwIfAborted();
        const ratio = Math.min(scale, 1024 / Math.max(layer.width, layer.height));
        const model = canvas(layer.width * ratio, layer.height * ratio);
        const release = await runtime.renderCubismStill({ canvas: model, asset, layer,
          readFile: source.readFile.bind(source), signal });
        try { ctx.drawImage(model, 0, 0, layer.width, layer.height); }
        finally { release(); model.width = model.height = 0; }
      } else if (asset.kind === 'video') {
        const file = await source.readFile(asset.uri, { signal }), url = URL.createObjectURL(file);
        const video = document.createElement('video'); video.muted = true; video.playsInline = true; video.preload = 'auto';
        try {
          await mediaReady(video, 'loadeddata', () => { video.src = url; }, signal);
          const duration = video.duration, start = layer.playback.startTime;
          const time = Number.isFinite(duration) && duration > 0
            ? Math.min(layer.playback.loop ? start % duration : start, Math.max(0, duration - .01)) : start;
          if (time > 0) await mediaReady(video, 'seeked', () => { video.currentTime = time; }, signal);
          fitImage(ctx, video, layer.width, layer.height, layer.fit);
        } finally { video.pause(); video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); }
      } else {
        const bitmap = await createImageBitmap(await source.readFile(asset.uri, { signal }));
        try { signal.throwIfAborted(); fitImage(ctx, bitmap, layer.width, layer.height, layer.fit); }
        finally { bitmap.close(); }
      }
    } finally { ctx.restore(); }
  }
  signal.throwIfAborted();
  return blobOf(output);
}
