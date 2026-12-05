/**
 * Scene construction for the canvas panel: turns the compact diagram spec the
 * agent sends into real Excalidraw elements, and applies surgical edits.
 *
 * Excalidraw owns measurement, so every element the agent asked for is created
 * through `convertToExcalidrawElements` and normalised by `restoreElements`; this
 * module only decides where things go.
 *
 * @module dsh-excalidraw-canvas/client/diagram
 */
import { convertToExcalidrawElements, restoreElements } from '@excalidraw/excalidraw'

/** Excalidraw font family IDs: 5 (Excalifont) automatically falls back to Xiaolai for CJK. */
const FONT_HANDDRAWN = 5
const FONT_CLEAN = 2

/** Fill and stroke of one named accent, tuned for warm hand-drawn readability. */
export const PALETTE = {
  blue: { fill: '#e7f5ff', stroke: '#2b7cc4' },
  green: { fill: '#d3f9d8', stroke: '#2f9e44' },
  red: { fill: '#ffe3e3', stroke: '#c94a57' },
  yellow: { fill: '#fff3b0', stroke: '#d99b1c' },
  violet: { fill: '#f3d9fa', stroke: '#8f44ad' },
  orange: { fill: '#ffe8cc', stroke: '#d96b1f' },
  teal: { fill: '#d3f4f4', stroke: '#1c8c8c' },
  gray: { fill: '#f1f3f5', stroke: '#6c757d' },
  white: { fill: '#ffffff', stroke: '#495057' },
  // Soft pastel tints for grouped bands / columns, paired with matching borders.
  tintRed: { fill: '#fde8e8', stroke: '#c94a57' },
  tintYellow: { fill: '#fef7d6', stroke: '#e0a82e' },
  tintGreen: { fill: '#d6f5de', stroke: '#3da35d' },
  tintBlue: { fill: '#e6f4ff', stroke: '#3b82c4' },
  tintOrange: { fill: '#fff1df', stroke: '#e07a2f' },
  tintViolet: { fill: '#f0ebff', stroke: '#7c5cbf' },
  tintTeal: { fill: '#e0f7f6', stroke: '#2a9d8f' },
  tintGray: { fill: '#f3f4f6', stroke: '#8c95a1' },
}

/**
 * Ultra-soft phase background tints for sequence diagrams so lifelines, coloured
 * arrows, and inline note pills remain crisp and readable on top.
 */
const SEQUENCE_PHASE_STYLE = {
  tintBlue: { fill: '#f3f8ff', stroke: '#b8d4f4', text: '#2b5d8f' },
  tintViolet: { fill: '#f8f5ff', stroke: '#d4c2f4', text: '#5c3d99' },
  tintGreen: { fill: '#f2fbf5', stroke: '#b5e3c2', text: '#267342' },
  tintYellow: { fill: '#fffdf0', stroke: '#eed991', text: '#8f6a10' },
  tintOrange: { fill: '#fff8f0', stroke: '#f4cba3', text: '#9c4e15' },
  tintRed: { fill: '#fff5f5', stroke: '#f1bec2', text: '#99333d' },
  tintTeal: { fill: '#f0faf9', stroke: '#aee0dc', text: '#176b62' },
  tintGray: { fill: '#f8f9fa', stroke: '#d6dbe0', text: '#495057' },
}

/** Default rotating pastel accents for sequence participants & ER entities without explicit colour. */
const SEQUENCE_PARTICIPANT_CYCLE = ['blue', 'violet', 'green', 'orange', 'teal', 'red']

/** Key badge accent colours for ER entity fields (`PK`, `FK`, `UK`). */
const ER_KEY_COLOR = {
  PK: '#d96b1f',
  FK: '#2b7cc4',
  UK: '#8f44ad',
}

/** Default chip accent inside a tinted group when the chip sets no explicit color:
 * near-white tinted surface with the parent band's harmonious border colour.
 */
const GROUP_CHIP_STYLE = {
  tintRed: { fill: '#fffafa', stroke: '#c94a57' },
  tintYellow: { fill: '#fffdf5', stroke: '#d99b1c' },
  tintGreen: { fill: '#f3fcf5', stroke: '#3da35d' },
  tintBlue: { fill: '#f7fbff', stroke: '#3b82c4' },
  tintOrange: { fill: '#fffaf4', stroke: '#e07a2f' },
  tintViolet: { fill: '#faf8ff', stroke: '#7c5cbf' },
  tintTeal: { fill: '#f2fbfa', stroke: '#2a9d8f' },
  tintGray: { fill: '#ffffff', stroke: '#6c757d' },
}

/** Gap between two nodes of one rank, and between ranks. */
const SIBLING_GAP = 56
const RANK_GAP = 96
/** Ink used for headings, bare text, and labels: warm charcoal on light canvas. */
const inkOf = theme => (theme === 'dark' ? '#e9ecef' : '#2b2d30')
/** Softer ink for subtitles and edge annotations. */
const mutedInkOf = theme => (theme === 'dark' ? '#adb5bd' : '#7a828c')
/** Pencil-like neutral ink for arrows without an explicit colour. */
const arrowInkOf = theme => (theme === 'dark' ? '#ced4da' : '#495057')

/**
 * Rough size of a node from its label, fontSize and shape, with CJK characters
 * counted wider for Xiaolai / Excalifont metrics.
 * @param label - node text, possibly multi-line.
 * @param fontSize - font size in scene units, default 20.
 * @param shape - `rect`, `round`, `ellipse`, `diamond`, or `text`.
 * @returns width and height in scene pixels.
 */
function measure(label, fontSize = 20, shape = 'rect') {
  const scale = (typeof fontSize === 'number' && Number.isFinite(fontSize) ? fontSize : 20) / 20
  const lines = String(label ?? '').split('\n')
  let longest = 0
  for (const line of lines) {
    let width = 0
    for (const character of line) {
      width += (character.codePointAt(0) > 0x2e80 ? 21 : 11) * scale
    }
    longest = Math.max(longest, width)
  }
  const lineHeight = 28 * scale
  if (shape === 'text') {
    return {
      width: Math.max(40, Math.round(longest + 14 * scale)),
      height: Math.round(Math.max(24, lines.length * lineHeight + 6 * scale)),
    }
  }
  const padX = Math.round(64 * scale)
  const padY = Math.round(28 * scale)
  let width = Math.min(460, Math.max(Math.round(156 * Math.min(1, scale)), Math.round(longest + padX)))
  let height = Math.round(Math.max(Math.round(54 * scale), padY + lines.length * lineHeight))
  if (shape === 'ellipse') {
    // Excalidraw inscribes bound text inside an ellipse (~0.707 of axes).
    width = Math.min(480, Math.round(width * 1.32))
    height = Math.round(height * 1.24)
  } else if (shape === 'diamond') {
    width = Math.min(520, Math.max(240, Math.round(width * 1.45)))
    height = Math.max(120, Math.round(height * 1.45))
  }
  return { width, height }
}

/**
 * Rank every node on the acyclic part of the graph, and report the edges that
 * close a cycle.
 *
 * A depth-first pass colours nodes as it walks; an edge whose target is still on
 * the stack is a back edge and is left out of the ranking, so a retry arrow does
 * not drag its target to the bottom of the picture. The ranking itself is then a
 * plain longest-path pass over the remaining edges.
 * @param nodes - spec nodes.
 * @param edges - spec edges.
 * @returns the rank per node and the set of back edges as `from\u0000to`.
 */
function ranksOf(nodes, edges) {
  const known = new Set(nodes.map(node => node.id))
  const forward = edges.filter(edge => known.has(edge.from) && known.has(edge.to) && edge.from !== edge.to)
  const outgoing = new Map(nodes.map(node => [node.id, []]))
  for (const edge of forward) outgoing.get(edge.from).push(edge.to)
  const back = new Set()
  const state = new Map()
  const stack = []
  const walk = (start) => {
    stack.push({ id: start, index: 0 })
    state.set(start, 'open')
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]
      const targets = outgoing.get(frame.id) ?? []
      if (frame.index >= targets.length) {
        state.set(frame.id, 'closed')
        stack.pop()
        continue
      }
      const next = targets[frame.index]
      frame.index += 1
      const seen = state.get(next)
      if (seen === 'open') {
        back.add(`${frame.id}\u0000${next}`)
        continue
      }
      if (seen === 'closed') continue
      state.set(next, 'open')
      stack.push({ id: next, index: 0 })
    }
  }
  for (const node of nodes) if (state.get(node.id) === undefined) walk(node.id)

  // Longest path over the acyclic remainder: a node sits one rank below its
  // furthest upstream neighbour.
  const parents = new Map(nodes.map(node => [node.id, []]))
  for (const edge of forward) {
    if (back.has(`${edge.from}\u0000${edge.to}`)) continue
    parents.get(edge.to).push(edge.from)
  }
  const ranks = new Map()
  const visiting = new Set()
  const visit = (id) => {
    if (ranks.has(id)) return ranks.get(id)
    if (visiting.has(id)) return 0
    visiting.add(id)
    const upstream = parents.get(id) ?? []
    const rank = upstream.length === 0 ? 0 : Math.max(...upstream.map(parent => visit(parent) + 1))
    visiting.delete(id)
    ranks.set(id, rank)
    return rank
  }
  for (const node of nodes) visit(node.id)
  return { ranks, back }
}

/**
 * Place nodes in rank order and return their boxes.
 *
 * `layout` picks the strategy: `flow` is the layered pass (the default),
 * `tree` a tidy hierarchy, `radial` a mind-map around the first node,
 * `timeline` a single line, `matrix` a grid. Whatever the strategy, explicit
 * `x`/`y` are applied last, because they are absolute scene coordinates.
 * @param spec - `{ nodes, edges, direction, layout, columns }`.
 * @returns node id to `{ x, y, width, height }`, already normalised to the origin.
 */
export function layoutNodes(spec) {
  if (spec.layout === 'swimlane') return swimlaneLayout(spec).boxes
  if (spec.layout === 'gantt') return ganttLayout(spec).boxes
  if ((spec.groups ?? []).length > 0) return groupLayout(spec).boxes
  if (spec.layout === 'sequence') return sequenceLayout(spec).boxes
  if (spec.layout === 'er') return erLayout(spec)
  if (spec.layout === 'state') return stateLayout(spec)
  if (spec.layout === 'class') return classLayout(spec)
  if (spec.layout === 'mindmap') return mindmapLayout(spec).boxes
  if (spec.layout === 'quadrant') return quadrantLayout(spec).boxes
  if (spec.layout === 'funnel' || spec.layout === 'pyramid') return tieredLayout(spec).boxes
  const layout = spec.layout ?? 'flow'
  const boxes = layout === 'tree' ? treeLayout(spec)
    : layout === 'radial' ? radialLayout(spec)
      : layout === 'timeline' ? lineLayout(spec)
        : layout === 'matrix' ? matrixLayout(spec)
          : flowLayout(spec)
  settleOverlaps(boxes, spec)
  for (const node of spec.nodes ?? []) {
    const placedX = typeof node.x === 'number' && Number.isFinite(node.x) ? node.x : undefined
    const placedY = typeof node.y === 'number' && Number.isFinite(node.y) ? node.y : undefined
    if (placedX === undefined && placedY === undefined) continue
    const box = boxes.get(node.id)
    if (box === undefined) continue
    if (placedX !== undefined) box.x = placedX
    if (placedY !== undefined) box.y = placedY
  }
  return boxes
}

/**
 * Padding inside a band/column, the strip reserved for its centered heading,
 * and the breathing room between bands, columns, and chips.
 */
const BAND_PAD = 26
const BAND_HEAD = 40
const BAND_GAP_TB = 88
const BAND_GAP_LR = 112
const BAND_GAP_X = 28
const BAND_GAP_Y = 24
const BAND_EDGE_GAP_Y = 54
const BAND_LABELLED_EDGE_GAP_Y = 72
const BAND_SUB_GAP = 24
const BAND_SIDE_GAP = 116

/**
 * Lay out grouped bands (TB) or side-by-side columns (LR), with optional
 * 2-level nested sub-zones (`group.parent`) and full-height side bars
 * (`group.side: "left" | "right"`).
 * @param spec - `{ nodes, edges, groups, direction }`.
 * @returns `{ boxes, bands, nestedIds }`, keyed by id.
 */
function groupLayout(spec) {
  const nodes = spec.nodes ?? []
  const edges = spec.edges ?? []
  const groups = spec.groups ?? []
  const horizontal = spec.direction === 'LR'
  const byId = new Map(nodes.map(node => [node.id, node]))
  const groupById = new Map(groups.map(group => [group.id, group]))
  const edgeBetween = new Map()
  for (const edge of edges) {
    const key = `${edge.from}\u0000${edge.to}`
    const existing = edgeBetween.get(key)
    if (existing === undefined || (edge.label && !existing.label)) edgeBetween.set(key, edge)
  }
  const boxes = new Map()
  const bands = new Map()
  const owned = new Set()
  const nestedIds = new Set()

  // Partition into main top-level groups, nested sub-groups, and side spanning bars.
  const subgroupsByParent = new Map()
  const leftSides = []
  const rightSides = []
  const mainGroups = []
  for (const group of groups) {
    if (typeof group.parent === 'string' && group.parent !== '' && groupById.has(group.parent)) {
      nestedIds.add(group.id)
      if (!subgroupsByParent.has(group.parent)) subgroupsByParent.set(group.parent, [])
      subgroupsByParent.get(group.parent).push(group)
    } else if (group.side === 'left') {
      leftSides.push(group)
    } else if (group.side === 'right') {
      rightSides.push(group)
    } else {
      mainGroups.push(group)
    }
  }

  /** Lay out one leaf group's chips at local origin (0, 0). */
  const layoutLeafChips = (group, defaultColumns, equaliseWidth = false) => {
    const kids = (group.children ?? []).map(id => byId.get(id)).filter(node => node !== undefined)
    for (const kid of kids) owned.add(kid.id)
    if (kids.length === 0) return { kids, localBoxes: new Map(), innerWidth: 0, innerHeight: 0, width: 200, height: BAND_HEAD + BAND_PAD * 2 }
    const columns = Math.max(1, Math.min(group.columns ?? defaultColumns, 6))
    const rawSizes = kids.map(kid => sizeOf(kid))
    let sizes = rawSizes
    if (equaliseWidth) {
      const regularWidths = kids
        .map((kid, i) => (kid.width === undefined && (kid.shape ?? 'rect') !== 'ellipse' && kid.shape !== 'diamond' && kid.shape !== 'text' ? rawSizes[i].width : 0))
        .filter(w => w > 0)
      const uniform = regularWidths.length > 1 ? Math.max(...regularWidths) : 0
      if (uniform > 0) {
        sizes = kids.map((kid, i) => {
          const base = rawSizes[i]
          if (kid.width === undefined && (kid.shape ?? 'rect') !== 'ellipse' && kid.shape !== 'diamond' && kid.shape !== 'text') {
            return { width: uniform, height: base.height }
          }
          return base
        })
      }
    }
    const columnWidths = new Array(columns).fill(0)
    const rowHeights = []
    kids.forEach((kid, index) => {
      const col = index % columns
      const row = Math.floor(index / columns)
      columnWidths[col] = Math.max(columnWidths[col], sizes[index].width)
      rowHeights[row] = Math.max(rowHeights[row] ?? 0, sizes[index].height)
    })
    if (columns === 1) {
      const headingW = measure(group.label ?? '', 18, 'text').width + 28
      columnWidths[0] = Math.max(columnWidths[0], headingW, 180)
      sizes = kids.map((kid, index) => {
        const base = sizes[index]
        const compact = typeof kid.width === 'number'
          || (typeof kid.fontSize === 'number' && kid.fontSize <= 16)
          || kid.shape === 'ellipse' || kid.shape === 'diamond' || kid.shape === 'text'
        return !compact ? { width: columnWidths[0], height: base.height } : base
      })
    }
    const rows = Math.ceil(kids.length / columns)
    const innerWidth = columnWidths.reduce((sum, w) => sum + w, 0) + BAND_GAP_X * (columns - 1)
    const innerHeight = rowHeights.reduce((sum, h) => sum + h, 0) + BAND_GAP_Y * (rows - 1)
    const localBoxes = new Map()
    kids.forEach((kid, index) => {
      const col = index % columns
      const row = Math.floor(index / columns)
      const x = BAND_PAD
        + columnWidths.slice(0, col).reduce((sum, w) => sum + w + BAND_GAP_X, 0)
        + (columnWidths[col] - sizes[index].width) / 2
      const y = BAND_HEAD + BAND_PAD
        + rowHeights.slice(0, row).reduce((sum, h) => sum + h + BAND_GAP_Y, 0)
        + (rowHeights[row] - sizes[index].height) / 2
      localBoxes.set(kid.id, { x, y, width: sizes[index].width, height: sizes[index].height })
    })
    const width = typeof group.width === 'number' && Number.isFinite(group.width) ? group.width : innerWidth + BAND_PAD * 2
    const height = BAND_HEAD + innerHeight + BAND_PAD * 2
    const slackX = Math.max(0, (width - (innerWidth + BAND_PAD * 2)) / 2)
    if (slackX > 0) for (const b of localBoxes.values()) b.x += slackX
    return { kids, localBoxes, innerWidth, innerHeight, width, height }
  }

  const laidOut = []

  if (horizontal) {
    // Side-by-side column cards (e.g. Problem -> Workflow -> Outcome).
    let cursorX = 0
    for (const group of mainGroups) {
      const subs = subgroupsByParent.get(group.id) ?? []
      if (subs.length > 0) {
        // Vertical stack of sub-zones inside one LR column.
        const subLayouts = subs.map(sub => ({ sub, plan: layoutLeafChips(sub, 1, true) }))
        const maxSubW = Math.max(220, ...subLayouts.map(entry => entry.plan.width))
        let subY = BAND_HEAD + BAND_PAD
        const ownedSubIds = []
        for (const entry of subLayouts) {
          const sx = cursorX + BAND_PAD
          const sw = maxSubW
          const sh = entry.plan.height
          const slack = Math.max(0, (sw - entry.plan.width) / 2)
          bands.set(`group:${entry.sub.id}`, { x: sx, y: subY, width: sw, height: sh })
          for (const [kidId, local] of entry.plan.localBoxes) {
            boxes.set(kidId, { x: sx + slack + local.x, y: subY + local.y, width: local.width, height: local.height })
            ownedSubIds.push(kidId)
          }
          subY += sh + BAND_SUB_GAP
        }
        const bandWidth = maxSubW + BAND_PAD * 2
        const bandHeight = subY - BAND_SUB_GAP + BAND_PAD
        laidOut.push({ group, kids: ownedSubIds.map(id => byId.get(id)).filter(Boolean), columns: 1, rows: 1, innerWidth: maxSubW, innerHeight: bandHeight - BAND_HEAD - BAND_PAD * 2, x: cursorX, width: bandWidth, height: bandHeight, hasSubs: true, subs })
        bands.set(`group:${group.id}`, { x: cursorX, y: 0, width: bandWidth, height: bandHeight })
        cursorX += bandWidth + BAND_GAP_LR
        continue
      }
      const kids = (group.children ?? []).map(id => byId.get(id)).filter(node => node !== undefined)
      if (kids.length === 0) continue
      for (const kid of kids) owned.add(kid.id)
      const columns = Math.max(1, Math.min(group.columns ?? 1, 6))
      const rawSizes = kids.map(kid => sizeOf(kid))
      const columnWidths = new Array(columns).fill(0)
      const rowHeights = []
      kids.forEach((kid, index) => {
        const column = index % columns
        const row = Math.floor(index / columns)
        columnWidths[column] = Math.max(columnWidths[column], rawSizes[index].width)
        rowHeights[row] = Math.max(rowHeights[row] ?? 0, rawSizes[index].height)
      })
      if (columns === 1) {
        const headingWidth = measure(group.label ?? '', 21, 'text').width + 32
        columnWidths[0] = Math.max(columnWidths[0], headingWidth, 240)
      }
      const sizes = kids.map((kid, index) => {
        const base = rawSizes[index]
        const isCompactPill = typeof kid.width === 'number'
          || (typeof kid.fontSize === 'number' && kid.fontSize <= 16)
          || kid.shape === 'ellipse'
          || kid.shape === 'diamond'
          || kid.shape === 'text'
        if (columns === 1 && !isCompactPill) {
          return { width: columnWidths[0], height: base.height }
        }
        return base
      })
      const rows = Math.ceil(kids.length / columns)
      const rowGaps = []
      for (let row = 0; row < rows - 1; row += 1) {
        let gap = BAND_GAP_Y
        for (let col = 0; col < columns; col += 1) {
          const upper = kids[row * columns + col]
          const lower = kids[(row + 1) * columns + col]
          if (upper === undefined || lower === undefined) continue
          const link = edgeBetween.get(`${upper.id}\u0000${lower.id}`) ?? edgeBetween.get(`${lower.id}\u0000${upper.id}`)
          if (link !== undefined) {
            gap = Math.max(gap, link.label ? BAND_LABELLED_EDGE_GAP_Y : BAND_EDGE_GAP_Y)
          }
        }
        rowGaps.push(gap)
      }
      const innerWidth = columnWidths.reduce((sum, width) => sum + width, 0) + BAND_GAP_X * (columns - 1)
      const innerHeight = rowHeights.reduce((sum, height) => sum + height, 0)
        + rowGaps.reduce((sum, gap) => sum + gap, 0)
      const bandWidth = typeof group.width === 'number' && Number.isFinite(group.width)
        ? group.width
        : innerWidth + BAND_PAD * 2
      const bandHeight = BAND_HEAD + innerHeight + BAND_PAD * 2
      const slackX = Math.max(0, (bandWidth - (innerWidth + BAND_PAD * 2)) / 2)
      const rowTops = []
      let yAcc = BAND_HEAD + BAND_PAD
      for (let row = 0; row < rows; row += 1) {
        rowTops.push(yAcc)
        yAcc += rowHeights[row] + (rowGaps[row] ?? 0)
      }
      kids.forEach((kid, index) => {
        const column = index % columns
        const row = Math.floor(index / columns)
        const x = cursorX + BAND_PAD + slackX
          + columnWidths.slice(0, column).reduce((sum, width) => sum + width + BAND_GAP_X, 0)
          + (columnWidths[column] - sizes[index].width) / 2
        const y = rowTops[row] + (rowHeights[row] - sizes[index].height) / 2
        boxes.set(kid.id, { x, y, width: sizes[index].width, height: sizes[index].height })
      })
      laidOut.push({ group, kids, columns, rows, rowGaps, innerWidth, innerHeight, x: cursorX, width: bandWidth, height: bandHeight })
      bands.set(`group:${group.id}`, { x: cursorX, y: 0, width: bandWidth, height: bandHeight })
      cursorX += bandWidth + BAND_GAP_LR
    }
    const sharedHeight = laidOut.reduce((tallest, entry) => Math.max(tallest, entry.height), 0)
    for (const entry of laidOut) {
      const band = bands.get(`group:${entry.group.id}`)
      const extra = sharedHeight - entry.height
      band.height = sharedHeight
      if (entry.hasSubs) continue
      if (extra > 0 && entry.rows > 1) {
        const perGap = Math.min(44, extra / (entry.rows - 1))
        const used = perGap * (entry.rows - 1)
        const topOffset = (extra - used) / 2
        entry.kids.forEach((kid, index) => {
          const row = Math.floor(index / entry.columns)
          const box = boxes.get(kid.id)
          if (box !== undefined) box.y += topOffset + row * perGap
        })
      } else if (extra > 0) {
        for (const kid of entry.kids) {
          const box = boxes.get(kid.id)
          if (box !== undefined) box.y += extra / 2
        }
      }
    }
    let looseX = 0
    for (const node of nodes) {
      if (owned.has(node.id)) continue
      const size = sizeOf(node)
      boxes.set(node.id, { x: looseX, y: sharedHeight + BAND_GAP_TB, width: size.width, height: size.height })
      looseX += size.width + BAND_GAP_X
    }
  } else {
    // Vertical stacked bands (architecture layers), supporting nested sub-zones & side bars.
    let cursorY = 0
    for (const group of mainGroups) {
      const subs = subgroupsByParent.get(group.id) ?? []
      if (subs.length > 0) {
        // Place nested sub-zones side-by-side horizontally inside this band
        // (or stacked vertically when `group.columns === 1`).
        const stackSubsVertically = group.columns === 1
        const subLayouts = subs.map(sub => ({
          sub,
          plan: layoutLeafChips(sub, stackSubsVertically ? Math.max(1, (sub.children ?? []).length) : 1, true),
        }))
        const allSubKidIds = []
        if (stackSubsVertically) {
          const maxSubW = Math.max(260, ...subLayouts.map(entry => entry.plan.width))
          let subY = cursorY + BAND_HEAD + BAND_PAD
          for (const entry of subLayouts) {
            const sx = BAND_PAD
            const sw = maxSubW
            const sh = entry.plan.height
            const slack = Math.max(0, (sw - entry.plan.width) / 2)
            bands.set(`group:${entry.sub.id}`, { x: sx, y: subY, width: sw, height: sh })
            for (const [kidId, local] of entry.plan.localBoxes) {
              boxes.set(kidId, { x: sx + slack + local.x, y: subY + local.y, width: local.width, height: local.height })
              allSubKidIds.push(kidId)
            }
            subY += sh + BAND_SUB_GAP
          }
          const innerWidth = maxSubW
          const bandHeight = subY - BAND_SUB_GAP + BAND_PAD - cursorY
          laidOut.push({ group, kids: allSubKidIds.map(id => byId.get(id)).filter(Boolean), subs, innerWidth, y: cursorY, height: bandHeight })
          bands.set(`group:${group.id}`, { x: 0, y: cursorY, width: innerWidth + BAND_PAD * 2, height: bandHeight })
          cursorY += bandHeight + BAND_GAP_TB
        } else {
          const maxSubH = Math.max(...subLayouts.map(entry => entry.plan.height))
          let subX = BAND_PAD
          for (const entry of subLayouts) {
            const sy = cursorY + BAND_HEAD + BAND_PAD
            const sw = entry.plan.width
            const sh = maxSubH
            const extraY = Math.max(0, (sh - entry.plan.height) / 2)
            bands.set(`group:${entry.sub.id}`, { x: subX, y: sy, width: sw, height: sh })
            for (const [kidId, local] of entry.plan.localBoxes) {
              boxes.set(kidId, { x: subX + local.x, y: sy + extraY + local.y, width: local.width, height: local.height })
              allSubKidIds.push(kidId)
            }
            subX += sw + BAND_SUB_GAP
          }
          const innerWidth = subX - BAND_SUB_GAP - BAND_PAD
          const bandHeight = BAND_HEAD + maxSubH + BAND_PAD * 2
          laidOut.push({ group, kids: allSubKidIds.map(id => byId.get(id)).filter(Boolean), subs, innerWidth, y: cursorY, height: bandHeight })
          bands.set(`group:${group.id}`, { x: 0, y: cursorY, width: innerWidth + BAND_PAD * 2, height: bandHeight })
          cursorY += bandHeight + BAND_GAP_TB
        }
        continue
      }
      const kids = (group.children ?? []).map(id => byId.get(id)).filter(node => node !== undefined)
      if (kids.length === 0) continue
      for (const kid of kids) owned.add(kid.id)
      const columns = Math.max(1, Math.min(group.columns ?? kids.length, 6))
      const rawSizes = kids.map(kid => sizeOf(kid))
      const regularWidths = kids
        .map((kid, i) => (kid.width === undefined && (kid.shape ?? 'rect') !== 'ellipse' && kid.shape !== 'diamond' && kid.shape !== 'text' ? rawSizes[i].width : 0))
        .filter(w => w > 0)
      const uniformChipWidth = regularWidths.length > 1 ? Math.max(...regularWidths) : 0
      const sizes = kids.map((kid, i) => {
        const base = rawSizes[i]
        if (uniformChipWidth > 0 && kid.width === undefined && (kid.shape ?? 'rect') !== 'ellipse' && kid.shape !== 'diamond' && kid.shape !== 'text') {
          return { width: uniformChipWidth, height: base.height }
        }
        return base
      })
      const columnWidths = new Array(columns).fill(0)
      const rowHeights = []
      kids.forEach((kid, index) => {
        const column = index % columns
        const row = Math.floor(index / columns)
        columnWidths[column] = Math.max(columnWidths[column], sizes[index].width)
        rowHeights[row] = Math.max(rowHeights[row] ?? 0, sizes[index].height)
      })
      const rows = Math.ceil(kids.length / columns)
      const innerWidth = columnWidths.reduce((sum, width) => sum + width, 0) + BAND_GAP_X * (columns - 1)
      const innerHeight = rowHeights.reduce((sum, height) => sum + height, 0) + BAND_GAP_Y * (rows - 1)
      kids.forEach((kid, index) => {
        const column = index % columns
        const row = Math.floor(index / columns)
        const x = BAND_PAD
          + columnWidths.slice(0, column).reduce((sum, width) => sum + width + BAND_GAP_X, 0)
          + (columnWidths[column] - sizes[index].width) / 2
        const y = cursorY + BAND_HEAD + BAND_PAD
          + rowHeights.slice(0, row).reduce((sum, height) => sum + height + BAND_GAP_Y, 0)
          + (rowHeights[row] - sizes[index].height) / 2
        boxes.set(kid.id, { x, y, width: sizes[index].width, height: sizes[index].height })
      })
      const bandHeight = BAND_HEAD + innerHeight + BAND_PAD * 2
      laidOut.push({ group, kids, innerWidth, y: cursorY, height: bandHeight })
      bands.set(`group:${group.id}`, { x: 0, y: cursorY, width: innerWidth + BAND_PAD * 2, height: bandHeight })
      cursorY += bandHeight + BAND_GAP_TB
    }
    const pinnedWidth = mainGroups.map(group => group.width).find(width => typeof width === 'number' && Number.isFinite(width))
    const sharedWidth = pinnedWidth ?? laidOut.reduce((widest, entry) => Math.max(widest, entry.innerWidth), 0) + BAND_PAD * 2
    for (const entry of laidOut) {
      const band = bands.get(`group:${entry.group.id}`)
      const width = typeof entry.group.width === 'number' && Number.isFinite(entry.group.width)
        ? entry.group.width
        : sharedWidth
      band.width = width
      const slack = (width - (entry.innerWidth + BAND_PAD * 2)) / 2
      if (slack > 0) {
        for (const kid of entry.kids) {
          const box = boxes.get(kid.id)
          if (box !== undefined) box.x += slack
        }
        for (const sub of entry.subs ?? []) {
          const subBand = bands.get(`group:${sub.id}`)
          if (subBand !== undefined) subBand.x += slack
        }
      }
    }

    // Full-height side spanning bars (e.g. Observability / Security sidebar).
    const mainHeight = Math.max(200, cursorY > 0 ? cursorY - BAND_GAP_TB : 0)
    const placeSideBar = (sideGroup, sideX) => {
      const plan = layoutLeafChips(sideGroup, 1, true)
      const sw = Math.max(200, plan.width)
      const sh = Math.max(mainHeight, plan.height)
      const extraY = Math.max(0, sh - plan.height)
      bands.set(`group:${sideGroup.id}`, { x: sideX, y: 0, width: sw, height: sh })
      const kids = plan.kids
      const slackX = Math.max(0, (sw - plan.width) / 2)
      const perGap = kids.length > 1 ? Math.min(48, extraY / (kids.length - 1)) : 0
      const topShift = kids.length > 1 ? (extraY - perGap * (kids.length - 1)) / 2 : extraY / 2
      kids.forEach((kid, index) => {
        const local = plan.localBoxes.get(kid.id)
        if (local === undefined) return
        boxes.set(kid.id, {
          x: sideX + slackX + local.x,
          y: topShift + index * perGap + local.y,
          width: local.width,
          height: local.height,
        })
      })
      return sw
    }
    let leftCursor = -BAND_SIDE_GAP
    for (const sideGroup of leftSides) {
      const plan = layoutLeafChips(sideGroup, 1, true)
      const sw = Math.max(200, plan.width)
      leftCursor -= sw
      placeSideBar(sideGroup, leftCursor)
      leftCursor -= BAND_SIDE_GAP
    }
    let rightCursor = sharedWidth + BAND_SIDE_GAP
    for (const sideGroup of rightSides) {
      const sw = placeSideBar(sideGroup, rightCursor)
      rightCursor += sw + BAND_SIDE_GAP
    }

    let looseX = 0
    for (const node of nodes) {
      if (owned.has(node.id)) continue
      const size = sizeOf(node)
      boxes.set(node.id, { x: looseX, y: mainHeight + BAND_GAP_TB, width: size.width, height: size.height })
      looseX += size.width + BAND_GAP_X
    }
  }

  // An explicit position on a chip overrides its cell.
  for (const node of nodes) {
    const box = boxes.get(node.id)
    if (box === undefined) continue
    if (typeof node.x === 'number' && Number.isFinite(node.x)) box.x = node.x
    if (typeof node.y === 'number' && Number.isFinite(node.y)) box.y = node.y
  }
  // An explicit position on a group moves the whole band.
  for (const group of groups) {
    const band = bands.get(`group:${group.id}`)
    if (band === undefined) continue
    const dx = typeof group.x === 'number' && Number.isFinite(group.x) ? group.x - band.x : 0
    const dy = typeof group.y === 'number' && Number.isFinite(group.y) ? group.y - band.y : 0
    if (dx === 0 && dy === 0) continue
    band.x += dx
    band.y += dy
    for (const id of group.children ?? []) {
      const box = boxes.get(id)
      if (box !== undefined) {
        box.x += dx
        box.y += dy
      }
    }
  }
  // Normalise the whole grouped diagram so its top-left starts at (0, 0).
  let minX = Infinity
  let minY = Infinity
  for (const box of bands.values()) {
    minX = Math.min(minX, box.x)
    minY = Math.min(minY, box.y)
  }
  for (const box of boxes.values()) {
    minX = Math.min(minX, box.x)
    minY = Math.min(minY, box.y)
  }
  if (Number.isFinite(minX) && (minX !== 0 || minY !== 0)) {
    for (const inner of boxes.values()) {
      inner.x -= minX
      inner.y -= minY
    }
    for (const other of bands.values()) {
      other.x -= minX
      other.y -= minY
    }
  }
  return { boxes, bands, nestedIds }
}

/**
 * Size a node: an explicit width/height wins, otherwise the label, fontSize and shape decide.
 * @param node - spec node.
 * @returns `{ width, height }`.
 */
function sizeOf(node) {
  const size = measure(node.label, node.fontSize ?? 20, node.shape ?? 'rect')
  return { width: node.width ?? size.width, height: node.height ?? size.height }
}

/**
 * Move every box so the diagram starts at the origin.
 * @param boxes - id to box map, mutated.
 */
function normalise(boxes) {
  let minX = Infinity
  let minY = Infinity
  for (const box of boxes.values()) {
    minX = Math.min(minX, box.x)
    minY = Math.min(minY, box.y)
  }
  if (!Number.isFinite(minX)) return
  for (const box of boxes.values()) {
    box.x -= minX
    box.y -= minY
  }
}

/** The layered pass every earlier canvas was drawn with. */
function flowLayout(spec) {
  const nodes = spec.nodes ?? []
  const edges = spec.edges ?? []
  const { ranks } = ranksOf(nodes, edges)
  const rows = new Map()
  for (const node of nodes) {
    const rank = ranks.get(node.id) ?? 0
    if (!rows.has(rank)) rows.set(rank, [])
    rows.get(rank).push(node)
  }
  const boxes = new Map()
  const orderedRanks = [...rows.keys()].sort((left, right) => left - right)
  const vertical = spec.direction !== 'LR'
  let cursor = 0
  for (const rank of orderedRanks) {
    const members = rows.get(rank)
    let cross = 0
    let depth = 0
    for (const node of members) {
      const size = sizeOf(node)
      const width = size.width
      const height = size.height
      if (vertical) {
        boxes.set(node.id, { x: cross, y: cursor, width, height })
        cross += width + SIBLING_GAP
        depth = Math.max(depth, height)
      } else {
        boxes.set(node.id, { x: cursor, y: cross, width, height })
        cross += height + SIBLING_GAP
        depth = Math.max(depth, width)
      }
    }
    cursor += depth + RANK_GAP
  }
  // Centre every rank on the widest one, then move the whole diagram to (0, 0).
  let extent = 0
  for (const box of boxes.values()) extent = Math.max(extent, vertical ? box.x + box.width : box.y + box.height)
  for (const rank of orderedRanks) {
    const members = rows.get(rank)
    let span = 0
    for (const node of members) {
      const box = boxes.get(node.id)
      span = Math.max(span, vertical ? box.x + box.width : box.y + box.height)
    }
    const shift = (extent - span) / 2
    for (const node of members) {
      const box = boxes.get(node.id)
      if (vertical) box.x += shift
      else box.y += shift
    }
  }
  let minX = Infinity
  let minY = Infinity
  for (const box of boxes.values()) {
    minX = Math.min(minX, box.x)
    minY = Math.min(minY, box.y)
  }
  normalise(boxes)
  return boxes
}

/**
 * Children of each node, in declaration order, without cycles.
 * @param nodes - spec nodes.
 * @param edges - spec edges.
 * @returns id to child ids.
 */
function treeOf(nodes, edges) {
  const known = new Set(nodes.map(node => node.id))
  const children = new Map(nodes.map(node => [node.id, []]))
  const seenChild = new Set()
  for (const edge of edges) {
    if (!known.has(edge.from) || !known.has(edge.to) || edge.from === edge.to) continue
    const key = `${edge.from}\u0000${edge.to}`
    if (seenChild.has(key)) continue
    seenChild.add(key)
    children.get(edge.from).push(edge.to)
  }
  // A node reachable from two parents belongs to the first one only.
  const claimed = new Set()
  for (const [parent, kids] of children) {
    const kept = kids.filter((child) => {
      if (claimed.has(child)) return false
      claimed.add(child)
      return true
    })
    children.set(parent, kept)
  }
  return children
}

/**
 * Roots of the forest: nodes no edge points at, or the first node when every
 * node has an ancestor (a cycle).
 * @param nodes - spec nodes.
 * @param edges - spec edges.
 * @returns the root ids, in declaration order.
 */
function rootsOf(nodes, edges) {
  const known = new Set(nodes.map(node => node.id))
  const targeted = new Set(edges.filter(edge => known.has(edge.from) && known.has(edge.to)).map(edge => edge.to))
  const roots = nodes.filter(node => !targeted.has(node.id)).map(node => node.id)
  return roots.length > 0 ? roots : nodes.slice(0, 1).map(node => node.id)
}

/**
 * Tidy hierarchy: siblings in a row, a parent centred over its children, and
 * every disconnected subtree stacked as its own tree.
 * @param spec - the diagram spec.
 * @returns the boxes.
 */
function treeLayout(spec) {
  const nodes = spec.nodes ?? []
  const byId = new Map(nodes.map(node => [node.id, node]))
  const children = treeOf(nodes, spec.edges ?? [])
  const vertical = spec.direction !== 'LR'
  const boxes = new Map()
  // Depth first, assigning each subtree a span on the cross axis.
  const span = new Map()
  const measureSpan = (id, guard) => {
    if (span.has(id)) return span.get(id)
    if (guard.has(id)) return 0
    guard.add(id)
    const node = byId.get(id)
    const size = node === undefined ? { width: 0, height: 0 } : sizeOf(node)
    const own = vertical ? size.width : size.height
    const kids = children.get(id) ?? []
    const total = kids.length === 0
      ? own
      : kids.reduce((sum, kid, index) => sum + measureSpan(kid, guard) + (index === 0 ? 0 : SIBLING_GAP), 0)
    const value = Math.max(own, total)
    span.set(id, value)
    return value
  }
  const depthSize = []
  const place = (id, depth, offset) => {
    const node = byId.get(id)
    if (node === undefined) return
    const size = sizeOf(node)
    const own = vertical ? size.width : size.height
    const kids = children.get(id) ?? []
    const kidsSpan = kids.length === 0
      ? 0
      : kids.reduce((sum, kid, index) => sum + span.get(kid) + (index === 0 ? 0 : SIBLING_GAP), 0)
    const start = offset + (span.get(id) - (kids.length === 0 ? own : kidsSpan)) / 2
    // A parent sits over the middle of its children, not at their left edge.
    const cross = kids.length === 0 ? start : start + kidsSpan / 2 - own / 2
    const box = { x: 0, y: 0, width: size.width, height: size.height }
    if (vertical) {
      box.x = cross + (own - size.width) / 2
      box.y = depthSize.slice(0, depth).reduce((sum, value) => sum + value + RANK_GAP, 0)
    } else {
      box.y = cross + (own - size.height) / 2
      box.x = depthSize.slice(0, depth).reduce((sum, value) => sum + value + RANK_GAP, 0)
    }
    boxes.set(id, box)
    depthSize[depth] = Math.max(depthSize[depth] ?? 0, vertical ? size.height : size.width)
    let cursor = start
    for (const kid of kids) {
      place(kid, depth + 1, cursor)
      cursor += span.get(kid) + SIBLING_GAP
    }
  }
  let cursor = 0
  const guard = new Set()
  for (const root of rootsOf(nodes, spec.edges ?? [])) {
    measureSpan(root, guard)
    place(root, 0, cursor)
    cursor += Math.max(span.get(root) ?? 0, 1) + SIBLING_GAP * 2
  }
  // Nodes the edges never reach still belong on the canvas.
  for (const node of nodes) {
    if (boxes.has(node.id)) continue
    const size = sizeOf(node)
    boxes.set(node.id, { x: cursor, y: 0, width: size.width, height: size.height })
    cursor += (vertical ? size.width : size.height) + SIBLING_GAP
  }
  normalise(boxes)
  return boxes
}

/**
 * Mind map: the first node at the centre, each level on a ring, and every
 * parent's slice of the circle shared out among its children.
 * @param spec - the diagram spec.
 * @returns the boxes.
 */
function radialLayout(spec) {
  const nodes = spec.nodes ?? []
  const byId = new Map(nodes.map(node => [node.id, node]))
  const children = treeOf(nodes, spec.edges ?? [])
  const boxes = new Map()
  const base = spec.radius ?? 360
  const root = rootsOf(nodes, spec.edges ?? [])[0] ?? nodes[0]?.id
  const centre = sizeOf(byId.get(root) ?? { label: '' })
  boxes.set(root, { x: -centre.width / 2, y: -centre.height / 2, width: centre.width, height: centre.height })
  const weight = (id, guard) => {
    if (guard.has(id)) return 1
    guard.add(id)
    const kids = children.get(id) ?? []
    return kids.length === 0 ? 1 : kids.reduce((sum, kid) => sum + weight(kid, guard), 0)
  }
  const put = (id, depth, from, to) => {
    const kids = children.get(id) ?? []
    const total = kids.reduce((sum, kid) => sum + weight(kid, new Set()), 0)
    let angle = from
    for (const kid of kids) {
      const share = (to - from) * (weight(kid, new Set()) / Math.max(total, 1))
      const mid = angle + share / 2
      const radius = base * (depth + 1)
      const node = byId.get(kid)
      if (node === undefined) continue
      const size = sizeOf(node)
      boxes.set(kid, {
        x: Math.cos(mid) * radius - size.width / 2,
        y: Math.sin(mid) * radius - size.height / 2,
        width: size.width,
        height: size.height,
      })
      put(kid, depth + 1, angle + share * 0.08, angle + share * 0.92)
      angle += share
    }
  }
  put(root, 0, -Math.PI / 2, (Math.PI * 3) / 2)
  let cursor = 0
  for (const node of nodes) {
    if (boxes.has(node.id)) continue
    const size = sizeOf(node)
    boxes.set(node.id, { x: cursor, y: base * 2, width: size.width, height: size.height })
    cursor += size.width + SIBLING_GAP
  }
  normalise(boxes)
  return boxes
}

/**
 * One line of equal steps, for a timeline or a plain sequence of states.
 * @param spec - the diagram spec.
 * @returns the boxes.
 */
function lineLayout(spec) {
  const nodes = spec.nodes ?? []
  const vertical = spec.direction !== 'LR'
  const boxes = new Map()
  let cursor = 0
  let extent = 0
  for (const node of nodes) {
    const size = sizeOf(node)
    boxes.set(node.id, { x: 0, y: 0, width: size.width, height: size.height })
    if (vertical) {
      boxes.get(node.id).y = cursor
      cursor += size.height + SIBLING_GAP
      extent = Math.max(extent, size.width)
    } else {
      boxes.get(node.id).x = cursor
      cursor += size.width + SIBLING_GAP
      extent = Math.max(extent, size.height)
    }
  }
  for (const box of boxes.values()) {
    if (vertical) box.x = (extent - box.width) / 2
    else box.y = (extent - box.height) / 2
  }
  normalise(boxes)
  return boxes
}

/**
 * A grid: row-major cells sized by the widest node in each column and the
 * tallest in each row, so nothing touches.
 * @param spec - the diagram spec.
 * @returns the boxes.
 */
function matrixLayout(spec) {
  const nodes = spec.nodes ?? []
  const columns = Math.max(1, Math.min(nodes.length, spec.columns ?? Math.ceil(Math.sqrt(Math.max(nodes.length, 1)))))
  const rows = Math.ceil(nodes.length / columns)
  const widths = new Array(columns).fill(0)
  const heights = new Array(rows).fill(0)
  nodes.forEach((node, index) => {
    const size = sizeOf(node)
    const column = index % columns
    const row = Math.floor(index / columns)
    widths[column] = Math.max(widths[column], size.width)
    heights[row] = Math.max(heights[row], size.height)
  })
  const boxes = new Map()
  nodes.forEach((node, index) => {
    const size = sizeOf(node)
    const column = index % columns
    const row = Math.floor(index / columns)
    const x = widths.slice(0, column).reduce((sum, value) => sum + value + SIBLING_GAP * 1.5, 0)
    const y = heights.slice(0, row).reduce((sum, value) => sum + value + RANK_GAP, 0)
    boxes.set(node.id, { x: x + (widths[column] - size.width) / 2, y: y + (heights[row] - size.height) / 2, width: size.width, height: size.height })
  })
  normalise(boxes)
  return boxes
}

/** Smallest empty space kept between two boxes. */
const MIN_GAP_X = 48
const MIN_GAP_Y = 40

/**
 * Push apart boxes that ended up on top of each other.
 *
 * Radii, grids and hand-placed coordinates can all leave two nodes overlapping,
 * and an overlap is the one defect a reader always notices. Nodes with explicit
 * coordinates stay put; everything else is nudged downwards, which keeps the
 * reading order of a left-to-right diagram intact.
 * @param boxes - id to box map, mutated.
 * @param spec - the diagram spec, for its explicit coordinates.
 */
function settleOverlaps(boxes, spec) {
  const pinned = new Set((spec.nodes ?? [])
    .filter(node => typeof node.x === 'number' || typeof node.y === 'number')
    .map(node => node.id))
  const ids = [...boxes.keys()]
  for (let pass = 0; pass < 12; pass += 1) {
    let moved = false
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        const a = boxes.get(ids[i])
        const b = boxes.get(ids[j])
        if (a === undefined || b === undefined) continue
        const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
        const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
        if (overlapX <= -MIN_GAP_X || overlapY <= -MIN_GAP_Y) continue
        // The one that may move is nudged; if both are pinned they overlap.
        const target = pinned.has(ids[j]) ? undefined : b
        if (target === undefined) continue
        const push = overlapY + MIN_GAP_Y
        if (push <= 0) continue
        target.y += push
        moved = true
      }
    }
    if (!moved) break
  }
}

/**
 * Bounding box of the live elements, or null for an empty scene.
 * @param elements - scene elements.
 * @returns min/max coordinates.
 */
function boundsOf(elements) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const element of elements) {
    if (element.isDeleted) continue
    minX = Math.min(minX, element.x)
    minY = Math.min(minY, element.y)
    maxX = Math.max(maxX, element.x + (element.width ?? 0))
    maxY = Math.max(maxY, element.y + (element.height ?? 0))
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null
}

/**
 * Space kept between a shape's edge and the arrow that meets it.
 *
 * Zero: a bound arrow's head is drawn where the binding meets the shape, so a
 * non-zero gap leaves the head detached and draws a second one at the path end.
 */
const EDGE_GAP = 0
/** How far outside the content a back edge runs before turning back in. */
const BACK_EDGE_LANE = 72

/**
 * Centre of one layout box in scene coordinates.
 * @param box - layout box.
 * @returns its centre point.
 */
function centreOf(box) {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/**
 * Where the ray from a shape's centre towards `from` leaves the shape,
 * pushed out by the shared gap so the line never touches the outline or the
 * text inside it. Rectangles, rounded rectangles, ellipses, and diamonds each
 * use their own boundary.
 * @param box - the shape's box.
 * @param from - the point the arrow comes from.
 * @param shape - `rect`, `round`, `ellipse`, `diamond`, or `text`.
 * @param gap - extra distance beyond the boundary.
 * @returns the attachment point.
 */
function boundaryPoint(box, from, shape, gap = EDGE_GAP) {
  const centre = centreOf(box)
  const dx = from.x - centre.x
  const dy = from.y - centre.y
  const length = Math.hypot(dx, dy)
  if (length < 1e-6) return { x: centre.x, y: centre.y + box.height / 2 + gap }
  const ux = dx / length
  const uy = dy / length
  const halfWidth = Math.max(box.width / 2, 8)
  const halfHeight = Math.max(box.height / 2, 8)
  let radius
  if (shape === 'ellipse') {
    radius = 1 / Math.hypot(ux / halfWidth, uy / halfHeight)
  } else if (shape === 'diamond') {
    radius = 1 / (Math.abs(ux) / halfWidth + Math.abs(uy) / halfHeight)
  } else if (shape === 'text') {
    radius = Math.min(halfWidth, halfHeight)
  } else {
    const toVertical = Math.abs(ux) > 1e-9 ? halfWidth / Math.abs(ux) : Number.POSITIVE_INFINITY
    const toHorizontal = Math.abs(uy) > 1e-9 ? halfHeight / Math.abs(uy) : Number.POSITIVE_INFINITY
    radius = Math.min(toVertical, toHorizontal)
  }
  return { x: centre.x + ux * (radius + gap), y: centre.y + uy * (radius + gap) }
}

/**
 * Count the boxes a straight run passes through.
 *
 * Used to pick which side of the picture a back edge leaves from: the run from
 * the shape to the outside lane must not cross anything, or the lane is no
 * better than the straight line it replaced.
 * @param boxes - every layout box keyed by node id.
 * @param axis - `x` for a horizontal run, `y` for a vertical one.
 * @param at - the fixed coordinate of the run.
 * @param from - one end of the run.
 * @param to - the other end.
 * @param skip - node ids the run may touch (its own endpoints).
 * @returns how many boxes it crosses.
 */
function crossings(boxes, axis, at, from, to, skip) {
  const low = Math.min(from, to)
  const high = Math.max(from, to)
  let count = 0
  for (const [id, box] of boxes) {
    if (skip.has(id)) continue
    if (axis === 'x') {
      if (at < box.y - 1 || at > box.y + box.height + 1) continue
      if (box.x + box.width > low + 1 && box.x < high - 1) count += 1
    } else {
      if (at < box.x - 1 || at > box.x + box.width + 1) continue
      if (box.y + box.height > low + 1 && box.y < high - 1) count += 1
    }
  }
  return count
}

/** Vertical spacing constants for sequence diagrams. */
const SEQ_TOP_GAP = 34
const SEQ_MSG_STEP = 56
const SEQ_SELF_STEP = 74
const SEQ_NOTE_HEIGHT = 40
const SEQ_NOTE_GAP = 22
const SEQ_PHASE_HEAD = 40
const SEQ_PHASE_PAD_Y = 18
const SEQ_PHASE_GAP = 22
const SEQ_PHASE_PAD_X = 32
const SEQ_BOTTOM_PAD = 24

/**
 * Compute geometry for a sequence diagram:
 * - Participants sit in one top row with adaptive column spacing so adjacent
 *   message labels never feel cramped.
 * - Chronological steps (`edges`) flow top-to-bottom as horizontal message
 *   arrows, self-call loops, or spanning pastel note pills (`edge.note`).
 * - Contiguous steps sharing `edge.phase` are wrapped by a soft pastel phase
 *   frame (`spec.phases`) with a dedicated top header strip so labels never
 *   collide with arrows.
 * @param spec - `{ nodes, edges, phases }`.
 * @returns `{ boxes, centres, headerHeight, steps, phaseFrames, lifelineBottom, minX, maxX }`.
 */
function sequenceLayout(spec) {
  const participants = spec.nodes ?? []
  const edges = spec.edges ?? []
  const phaseById = new Map((spec.phases ?? []).map(phase => [phase.id, phase]))
  const indexOf = new Map(participants.map((node, index) => [node.id, index]))
  const sizes = participants.map((node) => {
    const measured = sizeOf(node)
    return {
      width: Math.max(152, measured.width),
      height: Math.max(56, measured.height),
    }
  })
  const headerHeight = sizes.reduce((tallest, size) => Math.max(tallest, size.height), 56)

  // Ensure adjacent column spacing accommodates both participant boxes and any
  // message label drawn directly between those two lifelines.
  const colGaps = new Array(Math.max(0, participants.length - 1)).fill(0)
  for (let i = 0; i < colGaps.length; i += 1) {
    colGaps[i] = Math.max(250, (sizes[i].width + sizes[i + 1].width) / 2 + 88)
  }
  for (const edge of edges) {
    if (edge.note !== undefined) continue
    const fromIdx = indexOf.get(edge.from)
    const toIdx = indexOf.get(edge.to)
    if (fromIdx === undefined || toIdx === undefined || fromIdx === toIdx) continue
    const left = Math.min(fromIdx, toIdx)
    const right = Math.max(fromIdx, toIdx)
    const span = right - left
    const labelWidth = edge.label ? measure(edge.label, 16, 'text').width + 96 : 0
    if (span === 1 && labelWidth > colGaps[left]) colGaps[left] = labelWidth
  }

  const centres = new Map()
  const boxes = new Map()
  let cursorX = participants.length > 0 ? sizes[0].width / 2 : 0
  participants.forEach((node, index) => {
    if (index > 0) cursorX += colGaps[index - 1]
    centres.set(node.id, cursorX)
    boxes.set(node.id, {
      x: cursorX - sizes[index].width / 2,
      y: 0,
      width: sizes[index].width,
      height: headerHeight,
    })
  })

  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  for (const box of boxes.values()) {
    minX = Math.min(minX, box.x)
    maxX = Math.max(maxX, box.x + box.width)
  }
  if (!Number.isFinite(minX)) {
    minX = 0
    maxX = 0
  }

  // Walk steps top-to-bottom, tracking open phase frames.
  let cursorY = headerHeight + SEQ_TOP_GAP
  let openPhase = null
  const phaseFrames = []
  const steps = []

  const closePhase = () => {
    if (openPhase === null) return
    const endY = cursorY + SEQ_PHASE_PAD_Y
    phaseFrames.push({
      ...openPhase,
      y: openPhase.startY,
      height: Math.max(SEQ_PHASE_HEAD + 36, endY - openPhase.startY),
    })
    cursorY = endY + SEQ_PHASE_GAP
    openPhase = null
  }

  for (let index = 0; index < edges.length; index += 1) {
    const edge = edges[index]
    const fromX = centres.get(edge.from)
    const toX = centres.get(edge.to)
    if (fromX === undefined || toX === undefined) continue

    const wantedPhase = typeof edge.phase === 'string' && edge.phase !== '' ? edge.phase : null
    if (wantedPhase !== (openPhase?.id ?? null)) {
      closePhase()
      if (wantedPhase !== null) {
        const meta = phaseById.get(wantedPhase) ?? { id: wantedPhase, label: wantedPhase, color: 'tintGray' }
        openPhase = {
          id: wantedPhase,
          label: meta.label ?? wantedPhase,
          color: meta.color ?? 'tintGray',
          startY: cursorY,
        }
        cursorY += SEQ_PHASE_HEAD
      }
    }

    if (typeof edge.note === 'string' && edge.note !== '') {
      const measured = measure(edge.note, 16, 'text')
      const height = Math.max(SEQ_NOTE_HEIGHT, measured.height + 16)
      const leftX = Math.min(fromX, toX)
      const rightX = Math.max(fromX, toX)
      const midX = (leftX + rightX) / 2
      const spanWidth = leftX === rightX
        ? Math.max(210, measured.width + 52)
        : Math.max(rightX - leftX + 24, measured.width + 52)
      const x = midX - spanWidth / 2
      const y = cursorY + 4
      steps.push({ kind: 'note', index, edge, x, y, width: spanWidth, height })
      cursorY = y + height + SEQ_NOTE_GAP
    } else if (edge.from === edge.to) {
      steps.push({ kind: 'self', index, edge, x: fromX, y: cursorY + 12 })
      cursorY += SEQ_SELF_STEP
    } else {
      steps.push({ kind: 'message', index, edge, fromX, toX, y: cursorY + 20 })
      cursorY += SEQ_MSG_STEP
    }
  }
  closePhase()

  // Expand frame horizontal bounds if any wide note or self-call reaches outside
  // the outermost participant header boxes.
  let frameMinX = minX - SEQ_PHASE_PAD_X
  let frameMaxX = maxX + SEQ_PHASE_PAD_X
  for (const step of steps) {
    if (step.kind === 'note') {
      frameMinX = Math.min(frameMinX, step.x - 20)
      frameMaxX = Math.max(frameMaxX, step.x + step.width + 20)
    } else if (step.kind === 'self') {
      const labelW = step.edge.label ? measure(step.edge.label, 16, 'text').width : 0
      frameMaxX = Math.max(frameMaxX, step.x + 92 + labelW + 16)
    }
  }
  for (const frame of phaseFrames) {
    frame.x = frameMinX
    frame.width = frameMaxX - frameMinX
  }

  const lastBottom = phaseFrames.length > 0
    ? Math.max(...phaseFrames.map(frame => frame.y + frame.height))
    : cursorY
  const lifelineBottom = Math.max(headerHeight + 120, lastBottom + (phaseFrames.length > 0 ? 0 : SEQ_BOTTOM_PAD))

  return {
    boxes,
    centres,
    headerHeight,
    steps,
    phaseFrames,
    lifelineBottom,
    minX: Math.min(minX, phaseFrames.length > 0 ? frameMinX : minX),
    maxX: Math.max(maxX, phaseFrames.length > 0 ? frameMaxX : maxX),
  }
}

/**
 * Build Excalidraw skeletons for a hand-drawn sequence diagram.
 * Z-order: phase frames -> dashed lifelines -> participant headers -> arrows -> note pills.
 * @param spec - `{ nodes, edges, phases, style, animate }`.
 * @param theme - canvas theme.
 * @param offset - translation applied to every element.
 * @param taken - ids already used in the scene.
 * @returns `{ skeletons, centerTargets, contentBounds }`.
 */
function buildSequenceSkeletons(spec, theme, offset, taken) {
  const layout = sequenceLayout(spec)
  const isClean = spec.style === 'clean'
  const fontFamily = isClean ? FONT_CLEAN : FONT_HANDDRAWN
  const roughness = isClean ? 0 : 1
  const arrowInk = arrowInkOf(theme)
  const lifelineColor = theme === 'dark' ? '#6c757d' : '#adb5bd'
  const animate = spec.animate === undefined || spec.animate === false
    ? null
    : {
      duration: Math.max(50, Math.round(
        typeof spec.animate === 'object' && spec.animate !== null
          ? spec.animate.duration ?? spec.animateDuration ?? 500
          : spec.animateDuration ?? 500,
      )),
    }
  const orderOf = order => (animate === null ? undefined : { order, duration: animate.duration })
  const usedIds = new Set(taken)
  const uniqueId = (wanted) => {
    let candidate = String(wanted)
    let index = 2
    while (usedIds.has(candidate)) candidate = `${wanted}-${index++}`
    usedIds.add(candidate)
    return candidate
  }
  const skeletons = []

  // 1. Phase background frames (lowest layer).
  const phaseLabels = []
  for (const frame of layout.phaseFrames) {
    const style = SEQUENCE_PHASE_STYLE[frame.color] ?? SEQUENCE_PHASE_STYLE.tintGray
    const phaseId = uniqueId(`phase:${frame.id}`)
    skeletons.push({
      id: phaseId,
      type: 'rectangle',
      x: frame.x + offset.x,
      y: frame.y + offset.y,
      width: frame.width,
      height: frame.height,
      strokeColor: style.stroke,
      backgroundColor: style.fill,
      fillStyle: 'solid',
      strokeWidth: 1.5,
      strokeStyle: 'solid',
      roughness,
      roundness: { type: 3 },
      opacity: 100,
    })
    if (frame.label) {
      const labelSize = measure(frame.label, 16, 'text')
      phaseLabels.push({
        id: uniqueId(`phase-label:${frame.id}`),
        x: frame.x + offset.x + 14,
        y: frame.y + offset.y + 8,
        width: labelSize.width + 12,
        height: labelSize.height + 4,
        fill: style.fill,
        textColor: theme === 'dark' ? '#dee2e6' : style.text,
        text: frame.label,
      })
    }
  }

  // 2. Vertical dashed lifelines from each participant header down to the bottom.
  for (const node of spec.nodes ?? []) {
    const centreX = layout.centres.get(node.id)
    if (centreX === undefined) continue
    skeletons.push({
      id: uniqueId(`lifeline:${node.id}`),
      type: 'line',
      x: centreX + offset.x,
      y: layout.headerHeight + offset.y,
      points: [[0, 0], [0, layout.lifelineBottom - layout.headerHeight]],
      strokeColor: lifelineColor,
      strokeWidth: 1.5,
      strokeStyle: 'dashed',
      roughness,
      ...(animate === null ? {} : { customData: { animate: orderOf(2) } }),
    })
  }

  // 2b. Phase labels drawn above lifelines with a matching seamless mask so
  // vertical dashes never strike through the phase heading text.
  for (const badge of phaseLabels) {
    skeletons.push({
      id: badge.id,
      type: 'rectangle',
      x: badge.x,
      y: badge.y,
      width: badge.width,
      height: badge.height,
      strokeColor: 'transparent',
      backgroundColor: badge.fill,
      fillStyle: 'solid',
      strokeWidth: 0,
      roughness: 0,
      label: {
        text: badge.text,
        strokeColor: badge.textColor,
        fontSize: 16,
        fontFamily,
        textAlign: 'left',
      },
    })
  }

  // 3. Top participant cards.
  ;(spec.nodes ?? []).forEach((node, index) => {
    const box = layout.boxes.get(node.id)
    if (box === undefined) return
    const fallbackColor = SEQUENCE_PARTICIPANT_CYCLE[index % SEQUENCE_PARTICIPANT_CYCLE.length]
    const accent = PALETTE[node.color] ?? PALETTE[fallbackColor]
    skeletons.push({
      id: uniqueId(node.id),
      type: 'rectangle',
      x: box.x + offset.x,
      y: box.y + offset.y,
      width: box.width,
      height: box.height,
      strokeColor: accent.stroke,
      backgroundColor: accent.fill,
      fillStyle: 'solid',
      strokeWidth: 2,
      roughness,
      ...(!isClean || node.shape === 'round' ? { roundness: { type: 3 } } : {}),
      ...(animate === null ? {} : { customData: { animate: orderOf(2) } }),
      label: {
        text: node.label,
        strokeColor: '#2b2d30',
        fontSize: node.fontSize ?? 20,
        fontFamily,
      },
    })
  })

  // 4. Ordered timeline steps: horizontal arrows, self-calls, and spanning note pills.
  for (const step of layout.steps) {
    const { edge } = step
    const anim = animate === null ? {} : { customData: { animate: orderOf(3 + step.index) } }
    if (step.kind === 'note') {
      const accent = PALETTE[edge.color] ?? PALETTE.yellow
      skeletons.push({
        id: uniqueId(`note:${step.index}`),
        type: 'rectangle',
        x: step.x + offset.x,
        y: step.y + offset.y,
        width: step.width,
        height: step.height,
        strokeColor: accent.stroke,
        backgroundColor: accent.fill,
        fillStyle: 'solid',
        strokeWidth: 1.5,
        roughness,
        roundness: { type: 3 },
        ...anim,
        label: {
          text: edge.note,
          strokeColor: '#2b2d30',
          fontSize: 16,
          fontFamily,
        },
      })
    } else if (step.kind === 'self') {
      const strokeColor = (edge.color && PALETTE[edge.color]?.stroke) ?? arrowInk
      const reach = 74
      const drop = 36
      skeletons.push({
        id: uniqueId(`seq:${step.index}:${edge.from}->${edge.to}`),
        type: 'arrow',
        x: step.x + offset.x,
        y: step.y + offset.y,
        points: [[0, 0], [reach, 0], [reach, drop], [0, drop]],
        strokeColor,
        strokeWidth: 2,
        strokeStyle: edge.dashed === true ? 'dashed' : 'solid',
        roughness,
        ...(isClean ? {} : { roundness: { type: 2 } }),
        startArrowhead: edge.arrow === 'both' ? 'arrow' : null,
        endArrowhead: edge.arrow === 'none' ? null : 'arrow',
        ...anim,
      })
      if (edge.label) {
        skeletons.push({
          id: uniqueId(`seq:${step.index}:label`),
          type: 'text',
          x: step.x + offset.x + reach + 12,
          y: step.y + offset.y + 6,
          strokeColor,
          text: edge.label,
          fontSize: 16,
          fontFamily,
          roughness,
          textAlign: 'left',
          verticalAlign: 'top',
          ...anim,
        })
      }
    } else {
      const strokeColor = (edge.color && PALETTE[edge.color]?.stroke) ?? arrowInk
      const skeleton = {
        id: uniqueId(`seq:${step.index}:${edge.from}->${edge.to}`),
        type: 'arrow',
        x: step.fromX + offset.x,
        y: step.y + offset.y,
        points: [[0, 0], [step.toX - step.fromX, 0]],
        strokeColor,
        strokeWidth: 2,
        strokeStyle: edge.dashed === true ? 'dashed' : 'solid',
        roughness,
        ...(isClean ? {} : { roundness: { type: 2 } }),
        startArrowhead: edge.arrow === 'both' ? 'arrow' : null,
        endArrowhead: edge.arrow === 'none' ? null : 'arrow',
        ...anim,
      }
      if (edge.label) {
        skeleton.label = {
          text: edge.label,
          strokeColor,
          fontSize: 16,
          fontFamily,
        }
      }
      skeletons.push(skeleton)
    }
  }

  return {
    skeletons,
    centerTargets: new Map(),
    contentBounds: {
      minX: layout.minX + offset.x,
      minY: offset.y,
      maxX: layout.maxX + offset.x,
      maxY: layout.lifelineBottom + offset.y,
    },
  }
}

/**
 * One skeleton per node and one per edge, using the layout boxes.
 *
 * Edges are drawn from boundary to boundary, so a line meets a box at its side
 * instead of running across the label. An edge that closes a cycle keeps its
 * meaning but is routed down an outside lane, clear of the boxes between its
 * ends, because a straight line there would cut through the diagram.
 * @param spec - `{ nodes, edges, direction }`.
 * @param theme - canvas theme, for ink colour.
 * @param offset - translation applied to every element.
 * @param taken - ids already used in the scene; colliding new nodes are suffixed.
 * @returns Excalidraw skeletons.
 */
/** Spacing constants for Entity-Relationship (ER) diagrams. */
const ER_HEADER_H = 46
const ER_ROW_H = 30
const ER_BODY_PAD_Y = 12
const ER_PAD_X = 18
const ER_KEY_COL = 38
const ER_NAME_TYPE_GAP = 28
const ER_RANK_GAP = 168
const ER_SIBLING_GAP = 88

/**
 * Measure one ER entity card from its header label and optional `fields`.
 * @param node - `{ label, fields?, width?, height?, fontSize? }`.
 * @returns `{ width, height, hasKeys, nameWidth, typeWidth }`.
 */
function measureErNode(node) {
  const fields = Array.isArray(node.fields) ? node.fields : []
  const headerSize = measure(node.label, node.fontSize ?? 20, 'text')
  const hasKeys = fields.some(field => typeof field?.key === 'string' && field.key.trim() !== '')
  let maxName = 0
  let maxType = 0
  for (const field of fields) {
    const nameText = String(field?.name ?? '')
    const typeText = String(field?.type ?? '')
    maxName = Math.max(maxName, measure(nameText, 15, 'text').width)
    if (typeText !== '') maxType = Math.max(maxType, measure(typeText, 14, 'text').width)
  }
  const rowWidth = fields.length === 0
    ? 0
    : ER_PAD_X * 2 + (hasKeys ? ER_KEY_COL : 0) + maxName + (maxType > 0 ? ER_NAME_TYPE_GAP + maxType : 0)
  const naturalWidth = Math.min(460, Math.max(220, headerSize.width + 52, Math.ceil(rowWidth)))
  const naturalHeight = fields.length === 0
    ? Math.max(68, ER_HEADER_H + 18)
    : ER_HEADER_H + ER_BODY_PAD_Y * 2 + fields.length * ER_ROW_H
  return {
    width: node.width ?? naturalWidth,
    height: node.height ?? naturalHeight,
    hasKeys,
    nameWidth: maxName,
    typeWidth: maxType,
  }
}

/**
 * Place ER entity cards with generous room for crow's foot connectors and
 * relationship labels. Defaults to left-to-right ranking (or a grid when
 * `columns` is specified) so multi-entity schemas form a balanced widescreen view.
 * @param spec - `{ nodes, edges, direction, columns }`.
 * @returns node id to `{ x, y, width, height }`.
 */
function erLayout(spec) {
  const nodes = spec.nodes ?? []
  const edges = spec.edges ?? []
  const boxes = new Map()
  if (nodes.length === 0) return boxes

  if (typeof spec.columns === 'number' && Number.isFinite(spec.columns) && spec.columns > 0) {
    const columns = Math.max(1, Math.min(nodes.length, Math.round(spec.columns)))
    const rows = Math.ceil(nodes.length / columns)
    const widths = new Array(columns).fill(0)
    const heights = new Array(rows).fill(0)
    const measured = nodes.map(node => measureErNode(node))
    nodes.forEach((node, index) => {
      const col = index % columns
      const row = Math.floor(index / columns)
      widths[col] = Math.max(widths[col], measured[index].width)
      heights[row] = Math.max(heights[row], measured[index].height)
    })
    nodes.forEach((node, index) => {
      const col = index % columns
      const row = Math.floor(index / columns)
      const x = widths.slice(0, col).reduce((sum, w) => sum + w + ER_RANK_GAP, 0)
      const y = heights.slice(0, row).reduce((sum, h) => sum + h + ER_SIBLING_GAP, 0)
      boxes.set(node.id, {
        x: x + (widths[col] - measured[index].width) / 2,
        y: y + (heights[row] - measured[index].height) / 2,
        width: measured[index].width,
        height: measured[index].height,
      })
    })
    normalise(boxes)
    return boxes
  }

  // Default to LR for ER diagrams unless TB was explicitly requested.
  const vertical = spec.direction === 'TB'
  const { ranks } = ranksOf(nodes, edges)
  const groups = new Map()
  for (const node of nodes) {
    const rank = ranks.get(node.id) ?? 0
    if (!groups.has(rank)) groups.set(rank, [])
    groups.get(rank).push(node)
  }
  const orderedRanks = [...groups.keys()].sort((a, b) => a - b)
  let cursor = 0
  for (const rank of orderedRanks) {
    const members = groups.get(rank)
    let cross = 0
    let depth = 0
    for (const node of members) {
      const size = measureErNode(node)
      if (vertical) {
        boxes.set(node.id, { x: cross, y: cursor, width: size.width, height: size.height })
        cross += size.width + ER_SIBLING_GAP
        depth = Math.max(depth, size.height)
      } else {
        boxes.set(node.id, { x: cursor, y: cross, width: size.width, height: size.height })
        cross += size.height + ER_SIBLING_GAP
        depth = Math.max(depth, size.width)
      }
    }
    cursor += depth + ER_RANK_GAP
  }
  let extent = 0
  for (const box of boxes.values()) extent = Math.max(extent, vertical ? box.x + box.width : box.y + box.height)
  for (const rank of orderedRanks) {
    const members = groups.get(rank)
    let span = 0
    for (const node of members) {
      const box = boxes.get(node.id)
      span = Math.max(span, vertical ? box.x + box.width : box.y + box.height)
    }
    const shift = (extent - span) / 2
    for (const node of members) {
      const box = boxes.get(node.id)
      if (vertical) box.x += shift
      else box.y += shift
    }
  }
  normalise(boxes)
  return boxes
}

/**
 * Resolve crow's foot arrowheads from an ER edge's `cardinality` notation.
 * Supports: `1:1`, `1:N`, `N:1`, `N:M`, `1:0..N`, `0..N:1`, `1:1..N`, `1..N:1`.
 * @param edge - spec edge.
 * @returns `{ startArrowhead, endArrowhead }`.
 */
function erArrowheads(edge) {
  if (edge.arrow === 'none') return { startArrowhead: null, endArrowhead: null }
  const card = String(edge.cardinality ?? '1:N').trim().toUpperCase()
  switch (card) {
    case '1:1':
      return { startArrowhead: 'crowfoot_one', endArrowhead: 'crowfoot_one' }
    case '1:1..N':
    case '1:1..M':
      return { startArrowhead: 'crowfoot_one', endArrowhead: 'crowfoot_one_or_many' }
    case '1..N:1':
    case '1..M:1':
      return { startArrowhead: 'crowfoot_one_or_many', endArrowhead: 'crowfoot_one' }
    case 'N:1':
    case 'M:1':
    case '0..N:1':
      return { startArrowhead: 'crowfoot_many', endArrowhead: 'crowfoot_one' }
    case 'N:M':
    case 'M:N':
    case '0..N:0..N':
      return { startArrowhead: 'crowfoot_many', endArrowhead: 'crowfoot_many' }
    case '1..N:1..N':
      return { startArrowhead: 'crowfoot_one_or_many', endArrowhead: 'crowfoot_one_or_many' }
    case '1:N':
    case '1:M':
    case '1:0..N':
    default:
      return { startArrowhead: 'crowfoot_one', endArrowhead: 'crowfoot_many' }
  }
}

/**
 * Test whether the line segment `(ax, ay) -> (bx, by)` intersects an axis-aligned
 * box expanded by a small margin, used to keep ER connectors from slicing across
 * intermediate entity cards.
 */
function segmentHitsBox(ax, ay, bx, by, box, pad = 10) {
  const minX = box.x - pad
  const maxX = box.x + box.width + pad
  const minY = box.y - pad
  const maxY = box.y + box.height + pad
  let t0 = 0
  let t1 = 1
  const dx = bx - ax
  const dy = by - ay
  const clip = (p, q) => {
    if (Math.abs(p) < 1e-9) return q >= 0
    const r = q / p
    if (p < 0) {
      if (r > t1) return false
      if (r > t0) t0 = r
    } else {
      if (r < t0) return false
      if (r < t1) t1 = r
    }
    return true
  }
  return clip(-dx, ax - minX) && clip(dx, maxX - ax) && clip(-dy, ay - minY) && clip(dy, maxY - ay)
}

/**
 * Build Excalidraw skeletons for a hand-drawn Entity-Relationship (ER) diagram:
 * tinted rounded entity table cards with structured PK/FK/field/type rows, plus
 * native Excalidraw crow's foot cardinality connectors.
 * @param spec - `{ nodes, edges, direction, columns, style, animate }`.
 * @param theme - canvas theme.
 * @param offset - translation applied to every element.
 * @param taken - ids already used in the scene.
 * @returns `{ skeletons, centerTargets, rightTargets, contentBounds }`.
 */
function buildErSkeletons(spec, theme, offset, taken) {
  const boxes = erLayout(spec)
  for (const node of spec.nodes ?? []) {
    const box = boxes.get(node.id)
    if (box === undefined) continue
    if (typeof node.x === 'number' && Number.isFinite(node.x)) box.x = node.x
    if (typeof node.y === 'number' && Number.isFinite(node.y)) box.y = node.y
  }
  const isClean = spec.style === 'clean'
  const fontFamily = isClean ? FONT_CLEAN : FONT_HANDDRAWN
  const roughness = isClean ? 0 : 1
  const ink = inkOf(theme)
  const mutedInk = mutedInkOf(theme)
  const arrowInk = arrowInkOf(theme)
  const { ranks } = ranksOf(spec.nodes ?? [], spec.edges ?? [])
  const animate = spec.animate === undefined || spec.animate === false
    ? null
    : {
      duration: Math.max(50, Math.round(
        typeof spec.animate === 'object' && spec.animate !== null
          ? spec.animate.duration ?? spec.animateDuration ?? 500
          : spec.animateDuration ?? 500,
      )),
      lastRank: ranks.size === 0 ? 0 : Math.max(...ranks.values()),
    }
  const orderOf = (rank, phase) => (animate === null ? undefined : { order: phase + rank, duration: animate.duration })
  const usedIds = new Set(taken)
  const uniqueId = (wanted) => {
    let candidate = String(wanted)
    let index = 2
    while (usedIds.has(candidate)) candidate = `${wanted}-${index++}`
    usedIds.add(candidate)
    return candidate
  }
  const skeletons = []
  const centerTargets = new Map()
  const rightTargets = new Map()
  const idMap = new Map()
  const sceneBoxes = new Map()

  let contentMinX = Number.POSITIVE_INFINITY
  let contentMinY = Number.POSITIVE_INFINITY
  let contentMaxX = Number.NEGATIVE_INFINITY
  let contentMaxY = Number.NEGATIVE_INFINITY

  ;(spec.nodes ?? []).forEach((node, index) => {
    const box = boxes.get(node.id)
    if (box === undefined) return
    const x = box.x + offset.x
    const y = box.y + offset.y
    sceneBoxes.set(node.id, { x, y, width: box.width, height: box.height })
    contentMinX = Math.min(contentMinX, x)
    contentMinY = Math.min(contentMinY, y)
    contentMaxX = Math.max(contentMaxX, x + box.width)
    contentMaxY = Math.max(contentMaxY, y + box.height)

    const id = uniqueId(node.id)
    idMap.set(node.id, id)
    const fallbackColor = SEQUENCE_PARTICIPANT_CYCLE[index % SEQUENCE_PARTICIPANT_CYCLE.length]
    const accent = PALETTE[node.color] ?? PALETTE[fallbackColor]
    const fields = Array.isArray(node.fields) ? node.fields : []
    const groupId = `entity:${node.id}`
    const anim = animate === null ? {} : { customData: { animate: orderOf(ranks.get(node.id) ?? 0, 2) } }

    if (fields.length === 0) {
      skeletons.push({
        id,
        type: 'rectangle',
        x,
        y,
        width: box.width,
        height: box.height,
        strokeColor: accent.stroke,
        backgroundColor: accent.fill,
        fillStyle: 'solid',
        strokeWidth: 2,
        roughness,
        ...(!isClean || node.shape === 'round' ? { roundness: { type: 3 } } : {}),
        ...anim,
        label: {
          text: node.label,
          strokeColor: '#2b2d30',
          fontSize: node.fontSize ?? 20,
          fontFamily,
        },
      })
      return
    }

    // 1. Outer entity card (carries the entity's own id for arrow bindings & edits).
    skeletons.push({
      id,
      type: 'rectangle',
      x,
      y,
      width: box.width,
      height: box.height,
      strokeColor: accent.stroke,
      backgroundColor: '#ffffff',
      fillStyle: 'solid',
      strokeWidth: 2,
      roughness,
      ...(!isClean ? { roundness: { type: 3 } } : {}),
      groupIds: [groupId],
      ...anim,
    })

    // 2. Coloured header band with centered entity title.
    skeletons.push({
      id: uniqueId(`${id}:header`),
      type: 'rectangle',
      x,
      y,
      width: box.width,
      height: ER_HEADER_H,
      strokeColor: accent.stroke,
      backgroundColor: accent.fill,
      fillStyle: 'solid',
      strokeWidth: 2,
      roughness,
      ...(!isClean ? { roundness: { type: 3 } } : {}),
      groupIds: [groupId],
      ...anim,
      label: {
        text: node.label,
        strokeColor: '#2b2d30',
        fontSize: node.fontSize ?? 19,
        fontFamily,
      },
    })

    // 3. Structured field rows: optional key badge (PK/FK/UK), field name, right-aligned type.
    const hasKeys = fields.some(field => typeof field?.key === 'string' && field.key.trim() !== '')
    const nameX = x + ER_PAD_X + (hasKeys ? ER_KEY_COL : 0)
    const rightEdgeX = x + box.width - ER_PAD_X
    fields.forEach((field, rowIndex) => {
      const rowY = y + ER_HEADER_H + ER_BODY_PAD_Y + rowIndex * ER_ROW_H
      const key = typeof field?.key === 'string' ? field.key.trim().toUpperCase() : ''
      if (key !== '') {
        skeletons.push({
          id: uniqueId(`${id}:key:${rowIndex}`),
          type: 'text',
          x: x + ER_PAD_X,
          y: rowY + 4,
          strokeColor: ER_KEY_COLOR[key] ?? accent.stroke,
          text: key,
          fontSize: 13,
          fontFamily,
          roughness,
          textAlign: 'left',
          verticalAlign: 'top',
          groupIds: [groupId],
          ...anim,
        })
      }
      const fieldName = String(field?.name ?? '')
      if (fieldName !== '') {
        skeletons.push({
          id: uniqueId(`${id}:field:${rowIndex}`),
          type: 'text',
          x: nameX,
          y: rowY + 2,
          strokeColor: ink,
          text: fieldName,
          fontSize: 15,
          fontFamily,
          roughness,
          textAlign: 'left',
          verticalAlign: 'top',
          groupIds: [groupId],
          ...anim,
        })
      }
      const fieldType = String(field?.type ?? '')
      if (fieldType !== '') {
        const typeId = uniqueId(`${id}:type:${rowIndex}`)
        const est = measure(fieldType, 14, 'text')
        rightTargets.set(typeId, rightEdgeX)
        skeletons.push({
          id: typeId,
          type: 'text',
          x: rightEdgeX - est.width,
          y: rowY + 3,
          strokeColor: mutedInk,
          text: fieldType,
          fontSize: 14,
          fontFamily,
          roughness,
          textAlign: 'right',
          verticalAlign: 'top',
          groupIds: [groupId],
          ...anim,
        })
      }
    })
  })

  // 4. Crow's foot relationship connectors.
  const pairCounts = new Map()
  for (const edge of spec.edges ?? []) {
    const startBox = sceneBoxes.get(edge.from)
    const endBox = sceneBoxes.get(edge.to)
    if (startBox === undefined || endBox === undefined) continue
    const fromId = idMap.get(edge.from) ?? edge.from
    const toId = idMap.get(edge.to) ?? edge.to
    const { startArrowhead, endArrowhead } = erArrowheads(edge)
    const strokeColor = (edge.color && PALETTE[edge.color]?.stroke) ?? arrowInk
    const anim = animate === null ? {} : { customData: { animate: orderOf(0, 3 + animate.lastRank) } }

    if (edge.from === edge.to) {
      // Self-referencing relationship (e.g. categories.parent_id -> categories.id).
      // Pick a side of the card that has no other connector leaving toward it so
      // the loop label never collides with a neighbouring relationship arrow.
      const busySides = new Set()
      const sc = centreOf(startBox)
      for (const other of spec.edges ?? []) {
        if (other === edge || other.from === other.to) continue
        const peerId = other.from === edge.from ? other.to : other.to === edge.from ? other.from : null
        if (peerId === null) continue
        const peerBox = sceneBoxes.get(peerId)
        if (peerBox === undefined) continue
        const pc = centreOf(peerBox)
        const dx = pc.x - sc.x
        const dy = pc.y - sc.y
        if (Math.abs(dx) >= Math.abs(dy)) busySides.add(dx >= 0 ? 'right' : 'left')
        else busySides.add(dy >= 0 ? 'bottom' : 'top')
      }
      const side = ['bottom', 'right', 'left', 'top'].find(candidate => !busySides.has(candidate)) ?? 'bottom'
      const reach = 52
      const span = 56
      let anchorX
      let anchorY
      let loopPoints
      if (side === 'bottom') {
        anchorX = startBox.x + startBox.width / 2 - span / 2
        anchorY = startBox.y + startBox.height
        loopPoints = [[0, 0], [0, reach], [span, reach], [span, 0]]
      } else if (side === 'left') {
        anchorX = startBox.x
        anchorY = startBox.y + ER_HEADER_H + 18
        loopPoints = [[0, 0], [-reach, 0], [-reach, span], [0, span]]
      } else if (side === 'top') {
        anchorX = startBox.x + startBox.width / 2 - span / 2
        anchorY = startBox.y
        loopPoints = [[0, 0], [0, -reach], [span, -reach], [span, 0]]
      } else {
        anchorX = startBox.x + startBox.width
        anchorY = startBox.y + ER_HEADER_H + 18
        loopPoints = [[0, 0], [reach, 0], [reach, span], [0, span]]
      }
      const skeleton = {
        id: uniqueId(`er:${edge.from}->${edge.to}`),
        type: 'arrow',
        x: anchorX,
        y: anchorY,
        points: loopPoints,
        strokeColor,
        strokeWidth: 2,
        strokeStyle: edge.dashed === true ? 'dashed' : 'solid',
        roughness,
        ...(isClean ? {} : { roundness: { type: 2 } }),
        startArrowhead,
        endArrowhead,
        ...anim,
      }
      if (edge.label) skeleton.label = { text: edge.label, strokeColor: mutedInk, fontSize: 15, fontFamily }
      skeletons.push(skeleton)
      continue
    }

    const pairKey = [edge.from, edge.to].sort().join('\u0000')
    const seen = pairCounts.get(pairKey) ?? 0
    pairCounts.set(pairKey, seen + 1)

    const startCentre = centreOf(startBox)
    const endCentre = centreOf(endBox)
    const from = boundaryPoint(startBox, endCentre, 'rect')
    const to = boundaryPoint(endBox, startCentre, 'rect')

    // Check if the straight connector slices across any intermediate entity card.
    const obstacles = []
    for (const [otherId, otherBox] of sceneBoxes) {
      if (otherId === edge.from || otherId === edge.to) continue
      if (segmentHitsBox(from.x, from.y, to.x, to.y, otherBox)) obstacles.push(otherBox)
    }

    let points = [[0, 0], [to.x - from.x, to.y - from.y]]
    if (obstacles.length > 0 || seen > 0) {
      // Gentle detour midpoint perpendicular to the connector (or clearing the obstacle).
      const dx = to.x - from.x
      const dy = to.y - from.y
      const len = Math.max(1, Math.hypot(dx, dy))
      const nx = -dy / len
      const ny = dx / len
      const sign = seen % 2 === 0 ? 1 : -1
      const offsetDist = obstacles.length > 0
        ? Math.max(96, ...obstacles.map(b => Math.min(b.width, b.height) * 0.65))
        : 44 * Math.ceil(seen / 2)
      const midX = dx / 2 + nx * offsetDist * sign
      const midY = dy / 2 + ny * offsetDist * sign
      points = [[0, 0], [midX, midY], [dx, dy]]
    }

    const skeleton = {
      id: uniqueId(`er:${edge.from}->${edge.to}`),
      type: 'arrow',
      x: from.x,
      y: from.y,
      points,
      strokeColor,
      strokeWidth: 2,
      strokeStyle: edge.dashed === true ? 'dashed' : 'solid',
      roughness,
      ...(isClean ? {} : { roundness: { type: 2 } }),
      start: { id: fromId },
      end: { id: toId },
      startArrowhead,
      endArrowhead,
      ...anim,
    }
    if (edge.label) skeleton.label = { text: edge.label, strokeColor: mutedInk, fontSize: 15, fontFamily }
    skeletons.push(skeleton)
  }

  return {
    skeletons,
    centerTargets,
    rightTargets,
    contentBounds: { minX: contentMinX, minY: contentMinY, maxX: contentMaxX, maxY: contentMaxY },
  }
}

/** Spacing constants for cross-functional swimlane flowcharts. */
const SWIMLANE_HEADER_W = 104
const SWIMLANE_HEADER_H = 54
const SWIMLANE_PAD_X = 64
const SWIMLANE_PAD_Y = 36
const SWIMLANE_COL_GAP = 108
const SWIMLANE_SUB_GAP = 32
const SWIMLANE_MIN_LANE_H = 152
const SWIMLANE_MIN_LANE_W = 240

/**
 * Assign each node a process stage column across swimlanes:
 * - Same-lane edge `u -> v` advances the stage (`stage(v) >= stage(u) + 1`).
 * - Cross-lane edge `u -> v` stays on the same stage (`stage(v) >= stage(u)`),
 *   so vertical handoffs between roles line up cleanly on one column.
 * Back edges are ignored during ranking so cycles never push targets backwards.
 * @param nodes - spec nodes.
 * @param edges - spec edges.
 * @param laneOf - node id -> lane index.
 * @returns `{ stages, back }`.
 */
function swimlaneStages(nodes, edges, laneOf) {
  const { back } = ranksOf(nodes, edges)
  const known = new Set(nodes.map(node => node.id))
  const parents = new Map(nodes.map(node => [node.id, []]))
  for (const edge of edges) {
    if (!known.has(edge.from) || !known.has(edge.to) || edge.from === edge.to) continue
    if (back.has(`${edge.from}\u0000${edge.to}`)) continue
    parents.get(edge.to).push(edge.from)
  }
  const stages = new Map()
  const visiting = new Set()
  const visit = (id) => {
    if (stages.has(id)) return stages.get(id)
    if (visiting.has(id)) return 0
    visiting.add(id)
    const upstream = parents.get(id) ?? []
    let stage = 0
    for (const parent of upstream) {
      const parentStage = visit(parent)
      const sameLane = laneOf.get(parent) === laneOf.get(id)
      stage = Math.max(stage, parentStage + (sameLane ? 1 : 0))
    }
    visiting.delete(id)
    stages.set(id, stage)
    return stage
  }
  for (const node of nodes) visit(node.id)
  return { stages, back }
}

/**
 * Lay out a cross-functional swimlane flowchart.
 *
 * - Default (`direction: "LR"`): horizontal lanes stacked top-to-bottom with
 *   role headers in a left column, flow progressing left-to-right across shared
 *   process stage columns.
 * - Vertical (`direction: "TB"`): vertical lanes side-by-side with role headers
 *   across the top, flow progressing top-to-bottom across shared stage rows.
 * @param spec - `{ nodes, edges, groups, direction }`.
 * @returns `{ boxes, lanes, laneOf, stages, back, vertical, totalWidth, totalHeight }`.
 */
function swimlaneLayout(spec) {
  const nodes = spec.nodes ?? []
  const edges = spec.edges ?? []
  const vertical = spec.direction === 'TB'
  const rawGroups = (spec.groups ?? []).length > 0
    ? spec.groups
    : [{ id: 'default', label: '', children: nodes.map(node => node.id) }]

  const byId = new Map(nodes.map(node => [node.id, node]))
  const laneList = rawGroups.map((group, index) => ({
    id: group.id,
    label: group.label ?? '',
    color: group.color ?? null,
    index,
    children: (group.children ?? []).filter(id => byId.has(id)),
  }))

  const laneOf = new Map()
  for (const lane of laneList) {
    for (const id of lane.children) {
      if (!laneOf.has(id)) laneOf.set(id, lane.index)
    }
  }
  // Any node not listed in a group joins a trailing lane so nothing disappears.
  const orphans = nodes.filter(node => !laneOf.has(node.id))
  if (orphans.length > 0) {
    const idx = laneList.length
    laneList.push({ id: 'other', label: '', color: null, index: idx, children: orphans.map(n => n.id) })
    for (const node of orphans) laneOf.set(node.id, idx)
  }

  const { stages, back } = swimlaneStages(nodes, edges, laneOf)
  const stageCount = nodes.length === 0 ? 1 : Math.max(...stages.values()) + 1
  const sizes = new Map(nodes.map(node => [node.id, sizeOf(node)]))

  // Group nodes by (laneIndex, stage) cell so parallel siblings stack neatly.
  const cellNodes = new Map()
  for (const node of nodes) {
    const l = laneOf.get(node.id) ?? 0
    const s = stages.get(node.id) ?? 0
    const key = `${l}:${s}`
    if (!cellNodes.has(key)) cellNodes.set(key, [])
    cellNodes.get(key).push(node)
  }

  const boxes = new Map()
  const lanes = []

  if (!vertical) {
    // Horizontal lanes (left headers, left-to-right flow).
    const headerW = Math.max(
      SWIMLANE_HEADER_W,
      ...laneList.map(lane => (lane.label ? measure(lane.label, 19, 'text').width + 36 : 0)),
    )
    const stageWidths = new Array(stageCount).fill(160)
    for (const node of nodes) {
      const s = stages.get(node.id) ?? 0
      stageWidths[s] = Math.max(stageWidths[s], sizes.get(node.id).width)
    }
    const stageCentres = []
    const colGutters = []
    let cx = headerW + SWIMLANE_PAD_X
    for (let s = 0; s < stageCount; s += 1) {
      stageCentres.push(cx + stageWidths[s] / 2)
      if (s < stageCount - 1) colGutters.push(cx + stageWidths[s] + SWIMLANE_COL_GAP / 2)
      cx += stageWidths[s] + (s < stageCount - 1 ? SWIMLANE_COL_GAP : 0)
    }
    const totalWidth = Math.max(headerW + 320, cx + SWIMLANE_PAD_X)

    let cursorY = 0
    const rowGutters = []
    for (const lane of laneList) {
      if (cursorY > 0) rowGutters.push(cursorY)
      let maxCellH = 0
      for (let s = 0; s < stageCount; s += 1) {
        const list = cellNodes.get(`${lane.index}:${s}`) ?? []
        if (list.length === 0) continue
        const h = list.reduce((sum, node) => sum + sizes.get(node.id).height, 0) + SWIMLANE_SUB_GAP * (list.length - 1)
        maxCellH = Math.max(maxCellH, h)
      }
      const laneH = Math.max(SWIMLANE_MIN_LANE_H, maxCellH + SWIMLANE_PAD_Y * 2)
      lanes.push({
        ...lane,
        x: 0,
        y: cursorY,
        width: totalWidth,
        height: laneH,
        headerRect: { x: 0, y: cursorY, width: headerW, height: laneH },
        bodyRect: { x: headerW, y: cursorY, width: totalWidth - headerW, height: laneH },
      })
      for (let s = 0; s < stageCount; s += 1) {
        const list = cellNodes.get(`${lane.index}:${s}`) ?? []
        if (list.length === 0) continue
        const stackH = list.reduce((sum, node) => sum + sizes.get(node.id).height, 0) + SWIMLANE_SUB_GAP * (list.length - 1)
        let ny = cursorY + (laneH - stackH) / 2
        for (const node of list) {
          const size = sizes.get(node.id)
          boxes.set(node.id, {
            x: stageCentres[s] - size.width / 2,
            y: ny,
            width: size.width,
            height: size.height,
          })
          ny += size.height + SWIMLANE_SUB_GAP
        }
      }
      cursorY += laneH
    }
    const totalHeight = cursorY
    return { boxes, lanes, laneOf, stages, back, vertical, totalWidth, totalHeight, colGutters, rowGutters }
  }

  // Vertical lanes (top headers, top-to-bottom flow).
  const headerH = SWIMLANE_HEADER_H
  const stageHeights = new Array(stageCount).fill(72)
  for (const node of nodes) {
    const s = stages.get(node.id) ?? 0
    stageHeights[s] = Math.max(stageHeights[s], sizes.get(node.id).height)
  }
  const stageCentres = []
  const rowGutters = []
  let cy = headerH + SWIMLANE_PAD_Y
  for (let s = 0; s < stageCount; s += 1) {
    stageCentres.push(cy + stageHeights[s] / 2)
    if (s < stageCount - 1) rowGutters.push(cy + stageHeights[s] + SWIMLANE_COL_GAP / 2)
    cy += stageHeights[s] + (s < stageCount - 1 ? SWIMLANE_COL_GAP : 0)
  }
  const totalHeight = Math.max(headerH + 260, cy + SWIMLANE_PAD_Y)

  let cursorX = 0
  const colGutters = []
  for (const lane of laneList) {
    if (cursorX > 0) colGutters.push(cursorX)
    let maxCellW = lane.label ? measure(lane.label, 19, 'text').width + 44 : 0
    for (let s = 0; s < stageCount; s += 1) {
      const list = cellNodes.get(`${lane.index}:${s}`) ?? []
      if (list.length === 0) continue
      const w = list.reduce((sum, node) => sum + sizes.get(node.id).width, 0) + SWIMLANE_SUB_GAP * (list.length - 1)
      maxCellW = Math.max(maxCellW, w)
    }
    const laneW = Math.max(SWIMLANE_MIN_LANE_W, maxCellW + SWIMLANE_PAD_X)
    lanes.push({
      ...lane,
      x: cursorX,
      y: 0,
      width: laneW,
      height: totalHeight,
      headerRect: { x: cursorX, y: 0, width: laneW, height: headerH },
      bodyRect: { x: cursorX, y: headerH, width: laneW, height: totalHeight - headerH },
    })
    for (let s = 0; s < stageCount; s += 1) {
      const list = cellNodes.get(`${lane.index}:${s}`) ?? []
      if (list.length === 0) continue
      const stackW = list.reduce((sum, node) => sum + sizes.get(node.id).width, 0) + SWIMLANE_SUB_GAP * (list.length - 1)
      let nx = cursorX + (laneW - stackW) / 2
      for (const node of list) {
        const size = sizes.get(node.id)
        boxes.set(node.id, {
          x: nx,
          y: stageCentres[s] - size.height / 2,
          width: size.width,
          height: size.height,
        })
        nx += size.width + SWIMLANE_SUB_GAP
      }
    }
    cursorX += laneW
  }
  const totalWidth = cursorX
  return { boxes, lanes, laneOf, stages, back, vertical, totalWidth, totalHeight, colGutters, rowGutters }
}

/**
 * Semantic label colour for common flowchart branch labels (`是`/`否`) when the
 * edge does not specify an explicit colour.
 */
function branchLabelColor(edge, fallback) {
  if (edge.color !== undefined && PALETTE[edge.color] !== undefined) return PALETTE[edge.color].stroke
  const text = String(edge.label ?? '').trim().toLowerCase()
  if (text === '是' || text === 'yes' || text === 'true' || text === '通过') return '#2f9e44'
  if (text === '否' || text === 'no' || text === 'false' || text === '失败' || text === '拒绝') return '#e07a2f'
  return fallback
}

/**
 * Build Excalidraw skeletons for a hand-drawn cross-functional swimlane flowchart:
 * contiguous role lanes with header cells, semantic shapes (green pills, blue
 * steps, yellow diamonds), and clean orthogonal elbow arrows.
 * @param spec - `{ nodes, edges, groups, direction, style, animate }`.
 * @param theme - canvas theme.
 * @param offset - translation applied to every element.
 * @param taken - ids already used in the scene.
 * @returns `{ skeletons, centerTargets, contentBounds }`.
 */
function buildSwimlaneSkeletons(spec, theme, offset, taken) {
  const layout = swimlaneLayout(spec)
  for (const node of spec.nodes ?? []) {
    const box = layout.boxes.get(node.id)
    if (box === undefined) continue
    if (typeof node.x === 'number' && Number.isFinite(node.x)) box.x = node.x
    if (typeof node.y === 'number' && Number.isFinite(node.y)) box.y = node.y
  }
  const isClean = spec.style === 'clean'
  const fontFamily = isClean ? FONT_CLEAN : FONT_HANDDRAWN
  const roughness = isClean ? 0 : 1
  const ink = inkOf(theme)
  const mutedInk = mutedInkOf(theme)
  const arrowInk = theme === 'dark' ? '#adb5bd' : '#868e96'
  const laneBorder = theme === 'dark' ? '#495057' : '#d5dae1'
  const headerFillDefault = theme === 'dark' ? '#25282e' : '#f3f5f8'
  const bodyFillDefault = theme === 'dark' ? '#181a1e' : '#ffffff'
  const animate = spec.animate === undefined || spec.animate === false
    ? null
    : {
      duration: Math.max(50, Math.round(
        typeof spec.animate === 'object' && spec.animate !== null
          ? spec.animate.duration ?? spec.animateDuration ?? 500
          : spec.animateDuration ?? 500,
      )),
      lastStage: layout.stages.size === 0 ? 0 : Math.max(...layout.stages.values()),
    }
  const orderOf = (stage, phase) => (animate === null ? undefined : { order: phase + stage, duration: animate.duration })
  const usedIds = new Set(taken)
  const uniqueId = (wanted) => {
    let candidate = String(wanted)
    let index = 2
    while (usedIds.has(candidate)) candidate = `${wanted}-${index++}`
    usedIds.add(candidate)
    return candidate
  }
  const skeletons = []
  const idMap = new Map()
  const shapes = new Map()
  const sceneBoxes = new Map()

  // 1. Swimlane header cells + body cells (lowest layer).
  for (const lane of layout.lanes) {
    const laneTint = lane.color && SEQUENCE_PHASE_STYLE[lane.color] ? SEQUENCE_PHASE_STYLE[lane.color] : null
    const headerAccent = lane.color && PALETTE[lane.color] ? PALETTE[lane.color] : null
    const bodyBg = laneTint ? laneTint.fill : bodyFillDefault
    const headerBg = headerAccent ? headerAccent.fill : headerFillDefault
    const borderCol = laneTint ? laneTint.stroke : laneBorder

    skeletons.push({
      id: uniqueId(`lane:${lane.id}`),
      type: 'rectangle',
      x: lane.bodyRect.x + offset.x,
      y: lane.bodyRect.y + offset.y,
      width: lane.bodyRect.width,
      height: lane.bodyRect.height,
      strokeColor: borderCol,
      backgroundColor: bodyBg,
      fillStyle: 'solid',
      strokeWidth: 1.5,
      roughness,
      opacity: 100,
    })
    skeletons.push({
      id: uniqueId(`lane:${lane.id}:header`),
      type: 'rectangle',
      x: lane.headerRect.x + offset.x,
      y: lane.headerRect.y + offset.y,
      width: lane.headerRect.width,
      height: lane.headerRect.height,
      strokeColor: borderCol,
      backgroundColor: headerBg,
      fillStyle: 'solid',
      strokeWidth: 1.5,
      roughness,
      opacity: 100,
      ...(lane.label
        ? {
          label: {
            text: lane.label,
            strokeColor: ink,
            fontSize: 19,
            fontFamily,
          },
        }
        : {}),
    })
  }

  // 2. Flowchart nodes inside their lanes.
  for (const node of spec.nodes ?? []) {
    const box = layout.boxes.get(node.id)
    if (box === undefined) continue
    const x = box.x + offset.x
    const y = box.y + offset.y
    const id = uniqueId(node.id)
    idMap.set(node.id, id)
    const shape = node.shape ?? 'rect'
    shapes.set(node.id, shape)
    sceneBoxes.set(node.id, { x, y, width: box.width, height: box.height })

    const semanticDefault = shape === 'ellipse'
      ? PALETTE.green
      : shape === 'diamond'
        ? PALETTE.yellow
        : PALETTE.blue
    const accent = PALETTE[node.color] ?? semanticDefault
    const anim = animate === null ? {} : { customData: { animate: orderOf(layout.stages.get(node.id) ?? 0, 2) } }
    const fontSize = node.fontSize ?? 19
    if (shape === 'text') {
      skeletons.push({
        id,
        type: 'text',
        x,
        y,
        text: node.label,
        fontSize,
        fontFamily,
        strokeColor: ink,
        roughness,
        ...anim,
      })
      continue
    }
    const type = shape === 'ellipse' ? 'ellipse' : shape === 'diamond' ? 'diamond' : 'rectangle'
    const roundness = type === 'rectangle' && (!isClean || shape === 'round')
      ? { type: 3 }
      : type === 'diamond' && !isClean
        ? { type: 2 }
        : undefined
    skeletons.push({
      id,
      type,
      x,
      y,
      width: box.width,
      height: box.height,
      strokeColor: accent.stroke,
      backgroundColor: accent.fill,
      fillStyle: 'solid',
      strokeWidth: 2,
      roughness,
      ...(roundness === undefined ? {} : { roundness }),
      ...anim,
      label: {
        text: node.label,
        strokeColor: '#2b2d30',
        fontSize,
        fontFamily,
      },
    })
  }

  // 3. Obstacle-free orthogonal / elbow connectors across and within swimlanes.
  const hitsAnyOther = (ax, ay, bx, by, skipA, skipB) => {
    for (const [otherId, otherBox] of sceneBoxes) {
      if (otherId === skipA || otherId === skipB) continue
      if (segmentHitsBox(ax, ay, bx, by, otherBox, 8)) return true
    }
    return false
  }
  const pathClear = (pts, skipA, skipB) => {
    for (let i = 0; i < pts.length - 1; i += 1) {
      if (hitsAnyOther(pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y, skipA, skipB)) return false
    }
    return true
  }
  const pathLength = (pts) => {
    let total = 0
    for (let i = 0; i < pts.length - 1; i += 1) {
      total += Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y)
    }
    return total
  }
  // Track how many arrows attach to each side of a node so multiple incoming
  // arrows on the same side spread apart slightly instead of colliding.
  const portUsage = new Map()
  const portOffset = (nodeId, side) => {
    const key = `${nodeId}:${side}`
    const count = portUsage.get(key) ?? 0
    portUsage.set(key, count + 1)
    if (count === 0) return 0
    const step = Math.ceil(count / 2) * 18
    return count % 2 === 1 ? step : -step
  }
  const colGutters = (layout.colGutters ?? []).map(gx => gx + offset.x)
  const rowGutters = (layout.rowGutters ?? []).map(gy => gy + offset.y)

  for (const edge of spec.edges ?? []) {
    const startBox = sceneBoxes.get(edge.from)
    const endBox = sceneBoxes.get(edge.to)
    if (startBox === undefined || endBox === undefined) continue
    const fromId = idMap.get(edge.from) ?? edge.from
    const toId = idMap.get(edge.to) ?? edge.to
    const sc = centreOf(startBox)
    const ec = centreOf(endBox)
    const sameCol = Math.abs(sc.x - ec.x) < 4
    const sameRow = Math.abs(sc.y - ec.y) < 4
    const strokeColor = (edge.color && PALETTE[edge.color]?.stroke) ?? arrowInk
    const labelColor = branchLabelColor(edge, mutedInk)
    const anim = animate === null ? {} : { customData: { animate: orderOf(0, 3 + animate.lastStage) } }

    let absPoints
    let bound = false

    if (sameCol || sameRow) {
      const from = boundaryPoint(startBox, ec, shapes.get(edge.from))
      const to = boundaryPoint(endBox, sc, shapes.get(edge.to))
      if (!hitsAnyOther(from.x, from.y, to.x, to.y, edge.from, edge.to)) {
        absPoints = [from, to]
        bound = true
      } else if (sameRow) {
        // Jump cleanly via the nearest clear horizontal lane gutter or above the row.
        const candidates = [
          Math.min(startBox.y, endBox.y) - 34,
          Math.max(startBox.y + startBox.height, endBox.y + endBox.height) + 34,
          ...rowGutters,
        ]
        const startPt = { x: sc.x, y: startBox.y }
        const endPt = { x: ec.x, y: endBox.y }
        let best = null
        for (const gy of candidates) {
          const s = { x: sc.x, y: gy < sc.y ? startBox.y : startBox.y + startBox.height }
          const e = { x: ec.x, y: gy < ec.y ? endBox.y : endBox.y + endBox.height }
          const pts = [s, { x: s.x, y: gy }, { x: e.x, y: gy }, e]
          if (pathClear(pts, edge.from, edge.to)) {
            const len = pathLength(pts)
            if (best === null || len < best.len) best = { pts, len }
          }
        }
        absPoints = best?.pts ?? [startPt, { x: startPt.x, y: Math.min(startBox.y, endBox.y) - 34 }, { x: endPt.x, y: Math.min(startBox.y, endBox.y) - 34 }, endPt]
      } else {
        const candidates = [
          Math.max(startBox.x + startBox.width, endBox.x + endBox.width) + 38,
          Math.min(startBox.x, endBox.x) - 38,
          ...colGutters,
        ]
        let best = null
        for (const gx of candidates) {
          const s = { x: gx > sc.x ? startBox.x + startBox.width : startBox.x, y: sc.y }
          const e = { x: gx > ec.x ? endBox.x + endBox.width : endBox.x, y: ec.y }
          const pts = [s, { x: gx, y: s.y }, { x: gx, y: e.y }, e]
          if (pathClear(pts, edge.from, edge.to)) {
            const len = pathLength(pts)
            if (best === null || len < best.len) best = { pts, len }
          }
        }
        const fallbackX = Math.max(startBox.x + startBox.width, endBox.x + endBox.width) + 38
        absPoints = best?.pts ?? [
          { x: startBox.x + startBox.width, y: sc.y },
          { x: fallbackX, y: sc.y },
          { x: fallbackX, y: ec.y },
          { x: endBox.x + endBox.width, y: ec.y },
        ]
      }
    } else {
      // Cross-column AND cross-lane: try 2-segment L-bends first, then 3-segment
      // inter-column / inter-lane gutter channels so arrows never cut across a box.
      const goingRight = ec.x > sc.x
      const goingDown = ec.y > sc.y
      const vhSideEnd = goingRight ? 'left' : 'right'
      const vhShiftY = portOffset(edge.to, vhSideEnd)
      const vhEndY = Math.max(endBox.y + 14, Math.min(endBox.y + endBox.height - 14, ec.y + vhShiftY))
      const vhPts = [
        { x: sc.x, y: goingDown ? startBox.y + startBox.height : startBox.y },
        { x: sc.x, y: vhEndY },
        { x: goingRight ? endBox.x : endBox.x + endBox.width, y: vhEndY },
      ]
      const hvPts = [
        { x: goingRight ? startBox.x + startBox.width : startBox.x, y: sc.y },
        { x: ec.x, y: sc.y },
        { x: ec.x, y: goingDown ? endBox.y : endBox.y + endBox.height },
      ]
      if (pathClear(vhPts, edge.from, edge.to)) {
        absPoints = vhPts
      } else if (pathClear(hvPts, edge.from, edge.to)) {
        absPoints = hvPts
      } else {
        // Both L-bends hit an intermediate node: search 3-segment gutter channels.
        let best = null
        const consider = (pts) => {
          if (!pathClear(pts, edge.from, edge.to)) return
          const len = pathLength(pts)
          if (best === null || len < best.len) best = { pts, len }
        }
        for (const gx of colGutters) {
          const sx = gx >= sc.x ? startBox.x + startBox.width : startBox.x
          const ex = gx >= ec.x ? endBox.x + endBox.width : endBox.x
          consider([{ x: sx, y: sc.y }, { x: gx, y: sc.y }, { x: gx, y: ec.y }, { x: ex, y: ec.y }])
        }
        for (const gy of rowGutters) {
          const sy = gy >= sc.y ? startBox.y + startBox.height : startBox.y
          const ey = gy >= ec.y ? endBox.y + endBox.height : endBox.y
          consider([{ x: sc.x, y: sy }, { x: sc.x, y: gy }, { x: ec.x, y: gy }, { x: ec.x, y: ey }])
        }
        absPoints = best?.pts ?? vhPts
      }
    }

    const startPt = absPoints[0]
    const points = absPoints.map(pt => [pt.x - startPt.x, pt.y - startPt.y])
    const skeleton = {
      id: uniqueId(`swim:${edge.from}->${edge.to}`),
      type: 'arrow',
      x: startPt.x,
      y: startPt.y,
      points,
      strokeColor,
      strokeWidth: 2,
      strokeStyle: edge.dashed === true ? 'dashed' : 'solid',
      roughness,
      ...(points.length === 2 && !isClean ? { roundness: { type: 2 } } : {}),
      ...(bound ? { start: { id: fromId }, end: { id: toId } } : {}),
      startArrowhead: edge.arrow === 'both' ? 'arrow' : null,
      endArrowhead: edge.arrow === 'none' ? null : 'arrow',
      ...anim,
    }
    if (edge.label) {
      skeleton.label = {
        text: edge.label,
        strokeColor: labelColor,
        fontSize: 15,
        fontFamily,
      }
    }
    skeletons.push(skeleton)
  }

  return {
    skeletons,
    centerTargets: new Map(),
    contentBounds: {
      minX: offset.x,
      minY: offset.y,
      maxX: offset.x + layout.totalWidth,
      maxY: offset.y + layout.totalHeight,
    },
  }
}

/** Spacing constants for State Machine diagrams. */
const STATE_RANK_GAP = 164
const STATE_SIBLING_GAP = 96
const STATE_HEADER_H = 44
const STATE_DESC_LINE_H = 24
const STATE_DESC_PAD_Y = 10

/**
 * Measure one state node: start/end markers are compact circles; states with
 * `description` grow a tidy action compartment below the state title.
 */
function measureStateNode(node) {
  if (node.shape === 'start') return { width: 32, height: 32 }
  if (node.shape === 'end') return { width: 38, height: 38 }
  const descLines = typeof node.description === 'string' && node.description.trim() !== ''
    ? node.description.split('\n')
    : []
  if (descLines.length === 0) return sizeOf(node)
  const titleSize = measure(node.label, node.fontSize ?? 20, 'text')
  const maxDescW = Math.max(...descLines.map(line => measure(line, 14, 'text').width))
  const width = node.width ?? Math.min(420, Math.max(196, titleSize.width + 48, maxDescW + 40))
  const height = node.height ?? (STATE_HEADER_H + STATE_DESC_PAD_Y * 2 + descLines.length * STATE_DESC_LINE_H)
  return { width, height }
}

/**
 * Place state machine nodes in rank order (default LR, or TB when requested).
 */
function stateLayout(spec) {
  const nodes = spec.nodes ?? []
  const edges = spec.edges ?? []
  const vertical = spec.direction === 'TB'
  const { ranks } = ranksOf(nodes, edges)
  const groups = new Map()
  for (const node of nodes) {
    const rank = ranks.get(node.id) ?? 0
    if (!groups.has(rank)) groups.set(rank, [])
    groups.get(rank).push(node)
  }
  const boxes = new Map()
  const orderedRanks = [...groups.keys()].sort((a, b) => a - b)
  let cursor = 0
  for (const rank of orderedRanks) {
    const members = groups.get(rank)
    let cross = 0
    let depth = 0
    for (const node of members) {
      const size = measureStateNode(node)
      if (vertical) {
        boxes.set(node.id, { x: cross, y: cursor, width: size.width, height: size.height })
        cross += size.width + STATE_SIBLING_GAP
        depth = Math.max(depth, size.height)
      } else {
        boxes.set(node.id, { x: cursor, y: cross, width: size.width, height: size.height })
        cross += size.height + STATE_SIBLING_GAP
        depth = Math.max(depth, size.width)
      }
    }
    cursor += depth + STATE_RANK_GAP
  }
  let extent = 0
  for (const box of boxes.values()) extent = Math.max(extent, vertical ? box.x + box.width : box.y + box.height)
  for (const rank of orderedRanks) {
    const members = groups.get(rank)
    let span = 0
    for (const node of members) {
      const box = boxes.get(node.id)
      span = Math.max(span, vertical ? box.x + box.width : box.y + box.height)
    }
    const shift = (extent - span) / 2
    for (const node of members) {
      const box = boxes.get(node.id)
      if (vertical) box.x += shift
      else box.y += shift
    }
  }
  normalise(boxes)
  return boxes
}

/**
 * Build Excalidraw skeletons for a hand-drawn State Machine diagram:
 * solid start circle, bullseye end circle, rounded state cards (with optional
 * `description` action body), bowed bidirectional/parallel transitions so
 * `A <-> B` arrows never overlap, curved obstacle-avoiding back arcs, and
 * free-side self-transitions.
 */
function buildStateSkeletons(spec, theme, offset, taken) {
  const boxes = stateLayout(spec)
  for (const node of spec.nodes ?? []) {
    const box = boxes.get(node.id)
    if (box === undefined) continue
    if (typeof node.x === 'number' && Number.isFinite(node.x)) box.x = node.x
    if (typeof node.y === 'number' && Number.isFinite(node.y)) box.y = node.y
  }
  const isClean = spec.style === 'clean'
  const fontFamily = isClean ? FONT_CLEAN : FONT_HANDDRAWN
  const roughness = isClean ? 0 : 1
  const ink = inkOf(theme)
  const mutedInk = mutedInkOf(theme)
  const arrowInk = arrowInkOf(theme)
  const { ranks } = ranksOf(spec.nodes ?? [], spec.edges ?? [])
  const animate = spec.animate === undefined || spec.animate === false
    ? null
    : {
      duration: Math.max(50, Math.round(
        typeof spec.animate === 'object' && spec.animate !== null
          ? spec.animate.duration ?? spec.animateDuration ?? 500
          : spec.animateDuration ?? 500,
      )),
      lastRank: ranks.size === 0 ? 0 : Math.max(...ranks.values()),
    }
  const orderOf = (rank, phase) => (animate === null ? undefined : { order: phase + rank, duration: animate.duration })
  const usedIds = new Set(taken)
  const uniqueId = (wanted) => {
    let candidate = String(wanted)
    let index = 2
    while (usedIds.has(candidate)) candidate = `${wanted}-${index++}`
    usedIds.add(candidate)
    return candidate
  }
  const skeletons = []
  const idMap = new Map()
  const shapes = new Map()
  const sceneBoxes = new Map()

  let contentMinX = Number.POSITIVE_INFINITY
  let contentMinY = Number.POSITIVE_INFINITY
  let contentMaxX = Number.NEGATIVE_INFINITY
  let contentMaxY = Number.NEGATIVE_INFINITY

  for (const node of spec.nodes ?? []) {
    const box = boxes.get(node.id)
    if (box === undefined) continue
    const x = box.x + offset.x
    const y = box.y + offset.y
    const id = uniqueId(node.id)
    idMap.set(node.id, id)
    sceneBoxes.set(node.id, { x, y, width: box.width, height: box.height })
    contentMinX = Math.min(contentMinX, x)
    contentMinY = Math.min(contentMinY, y)
    contentMaxX = Math.max(contentMaxX, x + box.width)
    contentMaxY = Math.max(contentMaxY, y + box.height)
    const anim = animate === null ? {} : { customData: { animate: orderOf(ranks.get(node.id) ?? 0, 2) } }

    if (node.shape === 'start') {
      shapes.set(node.id, 'ellipse')
      skeletons.push({
        id,
        type: 'ellipse',
        x,
        y,
        width: box.width,
        height: box.height,
        strokeColor: ink,
        backgroundColor: ink,
        fillStyle: 'solid',
        strokeWidth: 2,
        roughness,
        ...anim,
      })
      continue
    }
    if (node.shape === 'end') {
      shapes.set(node.id, 'ellipse')
      const groupId = `state:${node.id}`
      const inner = Math.round(box.width * 0.56)
      const inset = (box.width - inner) / 2
      skeletons.push({
        id,
        type: 'ellipse',
        x,
        y,
        width: box.width,
        height: box.height,
        strokeColor: ink,
        backgroundColor: 'transparent',
        fillStyle: 'solid',
        strokeWidth: 2,
        roughness,
        groupIds: [groupId],
        ...anim,
      })
      skeletons.push({
        id: uniqueId(`${id}:inner`),
        type: 'ellipse',
        x: x + inset,
        y: y + inset,
        width: inner,
        height: inner,
        strokeColor: ink,
        backgroundColor: ink,
        fillStyle: 'solid',
        strokeWidth: 2,
        roughness,
        groupIds: [groupId],
        ...anim,
      })
      continue
    }

    const shape = node.shape ?? 'round'
    shapes.set(node.id, shape)
    const accent = PALETTE[node.color] ?? PALETTE.blue
    const descLines = typeof node.description === 'string' && node.description.trim() !== ''
      ? node.description.split('\n')
      : []

    if (descLines.length > 0 && shape !== 'diamond' && shape !== 'ellipse') {
      const groupId = `state:${node.id}`
      skeletons.push({
        id,
        type: 'rectangle',
        x,
        y,
        width: box.width,
        height: box.height,
        strokeColor: accent.stroke,
        backgroundColor: '#ffffff',
        fillStyle: 'solid',
        strokeWidth: 2,
        roughness,
        ...(!isClean ? { roundness: { type: 3 } } : {}),
        groupIds: [groupId],
        ...anim,
      })
      skeletons.push({
        id: uniqueId(`${id}:header`),
        type: 'rectangle',
        x,
        y,
        width: box.width,
        height: STATE_HEADER_H,
        strokeColor: accent.stroke,
        backgroundColor: accent.fill,
        fillStyle: 'solid',
        strokeWidth: 2,
        roughness,
        ...(!isClean ? { roundness: { type: 3 } } : {}),
        groupIds: [groupId],
        ...anim,
        label: {
          text: node.label,
          strokeColor: '#2b2d30',
          fontSize: node.fontSize ?? 19,
          fontFamily,
        },
      })
      skeletons.push({
        id: uniqueId(`${id}:desc`),
        type: 'text',
        x: x + 16,
        y: y + STATE_HEADER_H + STATE_DESC_PAD_Y,
        strokeColor: mutedInk,
        text: descLines.join('\n'),
        fontSize: 14,
        fontFamily,
        roughness,
        textAlign: 'left',
        verticalAlign: 'top',
        groupIds: [groupId],
        ...anim,
      })
      continue
    }

    const type = shape === 'ellipse' ? 'ellipse' : shape === 'diamond' ? 'diamond' : 'rectangle'
    const roundness = type === 'rectangle' && (!isClean || shape === 'round')
      ? { type: 3 }
      : type === 'diamond' && !isClean
        ? { type: 2 }
        : undefined
    skeletons.push({
      id,
      type,
      x,
      y,
      width: box.width,
      height: box.height,
      strokeColor: accent.stroke,
      backgroundColor: accent.fill,
      fillStyle: 'solid',
      strokeWidth: 2,
      roughness,
      ...(roundness === undefined ? {} : { roundness }),
      ...anim,
      label: {
        text: node.label,
        strokeColor: '#2b2d30',
        fontSize: node.fontSize ?? 19,
        fontFamily,
      },
    })
  }

  // Group edges by unordered pair so bidirectional `A <-> B` and parallel edges
  // bow cleanly to opposite sides instead of overlapping.
  const pairEdges = new Map()
  for (const edge of spec.edges ?? []) {
    if (edge.from === edge.to) continue
    const key = [edge.from, edge.to].sort().join('\u0000')
    if (!pairEdges.has(key)) pairEdges.set(key, [])
    pairEdges.get(key).push(edge)
  }
  const pairCursor = new Map()

  for (const edge of spec.edges ?? []) {
    const startBox = sceneBoxes.get(edge.from)
    const endBox = sceneBoxes.get(edge.to)
    if (startBox === undefined || endBox === undefined) continue
    const fromId = idMap.get(edge.from) ?? edge.from
    const toId = idMap.get(edge.to) ?? edge.to
    const strokeColor = (edge.color && PALETTE[edge.color]?.stroke) ?? arrowInk
    const labelColor = (edge.color && PALETTE[edge.color]?.stroke) ?? mutedInk
    const anim = animate === null ? {} : { customData: { animate: orderOf(0, 3 + animate.lastRank) } }

    if (edge.from === edge.to) {
      // Self-transition on a free side.
      const busySides = new Set()
      const sc = centreOf(startBox)
      for (const other of spec.edges ?? []) {
        if (other === edge || other.from === other.to) continue
        const peerId = other.from === edge.from ? other.to : other.to === edge.from ? other.from : null
        if (peerId === null) continue
        const peerBox = sceneBoxes.get(peerId)
        if (peerBox === undefined) continue
        const pc = centreOf(peerBox)
        const dx = pc.x - sc.x
        const dy = pc.y - sc.y
        if (Math.abs(dx) >= Math.abs(dy)) busySides.add(dx >= 0 ? 'right' : 'left')
        else busySides.add(dy >= 0 ? 'bottom' : 'top')
      }
      const side = ['top', 'bottom', 'right', 'left'].find(c => !busySides.has(c)) ?? 'top'
      const reach = 48
      const span = 52
      let ax
      let ay
      let pts
      if (side === 'top') {
        ax = startBox.x + startBox.width / 2 - span / 2
        ay = startBox.y
        pts = [[0, 0], [0, -reach], [span, -reach], [span, 0]]
      } else if (side === 'bottom') {
        ax = startBox.x + startBox.width / 2 - span / 2
        ay = startBox.y + startBox.height
        pts = [[0, 0], [0, reach], [span, reach], [span, 0]]
      } else if (side === 'left') {
        ax = startBox.x
        ay = startBox.y + startBox.height / 2 - span / 2
        pts = [[0, 0], [-reach, 0], [-reach, span], [0, span]]
      } else {
        ax = startBox.x + startBox.width
        ay = startBox.y + startBox.height / 2 - span / 2
        pts = [[0, 0], [reach, 0], [reach, span], [0, span]]
      }
      const skeleton = {
        id: uniqueId(`state:${edge.from}->${edge.to}`),
        type: 'arrow',
        x: ax,
        y: ay,
        points: pts,
        strokeColor,
        strokeWidth: 2,
        strokeStyle: edge.dashed === true ? 'dashed' : 'solid',
        roughness,
        roundness: { type: 2 },
        startArrowhead: null,
        endArrowhead: edge.arrow === 'none' ? null : 'arrow',
        ...anim,
      }
      if (edge.label) skeleton.label = { text: edge.label, strokeColor: labelColor, fontSize: 15, fontFamily }
      skeletons.push(skeleton)
      continue
    }

    const pairKey = [edge.from, edge.to].sort().join('\u0000')
    const siblings = pairEdges.get(pairKey) ?? [edge]
    const slot = pairCursor.get(pairKey) ?? 0
    pairCursor.set(pairKey, slot + 1)

    const sc = centreOf(startBox)
    const ec = centreOf(endBox)
    const dx = ec.x - sc.x
    const dy = ec.y - sc.y
    const len = Math.max(1, Math.hypot(dx, dy))
    // Canonical normal vector based on sorted node ids so A->B and B->A always
    // bow to OPPOSITE sides!
    const canonicalDir = edge.from < edge.to ? 1 : -1
    const nx = (-dy / len) * canonicalDir
    const ny = (dx / len) * canonicalDir

    let bow = 0
    if (siblings.length > 1) {
      const sideSign = slot % 2 === 0 ? -1 : 1
      const tier = Math.floor(slot / 2) + 1
      bow = sideSign * (42 * tier)
    }

    // Check if a straight/slightly-bowed line would slice across a third state card.
    const rawFrom = boundaryPoint(startBox, ec, shapes.get(edge.from))
    const rawTo = boundaryPoint(endBox, sc, shapes.get(edge.to))
    const obstacles = []
    for (const [otherId, otherBox] of sceneBoxes) {
      if (otherId === edge.from || otherId === edge.to) continue
      if (segmentHitsBox(rawFrom.x, rawFrom.y, rawTo.x, rawTo.y, otherBox, 12)) obstacles.push(otherBox)
    }
    if (obstacles.length > 0) {
      // Arc cleanly around the side (above vs below for LR, left vs right for TB)
      // that is closest to the endpoints and completely clears every obstacle.
      const mostlyHorizontal = Math.abs(dx) >= Math.abs(dy)
      if (mostlyHorizontal) {
        const obsTop = Math.min(...obstacles.map(b => b.y))
        const obsBottom = Math.max(...obstacles.map(b => b.y + b.height))
        const midY = (sc.y + ec.y) / 2
        const aboveY = Math.min(obsTop, sc.y, ec.y) - 56
        const belowY = Math.max(obsBottom, sc.y, ec.y) + 56
        const chosenY = Math.abs(belowY - midY) <= Math.abs(aboveY - midY) ? belowY : aboveY
        const aim = { x: (sc.x + ec.x) / 2, y: chosenY }
        // Use a 4-point smooth arch so the curve stays clear over long multi-rank spans.
        const fromPt = boundaryPoint(startBox, { x: sc.x + dx * 0.25, y: chosenY }, shapes.get(edge.from))
        const toPt = boundaryPoint(endBox, { x: ec.x - dx * 0.25, y: chosenY }, shapes.get(edge.to))
        const cp1 = { x: fromPt.x + (toPt.x - fromPt.x) * 0.25, y: chosenY }
        const cp2 = { x: fromPt.x + (toPt.x - fromPt.x) * 0.75, y: chosenY }
        const skeleton = {
          id: uniqueId(`state:${edge.from}->${edge.to}`),
          type: 'arrow',
          x: fromPt.x,
          y: fromPt.y,
          points: [[0, 0], [cp1.x - fromPt.x, cp1.y - fromPt.y], [cp2.x - fromPt.x, cp2.y - fromPt.y], [toPt.x - fromPt.x, toPt.y - fromPt.y]],
          strokeColor,
          strokeWidth: 2,
          strokeStyle: edge.dashed === true ? 'dashed' : 'solid',
          roughness,
          roundness: { type: 2 },
          startArrowhead: edge.arrow === 'both' ? 'arrow' : null,
          endArrowhead: edge.arrow === 'none' ? null : 'arrow',
          ...anim,
        }
        if (edge.label) skeleton.label = { text: edge.label, strokeColor: labelColor, fontSize: 15, fontFamily }
        skeletons.push(skeleton)
        continue
      }
      const sign = bow !== 0 ? Math.sign(bow) : -1
      const clearDist = Math.max(96, ...obstacles.map(b => Math.min(b.width, b.height) * 0.95))
      bow = sign * clearDist
    }

    let from = rawFrom
    let to = rawTo
    let points
    let bound = true
    if (bow !== 0) {
      // Aim endpoints slightly toward the bowed midpoint so arrowheads enter cleanly.
      const aim = { x: (sc.x + ec.x) / 2 + nx * bow, y: (sc.y + ec.y) / 2 + ny * bow }
      from = boundaryPoint(startBox, aim, shapes.get(edge.from))
      to = boundaryPoint(endBox, aim, shapes.get(edge.to))
      points = [[0, 0], [aim.x - from.x, aim.y - from.y], [to.x - from.x, to.y - from.y]]
      bound = false
    } else {
      points = [[0, 0], [to.x - from.x, to.y - from.y]]
    }

    const skeleton = {
      id: uniqueId(`state:${edge.from}->${edge.to}`),
      type: 'arrow',
      x: from.x,
      y: from.y,
      points,
      strokeColor,
      strokeWidth: 2,
      strokeStyle: edge.dashed === true ? 'dashed' : 'solid',
      roughness,
      roundness: { type: 2 },
      ...(bound ? { start: { id: fromId }, end: { id: toId } } : {}),
      startArrowhead: edge.arrow === 'both' ? 'arrow' : null,
      endArrowhead: edge.arrow === 'none' ? null : 'arrow',
      ...anim,
    }
    if (edge.label) skeleton.label = { text: edge.label, strokeColor: labelColor, fontSize: 15, fontFamily }
    skeletons.push(skeleton)
  }

  return {
    skeletons,
    centerTargets: new Map(),
    contentBounds: { minX: contentMinX, minY: contentMinY, maxX: contentMaxX, maxY: contentMaxY },
  }
}

/** Spacing constants for UML Class diagrams. */
const CLASS_ROW_H = 26
const CLASS_PAD_X = 18
const CLASS_PAD_Y = 10
const CLASS_RANK_GAP = 148
const CLASS_SIBLING_GAP = 88

/** Normalise an optional UML stereotype into `«...»` form. */
function formatStereotype(raw) {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim().replace(/^<<\s*|\s*>>$/g, '').replace(/^«\s*|\s*»$/g, '').trim()
  return trimmed === '' ? '' : `«${trimmed}»`
}

/** Measure one UML class card (header + attributes + methods). */
function measureClassNode(node) {
  const stereotype = formatStereotype(node.stereotype)
  const attrs = Array.isArray(node.attributes) ? node.attributes.map(String) : []
  const methods = Array.isArray(node.methods) ? node.methods.map(String) : []
  const headerH = stereotype !== '' ? 60 : 46
  const titleW = measure(node.label, node.fontSize ?? 19, 'text').width
  const stereoW = stereotype !== '' ? measure(stereotype, 13, 'text').width : 0
  const maxMemberW = [...attrs, ...methods].reduce((max, line) => Math.max(max, measure(line, 15, 'text').width), 0)
  const width = node.width ?? Math.min(480, Math.max(210, titleW + 48, stereoW + 44, maxMemberW + CLASS_PAD_X * 2 + 12))
  const attrsH = attrs.length > 0 ? CLASS_PAD_Y * 2 + attrs.length * CLASS_ROW_H : 0
  const methodsH = methods.length > 0 ? CLASS_PAD_Y * 2 + methods.length * CLASS_ROW_H : 0
  const naturalHeight = attrs.length === 0 && methods.length === 0
    ? Math.max(66, headerH + 14)
    : headerH + attrsH + methodsH
  return { width, height: node.height ?? naturalHeight, headerH, attrsH, methodsH, stereotype, attrs, methods }
}

/** Place UML class cards in hierarchy order (parents/interfaces above subclasses). */
function classLayout(spec) {
  const nodes = spec.nodes ?? []
  const edges = spec.edges ?? []
  const vertical = spec.direction !== 'LR'
  // Invert inheritance / implementation edges for ranking so base classes and
  // interfaces sit at the top while arrows still point up toward them.
  const rankEdges = edges.map((edge) => {
    const rel = String(edge.relation ?? '').toLowerCase()
    if (rel === 'inheritance' || rel === 'extends' || rel === 'implementation' || rel === 'implements') {
      return { ...edge, from: edge.to, to: edge.from }
    }
    return edge
  })
  const { ranks } = ranksOf(nodes, rankEdges)
  const groups = new Map()
  for (const node of nodes) {
    const rank = ranks.get(node.id) ?? 0
    if (!groups.has(rank)) groups.set(rank, [])
    groups.get(rank).push(node)
  }
  const boxes = new Map()
  const orderedRanks = [...groups.keys()].sort((a, b) => a - b)
  let cursor = 0
  for (const rank of orderedRanks) {
    const members = groups.get(rank)
    let cross = 0
    let depth = 0
    for (const node of members) {
      const size = measureClassNode(node)
      if (vertical) {
        boxes.set(node.id, { x: cross, y: cursor, width: size.width, height: size.height })
        cross += size.width + CLASS_SIBLING_GAP
        depth = Math.max(depth, size.height)
      } else {
        boxes.set(node.id, { x: cursor, y: cross, width: size.width, height: size.height })
        cross += size.height + CLASS_SIBLING_GAP
        depth = Math.max(depth, size.width)
      }
    }
    cursor += depth + CLASS_RANK_GAP
  }
  let extent = 0
  for (const box of boxes.values()) extent = Math.max(extent, vertical ? box.x + box.width : box.y + box.height)
  for (const rank of orderedRanks) {
    const members = groups.get(rank)
    let span = 0
    for (const node of members) {
      const box = boxes.get(node.id)
      span = Math.max(span, vertical ? box.x + box.width : box.y + box.height)
    }
    const shift = (extent - span) / 2
    for (const node of members) {
      const box = boxes.get(node.id)
      if (vertical) box.x += shift
      else box.y += shift
    }
  }
  normalise(boxes)
  return boxes
}

/** Resolve Excalidraw native UML arrowheads and line style for one class edge. */
function classEdgeStyle(edge) {
  const rel = String(edge.relation ?? 'association').toLowerCase()
  switch (rel) {
    case 'inheritance':
    case 'extends':
      return { startArrowhead: null, endArrowhead: 'triangle_outline', dashed: edge.dashed === true }
    case 'implementation':
    case 'implements':
      return { startArrowhead: null, endArrowhead: 'triangle_outline', dashed: true }
    case 'composition':
      return { startArrowhead: 'diamond', endArrowhead: null, dashed: edge.dashed === true }
    case 'aggregation':
      return { startArrowhead: 'diamond_outline', endArrowhead: null, dashed: edge.dashed === true }
    case 'dependency':
      return { startArrowhead: null, endArrowhead: 'arrow', dashed: true }
    default:
      return {
        startArrowhead: edge.arrow === 'both' ? 'arrow' : null,
        endArrowhead: edge.arrow === 'none' ? null : 'arrow',
        dashed: edge.dashed === true,
      }
  }
}

/**
 * Build Excalidraw skeletons for a hand-drawn UML Class diagram:
 * 3-compartment class cards (header + stereotype / attributes / methods) and
 * native UML relationship arrowheads (inheritance, implementation, composition,
 * aggregation, dependency, association).
 */
function buildClassSkeletons(spec, theme, offset, taken) {
  const boxes = classLayout(spec)
  for (const node of spec.nodes ?? []) {
    const box = boxes.get(node.id)
    if (box === undefined) continue
    if (typeof node.x === 'number' && Number.isFinite(node.x)) box.x = node.x
    if (typeof node.y === 'number' && Number.isFinite(node.y)) box.y = node.y
  }
  const isClean = spec.style === 'clean'
  const fontFamily = isClean ? FONT_CLEAN : FONT_HANDDRAWN
  const roughness = isClean ? 0 : 1
  const ink = inkOf(theme)
  const mutedInk = mutedInkOf(theme)
  const arrowInk = arrowInkOf(theme)
  const animate = spec.animate === undefined || spec.animate === false
    ? null
    : {
      duration: Math.max(50, Math.round(
        typeof spec.animate === 'object' && spec.animate !== null
          ? spec.animate.duration ?? spec.animateDuration ?? 500
          : spec.animateDuration ?? 500,
      )),
    }
  const usedIds = new Set(taken)
  const uniqueId = (wanted) => {
    let candidate = String(wanted)
    let index = 2
    while (usedIds.has(candidate)) candidate = `${wanted}-${index++}`
    usedIds.add(candidate)
    return candidate
  }
  const skeletons = []
  const centerTargets = new Map()
  const idMap = new Map()
  const sceneBoxes = new Map()
  let contentMinX = Number.POSITIVE_INFINITY
  let contentMinY = Number.POSITIVE_INFINITY
  let contentMaxX = Number.NEGATIVE_INFINITY
  let contentMaxY = Number.NEGATIVE_INFINITY

  ;(spec.nodes ?? []).forEach((node, index) => {
    const box = boxes.get(node.id)
    if (box === undefined) return
    const x = box.x + offset.x
    const y = box.y + offset.y
    sceneBoxes.set(node.id, { x, y, width: box.width, height: box.height })
    contentMinX = Math.min(contentMinX, x)
    contentMinY = Math.min(contentMinY, y)
    contentMaxX = Math.max(contentMaxX, x + box.width)
    contentMaxY = Math.max(contentMaxY, y + box.height)

    const id = uniqueId(node.id)
    idMap.set(node.id, id)
    const info = measureClassNode(node)
    const fallbackColor = info.stereotype.toLowerCase().includes('interface')
      ? 'violet'
      : SEQUENCE_PARTICIPANT_CYCLE[index % SEQUENCE_PARTICIPANT_CYCLE.length]
    const accent = PALETTE[node.color] ?? PALETTE[fallbackColor]
    const groupId = `class:${node.id}`
    const hasBody = info.attrs.length > 0 || info.methods.length > 0

    // Outer card container.
    skeletons.push({
      id,
      type: 'rectangle',
      x,
      y,
      width: box.width,
      height: box.height,
      strokeColor: accent.stroke,
      backgroundColor: hasBody ? '#ffffff' : accent.fill,
      fillStyle: 'solid',
      strokeWidth: 2,
      roughness,
      ...(!isClean ? { roundness: { type: 3 } } : {}),
      groupIds: [groupId],
    })

    // Header band.
    if (hasBody) {
      skeletons.push({
        id: uniqueId(`${id}:header`),
        type: 'rectangle',
        x,
        y,
        width: box.width,
        height: info.headerH,
        strokeColor: accent.stroke,
        backgroundColor: accent.fill,
        fillStyle: 'solid',
        strokeWidth: 2,
        roughness,
        ...(!isClean ? { roundness: { type: 3 } } : {}),
        groupIds: [groupId],
      })
    }

    const midX = x + box.width / 2
    if (info.stereotype !== '') {
      const stereoId = uniqueId(`${id}:stereo`)
      const stEst = measure(info.stereotype, 13, 'text')
      centerTargets.set(stereoId, midX)
      skeletons.push({
        id: stereoId,
        type: 'text',
        x: midX - stEst.width / 2,
        y: y + 7,
        strokeColor: accent.stroke,
        text: info.stereotype,
        fontSize: 13,
        fontFamily,
        roughness,
        textAlign: 'center',
        verticalAlign: 'top',
        groupIds: [groupId],
      })
    }
    const titleId = uniqueId(`${id}:title`)
    const titleFont = node.fontSize ?? 19
    const titleEst = measure(node.label, titleFont, 'text')
    centerTargets.set(titleId, midX)
    skeletons.push({
      id: titleId,
      type: 'text',
      x: midX - titleEst.width / 2,
      y: info.stereotype !== '' ? y + 27 : y + (hasBody ? (info.headerH - titleEst.height) / 2 : (box.height - titleEst.height) / 2),
      strokeColor: '#2b2d30',
      text: node.label,
      fontSize: titleFont,
      fontFamily,
      roughness,
      textAlign: 'center',
      verticalAlign: 'top',
      groupIds: [groupId],
    })

    // Attributes compartment.
    let bodyY = y + info.headerH
    if (info.attrs.length > 0) {
      info.attrs.forEach((line, rowIdx) => {
        skeletons.push({
          id: uniqueId(`${id}:attr:${rowIdx}`),
          type: 'text',
          x: x + CLASS_PAD_X,
          y: bodyY + CLASS_PAD_Y + rowIdx * CLASS_ROW_H,
          strokeColor: ink,
          text: line,
          fontSize: 15,
          fontFamily,
          roughness,
          textAlign: 'left',
          verticalAlign: 'top',
          groupIds: [groupId],
        })
      })
      bodyY += info.attrsH
    }

    // Divider line between attributes and methods.
    if (info.attrs.length > 0 && info.methods.length > 0) {
      skeletons.push({
        id: uniqueId(`${id}:divider`),
        type: 'line',
        x: x + 2,
        y: bodyY,
        points: [[0, 0], [box.width - 4, 0]],
        strokeColor: accent.stroke,
        strokeWidth: 1.5,
        roughness,
        groupIds: [groupId],
      })
    }

    // Methods compartment.
    if (info.methods.length > 0) {
      info.methods.forEach((line, rowIdx) => {
        skeletons.push({
          id: uniqueId(`${id}:method:${rowIdx}`),
          type: 'text',
          x: x + CLASS_PAD_X,
          y: bodyY + CLASS_PAD_Y + rowIdx * CLASS_ROW_H,
          strokeColor: ink,
          text: line,
          fontSize: 15,
          fontFamily,
          roughness,
          textAlign: 'left',
          verticalAlign: 'top',
          groupIds: [groupId],
        })
      })
    }
  })

  // UML connectors.
  const pairCounts = new Map()
  for (const edge of spec.edges ?? []) {
    const startBox = sceneBoxes.get(edge.from)
    const endBox = sceneBoxes.get(edge.to)
    if (startBox === undefined || endBox === undefined) continue
    const fromId = idMap.get(edge.from) ?? edge.from
    const toId = idMap.get(edge.to) ?? edge.to
    const style = classEdgeStyle(edge)
    const strokeColor = (edge.color && PALETTE[edge.color]?.stroke) ?? arrowInk

    const pairKey = [edge.from, edge.to].sort().join('\u0000')
    const seen = pairCounts.get(pairKey) ?? 0
    pairCounts.set(pairKey, seen + 1)

    const sc = centreOf(startBox)
    const ec = centreOf(endBox)
    const from = boundaryPoint(startBox, ec, 'rect')
    const to = boundaryPoint(endBox, sc, 'rect')
    const obstacles = []
    for (const [otherId, otherBox] of sceneBoxes) {
      if (otherId === edge.from || otherId === edge.to) continue
      if (segmentHitsBox(from.x, from.y, to.x, to.y, otherBox, 10)) obstacles.push(otherBox)
    }
    let points = [[0, 0], [to.x - from.x, to.y - from.y]]
    let bound = true
    if (obstacles.length > 0 || seen > 0) {
      const dx = to.x - from.x
      const dy = to.y - from.y
      const len = Math.max(1, Math.hypot(dx, dy))
      const nx = -dy / len
      const ny = dx / len
      const sign = seen % 2 === 0 ? 1 : -1
      const dist = obstacles.length > 0 ? Math.max(96, ...obstacles.map(b => Math.min(b.width, b.height) * 0.7)) : 44
      points = [[0, 0], [dx / 2 + nx * dist * sign, dy / 2 + ny * dist * sign], [dx, dy]]
      bound = false
    }
    const skeleton = {
      id: uniqueId(`class:${edge.from}->${edge.to}`),
      type: 'arrow',
      x: from.x,
      y: from.y,
      points,
      strokeColor,
      strokeWidth: 2,
      strokeStyle: style.dashed ? 'dashed' : 'solid',
      roughness,
      ...(isClean ? {} : { roundness: { type: 2 } }),
      ...(bound ? { start: { id: fromId }, end: { id: toId } } : {}),
      startArrowhead: style.startArrowhead,
      endArrowhead: style.endArrowhead,
    }
    if (edge.label) skeleton.label = { text: edge.label, strokeColor: mutedInk, fontSize: 15, fontFamily }
    skeletons.push(skeleton)
  }

  return {
    skeletons,
    centerTargets,
    contentBounds: { minX: contentMinX, minY: contentMinY, maxX: contentMaxX, maxY: contentMaxY },
  }
}

/** Spacing constants for Horizontal Curved Mindmaps. */
const MINDMAP_GAP_X = 78
const MINDMAP_GAP_Y = 18
const MINDMAP_BRANCH_GAP_Y = 34
const MINDMAP_BRANCH_COLORS = ['blue', 'green', 'orange', 'violet', 'red', 'teal']

/** Size one mindmap node by its depth (root hero -> main card -> sub pill -> leaf text). */
function measureMindmapNode(node, depth) {
  if (depth === 0) {
    const m = measure(node.label, node.fontSize ?? 24, 'round')
    return { width: node.width ?? Math.max(180, m.width + 16), height: node.height ?? Math.max(66, m.height + 8) }
  }
  if (depth === 1) {
    const m = measure(node.label, node.fontSize ?? 18, 'round')
    return { width: node.width ?? Math.max(140, m.width), height: node.height ?? Math.max(48, m.height - 4) }
  }
  if (depth === 2) {
    const m = measure(node.label, node.fontSize ?? 16, 'round')
    return { width: node.width ?? Math.max(116, m.width - 12), height: node.height ?? Math.max(40, m.height - 10) }
  }
  const m = measure(node.label, node.fontSize ?? 15, 'text')
  return { width: node.width ?? (m.width + 12), height: node.height ?? (m.height + 6) }
}

/**
 * Tidy XMind-style horizontal mindmap layout:
 * - Root hero sits in the centre (or on the left when `direction: "LR"` or `<= 3` main branches).
 * - Each main branch inherits a distinct pastel palette colour and fans out
 *   with smooth organic curves and exact subtree-height spacing (zero overlap).
 */
function mindmapLayout(spec) {
  const nodes = spec.nodes ?? []
  const edges = spec.edges ?? []
  const byId = new Map(nodes.map(node => [node.id, node]))
  const children = treeOf(nodes, edges)
  const rootId = rootsOf(nodes, edges)[0] ?? nodes[0]?.id
  const boxes = new Map()
  const depthOf = new Map()
  const sideOf = new Map()
  const branchColorOf = new Map()
  const parentOf = new Map()
  if (rootId === undefined) return { boxes, depthOf, sideOf, branchColorOf, parentOf, rootId }

  // Walk depths & assign branch colours.
  const assignMeta = (id, depth, color, side, guard) => {
    if (guard.has(id)) return
    guard.add(id)
    depthOf.set(id, depth)
    if (color !== null) branchColorOf.set(id, color)
    if (side !== null) sideOf.set(id, side)
    for (const kid of children.get(id) ?? []) {
      parentOf.set(kid, id)
      assignMeta(kid, depth + 1, color, side, guard)
    }
  }
  depthOf.set(rootId, 0)
  sideOf.set(rootId, 0)
  const topBranches = children.get(rootId) ?? []
  const splitBothSides = spec.direction !== 'LR' && topBranches.length >= 4
  const rightCount = splitBothSides ? Math.ceil(topBranches.length / 2) : topBranches.length
  const rightBranches = topBranches.slice(0, rightCount)
  const leftBranches = splitBothSides ? topBranches.slice(rightCount) : []

  topBranches.forEach((branchId, idx) => {
    const node = byId.get(branchId)
    const color = node?.color && PALETTE[node.color] ? node.color : MINDMAP_BRANCH_COLORS[idx % MINDMAP_BRANCH_COLORS.length]
    const side = idx < rightCount ? 1 : -1
    parentOf.set(branchId, rootId)
    assignMeta(branchId, 1, color, side, new Set([rootId]))
  })

  // Measure subtree vertical span bottom-up.
  const spanY = new Map()
  const measureSubtree = (id, guard) => {
    if (spanY.has(id)) return spanY.get(id)
    if (guard.has(id)) return 40
    guard.add(id)
    const node = byId.get(id)
    const depth = depthOf.get(id) ?? 1
    const ownH = node ? measureMindmapNode(node, depth).height : 40
    const kids = children.get(id) ?? []
    if (kids.length === 0) {
      spanY.set(id, ownH)
      return ownH
    }
    const gap = depth === 0 ? MINDMAP_BRANCH_GAP_Y : MINDMAP_GAP_Y
    const kidsH = kids.reduce((sum, kid, i) => sum + measureSubtree(kid, guard) + (i === 0 ? 0 : gap), 0)
    const total = Math.max(ownH, kidsH)
    spanY.set(id, total)
    return total
  }
  for (const id of topBranches) measureSubtree(id, new Set([rootId]))

  const rootNode = byId.get(rootId)
  const rootSize = measureMindmapNode(rootNode ?? { label: '' }, 0)
  boxes.set(rootId, { x: -rootSize.width / 2, y: -rootSize.height / 2, width: rootSize.width, height: rootSize.height })

  const placeSubtree = (id, anchorX, topY, side) => {
    const node = byId.get(id)
    if (node === undefined) return
    const depth = depthOf.get(id) ?? 1
    const size = measureMindmapNode(node, depth)
    const subH = spanY.get(id) ?? size.height
    const x = side > 0 ? anchorX : anchorX - size.width
    const y = topY + (subH - size.height) / 2
    boxes.set(id, { x, y, width: size.width, height: size.height })

    const kids = children.get(id) ?? []
    if (kids.length === 0) return
    const kidsTotal = kids.reduce((sum, kid, i) => sum + (spanY.get(kid) ?? 40) + (i === 0 ? 0 : MINDMAP_GAP_Y), 0)
    let childY = topY + (subH - kidsTotal) / 2
    const nextX = side > 0 ? x + size.width + MINDMAP_GAP_X : x - MINDMAP_GAP_X
    for (const kid of kids) {
      placeSubtree(kid, nextX, childY, side)
      childY += (spanY.get(kid) ?? 40) + MINDMAP_GAP_Y
    }
  }

  const placeSide = (branchIds, side) => {
    if (branchIds.length === 0) return
    const totalH = branchIds.reduce((sum, id, i) => sum + (spanY.get(id) ?? 48) + (i === 0 ? 0 : MINDMAP_BRANCH_GAP_Y), 0)
    let y = -totalH / 2
    const startX = side > 0 ? rootSize.width / 2 + MINDMAP_GAP_X + 12 : -rootSize.width / 2 - MINDMAP_GAP_X - 12
    for (const branchId of branchIds) {
      placeSubtree(branchId, startX, y, side)
      y += (spanY.get(branchId) ?? 48) + MINDMAP_BRANCH_GAP_Y
    }
  }
  placeSide(rightBranches, 1)
  placeSide(leftBranches, -1)

  // Place any disconnected nodes cleanly below.
  let maxY = 0
  for (const box of boxes.values()) maxY = Math.max(maxY, box.y + box.height)
  let looseX = 0
  for (const node of nodes) {
    if (boxes.has(node.id)) continue
    const size = measureMindmapNode(node, 1)
    boxes.set(node.id, { x: looseX, y: maxY + 64, width: size.width, height: size.height })
    looseX += size.width + 32
  }
  normalise(boxes)
  return { boxes, depthOf, sideOf, branchColorOf, parentOf, rootId }
}

/**
 * Build Excalidraw skeletons for an XMind-style hand-drawn horizontal mindmap:
 * hero root pill, pastel main branch cards, light sub-topic pills, borderless
 * underlined leaf notes, and smooth organic S-curve branches.
 */
function buildMindmapSkeletons(spec, theme, offset, taken) {
  const layout = mindmapLayout(spec)
  for (const node of spec.nodes ?? []) {
    const box = layout.boxes.get(node.id)
    if (box === undefined) continue
    if (typeof node.x === 'number' && Number.isFinite(node.x)) box.x = node.x
    if (typeof node.y === 'number' && Number.isFinite(node.y)) box.y = node.y
  }
  const isClean = spec.style === 'clean'
  const fontFamily = isClean ? FONT_CLEAN : FONT_HANDDRAWN
  const roughness = isClean ? 0 : 1
  const ink = inkOf(theme)
  const usedIds = new Set(taken)
  const uniqueId = (wanted) => {
    let candidate = String(wanted)
    let index = 2
    while (usedIds.has(candidate)) candidate = `${wanted}-${index++}`
    usedIds.add(candidate)
    return candidate
  }
  const skeletons = []
  const sceneBoxes = new Map()
  let contentMinX = Number.POSITIVE_INFINITY
  let contentMinY = Number.POSITIVE_INFINITY
  let contentMaxX = Number.NEGATIVE_INFINITY
  let contentMaxY = Number.NEGATIVE_INFINITY

  for (const node of spec.nodes ?? []) {
    const box = layout.boxes.get(node.id)
    if (box === undefined) continue
    const x = box.x + offset.x
    const y = box.y + offset.y
    sceneBoxes.set(node.id, { x, y, width: box.width, height: box.height })
    contentMinX = Math.min(contentMinX, x)
    contentMinY = Math.min(contentMinY, y)
    contentMaxX = Math.max(contentMaxX, x + box.width)
    contentMaxY = Math.max(contentMaxY, y + box.height)
  }

  // 1. Draw smooth curved branch connectors behind nodes.
  for (const [childId, parentId] of layout.parentOf) {
    const pBox = sceneBoxes.get(parentId)
    const cBox = sceneBoxes.get(childId)
    if (pBox === undefined || cBox === undefined) continue
    const side = layout.sideOf.get(childId) ?? 1
    const cDepth = layout.depthOf.get(childId) ?? 1
    const pDepth = layout.depthOf.get(parentId) ?? 0
    const colorName = layout.branchColorOf.get(childId) ?? 'blue'
    const strokeColor = (PALETTE[colorName] ?? PALETTE.blue).stroke

    const startX = side > 0 ? pBox.x + pBox.width : pBox.x
    const startY = pDepth >= 3 ? pBox.y + pBox.height - 2 : pBox.y + pBox.height / 2
    const endX = side > 0 ? cBox.x : cBox.x + cBox.width
    const endY = cDepth >= 3 ? cBox.y + cBox.height - 2 : cBox.y + cBox.height / 2
    const dx = endX - startX
    const dy = endY - startY

    skeletons.push({
      id: uniqueId(`mm:${parentId}->${childId}`),
      type: 'line',
      x: startX,
      y: startY,
      points: [[0, 0], [dx * 0.48, 0], [dx * 0.52, dy], [dx, dy]],
      strokeColor,
      strokeWidth: cDepth === 1 ? 2.5 : 1.75,
      strokeStyle: 'solid',
      roughness,
      roundness: { type: 2 },
    })
  }

  // 2. Draw mindmap nodes styled progressively lighter by depth.
  for (const node of spec.nodes ?? []) {
    const box = sceneBoxes.get(node.id)
    if (box === undefined) continue
    const id = uniqueId(node.id)
    const depth = layout.depthOf.get(node.id) ?? 1
    const branchColor = layout.branchColorOf.get(node.id) ?? 'blue'
    const accent = PALETTE[node.color] ?? PALETTE[branchColor] ?? PALETTE.blue

    if (depth >= 3) {
      // Lightweight borderless hand-drawn leaf with subtle branch-coloured underline.
      const groupId = `mm:${node.id}`
      skeletons.push({
        id,
        type: 'text',
        x: box.x + 6,
        y: box.y + 2,
        strokeColor: ink,
        text: node.label,
        fontSize: node.fontSize ?? 15,
        fontFamily,
        roughness,
        textAlign: 'left',
        verticalAlign: 'top',
        groupIds: [groupId],
      })
      skeletons.push({
        id: uniqueId(`${id}:underline`),
        type: 'line',
        x: box.x,
        y: box.y + box.height - 2,
        points: [[0, 0], [box.width, 0]],
        strokeColor: accent.stroke,
        strokeWidth: 1.5,
        roughness,
        groupIds: [groupId],
      })
      continue
    }

    const fill = depth === 2 && node.color === undefined ? '#ffffff' : accent.fill
    const fontSize = node.fontSize ?? (depth === 0 ? 24 : depth === 1 ? 18 : 16)
    skeletons.push({
      id,
      type: 'rectangle',
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      strokeColor: accent.stroke,
      backgroundColor: fill,
      fillStyle: 'solid',
      strokeWidth: depth === 0 ? 2.5 : depth === 1 ? 2 : 1.5,
      roughness,
      roundness: { type: 3 },
      label: {
        text: node.label,
        strokeColor: '#2b2d30',
        fontSize,
        fontFamily,
      },
    })
  }

  return {
    skeletons,
    centerTargets: new Map(),
    contentBounds: { minX: contentMinX, minY: contentMinY, maxX: contentMaxX, maxY: contentMaxY },
  }
}

/** Dimensions for 2x2 Quadrant diagrams. */
const QUAD_W = 860
const QUAD_H = 560

/**
 * Normalise a quadrant coordinate into `[0, 1]`. Accepts `0..1` fractions or
 * `0..100` percentages; falls back to the centre of the requested quadrant.
 */
function normaliseQuadCoord(value, fallback) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const scaled = value > 1 ? value / 100 : value
  return Math.max(0.05, Math.min(0.95, scaled))
}

/**
 * Lay out data point pills on a 2x2 Cartesian quadrant plane with automatic
 * collision repulsion so nearby points never overlap.
 */
function quadrantLayout(spec) {
  const nodes = spec.nodes ?? []
  const boxes = new Map()
  const quadOf = new Map()
  const halfW = QUAD_W / 2
  const halfH = QUAD_H / 2
  const padX = 64
  const padY = 58
  const defaultCenters = [
    [0.75, 0.75], // Q1 top-right
    [0.25, 0.75], // Q2 top-left
    [0.25, 0.25], // Q3 bottom-left
    [0.75, 0.25], // Q4 bottom-right
  ]

  nodes.forEach((node, index) => {
    const qHint = typeof node.quadrant === 'number' && node.quadrant >= 1 && node.quadrant <= 4
      ? node.quadrant - 1
      : index % 4
    const nx = normaliseQuadCoord(node.x, defaultCenters[qHint][0])
    const ny = normaliseQuadCoord(node.y, defaultCenters[qHint][1])
    const q = nx >= 0.5 ? (ny >= 0.5 ? 1 : 4) : (ny >= 0.5 ? 2 : 3)
    quadOf.set(node.id, q)

    const measured = measure(node.label, node.fontSize ?? 16, 'round')
    const width = node.width ?? Math.min(240, Math.max(108, measured.width - 10))
    const height = node.height ?? Math.max(40, measured.height - 8)
    const cx = padX + nx * (QUAD_W - padX * 2)
    const cy = (QUAD_H - padY) - ny * (QUAD_H - padY * 2)
    boxes.set(node.id, { x: cx - width / 2, y: cy - height / 2, width, height })
  })

  // Gently separate overlapping pills while keeping every pill inside the plot.
  const ids = [...boxes.keys()]
  for (let pass = 0; pass < 18; pass += 1) {
    let moved = false
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        const a = boxes.get(ids[i])
        const b = boxes.get(ids[j])
        const gap = 14
        const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) + gap
        const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) + gap
        if (ox <= 0 || oy <= 0) continue
        if (oy <= ox) {
          const shift = oy / 2
          const dir = (a.y + a.height / 2) <= (b.y + b.height / 2) ? -1 : 1
          a.y += dir * shift
          b.y -= dir * shift
        } else {
          const shift = ox / 2
          const dir = (a.x + a.width / 2) <= (b.x + b.width / 2) ? -1 : 1
          a.x += dir * shift
          b.x -= dir * shift
        }
        moved = true
      }
    }
    for (const box of boxes.values()) {
      box.x = Math.max(16, Math.min(QUAD_W - box.width - 16, box.x))
      box.y = Math.max(40, Math.min(QUAD_H - box.height - 40, box.y))
    }
    if (!moved) break
  }

  return { boxes, quadOf, halfW, halfH }
}

/**
 * Build Excalidraw skeletons for a hand-drawn 2x2 Quadrant Chart:
 * 4 pastel quadrant panels with corner titles, X/Y coordinate arrows with
 * endpoint labels, and colour-coded hand-drawn data pills.
 */
function buildQuadrantSkeletons(spec, theme, offset, taken) {
  const layout = quadrantLayout(spec)
  const isClean = spec.style === 'clean'
  const fontFamily = isClean ? FONT_CLEAN : FONT_HANDDRAWN
  const roughness = isClean ? 0 : 1
  const ink = inkOf(theme)
  const mutedInk = mutedInkOf(theme)
  const usedIds = new Set(taken)
  const uniqueId = (wanted) => {
    let candidate = String(wanted)
    let index = 2
    while (usedIds.has(candidate)) candidate = `${wanted}-${index++}`
    usedIds.add(candidate)
    return candidate
  }
  const skeletons = []
  const centerTargets = new Map()
  const rightTargets = new Map()
  const ox = offset.x
  const oy = offset.y

  // Quadrant titles in standard Mermaid order: [Q1 top-right, Q2 top-left, Q3 bottom-left, Q4 bottom-right].
  const labels = Array.isArray(spec.quadrants) ? spec.quadrants : []
  const panels = [
    { q: 2, x: 0, y: 0, style: SEQUENCE_PHASE_STYLE.tintBlue, label: labels[1] ?? '高价值 · 高投入', align: 'left', cornerY: 'top' },
    { q: 1, x: layout.halfW, y: 0, style: SEQUENCE_PHASE_STYLE.tintGreen, label: labels[0] ?? '高价值 · 低投入', align: 'right', cornerY: 'top' },
    { q: 3, x: 0, y: layout.halfH, style: SEQUENCE_PHASE_STYLE.tintGray, label: labels[2] ?? '低价值 · 高投入', align: 'left', cornerY: 'bottom' },
    { q: 4, x: layout.halfW, y: layout.halfH, style: SEQUENCE_PHASE_STYLE.tintYellow, label: labels[3] ?? '低价值 · 低投入', align: 'right', cornerY: 'bottom' },
  ]

  // 1. Four soft pastel quadrant surfaces + outer corner labels.
  for (const panel of panels) {
    skeletons.push({
      id: uniqueId(`quad:q${panel.q}`),
      type: 'rectangle',
      x: ox + panel.x,
      y: oy + panel.y,
      width: layout.halfW,
      height: layout.halfH,
      strokeColor: panel.style.stroke,
      backgroundColor: panel.style.fill,
      fillStyle: 'solid',
      strokeWidth: 1.5,
      roughness,
      opacity: 100,
    })
    if (panel.label) {
      const labelId = uniqueId(`quad:q${panel.q}:label`)
      const est = measure(panel.label, 16, 'text')
      const ly = panel.cornerY === 'top' ? oy + panel.y + 12 : oy + panel.y + layout.halfH - est.height - 10
      const lx = panel.align === 'left' ? ox + panel.x + 16 : ox + panel.x + layout.halfW - est.width - 16
      if (panel.align === 'right') rightTargets.set(labelId, ox + panel.x + layout.halfW - 16)
      skeletons.push({
        id: labelId,
        type: 'text',
        x: lx,
        y: ly,
        strokeColor: theme === 'dark' ? '#dee2e6' : panel.style.text,
        text: panel.label,
        fontSize: 16,
        fontFamily,
        roughness,
        textAlign: panel.align,
        verticalAlign: 'top',
      })
    }
  }

  // 2. X and Y coordinate axes with crisp arrowheads.
  skeletons.push({
    id: uniqueId('quad:axis:x'),
    type: 'arrow',
    x: ox - 16,
    y: oy + layout.halfH,
    points: [[0, 0], [QUAD_W + 32, 0]],
    strokeColor: ink,
    strokeWidth: 2,
    roughness,
    startArrowhead: null,
    endArrowhead: 'arrow',
  })
  skeletons.push({
    id: uniqueId('quad:axis:y'),
    type: 'arrow',
    x: ox + layout.halfW,
    y: oy + QUAD_H + 16,
    points: [[0, 0], [0, -(QUAD_H + 32)]],
    strokeColor: ink,
    strokeWidth: 2,
    roughness,
    startArrowhead: null,
    endArrowhead: 'arrow',
  })

  // Axis endpoint labels.
  const xLow = Array.isArray(spec.xAxis) ? spec.xAxis[0] : spec.xAxis?.low
  const xHigh = Array.isArray(spec.xAxis) ? spec.xAxis[1] : spec.xAxis?.high
  const yLow = Array.isArray(spec.yAxis) ? spec.yAxis[0] : spec.yAxis?.low
  const yHigh = Array.isArray(spec.yAxis) ? spec.yAxis[1] : spec.yAxis?.high
  let minX = ox - 20
  let maxX = ox + QUAD_W + 20
  let minY = oy - 20
  let maxY = oy + QUAD_H + 20

  if (xLow) {
    const id = uniqueId('quad:xlow')
    const est = measure(xLow, 15, 'text')
    rightTargets.set(id, ox - 26)
    minX = Math.min(minX, ox - 26 - est.width)
    skeletons.push({
      id,
      type: 'text',
      x: ox - 26 - est.width,
      y: oy + layout.halfH - est.height / 2,
      strokeColor: mutedInk,
      text: xLow,
      fontSize: 15,
      fontFamily,
      roughness,
      textAlign: 'right',
      verticalAlign: 'top',
    })
  }
  if (xHigh) {
    const id = uniqueId('quad:xhigh')
    const est = measure(xHigh, 15, 'text')
    maxX = Math.max(maxX, ox + QUAD_W + 26 + est.width)
    skeletons.push({
      id,
      type: 'text',
      x: ox + QUAD_W + 26,
      y: oy + layout.halfH - est.height / 2,
      strokeColor: mutedInk,
      text: xHigh,
      fontSize: 15,
      fontFamily,
      roughness,
      textAlign: 'left',
      verticalAlign: 'top',
    })
  }
  if (yHigh) {
    const id = uniqueId('quad:yhigh')
    const est = measure(yHigh, 15, 'text')
    centerTargets.set(id, ox + layout.halfW)
    minY = Math.min(minY, oy - 48)
    skeletons.push({
      id,
      type: 'text',
      x: ox + layout.halfW - est.width / 2,
      y: oy - 46,
      strokeColor: mutedInk,
      text: yHigh,
      fontSize: 15,
      fontFamily,
      roughness,
      textAlign: 'center',
      verticalAlign: 'top',
    })
  }
  if (yLow) {
    const id = uniqueId('quad:ylow')
    const est = measure(yLow, 15, 'text')
    centerTargets.set(id, ox + layout.halfW)
    maxY = Math.max(maxY, oy + QUAD_H + 50)
    skeletons.push({
      id,
      type: 'text',
      x: ox + layout.halfW - est.width / 2,
      y: oy + QUAD_H + 24,
      strokeColor: mutedInk,
      text: yLow,
      fontSize: 15,
      fontFamily,
      roughness,
      textAlign: 'center',
      verticalAlign: 'top',
    })
  }

  // 3. Hand-drawn data pills inside the plot.
  const quadColor = { 1: 'green', 2: 'blue', 3: 'gray', 4: 'yellow' }
  for (const node of spec.nodes ?? []) {
    const box = layout.boxes.get(node.id)
    if (box === undefined) continue
    const q = layout.quadOf.get(node.id) ?? 1
    const accent = PALETTE[node.color] ?? PALETTE[quadColor[q]]
    skeletons.push({
      id: uniqueId(node.id),
      type: 'rectangle',
      x: ox + box.x,
      y: oy + box.y,
      width: box.width,
      height: box.height,
      strokeColor: accent.stroke,
      backgroundColor: '#ffffff',
      fillStyle: 'solid',
      strokeWidth: 2,
      roughness,
      roundness: { type: 3 },
      label: {
        text: node.label,
        strokeColor: '#2b2d30',
        fontSize: node.fontSize ?? 16,
        fontFamily,
      },
    })
  }

  return {
    skeletons,
    centerTargets,
    rightTargets,
    contentBounds: { minX, minY, maxX, maxY },
  }
}

/** Spacing constants for Gantt / Project Roadmap diagrams. */
const GANTT_HEADER_H = 44
const GANTT_ROW_H = 46
const GANTT_BAR_H = 30
const GANTT_PLOT_W = 860
const GANTT_SECTION_PAD_Y = 10

/** Parse a Gantt time value (number or YYYY-MM-DD string) into a numeric day/unit. */
function parseGanttTime(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const trimmed = value.trim()
    const num = Number(trimmed)
    if (trimmed !== '' && Number.isFinite(num)) return num
    const ms = Date.parse(trimmed)
    if (Number.isFinite(ms)) return ms / 86400000
  }
  return undefined
}

/** Format a day-epoch timestamp into short `MM/DD` for automatic Gantt tick headers. */
function formatShortDate(epochDays) {
  const d = new Date(Math.round(epochDays) * 86400000)
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${m}/${day}`
}

/**
 * Lay out a hand-drawn Gantt / Project Roadmap table:
 * left section labels spanning their task rows, top time ticks with dashed
 * vertical grid lines, rounded task bars, diamond milestones, and optional
 * today/marker line.
 */
function ganttLayout(spec) {
  const nodes = spec.nodes ?? []
  const byId = new Map(nodes.map(node => [node.id, node]))
  const sections = []
  const assigned = new Set()

  if ((spec.groups ?? []).length > 0) {
    for (const group of spec.groups) {
      const kids = (group.children ?? []).map(id => byId.get(id)).filter(Boolean)
      if (kids.length === 0) continue
      for (const kid of kids) assigned.add(kid.id)
      sections.push({ id: group.id, label: group.label ?? '', color: group.color ?? null, tasks: kids })
    }
  } else {
    const bySection = new Map()
    for (const node of nodes) {
      const key = typeof node.section === 'string' && node.section.trim() !== '' ? node.section.trim() : ''
      if (!bySection.has(key)) bySection.set(key, [])
      bySection.get(key).push(node)
      assigned.add(node.id)
    }
    let idx = 0
    for (const [label, tasks] of bySection) {
      sections.push({ id: `sec_${++idx}`, label, color: null, tasks })
    }
  }
  const loose = nodes.filter(node => !assigned.has(node.id))
  if (loose.length > 0) sections.push({ id: 'other', label: '其他', color: null, tasks: loose })

  // Resolve numeric timeline domain [minT, maxT].
  const times = new Map()
  let minT = Infinity
  let maxT = -Infinity
  let looksLikeDates = false
  let fallbackCursor = 0
  for (const section of sections) {
    for (const task of section.tasks) {
      if (typeof task.start === 'string' && /^\d{4}-\d{2}-\d{2}/.test(task.start.trim())) looksLikeDates = true
      let s = parseGanttTime(task.start)
      let e = parseGanttTime(task.end)
      if (s === undefined) s = fallbackCursor
      if (e === undefined) e = task.shape === 'diamond' ? s : s + 1
      if (e < s) e = s
      times.set(task.id, { start: s, end: e })
      minT = Math.min(minT, s)
      maxT = Math.max(maxT, e)
      fallbackCursor = Math.max(fallbackCursor, e)
    }
  }
  if (!Number.isFinite(minT) || !Number.isFinite(maxT)) {
    minT = 0
    maxT = 6
  }
  if (maxT <= minT) maxT = minT + 1

  const ticks = Array.isArray(spec.ticks) && spec.ticks.length >= 2
    ? spec.ticks.map(String)
    : (() => {
      const count = 6
      const arr = []
      for (let i = 0; i < count; i += 1) {
        const val = minT + ((maxT - minT) * i) / (count - 1)
        arr.push(looksLikeDates ? formatShortDate(val) : `第${i + 1}周`)
      }
      return arr
    })()

  // Pad right slightly when labels overflow narrow bars or milestones.
  const domainSpan = Math.max(1e-6, maxT - minT)
  const hasSectionLabels = sections.some(s => s.label !== '')
  const leftW = hasSectionLabels
    ? Math.max(132, ...sections.map(s => (s.label ? measure(s.label, 18, 'text').width + 36 : 0)))
    : 0
  const plotLeft = leftW
  const plotRightPad = 48
  const usablePlotW = GANTT_PLOT_W - plotRightPad
  const timeToX = t => plotLeft + 18 + ((t - minT) / domainSpan) * (usablePlotW - 36)

  const boxes = new Map()
  const sectionRows = []
  let cursorY = GANTT_HEADER_H
  for (const section of sections) {
    const startY = cursorY
    cursorY += GANTT_SECTION_PAD_Y
    for (const task of section.tasks) {
      const range = times.get(task.id) ?? { start: minT, end: maxT }
      const isMilestone = task.shape === 'diamond' || range.start === range.end
      const x1 = timeToX(range.start)
      const x2 = timeToX(range.end)
      if (isMilestone) {
        const size = 28
        boxes.set(task.id, {
          x: x1 - size / 2,
          y: cursorY + (GANTT_ROW_H - size) / 2,
          width: size,
          height: size,
          isMilestone: true,
        })
      } else {
        const w = Math.max(24, x2 - x1)
        boxes.set(task.id, {
          x: x1,
          y: cursorY + (GANTT_ROW_H - GANTT_BAR_H) / 2,
          width: w,
          height: GANTT_BAR_H,
          isMilestone: false,
        })
      }
      cursorY += GANTT_ROW_H
    }
    cursorY += GANTT_SECTION_PAD_Y
    sectionRows.push({ ...section, y: startY, height: cursorY - startY })
  }

  // Expand total plot right edge if any external bar/milestone label extends past it.
  let plotW = GANTT_PLOT_W
  for (const section of sections) {
    for (const task of section.tasks) {
      const box = boxes.get(task.id)
      if (box === undefined) continue
      const textW = measure(task.label, 15, 'text').width
      const fitsInside = !box.isMilestone && box.width >= textW + 24
      if (!fitsInside) {
        const neededRight = box.x + box.width + 14 + textW + 24 - plotLeft
        plotW = Math.max(plotW, Math.ceil(neededRight))
      }
    }
  }

  const todayTime = parseGanttTime(spec.today)
  const todayX = todayTime !== undefined && todayTime >= minT && todayTime <= maxT ? timeToX(todayTime) : null

  return {
    boxes,
    sections: sectionRows,
    ticks,
    leftW,
    plotW,
    totalWidth: leftW + plotW,
    totalHeight: cursorY,
    minT,
    maxT,
    timeToX,
    todayX,
  }
}

/**
 * Build Excalidraw skeletons for a hand-drawn Gantt / Project Roadmap diagram.
 */
function buildGanttSkeletons(spec, theme, offset, taken) {
  const layout = ganttLayout(spec)
  const isClean = spec.style === 'clean'
  const fontFamily = isClean ? FONT_CLEAN : FONT_HANDDRAWN
  const roughness = isClean ? 0 : 1
  const ink = inkOf(theme)
  const mutedInk = mutedInkOf(theme)
  const borderCol = theme === 'dark' ? '#495057' : '#d5dae1'
  const gridCol = theme === 'dark' ? '#343a40' : '#e5e9ef'
  const headerBg = theme === 'dark' ? '#25282e' : '#f3f5f8'
  const usedIds = new Set(taken)
  const uniqueId = (wanted) => {
    let candidate = String(wanted)
    let index = 2
    while (usedIds.has(candidate)) candidate = `${wanted}-${index++}`
    usedIds.add(candidate)
    return candidate
  }
  const skeletons = []
  const centerTargets = new Map()
  const ox = offset.x
  const oy = offset.y

  // 1. Top timeline header bar.
  skeletons.push({
    id: uniqueId('gantt:header'),
    type: 'rectangle',
    x: ox,
    y: oy,
    width: layout.totalWidth,
    height: GANTT_HEADER_H,
    strokeColor: borderCol,
    backgroundColor: headerBg,
    fillStyle: 'solid',
    strokeWidth: 1.5,
    roughness,
  })

  // 2. Section row bands & left header cells.
  const sectionColors = ['blue', 'green', 'violet', 'orange', 'teal', 'red']
  const sectionBgTints = ['tintBlue', 'tintGreen', 'tintViolet', 'tintOrange', 'tintTeal', 'tintGray']
  layout.sections.forEach((section, secIdx) => {
    const tintKey = section.color && SEQUENCE_PHASE_STYLE[section.color] ? section.color : sectionBgTints[secIdx % sectionBgTints.length]
    const rowBg = secIdx % 2 === 0 ? (theme === 'dark' ? '#181a1e' : '#ffffff') : (theme === 'dark' ? '#1e2126' : '#fafbfd')
    skeletons.push({
      id: uniqueId(`gantt:row:${section.id}`),
      type: 'rectangle',
      x: ox + layout.leftW,
      y: oy + section.y,
      width: layout.plotW,
      height: section.height,
      strokeColor: borderCol,
      backgroundColor: rowBg,
      fillStyle: 'solid',
      strokeWidth: 1.5,
      roughness,
    })
    if (layout.leftW > 0) {
      const style = SEQUENCE_PHASE_STYLE[tintKey] ?? SEQUENCE_PHASE_STYLE.tintGray
      skeletons.push({
        id: uniqueId(`gantt:sec:${section.id}`),
        type: 'rectangle',
        x: ox,
        y: oy + section.y,
        width: layout.leftW,
        height: section.height,
        strokeColor: borderCol,
        backgroundColor: theme === 'dark' ? '#25282e' : style.fill,
        fillStyle: 'solid',
        strokeWidth: 1.5,
        roughness,
        ...(section.label
          ? {
            label: {
              text: section.label,
              strokeColor: theme === 'dark' ? '#e9ecef' : style.text,
              fontSize: 18,
              fontFamily,
            },
          }
          : {}),
      })
    }
  })

  // 3. Timeline ticks and faint dashed vertical gridlines.
  const tickCount = layout.ticks.length
  const usableW = GANTT_PLOT_W - 48
  layout.ticks.forEach((tickLabel, i) => {
    const frac = tickCount > 1 ? i / (tickCount - 1) : 0
    const tx = ox + layout.leftW + 18 + frac * (usableW - 36)
    const tid = uniqueId(`gantt:tick:${i}`)
    const est = measure(tickLabel, 14, 'text')
    centerTargets.set(tid, tx)
    skeletons.push({
      id: tid,
      type: 'text',
      x: tx - est.width / 2,
      y: oy + 12,
      strokeColor: mutedInk,
      text: tickLabel,
      fontSize: 14,
      fontFamily,
      roughness,
      textAlign: 'center',
      verticalAlign: 'top',
    })
    skeletons.push({
      id: uniqueId(`gantt:grid:${i}`),
      type: 'line',
      x: tx,
      y: oy + GANTT_HEADER_H,
      points: [[0, 0], [0, layout.totalHeight - GANTT_HEADER_H]],
      strokeColor: gridCol,
      strokeWidth: 1,
      strokeStyle: 'dashed',
      roughness: 0,
    })
  })

  // 4. Optional "today / now" vertical marker.
  if (layout.todayX !== null) {
    const mx = ox + layout.todayX
    skeletons.push({
      id: uniqueId('gantt:today'),
      type: 'line',
      x: mx,
      y: oy + GANTT_HEADER_H,
      points: [[0, 0], [0, layout.totalHeight - GANTT_HEADER_H]],
      strokeColor: '#c94a57',
      strokeWidth: 2,
      strokeStyle: 'dashed',
      roughness,
    })
    const badgeId = uniqueId('gantt:today:label')
    const todayText = typeof spec.todayLabel === 'string' && spec.todayLabel !== '' ? spec.todayLabel : '当前'
    const est = measure(todayText, 13, 'text')
    centerTargets.set(badgeId, mx)
    skeletons.push({
      id: badgeId,
      type: 'text',
      x: mx - est.width / 2,
      y: oy - 22,
      strokeColor: '#c94a57',
      text: todayText,
      fontSize: 13,
      fontFamily,
      roughness,
      textAlign: 'center',
      verticalAlign: 'top',
    })
  }

  // 5. Optional dependency arrows drawn behind task bars, exiting cleanly from
  // the bottom-right of each predecessor so external right-side labels are never crossed.
  const preSceneBoxes = new Map()
  for (const section of layout.sections) {
    for (const task of section.tasks) {
      const box = layout.boxes.get(task.id)
      if (box !== undefined) preSceneBoxes.set(task.id, { x: ox + box.x, y: oy + box.y, width: box.width, height: box.height, isMilestone: box.isMilestone })
    }
  }
  for (const edge of spec.edges ?? []) {
    const sb = preSceneBoxes.get(edge.from)
    const eb = preSceneBoxes.get(edge.to)
    if (sb === undefined || eb === undefined) continue
    const goingDown = eb.y >= sb.y
    const sx = sb.x + Math.max(sb.width * 0.5, sb.width - 14)
    const sy = goingDown ? sb.y + sb.height : sb.y
    const ex = eb.x
    const ey = eb.y + eb.height / 2
    let pts
    if (ex >= sx + 6) {
      // Crisp 2-segment L-bend from bottom of predecessor into left of successor.
      pts = [[0, 0], [0, ey - sy], [ex - sx, ey - sy]]
    } else {
      // Predecessor ends right of successor start: step down into the row gap, jog left, enter cleanly.
      const gapY = goingDown ? sy + 8 : sy - 8
      const entryX = ex - 12
      pts = [[0, 0], [0, gapY - sy], [entryX - sx, gapY - sy], [entryX - sx, ey - sy], [ex - sx, ey - sy]]
    }
    skeletons.push({
      id: uniqueId(`gantt:dep:${edge.from}->${edge.to}`),
      type: 'arrow',
      x: sx,
      y: sy,
      points: pts,
      strokeColor: (edge.color && PALETTE[edge.color]?.stroke) ?? mutedInk,
      strokeWidth: 1.5,
      strokeStyle: edge.dashed === true ? 'dashed' : 'solid',
      roughness,
      startArrowhead: null,
      endArrowhead: 'arrow',
    })
  }

  // 6. Task bars & milestone diamonds.
  layout.sections.forEach((section, secIdx) => {
    const defaultColor = sectionColors[secIdx % sectionColors.length]
    for (const task of section.tasks) {
      const box = layout.boxes.get(task.id)
      if (box === undefined) continue
      const x = ox + box.x
      const y = oy + box.y
      const accent = PALETTE[task.color] ?? (box.isMilestone ? PALETTE.yellow : PALETTE[defaultColor])
      const textW = measure(task.label, 15, 'text').width

      if (box.isMilestone) {
        skeletons.push({
          id: uniqueId(task.id),
          type: 'diamond',
          x,
          y,
          width: box.width,
          height: box.height,
          strokeColor: accent.stroke,
          backgroundColor: accent.fill,
          fillStyle: 'solid',
          strokeWidth: 2,
          roughness,
          ...(!isClean ? { roundness: { type: 2 } } : {}),
        })
        skeletons.push({
          id: uniqueId(`${task.id}:label`),
          type: 'text',
          x: x + box.width + 12,
          y: y + (box.height - 20) / 2,
          strokeColor: ink,
          text: task.label,
          fontSize: 15,
          fontFamily,
          roughness,
          textAlign: 'left',
          verticalAlign: 'top',
        })
      } else {
        const fitsInside = box.width >= textW + 24
        skeletons.push({
          id: uniqueId(task.id),
          type: 'rectangle',
          x,
          y,
          width: box.width,
          height: box.height,
          strokeColor: accent.stroke,
          backgroundColor: accent.fill,
          fillStyle: 'solid',
          strokeWidth: 2,
          roughness,
          roundness: { type: 3 },
          ...(fitsInside
            ? {
              label: {
                text: task.label,
                strokeColor: '#2b2d30',
                fontSize: 15,
                fontFamily,
              },
            }
            : {}),
        })
        if (!fitsInside) {
          skeletons.push({
            id: uniqueId(`${task.id}:label`),
            type: 'text',
            x: x + box.width + 12,
            y: y + (box.height - 20) / 2,
            strokeColor: ink,
            text: task.label,
            fontSize: 15,
            fontFamily,
            roughness,
            textAlign: 'left',
            verticalAlign: 'top',
          })
        }
      }
    }
  })

  return {
    skeletons,
    centerTargets,
    contentBounds: {
      minX: ox,
      minY: oy - (layout.todayX !== null ? 24 : 0),
      maxX: ox + layout.totalWidth,
      maxY: oy + layout.totalHeight,
    },
  }
}

/** Geometry constants for Funnel & Pyramid hand-drawn trapezoid diagrams. */
const TIER_MAX_W = 580
const TIER_MIN_W = 180
const TIER_H = 68
const TIER_APEX_H = 114
const TIER_GAP = 10
const TIER_CALLOUT_GAP = 48

/**
 * Compute stacked trapezoid / apex-triangle geometry for `funnel` (wide top to
 * narrow bottom) and `pyramid` (apex top to wide base).
 */
function tieredLayout(spec) {
  const nodes = spec.nodes ?? []
  const isPyramid = spec.layout === 'pyramid'
  const count = Math.max(1, nodes.length)
  const boxes = new Map()
  const tiers = []
  const centerX = TIER_MAX_W / 2

  let cursorY = 0
  nodes.forEach((node, index) => {
    const h = isPyramid && index === 0 ? TIER_APEX_H : TIER_H
    let topW
    let botW
    if (isPyramid) {
      // Smooth continuous triangle slope from 0 at apex to TIER_MAX_W at base.
      const totalH = TIER_APEX_H + Math.max(0, count - 1) * (TIER_H + TIER_GAP)
      const yTop = cursorY
      const yBot = cursorY + h
      topW = index === 0 ? 0 : (yTop / totalH) * TIER_MAX_W
      botW = (yBot / totalH) * TIER_MAX_W
    } else {
      const t0 = index / count
      const t1 = (index + 1) / count
      topW = TIER_MAX_W - (TIER_MAX_W - TIER_MIN_W) * t0
      botW = TIER_MAX_W - (TIER_MAX_W - TIER_MIN_W) * t1
    }
    const maxW = Math.max(topW, botW)
    boxes.set(node.id, { x: centerX - maxW / 2, y: cursorY, width: maxW, height: h })
    tiers.push({ node, index, y: cursorY, height: h, topW, botW, centerX })
    cursorY += h + TIER_GAP
  })

  const totalHeight = Math.max(0, cursorY - TIER_GAP)
  return { boxes, tiers, centerX, totalHeight, isPyramid }
}

/**
 * Build Excalidraw skeletons for a hand-drawn Funnel or Pyramid diagram:
 * closed hand-drawn trapezoids (and apex triangle for pyramid), centered tier
 * titles, and optional right-side metric/description callouts with dashed leaders.
 */
function buildTieredSkeletons(spec, theme, offset, taken) {
  const layout = tieredLayout(spec)
  const isClean = spec.style === 'clean'
  const fontFamily = isClean ? FONT_CLEAN : FONT_HANDDRAWN
  const roughness = isClean ? 0 : 1
  const mutedInk = mutedInkOf(theme)
  const paletteCycle = layout.isPyramid
    ? ['violet', 'blue', 'teal', 'green', 'yellow', 'orange']
    : ['blue', 'teal', 'green', 'yellow', 'orange', 'red']
  const usedIds = new Set(taken)
  const uniqueId = (wanted) => {
    let candidate = String(wanted)
    let index = 2
    while (usedIds.has(candidate)) candidate = `${wanted}-${index++}`
    usedIds.add(candidate)
    return candidate
  }
  const skeletons = []
  const centerTargets = new Map()
  const ox = offset.x
  const oy = offset.y
  const calloutX = ox + TIER_MAX_W + TIER_CALLOUT_GAP
  let maxX = ox + TIER_MAX_W

  for (const tier of layout.tiers) {
    const { node, index, y, height, topW, botW, centerX } = tier
    const id = uniqueId(node.id)
    const groupId = `tier:${node.id}`
    const accent = PALETTE[node.color] ?? PALETTE[paletteCycle[index % paletteCycle.length]]
    const maxW = Math.max(topW, botW)
    const x0 = ox + centerX - maxW / 2
    const y0 = oy + y
    const topLeftX = (maxW - topW) / 2
    const topRightX = (maxW + topW) / 2
    const botLeftX = (maxW - botW) / 2
    const botRightX = (maxW + botW) / 2

    const points = topW === 0
      ? [[maxW / 2, 0], [botRightX, height], [botLeftX, height], [maxW / 2, 0]]
      : [[topLeftX, 0], [topRightX, 0], [botRightX, height], [botLeftX, height], [topLeftX, 0]]

    skeletons.push({
      id,
      type: 'line',
      x: x0,
      y: y0,
      points,
      strokeColor: accent.stroke,
      backgroundColor: accent.fill,
      fillStyle: 'solid',
      strokeWidth: 2,
      roughness,
      groupIds: [groupId],
    })

    // Centered tier label (placed in the wider lower third of a pyramid apex triangle).
    const labelId = uniqueId(`${id}:label`)
    const fontSize = node.fontSize ?? (topW === 0 ? 16 : 19)
    const est = measure(node.label, fontSize, 'text')
    const midX = ox + centerX
    const labelFrac = topW === 0 ? 0.74 : 0.5
    const labelY = y0 + height * labelFrac - est.height / 2
    centerTargets.set(labelId, midX)
    skeletons.push({
      id: labelId,
      type: 'text',
      x: midX - est.width / 2,
      y: labelY,
      strokeColor: '#2b2d30',
      text: node.label,
      fontSize,
      fontFamily,
      roughness,
      textAlign: 'center',
      verticalAlign: 'top',
      groupIds: [groupId],
    })

    // Optional right-side metric / explanation callout with dashed leader line.
    const callout = typeof node.description === 'string' && node.description.trim() !== ''
      ? node.description.trim()
      : ''
    if (callout !== '') {
      const widthAtLeader = topW + (botW - topW) * labelFrac
      const midRightX = ox + centerX + widthAtLeader / 2
      const midY = y0 + height * labelFrac
      skeletons.push({
        id: uniqueId(`${id}:leader`),
        type: 'line',
        x: midRightX + 8,
        y: midY,
        points: [[0, 0], [calloutX - (midRightX + 16), 0]],
        strokeColor: accent.stroke,
        strokeWidth: 1.5,
        strokeStyle: 'dashed',
        roughness,
        groupIds: [groupId],
      })
      const calloutEst = measure(callout, 15, 'text')
      maxX = Math.max(maxX, calloutX + calloutEst.width + 12)
      skeletons.push({
        id: uniqueId(`${id}:callout`),
        type: 'text',
        x: calloutX,
        y: midY - calloutEst.height / 2,
        strokeColor: mutedInk,
        text: callout,
        fontSize: 15,
        fontFamily,
        roughness,
        textAlign: 'left',
        verticalAlign: 'top',
        groupIds: [groupId],
      })
    }
  }

  return {
    skeletons,
    centerTargets,
    contentBounds: {
      minX: ox,
      minY: oy,
      maxX,
      maxY: oy + layout.totalHeight,
    },
  }
}

function buildSkeletons(spec, theme, offset, taken) {
  if (spec.layout === 'swimlane') {
    return buildSwimlaneSkeletons(spec, theme, offset, taken)
  }
  if (spec.layout === 'gantt') {
    return buildGanttSkeletons(spec, theme, offset, taken)
  }
  if (spec.layout === 'quadrant') {
    return buildQuadrantSkeletons(spec, theme, offset, taken)
  }
  if (spec.layout === 'funnel' || spec.layout === 'pyramid') {
    return buildTieredSkeletons(spec, theme, offset, taken)
  }
  if (spec.layout === 'sequence' && (spec.groups ?? []).length === 0) {
    return buildSequenceSkeletons(spec, theme, offset, taken)
  }
  if (spec.layout === 'er' && (spec.groups ?? []).length === 0) {
    return buildErSkeletons(spec, theme, offset, taken)
  }
  if (spec.layout === 'state' && (spec.groups ?? []).length === 0) {
    return buildStateSkeletons(spec, theme, offset, taken)
  }
  if (spec.layout === 'class' && (spec.groups ?? []).length === 0) {
    return buildClassSkeletons(spec, theme, offset, taken)
  }
  if (spec.layout === 'mindmap' && (spec.groups ?? []).length === 0) {
    return buildMindmapSkeletons(spec, theme, offset, taken)
  }
  const grouped = (spec.groups ?? []).length > 0 ? groupLayout(spec) : null
  const boxes = grouped === null ? new Map(layoutNodes(spec)) : new Map(grouped.boxes)
  const bandBoxes = grouped === null ? new Map() : grouped.bands
  for (const [id, box] of bandBoxes) boxes.set(id, box)
  // Which band a chip belongs to, and that band's palette tint so default chips
  // inherit harmonious borders instead of stark black outlines.
  const ownerOf = new Map()
  const groupTintOf = new Map()
  for (const group of spec.groups ?? []) {
    const groupId = `group:${group.id}`
    groupTintOf.set(groupId, group.color ?? 'tintGray')
    for (const id of group.children ?? []) ownerOf.set(id, groupId)
  }
  const isClean = spec.style === 'clean'
  const fontFamily = isClean ? FONT_CLEAN : FONT_HANDDRAWN
  const roughness = isClean ? 0 : 1
  const { ranks, back } = ranksOf(spec.nodes ?? [], spec.edges ?? [])
  const ink = inkOf(theme)
  const mutedInk = mutedInkOf(theme)
  const arrowInk = arrowInkOf(theme)
  // Animation is a hint for excalidraw-animate, carried in customData: the
  // title first, then one wave per rank, then the arrows that connect them.
  const animate = spec.animate === undefined || spec.animate === false
    ? null
    : {
      duration: Math.max(50, Math.round(
        typeof spec.animate === 'object' && spec.animate !== null
          ? spec.animate.duration ?? spec.animateDuration ?? 500
          : spec.animateDuration ?? 500,
      )),
      lastRank: ranks.size === 0 ? 0 : Math.max(...ranks.values()),
    }
  const orderOf = (rank, phase) => (animate === null ? undefined : { order: phase + rank, duration: animate.duration })
  const skeletons = []
  const centerTargets = new Map()
  const usedIds = new Set(taken)
  const shapes = new Map()
  const idMap = new Map()
  const uniqueId = (wanted) => {
    let candidate = String(wanted)
    let index = 2
    while (usedIds.has(candidate)) candidate = `${wanted}-${index++}`
    usedIds.add(candidate)
    return candidate
  }
  // A node the caller placed is already in scene coordinates, so the merge
  // offset — which exists to move an AUTO-laid diagram beside existing content —
  // must not be added to that axis.
  const placedOn = new Map((spec.nodes ?? []).map(node => [node.id, {
    x: typeof node.x === 'number' && Number.isFinite(node.x),
    y: typeof node.y === 'number' && Number.isFinite(node.y),
  }]))
  const sceneCoord = (id, axis, value) => {
    const placed = placedOn.get(id)
    return placed?.[axis] === true ? value : value + offset[axis]
  }
  /** Layout box translated into scene coordinates, or undefined when unknown. */
  const sceneBox = (id) => {
    const box = boxes.get(id)
    if (box === undefined) return undefined
    return {
      x: sceneCoord(id, 'x', box.x),
      y: sceneCoord(id, 'y', box.y),
      width: box.width,
      height: box.height,
    }
  }
  // Draw top-level parent bands BEFORE nested sub-zones so parent frames always
  // sit behind their child sub-zones.
  const nestedIds = grouped?.nestedIds ?? new Set()
  const orderedGroups = [
    ...(spec.groups ?? []).filter(group => !nestedIds.has(group.id)),
    ...(spec.groups ?? []).filter(group => nestedIds.has(group.id)),
  ]
  for (const group of orderedGroups) {
    const band = bandBoxes.get(`group:${group.id}`)
    if (band === undefined) continue
    const isNested = nestedIds.has(group.id)
    const id = uniqueId(`group:${group.id}`)
    idMap.set(`group:${group.id}`, id)
    shapes.set(`group:${group.id}`, 'rect')
    const tint = PALETTE[group.color] ?? PALETTE.tintGray
    const groupId = `group:${group.id}`
    const bandX = sceneCoord(`group:${group.id}`, 'x', band.x)
    const bandY = sceneCoord(`group:${group.id}`, 'y', band.y)
    skeletons.push({
      id,
      type: 'rectangle',
      x: bandX,
      y: bandY,
      width: band.width,
      height: band.height,
      strokeColor: tint.stroke,
      backgroundColor: tint.fill,
      fillStyle: 'solid',
      strokeWidth: isNested ? 1.5 : 2,
      strokeStyle: isNested ? 'dashed' : 'solid',
      roughness,
      groupIds: [groupId],
      boundElements: [],
      roundness: { type: 3 },
    })
    if (group.label !== undefined && group.label !== '') {
      const labelSize = isNested ? 18 : 21
      const labelId = uniqueId(`${groupId}:label`)
      const est = measure(group.label, labelSize, 'text')
      const midX = bandX + band.width / 2
      centerTargets.set(labelId, midX)
      skeletons.push({
        id: labelId,
        type: 'text',
        x: midX - est.width / 2,
        y: bandY + (isNested ? 14 : 16),
        strokeColor: ink,
        text: group.label,
        fontSize: labelSize,
        fontFamily,
        roughness,
        textAlign: 'center',
        verticalAlign: 'top',
        groupIds: [groupId],
        boundElements: [],
      })
    }
  }
  for (const node of spec.nodes ?? []) {
    const box = boxes.get(node.id)
    if (box === undefined) continue
    const id = uniqueId(node.id)
    idMap.set(node.id, id)
    const shape = node.shape ?? 'rect'
    shapes.set(node.id, shape)
    const parentTint = ownerOf.has(node.id) ? groupTintOf.get(ownerOf.get(node.id)) : undefined
    const defaultAccent = parentTint !== undefined
      ? (GROUP_CHIP_STYLE[parentTint] ?? PALETTE.white)
      : PALETTE.gray
    const accent = PALETTE[node.color] ?? defaultAccent
    const base = {
      id,
      x: sceneCoord(node.id, 'x', box.x),
      y: sceneCoord(node.id, 'y', box.y),
      strokeColor: shape === 'text' ? ink : accent.stroke,
      backgroundColor: shape === 'text' ? 'transparent' : accent.fill,
      fillStyle: 'solid',
      ...(animate === null ? {} : { customData: { animate: orderOf(ranks.get(node.id) ?? 0, 2) } }),
      ...(ownerOf.has(node.id) ? { groupIds: [ownerOf.get(node.id)] } : {}),
      strokeWidth: shape === 'text' ? 1 : 2,
      roughness,
      opacity: 100,
    }
    const fontSize = node.fontSize ?? 20
    if (shape === 'text') {
      skeletons.push({ ...base, type: 'text', text: node.label, fontSize, fontFamily, strokeColor: ink })
      continue
    }
    const type = shape === 'ellipse' ? 'ellipse' : shape === 'diamond' ? 'diamond' : 'rectangle'
    const roundness = type === 'rectangle' && (!isClean || shape === 'round')
      ? { type: 3 }
      : type === 'diamond' && !isClean
        ? { type: 2 }
        : undefined
    skeletons.push({
      ...base,
      type,
      width: box.width,
      height: box.height,
      ...(roundness === undefined ? {} : { roundness }),
      label: { text: node.label, strokeColor: '#2b2d30', fontSize, fontFamily },
    })
  }
  // A back edge runs outside everything, not merely outside its own endpoints.
  let contentMinX = Number.POSITIVE_INFINITY
  let contentMinY = Number.POSITIVE_INFINITY
  let contentMaxX = Number.NEGATIVE_INFINITY
  let contentMaxY = Number.NEGATIVE_INFINITY
  for (const [id, box] of boxes) {
    const x = sceneCoord(id, 'x', box.x)
    const y = sceneCoord(id, 'y', box.y)
    contentMinX = Math.min(contentMinX, x)
    contentMinY = Math.min(contentMinY, y)
    contentMaxX = Math.max(contentMaxX, x + box.width)
    contentMaxY = Math.max(contentMaxY, y + box.height)
  }
  const sceneBoxes = new Map([...boxes.entries()].filter(([id]) => !String(id).startsWith('group:')).map(([id, box]) => [id, {
    x: sceneCoord(id, 'x', box.x),
    y: sceneCoord(id, 'y', box.y),
    width: box.width,
    height: box.height,
  }]))
  const skipFor = edge => new Set([edge.from, edge.to])
  const verticalFlow = spec.direction !== 'LR'
  let laneDepth = 0
  // `from: "roles"` and `from: "group:roles"` mean the same band, so an agent can
  // point an arrow at a band without knowing how its id is spelled.
  const aliasOf = new Map((spec.groups ?? []).map(group => [group.id, `group:${group.id}`]))
  const targetOf = id => aliasOf.get(id) ?? id
  for (const edge of spec.edges ?? []) {
    const from = idMap.get(targetOf(edge.from)) ?? edge.from
    const to = idMap.get(targetOf(edge.to)) ?? edge.to
    const startBox = sceneBox(targetOf(edge.from))
    const endBox = sceneBox(targetOf(edge.to))
    const edgeColor = edge.color !== undefined && PALETTE[edge.color] !== undefined
      ? PALETTE[edge.color].stroke
      : arrowInk
    const skeleton = {
      id: uniqueId(`edge:${edge.from}->${edge.to}`),
      type: 'arrow',
      x: startBox?.x ?? offset.x,
      y: startBox?.y ?? offset.y,
      strokeColor: edgeColor,
      strokeWidth: 2,
      strokeStyle: edge.dashed === true ? 'dashed' : 'solid',
      roughness,
      ...(isClean ? {} : { roundness: { type: 2 } }),
      ...(animate === null ? {} : { customData: { animate: orderOf(0, 3 + animate.lastRank) } }),
      start: { id: from },
      end: { id: to },
      endArrowhead: edge.arrow === 'none' ? null : 'arrow',
      startArrowhead: edge.arrow === 'both' ? 'arrow' : null,
    }
    if (startBox !== undefined && endBox !== undefined) {
      const isLoop = edge.from === edge.to
      const isBack = !isLoop && back.has(`${edge.from}\u0000${edge.to}`)
      if (isLoop) {
        // A loop leaves and returns to the same side, so it is drawn unbound.
        const anchor = boundaryPoint(startBox, { x: startBox.x + startBox.width, y: startBox.y }, shapes.get(targetOf(edge.from)))
        const reach = 54
        skeleton.x = anchor.x
        skeleton.y = anchor.y
        skeleton.points = [[0, 0], [reach, -26], [reach, 26], [0, 0]]
        skeleton.start = undefined
        skeleton.end = undefined
        skeleton.startArrowhead = null
        skeleton.endArrowhead = edge.arrow === 'none' ? null : 'arrow'
      } else if (isBack && ranks.get(targetOf(edge.to)) <= ranks.get(targetOf(edge.from))) {
        // One outside lane per back edge, clear of every box in the diagram.
        laneDepth += 1
        const startCentre = centreOf(startBox)
        const endCentre = centreOf(endBox)
        const skip = skipFor(edge)
        if (verticalFlow) {
          // Leave towards the side that the run crosses least; the target's own
          // side wins a tie, so the line approaches from where the reader looks.
          const outward = endCentre.x < startCentre.x ? -1 : 1
          const sides = [outward, -outward].map((direction) => {
            const laneX = direction > 0
              ? contentMaxX + BACK_EDGE_LANE * laneDepth
              : contentMinX - BACK_EDGE_LANE * laneDepth
            const exitCost = crossings(sceneBoxes, 'x', startCentre.y, laneX, startCentre.x, skip)
            const entryCost = crossings(sceneBoxes, 'x', endCentre.y, laneX, endCentre.x, skip)
            return { direction, laneX, cost: exitCost + entryCost }
          }).sort((left, right) => left.cost - right.cost)
          const laneX = sides[0].laneX
          const exit = boundaryPoint(startBox, { x: laneX, y: startCentre.y }, shapes.get(targetOf(edge.from)))
          const entry = boundaryPoint(endBox, { x: laneX, y: endCentre.y }, shapes.get(targetOf(edge.to)))
          skeleton.x = exit.x
          skeleton.y = exit.y
          skeleton.points = [
            [0, 0],
            [laneX - exit.x, 0],
            [laneX - exit.x, entry.y - exit.y],
            [entry.x - exit.x, entry.y - exit.y],
          ]
        } else {
          const laneY = contentMaxY + BACK_EDGE_LANE * laneDepth
          const exit = boundaryPoint(startBox, { x: startCentre.x, y: laneY }, shapes.get(targetOf(edge.from)))
          const entry = boundaryPoint(endBox, { x: endCentre.x, y: laneY }, shapes.get(targetOf(edge.to)))
          skeleton.x = exit.x
          skeleton.y = exit.y
          skeleton.points = [
            [0, 0],
            [0, laneY - exit.y],
            [entry.x - exit.x, laneY - exit.y],
            [entry.x - exit.x, entry.y - exit.y],
          ]
        }
        skeleton.startArrowhead = edge.arrow === 'both' ? 'arrow' : null
        skeleton.endArrowhead = edge.arrow === 'none' ? null : 'arrow'
      } else {
        const startCentre = centreOf(startBox)
        const endCentre = centreOf(endBox)
        // When connecting a band to a taller side bar beside it, keep the arrow
        // strictly horizontal at the shorter band's vertical midpoint.
        const sideBySide = (startBox.x + startBox.width <= endBox.x + 2) || (endBox.x + endBox.width <= startBox.x + 2)
        const overlapMinY = Math.max(startBox.y, endBox.y)
        const overlapMaxY = Math.min(startBox.y + startBox.height, endBox.y + endBox.height)
        if (sideBySide && overlapMaxY - overlapMinY >= 40) {
          const levelY = (overlapMinY + overlapMaxY) / 2
          const goingRight = startBox.x < endBox.x
          const from = { x: goingRight ? startBox.x + startBox.width : startBox.x, y: levelY }
          const to = { x: goingRight ? endBox.x : endBox.x + endBox.width, y: levelY }
          skeleton.x = from.x
          skeleton.y = from.y
          skeleton.points = [[0, 0], [to.x - from.x, 0]]
        } else {
          const from = boundaryPoint(startBox, endCentre, shapes.get(targetOf(edge.from)))
          const to = boundaryPoint(endBox, startCentre, shapes.get(targetOf(edge.to)))
          skeleton.x = from.x
          skeleton.y = from.y
          skeleton.points = [[0, 0], [to.x - from.x, to.y - from.y]]
        }
      }
    }
    if (edge.label) skeleton.label = { text: edge.label, strokeColor: mutedInk, fontSize: 15, fontFamily }
    skeletons.push(skeleton)
  }
  return {
    skeletons,
    centerTargets,
    contentBounds: { minX: contentMinX, minY: contentMinY, maxX: contentMaxX, maxY: contentMaxY },
  }
}

/**
 * Convert skeletons, repair bindings, and horizontally re-centre headings whose
 * exact widths were just measured by Excalidraw.
 * @param skeletons - Excalidraw skeletons.
 * @param centerTargets - map of element id -> desired horizontal centre X.
 * @returns live elements.
 */
function materialize(skeletons, centerTargets = null, rightTargets = null) {
  if (skeletons.length === 0) return []
  const converted = convertToExcalidrawElements(skeletons, { regenerateIds: false })
  const restored = restoreElements(converted, null, { repairBindings: true, refreshDimensions: true })
  const hasCenter = centerTargets !== null && centerTargets.size > 0
  const hasRight = rightTargets !== null && rightTargets.size > 0
  if (!hasCenter && !hasRight) return restored
  return restored.map((element) => {
    if (!Number.isFinite(element.width)) return element
    if (hasCenter && centerTargets.has(element.id)) {
      return { ...element, x: centerTargets.get(element.id) - element.width / 2 }
    }
    if (hasRight && rightTargets.has(element.id)) {
      return { ...element, x: rightTargets.get(element.id) - element.width }
    }
    return element
  })
}

/**
 * Build a whole canvas from a spec.
 * @param spec - `{ nodes, edges, direction, title, subtitle }`.
 * @param theme - canvas theme.
 * @returns the new element list.
 */
export function buildDiagram(spec, theme) {
  const { skeletons, centerTargets, rightTargets, contentBounds } = buildSkeletons(
    { ...spec, direction: spec.direction ?? (spec.layout === 'er' || spec.layout === 'swimlane' || spec.layout === 'state' ? 'LR' : 'TB') },
    theme,
    { x: 0, y: 0 },
    new Set(),
  )
  const isClean = spec.style === 'clean'
  const fontFamily = isClean ? FONT_CLEAN : FONT_HANDDRAWN
  const roughness = isClean ? 0 : 1
  const midX = Number.isFinite(contentBounds.minX) ? (contentBounds.minX + contentBounds.maxX) / 2 : 0
  const topY = Number.isFinite(contentBounds.minY) ? contentBounds.minY : 0
  const headers = []
  const animateHeader = spec.animate === undefined || spec.animate === false
    ? {}
    : {
      customData: {
        animate: {
          order: 1,
          duration: Math.max(50, Math.round(
            typeof spec.animate === 'object' && spec.animate !== null
              ? spec.animate.duration ?? spec.animateDuration ?? 500
              : spec.animateDuration ?? 500,
          )),
        },
      },
    }
  if (spec.title) {
    const titleId = `title:${Date.now()}`
    const est = measure(spec.title, 34, 'text')
    centerTargets.set(titleId, midX)
    headers.push({
      id: titleId,
      type: 'text',
      text: spec.title,
      x: midX - est.width / 2,
      y: topY - (spec.subtitle ? 108 : 76),
      fontSize: 34,
      fontFamily,
      roughness,
      textAlign: 'center',
      ...animateHeader,
      strokeColor: inkOf(theme),
    })
  }
  if (spec.subtitle) {
    const subtitleId = `subtitle:${Date.now()}`
    const est = measure(spec.subtitle, 17, 'text')
    centerTargets.set(subtitleId, midX)
    headers.push({
      id: subtitleId,
      type: 'text',
      text: spec.subtitle,
      x: midX - est.width / 2,
      y: topY - 52,
      fontSize: 17,
      fontFamily,
      roughness,
      textAlign: 'center',
      ...animateHeader,
      strokeColor: mutedInkOf(theme),
    })
  }
  return materialize([...headers, ...skeletons], centerTargets, rightTargets ?? null)
}

/**
 * Add a spec beside the existing content.
 * @param elements - current live elements.
 * @param spec - `{ nodes, edges, direction }`.
 * @param theme - canvas theme.
 * @returns the new element list.
 */
export function mergeDiagram(elements, spec, theme) {
  const taken = new Set(elements.filter(element => !element.isDeleted).map(element => element.id))
  const bounds = boundsOf(elements)
  const offset = bounds === null ? { x: 0, y: 0 } : { x: bounds.maxX + 160, y: bounds.minY }
  const { skeletons, centerTargets, rightTargets } = buildSkeletons(spec, theme, offset, taken)
  if (skeletons.length === 0) return elements
  return restoreElements([...elements, ...materialize(skeletons, centerTargets, rightTargets ?? null)], null, {
    repairBindings: true,
    refreshDimensions: true,
  })
}

/**
 * Re-apply one element's colours and geometry to itself and to its bound label.
 * @param element - the element to change.
 * @param patch - requested changes.
 * @param theme - canvas theme.
 * @returns a replacement element, or null when the request means "rebuild it".
 */
function patchElement(element, patch) {
  const next = { ...element }
  let rebuild = false
  const accent = patch.color !== undefined ? PALETTE[patch.color] : undefined
  if (accent !== undefined) {
    next.backgroundColor = accent.fill
    next.strokeColor = accent.stroke
  }
  for (const key of ['x', 'y', 'width', 'height']) {
    if (typeof patch[key] === 'number') next[key] = patch[key]
  }
  if (typeof patch.fontSize === 'number') next.fontSize = patch.fontSize
  if (typeof patch.label === 'string' && patch.label !== '') {
    if (element.type === 'text') {
      next.text = patch.label
      next.originalText = patch.label
    } else {
      rebuild = true
    }
  }
  if (rebuild) return null
  return next
}

/**
 * Apply an edit operation to the live element list.
 * @param elements - current live elements.
 * @param op - `{ edits, remove, addNodes, addEdges }`.
 * @param theme - canvas theme.
 * @returns the new element list and what actually changed.
 */
export function applyEdit(elements, op, theme) {
  const live = elements.filter(element => !element.isDeleted)
  const byId = new Map(live.map(element => [element.id, element]))
  const removed = new Set((op.remove ?? []).map(String))
  /** Ids that leave the array only to be re-added under the same id. */
  const rebuilt = new Set()
  const replacements = new Map()
  const extra = []
  /** Per-batch accounting reported back to the agent. */
  const detail = { changed: 0, matched: 0, removed: 0, added: 0 }
  /** Labels that leave the array only because their container is rebuilt. */
  const rebuiltLabels = new Set()
  for (const edit of op.edits ?? []) {
    const element = byId.get(edit.id)
    if (element === undefined) continue
    detail.matched += 1
    const patched = patchElement(element, edit)
    if (patched !== null) {
      replacements.set(element.id, patched)
      detail.changed += 1
      continue
    }
    detail.changed += 1
    // A label change on a container is rebuilt so Excalidraw re-measures it.
    const label = edit.label
    // The label is a separate element: renaming a title must not quietly reset
    // its size or its typeface back to the default.
    const existingLabel = live.find(candidate =>
      candidate.type === 'text' && candidate.containerId === element.id && candidate.isDeleted !== true)
    const regenerated = materialize([{
      id: element.id,
      type: element.type === 'rectangle' || element.type === 'ellipse' || element.type === 'diamond' ? element.type : 'rectangle',
      x: typeof edit.x === 'number' ? edit.x : element.x,
      y: typeof edit.y === 'number' ? edit.y : element.y,
      width: typeof edit.width === 'number' ? edit.width : element.width,
      height: typeof edit.height === 'number' ? edit.height : element.height,
      strokeColor: edit.color !== undefined ? (PALETTE[edit.color]?.stroke ?? element.strokeColor) : element.strokeColor,
      backgroundColor: edit.color !== undefined ? (PALETTE[edit.color]?.fill ?? element.backgroundColor) : element.backgroundColor,
      fillStyle: 'solid',
      strokeWidth: 2,
      roughness: element.roughness ?? 1,
      roundness: element.roundness ?? undefined,
      label: {
        text: label,
        strokeColor: '#2b2d30',
        fontSize: edit.fontSize ?? existingLabel?.fontSize ?? 20,
        fontFamily: existingLabel?.fontFamily ?? FONT_HANDDRAWN,
      },
    }])
    removed.add(element.id)
    rebuilt.add(element.id)
    for (const generated of regenerated) extra.push(generated)
  }
  // A deleted container takes its label with it, and arrows bound to a deleted
  // element go too — but an element rebuilt under the same id keeps its arrows.
  const gone = id => removed.has(id) && !rebuilt.has(id)
  for (const element of live) {
    // A rebuilt container gets a fresh label element, so the old one goes.
    if (element.containerId !== undefined && rebuilt.has(element.containerId)) {
      removed.add(element.id)
      rebuiltLabels.add(element.id)
      continue
    }
    if (element.containerId !== undefined && gone(element.containerId)) removed.add(element.id)
    if (element.startBinding?.elementId !== undefined && gone(element.startBinding.elementId)) removed.add(element.id)
    if (element.endBinding?.elementId !== undefined && gone(element.endBinding.elementId)) removed.add(element.id)
  }
  const kept = []
  for (const element of live) {
    if (removed.has(element.id)) continue
    kept.push(replacements.get(element.id) ?? element)
  }
  // A shape's label is its own element. Moving or resizing the shape without
  // moving the label leaves the text where the box used to be — the box looks
  // empty and its text appears to belong to the neighbour.
  const keptById = new Map(kept.map(element => [element.id, element]))
  for (const element of kept) {
    if (element.type !== 'text' || element.containerId === undefined) continue
    if (!replacements.has(element.containerId)) continue
    const container = keptById.get(element.containerId)
    if (container === undefined) continue
    const width = element.width
    const height = element.height
    if (!Number.isFinite(width) || !Number.isFinite(height)) continue
    element.x = container.x + (container.width - width) / 2
    element.y = container.y + (container.height - height) / 2
  }
  const taken = new Set([...kept.map(element => element.id), ...extra.map(element => element.id)])
  const addedNodes = op.addNodes ?? []
  const addedEdges = op.addEdges ?? []
  const newNodeIds = new Set(addedNodes.map(node => node.id))
  // An edge that touches something already on the canvas cannot be laid out with
  // the new nodes: its endpoints are in scene coordinates and off that layout.
  // Those are attached to the merged scene afterwards, so "wire this new node to
  // an existing one" actually lands on both shapes.
  const localEdges = addedEdges.filter(edge => newNodeIds.has(edge.from) && newNodeIds.has(edge.to))
  const crossEdges = addedEdges.filter(edge => !(newNodeIds.has(edge.from) && newNodeIds.has(edge.to)))
  if (addedNodes.length > 0 || localEdges.length > 0) {
    const bounds = boundsOf(kept)
    const offset = bounds === null ? { x: 0, y: 0 } : { x: bounds.maxX + 160, y: bounds.minY }
    const existingShapes = kept.filter(element => element.type === 'rectangle' || element.type === 'ellipse' || element.type === 'diamond')
    const inferredStyle = op.style ?? (existingShapes.length > 0 && existingShapes.every(element => element.roughness === 0) ? 'clean' : 'handdrawn')
    const built = buildSkeletons(
      { nodes: addedNodes, edges: localEdges, direction: 'TB', style: inferredStyle },
      theme,
      offset,
      taken,
    )
    extra.push(...materialize(built.skeletons, built.centerTargets))
  }
  detail.removed = [...removed].filter(id => !rebuilt.has(id) && !rebuiltLabels.has(id)).length
  detail.added = (op.addNodes ?? []).length + (op.addEdges ?? []).length
  const attached = attachCrossEdges(restoreElements([...kept, ...extra], null, {
    repairBindings: true,
    refreshDimensions: true,
  }), crossEdges, theme)
  const merged = attached.elements
  detail.added += attached.attached
  if (op.reroute === true) {
    const repaired = rerouteArrows(merged)
    detail.rerouted = repaired.rerouted
    return { elements: repaired.elements, detail }
  }
  return { elements: merged, detail }
}

/**
 * Connect elements that are already on the canvas.
 *
 * `excalidraw_edit` lays out the nodes it adds, which is why an edge between two
 * fresh nodes rides that layout. An edge that names an existing element cannot:
 * that element is at scene coordinates the layout knows nothing about, so the
 * arrow is built here instead, from the real geometry of both ends, and its
 * binding is recorded on both elements so the editor keeps it attached.
 * @param elements - the merged scene.
 * @param edges - edges to attach, `{ from, to, label?, dashed?, arrow? }`.
 * @param theme - canvas theme.
 * @returns the new scene and how many edges were attached.
 */
function attachCrossEdges(elements, edges, theme) {
  if (edges.length === 0) return { elements, attached: 0 }
  const arrowInk = arrowInkOf(theme)
  const mutedInk = mutedInkOf(theme)
  const byId = new Map(elements.map(element => [element.id, element]))
  const boxOf = (id) => {
    const element = byId.get(id)
    if (element === undefined || element.isDeleted) return undefined
    if (element.type !== 'rectangle' && element.type !== 'ellipse' && element.type !== 'diamond') return undefined
    return { x: element.x, y: element.y, width: element.width ?? 0, height: element.height ?? 0 }
  }
  const shapeOf = (id) => {
    const element = byId.get(id)
    if (element?.type === 'ellipse') return 'ellipse'
    if (element?.type === 'diamond') return 'diamond'
    return 'rect'
  }
  const taken = new Set(elements.map(element => element.id))
  const skeletons = []
  for (const edge of edges) {
    const startBox = boxOf(edge.from)
    const endBox = boxOf(edge.to)
    if (startBox === undefined || endBox === undefined) continue
    let id = `edge:${edge.from}->${edge.to}`
    let index = 2
    while (taken.has(id)) id = `edge:${edge.from}->${edge.to}-${index++}`
    taken.add(id)
    const from = boundaryPoint(startBox, centreOf(endBox), shapeOf(edge.from))
    const to = boundaryPoint(endBox, centreOf(startBox), shapeOf(edge.to))
    const roughness = byId.get(edge.from)?.roughness ?? 1
    const fontFamily = roughness === 0 ? FONT_CLEAN : FONT_HANDDRAWN
    const strokeColor = edge.color !== undefined && PALETTE[edge.color] !== undefined
      ? PALETTE[edge.color].stroke
      : arrowInk
    const skeleton = {
      id,
      type: 'arrow',
      x: from.x,
      y: from.y,
      strokeColor,
      strokeWidth: 2,
      strokeStyle: edge.dashed === true ? 'dashed' : 'solid',
      roughness,
      ...(roughness > 0 ? { roundness: { type: 2 } } : {}),
      start: { id: edge.from },
      end: { id: edge.to },
      startArrowhead: edge.arrow === 'both' ? 'arrow' : null,
      endArrowhead: edge.arrow === 'none' ? null : 'arrow',
      points: [[0, 0], [to.x - from.x, to.y - from.y]],
    }
    if (edge.label !== undefined) skeleton.label = { text: edge.label, strokeColor: mutedInk, fontSize: 15, fontFamily }
    skeletons.push(skeleton)
    // Record the binding on both ends, the way a hand-drawn arrow would.
    for (const endpoint of [edge.from, edge.to]) {
      const element = byId.get(endpoint)
      if (element === undefined) continue
      const bound = Array.isArray(element.boundElements) ? element.boundElements.filter(Boolean) : []
      if (!bound.some(entry => entry.id === id)) element.boundElements = [...bound, { type: 'arrow', id }]
    }
  }
  if (skeletons.length === 0) return { elements, attached: 0 }
  const arrows = materialize(skeletons)
  // `convertToExcalidrawElements` only resolves a binding between elements in
  // the same batch, so an arrow that points at something already on the canvas
  // comes out unbound: its geometry is right until a shape moves. Record the
  // binding here, the shape Excalidraw itself writes.
  for (const arrow of arrows) {
    const source = skeletons.find(skeleton => skeleton.id === arrow.id)
    if (source === undefined || source.start === undefined || source.end === undefined) continue
    arrow.startBinding = { elementId: source.start.id, focus: 0, gap: 20 }
    arrow.endBinding = { elementId: source.end.id, focus: 0, gap: 20 }
  }
  return {
    elements: restoreElements([...elements, ...arrows], null, {
      repairBindings: true,
      refreshDimensions: true,
    }),
    attached: arrows.length,
  }
}

/**
 * Recompute every bound arrow of an existing scene so it meets its shapes at
 * their edges, and re-centre the labels of both containers and arrows.
 *
 * Scenes drawn before boundary attachment existed have arrows from centre to
 * centre: the line runs across the label it belongs to. This walks the scene and
 * fixes that in place, without touching anything the user moved.
 * @param elements - live scene elements.
 * @returns the repaired elements and how many arrows were re-attached.
 */
export function rerouteArrows(elements) {
  const byId = new Map(elements.map(element => [element.id, element]))
  const boxes = new Map()
  for (const element of elements) {
    if (element.isDeleted) continue
    if (element.type === 'rectangle' || element.type === 'ellipse' || element.type === 'diamond') {
      boxes.set(element.id, { x: element.x, y: element.y, width: element.width ?? 0, height: element.height ?? 0 })
    }
  }
  const shapeOf = (element) => {
    if (element?.type === 'ellipse') return 'ellipse'
    if (element?.type === 'diamond') return 'diamond'
    if (element?.type === 'text') return 'text'
    return 'rect'
  }
  const labels = new Map()
  for (const element of elements) {
    if (element.type === 'text' && element.containerId !== undefined) labels.set(element.containerId, element)
  }
  let rerouted = 0
  const next = elements.map((element) => {
    if (element.isDeleted) return element
    if (element.type !== 'arrow') {
      // Container labels keep their centre when the box was resized.
      if (labels.has(element.id) === false) return element
      const label = labels.get(element.id)
      if (label === undefined) return element
      return element
    }
    const startId = element.startBinding?.elementId
    const endId = element.endBinding?.elementId
    const startBox = startId === undefined ? undefined : boxes.get(startId)
    const endBox = endId === undefined ? undefined : boxes.get(endId)
    if (startBox === undefined || endBox === undefined) return element
    const from = boundaryPoint(startBox, centreOf(endBox), shapeOf(byId.get(startId)))
    const to = boundaryPoint(endBox, centreOf(startBox), shapeOf(byId.get(endId)))
    rerouted += 1
    return {
      ...element,
      x: from.x,
      y: from.y,
      points: [[0, 0], [to.x - from.x, to.y - from.y]],
      width: Math.abs(to.x - from.x),
      height: Math.abs(to.y - from.y),
    }
  })
  // Arrow labels sit at the midpoint of the new segment.
  const arrows = new Map(next.filter(element => element.type === 'arrow').map(element => [element.id, element]))
  const repaired = next.map((element) => {
    if (element.type !== 'text' || element.containerId === undefined) return element
    const owner = arrows.get(element.containerId)
    if (owner === undefined || !Array.isArray(owner.points) || owner.points.length < 2) return element
    const last = owner.points[owner.points.length - 1]
    const mid = { x: owner.x + last[0] / 2, y: owner.y + last[1] / 2 }
    return {
      ...element,
      x: mid.x - (element.width ?? 0) / 2,
      y: mid.y - (element.height ?? 0) / 2,
    }
  })
  return { elements: repaired, rerouted }
}

/**
 * Materialise image elements whose bytes were already handed to the editor.
 *
 * The file must be in the editor (via `addFiles`) before this runs, or the
 * element has nothing to draw; `materialize` still gives it the same shape a
 * hand-inserted image has, including the restored defaults Excalidraw expects.
 * @param placements - `{ id, fileId, x, y, width, height }`.
 * @returns live elements.
 */
export function imageElements(placements) {
  const skeletons = placements.map(placement => ({
    id: placement.id,
    type: 'image',
    fileId: placement.fileId,
    x: placement.x,
    y: placement.y,
    width: placement.width,
    height: placement.height,
    status: 'saved',
    scale: [1, 1],
    crop: null,
    angle: 0,
    strokeColor: '#1e1e1e',
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 1,
    strokeStyle: 'solid',
    roughness: 1,
    opacity: 100,
  }))
  return materialize(skeletons)
}
