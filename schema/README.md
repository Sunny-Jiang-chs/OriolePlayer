# CG Scene Package 1.2.0

这是播放器与游戏导出器之间的通用交换格式。导出器负责理解游戏资源和脚本；播放器只读取标准场景、页面、画面、声音和选项字段。数据包可以复制到另一台机器，不依赖原游戏安装目录。

黄鹂仓库维护这份格式。提取器生成标准包，拾景工作台筛选和导出标准包，黄鹂播放器读取标准包。工作台和播放器使用同一份 [数据模型](../format/package-model.js)。字段约束见 [JSON Schema](./cgscene-package.schema.json)。

播放器兼容 `1.0.0`、`1.1.0` 与 `1.2.0`。1.0 的场景默认按页面 `order` 阅读；1.1 / 1.2 为每页提供明确后继。1.2 增加完整显示状态和动态资源；未提供 `visualState` 的静态页沿用旧行为。下面保留可直接使用的 1.0 最小示例。

## 1.2 图层与逐页动画

`assets.visuals[].kind` 支持 `image`（省略时的默认值）、`video`、`live2d`。视频使用浏览器支持的 MP4/WebM；Live2D 使用 Cubism 3+ 的 model3.json / moc3 / motion3.json / exp3.json。旧 Cubism 2、Spine、自定义游戏插件没有通用解码保证。

每页可提供 `visualState={width,height,background,layers}`。这是进入该页时的**完整快照**：未列出的图层立即停止并移除，`layers:[]` 明确清屏，`visible:false` 的图层也移除；随后重新显示从起点播放。`visualState` 存在时覆盖旧 `visual` 的显示语义；旧字段仍必填，可保存静态预览/兼容信息，但不要将待解析模型伪装为已可用图片。`presentation.mode="special"` 优先，整页使用占位。

```json
{
  "visualState": {
    "width": 1920, "height": 1080, "background": "#000000",
    "layers": [{
      "id": "subject", "assetId": "model:1", "status": "available", "role": "event-cg",
      "x": 0, "y": 0, "width": 1920, "height": 1080,
      "rotation": 0, "opacity": 1, "zIndex": 0, "visible": true, "fit": "contain",
      "playback": {
        "instanceId": "take:1", "motion": "model/idle.motion3.json", "expression": null,
        "loop": true, "playing": true, "rate": 1, "startTime": 0,
        "parameters": {"ParamAngleX": 10}, "parts": {"PartA": 1}
      }
    }]
  }
}
```

- 设计画布默认 1920×1080，背景默认黑色。位置与尺寸使用设计画布单位；左上角为原点，绕图层中心以角度顺时针旋转，透明度 0–1。相同 zIndex 按本页图层数组顺序叠放。画布和图层内容都保持比例；contain 完整显示，cover 裁边填满，不拉伸。
- 图层默认覆盖设计画布，位置/旋转/zIndex 为 0、opacity 为 1、visible 为 true、fit 为 contain。图层 ID 在单页内唯一；available 必须引用可用资源，unresolved/missing 显示带 ID 的占位。
- `playback` 默认为 instanceId=图层 ID、loop=false、playing=true、rate=1、startTime=0、parameters/parts={}。rate 范围 0.1–4；startTime 单位为秒，是剪辑起点，不是游戏全局时间。非零起点不重演跳过的物理历史。
- 沿 `next` 或已解析选项连续阅读时，相同图层 ID、资源、instanceId、motion、expression、loop、startTime 的实例延续。改变位置、速度、playing、参数或部件不重播；改变任一实例标识项会重建。新段落也可通过显式连接延续同一实例。直接选场景、跳页、返回历史、重播本页都会重建目标快照。
- `parameters` 为 Live2D 参数绝对覆盖值，`parts` 为部件透明度 0–1。两者都在动作、表情、物理、pose 后覆盖。不在新快照中的覆盖值移除。模型缺省物理与 pose 来自 model3.json；不自动随机播放 idle、不根据音频猜口型、不执行模型附带声音或游戏脚本。
- `motion` / `expression` 是**相对 package.json 的 URI**，必须登记在该模型 dependencies 中；空值表示无动作/表情。每层一个主动作及一个表情；混合动作轨道、变量动作扩展、网格外游戏特效、摄像机时间轴和精确音画同步暂不表达。
- 视频为静音视觉轨，声音继续走 `audioEvents` / `audioState`，避免双重播放。自动阅读沿用对白和配音等待逻辑，不等待视觉剪辑结束。暂停动画只暂停视觉实例，不暂停文字自动阅读或音频；重播动画也不重触发声音。
- `image` 面向静态图；浏览器可显示 GIF/APNG，但其内部动画不受本协议播放控制。需要可控时序时使用 video 或 live2d。
- `visual.role` 的角色含义同样适用于 layers[].role。不得按模型/贴图数量推算 CG 页数。

Live2D 资源声明示例：

```json
{"id":"model:1","kind":"live2d","uri":"model/main.model3.json","status":"available",
 "dependencies":["model/main.moc3","model/texture.png","model/idle.motion3.json","model/main.physics3.json"]}
```

`dependencies` 列出完整的可迁移文件集合，包括纹理、动作、表情、物理、pose 及需保留的其他模型文件；其 URI 相对 package.json，遵循相同包内路径限制。model3.json 内的路径按模型文件目录解析，按实际文件名处理，再与依赖清单比对。不要只复制入口 JSON；重导出者须使用 `visualAssetUris()` 加上 `pageReferences()` 收集依赖。不支持 1.2 的工具应明确拒绝此版本，不可降级后丢弃依赖。

游戏脚本中间产物 `cgscene-source-extraction` 仍是提取证据层，不能只改版本号成为可播包。适配器必须确认页边界、显示提交/清除、动作生命周期及资源映射，再生成上述快照；未知关系保留为 unresolved。1.2 是播放交换格式，不执行原游戏脚本。

## 1.1 显式连接

- `scenes[].entryPageId` 可指定阅读入口；省略时从首个存储页开始。
- 1.1 每页必须有 `next`；`order` 仍用于列表、页码及手动定位，推进按 `next` 执行。
- 转移对象为 `{targetSceneId?,targetPageId,status?,audioEvents?}`。`targetPageId` 是页面 ID；跨场景目标同时写 `targetSceneId`。`next=null` 也可表示终止，绝不自动落入下一存储页。
- `status="resolved"` 表示已解析连接；`end` 配合空目标表示结束，`unresolved` 配合空目标表示暂停待核对；`choice` 配合空目标表示等待本页选项。
- 转移 `audioEvents` 在离开本页、进入目标页之前执行。选择页先执行 `next.audioEvents`，再执行所选 `choices[].audioEvents`，最后进入目标页。终点/未解析转移仍执行已确认的声音效果。
- 选项可带 `status` 与 `audioEvents`；明确结束的选项允许 `targetPageId=null,status="end"`。待核对选项禁用。
- 声音事件 `onceKey` 表示一次性动作键；在当前场景阅读会话内记录，跨明确连接保持，重新选场景重置。它不表示整个数据包永久只播放一次。
- `seekAudioState` 保存直接跳页用的声音基线，包含 BGM、辅助 `buses` 和已发生的 `onceKeys`；连续阅读只沿事件保持声音，不把此基线当作逐页重置指令。适配器应在 `source` 说明基线是否受分支歧义影响。

```json
{
  "next": {
    "targetSceneId": "scene:next",
    "targetPageId": "scene:next:page:0",
    "status": "resolved",
    "audioEvents": [{"action": "stop", "bus": "sfx:loop"}]
  }
}
```

显式连接只执行适配器已经解析的目标和声音动作；游戏变量、条件表达式和任意脚本仍在范围之外。上一页优先沿阅读历史返回；手动页码和进度条可访问存储页。

## 1.0 范围

1.0 适合静态视觉小说和按页预览的 CG 场景：每页一张最终合成画面、一段纯文本对白、页面进入时触发的声音事件，以及可选的明确分支。

1.0 不表达背景与立绘的实时图层合成、富文本排版、游戏变量求值、任意脚本状态机、逐毫秒演出时间轴或动画播放。适配器可将图层预合成为每页画面；无法准确还原的部分应保留来源信息，并使用未解析或特殊演出状态，不应伪造精确映射。

用于资源核对时，适配器可提供明确关联的事件基础图：`visual.role="event-cg"`，`source.visualState.previewMode="event-cg-base"`，并在 `source.visualState.limitations` 列出未还原的演出。播放器必须标明这是基础图预览，不能将它声称为完整合成画面。立绘差分、转场遮罩和仅供画廊解锁的资源不能因此当成事件 CG。

场景的可选 `source.eventCg={pageCount,firstPageId,firstPageOrder,resourceCount}` 用于核对统计，`firstPageOrder` 从 0 起。页级明确角色优先于统计字段；`source.catalog=true` 的资源目录不参与剧情事件 CG 筛选。

音频按页进入时执行有序的 `audioEvents`：`play` 播放，`stop` 停止，`volume` 只调整已播放通道的音量。`volume` 在 0–1 之间，`fadeMs` 可指定淡变时长。主配音使用 `bus="voice"`，每次翻页停止上一句，仅播放本页的配音事件；无配音的页不继承语音。辅助声音可使用独立通道，例如 `voice:51`，与主配音并行。

`audioState` 保存导航所需的声音快照：`bgmAssetId`、可选 `bgmVolume` 和 `bgmLoop` 指定当前 BGM，同轨跨页连续播放。可选 `buses` 对象按通道名保存辅助循环的 `{assetId,volume,loop}`，空对象明确停止此前的辅助循环；其中不包含主配音和主 BGM。快照不得拿上一页主配音给无配音页补音。

自动阅读会等待非循环主配音实际结束，播放失败或停滞时解除等待。声音事件的 `wait` 保留适配器定义的等待信息；游戏脚本中的“异步播放”不意味着自动阅读应截断配音。手动翻页会立即切换主配音并继续已有自动模式。

## 数据包布局

```text
my-scene-package/
  package.json
  media/
    image-001.webp
    bgm-001.ogg
```

`package.json` 是入口清单。所有 `uri` 都相对于这个文件所在目录，使用正斜线；不得使用绝对路径、协议 URL 或越出数据包目录的 `..` 路径。复制整个目录即可迁移。`datasets/example` 是可直接打开的完整示例。

## 最小示例

```json
{
  "schemaVersion": "1.0.0",
  "project": {
    "id": "sample-project",
    "title": "Sample Project",
    "engine": "Example Engine",
    "locale": "zh-CN"
  },
  "assets": {
    "visuals": [
      {
        "id": "visual:opening",
        "uri": "media/image-001.webp",
        "mimeType": "image/webp",
        "width": 1920,
        "height": 1080,
        "status": "available"
      }
    ],
    "audio": [
      {
        "id": "audio:theme",
        "uri": "media/bgm-001.ogg",
        "mimeType": "audio/ogg",
        "name": "Opening Theme",
        "duration": 92.5,
        "volume": 1,
        "status": "available"
      }
    ]
  },
  "scenes": [
    {
      "id": "scene:opening",
      "title": "Opening",
      "category": "Main",
      "pages": [
        {
          "id": "scene:opening:page:0",
          "order": 0,
          "text": {
            "speaker": "",
            "body": "Sample dialogue."
          },
          "visual": {
            "assetId": "visual:opening",
            "status": "available",
            "sourceKind": "page"
          },
          "audioState": {
            "bgmAssetId": "audio:theme"
          },
          "audioEvents": [
            {
              "action": "play",
              "bus": "bgm",
              "assetId": "audio:theme",
              "loop": true,
              "wait": false,
              "volume": 1
            }
          ],
          "choices": []
        }
      ]
    }
  ],
  "source": {
    "adapter": "example-adapter",
    "adapterVersion": "1.0.0"
  }
}
```

完整字段约束见 [`cgscene-package.schema.json`](./cgscene-package.schema.json)。

## 字段约定

| 路径 | 必需 | 约定 |
| --- | --- | --- |
| `schemaVersion` | 是 | `1.0.0` 或 `1.1.0`；1.1 的每页必须有 `next`。不兼容变更需要新版本。 |
| `project` | 是 | `id` 与 `title` 必需；`engine`、`locale`、`description` 可选。 |
| `assets.visuals[]` | 是 | 逐页可引用的静态画面资源，包含唯一 `id`、包内相对 `uri` 和 `status`。可附 `mimeType`、尺寸、`decoder` 与 `source`。 |
| `assets.audio[]` | 是 | 声音资源，包含唯一 `id`、相对 `uri` 和 `status`。`duration` 单位秒，`volume` 范围为 0 到 1。 |
| `scenes[]` | 是 | 场景，包含唯一 `id` 和 `pages`；`title`、`category`、`source` 可选。 |
| `pages[]` | 是 | 场景内页面。每页 `id` 唯一，`order` 为唯一非负整数；列表按 `order` 排序，1.1 阅读按 `next` 推进。 |
| `pages[].text` | 是 | `speaker` 与 `body` 都是纯字符串。旁白的 `speaker` 用空字符串；换行原样保留。 |
| `pages[].visual` | 是 | `assetId` 引用一张合成画面；未映射时使用 `null`。`status` 为 `available`、`missing` 或 `unresolved`。 |
| `pages[].audioEvents` | 是 | 页面进入时按数组顺序处理；没有事件时使用 `[]`。 |
| `pages[].choices` | 是 | 页面选项；没有分支时使用 `[]`。目标通过场景和页面 ID 表达。 |
| `source` | 否 | 适配器可在项目、场景、页面、资源上保留原游戏 ID、命令名和映射依据；通用播放器不解释这些扩展字段。 |

所有 ID 大小写敏感。`assets.visuals` 与 `assets.audio` 各自独立编号；`targetPageId` 在目标场景内解析。媒体路径只允许指向数据包内资源。`available` 表示资源已解析且包内有文件，`missing` 表示已知目标文件但文件未导出，`unresolved` 表示来源引用尚未映射到可播放资源。缺失或无法解析的素材可以保留在来源信息中，但不能伪装成可用资源。

页面 `visual.status` 使用同一组状态描述页面画面映射结果。`sourceRef` 可保留原游戏画面 key；它不等于一个已解析的资源 ID。

### 画面与特殊演出

`visual.sourceKind` 是可选来源标记：

- `page`：本页明确指定的画面。
- `inherited`：原始数据沿用此前明确指定的画面；只有来源语义确认时才使用。
- `scene-preview`：只有场景级预览图，没有本页画面。此时 `visual.assetId` 必须为 `null`，并设置 `presentation: { "mode": "special", "status": "unresolved" }`。播放器以黑屏和特殊演出标识显示，不把预览图冒充成本页 CG。

`presentation` 优先于普通画面显示，即使同页另有 `visual.assetId`，特殊占位也会隐藏该画面。`reason` 可附简短的未还原原因。普通缺图不自动等同特殊演出：只有导出器能确认演出类型，或来源字段明确表示该状态时，才使用该字段；其他缺图保留 `visual.status` 并供核对。

### 声音

`audioEvents` 的标准 `bus` 为 `bgm`、`voice`、`sfx`，辅助声音可带通道后缀；`action` 为 `play`、`stop` 或 `volume`。播放事件可带 `assetId`、`loop`、`wait`、0 到 1 的 `volume` 及 `fadeMs`。适配器应尽量显式写出 `loop`；播放器在缺省时把 BGM 视为循环，把其他通道视为单次播放。

`audioState.bgmAssetId` 是手动跳页时恢复背景音乐用的页面快照：省略该字段表示延续前页，设为 `null` 表示停止 BGM，字符串表示此页应有的 BGM。它不代替 `audioEvents`。自动翻页会等待实际主配音结束；辅助循环不会阻塞阅读。`sourceTiming` 保留原始时机值，不是通用播放器的定时执行命令。

### 分支

每个选项包含 `label` 与 `enabled`。适配器负责在导出时决定该选项是否可用；播放器不会运行游戏条件表达式。简单条件可放在 `condition` 供查看，原始条件和命令放在 `source`。

同场景目标可省略 `targetSceneId`，跨场景目标必须同时写 `targetSceneId` 与 `targetPageId`。只有页面顺序的场景按 `order` 线性前进；没有显式选项的复杂跳转、变量条件或游戏状态逻辑不属于 1.0 的通用执行范围。

## 适配器要求

每款游戏各自实现 exporter，将原始脚本与资源引用转换为本格式；不要求改造通用播放器。适配器应：

1. 为场景、页面和资源生成稳定、唯一的 ID。
2. 按游戏真实显示状态拆分页面，不把场景缩略图或场景预览图当作逐页画面。
3. 为每页输出合成静态画面；如果资源由背景和立绘组成，在导出时合成，或将无法表达的层级关系留在 `source` 并标记待还原。
4. 把对白、可解析的音频事件和明确分支转成标准字段；无法解析的命令保留在 `source`，不猜测执行结果。
5. 仅在原始格式需要时提供自定义 `decoder`。decoder 必须在播放器注册；未知格式显示待核对状态。

验证数据结构时使用 JSON Schema；网页加载器还会检查 ID、页面顺序、相对路径和资源/分支引用。选取数据包目录时，所选根目录必须直接包含 `package.json`。URL 加载使用 `?package=相对路径/package.json`。

## 扩展规则

普通线性视觉小说仍可用 1.0；需要明确段落连接时使用 1.1。只有真实样本要求分层画面、富文本或精确声音时间轴时，再设计兼容字段或提升版本；游戏专属元数据继续放在 `source`，避免把单一引擎概念写进通用核心。
