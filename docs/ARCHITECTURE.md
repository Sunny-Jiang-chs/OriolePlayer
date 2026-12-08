# 黄鹂与拾景的开发约定

公开仓库 `OriolePlayer` 包含黄鹂播放器、拾景桌面工作台及两者直接使用的 CG Scene Package 格式。桌面端从同一个本地服务启动两款工具。Android 宿主使用同一份播放器与格式代码。完整功能开发和测试可以在任意名字的检出目录中进行。

## 从改动找到源码

| 修改内容 | 入口 | 验证方法 |
| --- | --- | --- |
| 包字段、资源引用、画面或声音状态 | [格式规范](../schema/README.md)、[JSON Schema](../schema/cgscene-package.schema.json)、[共享 JavaScript](../format/) | `npm run test:format`，再跑工作台测试，用示例打开两个页面 |
| 桌面与手机共用的播放逻辑 | [页面与交互](../player/app.js)、[包加载器](../player/package-loader.js)、[页面布局](../index.html) | `npm start` 后打开创作者模板，核对翻页、声音与分支 |
| 场景筛选、重导出、工作台界面 | [工作台](../organizer/)、[使用说明](../organizer/README.md) | `npm run test:organizer`，用示例导出新包并交给播放器打开 |
| Android 目录授权、ZIP 导入、作品管理 | [Android 工程](../android/)、[构建与使用](ANDROID.md) | 在仓库根运行 `.\build-android.ps1 -Variant Debug`，用 APK 导入同一示例 |
| 已符合规范的作品打成 ZIP | [打包脚本](../scripts/package-dataset.py) | 以 `datasets/example` 为输入，输出到一个新的 ZIP 路径 |

游戏提取器单独在私有仓库 `CGSceneParsers` 中维护。两边以完整的 CG Scene Package 目录交接。提取器负责解释各自来源的脚本、资源和未解析状态，拾景按整场景筛选、整理并生成新的包，黄鹂依据包中的页面、资源和分支播放。

## 修改共享格式

`format/` 存放共享模型、引用工具和图层状态逻辑，`schema/` 存放字段说明与 JSON Schema。工作台和播放器从仓库内直接导入同一份代码。在这里修改公共逻辑，两个入口下一次加载即可使用。第三方渲染和压缩库有各自的许可，见[第三方组件](../THIRD_PARTY_NOTICES.md)。

`format/package-model.js` 中的 `normalizePackage` 会排序页面并向传入对象添加索引。调用方需要保留输入清单时先复制。`package-utils.js` 定义安全相对路径、单页媒体引用及模型依赖的收集方法。`visual-state.js` 描述页面图层与跨页播放状态。工作台负责筛选过程中待修复的连接，播放器负责检查可播放的目标，业务规则各自留在所在模块。

修改字段语义时同时更新 Schema、说明、读取实现和相关测试。用旧版示例检查读取兼容，并用新包贯通拾景导出到黄鹂播放。`schemaVersion` 描述作品格式，`package.json` 的 `version` 和 Android 的 `versionName` 描述产品发行版。

可在仓库根目录运行 `npm run check:scene-chain -- --require-schema`，验证示例包、拾景导出的目录以及黄鹂的真实加载器。此命令使用 Python 的 `jsonschema` 并在 `tmp/` 生成测试数据。[交接检查说明](SCENE_CHAIN_CHECK.md)

## 名字和兼容标识

| 使用位置 | 使用的名字 |
| --- | --- |
| 中文 UI、安装名称、面向用户的文档 | 黄鹂播放器、拾景工作台 |
| 英文产品名 | Oriole Player、Scenepicker |
| GitHub 仓库、Gradle 工程、新 ZIP/APK 前缀 | `OriolePlayer` |
| npm 项目名、播放器品牌资源前缀 | `oriole-player`、`oriole-` |
| 工具之间交换的格式 | CG Scene Package，文件后缀 `.cgscene.zip` |
| 模块目录 | `player/` 播放、`organizer/` 工作台、`format/` 共享算法、`schema/` 格式规范 |

早期开发目录称为 `CGSceneStudio`，归档中还会遇到 `CGSceneStudio-` 或 `HuangliPlayer-` 文件。构建管理会识别这些历史前缀。原独立共享库称为 `CGSceneKit`，旧文档中的同步器和 `shared-lock.json` 属于此前的三仓布局。

历史导入路径 `player/vendor/cgscene/*.js` 转发到 `format/` 中的实现。新增导入直接使用 `format/`。

升级兼容依赖以下值，修改前需要设计数据迁移。

- Android 应用 ID 与 Java 包名为 `com.cgscenestudio.player`。在已有设备上覆盖安装还需要匹配的签名。
- Android 与网页层通过 `CGSceneNative` 和 `CGSceneAndroid` 通信。浏览器的音量与对白透明度使用 `cgscene-*` 存储键，Android 的作品清单位于 `packages` 偏好设置中。
- Schema 的既有 `$id` 用于识别格式。它与产品品牌独立。归档规则见[版本与构建管理](VERSIONS.md)。
