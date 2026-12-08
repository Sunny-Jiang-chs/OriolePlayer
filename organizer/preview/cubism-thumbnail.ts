import { CubismFramework, Option } from '@framework/live2dcubismframework';
import { CubismMatrix44 } from '@framework/math/cubismmatrix44';
import { CubismUserModel } from '@framework/model/cubismusermodel';
import { CubismShaderManager_WebGL } from '@framework/rendering/cubismshader_webgl';
import { dependencyUri } from '../../format/visual-state.js';

// Organizer-only still renderer: no playback loop, no audio, no game runtime.
class ThumbnailModel extends CubismUserModel {
  gl: WebGLRenderingContext;
  textures: WebGLTexture[] = [];
  constructor(public canvas: HTMLCanvasElement) {
    super();
    this.gl = (canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: true })
      || canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: true })) as any;
    if (!this.gl) throw new Error('WebGL 不可用，无法生成模型预览');
  }
  async render(asset: any, readFile: any, layer: any, signal: AbortSignal) {
    const check = () => signal.throwIfAborted();
    const buffer = async (uri: string) => { check(); const file = await readFile(uri, { signal }); check(); return file.arrayBuffer(); };
    const settings = JSON.parse(new TextDecoder().decode(await buffer(asset.uri)));
    const refs = settings.FileReferences;
    if (!refs?.Moc || !Array.isArray(refs.Textures)) throw new Error('需要 model3.json / moc3 模型');
    const dependency = (name: string) => dependencyUri(asset, name);
    this.loadModel(await buffer(dependency(refs.Moc)), true); check();
    const model = this.getModel();
    if (!model) throw new Error('模型初始化失败');
    this.createRenderer(this.canvas.width, this.canvas.height);
    const renderer = this.getRenderer(), gl = this.gl;
    renderer.startUp(gl); renderer.setIsPremultipliedAlpha(true);
    renderer.loadShaders(new URL('../../player/vendor/cubism/shaders/', import.meta.url).href);
    const shader = CubismShaderManager_WebGL.getInstance().getShader(gl);
    const deadline = performance.now() + 10000;
    while (!shader._isShaderLoaded) {
      check();
      if (!shader._isShaderLoading || performance.now() > deadline) throw new Error('模型着色器载入失败');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    for (let i = 0; i < refs.Textures.length; i++) {
      const blob = await readFile(dependency(refs.Textures[i]), { signal }); check();
      const url = URL.createObjectURL(blob), image = new Image();
      try {
        image.src = url; await image.decode(); check();
        const texture = gl.createTexture();
        if (!texture) throw new Error('纹理初始化失败');
        this.textures.push(texture);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
        const maximum = Math.min(2048, gl.getParameter(gl.MAX_TEXTURE_SIZE));
        if (Math.max(image.naturalWidth, image.naturalHeight) > maximum) {
          const small = document.createElement('canvas');
          const scale = maximum / Math.max(image.naturalWidth, image.naturalHeight);
          small.width = Math.max(1, Math.round(image.naturalWidth * scale));
          small.height = Math.max(1, Math.round(image.naturalHeight * scale));
          small.getContext('2d')!.drawImage(image, 0, 0, small.width, small.height);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, small);
          small.width = small.height = 0;
        } else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
        renderer.bindTexture(i, texture);
      } finally { image.src = ''; URL.revokeObjectURL(url); }
    }
    for (const [field, method] of [['Physics', 'loadPhysics'], ['Pose', 'loadPose']] as const) {
      if (refs[field]) { const bytes = await buffer(dependency(refs[field])); this[method](bytes, bytes.byteLength); }
    }
    const p = layer.playback;
    if (p.motion) {
      const bytes = await buffer(p.motion), motion = this.loadMotion(bytes, bytes.byteLength, p.motion);
      if (!motion) throw new Error('动作解析失败');
      motion.setLoop(p.loop);
      const duration = motion.getLoopDuration();
      motion.setOffsetTime(p.loop && duration > 0 ? p.startTime % duration : p.startTime);
      const idsFor = (name: string) => (settings.Groups || []).filter((g: any) => g.Target === 'Parameter' && g.Name === name)
        .flatMap((g: any) => (g.Ids || []).map((id: string) => CubismFramework.getIdManager().getId(id)));
      motion.setEffectIds(idsFor('EyeBlink'), idsFor('LipSync'));
      this._motionManager.startMotionPriority(motion, true, 3);
    }
    if (p.expression) {
      const bytes = await buffer(p.expression), expression = this.loadExpression(bytes, bytes.byteLength, p.expression);
      if (!expression) throw new Error('表情解析失败');
      this._expressionManager.startMotion(expression, true);
    }
    model.saveParameters();
    let parts = Array.from({ length: model.getPartCount() }, (_, i) => model.getPartOpacityByIndex(i));
    // Sample half a second into the configured clip to get past entry fades.
    for (let step = 0; step <= 30; step++) {
      check();
      const delta = step ? p.rate / 60 : 0;
      model.loadParameters(); parts.forEach((value, i) => model.setPartOpacityByIndex(i, value));
      this._motionManager.updateMotion(model, delta); model.saveParameters();
      parts = parts.map((_, i) => model.getPartOpacityByIndex(i));
      this._expressionManager.updateMotion(model, delta);
      this._physics?.evaluate(model, delta); this._pose?.updateParameters(model, delta);
      const ids = CubismFramework.getIdManager();
      for (const [id, value] of Object.entries(p.parameters)) model.setParameterValueById(ids.getId(id), value as number);
      for (const [id, value] of Object.entries(p.parts)) model.setPartOpacityById(ids.getId(id), value as number);
      model.update();
      if (step % 10 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const w = model.getCanvasWidth(), h = model.getCanvasHeight(), scale = 2 / Math.max(w, h);
    const info = model.getModel().canvasinfo, modelMatrix = this.getModelMatrix();
    modelMatrix.loadIdentity(); modelMatrix.scale(scale, scale);
    modelMatrix.translate(-(w / 2 - info.CanvasOriginX / model.getPixelsPerUnit()) * scale,
      -(h / 2 - info.CanvasOriginY / model.getPixelsPerUnit()) * scale);
    const { width, height } = this.canvas, aspect = width / height;
    const fit = (layer.fit === 'cover' ? Math.max : Math.min)(2 / (h * scale), 2 * aspect / (w * scale));
    const matrix = new CubismMatrix44(); matrix.scale(fit / aspect, fit); matrix.multiplyByMatrix(modelMatrix);
    gl.viewport(0, 0, width, height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    renderer.setRenderState(null, [0, 0, width, height]); renderer.setMvpMatrix(matrix); renderer.drawModel();
    check();
  }
  dispose() {
    this.release();
    for (const texture of this.textures) this.gl.deleteTexture(texture);
    CubismShaderManager_WebGL.deleteInstance();
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

export async function renderCubismStill({ canvas, asset, readFile, layer, signal }: any) {
  if (!CubismFramework.isStarted()) CubismFramework.startUp(new Option());
  if (!CubismFramework.isInitialized()) CubismFramework.initialize();
  const model = new ThumbnailModel(canvas);
  try { await model.render(asset, readFile, layer, signal); return () => model.dispose(); }
  catch (error) { model.dispose(); throw error; }
}
