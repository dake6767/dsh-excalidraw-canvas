# dsh-excalidraw-canvas

[English](README.md) | [中文](README.zh.md)

Excalidraw in the DeepSeek Harness right sidebar, plus agent tools that read and
edit the same canvas you drag by hand. Clicking a `.excalidraw` file — in the
conversation, or in the right panel's Files tree — opens it here.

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

Install straight from GitHub — this works today, because the prebuilt bundle
is committed:

```sh
dsh plugin --profile web add github:dake6767/dsh-excalidraw-canvas
```

The npm release is pending (`dsh-excalidraw-canvas@0.1.0` is cut and ready);
once it is up, the same command becomes:

```sh
dsh plugin --profile web add dsh-excalidraw-canvas@latest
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
dsh plugin --profile web add ./dsh-excalidraw-canvas-0.1.0.tgz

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
| `assets/fonts/` | Excalidraw's handwriting fonts, served by the Host |
| `locale/`, `icon.svg`, `docs/DETAIL.md` | Plugin Manager metadata |
| `skills/excalidraw-diagrams.md` | Authoring guide, registered at runtime as the `excalidraw-diagrams` skill |

## Build

```sh
npm install
npm run build          # client bundle + host runtime
npm run check:layout   # layout maths self-check
npm run check:selection # selection expansion self-check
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

## How the two halves talk

The Host owns the documents and an in-memory queue of pending operations. The
panel polls that queue, applies each operation through the Excalidraw API, saves,
and acknowledges. A tool call reports "drawn" when the panel is open and "queued"
when it is not; a queued operation survives until the canvas is opened.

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

`excalidraw_draw` takes `style: "clean"` for crisp edges (technical and
presentation diagrams) or `"handdrawn"` for the sketch line and the handwriting
typeface; nodes take `fontSize`, so a hero label can be 30 and an annotation 14
without adding boxes. `layout` picks the placement — `flow` (arrows, default),
`tree` (org charts), `radial` (mind maps), `timeline` (phases), `matrix`
(comparison grids with `columns`) — and overlapping boxes are pushed apart before
the diagram is drawn, while explicit `x`/`y` always win. Arrows attach to shape edges, a cycle routes around the
outside, and a retry reads best as a terminal node whose label states the action.

The method is adapted from the community skill
[coleam00/excalidraw-diagram-skill](https://github.com/coleam00/excalidraw-diagram-skill)
(re-expressed for these tools; that repository carries no license), and the
layout ideas for the roadmap come from
[axtonliu/axton-obsidian-visual-skills](https://github.com/axtonliu/axton-obsidian-visual-skills) (MIT).

## Bands

`excalidraw_draw` takes `groups` for the layer-stack diagram people actually
draw at work: each band is a pale rectangle drawn behind its chips, sized from
them, labelled at the top-left, and the bands share the widest one's width so the
stack lines up. Chips inside a band default to white; an arrow can point at
`group:<id>` to land on the band itself; and the band plus its chips form one
Excalidraw group, so dragging any of them moves the whole band.

```json
groups: [{ "id": "ingest", "label": "数据接入层", "color": "tintGreen", "columns": 4,
           "children": ["g1", "g2", "g3", "g4"] }]
```

## Mermaid input

`excalidraw_mermaid` takes a pasted block and draws it: `flowchart`/`graph` with
`[]` `()` `(())` `{}` `[(db)]` shapes, `-->` `---` `-.->` links, and `|edge
label|`. Parsing happens on the Host, so an unsupported diagram type comes back
as an error naming what it found — `sequenceDiagram`, `classDiagram`,
`stateDiagram` and `mindmap` need lifelines or constructs this canvas does not
draw, and are refused rather than mangled. No Mermaid renderer is bundled: that
would add ~3.4 MiB for a syntax this reader handles in a few hundred lines.

## Limits

- Nothing is applied in the background; exports need the panel open.
- PNG exports render at 2x by default (the panel button and `excalidraw_export`);
  pass `scale: 1–4` for a different multiplier. A 1x PNG is one pixel per scene
  unit, which is why a hand drawing can look soft.
- Mermaid support is a reader, not the language: no subgraph containers,
  `classDef` styling, sequence/class/state diagrams.
- Conflicts are reported, not merged.
- The package ships Excalidraw's fonts (~16 MB, 209 Xiaolai shards for CJK handwriting): a 14.8 MB tarball buys offline rendering with no network call at draw time.
