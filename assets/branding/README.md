# 黄鹂播放器品牌素材

中文名称为「黄鹂播放器」，英文名称为 **Oriole Player**。GitHub 仓库、Gradle 工程与发布文件前缀使用 `OriolePlayer`。源码标识、历史下载文件名和安装兼容约定见[开发与命名约定](../../docs/ARCHITECTURE.md)。

## 母版与平台资源

| 用途 | 文件或目录 | 规格 |
| --- | --- | --- |
| 当前母版 | [oriole-player-icon-v2.png](oriole-player-icon-v2.png) | 1024 × 1024 正方形，暖象牙背景、金色日轮、黄鸟与播放符号 |
| 设计记录 | [第二版提示词](oriole-player-icon-v2.prompt.txt)、[第一版母版](oriole-player-icon-v1.png)和[第一版提示词](oriole-player-icon-v1.prompt.txt) | 保留生成时使用的原文 |
| Web 顶部与浏览器图标 | [player/branding/](../../player/branding/) | 使用 192px 与 32px PNG，以 Lanczos 从母版缩放，四倍采样裁出半径为边长 20% 的圆角 |
| Android 自适应图标 | [oriole_launcher_canvas.png](../../android/app/src/main/res/drawable-nodpi/oriole_launcher_canvas.png) | 母版主体占 108dp 画布的 70%，边缘延展背景，前景层透明 |

替换母版时保留原始正方形，用相同规格重新导出两种 Web 图标和 Android 画布。检查圆形及圆角方形启动器遮罩，确保日轮、鸟喙与尾羽都在可见范围。

Web 标题区图标为 26px，右侧间距 9px。品牌「黄鹂」使用 15px 半粗字，功能名「播放器」使用 12px 次要文字，两者间距 6px。窄屏下品牌字收至 14px。
