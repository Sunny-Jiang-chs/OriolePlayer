# 黄鹂播放器 · Oriole Player

黄鹂在桌面浏览器和 Android 上播放 **CG Scene Package**。同一仓库里的桌面工作台**拾景（Scenepicker）**用来预览、筛选场景，将所选场景及其画面、声音、模型另存为独立作品。可以从随仓库提供的四页带分支示例开始。

## 从源码打开示例

安装 Node.js 20 或以上，在任意目录执行以下命令。Web 端使用 Node.js 内置服务，克隆后即可启动。

```sh
git clone https://github.com/Sunny-Jiang-chs/OriolePlayer.git
cd OriolePlayer
npm start
```

| 想做的事 | 本地入口 | 在页面上做什么 |
| --- | --- | --- |
| 播放作品 | [黄鹂播放器](http://127.0.0.1:8768/) | 打开内置的「创作者模板」，逐页阅读并尝试分支。文件夹按钮可载入自己的包。 |
| 筛选、导出场景 | [拾景工作台](http://127.0.0.1:8768/organizer/index.html) | 从播放器点「拾景」可带入当前 URL 载入的包。通过文件夹按钮载入的作品需在工作台重新选择。 |
| 在手机上阅读 | [Android 安装与导入](docs/ANDROID.md) | 在「目录」中选择数据包文件夹或导入拾景导出的 ZIP。 |

Windows 也可双击 `Start.cmd` 打开播放器，或双击 `Start-Organizer.cmd` 直接打开工作台。后者默认使用端口 8780。桌面目录读写建议使用近期版本的 Chrome 或 Edge。工作台的分类规则、选择配方、目录与 ZIP 导出见[拾景使用说明](organizer/README.md)。

## 获取已发布版本

在 [GitHub Releases](https://github.com/Sunny-Jiang-chs/OriolePlayer/releases) 下载对应版本的 APK 或桌面 ZIP。历史版本 v0.3.1 的文件名以 `HuangliPlayer-` 开头，该版本的桌面包只包含播放器。当前源码生成的文件名以 `OriolePlayer-` 开头，桌面包包括黄鹂和拾景，Android 包包括播放器和内置示例。

## 播放与导出

- **播放**。点击画面、按方向键或滚动以翻页。长按画面或对白约 0.45 秒连续翻页，遇到选项或段落终点时停止。自动模式可等待当前配音结束。
- **画面和声音**。全屏按比例适配。阅读设置可调整对白框透明度。BGM 和其他声音有独立音量，浏览器可能需要一次点击才能播放。切到 Android 后台会暂停声音和自动翻页。
- **作品管理**。Android 可按目录打开，也可管理导入的 ZIP 副本、查看占用、移入回收站和恢复。桌面工作台导出时生成新的目录或 ZIP，保留原始作品。
- **动态场景**。格式 1.2 支持图像、视频、Live2D 图层，以及跨页延续的动画状态。未解析的画面或声音会显示相应提示。详见[动态预览与限制](docs/ANIMATION.md)。

## 数据包

数据包的入口是 `package.json`。媒体和模型依赖的路径都以该清单所在目录为基准。复制整个目录可迁移作品。播放器和工作台均支持 CG Scene Package 1.0、1.1 与 1.2。字段、引用和版本演进见[格式规范](schema/README.md)，可直接编辑的作品见[创作者模板](datasets/example/README.md)。

若把包放入 `datasets/my-project/`，可用 `http://127.0.0.1:8768/?package=./datasets/my-project/package.json` 直接打开。已有标准包也可用 Python 3.10 或以上打成 Android 能直接导入的 ZIP。

```sh
python scripts/package-dataset.py --input datasets/my-project --output dist/packages/my-project.cgscene.zip
```

## 接手开发

[开发与命名约定](docs/ARCHITECTURE.md)说明每项功能的源码入口、共享格式的修改方法、验证命令，以及升级兼容需要保留的历史标识。用 `npm run test:format` 检查数据模型，用 `npm run test:organizer` 检查工作台。运行、修改和验证这两款工具只需此仓库。

构建 Android 前需准备 JDK 17、Gradle 8.13 和 Android SDK 36。构建产物及校验记录位于 `dist/latest/`。详见[构建说明](docs/ANDROID.md)、[版本与归档](docs/VERSIONS.md)、[第三方组件许可](THIRD_PARTY_NOTICES.md)和[播放器品牌素材](assets/branding/README.md)。
