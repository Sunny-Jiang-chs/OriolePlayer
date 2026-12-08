# 第三方组件

黄鹂播放器与拾景工作台随附下列组件。

| 组件 | 版本 | 许可 | 随附许可文件 |
| --- | --- | --- | --- |
| [Lucide](https://lucide.dev/) 图标 | 0.468.0 | ISC；其中 Feather 来源部分为 MIT | [lucide-LICENSE](player/vendor/lucide-LICENSE) |
| [zip.js](https://gildas-lormeau.github.io/zip.js/) 工作台 ZIP 导出 | 2.23.0 | BSD-3-Clause | [LICENSE](organizer/vendor/zipjs/LICENSE) |

Android SDK、Gradle、Java、Node.js 和可选的 FFmpeg 由使用者单独安装，未打入播放器发行包。

`datasets/example` 是项目独立创作的示例，画面与声音由同目录的 Python 脚本合成，不包含游戏提取资源。

## Live2D 渲染

播放器和工作台使用 Cubism SDK for Web 5-r.5。两者共用 `player/vendor/cubism/` 中的 Core 和 Framework 着色器。工作台的单帧 Framework 渲染模块随 `organizer/preview/thumbnail.js` 分发。Core 和 Framework 各自的许可与 SDK 声明随项目提供。[许可文件](player/vendor/cubism/licenses/)

可选的 Wanko 动画示例在开发者本地生成，模型遵循 SDK 示例模型使用条款。
