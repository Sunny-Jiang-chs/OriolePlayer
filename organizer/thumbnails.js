import { normalizeVisualState } from '../format/visual-state.js';
import { renderPreview } from './preview/render.js';

function usableLayer(layer, assets, requireEventCg) {
  if (layer.visible === false || layer.opacity === 0 || layer.status !== 'available') return false;
  if (requireEventCg && layer.role !== 'event-cg') return false;
  const asset = assets.get(layer.assetId);
  return asset?.status === 'available' && Boolean(asset.uri);
}

function pagePreviewAsset(page, assets, requireEventCg) {
  if (!page || page.presentation?.mode === 'special' || page.visual?.sourceKind === 'scene-preview') return null;
  if (page.visualState) {
    const layers = page.visualState.layers?.filter((layer) => usableLayer(layer, assets, requireEventCg));
    const picked = layers?.find((layer) => (assets.get(layer.assetId)?.kind || 'image') === 'image') || layers?.[0];
    return picked ? assets.get(picked.assetId) : null;
  }
  const asset = page.visual?.status === 'available' ? assets.get(page.visual.assetId) : null;
  return asset?.status === 'available' && asset.uri ? asset : null;
}

function buildPagePreview(page, ordered, assets, confirmed) {
  const number = ordered.filter((item) => item.order < page.order).length + 1;
  if (page.visualState) {
    const snapshot = normalizeVisualState(page.visualState, assets);
    const dynamic = snapshot.layers.some((layer) => layer.visible && layer.opacity && ['live2d', 'video'].includes(assets.get(layer.assetId)?.kind));
    const kind = snapshot.layers.some((layer) => layer.visible && assets.get(layer.assetId)?.kind === 'live2d') ? 'Live2D' : '视频';
    return {
      snapshot, assets, key: JSON.stringify(snapshot), dynamic,
      label: confirmed ? (dynamic ? `${kind} CG` : '图层 CG') : 'CG 待核对',
      caption: confirmed ? `首个 CG · 第 ${number} 页${dynamic ? ' · 动态取样' : ''}` : `首张画面 · 第 ${number} 页（待核对）`,
    };
  }
  return {
    uri: assets.get(page.visual.assetId).uri,
    caption: confirmed ? `首张 CG · 第 ${number} 页` : `首张画面 · 第 ${number} 页（待核对）`,
  };
}

// Choose the first confirmed CG, or fall back to the first available visual when CG status is unknown.
export function scenePreview(scene, raw, assets) {
  const ordered = [...(raw?.pages || [])].sort((a, b) => a.order - b.order);
  const cgPage = ordered.find((item) => item.id === scene.firstCgPageId);
  if (pagePreviewAsset(cgPage, assets, true)) return buildPagePreview(cgPage, ordered, assets, true);
  if (scene.status === 'unknown') {
    const firstPage = ordered.find((item) => pagePreviewAsset(item, assets, false));
    if (firstPage) return buildPagePreview(firstPage, ordered, assets, false);
  }
  return { label: scene.status === 'no-cg' ? '无 CG' : scene.status === 'catalog' ? '素材目录' : 'CG 待核对',
    caption: scene.status === 'no-cg' ? '未包含事件 CG' : '无已确认 CG 预览' };
}

export class SceneThumbnails {
  constructor() {
    this.cache = new Map();
    this.queue = [];
    this.running = 0;
    this.generation = 0;
    this.abort = new AbortController();
    this.previews = new WeakMap();
    this.observer = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting || !target.isConnected) continue;
        this.observer.unobserve(target);
        this.queue.push({ node: target, generation: this.generation });
      }
      this.pump();
    }, { rootMargin: '80px' });
  }

  setSource(source) {
    this.disconnect();
    this.abort.abort(); this.abort = new AbortController();
    this.generation++;
    for (const entry of this.cache.values()) if (entry.url) URL.revokeObjectURL(entry.url);
    this.cache.clear();
    this.source = source;
  }

  disconnect() {
    this.observer.disconnect();
    this.queue = [];
  }

  create(sceneId, preview = { label: 'CG 待核对', caption: '无已确认 CG 预览' }) {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = 'scene-thumb';
    node.dataset.focusId = sceneId;
    node.setAttribute('aria-label', `查看场景 ${sceneId} 的首张 CG 与详情`);
    node.title = '点击查看详情；通过勾选框或移出按钮整理';
    const placeholder = document.createElement('span');
    placeholder.className = 'thumb-placeholder';
    placeholder.textContent = preview.uri || preview.snapshot ? '等待预览' : preview.label;
    const caption = document.createElement('span');
    caption.className = 'thumb-caption';
    caption.textContent = preview.caption;
    node.append(placeholder, caption);
    if (preview.uri || preview.snapshot) {
      this.previews.set(node, preview);
      node.dataset.thumbKey = preview.key || preview.uri;
      node.dataset.previewState = 'pending';
    } else node.dataset.previewState = 'empty';
    return node;
  }

  observe(root) {
    for (const node of root.querySelectorAll('[data-preview-state="pending"]')) this.observer.observe(node);
  }

  pump() {
    // One renderer at a time: only one WebGL context/model can be live.
    while (this.running < 1 && this.queue.length) {
      const job = this.queue.shift();
      if (!job.node.isConnected || job.generation !== this.generation) continue;
      this.running++;
      this.load(job).finally(() => { this.running--; this.prune(); this.pump(); });
    }
  }

  async load({ node, generation }) {
    if (node.dataset.previewState !== 'pending') return;
    node.dataset.previewState = 'loading';
    const placeholder = node.querySelector('.thumb-placeholder');
    const preview = this.previews.get(node);
    placeholder.textContent = preview.dynamic ? '正在生成动态预览…' : '载入中…';
    const uri = node.dataset.thumbKey;
    try {
      let entry = this.cache.get(uri);
      if (!entry) {
        entry = { url: null, pending: true };
        const source = this.source;
        const controller = new AbortController(), parent = this.abort.signal;
        const abort = () => controller.abort(parent.reason);
        parent.addEventListener('abort', abort, { once: true });
        const timeout = setTimeout(() => controller.abort(new Error('预览生成超时，可点击重试')), 45000);
        entry.promise = (async () => {
          if (generation !== this.generation) throw new Error('来源已切换');
          const blob = await renderPreview(preview, source, controller.signal);
          const url = URL.createObjectURL(blob);
          if (generation !== this.generation) { URL.revokeObjectURL(url); throw new Error('来源已切换'); }
          entry.url = url;
          return url;
        })().finally(() => { entry.pending = false; clearTimeout(timeout); parent.removeEventListener('abort', abort); });
        this.cache.set(uri, entry);
      } else {
        this.cache.delete(uri);
        this.cache.set(uri, entry);
      }
      const url = await entry.promise;
      if (!node.isConnected || generation !== this.generation) return;
      const image = document.createElement('img');
      image.alt = '场景首张 CG';
      image.draggable = false;
      image.decoding = 'async';
      image.src = url;
      node.prepend(image);
      placeholder.hidden = true;
      node.querySelector('.thumb-caption').textContent = preview.caption;
      node.title = '点击查看详情；通过勾选框或移出按钮整理';
      node.dataset.previewState = 'ready';
    } catch (error) {
      if (generation === this.generation) this.cache.delete(uri);
      if (!node.isConnected || generation !== this.generation) return;
      node.dataset.previewState = 'error';
      placeholder.textContent = '预览失败 · 点击重试';
      node.title = error.message;
      node.querySelector('.thumb-caption').textContent = error.message;
      node.addEventListener('click', () => {
        node.dataset.previewState = 'pending';
        this.queue.unshift({ node, generation: this.generation }); this.pump();
      }, { once: true });
    }
  }

  prune() {
    if (this.cache.size <= 256) return;
    const visibleUris = new Set([...document.querySelectorAll('[data-thumb-key]')].map((node) => node.dataset.thumbKey));
    for (const [uri, entry] of this.cache) {
      if (this.cache.size <= 256) break;
      if (entry.pending || visibleUris.has(uri)) continue;
      if (entry.url) URL.revokeObjectURL(entry.url);
      this.cache.delete(uri);
    }
  }
}
