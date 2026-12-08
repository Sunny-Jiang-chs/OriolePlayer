# 桌面与 Android 动态页面预览

CG Scene Package 1.2 增加逐页图层和跨页动画状态。播放器仍可读取 1.0 和 1.1 静态作品。字段定义见[格式规范](../schema/README.md)。

## 生成动态演示

普通播放直接使用仓库内的 Cubism 运行时。要生成额外的动态演示，请准备 Cubism SDK for Web 5-r.5（含 Wanko 示例模型）和 FFmpeg。从仓库根目录运行下列命令，将 SDK 参数换成本机路径。

```sh
npm run demo:animation -- "<Cubism SDK 目录>"
npm start
```

也可通过 `CUBISM_SDK_HOME` 指定 SDK，通过 `FFMPEG_EXE` 指定 FFmpeg。生成器默认在 PATH 中查找 FFmpeg。打开 `http://127.0.0.1:8768/?package=./datasets/animation-demo/package.json`。端口占用时可用 `node server.mjs --port 8772` 指定其他端口。

演示含两个场景、十页。Wanko 用于核对动作、表情、清屏和跨页状态，另一个场景使用 FFmpeg 合成的三秒视频。生成的目录 `datasets/animation-demo/` 被 Git 忽略。模型和 SDK 的许可见[第三方组件说明](../THIRD_PARTY_NOTICES.md)。

修改 `player/cubism/runtime.ts` 后，安装 Bun 并执行 `npm run build:cubism -- "<Cubism SDK 目录>"`，重新生成浏览器运行时和随附许可。可通过 `BUN_EXE` 指定 Bun，也可在 PATH 中提供可执行文件。生成演示后，打开 `/scripts/animation-smoke.html` 可检查实际参数变化、暂停、跨页实例、视频起点和目录导入。

## 播放行为

- 页面按 `next` 和 `choices` 连接。配音、BGM 和音效由页级声音事件控制。
- 静态图、静音视频和 Live2D 可叠放。全屏时按比例适配画面。
- 相同动画实例沿明确连接跨页延续。手动跳页或返回历史时按目标页完整快照重建图层，空图层表示清屏。
- “暂停动画 / 继续动画”控制画面，“重播本页动画”恢复该页的视觉起点。正在播放的配音与 BGM 继续。动作与物理应用后再覆盖显式参数和部件状态。
- 页面信息的“显示图层”列出资源类型、载入状态、实例和错误。 `model3` 内部依赖须在作品清单登记，目录导入时据此解析动作和纹理。
- 视频编码支持取决于浏览器或 WebView。建议 MP4 使用 H.264，WebM 使用 VP8 / VP9。要播放配套声音，可把音轨作为音频资源绑定到页级事件。

## 拾景与 Android

拾景按可见且可用的 `event-cg` 图层统计 CG 页。缩略图取首个 CG 页的完整画面，Live2D 应用页面动作、表情、参数与部件状态后取帧，视频静音取帧。工作台重导出时带上模型的全部 `dependencies`。

Android 的 ZIP 和文件夹导入会核对模型依赖。原生导入器流式扫描清单，只保存作品信息、场景页数与资源路径。WebView 播放时载入完整的作品清单。触控设备的模型更新目标为 30 帧，画布上限为 2048、像素比上限为 1.5。进入后台会停止模型绘制。大作品可先在拾景中导出要阅读的场景，再把输出目录或 ZIP 复制到手机。

## 当前支持范围

Live2D 预览需要 WebGL。当前支持一个主动作、一个表情、参数与部件覆盖、模型物理和 pose。非零 `startTime` 会定位动作，物理历史从当前位置开始计算。来源特有的多轨混合、摄像机或模型后处理可能与原作有差异。
