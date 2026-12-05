---
name: excalidraw-diagrams
description: Author Excalidraw diagrams in the DSH canvas panel with the excalidraw_* tools - diagrams that argue instead of label boxes, evidence over placeholders, container discipline, shape-meaning mapping, clean vs hand-drawn style, and the draw/export/inspect loop.
whenToUse: The user asks to draw, sketch, diagram, or update a flow, architecture, sequence, concept, or mind map in the Excalidraw canvas panel, refers to an existing canvas, or asks to arrange screenshots or images on the canvas.
---

# Diagramming with the Excalidraw canvas

The generator owns geometry: you describe nodes and arrows, it ranks them, sizes
boxes from their labels, and attaches every arrow to a shape edge. You own the
meaning — which shape each idea deserves, what the reader actually needs to see,
and whether the picture survives being looked at.

## The five tools

| Tool | Use it for |
|---|---|
| `excalidraw_draw` | A new diagram, or a full redraw (`mode: replace`) / addition (`mode: merge`); `groups` draws labelled bands for an architecture |
| `excalidraw_mermaid` | A pasted Mermaid `flowchart`/`graph`: parsed on the Host, so an unsupported type is refused instead of half-drawn |
| `excalidraw_read` | Learn the current nodes, ids, labels, and arrows before editing |
| `excalidraw_edit` | Rename, move, resize, recolor, delete, add nodes/arrows, set `fontSize`, or `reroute: true` after a resize. An added arrow may name an element already on the canvas; it binds to that shape's real edge |
| `excalidraw_add_images` | Screenshots, photos or exported charts, embedded from a file path or a conversation attachment |
| `excalidraw_export` | PNG or SVG next to the document, for a document or a visual check |

## A diagram argues; it does not display

Two tests decide whether the picture is worth drawing at all:

- **Isomorphism**: cover the text. Does the structure alone carry the idea? Five
  identical boxes joined by five identical arrows do not; a fan-out into three
  consumers, one of which loops back as a terminal "retry" node, does.
- **Teaching**: could someone learn a concrete thing from it — a real event
  name, an actual payload shape, the order things happen in — or does it only
  name the boxes?

### Pick the depth before drawing

| Depth | Use for | What it looks like |
|---|---|---|
| Conceptual | mental models, philosophy, a quick overview | abstract shapes, sparse labels, relationships |
| Technical | a real system, protocol, or tutorial | concrete names, sample data, real method names |

For the technical depth, look the facts up first and put them in the diagram.
"Protocol" → "Frontend" teaches nothing; `RUN_STARTED / STATE_DELTA` →
`createA2UIMessageRenderer()` teaches the design. Never invent a name you could
have checked.

### Evidence beats placeholders

A technical diagram earns its space by showing what the thing actually looks
like. This build has no syntax highlighting and no monospace switch, so evidence
is short by nature — two to four lines, exact strings:

- `{ id: "evt_9f2", type: "order.paid", amount: 4200 }` on a `gray` node whose
  label starts with a marker line, instead of a box reading "Event payload".
- The real endpoint `POST /v1/orders` instead of "API".
- A numbered sequence of real step names instead of "Step 1..4".
- A screenshot via `excalidraw_add_images` when the artifact is a UI, not text.

### Containers are a cost

Text does not need a box to be important. Default to a `text` node; wrap
something only when it is a focal point, a group boundary, or something an arrow
must attach to. Keep well under a third of your text inside containers, and
build hierarchy with size instead: `fontSize: 30` for the hero, 20 for a body
node, 14 for an annotation (`excalidraw_edit` can set it on existing elements).

## Shape, line, color

Shapes carry meaning; pick the one that mirrors the behaviour.

| Concept | Shape | Note |
|---|---|---|
| label, description, annotation, section title | `text` | free-floating; typography is enough |
| start, trigger, input, end, output | `ellipse` | soft endpoint |
| process, action, step | `rect` / `round` | the work happens here |
| yes/no question | `diamond` | one short line, `width: 320, height: 150` |
| abstract context, memory, "a conversation" | `ellipse`, overlapping | fuzzy by nature |
| hierarchy (tree, timeline) | `text` + edges with `arrow: "none"` | lines are structure, not decoration |

Colors are semantics, not decoration. The palette is fixed by the tool:

| Color | Reach for it when the node is |
|---|---|
| `green` | success, a healthy start or finish |
| `red` | error, refusal, the terminal "retry" node |
| `blue` | the system under discussion, the main path |
| `yellow` | a decision or a caution |
| `violet` | an external service, a model, something you do not control |
| `orange` | asynchronous work, a side effect, a queue |
| `teal` | a store: database, cache, log |
| `gray` | evidence, annotation, a de-emphasised aside |
| `white` | a container the reader should read through |

Style is a single switch: `style: "clean"` draws crisp edges (roughness 0) for
technical and presentation diagrams, `style: "handdrawn"` gives the sketch line
and the handwriting typeface, and leaving it out keeps the default wobbly line
with a neutral typeface. Opacity stays 100 — hierarchy comes from size, colour
and spacing, never from fading.

Lines as structure: a timeline is one `arrow: "none"` edge with small text
nodes beside it; a tree is a trunk edge plus branch edges, labels free-floating.
Give those explicit `x`/`y` via `excalidraw_edit` when the automatic layer
layout would stack them.

## Choosing the layout

Five strategies, picked by the shape of the idea rather than by taste:

| `layout` | Use it for | What it does |
|---|---|---|
| `flow` (default) | a process, a request path, a state machine | ranks the nodes along the arrows; a cycle routes outside |
| `tree` | org chart, file tree, taxonomy, "where does this live" | a parent centred over its children, siblings in a row |
| `radial` | a mind map, a concept and its facets | the first node at the centre, each level on a ring |
| `timeline` | phases, releases, a sequence of states | one line in reading order, edges drawn but not ranked |
| `matrix` | a comparison with no arrows, a 2×2, a feature grid | a grid of cells sized by the widest label; set `columns` |

Explicit `x`/`y` still win over every strategy, so a section can be pinned
afterwards with `excalidraw_edit`. Whatever the strategy, boxes that would
overlap are pushed apart before the diagram is drawn; pinned nodes are never
moved, so an overlap you placed yourself stays yours.

A pasted Mermaid block belongs to `excalidraw_mermaid`, which reads `flowchart`/
`graph` only: node labels and shapes (`[]` rect, `()` round, `(())` ellipse,
`{}` diamond, `[(db)]` a teal store), `-->`, `---`, `-.->`, and `|edge label|`.
A `sequenceDiagram` (lifelines), `classDiagram`, `stateDiagram` or `mindmap` is
refused by name — draw those by hand with `excalidraw_draw`.

## Bands: when the idea is a stack of layers

An architecture, a swimlane or a system diagram is layers, not a flow. Pass
`groups` instead of hand-placing boxes:

```json
groups: [
  { id: "access", label: "网络接入层", color: "tintOrange", children: ["gw", "lb", "ssl"] },
  { id: "ingest", label: "数据接入层", color: "tintGreen", columns: 4, children: ["g1", "g2", "g3", "g4"] }
]
```

- Each band is a pale rectangle drawn **behind** its chips, sized from them, with
  its label at the top-left. Bands stack vertically and share the widest band's
  width, so the stack lines up; give a band `width` to pin one.
- Chips inside a band default to **white** fill: the band supplies the tint, the
  chip supplies the content. Set a chip's `color` only to mark something special
  (a hot path, a queue).
- An arrow may point at a band: `{ from: "roles", to: "access" }` lands on the
  band's edge. Use this for "traffic enters this layer", and point at a chip when
  the edge is specific.
- The band and its chips share one Excalidraw group, so dragging any part of it in
  the panel moves the whole band.
- No nesting: a band takes chips, not other bands. Two levels of containers read
  worse than one.

Reach for `groups` when the reader is meant to accept a *layering*; reach for
`layout: "flow"` when they are meant to follow a *path*.

## Composition

- **Whitespace marks importance.** The hero element gets the most empty space
  around it; a crowd of equal gaps tells the reader nothing is central.
- **Every relationship needs a line.** Two boxes side by side do not imply a
  connection; if A informs B, draw the arrow.
- **One flow direction.** `direction: "LR"` for a pipeline or a request path,
  `"TB"` for a process with stages. Do not alternate per section.
- **Animation is an export aid, not a canvas effect.** `animate: true` writes
  `customData.animate` (title, then a wave per rank, then the arrows) so the file
  can be played and exported through excalidraw-animate. Do not promise the user
  that the panel itself will animate.
- **Large diagrams are built in passes.** Draw the spine first (`excalidraw_draw`),
  then add one section per `excalidraw_edit` with `addNodes`/`addEdges` and
  explicit coordinates, then wire the cross-section arrows. A single call that
  tries to lay out forty nodes reads worse than four careful passes.

## Rules that keep it readable

1. **No retry loops.** A cycle edge routes around the outside and reads badly.
   End that branch in a node whose label states the action and its return:
   `{ id: "fmt_err", label: "提示：格式错误\n返回重试", color: "red" }`.
2. **Diamonds are questions.** One short line, room to breathe. A wrapped
   two-line label in a diamond wastes most of the shape.
3. **Label the branches.** `是` / `否`, and put the error branch first when it is
   the one that needs attention.
4. **Let the layout place things** unless the user asked for an arrangement or a
   section needs pinning. `excalidraw_edit` takes explicit `x`/`y`/`width`/`height`.
5. **One language.** Labels, edge labels and the title follow the user; ids stay
   short ASCII.
6. **Images are placed, not positioned.** `excalidraw_add_images` equalises
   heights, keeps one gap, and anchors the block below what exists; use
   `layout: "grid"` with `columns` when one row would be wider than the canvas is
   tall, and raise `height` past 420 for screenshots with small text.

## Workflow

1. `excalidraw_read` when the canvas may already exist.
2. Decide the depth, and for technical work check the real names first.
3. Plan the shape per concept, then `excalidraw_draw` — `style: "clean"` for
   technical diagrams, nothing for a sketch.
4. `excalidraw_export` to PNG and `read_image` the file. **This is mandatory**:
   JSON cannot show you a cramped diamond, an arrow through a label, or a
   lopsided composition.
5. Audit what you see against the plan, then fix with `excalidraw_edit` by id.
   Two to four passes is normal; one pass is not a review.
6. Stop when the structure matches the plan, no text is clipped or overlapping,
   arrows land on the right element, and spacing is even. Then leave the
   `.excalidraw` file in place — it is the deliverable.

### What to look for when you look

Text clipped or overflowing its container · elements overlapping · an arrow
crossing a box instead of routing around it · an arrow ending in empty space ·
a label that floats without touching what it describes · uneven gaps between
things that should be even · one region crowded next to one region empty · text
too small at export size · a lopsided whole.

## Limits

- A panel that is not open only queues the operation; say so if a tool answers
  "Queued".
- Layout is layered and straight-edged, and arrows are straight lines with an
  optional label — no elbow routing. A diagram that needs hand-placed structure
  is edited with explicit `x`/`y`.
- There is no syntax highlighting, monospace, dashed fill or gradient: evidence
  is plain text on a `gray` node.
- `excalidraw_mermaid` reads a subset of Mermaid, not the language: no
  subgraphs as containers (their nodes land in the flow), no `classDef` styling,
  no sequence/class/state diagrams.
- Mermaid text is not supported by this build.

---

The design method here — visual argument, evidence artifacts, container
discipline, the render-and-fix loop — is adapted from the community skill
[coleam00/excalidraw-diagram-skill](https://github.com/coleam00/excalidraw-diagram-skill),
re-expressed for this canvas and its `excalidraw_*` tools, which lay out and
render the scene instead of hand-writing JSON. That repository ships no license,
so nothing of its wording is copied here; the ideas are credited, not lifted.
