import { analyzePackage, buildSelection, excludeBelowCgRatio, excludeShortScenes } from './core.js';
import { openSource, openUrlSource, saveRecipe, importRecipe, exportSelection } from './io.js';
import { exportZipSelection } from './zip-export.js';
import { readDraft, writeDraft } from './draft.js';
import { SceneThumbnails, scenePreview } from './thumbnails.js';
import { wallWindow, orderScenes } from './wall.js';

const $ = (id) => document.getElementById(id);
const WALL_GAP = 14;
let wallRange = '', wallFrame = 0;
const statusLabels = { 'has-cg': '有 CG', 'no-cg': '无 CG', unknown: '待核对', catalog: '素材目录' };
const state = {
  source: null, analysis: null, selected: new Set(), rows: [], filtered: [], view: 'all', sort: 'source', anchor: null,
  filter: 'all', search: '', focused: null, history: [], plan: null, draftSaved: false,
  sceneById: new Map(), rawSceneById: new Map(), previews: new Map(), pageOwner: new Map(), busy: null, controller: null,
};
const thumbnails = new SceneThumbnails();
const format = (value) => Number(value || 0).toLocaleString('zh-CN');
const count = (value) => Array.isArray(value) ? value.length : Number(value || 0);
const bytes = (value) => {
  const size = Number(value || 0);
  if (size < 1024) return `${format(size)} B`;
  if (size < 1024 ** 2) return `${(size / 1024).toFixed(1)} KB`;
  if (size < 1024 ** 3) return `${(size / 1024 ** 2).toFixed(1)} MB`;
  return `${(size / 1024 ** 3).toFixed(2)} GB`;
};
const element = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const nextPaint = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

function status(message, kind = '') {
  $('status-message').textContent = message;
  $('status-message').title = message;
  $('status-message').dataset.kind = kind;
  if (kind === 'error') {
    $('error-text').textContent = message;
    $('error-banner').hidden = false;
  }
}
function failure(error) {
  if (error?.name === 'AbortError') {
    status('操作已取消，当前选择已保留。');
    return;
  }
  status(error?.message || String(error), 'error');
}
function setBusy(mode) {
  state.busy = mode;
  document.body.setAttribute('aria-busy', String(Boolean(mode)));
  renderControls();
}
function renderControls() {
  const hasSource = Boolean(state.source);
  const locked = Boolean(state.busy);
  for (const id of ['open-source', 'empty-open']) $(id).disabled = locked;
  for (const id of ['exclude-no-cg', 'keep-cg', 'exclude-below-ratio', 'exclude-short-scenes', 'dialogue-threshold', 'reset', 'save-recipe', 'import-recipe', 'search', 'output-name']) {
    $(id).disabled = !hasSource || locked;
  }
  $('cg-ratio-threshold').disabled = !hasSource || locked;
  for (const button of document.querySelectorAll('[data-cg-ratio],[data-dialogue-threshold]')) button.disabled = !hasSource || locked;
  $('undo').disabled = !state.history.length || locked;
  for (const id of ['retain-page', 'exclude-page']) $(id).disabled = !state.filtered.length || locked;
  $('build-plan').disabled = !state.selected.size || locked;
  $('build-plan').hidden = Boolean(state.plan);
  $('export-package').hidden = !state.plan;
  $('export-package').disabled = !state.plan || locked;
  $('export-zip').hidden = !state.plan;
  $('export-zip').disabled = !state.plan || locked;
  $('export-package').title = '选择保存位置，在其中创建下方命名的新文件夹；保存位置无需包含 package.json';
  for (const id of ['sort-scenes', 'thumbnail-size']) $(id).disabled = locked;
  for (const button of $('view-tabs').querySelectorAll('button')) button.disabled = !hasSource || locked;
  for (const button of $('status-tabs').querySelectorAll('button')) button.disabled = !hasSource || locked;
  for (const checkbox of $('scene-board').querySelectorAll('input')) checkbox.disabled = locked;
  $('cancel-export').disabled = state.busy !== 'export' || Boolean(state.controller?.signal.aborted);
  renderShortRule();
}
function renderShortRule() {
  const threshold = Number($('dialogue-threshold').value);
  const valid = $('dialogue-threshold').value.trim() !== '' && Number.isSafeInteger(threshold) && threshold >= 0;
  const affected = state.analysis && valid ? excludeShortScenes(state.selected, state.analysis, threshold).affected.length : null;
  $('short-scenes-preview').textContent = affected === null
    ? '按全部已选场景统计，不受当前搜索或分页影响。'
    : `将移出 ${format(affected)} 个已选场景（含 0 句场景），可撤销。`;
}
function invalidatePlan() {
  state.plan = null;
  $('plan-panel').hidden = true;
  $('export-result').hidden = true;
  $('export-hint').textContent = '选好场景后，检查素材与页面连接';
}
function renderSummary() {
  let pages = 0;
  for (const id of state.selected) pages += count(state.sceneById.get(id)?.pages);
  $('retained-count').replaceChildren(document.createTextNode(format(state.selected.size)), element('small', '', '场景'));
  $('retained-pages').textContent = format(pages);
  $('excluded-count').textContent = format((state.analysis?.scenes.length || 0) - state.selected.size);
  $('selection-count').textContent = state.source ? `已保留 ${format(state.selected.size)} / ${format(state.analysis.scenes.length)}` : '尚未选择来源';
  $('selection-meter').style.width = `${state.analysis?.scenes.length ? state.selected.size / state.analysis.scenes.length * 100 : 0}%`;
}
function renderTabs() {
  const totals = { all: state.analysis?.scenes.length || 0, 'has-cg': 0, 'no-cg': 0, unknown: 0, catalog: 0 };
  for (const scene of state.analysis?.scenes || []) totals[scene.status] = (totals[scene.status] || 0) + 1;
  for (const button of $('status-tabs').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.filter === state.filter));
    button.querySelector('span').textContent = format(totals[button.dataset.filter]);
  }
}
function updateFilter() {
  const needle = state.search.trim().toLocaleLowerCase();
  state.filtered = (state.analysis?.scenes || []).filter((scene) => {
    if (state.filter !== 'all' && scene.status !== state.filter) return false;
    if (state.view === 'retained' && !state.selected.has(scene.id) || state.view === 'excluded' && state.selected.has(scene.id)) return false;
    return !needle || String(scene.title || '').toLocaleLowerCase().includes(needle) || String(scene.id).toLocaleLowerCase().includes(needle);
  });
  state.filtered = orderScenes(state.filtered, state.sort);
  for (const button of $('view-tabs').querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.dataset.view === state.view));
  renderTabs();
  renderRows();
}
function sceneCard(scene) {
  const selected = state.selected.has(scene.id);
  const card = element('article', `scene-card${selected ? ' retained' : ' excluded'}${state.focused === scene.id ? ' active' : ''}`);
  card.dataset.sceneId = scene.id;
  card.dataset.moveId = scene.id;
  card.dataset.sceneStatus = scene.status;
  card.dataset.cgRatio = scene.pages ? String(scene.cgPages / scene.pages) : '';
  const check = element('input');
  check.type = 'checkbox';
  check.checked = selected;
  check.dataset.selectId = scene.id;
  check.setAttribute('aria-label', `${selected ? '保留' : '排除'}场景 ${scene.title || scene.id}`);
  const checkWrap = element('div', 'scene-card-check');
  checkWrap.append(check);
  const main = element('button', 'scene-card-main');
  main.type = 'button';
  main.dataset.focusId = scene.id;
  main.setAttribute('aria-label', `查看场景详情：${scene.title || scene.id}`);
  const title = element('strong', 'scene-card-title', scene.title || scene.id);
  title.title = scene.title || scene.id;
  const id = element('span', 'scene-card-id', scene.id);
  id.title = scene.id;
  main.append(title, id);
  const meta = element('div', 'scene-card-meta');
  const badge = element('span', 'status-badge', statusLabels[scene.status] || '待核对');
  badge.dataset.status = scene.status;
  const ratio = scene.status === 'has-cg' || scene.status === 'no-cg'
    ? (scene.pages ? `${Math.round(scene.cgPages / scene.pages * 100)}% CG` : '无页面')
    : 'CG 待确认';
  meta.append(badge, element('span', 'scene-card-pages', `${format(count(scene.pages))} 页 · ${format(scene.dialogueCount)} 句 · ${ratio}${scene.dynamicPages ? ` · 动态 ${format(scene.dynamicPages)} 页` : ''}`));
  const move = element('button', 'scene-card-move', selected ? '移出' : '恢复');
  move.type = 'button';
  move.dataset.toggleId = scene.id;
  move.setAttribute('aria-label', `${selected ? '移出' : '恢复'}场景 ${scene.title || scene.id}`);
  const thumbnail = thumbnails.create(scene.id, state.previews.get(scene.id));
  card.append(checkWrap, thumbnail, main, meta, move);
  return card;
}

function renderRows(force = true) {
  const board = $('scene-board'), scroll = $('table-scroll'), grid = $('scene-grid');
  board.hidden = !state.filtered.length;
  $('empty-state').hidden = Boolean(state.source);
  $('no-results').hidden = !state.source || Boolean(state.filtered.length);
  const view = wallWindow({ count: state.filtered.length, width: board.clientWidth || scroll.clientWidth - 32,
    height: scroll.clientHeight, scrollTop: Math.max(0, scroll.scrollTop - 16), minimum: Number($('thumbnail-size').value), gap: WALL_GAP });
  board.style.height = `${view.totalHeight}px`;
  grid.style.gridTemplateColumns = `repeat(${view.columns}, minmax(0, 1fr))`;
  grid.style.gridAutoRows = `${view.cardHeight}px`;
  grid.style.top = `${view.top}px`;
  const range = `${view.start}:${view.end}:${view.columns}`;
  if (force || wallRange !== range) {
    const focused = document.activeElement?.closest('[data-scene-id]')?.dataset.sceneId;
    thumbnails.disconnect();
    state.rows = state.filtered.slice(view.start, view.end);
    grid.replaceChildren(...state.rows.map(sceneCard));
    wallRange = range;
    if (focused) (grid.querySelector(`[data-scene-id="${CSS.escape(focused)}"] [data-focus-id]`) || scroll).focus({ preventScroll: true });
    thumbnails.observe(board); thumbnails.observe($('scene-preview'));
  }
  $('page-range').textContent = state.filtered.length ? `正在查看 ${format(view.visibleStart + 1)}–${format(view.visibleEnd)} / ${format(state.filtered.length)} 个场景` : '0 个场景';
  renderControls();
}
function scheduleWall() {
  if (!wallFrame) wallFrame = requestAnimationFrame(() => { wallFrame = 0; renderRows(false); });
}
$('table-scroll').addEventListener('scroll', scheduleWall, { passive: true });
new ResizeObserver(() => { wallRange = ''; scheduleWall(); }).observe($('table-scroll'));
$('thumbnail-size').addEventListener('input', () => { wallRange = ''; renderRows(); });
$('sort-scenes').addEventListener('change', () => { state.sort = $('sort-scenes').value; $('table-scroll').scrollTop = 0; updateFilter(); });
$('view-tabs').addEventListener('click', (event) => {
  const button = event.target.closest('[data-view]');
  if (!button || state.busy) return;
  state.view = button.dataset.view; $('table-scroll').scrollTop = 0; updateFilter();
});
$('wall-top').addEventListener('click', () => $('table-scroll').scrollTo({ top: 0, behavior: 'smooth' }));
function addStat(list, label, value) {
  list.append(element('dt', '', label), element('dd', '', value));
}
function renderDetail() {
  const detail = $('scene-detail');
  $('scene-preview').replaceChildren();
  const scene = state.sceneById.get(state.focused);
  if (!scene) {
    detail.className = 'detail-empty';
    detail.textContent = '点击列表中的场景，查看结构与关联信息。';
    $('detail-selection').textContent = '';
    $('scene-preview').hidden = true;
    return;
  }
  const raw = state.rawSceneById.get(scene.id);
  const included = state.selected.has(scene.id);
  $('detail-selection').textContent = included ? '保留' : '排除';
  detail.className = '';
  const title = element('h4', 'detail-title', scene.title || scene.id);
  const id = element('p', 'detail-id', scene.id);
  const badge = element('span', 'status-badge detail-status', statusLabels[scene.status] || '待核对');
  badge.dataset.status = scene.status;
  const stats = element('dl', 'detail-stats');
  addStat(stats, '完整页面', format(count(scene.pages)));
  addStat(stats, '对白句数', format(scene.dialogueCount));
  addStat(stats, '确认 CG 页', format(count(scene.cgPages)));
  addStat(stats, '含画面页', format(count(scene.visualPages)));
  addStat(stats, '含动画页', format(count(scene.dynamicPages)));
  addStat(stats, '含语音页', format(count(scene.voicedPages)));
  const firstIndex = [...(raw?.pages || [])].sort((a, b) => a.order - b.order).findIndex((page) => page.id === scene.firstCgPageId);
  if (scene.firstCgPageId) addStat(stats, '首张 CG 所在页', firstIndex >= 0 ? `第 ${format(firstIndex + 1)} 页` : scene.firstCgPageId);
  detail.replaceChildren(title, id, badge, stats);
  if (scene.reason) detail.append(element('p', 'detail-reason', Array.isArray(scene.reason) ? scene.reason.join('；') : String(scene.reason)));
  if (firstIndex > 0) detail.append(element('p', 'detail-reason', `CG 前的 ${format(firstIndex)} 页也会随场景保留，维持对白与声音的上下文。`));
  const links = new Map();
  let unresolved = 0;
  for (const page of raw?.pages || []) {
    for (const link of [page.next, ...(page.choices || [])]) {
      if (!link || link.enabled === false) continue;
      const target = link.targetSceneId || (link.targetPageId ? scene.id : null);
      if (target && target !== scene.id) links.set(target, (links.get(target) || 0) + 1);
      else if (!target && (link.status === 'unresolved' || link.targetPageId)) unresolved += 1;
    }
  }
  if (links.size || unresolved) {
    const section = element('div', 'detail-links');
    section.append(element('h4', '', '场景连接'));
    let shown = 0;
    for (const [target, total] of links) {
      if (shown++ >= 8) break;
      const retained = state.selected.has(target);
      const text = `${target} · ${format(total)} 处${retained ? ' · 已保留' : ' · 目标已排除，导出时会断开'}`;
      section.append(element('p', retained ? '' : 'link-warning', text));
    }
    if (links.size > 8) section.append(element('p', '', `另有 ${format(links.size - 8)} 个目标场景；完整结果见导出报告。`));
    if (unresolved) section.append(element('p', 'link-warning', `${format(unresolved)} 处连接尚未解析，导出检查会保留相关记录。`));
    detail.append(section);
  }
  const preview = $('scene-preview');
  preview.hidden = false;
  const previewTitle = element('div', 'preview-heading');
  previewTitle.append(element('strong', '', '场景预览'), element('span', '', '首张 CG · 页面信息'));
  const previewList = element('div', 'preview-pages');
  const previewImage = thumbnails.create(scene.id, state.previews.get(scene.id));
  previewImage.classList.add('detail-thumbnail');
  previewList.append(previewImage);
  const previewPages = [...(raw?.pages || [])].sort((a, b) => a.order - b.order).slice(0, 8);
  for (const page of previewPages) {
    const item = element('div', 'preview-page');
    const visual = page.presentation?.mode === 'special' ? '特殊演出占位' : page.visualState
      ? (page.visualState.layers.filter((layer) => layer.visible !== false).map((layer) => `${layer.assetId || '待解析'} · ${layer.status}`).join('、') || '明确清屏')
      : page.visual?.assetId ? `${page.visual.assetId} · ${page.visual.status || 'unknown'}` : '无画面映射';
    const body = String(page.text?.body || '').replace(/\s+/g, ' ').trim();
    item.append(element('span', 'preview-page-number', `第 ${format(Number(page.order) + 1)} 页`), element('span', 'preview-page-text', body || '（无对白）'), element('span', 'preview-page-visual', visual));
    previewList.append(item);
  }
  if ((raw?.pages || []).length > previewPages.length) previewList.append(element('p', 'preview-more', `还有 ${format(raw.pages.length - previewPages.length)} 页；详情和导出仍按整场景保留。`));
  preview.replaceChildren(previewTitle, previewList);
  thumbnails.observe(preview);
}
function persistSelection() {
  if (!state.source) return;
  state.draftSaved = writeDraft(state.source, [...state.selected], $('output-name').value);
  $('draft-status').textContent = state.draftSaved
    ? '选择已在本标签页暂存，刷新后打开同一数据包可恢复。关闭标签页前请保存方案。'
    : '浏览器暂存不可用，刷新或关闭页面前请先保存方案。';
}
function setSelection(next, message, remember = true) {
  const selected = new Set([...next].filter((id) => state.sceneById.has(id)));
  if (selected.size === state.selected.size && [...selected].every((id) => state.selected.has(id))) {
    status('当前选择已经符合该操作。');
    return;
  }
  if (remember) {
    state.history.push(new Set(state.selected));
    if (state.history.length > 15) state.history.shift();
  }
  state.selected = selected;
  persistSelection();
  invalidatePlan();
  renderSummary();
  updateFilter();
  renderDetail();
  status(message);
}
async function loadSource(sourceUrl) {
  if (state.busy) return;
  setBusy('open');
  $('error-banner').hidden = true;
  let source;
  try {
    source = typeof sourceUrl === 'string' ? await openUrlSource(sourceUrl) : await openSource();
    if (!source) { status('已取消打开数据包。'); return; }
    status('正在分析场景结构与 CG 标记…');
    await nextPaint();
    const analysis = analyzePackage(source.package);
    const draft = readDraft(source);
    state.source?.dispose?.();
    Object.assign(state, { source, analysis, selected: new Set(draft?.selectedSceneIds ?? analysis.scenes.map((scene) => scene.id)), filter: 'all', search: '', view: 'all', sort: 'source', anchor: null, history: [], focused: analysis.scenes[0]?.id || null });
    const playerUrl = new URL('../', location.href);
    if (typeof sourceUrl === 'string') playerUrl.searchParams.set('package', new URL(sourceUrl, location.href).href);
    $('back-to-player').href = playerUrl.href;
    state.sceneById = new Map(analysis.scenes.map((scene) => [scene.id, scene]));
    state.rawSceneById = new Map(source.package.scenes.map((scene) => [scene.id, scene]));
    const assets = new Map(source.package.assets.visuals.map((asset) => [asset.id, asset]));
    state.previews = new Map(analysis.scenes.map((scene) => [scene.id, scenePreview(scene, state.rawSceneById.get(scene.id), assets)]));
    thumbnails.setSource(source);
    state.pageOwner = new Map();
    for (const scene of source.package.scenes) for (const page of scene.pages || []) state.pageOwner.set(page.id, scene.id);
    $('source-name').textContent = source.package.project?.title || source.name;
    $('source-name').title = source.name;
    $('source-meta').textContent = `${source.name} · ${format(analysis.scenes.length)} 个场景 · ${source.package.schemaVersion || '标准格式'}`;
    $('scene-total').textContent = format(analysis.scenes.length);
    $('search').value = '';
    $('sort-scenes').value = 'source'; $('table-scroll').scrollTop = 0;
    $('output-name').value = draft?.outputName || `${source.name || source.package.project?.id || 'package'}-curated`.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').slice(0, 100);
    persistSelection();
    $('progress-panel').hidden = true;
    invalidatePlan();
    renderSummary();
    updateFilter();
    renderDetail();
    status(draft
      ? `已恢复本标签页的筛选选择：保留 ${format(state.selected.size)} / ${format(analysis.scenes.length)} 个场景。`
      : `已载入 ${format(analysis.scenes.length)} 个场景，默认全部保留。先排除确认无 CG 的场景，再按需要调整。`, 'success');
  } catch (error) {
    if (source && source !== state.source) source.dispose?.();
    failure(error);
  } finally { setBusy(null); }
}
async function checkPlan() {
  if (!state.source || state.busy || !state.selected.size) return;
  setBusy('plan');
  status('正在检查页面引用、关联素材与场景连接…');
  $('error-banner').hidden = true;
  try {
    await nextPaint();
    const plan = buildSelection(state.source.package, [...state.selected]);
    state.plan = plan;
    const report = plan.report;
    const stats = $('plan-stats');
    stats.replaceChildren();
    addStat(stats, '保留场景', format(count(report.selectedScenes)));
    addStat(stats, '完整页面', format(count(report.selectedPages)));
    addStat(stats, '画面素材', format(count(report.retainedVisualAssets)));
    addStat(stats, '音频素材', format(count(report.retainedAudioAssets)));
    const severed = count(report.severedTransitions);
    addStat(stats, '断开的跨场景连接', format(severed));
    $('plan-warning').hidden = !severed;
    $('plan-warning').textContent = `${format(severed)} 处连接的目标已被排除或原先缺失。新包会在相应位置停下，完整记录随包导出。`;
    $('plan-panel').hidden = false;
    $('export-hint').textContent = '检查完成，选择导出文件夹或 ZIP，再选择保存位置';
    $('plan-panel').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    status(`导出检查完成：保留 ${format(count(report.selectedScenes))} 个完整场景，${format(count(report.retainedVisualAssets) + count(report.retainedAudioAssets))} 个关联素材。`, 'success');
  } catch (error) { failure(error); }
  finally { setBusy(null); }
}
function showProgress(progress) {
  if (typeof progress === 'string') { $('progress-detail').textContent = progress; return; }
  const phase = progress.phase || 'copy';
  $('progress-label').textContent = { preflight: '检查导出文件', copy: state.exportMode === 'zip' ? '正在压缩并写入 ZIP' : '正在复制素材', metadata: '正在写入数据包' }[phase] || '正在导出';
  const total = Number(progress.totalBytes || 0);
  const done = Number(progress.bytes || 0);
  const totalFiles = Number(progress.totalFiles || 0);
  const doneFiles = Number(progress.files || 0);
  const percent = phase === 'metadata' ? 99
    : phase === 'preflight' ? (totalFiles > 0 ? doneFiles / totalFiles * 100 : null)
    : total > 0 ? Math.min(99, done / total * 100) : totalFiles > 0 ? Math.min(99, doneFiles / totalFiles * 100) : null;
  if (percent === null) $('export-progress').removeAttribute('value');
  else $('export-progress').value = percent;
  $('progress-percent').textContent = percent === null ? '' : `${Math.floor(percent)}%`;
  const sizeDetail = phase === 'preflight' ? `已统计 ${bytes(total)}` : `${bytes(done)} / ${bytes(total)}`;
  const speed = phase === 'copy' && progress.filesPerSecond > 0
    ? ` · ${bytes(progress.bytesPerSecond)}/秒 · ${progress.filesPerSecond.toFixed(1)} 文件/秒` : '';
  const elapsed = progress.elapsedMs >= 1000 ? ` · 已用 ${Math.floor(progress.elapsedMs / 1000)} 秒` : '';
  $('progress-detail').textContent = `${format(doneFiles)} / ${format(totalFiles)} 文件 · ${sizeDetail}${speed}${elapsed}`;
}
async function exportPackage(mode = 'directory') {
  if (!state.plan || state.busy) return;
  const zip = mode === 'zip';
  const name = $('output-name').value.trim();
  if (!name) { status('请先填写输出名称。', 'error'); $('output-name').focus(); return; }
  if (/[<>:"/\\|?*\u0000-\u001f]/.test(name) || name === '.' || name === '..' || /[. ]$/.test(name)) {
    status('输出名称不能包含路径分隔符、特殊字符或结尾的点和空格。', 'error');
    $('output-name').focus(); return;
  }
  state.controller = new AbortController();
  state.exportMode = mode;
  setBusy('export');
  $('error-banner').hidden = true;
  $('export-result').hidden = true;
  $('progress-panel').hidden = false;
  $('export-progress').removeAttribute('value');
  $('progress-label').textContent = '请选择新数据包的存放位置';
  $('progress-percent').textContent = '';
  $('progress-detail').textContent = '';
  $('progress-panel').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  persistSelection();
  status(zip ? `请选择保存位置，将新建 ZIP 文件；不覆盖同名文件。`
    : `请选择保存位置，将在其中新建“${name}”并复制素材；所选位置无需包含 package.json。`);
  try {
    const result = await (zip ? exportZipSelection : exportSelection)(state.source, state.plan, { name, onProgress: showProgress, signal: state.controller.signal });
    $('export-progress').value = 100;
    $('progress-percent').textContent = '100%';
    $('progress-label').textContent = '导出完成';
    $('progress-panel').hidden = true;
    $('export-result').hidden = false;
    const destination = result.fileName || result.directoryName || name;
    $('export-result').textContent = `已导出 ${destination}。${format(count(result.files))} 个素材文件，素材原始大小 ${bytes(result.bytes)}。${zip ? '传到手机后，在 App 中选择“导入 ZIP 数据包”即可。' : '在播放器中打开这个新目录即可。'}`;
    status(`导出完成：${destination}。${zip ? '可直接在 App 中导入 ZIP。' : '可直接交给播放器打开。'}`, 'success');
  } catch (error) {
    $('progress-label').textContent = error?.name === 'AbortError' ? '导出已取消' : '导出未完成';
    failure(error);
  } finally {
    state.controller = null;
    setBusy(null);
  }
}

$('open-source').addEventListener('click', loadSource);
$('empty-open').addEventListener('click', loadSource);
$('dismiss-error').addEventListener('click', () => { $('error-banner').hidden = true; });
$('exclude-no-cg').addEventListener('click', () => {
  const next = new Set(state.selected);
  for (const scene of state.analysis.scenes) if (scene.status === 'no-cg') next.delete(scene.id);
  setSelection(next, '已排除确认无 CG 的场景。待核对项与原有手动选择已保留。');
});
$('keep-cg').addEventListener('click', () => {
  setSelection(new Set(state.analysis.scenes.filter((scene) => scene.status === 'has-cg').map((scene) => scene.id)), '已切换为仅保留确认有 CG 的场景，包括它们的全部页面。');
});
$('cg-ratio-threshold').addEventListener('change', () => {
  const value = Number($('cg-ratio-threshold').value);
  if (Number.isFinite(value)) $('cg-ratio-threshold').value = String(Math.min(100, Math.max(0, value)));
});
for (const button of document.querySelectorAll('[data-cg-ratio]')) {
  button.addEventListener('click', () => { $('cg-ratio-threshold').value = button.dataset.cgRatio; });
}
$('exclude-below-ratio').addEventListener('click', () => {
  const percent = Number($('cg-ratio-threshold').value);
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
    status('请输入 0 到 100 之间的 CG 页占比。', 'error');
    $('cg-ratio-threshold').focus();
    return;
  }
  const result = excludeBelowCgRatio(state.selected, state.analysis, percent / 100);
  const label = `${percent}%`;
  if (!result.affected.length) {
    status(`没有已选场景的明确 CG 页占比低于 ${label}；待核对场景保持不变。`);
    return;
  }
  setSelection(result.selected, `已取消 ${format(result.affected.length)} 个明确 CG 占比低于 ${label} 的场景；待核对项未自动取消。`);
});
$('dialogue-threshold').addEventListener('input', renderShortRule);
for (const button of document.querySelectorAll('[data-dialogue-threshold]')) {
  button.addEventListener('click', () => { $('dialogue-threshold').value = button.dataset.dialogueThreshold; renderShortRule(); });
}
$('exclude-short-scenes').addEventListener('click', () => {
  if (state.busy || !state.analysis) return;
  const value = $('dialogue-threshold').value.trim(), threshold = Number(value);
  if (!value || !Number.isSafeInteger(threshold) || threshold < 0) {
    status('请输入大于或等于 0 的整数句数。', 'error'); $('dialogue-threshold').focus(); return;
  }
  const result = excludeShortScenes(state.selected, state.analysis, threshold);
  if (!result.affected.length) { status(`没有已选场景少于 ${format(threshold)} 句。`); return; }
  setSelection(result.selected, `已移出 ${format(result.affected.length)} 个少于 ${format(threshold)} 句的完整场景；Ctrl+Z 可撤销。`);
});
$('reset').addEventListener('click', () => { setSelection(new Set(state.analysis.scenes.map((scene) => scene.id)), '已恢复全部场景为保留状态。'); });
function undoSelection() {
  if (!state.history.length) return;
  setSelection(state.history.pop(), '已撤销上一次选择变更。', false);
}
$('undo').addEventListener('click', undoSelection);
for (const [id, retain] of [['retain-page', true], ['exclude-page', false]]) {
  $(id).addEventListener('click', () => {
    const next = new Set(state.selected);
    for (const scene of state.filtered) retain ? next.add(scene.id) : next.delete(scene.id);
    setSelection(next, `已${retain ? '保留' : '排除'}当前筛选结果中的 ${format(state.filtered.length)} 个场景。`);
  });
}
function selectCard(id, retain, range = false) {
  const next = new Set(state.selected), end = state.filtered.findIndex((s) => s.id === id);
  const start = range ? state.filtered.findIndex((s) => s.id === state.anchor) : -1;
  const targets = start < 0 ? [id] : state.filtered.slice(Math.min(start, end), Math.max(start, end) + 1).map((s) => s.id);
  for (const target of targets) retain ? next.add(target) : next.delete(target);
  state.anchor = id; state.focused = id;
  setSelection(next, `已${retain ? '保留' : '移出'} ${format(targets.length)} 个场景；Ctrl+Z 可撤销。`);
}
$('scene-board').addEventListener('click', (event) => {
  if (state.busy) return;
  const check = event.target.closest('[data-select-id]');
  if (check) { selectCard(check.dataset.selectId, check.checked, event.shiftKey); return; }
  const move = event.target.closest('[data-toggle-id]');
  if (move) { selectCard(move.dataset.toggleId, !state.selected.has(move.dataset.toggleId), event.shiftKey); return; }
  const card = event.target.closest('[data-scene-id]');
  if (!card) return;
  state.focused = card.dataset.sceneId;
  for (const node of $('scene-grid').children) node.classList.toggle('active', node.dataset.sceneId === state.focused);
  renderDetail();
});
$('scene-board').addEventListener('dragstart', (event) => event.preventDefault());
$('status-tabs').addEventListener('click', (event) => {
  const button = event.target.closest('[data-filter]');
  if (!button || state.busy || !state.source) return;
  state.filter = button.dataset.filter;
  $('table-scroll').scrollTop = 0;
  updateFilter();
  $('table-scroll').scrollTop = 0;
});
let searchTimer;
$('search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { state.search = $('search').value; $('table-scroll').scrollTop = 0; updateFilter(); $('table-scroll').scrollTop = 0; }, 120);
});
$('clear-filters').addEventListener('click', () => {
  clearTimeout(searchTimer);
  state.search = ''; state.filter = 'all'; state.view = 'all'; $('table-scroll').scrollTop = 0; $('search').value = ''; updateFilter();
});
$('save-recipe').addEventListener('click', async () => {
  try { await saveRecipe(state.source, [...state.selected]); status('筛选方案已保存。可以之后重新载入，或用于命令行导出。', 'success'); }
  catch (error) { failure(error); }
});
$('import-recipe').addEventListener('click', async () => {
  setBusy('recipe');
  try {
    const selected = await importRecipe(state.source);
    if (selected) setSelection(new Set(selected), '已载入筛选方案，可继续手动调整。');
    else status('已取消载入筛选方案。');
  } catch (error) { failure(error); }
  finally { setBusy(null); }
});
$('build-plan').addEventListener('click', checkPlan);
$('output-name').addEventListener('input', persistSelection);
$('export-package').addEventListener('click', () => exportPackage('directory'));
$('export-zip').addEventListener('click', () => exportPackage('zip'));
$('cancel-export').addEventListener('click', () => {
  state.controller?.abort();
  $('cancel-export').disabled = true;
  status('正在取消导出，当前选择会保留。');
});
document.addEventListener('keydown', (event) => {
  const editing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && !editing && !state.busy) {
    event.preventDefault();
    undoSelection();
    return;
  }
  if (event.key === '/' && !state.busy && state.source && !editing) {
    event.preventDefault(); $('search').focus();
  }
});
window.addEventListener('beforeunload', (event) => {
  if (state.busy === 'export' || (state.source && !state.draftSaved)) { event.preventDefault(); event.returnValue = ''; }
});
window.lucide?.createIcons();
renderControls();
const requestedPackage = new URLSearchParams(window.location.search).get('package');
if (requestedPackage) loadSource(requestedPackage);
