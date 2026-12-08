import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { analyzePackage, buildSelection, validatePackage, safeRelativePath } from './core.js';
import { filesToCopy } from './recipe.js';
import { scenePreview } from './thumbnails.js';
import { wallWindow, orderScenes } from './wall.js';
import { exportPackage } from './cli.mjs';
import { normalizePackage } from '../format/package-model.js';

function fixture() {
  const layer = { id: 'main', role: 'event-cg', assetId: 'model', status: 'available',
    playback: { instanceId: 'continuous', motion: 'model/move.motion3.json', loop: true, parts: { Part1: 0.5 } } };
  const page = (id, order, layers) => ({ id, order, text: { speaker: '', body: 'Synthetic ♥' },
    visual: { assetId: null, status: 'unresolved' }, visualState: { layers }, next: null, choices: [], audioEvents: [] });
  const first = page('first', 0, [layer]);
  first.next = { targetPageId: 'second', status: 'resolved' };
  first.audioEvents = [{ action: 'play', bus: 'voice', assetId: 'voice' }];
  first.seekAudioState = { bgmAssetId: 'music' };
  const second = page('second', 1, [{ ...layer, id: 'main' }, { ...layer, id: 'overlay' }]);
  const clear = page('clear', 2, []);
  return { schemaVersion: '1.2.0', project: { id: 'dynamic-fixture', title: 'Synthetic dynamic fixture' },
    assets: { visuals: [
      { id: 'model', kind: 'live2d', status: 'available', uri: 'model/main.model3.json', dependencies: [
        'model/main.moc3', 'model/texture.png', 'model/move.motion3.json', 'model/extra.exp3.json', 'model/physics.json'] },
      { id: 'unused', kind: 'video', status: 'available', uri: 'unused.mp4' }
    ], audio: ['voice', 'music'].map((id) => ({ id, status: 'available', uri: `${id}.ogg` })) },
    scenes: [{ id: 'keep', pages: [first, second, clear] }, { id: 'drop', pages: [page('other', 0, [
      { id: 'video', assetId: 'unused', status: 'available', role: 'background' }
    ])] }] };
}

test('dynamic CG is counted per page, supports explicit clear and does not mutate input', () => {
  const input = fixture(), before = JSON.stringify(input);
  const analysis = analyzePackage(input);
  assert.deepEqual(analysis.scenes.map((s) => [s.status, s.cgPages, s.dynamicPages]), [['has-cg', 2, 2], ['no-cg', 0, 1]]);
  assert.equal(JSON.stringify(input), before);
  const selected = buildSelection(input, ['keep']).package;
  assert.equal(selected.schemaVersion, '1.2.0');
  assert.deepEqual(selected.scenes[0].pages, input.scenes[0].pages);
  assert.deepEqual(selected.assets.visuals.map((a) => a.id), ['model']);
  assert.doesNotThrow(() => normalizePackage(structuredClone(selected)));
  assert.equal(filesToCopy(selected, safeRelativePath).length, 8);
  const thumb = scenePreview(analysis.scenes[0], input.scenes[0], new Map(input.assets.visuals.map((a) => [a.id, a])));
  assert.equal(thumb.label, 'Live2D CG');
  assert.equal(thumb.uri, undefined); // Never decode model JSON as an image.
});

test('thumbnail snapshot retains layer layout, motions and per-page parts with distinct cache identities', () => {
  const input = fixture();
  input.assets.visuals.push({ id: 'background', uri: 'background.bin', kind: 'image', status: 'available' });
  input.scenes[0].pages[0].visualState.layers.unshift({ id: 'bg', assetId: 'background', role: 'background', status: 'available', zIndex: -1 });
  const assets = new Map(input.assets.visuals.map((a) => [a.id, a]));
  const summary = analyzePackage(input).scenes[0];
  const first = scenePreview(summary, input.scenes[0], assets);
  assert.equal(first.dynamic, true);
  assert.equal(first.snapshot.layers.length, 2);
  assert.equal(first.snapshot.layers[1].playback.motion, 'model/move.motion3.json');
  assert.equal(first.snapshot.layers[1].playback.parts.Part1, .5);
  input.scenes[0].pages[0].visualState.layers[1].playback.parts.Part1 = 0;
  const second = scenePreview(summary, input.scenes[0], assets);
  assert.notEqual(first.key, second.key);
  assert.equal(first.snapshot.layers[1].playback.parts.Part1, .5);
});

test('continuous wall covers first and last items without mounting the full scene list', () => {
  const options = { count: 10000, width: 1000, height: 700, minimum: 220, scrollTop: 0 };
  const first = wallWindow(options);
  assert.equal(first.start, 0);
  assert.ok(first.end < 100);
  const end = wallWindow({ ...options, scrollTop: first.totalHeight });
  assert.equal(end.end, 10000);
  assert.ok(end.end - end.start < 100);
  assert.ok(end.visibleStart >= end.start);
  assert.equal(wallWindow({ ...options, count: 0 }).totalHeight, 0);
  assert.equal(wallWindow({ ...options, width: 120 }).columns, 1);
  const middle = wallWindow({ ...options, scrollTop: first.totalHeight / 2 });
  assert.ok(middle.start < 5000 && middle.end > 5000);
});

test('wall sorting is stable and does not change source order', () => {
  const rows = [{ id: 'a', dialogueCount: 20 }, { id: 'b', dialogueCount: 1 }, { id: 'c', dialogueCount: 1 }];
  assert.deepEqual(orderScenes(rows, 'dialogue-asc').map((s) => s.id), ['b', 'c', 'a']);
  assert.deepEqual(rows.map((s) => s.id), ['a', 'b', 'c']);
});

test('hidden CG and failed CG mappings are not promoted to available CG', () => {
  const input = fixture();
  for (const page of input.scenes[0].pages) for (const layer of page.visualState.layers) layer.visible = false;
  assert.equal(analyzePackage(input).scenes[0].status, 'no-cg');
  input.scenes[0].pages[0].visualState.layers[0] = { id: 'missing', assetId: null, role: 'event-cg', status: 'unresolved' };
  assert.equal(analyzePackage(input).scenes[0].status, 'unknown');
});

test('unknown scenes without explicit roles preview their first available visual', () => {
  const input = {
    schemaVersion: '1.2.0',
    project: { id: 'unknown-preview', title: 'Unknown preview' },
    assets: { visuals: [{ id: 'pic', uri: 'media/pic.png', kind: 'image', status: 'available' }], audio: [] },
    scenes: [
      { id: 'unlabeled', pages: [{ id: 'p0', order: 0, text: { speaker: '', body: 'hi' },
        visual: { assetId: 'pic', status: 'available' },
        visualState: { layers: [{ id: 'l0', assetId: 'pic', status: 'available' }] },
        next: null, choices: [], audioEvents: [] }] },
      { id: 'bg-only', pages: [{ id: 'b0', order: 0, text: { speaker: '', body: 'bg' },
        visual: { assetId: 'pic', role: 'background', status: 'available' },
        visualState: { layers: [{ id: 'l0', assetId: 'pic', role: 'background', status: 'available' }] },
        next: null, choices: [], audioEvents: [] }] }
    ]
  };
  const analysis = analyzePackage(input);
  const assets = new Map(input.assets.visuals.map((a) => [a.id, a]));
  assert.deepEqual(analysis.scenes.map((s) => s.status), ['unknown', 'no-cg']);
  const first = scenePreview(analysis.scenes[0], input.scenes[0], assets);
  assert.equal(first.label, 'CG 待核对');
  assert.equal(first.caption, '首张画面 · 第 1 页（待核对）');
  assert.equal(first.snapshot.layers.length, 1);
  const second = scenePreview(analysis.scenes[1], input.scenes[1], assets);
  assert.equal(second.snapshot, undefined);
  assert.equal(second.uri, undefined);
});

test('invalid dynamic dependencies and malformed snapshots fail before copying', () => {
  for (const edit of [
    (p) => p.assets.visuals[0].dependencies.push('../escape'),
    (p) => p.scenes[0].pages[0].visualState.layers[0].playback.motion = 'not-declared.motion3.json',
    (p) => p.scenes[0].pages[0].visualState.layers = {},
    (p) => delete p.scenes[0].pages[0].next
  ]) {
    const input = fixture(); edit(input);
    assert.equal(validatePackage(input).valid, false);
  }
  const input = fixture(); input.assets.visuals[0].dependencies.push('model/TEXTURE.png');
  assert.throws(() => filesToCopy(input, safeRelativePath), /大小写冲突/);
});

test('CLI exports all model dependencies and detects a missing texture', async () => {
  const tmp = fileURLToPath(new URL('../tmp/', import.meta.url));
  await mkdir(tmp, { recursive: true });
  const task = await mkdtemp(path.join(tmp, 'organizer-dynamic-'));
  const source = path.join(task, 'source'); await mkdir(source);
  const input = fixture();
  await writeFile(path.join(source, 'package.json'), JSON.stringify(input));
  const files = filesToCopy(buildSelection(input, ['keep']).package, safeRelativePath);
  for (const file of files.filter((f) => !f.path.endsWith('texture.png'))) {
    await mkdir(path.dirname(path.join(source, file.path)), { recursive: true });
    await writeFile(path.join(source, file.path), `Synthetic dependency: ${file.path}`);
  }
  await assert.rejects(exportPackage({ input: source, mode: 'cg-only', dryRun: true }), /texture|ENOENT|缺少/);
  await writeFile(path.join(source, 'model/texture.png'), 'Synthetic bytes; no image decoded.');
  const output = path.join(task, 'selected');
  const report = await exportPackage({ input: source, output, mode: 'cg-only' });
  assert.equal(report.retainedMediaFiles, 8);
  for (const file of files) assert.ok((await stat(path.join(output, file.path))).size > 0);
  const result = JSON.parse(await readFile(path.join(output, 'package.json'), 'utf8'));
  assert.deepEqual(result.scenes[0].pages, input.scenes[0].pages);
  assert.doesNotThrow(() => normalizePackage(result));
});
