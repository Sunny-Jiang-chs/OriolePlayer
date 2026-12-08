# 合成标准包的场景链路检查

`check:scene-chain` 验证现有标准包经过拾景整场景筛选后，黄鹂的真实目录加载器仍能读取清单和全部保留资源。工作台、播放器、格式定义和独立创作样例都从同一份黄鹂源码读取。

## 运行

需要 Node.js 20+。从黄鹂仓库根目录执行：

```powershell
npm run check:scene-chain
# 将完整 JSON Schema 校验作为必需项：
npm run check:scene-chain -- --require-schema
# 使用指定的现有 Python；不自动安装依赖：
npm run check:scene-chain -- --require-schema --require-animation --python python
```

所有路径从检查脚本的位置解析，不依赖命令工作目录。也可直接调用脚本：

```powershell
node ./scripts/check-scene-chain.mjs --require-schema
```

直接调用 Node 时标准输出是一个 JSON 对象；`npm run` 会先输出 npm 自己的命令提示。检查结果还保存为本次输出根目录的 `result.json`。

Python 默认使用 `PYTHON` 环境变量或 PATH 中的 `python`，通过 `-B` 禁止写入字节码。Python 和 `jsonschema` 可选：不可用时 `schema.status=skipped`、总体为 `passed-with-skips`，不会显示完整通过。`--require-schema` 将此情况视为失败。Schema 不符合、校验器执行异常或超时始终失败；超时为 20 秒。校验使用黄鹂维护的 `schema/cgscene-package.schema.json`，校验实际参与本轮检查的每一份输入和输出清单。

## 固定样例和预期结果

只读取黄鹂仓库的 `datasets/example`（独立创作、代码合成图片和 WAV）与 `datasets/animation-demo`（SDK Wanko、合成视频）。不接受任意输入目录，不扫描其他数据集，不运行原游戏，不解码/渲染/试听素材。复制与 SHA-256 校验会读取这些样例的媒体字节。

克隆后即可验证内置的 `example`。动态样例需先按照[动态页面预览](ANIMATION.md)从 Cubism SDK 生成；未生成时报告明确跳过视频和模型用例。传入 `--require-animation` 要求两个样例齐全。已存在但内容缺失或有误的样例会直接报错。身份、格式、场景、页数、文件数量与预期不符，或文件缺失/路径跳出样例时明确失败；不会自动生成、覆盖或升级样例。现有演示生成器会写入 `datasets`，因此不由本检查自动调用。

| 输出目录 | 输入格式 | 保留场景 | 场景 / 页 / 媒体文件 | 导航预期 |
| --- | --- | --- | --- | --- |
| `animation/` | 1.2.0 | `animation` | 1 / 6 / 12 | 场景内显式连接完整保留 |
| `video/` | 1.2.0 | `video` | 1 / 4 / 1 | 场景内显式连接完整保留 |
| `legacy/` | 1.0.0 | `platform`、`waiting` | 2 / 3 / 4 | 指向已排除 `crossing` 的选项置空、禁用、标记 unresolved；原目标记入报告 |

`animation` 的 12 个文件是模型入口、10 个声明依赖和背景。额外表情与页面动作也必须随包复制。固定文件数量用于及时发现样例变更；如样例有意更新，应先核对新的覆盖范围，再调整检查预期。

## 实际验证内容

- 调用 `organizer/recipe.js` 的配方创建、`organizer/cli.mjs` 的真实导出函数，再调用黄鹂的 `player/package-loader.js:loadDirectoryPackage`。
- 对源场景构造独立预期，只允许被排除结局的选项发生约定导航修复；完整比较保留场景，覆盖对白、页 ID/顺序、声音字段、来源信息、图层、实例、动作、表情、参数、清屏与有效连接。
- 从源资源表独立列出预期文件，不用导出器的复制列表验证其自身。检查精确文件集合、资源表、配方和完成报告，并比较全部复制媒体的 SHA-256。
- 用 Node `File` 对象提供真实目录文件列表，加载器创建 object URL 后逐个读取并校验字节。额外检查 model3 内引用均属于已导出的模型依赖、页面 motion/expression 可用；从内存文件列表遗漏纹理时，加载器必须在解析该 URI 时明确报缺失。
- 重放已导出配方的 dry-run，确认统计一致；对同名输出的再次导出必须拒绝覆盖，输出清单保持不变。最后重新比较两个原始清单的字节摘要。

## 输出、退出码和失败处理

每次运行只在本项目 `tmp/scene-chain-<随机后缀>/` 新建产物：每次实际运行用例的配方、标准包及 `result.json`。每个标准包含 `package.json`、`selection.json`、`selection-report.json` 和保留媒体。重复运行创建新目录，失败时保留已有产物供诊断，不自动删除。

JSON 包含 `status`、`checks`、各用例的 `cases`、`schema`、`sources` 摘要、`notVerified` 和实际 `output`/`resultFile` 路径，不打印样例对白或媒体内容。

- `passed` / 退出码 0：静态和动态检查及全部 Schema 校验通过。
- `passed-with-skips` / 退出码 0：已运行的结构交接检查通过，报告列出未安装的 Python/jsonschema 或未生成的可选动态样例。
- `failed` / 退出码 1：断言、路径、导出、加载、校验或结果保存失败；严格模式缺少 Schema 校验也失败。已经通过的用例会保留其各自状态，总体不能据此视为通过。

若在创建输出目录前失败，JSON 只写到标准输出；后续失败通常同时写入 `result.json`。以总体 `status` 和进程退出码判断成功，不以目录存在判断。

## 未覆盖和用户参与

本检查不启动浏览器、服务或 Android，不生成 ZIP、不构建播放器，不改变业务 UI。它证明目录清单与资源字节交接，不证明 WebGL、视频解码、音频调度、触控或手机导入。

现有 1.2 样例无音频，旧样例只有 BGM 和音效；这次不新增逐句配音、辅助循环、跳页声音基线、连接声音或 1.1 专用夹具。这些字段的通用保留行为有 `npm run test:organizer` 中现有合成测试覆盖，但本检查不自动运行该套测试，也不把它们记为本次通过。

用户需要预览时，先检查 `result.json` 总体通过，再使用报告给出的实际输出目录，在黄鹂的文件夹入口打开。旧包应剩两个场景，保留“留下”分支及其 BGM 停止事件；模型和视频包应分别为六页和四页。声音与视觉效果仍由用户本地核对。原始 SDK 许可及使用说明保留在输入样例，不因检查通过而改变模型授权。
