# dsh-excalidraw-canvas

[English](README.md) | 中文

把 Excalidraw 装进 DeepSeek Harness，同时给 agent 一套工具，让它读写的是
**你手上同一张画布**。左侧栏「手绘画板」是它的主页；会话里的 `.excalidraw`
文件链接、右侧 Files 树里的 `.excalidraw` 文件，点一下在右侧栏打开同一张图。
两边同时打开一张图时，后打开的那个是只读的，点「在此编辑」即可接管。

```
你：   "画一个下单架构：web → 鉴权 → 订单，订单 → 事件 → worker"
agent：excalidraw_draw(...)     →  面板自己打开并把图画出来
你：   拖一下框、改个文字                          →  自动保存
agent：excalidraw_read("checkout")  →  看到你手改的内容
agent：excalidraw_add_images([shot-1.png, shot-2.png])  →  一行排开、等间距
agent：excalidraw_edit(把 "auth" 改成 "鉴权服务")
```

## 面板能做什么

| 操作 | 说明 |
|---|---|
| 画布选择器 | 选工作区里已有的画布，或 `+` 新建一个 |
| 重新载入 | 从磁盘重读；磁盘被外部改动时弹冲突条，可选「重新载入」或「保留我的」 |
| 适应内容 | 缩放到能看到全部内容（不改变窗口） |
| 全屏 | 整个面板进浏览器全屏，工具栏保留，右上角「退出全屏」或 `Esc` 退出 |
| 保存图片 | 存到画布 `.excalidraw` 旁边，2× 分辨率、四周留 24 单位内边距（按钮旁 ▾ 选 PNG 透明底 / JPG 白底） |
| 下载图片 | 同样的图交给浏览器下载（进你的下载文件夹，同样两种格式） |
| 发送选区 | 把选中的元素渲染成图片投进对话框，停在待发送附件里由你确认 |
| 小地图 | 右下角，点/拖可移动视口，只在场景变化时重绘 |

保存与下载都遵守选中状态：**有选中就只导出选中的**（自动带上形状的文字标签，以及两端都在选区里的连线），
没有选中才导出整张画布。

## 安装

需要 DeepSeek Harness **0.2.2-rc.5**（写在 `engines.dsh` 里），从源码构建需要 Node `>=20`。
运行时不会下载任何东西：浏览器包是预构建的，React 取自页面的模块表。

```sh
dsh plugin --profile web add dsh-excalidraw-canvas@latest
```

`0.6.0` 已在 npm 上，装下来不用构建，预构建的浏览器包就在 tarball 里。从 GitHub 装也行：

```sh
dsh plugin --profile web add github:dake6767/dsh-excalidraw-canvas
```

桌面版把 `--profile web` 换成 `--profile desktop`。

装完重启 DSH，并**硬刷新浏览器**（Cmd/Ctrl+Shift+R）：客户端包 id 跟改名前的版本不同，
开着的旧标签会继续用旧包。

也可以直接在 DSH 里用**插件 → 添加插件**（即 `plugin_manager` 的 `install_bundle`），
它接受同样的 npm 名，也接受本地路径。

<details>
<summary><strong>其他安装方式</strong></summary>

```sh
# 本地目录（live link）：改完源码跑 npm run build，再禁用/启用一次
dsh plugin --profile web add /path/to/dsh-excalidraw-canvas

# 用 npm pack 打出来的 tarball
dsh plugin --profile web add ./dsh-excalidraw-canvas-0.6.0.tgz

# 直接从仓库装
dsh plugin --profile web add github:you/dsh-excalidraw-canvas
```

`dsh plugin` 把参数直接转给 profile 目录里的 pnpm，所以 `remove`、`update` 一样可用：
`dsh plugin --profile web remove dsh-excalidraw-canvas`。

配置行写在 `cordis.patch.yml`（插件 id 是 `excalidraw-canvas`），profile 自己的
`cordis.patch.yml` 可以覆盖它，例如改成 `directory: plans` 把画布存到别处。

</details>

## 目录结构

| 路径 | 作用 |
|---|---|
| `index.js` | 宿主半边：画布存储、操作队列、HTTP 路由、六个 agent 工具 |
| `mermaid.js` | `excalidraw_mermaid` 用的 Mermaid 读取器（无 DOM、无依赖） |
| `src/client/` | 浏览器半边：面板、标签类型注册、场景构建 |
| `lib/client.js` | 浏览器包（由 `scripts/build.mjs` 生成） |
| `lib/host-runtime.js` | 内置的 `defineTool` 与配置 schema（由 `scripts/build-host.mjs` 生成） |
| `lib/host-diagram.js` | 纯 Node 宿主侧画图引擎包，用于面板关闭时后台直接落盘 |
| `src/host/` | 纯 Node Excalidraw v2 序列化层 + 零依赖无头 Chrome 导出器 |
| `assets/fonts/` | Excalidraw 的手写字体，由宿主提供 |
| `locale/`、`icon.svg`、`docs/DETAIL.md` | 插件管理器的元数据 |
| `skills/excalidraw-diagrams.md` | 作图规范，运行时注册为 `excalidraw-diagrams` 技能 |

## 构建

```sh
npm install
npm run build           # 浏览器包 + 宿主运行时
npm run check:layout    # 布局计算自检（15 种布局 + 分组）
npm run check:selection # 选区推导自检（标签、连线、已删除元素）
npm run check:mermaid   # Mermaid 解析自检（8 种图型）
npm run check:headless  # 后台无面板执行与导出端到端自检
```

然后在 DSH 里安装这个目录：**插件 → 添加插件**，或让 `plugin_manager`
的 `install_bundle` 指向本目录。配置行写在 `cordis.patch.yml`。

## 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `directory` | `excalidraw` | 画布目录，相对会话工作目录 |
| `openOnDraw` | `true` | agent 画图时是否自动打开面板 |
| `applyTimeoutMs` | `8000` | 一次工具调用等待面板执行的最长时间 |
| `exportTimeoutMs` | `20000` | 一次导出等待浏览器渲染的最长时间 |

## 两边是怎么协作的（含后台执行）

当目标画布的面板**处于打开状态**（由面板每秒 `/api/ops` 心跳感知）时，宿主会把操作派发给实时编辑器执行，保留撤销栈与手动编辑状态。

当面板**未打开**（或运行在 CLI、子代理、后台任务中）时，不再干等或只排队：
- `excalidraw_draw`、`excalidraw_mermaid`、`excalidraw_edit`、`excalidraw_add_images` 会通过纯 Node 引擎（`lib/host-diagram.js`）在宿主侧**毫秒级直接执行并原子落盘**标准 `.excalidraw` v2 文档，同时在浏览器开着时仍通知侧栏自动打开。
- `excalidraw_export` 会自动回退调用本机无头 Chrome/Chromium/Edge（直接复用已打包的 `lib/client.js` 与离线字体，可通过 `EXCALIDRAW_CHROME_PATH` 指定浏览器路径），在后台直接产出 PNG / SVG。

画布文件就是普通的 `.excalidraw` 文档：excalidraw.com、VS Code 插件、Obsidian
都能直接打开。

## 作图约定

图要「论证」而不是「陈列」：把文字遮住，结构本身还得说得出这件事。完整方法论在
`skills/excalidraw-diagrams.md`——同构检验与教学检验、什么时候该上真实样例而不是占位符、
容器的成本与用字号承担层级、形状语义表、用线做结构，以及强制的
画 → 导出 → `read_image` → 修 的循环。宿主把它注册成运行时技能，在这画画就会拿到。

`excalidraw_draw` 默认采用原汁原味的 **Excalidraw 手绘风格**（默认或 `style: "handdrawn"`）：
柔和手绘抖动线条（`roughness: 1`）、圆角卡片、温和粉彩色板与同色系描边、居中主标题与可选副标题（`title`/`subtitle`），
并自动使用打包内置的 **Excalifont + Xiaolai（小赖手写体）**，中英文均呈自然手写质感。
需要极简直线风时可显式传入 `style: "clean"`。节点支持自定义 `fontSize`（主标题 30、注释 14），无需靠堆框表达层级。

`layout` 内置 **15 种专业手绘布局**：

| `layout` | 适用场景 | 核心特性 |
|---|---|---|
| `flow`（默认） | 业务流程、请求链路 | 分层排布、边界贴合箭头、循环外环绕行 |
| `tree` | 组织架构、目录树、分类体系 | 父节点居中于子节点上方、整齐层次展开 |
| `radial` | 辐射概念图 | 根节点居中、各层级按同心圆环展开 |
| `timeline` | 阶段里程碑、版本演进 | 单轴阅读顺序排列 |
| `matrix` | 方案对比、宫格矩阵 | 按最宽标签对齐的行列网格（配 `columns`） |
| `sequence` | 接口调用、协议交互时序图 | 顶部参与者 + 垂直虚线生命线、按序彩色实/虚线箭头、跨列 `note` 说明条、`phases` 阶段背景框 |
| `er` | 数据库建模、E-R 实体关系图 | 实体表卡片（`fields` 支持 `PK`/`FK`/`UK` 彩色标识与右对齐类型）+ 原生鸦足法 `cardinality` 基数箭头 |
| `swimlane` | 跨部门/跨角色泳道流程图 | 连续角色泳道（`groups`，默认横向左标题 / 支持纵向顶标题）、跨泳道阶段列对齐、四级防遮挡正交折线 |
| `state` | 订单/支付/审批状态机 | 实心起点圆（`start`）、双环终点圆（`end`）、状态行为区（`description`）、双向流转自动错开弧线 |
| `class` | UML 类图、模块接口设计 | 三段式类卡片（`stereotype`/`attributes`/`methods`）+ Excalidraw 原生 UML 关系箭头（`relation`） |
| `mindmap` | 知识拆解、方案头脑风暴 | XMind 风格水平曲线思维导图（4+ 分支自动左右均衡或 `LR` 单侧）、分支配色、3 层及以上无框下划线叶子 |
| `quadrant` | 优先级评估、四象限分析 | 四色柔和象限面板（`quadrants`）、X/Y 坐标轴（`xAxis`/`yAxis`）、数据点自动防碰撞排斥 |
| `gantt` | 版本排期、项目甘特路线图 | 左侧分组轨道、顶部日期/周次刻度 + 虚线网格、圆角任务条、菱形里程碑、`today` 当前线与防遮挡依赖折线 |
| `funnel` / `pyramid` | 转化漏斗、测试金字塔 | 闭合多边形手绘梯形（金字塔顶层为三角形）+ 右侧虚线引导指标标注（`description`） |

画之前会自动推开重叠元素，显式 `x`/`y` 永远优先。完整作图方法论注册在运行时技能 `skills/excalidraw-diagrams.md`。

## 分组容器（`groups`：分层、分栏、嵌套子区与侧边栏）

`excalidraw_draw` 的 `groups` 覆盖架构分层与多栏讲解图：
- **纵向架构分层（`direction: "TB"`，默认）** 与 **横向并列分栏（`direction: "LR"`）**：柔和粉彩圆角容器 + 居中标题，等宽（`TB`）或等高（`LR`）对齐，层间/栏间留足箭头呼吸空间。
- **2 层嵌套子区（`parent`）**：支持大框套虚线子区（如 `生产环境 VPC` 内嵌套 `公有子网` / `私有子网` / `数据子网`）。
- **全高侧边贯通栏（`side: "left" | "right"`）**：在主分层左侧或右侧挂一条纵贯全层的侧栏（如 `可观测 & 安全`、`IAM 鉴权`）。
- **同色系卡片**：分组内未指定颜色的卡片自动采用极浅微染底色 + 父分组同色描边，告别刺眼黑框；箭头可直接指向 `<groupId>` 或 `group:<groupId>`。

```json
groups: [
  { "id": "vpc", "label": "生产环境 VPC", "color": "tintGray" },
  { "id": "priv", "label": "私有子网", "color": "tintGreen", "parent": "vpc", "children": ["api", "worker"] },
  { "id": "obs", "label": "可观测 & 安全", "color": "tintTeal", "side": "right", "children": ["prom", "elk"] }
]
```

## Mermaid 转手绘 Excalidraw

`excalidraw_mermaid` 可直接将粘贴进来的 Mermaid 代码在宿主侧解析并转为手绘风格 Excalidraw 画布，原生支持 **8 大常用 Mermaid 图型**：

- `flowchart` / `graph` — `[]` `()` `(())` `{}` `[(db)]` 形状、`-->` `---` `-.->` 连线与 `|边标签|`
- `sequenceDiagram` — `participant`/`actor`、`->>>`/`-->>`/`->`、`Note over/left of/right of`、`rect`/`loop`/`alt`/`opt` 阶段框
- `erDiagram` — 实体字段块（`type name PK/FK/UK`）与鸦足法关系（`||--o{`、`||--|{`、`}|..|{` 等）
- `stateDiagram` / `stateDiagram-v2` — `[*]` 起止圆点、`state "别名" as Id`、`Id : 行为说明` 与状态流转
- `classDiagram` — `class` 定义块、`<<stereotype>>`、属性/方法、`<|--`/`<|..`/`*--`/`o--`/`-->`/`..>`
- `mindmap` — 缩进层级主题树，自动渲染为水平曲线思维导图
- `quadrantChart` — `title`、`x-axis`/`y-axis`、`quadrant-1..4` 与 `[x, y]` 散点
- `gantt` — `title`、`section`、`YYYY-MM-DD`、`Xd`/`Xw` 工期、`after <id>`、`:done`/`:active`/`:crit`/`:milestone`

不支持的类型（如 `pie`、`journey`）会明确报错说明原因；无需打包 3.4 MiB 的 Mermaid 渲染器。

## 已知限制

- 面板关闭时的后台 `excalidraw_export`（导出 PNG/SVG）需要本机安装 Chrome/Chromium/Edge（或配置 `EXCALIDRAW_CHROME_PATH`）；其余全部画图、读取、编辑、Mermaid 转换与插图操作均为纯 Node.js 执行，无需浏览器。
- PNG 默认 2×（面板按钮和 `excalidraw_export` 都是），可用 `scale: 1–4` 换倍数；
  1× 是「一个场景单位一个像素」，手绘图会显得糊。
- Mermaid 为轻量级宿主解析器，覆盖上述 8 种主流图型（暂不支持 flowchart `subgraph` 容器、`classDef` 样式、`pie`、`journey`）。
- 冲突只报告、不自动合并。
- 包里带了 Excalidraw 的字体（约 16 MB，其中 209 个 Xiaolai 分片用于中文手写体）：14.8 MB 的包换来绘制时零网络请求。
- `excalidraw_export` 始终导出整张画布，它不知道你在界面上选了什么；
  「只导出选中」是面板按钮的行为。
