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

/** Fill and stroke of one named accent. */
export const PALETTE = {
  blue: { fill: '#a5d8ff', stroke: '#1971c2' },
  green: { fill: '#b2f2bb', stroke: '#2f9e44' },
  red: { fill: '#ffc9c9', stroke: '#e03131' },
  yellow: { fill: '#ffec99', stroke: '#f08c00' },
  violet: { fill: '#d0bfff', stroke: '#6741d9' },
  orange: { fill: '#ffd8a8', stroke: '#e8590c' },
  teal: { fill: '#99e9f2', stroke: '#0c8599' },
  gray: { fill: '#e9ecef', stroke: '#868e96' },
  white: { fill: '#ffffff', stroke: '#1e1e1e' },
  // Pale enough that a chip drawn inside keeps its own contrast: these exist for
  // `groups`, the labelled bands of an architecture diagram.
  tintBlue: { fill: '#e7f5ff', stroke: '#74c0fc' },
  tintOrange: { fill: '#fff4e6', stroke: '#ffa94d' },
  tintGreen: { fill: '#ebfbee', stroke: '#8ce99a' },
  tintViolet: { fill: '#f3f0ff', stroke: '#9775fa' },
  tintGray: { fill: '#f1f3f5', stroke: '#ced4da' },
}

/** Gap between two nodes of one rank, and between ranks. */
const SIBLING_GAP = 56
const RANK_GAP = 96
/** Ink used for edges, bare text, and labels: readable on both canvas themes. */
const inkOf = theme => (theme === 'dark' ? '#e9ecef' : '#1e1e1e')

/**
 * Rough size of a node from its label, with CJK characters counted wider.
 * @param label - node text, possibly multi-line.
 * @returns width and height in scene pixels.
 */
function measure(label) {
  const lines = String(label ?? '').split('\n')
  let longest = 0
  for (const line of lines) {
    let width = 0
    for (const character of line) {
      width += character.codePointAt(0) > 0x2e80 ? 17 : 9
    }
    longest = Math.max(longest, width)
  }
  return {
    width: Math.min(380, Math.max(150, Math.round(longest + 56))),
    height: Math.round(Math.max(64, 34 + lines.length * 26)),
  }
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
  if ((spec.groups ?? []).length > 0) return groupLayout(spec).boxes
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
 * Padding inside a band, the strip reserved for its label, and the space
 * between bands and between the chips inside one.
 */
const BAND_PAD = 24
const BAND_HEAD = 34
const BAND_GAP = 44
const BAND_GAP_X = 30
const BAND_GAP_Y = 22

/**
 * Lay out grouped bands.
 *
 * Each group is a labelled rectangle drawn behind its children: its chips are
 * placed on a grid inside it, the band is sized from them, and the bands stack
 * vertically. Chips carry the band in `groupIds`, so the editor moves a whole
 * band when any of it is dragged; an arrow may point at `group:<id>` and lands
 * on the band's edge.
 * @param spec - `{ nodes, groups }`.
 * @returns `{ boxes, bands }`, both keyed by id.
 */
function groupLayout(spec) {
  const nodes = spec.nodes ?? []
  const groups = spec.groups ?? []
  const byId = new Map(nodes.map(node => [node.id, node]))
  const boxes = new Map()
  const bands = new Map()
  const owned = new Set()
  let cursorY = 0
  // Bands in one diagram read as a stack, so they share the widest natural width
  // unless a caller pins one. Compute the chips and the natural band first, then
  // widen the band and centre its chips.
  const laidOut = []
  for (const group of groups) {
    const kids = (group.children ?? []).map(id => byId.get(id)).filter(node => node !== undefined)
    if (kids.length === 0) continue
    for (const kid of kids) owned.add(kid.id)
    const columns = Math.max(1, Math.min(group.columns ?? kids.length, 6))
    const sizes = kids.map(kid => sizeOf(kid))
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
    cursorY += bandHeight + BAND_GAP
  }
  const pinnedWidth = groups.map(group => group.width).find(width => typeof width === 'number' && Number.isFinite(width))
  const sharedWidth = pinnedWidth ?? laidOut.reduce((widest, entry) => Math.max(widest, entry.innerWidth), 0) + BAND_PAD * 2
  for (const entry of laidOut) {
    const band = bands.get(`group:${entry.group.id}`)
    const width = typeof entry.group.width === 'number' && Number.isFinite(entry.group.width)
      ? entry.group.width
      : sharedWidth
    band.width = width
    // Centre the chips inside the widened band.
    const slack = (width - (entry.innerWidth + BAND_PAD * 2)) / 2
    if (slack > 0) {
      for (const kid of entry.kids) {
        const box = boxes.get(kid.id)
        if (box !== undefined) box.x += slack
      }
    }
  }
  // Nodes the groups do not mention still belong on the canvas.
  let looseX = 0
  for (const node of nodes) {
    if (owned.has(node.id)) continue
    const size = sizeOf(node)
    boxes.set(node.id, { x: looseX, y: cursorY + BAND_HEAD, width: size.width, height: size.height })
    looseX += size.width + BAND_GAP_X
  }
  // An explicit position on a chip overrides its cell but does not resize its
  // band: the band is the frame the author asked for.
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
  for (const box of bands.values()) {
    // A band in the gutter would be clipped: start the whole diagram at 0,0.
    for (const inner of boxes.values()) {
      inner.x -= box.x
      inner.y -= box.y
    }
    for (const other of bands.values()) {
      other.x -= box.x
      other.y -= box.y
    }
    break
  }
  return { boxes, bands }
}

/**
 * Size a node: an explicit width/height wins, otherwise the label decides.
 * @param node - spec node.
 * @returns `{ width, height }`.
 */
function sizeOf(node) {
  const size = measure(node.label)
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
      const size = measure(node.label)
      const width = node.width ?? size.width
      const height = node.height ?? size.height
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
function skeletonsOf(spec, theme, offset, taken) {
  const grouped = (spec.groups ?? []).length > 0 ? groupLayout(spec) : null
  const boxes = grouped === null ? new Map(layoutNodes(spec)) : new Map(grouped.boxes)
  const bandBoxes = grouped === null ? new Map() : grouped.bands
  for (const [id, box] of bandBoxes) boxes.set(id, box)
  // Which band a chip belongs to, so every member can share one Excalidraw group.
  const ownerOf = new Map()
  for (const group of spec.groups ?? []) {
    for (const id of group.children ?? []) ownerOf.set(id, `group:${group.id}`)
  }
  const { ranks, back } = ranksOf(spec.nodes ?? [], spec.edges ?? [])
  const ink = inkOf(theme)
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
  for (const group of spec.groups ?? []) {
    const band = bandBoxes.get(`group:${group.id}`)
    if (band === undefined) continue
    const id = uniqueId(`group:${group.id}`)
    idMap.set(`group:${group.id}`, id)
    shapes.set(`group:${group.id}`, 'rect')
    const tint = PALETTE[group.color] ?? PALETTE.tintGray
    const groupId = `group:${group.id}`
    skeletons.push({
      id,
      type: 'rectangle',
      x: sceneCoord(`group:${group.id}`, 'x', band.x),
      y: sceneCoord(`group:${group.id}`, 'y', band.y),
      width: band.width,
      height: band.height,
      strokeColor: tint.stroke,
      backgroundColor: tint.fill,
      fillStyle: 'solid',
      strokeWidth: 2,
      strokeStyle: 'solid',
      roughness: spec.style === 'clean' ? 0 : 1,
      groupIds: [groupId],
      boundElements: [],
      roundness: { type: 3 },
    })
    if (group.label !== undefined && group.label !== '') {
      skeletons.push({
        id: uniqueId(`${groupId}:label`),
        type: 'text',
        x: sceneCoord(`group:${group.id}`, 'x', band.x) + 16,
        y: sceneCoord(`group:${group.id}`, 'y', band.y) + 10,
        strokeColor: ink,
        text: group.label,
        fontSize: 15,
        fontFamily: 2,
        textAlign: 'left',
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
    const accent = PALETTE[node.color] ?? (ownerOf.has(node.id) ? PALETTE.white : PALETTE.gray)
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
      // 'clean' is the modern idiom: crisp edges. Anything else keeps the
      // hand-drawn wobble, which is the default a panel user already knows.
      roughness: spec.style === 'clean' ? 0 : 1,
      opacity: 100,
    }
    const fontFamily = spec.style === 'handdrawn' ? 1 : 2
    const fontSize = node.fontSize ?? 20
    if (shape === 'text') {
      skeletons.push({ ...base, type: 'text', text: node.label, fontSize, fontFamily, strokeColor: ink })
      continue
    }
    const type = shape === 'ellipse' ? 'ellipse' : shape === 'diamond' ? 'diamond' : 'rectangle'
    skeletons.push({
      ...base,
      type,
      width: box.width,
      height: box.height,
      ...(shape === 'round' ? { roundness: { type: 3 } } : {}),
      label: { text: node.label, strokeColor: '#1e1e1e', fontSize, fontFamily },
    })
  }
  // A back edge runs outside everything, not merely outside its own endpoints.
  let contentMinX = Number.POSITIVE_INFINITY
  let contentMinY = Number.POSITIVE_INFINITY
  let contentMaxX = 0
  let contentMaxY = 0
  for (const box of boxes.values()) {
    contentMinX = Math.min(contentMinX, box.x + offset.x)
    contentMinY = Math.min(contentMinY, box.y + offset.y)
    contentMaxX = Math.max(contentMaxX, box.x + box.width + offset.x)
    contentMaxY = Math.max(contentMaxY, box.y + box.height + offset.y)
  }
  const sceneBoxes = new Map([...boxes.entries()].filter(([id]) => !String(id).startsWith('group:')).map(([id, box]) => [id, {
    x: box.x + offset.x,
    y: box.y + offset.y,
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
    const skeleton = {
      id: uniqueId(`edge:${edge.from}->${edge.to}`),
      type: 'arrow',
      x: startBox?.x ?? offset.x,
      y: startBox?.y ?? offset.y,
      strokeColor: ink,
      strokeWidth: 2,
      strokeStyle: edge.dashed === true ? 'dashed' : 'solid',
      roughness: spec.style === 'clean' ? 0 : 1,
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
        const from = boundaryPoint(startBox, endCentre, shapes.get(targetOf(edge.from)))
        const to = boundaryPoint(endBox, startCentre, shapes.get(targetOf(edge.to)))
        skeleton.x = from.x
        skeleton.y = from.y
        skeleton.points = [[0, 0], [to.x - from.x, to.y - from.y]]
      }
    }
    if (edge.label) skeleton.label = { text: edge.label, strokeColor: ink, fontSize: 16, fontFamily: 2 }
    skeletons.push(skeleton)
  }
  return skeletons
}

/**
 * Convert skeletons and repair bindings, keeping supplied ids.
 * @param skeletons - Excalidraw skeletons.
 * @returns live elements.
 */
function materialize(skeletons) {
  if (skeletons.length === 0) return []
  const converted = convertToExcalidrawElements(skeletons, { regenerateIds: false })
  return restoreElements(converted, null, { repairBindings: true, refreshDimensions: true })
}

/**
 * Build a whole canvas from a spec.
 * @param spec - `{ nodes, edges, direction, title }`.
 * @param theme - canvas theme.
 * @returns the new element list.
 */
export function buildDiagram(spec, theme) {
  const skeletons = skeletonsOf({ ...spec, direction: spec.direction ?? 'TB' }, theme, { x: 0, y: 0 }, new Set())
  const styled = spec.title
    ? [{
      id: `title:${Date.now()}`,
      type: 'text',
      text: spec.title,
      x: 0,
      y: -72,
      fontSize: 28,
      fontFamily: spec.style === 'handdrawn' ? 1 : 2,
      roughness: spec.style === 'clean' ? 0 : 1,
      ...(spec.animate === undefined || spec.animate === false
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
        }),
      strokeColor: inkOf(theme),
    }, ...skeletons]
    : skeletons
  return materialize(styled)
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
  const skeletons = skeletonsOf(spec, theme, offset, taken)
  if (skeletons.length === 0) return elements
  return restoreElements([...elements, ...materialize(skeletons)], null, { repairBindings: true, refreshDimensions: true })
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
        strokeColor: '#1e1e1e',
        fontSize: edit.fontSize ?? existingLabel?.fontSize ?? 20,
        fontFamily: existingLabel?.fontFamily ?? 2,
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
    extra.push(...materialize(skeletonsOf(
      { nodes: addedNodes, edges: localEdges, direction: 'TB', style: op.style },
      theme,
      offset,
      taken,
    )))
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
  const ink = inkOf(theme)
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
    const skeleton = {
      id,
      type: 'arrow',
      x: from.x,
      y: from.y,
      strokeColor: ink,
      strokeWidth: 2,
      strokeStyle: edge.dashed === true ? 'dashed' : 'solid',
      roughness: byId.get(edge.from)?.roughness ?? 1,
      start: { id: edge.from },
      end: { id: edge.to },
      startArrowhead: edge.arrow === 'both' ? 'arrow' : null,
      endArrowhead: edge.arrow === 'none' ? null : 'arrow',
      points: [[0, 0], [to.x - from.x, to.y - from.y]],
    }
    if (edge.label !== undefined) skeleton.label = { text: edge.label, strokeColor: ink, fontSize: 16, fontFamily: 2 }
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
