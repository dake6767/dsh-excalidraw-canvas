# Excalidraw canvas

An Excalidraw editor docked in the DeepSeek Harness right sidebar. The agent and
the person edit the same `.excalidraw` document: the agent draws through tools,
you drag shapes and retype labels by hand, and each side sees the other's work.

## What it adds

- **A canvas tab in the right sidebar.** Open it from the panel's add control
  (the guide card "Excalidraw 画布"), let the agent open it by drawing, or click
  any `.excalidraw` file: a file link in the conversation and a row in the Files
  tree both open this panel at that document, anywhere in the workspace, instead
  of a text preview.

  Two registrations make that click land here, because a profile may run either
  sidebar. The tab type claims the resource address with
  `patterns: ['dsh-resource://file/**/*.excalidraw', '*.excalidraw']` — the glob
  is matched against the whole address (or the URI path), never a bare basename,
  which is why a plain `*.excalidraw` claims nothing. With
  `dsh-better-sidebar` installed the click is decided by its own file-viewer
  registry instead, so the plugin also registers an `excalidraw` viewer; its
  native-claim probe then hands the address to this panel whenever the tab type
  outranks that sidebar's editor, and the viewer takes over when it does not.
- **Selection → conversation.** The toolbar's send button renders whatever is
  selected (a group counts as all its members, and a connector whose two ends
  are both selected travels with them) to a 2× PNG and hands it to the
  conversation composer as an ordinary pending attachment, so it can be sent
  with a message. DSH's attachment layer listens for drops on `document`, so the
  picture arrives through the same path as a drag; when the composer cannot be
  reached the PNG is copied to the clipboard instead.

  A selection made **only of images** is sent as the original bytes rather than
  re-rendered: a dropped picture keeps its own `files[fileId].dataURL`, so it
  travels at its native resolution and format (png/jpeg/webp/gif — the types DSH
  accepts). Anything else is rasterized at 3×, or 4× on a Shift-click.
- **Five agent tools.** `excalidraw_read` lists canvases and reads a scene as
  nodes and arrows, `excalidraw_draw` draws a diagram from a node/arrow
  description, and `excalidraw_edit` renames, moves, recolors, deletes, and adds
  to an existing canvas. `excalidraw_add_images` embeds png/jpeg/webp/gif files - by workspace
  path or as a conversation attachment - scaling them to one shared height and keeping an
  equal gap, so a set of screenshots reads as one row or grid.
- **One document, one editor.** Both entry points - the agent opening a canvas and
  a file link or the Files tree - open the tab by its `dsh-resource://file/...`
  address, and a tab is keyed by that address. Two different keys for one file
  would mount two editors and each would save it, so the agent's open request
  carries the address and the file viewer hands a stale tab over to the canvas
  tab instead of loading a second copy.
- **Fullscreen from the toolbar.** The 全屏 button asks the right column to take
  over the window - the same pane fullscreen the sidebar's own chrome offers,
  through `sidebarRight.commandTarget()` + `toggleFullscreen`, with
  `layout.openRightbar(true, fullscreen)` as the fallback. Nothing here fakes it
  with a fixed-position overlay, so the native shortcuts and the exit path keep
  working. The toolbar's fit glyph points *in* and this one points *out*, because
  the old corner brackets read as "maximize".
- **A navigator thumbnail.** The pane is narrow, so a wide canvas is easy to get
  lost in. The bottom-right thumbnail draws blocks and polylines only - never the
  real strokes - and rebuilds only when the scene's change stamp moves, so
  following the viewport costs one rectangle. Click or drag inside it to centre
  the editor; the move is applied with `CaptureUpdateAction.NEVER`, so it never
  enters the undo stack. (Borrowed from the Obsidian plugin
  `changxi4848/excalidraw-canvas-optimizer`.)
- **Cheap change detection.** `onChange` fires once per pointer move, and the
  panel used to serialise the whole scene there to decide whether a save was
  due. It now mixes each element's `version`/`versionNonce` into one number
  (constant work per element, no allocation) and only builds the exact
  fingerprint when a save actually happens.
- **Exports are scaled.** `excalidraw_export` writes a PNG or SVG beside the
  document, at 2x by default (1x to 4x through `scale`): Excalidraw draws one
  pixel per scene unit unless it is told otherwise, so a 1x export looks soft.
- **Automatic layout.** The agent describes nodes and arrows; the browser sizes
  boxes from their labels (CJK-aware) and places them in ranked rows or columns,
  then lets Excalidraw bind and route the arrows.
- **Arrows meet the shape, not its centre.** Every endpoint is placed exactly on
  the rectangle, rounded-rectangle, ellipse, or diamond boundary, so a line never
  runs across the label it belongs to. `excalidraw_edit` with `reroute: true`
  applies the same geometry to a scene drawn earlier.
- **Loops are the exception.** A cycle edge leaves the shape towards whichever
  outer side it crosses least, runs down that lane, and turns back in, so it never
  cuts through a box; the ranking ignores it, so a retry arrow cannot drag its
  target to the bottom. The recommended modeling is still to end the branch in a
  node whose label states the action ("提示：格式错误 / 返回重试") — the shipped
  skill says so, and the tool description repeats the short version.
- **A shipped skill.** The Host half registers `excalidraw-diagrams` as a runtime
  skill, so the authoring conventions (no retry loops, diamonds as questions,
  branch labels, draw → export → inspect) reach every agent that has the skill
  registry, without depending on `skill-filesystem` or a skills directory.
- **Two-way editing.** Manual edits autosave about half a second after you stop.
  An agent operation is applied to the live editor and saved the same way.

## Moving a shape moves its label

A container's label is a separate text element, so `excalidraw_edit` re-centres it
inside the new box whenever it moves or resizes the container. Without that the
text stays where the box used to be: the box looks empty and its label appears to
belong to the neighbour.

## Wiring what is already drawn

An `excalidraw_edit` edge whose endpoint is an existing element cannot ride the
layout of the nodes the same call adds: that element sits at scene coordinates
the layout never sees. `attachCrossEdges` builds those arrows from the real
geometry of both ends after the merge, records the binding on both elements (so
the editor keeps it attached) and skips an edge whose endpoint is not a shape.
Without it the arrow collapsed into the top-right corner of the canvas.

## Groups (bands, columns, nested zones & sidebars)

`groups` lays out structured architecture and explainer diagrams: vertical
bands (`direction: "TB"`, default) sharing the widest band's width, or
side-by-side equal-height columns (`direction: "LR"`). Each container carries a
centered heading and its chips inherit a near-white surface with their parent's
border accent unless overridden. Child groups with `parent` render as 2-level
nested dashed sub-zones inside their parent band, and groups with
`side: "left" | "right"` span the full height of the main stack. An edge may
name a group id (`<id>` or `group:<id>`) to land cleanly on the container edge.

## Layouts

`excalidraw_draw` and `excalidraw_mermaid` support 15 layout strategies:
`flow` (ranked layers), `tree` (tidy hierarchy), `radial` (concentric rings),
`timeline` (reading-order axis), `matrix` (grid with `columns`), `sequence`
(participants, dashed lifelines, chronological arrows, spanning `note` pills,
and `phases` frames), `er` (entity table cards with `PK`/`FK`/`UK` badges and
native crow's foot `cardinality`), `swimlane` (cross-functional role lanes with
stage alignment and obstacle-free orthogonal elbows), `state` (start/end circles,
state `description`, and bowed bidirectional arrows), `class` (3-compartment
UML cards and native UML arrowheads), `mindmap` (XMind-style horizontal curved
branches), `quadrant` (2×2 pastel axes with collision-repelled pills), `gantt`
(section tracks, ticks, task bars, milestone diamonds, `today` marker), and
`funnel` / `pyramid` (hand-drawn trapezoids with right-side callouts).

## Mermaid input

`mermaid.js` at the package root is a dependency-free Host reader for 8 Mermaid
diagram types: `flowchart`/`graph`, `sequenceDiagram`, `erDiagram`,
`stateDiagram`/`stateDiagram-v2`, `classDiagram`, `mindmap`, `quadrantChart`,
and `gantt`. Unsupported types (`pie`, `journey`) are refused by name.

## Animation

`animate: true` writes `customData.animate = { order, duration }`: the title is
order 1, each rank is a wave from 2, and the arrows land after the last rank. The
panel does not play it; it exists for excalidraw-animate. Bound label text
elements carry no order of their own — they appear with their container.

## Style and typography

`excalidraw_draw` defaults to the authentic Excalidraw hand-drawn style
(`style: "handdrawn"` or omitted): `roughness: 1`, rounded cards, warm pastel
tints, centered `title` + optional `subtitle`, and `fontFamily: 5`
(`Excalifont`, which automatically falls back to bundled `Xiaolai` for CJK
handwriting). Pass `style: "clean"` for `roughness: 0` crisp lines and
sans-serif text. Every node accepts `fontSize`, default 20; `excalidraw_edit`
preserves existing typeface and size on rename and supports `reroute: true`.

## Files

Documents live in `excalidraw/` inside the session's working directory — the
project folder DSH shows for that conversation — so a canvas belongs to the
project it describes. Change the folder with the `directory` config field.

```
excalidraw/
  checkout-architecture.excalidraw     the scene, a standard Excalidraw file
  checkout-architecture.png            only after excalidraw_export
```

The `.excalidraw` file is the only source of truth. It opens in excalidraw.com,
the VS Code extension, or Obsidian. Exports are plain PNG/SVG.

## How the two sides talk (and background execution)

When the browser panel is actively polling `/api/ops` for the target canvas,
the Host dispatches operations to the live Excalidraw editor so manual work and
undo history stay intact. When no panel is open on that canvas (or if the panel
closes mid-flight), the Host executes `draw`, `mermaid`, `edit`, and
`add_images` immediately in pure Node.js (`lib/host-diagram.js`) and writes the
valid `.excalidraw` v2 file atomically to disk. For `excalidraw_export`, the
Host falls back to local headless Chrome/Chromium reusing `lib/client.js` and
the bundled offline fonts.

## Limits

- Headless `excalidraw_export` (when the panel is closed) requires a local
  Chrome/Chromium/Edge binary (or `EXCALIDRAW_CHROME_PATH`); all scene
  read/draw/mermaid/edit/image operations run in pure Node.js without a browser.
- Mermaid text pasted into Excalidraw's insert dialog is not supported: Mermaid,
  Cytoscape, and KaTeX are left out of the bundle, which saves about 3.4 MiB.
- Scene conflicts are reported, not merged. When another program rewrites the
  file, the panel offers "load the disk version" or "keep my canvas".
- Only straight layered layouts are computed. Ask the agent to move nodes when a
  diagram needs a hand-placed arrangement.
