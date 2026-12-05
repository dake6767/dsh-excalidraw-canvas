# dsh-excalidraw-canvas

[English](README.md) | [中文](README.zh.md)

Excalidraw in DeepSeek Harness, plus agent tools that read and edit the same
canvas you drag by hand. Its home is the **Sketch canvas** entry in the left
sidebar; a `.excalidraw` file — in the conversation, or in the right panel's
Files tree — opens the same drawing in the right sidebar. When both are open on
one document the second view is read-only until you press "Edit here".

```
you:  "draw a checkout architecture: web → auth → orders, orders → events → worker"
agent: excalidraw_draw(...)  →  the panel opens and draws it
you:  [pastes a mermaid flowchart]
agent: excalidraw_mermaid(...)  →  parsed on the Host, then drawn
you:  drag a box, retype a label                       → autosaved
agent: excalidraw_read("checkout")  →  sees your manual edit
agent: excalidraw_add_images([shot-1.png, shot-2.png])  →  a row, equal gaps
agent: excalidraw_edit(rename "auth" to "Auth service")
```

## Install

Requires DeepSeek Harness **0.2.2-rc.5** (declared as `engines.dsh`) and Node
`>=20` to build from source. Nothing is fetched at runtime: the browser bundle is
prebuilt and React comes from the page's module table.

```sh
dsh plugin --profile web add dsh-excalidraw-canvas@latest
```

`0.6.0` is on npm and installs without a build step; the prebuilt browser bundle
ships inside the tarball. Installing straight from GitHub also works:

```sh
dsh plugin --profile web add github:dake6767/dsh-excalidraw-canvas
```

Substitute `--profile desktop` for the desktop app profile.

Then restart DSH and **hard-refresh the browser** (Cmd/Ctrl+Shift+R): the client
bundle id changed from the pre-rename build, so an open tab keeps the old one.

From inside DSH, **Plugins → Add plugin** (the `plugin_manager` tool's
`install_bundle`) accepts the same npm name or a path.

<details>
<summary><strong>Other install routes</strong></summary>

```sh
# Local checkout, live-linked; edit sources, then `npm run build` and re-enable
dsh plugin --profile web add /path/to/dsh-excalidraw-canvas

# A tarball built with `npm pack`
dsh plugin --profile web add ./dsh-excalidraw-canvas-0.6.0.tgz

# Straight from a repository
dsh plugin --profile web add github:you/dsh-excalidraw-canvas
```

`dsh plugin` forwards its arguments to pnpm inside the profile directory, so
`remove`, `update` and the rest work the same way:
`dsh plugin --profile web remove dsh-excalidraw-canvas`.

The bundle row lives in `cordis.patch.yml` (plugin id `excalidraw-canvas`); a
profile's own `cordis.patch.yml` can override its config, for example
`directory: plans` to keep canvases somewhere other than `excalidraw/`.

</details>

## What is in here

| Path | Role |
|---|---|
| `index.js` | Host half: canvas storage, operation queue, HTTP routes, six agent tools |
| `mermaid.js` | The Mermaid reader `excalidraw_mermaid` parses with (no DOM, no dependencies) |
| `src/client/` | Browser half: the panel, tab-type registration, scene building |
| `lib/client.js` | Built browser bundle (`scripts/build.mjs`) |
| `lib/host-runtime.js` | Vendored `defineTool` + config schema (`scripts/build-host.mjs`) |
| `lib/host-diagram.js` | Pure-Node diagram engine bundle for background execution when no panel is open |
| `src/host/` | Pure-Node Excalidraw v2 shim + zero-dependency headless Chrome PNG/SVG exporter |
| `assets/fonts/` | Excalidraw's handwriting fonts, served by the Host |
| `locale/`, `icon.svg`, `docs/DETAIL.md` | Plugin Manager metadata |
| `skills/excalidraw-diagrams.md` | Authoring guide, registered at runtime as the `excalidraw-diagrams` skill |

## Build

```sh
npm install
npm run build           # client bundle + host runtime
npm run check:layout    # layout & geometry self-check (all 15 layouts + groups)
npm run check:selection # selection expansion self-check
npm run check:mermaid   # Mermaid parser self-check (8 diagram types)
npm run check:headless  # background Host draw/edit/mermaid/export self-check
```

Then install the directory from DSH: **Plugins → Add plugin**, or point
`plugin_manager install_bundle` at this directory. The bundle row lives in
`cordis.patch.yml`.

## Configuration

| Field | Default | Meaning |
|---|---|---|
| `directory` | `excalidraw` | Canvas folder inside the session's working directory |
| `openOnDraw` | `true` | Open the panel when the agent draws |
| `applyTimeoutMs` | `8000` | How long a tool call waits for the open panel to apply |
| `exportTimeoutMs` | `20000` | How long an export waits for the browser to render |

## How the two halves talk (and background execution)

When the Excalidraw panel is actively open on the target canvas (detected from
its 1s `/api/ops` heartbeat), the Host dispatches operations to the live editor
so manual edits and the undo stack stay intact.

When the panel is **closed** (or in CLI / subagent / background mode), the Host
does **not** stall or leave operations stuck in a queue:
- `excalidraw_draw`, `excalidraw_mermaid`, `excalidraw_edit`, and
  `excalidraw_add_images` run directly on the Host in pure Node.js (~10ms via
  `lib/host-diagram.js`) and write the valid `.excalidraw` v2 document
  atomically to disk, while still signalling the sidebar to open it if a
  browser is attached.
- `excalidraw_export` automatically falls back to local headless
  Chrome/Chromium (reusing the bundled `lib/client.js` and offline fonts;
  override the binary path with `EXCALIDRAW_CHROME_PATH`).

Canvas files are ordinary `.excalidraw` documents: they open in excalidraw.com,
the VS Code extension, or Obsidian.

## Authoring conventions

A diagram has to argue, not label boxes: cover the text and the structure should
still carry the idea. `skills/excalidraw-diagrams.md` holds the method — the
isomorphism and teaching tests, when to reach for evidence instead of
placeholders, container discipline with typography doing the hierarchy, a
shape-meaning table, lines used as structure, and the mandatory
draw → export → `read_image` → fix loop. The Host registers it as a runtime
skill, so any agent drawing here gets it.

`excalidraw_draw` defaults to the authentic Excalidraw **hand-drawn style**
(`style: "handdrawn"` or omitted): sketch lines (`roughness: 1`), soft rounded
cards, warm pastel fills with harmonious coloured borders, centered `title` and
optional `subtitle`, and the bundled **Excalifont + Xiaolai** handwriting
typeface (so both Latin and CJK look hand-lettered). Pass `style: "clean"` when
you want crisp straight lines and sans-serif text. Nodes take `fontSize`, so a
hero label can be 30 and an annotation 14 without adding boxes.

`layout` chooses from **15 built-in strategies**:

| `layout` | Use it for | Highlights |
|---|---|---|
| `flow` (default) | processes, request paths | ranked layers, edge-attached arrows, outer back-edge lanes |
| `tree` | org charts, file trees, taxonomies | parent centred over children, tidy sibling rows |
| `radial` | radial concept maps | root at centre, children on concentric rings |
| `timeline` | linear milestones, releases | single reading-order axis |
| `matrix` | comparisons, 2×2/N-col grids | row-major grid sized by widest label (`columns`) |
| `sequence` | API/protocol interactions | top participants, vertical dashed lifelines, chronological coloured arrows, spanning `note` pills, `phases` frames |
| `er` | database schemas, data models | entity table cards (`fields` with `PK`/`FK`/`UK` badges & right-aligned types), native crow's foot `cardinality` |
| `swimlane` | cross-department workflows | contiguous role lanes (`groups`) with left/top headers, cross-lane stage alignment, obstacle-free orthogonal elbows |
| `state` | order/approval/task lifecycles | solid `start` dot, bullseye `end` ring, state `description` actions, non-overlapping bowed bidirectional arrows |
| `class` | UML class & interface designs | 3-compartment cards (`stereotype`/`attributes`/`methods`), native UML `relation` arrowheads |
| `mindmap` | topic breakdown, brainstorming | XMind-style horizontal curved branches (left/right balanced or `LR`), colour-coded by branch, underlined depth-3+ leaves |
| `quadrant` | priority & positioning matrices | 4 pastel quadrants (`quadrants`), X/Y axes (`xAxis`/`yAxis`), collision-repelled pills |
| `gantt` | release roadmaps, schedules | left section tracks, date/week ticks + dashed grid, task bars, milestone diamonds, `today` marker, dependency elbows |
| `funnel` / `pyramid` | conversion funnels, test pyramids | hand-drawn stacked trapezoids (or apex-to-base pyramid) with right-side `description` callouts |

Explicit `x`/`y` always win over automatic placement, and overlapping boxes are
pushed apart before the diagram is drawn.

The design method is adapted from the community skill
[coleam00/excalidraw-diagram-skill](https://github.com/coleam00/excalidraw-diagram-skill)
(re-expressed for these tools; that repository carries no license), and the
layout ideas for the roadmap come from
[axtonliu/axton-obsidian-visual-skills](https://github.com/axtonliu/axton-obsidian-visual-skills) (MIT).

## Groups (layers, columns, nested zones & sidebars)

`excalidraw_draw` takes `groups` for structured architecture and explainer
diagrams:
- **Vertical architecture layers (`direction: "TB"`, default)** or **side-by-side
  columns (`direction: "LR"`)**: pastel rounded containers with centered
  headings, equalised widths (`TB`) or heights (`LR`), and generous arrow gaps.
- **2-level nested sub-zones (`parent`)**: place dashed sub-zones inside a
  parent band (e.g. public/private/data subnets inside a VPC).
- **Full-height sidebars (`side: "left" | "right"`)**: span a cross-cutting
  column (e.g. Observability / Security / IAM) beside the main stack.
- **Harmonious child cards**: chips inside a group without an explicit `color`
  inherit a clean near-white surface with their container's matching coloured
  border; arrows can target `<groupId>` or `group:<groupId>`.

```json
groups: [
  { "id": "vpc", "label": "生产环境 VPC", "color": "tintGray" },
  { "id": "priv", "label": "私有子网", "color": "tintGreen", "parent": "vpc", "children": ["api", "worker"] },
  { "id": "obs", "label": "可观测 & 安全", "color": "tintTeal", "side": "right", "children": ["prom", "elk"] }
]
```

## Mermaid input

`excalidraw_mermaid` converts pasted Mermaid diagrams directly into hand-drawn
Excalidraw scenes on the Host, supporting **8 major Mermaid diagram types**:

- `flowchart` / `graph` — shapes (`[]`, `()`, `(())`, `{}`, `[(db)]`), links (`-->`, `---`, `-.->`), and `|edge labels|`
- `sequenceDiagram` — `participant`/`actor`, `->>>`/`-->>`/`->`, `Note over/left of/right of`, `rect`/`loop`/`alt`/`opt` phases
- `erDiagram` — entity attribute blocks (`type name PK/FK/UK`) and crow's foot links (`||--o{`, `||--|{`, `}|..|{`, etc.)
- `stateDiagram` / `stateDiagram-v2` — `[*]` start/end circles, state aliases, `: description` actions, transitions
- `classDiagram` — `class` blocks, `<<stereotype>>`, attributes/methods, `<|--`/`<|..`/`*--`/`o--`/`-->`/`..>`
- `mindmap` — indentation-based topic trees rendered as horizontal curved mindmaps
- `quadrantChart` — `title`, `x-axis`/`y-axis`, `quadrant-1..4`, and `[x, y]` data points
- `gantt` — `title`, `section`, `YYYY-MM-DD`, `Xd`/`Xw` durations, `after <id>`, `:done`/`:active`/`:crit`/`:milestone`

Unsupported types (such as `pie` or `journey`) are refused by name with a clear
error. No heavy Mermaid renderer is bundled (~3.4 MiB saved).

## Limits

- Background `excalidraw_export` (when no browser panel is open) uses a local
  Chrome/Chromium/Edge binary if installed (or `EXCALIDRAW_CHROME_PATH`); all
  scene write/read/edit/Mermaid/image tools run in pure Node.js with no browser
  required.
- PNG exports render at 2x by default (the panel button and `excalidraw_export`);
  pass `scale: 1–4` for a different multiplier. A 1x PNG is one pixel per scene
  unit, which is why a hand drawing can look soft.
- Mermaid support is a lightweight Host reader covering the 8 diagram types
  above (not full Mermaid styling such as `classDef`, flowchart `subgraph`
  containers, `pie`, or `journey`).
- Conflicts are reported, not merged.
- The package ships Excalidraw's fonts (~16 MB, 209 Xiaolai shards for CJK handwriting): a 14.8 MB tarball buys offline rendering with no network call at draw time.
