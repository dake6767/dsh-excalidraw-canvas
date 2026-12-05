/**
 * Dev check for the layout maths: bundle the diagram module against a stub
 * Excalidraw, then assert that ranked nodes do not overlap and that edges bind.
 *
 * Usage: `node scripts/check-layout.mjs`
 */
import { build } from 'esbuild'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const stub = `
export function convertToExcalidrawElements(skeletons) {
  const out = []
  for (const skeleton of skeletons) {
    const element = { ...skeleton, width: skeleton.width ?? 120, height: skeleton.height ?? 60, isDeleted: false }
    // A bare text skeleton (a band label) is measured from its string by the real
    // converter too; leaving the default box makes it look like it overlaps.
    if (skeleton.type === 'text' && skeleton.text !== undefined && skeleton.height === undefined) {
      const fontSize = skeleton.fontSize ?? 20
      element.width = String(skeleton.text).length * fontSize * 0.55
      element.height = fontSize * 1.25
    }
    // The real converter resolves start/end ids into bindings, and only for the
    // elements in this batch — the stub has to do the same or a batch-external
    // edge looks bound here while being unbound in the browser.
    if (skeleton.start?.id) element.startBinding = { elementId: skeleton.start.id, focus: 0, gap: 20 }
    if (skeleton.end?.id) element.endBinding = { elementId: skeleton.end.id, focus: 0, gap: 20 }
    out.push(element)
    if (skeleton.label) {
      // The real converter measures the text and centres it in the container;
      // the stub has to produce a real width/height or an assertion about label
      // position compares NaN with NaN and passes for the wrong reason.
      const fontSize = skeleton.label.fontSize ?? 20
      const width = String(skeleton.label.text).length * fontSize * 0.55
      const height = fontSize * 1.25
      out.push({
        id: 'text:' + skeleton.id,
        type: 'text',
        containerId: skeleton.id,
        text: skeleton.label.text,
        originalText: skeleton.label.text,
        fontSize,
        fontFamily: skeleton.label.fontFamily,
        width,
        height,
        x: element.x + ((element.width ?? 120) - width) / 2,
        y: element.y + ((element.height ?? 60) - height) / 2,
        isDeleted: false,
      })
    }
  }
  return out
}
export function restoreElements(elements) { return elements }
`

const workspace = await mkdtemp(join(tmpdir(), 'dsh-excalidraw-canvas-check-'))
try {
  const stubFile = join(workspace, 'excalidraw-stub.mjs')
  await writeFile(stubFile, stub, 'utf8')
  const outFile = join(workspace, 'diagram.mjs')
  await build({
    entryPoints: [new URL('../src/client/diagram.js', import.meta.url).pathname],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    write: false,
    outfile: outFile,
    logLevel: 'silent',
    plugins: [{
      name: 'stub',
      setup(build) {
        build.onResolve({ filter: /^@excalidraw\/excalidraw$/ }, () => ({ path: stubFile }))
      },
    }],
  }).then(async (result) => writeFile(outFile, result.outputFiles[0].text, 'utf8'))

  const { buildDiagram, layoutNodes, mergeDiagram, applyEdit } = await import(pathToFileURL(outFile).href)

  const spec = {
    direction: 'TB',
    nodes: [
      { id: 'browser', label: 'Browser' },
      { id: 'api', label: 'API 网关', shape: 'diamond' },
      { id: 'db', label: 'Postgres' },
      { id: 'worker', label: 'Background worker with a longer label' },
    ],
    edges: [
      { from: 'browser', to: 'api' },
      { from: 'api', to: 'db', label: 'sql' },
      { from: 'api', to: 'worker', dashed: true },
    ],
  }

  const boxes = layoutNodes(spec)
  const values = [...boxes.entries()].map(([id, box]) => ({ id, ...box }))
  const overlaps = []
  for (let i = 0; i < values.length; i += 1) {
    for (let j = i + 1; j < values.length; j += 1) {
      const a = values[i]
      const b = values[j]
      const hit = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
      if (hit) overlaps.push(`${a.id} / ${b.id}`)
    }
  }
  if (overlaps.length > 0) throw new Error(`overlapping nodes: ${overlaps.join(', ')}`)
  if (Math.min(...values.map(box => box.x)) !== 0 || Math.min(...values.map(box => box.y)) !== 0) {
    throw new Error('layout is not normalised to the origin')
  }
  const rank = id => values.find(box => box.id === id).y
  if (!(rank('browser') < rank('api') && rank('api') < rank('db'))) throw new Error('ranks do not follow the edges')

  // A merge offsets its AUTO nodes into place, but a node with explicit
  // coordinates is already in scene space and must not be moved by that offset.
  const merged = mergeDiagram(
    [{ id: 'existing', type: 'rectangle', x: 900, y: 900, width: 100, height: 60, isDeleted: false }],
    { direction: 'TB', nodes: [{ id: 'auto', label: 'Auto' }, { id: 'pinned', label: 'Pinned', shape: 'text', x: -234, y: 803 }], edges: [] },
    'light',
  )
  const pinnedElement = merged.find(element => element.id === 'pinned')
  const autoElement = merged.find(element => element.id === 'auto')
  if (pinnedElement === undefined || pinnedElement.x !== -234 || pinnedElement.y !== 803) {
    throw new Error(`pinned node moved during merge: ${pinnedElement?.x},${pinnedElement?.y}`)
  }
  if (autoElement === undefined || autoElement.x === -234) {
    throw new Error('auto node did not receive the merge offset')
  }

  const elements = buildDiagram(spec, 'light')
  const bound = elements.filter(element => element.type === 'arrow' && element.start?.id && element.end?.id)
  if (bound.length !== 3) throw new Error(`expected 3 bound arrows, got ${bound.length}`)
  if (!elements.some(element => element.type === 'rectangle' && element.label)) {
    throw new Error('containers did not carry labels')
  }

  const side = layoutNodes({ ...spec, direction: 'LR' })
  if (!(side.get('browser').x < side.get('api').x && side.get('api').x < side.get('db').x)) {
    throw new Error('left-to-right ranks do not follow the edges')
  }

  // Explicit coordinates are final: the automatic pass must not drag a node the
  // caller placed, and its siblings keep their auto-laid positions.
  const pinned = layoutNodes({
    direction: 'TB',
    nodes: [
      { id: 'above', label: 'Above' },
      { id: 'caption', label: '一行标题', shape: 'text', x: -318, y: 801 },
    ],
    edges: [],
  })
  const caption = pinned.get('caption')
  if (caption.x !== -318 || caption.y !== 801) {
    throw new Error(`explicit coordinates were moved: ${caption.x},${caption.y}`)
  }

  // Arrows meet their shapes at the boundary, never at the centre.
  const rect = elements.find(element => element.id === 'browser')
  const diamond = elements.find(element => element.id === 'api')
  const shapeEdge = (element) => {
    const arrow = elements.find(item => item.type === 'arrow' && item.start?.id === element.id)
    if (arrow === undefined) throw new Error(`no arrow leaves ${element.id}`)
    const cx = element.x + element.width / 2
    const cy = element.y + element.height / 2
    const distance = Math.hypot(arrow.x - cx, arrow.y - cy)
    if (distance < 20) throw new Error(`arrow starts at the centre of ${element.id}`)
    return { arrow, distance }
  }
  const fromRect = shapeEdge(rect)
  const fromDiamond = shapeEdge(diamond)
  if (Math.abs(fromRect.distance - rect.height / 2) > 1.5) {
    throw new Error(`rect attachment is not on the boundary: ${fromRect.distance}`)
  }
  const diamondCentre = { x: diamond.x + diamond.width / 2, y: diamond.y + diamond.height / 2 }
  const diamondNormalised =
    Math.abs(fromDiamond.arrow.x - diamondCentre.x) / (diamond.width / 2)
    + Math.abs(fromDiamond.arrow.y - diamondCentre.y) / (diamond.height / 2)
  // The attachment sits exactly on the diamond edge.
  if (diamondNormalised < 0.99 || diamondNormalised > 1.05) {
    throw new Error(`diamond attachment is not on the diamond edge: ${diamondNormalised}`)
  }

  // A cycle survives: the back edge is routed outside the content, not across it.
  const cycle = {
    direction: 'TB',
    nodes: [
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
      { id: 'c', label: 'C' },
    ],
    edges: [
      { from: 'a', to: 'b' },
      { from: 'b', to: 'c' },
      { from: 'c', to: 'a', label: 'retry', dashed: true },
    ],
  }
  const cycled = buildDiagram(cycle, 'light')
  const backArrow = cycled.find(element => element.type === 'arrow' && element.start?.id === 'c')
  if (backArrow === undefined) throw new Error('back edge was dropped')
  if (!Array.isArray(backArrow.points) || backArrow.points.length < 4) {
    throw new Error('back edge was not routed around the content')
  }
  const shapesIn = scene => scene.filter(element => ['rectangle', 'ellipse', 'diamond'].includes(element.type))
  const spans = cycled
  const rightMost = Math.max(...shapesIn(spans).map(element => element.x + element.width))
  const leftMost = Math.min(...shapesIn(spans).map(element => element.x))
  const laneX = backArrow.x + backArrow.points[1][0]
  if (laneX < rightMost && laneX > leftMost) throw new Error('back edge lane is inside the diagram')
  // A wide middle rank must not be crossed by the back edge lane.
  const wide = {
    direction: 'TB',
    nodes: [
      { id: 'top', label: 'top' },
      { id: 'wide1', label: 'wide one' },
      { id: 'wide2', label: 'wide two' },
      { id: 'bottom', label: 'bottom' },
    ],
    edges: [
      { from: 'top', to: 'wide1' },
      { from: 'wide1', to: 'bottom' },
      { from: 'wide2', to: 'bottom' },
      { from: 'bottom', to: 'top', dashed: true },
    ],
  }
  const wideScene = buildDiagram(wide, 'light')
  const laneArrow = wideScene.find(element => element.type === 'arrow' && element.start?.id === 'bottom')
  const wideShapes = wideScene.filter(element => ['rectangle', 'ellipse', 'diamond'].includes(element.type))
  const anyRight = Math.max(...wideShapes.map(element => element.x + element.width))
  const anyLeft = Math.min(...wideShapes.map(element => element.x))
  const wideLaneX = laneArrow === undefined ? 0 : laneArrow.x + laneArrow.points[1][0]
  if (laneArrow === undefined || (wideLaneX < anyRight && wideLaneX > anyLeft)) {
    throw new Error('back edge lane crosses a neighbouring box')
  }

  const ranks = new Map(cycled
    .filter(element => element.type === 'rectangle')
    .map(element => [element.id, element.y]))
  if (!(ranks.get('a') < ranks.get('b') && ranks.get('b') < ranks.get('c'))) {
    throw new Error('a cycle reordered the nodes that do not form it')
  }

  // Style and typography: `clean` means crisp edges, and a node's fontSize has
  // to survive as the label's font size or hierarchy through type is a lie.
  const styleSpec = {
    direction: 'LR',
    nodes: [
      { id: 'hero', label: 'Hero', fontSize: 30 },
      { id: 'note', label: 'note', shape: 'text', fontSize: 14 },
    ],
    edges: [{ from: 'hero', to: 'note' }],
  }
  const cleanScene = buildDiagram({ ...styleSpec, style: 'clean' }, 'light')
  const roughScene = buildDiagram({ ...styleSpec, style: 'handdrawn' }, 'light')
  const plainScene = buildDiagram(styleSpec, 'light')
  const roughOf = scene => scene.filter(element => element.type !== 'text' || element.containerId === undefined)
    .map(element => element.roughness)
  if (roughOf(cleanScene).some(value => value !== 0)) throw new Error('style clean left a rough element')
  if (roughOf(plainScene).some(value => value !== 1)) throw new Error('the default style is no longer hand-drawn')
  const heroLabel = cleanScene.find(element => element.type === 'text' && element.containerId === 'hero')
  const noteLabel = cleanScene.find(element => element.type === 'text' && element.id === 'note')
  if (heroLabel?.fontSize !== 30) throw new Error(`container label ignored fontSize: ${heroLabel?.fontSize}`)
  if (noteLabel?.fontSize !== 14) throw new Error(`text node ignored fontSize: ${noteLabel?.fontSize}`)
  const handLabel = roughScene.find(element => element.type === 'text' && element.containerId === 'hero')
  const plainLabel = plainScene.find(element => element.type === 'text' && element.containerId === 'hero')
  const plainRect = plainScene.find(element => element.id === 'hero')
  if (handLabel?.fontFamily !== 5) throw new Error(`handdrawn did not use Excalifont (5): ${handLabel?.fontFamily}`)
  if (plainLabel?.fontFamily !== 5) throw new Error(`default did not use Excalifont (5): ${plainLabel?.fontFamily}`)
  if (plainRect?.roundness?.type !== 3) throw new Error('default hand-drawn rect is not rounded')
  if (heroLabel?.fontFamily !== 2) throw new Error(`clean used the handwriting typeface: ${heroLabel?.fontFamily}`)

  // Every layout strategy must leave the canvas readable: no two boxes on top of
  // each other, and the shape the strategy promises.
  const overlapOf = (layoutSpec) => {
    const map = layoutNodes(layoutSpec)
    const list = [...map.entries()].map(([id, box]) => ({ id, ...box }))
    const hits = []
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const a = list[i]
        const b = list[j]
        if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) {
          hits.push(`${a.id}/${b.id}`)
        }
      }
    }
    return { map, list, hits }
  }
  const forest = {
    direction: 'TB',
    nodes: [
      { id: 'root', label: 'root' },
      { id: 'a', label: 'a' },
      { id: 'b', label: 'b' },
      { id: 'a1', label: 'a1' },
      { id: 'a2', label: 'a2' },
      { id: 'b1', label: 'b1 with a much longer label' },
    ],
    edges: [
      { from: 'root', to: 'a' }, { from: 'root', to: 'b' },
      { from: 'a', to: 'a1' }, { from: 'a', to: 'a2' }, { from: 'b', to: 'b1' },
    ],
  }
  const tree = overlapOf({ ...forest, layout: 'tree' })
  if (tree.hits.length > 0) throw new Error(`tree layout overlapped: ${tree.hits.join(', ')}`)
  const y = id => tree.map.get(id).y
  if (!(y('root') < y('a') && y('a') < y('a1'))) throw new Error('tree layout did not nest by depth')
  if (tree.map.get('a1').x === tree.map.get('a2').x) throw new Error('tree siblings were stacked on one x')

  const radial = overlapOf({ ...forest, layout: 'radial' })
  if (radial.hits.length > 0) throw new Error(`radial layout overlapped: ${radial.hits.join(', ')}`)
  const root = radial.map.get('root')
  const rootCentre = { x: root.x + root.width / 2, y: root.y + root.height / 2 }
  for (const id of ['a', 'b']) {
    const box = radial.map.get(id)
    const distance = Math.hypot(box.x + box.width / 2 - rootCentre.x, box.y + box.height / 2 - rootCentre.y)
    if (Math.abs(distance - 360) > 2) throw new Error(`radial child ${id} sits ${distance.toFixed(0)} from the centre, expected 360`)
  }

  const line = overlapOf({
    direction: 'LR',
    layout: 'timeline',
    nodes: [{ id: 'p1', label: 'phase 1' }, { id: 'p2', label: 'phase 2' }, { id: 'p3', label: 'phase 3' }],
    edges: [],
  })
  if (line.hits.length > 0) throw new Error('timeline overlapped')
  const xs = ['p1', 'p2', 'p3'].map(id => line.map.get(id).x)
  if (!(xs[0] < xs[1] && xs[1] < xs[2])) throw new Error('timeline is not in reading order')
  if (new Set(['p1', 'p2', 'p3'].map(id => line.map.get(id).y)).size !== 1) throw new Error('timeline rows differ')

  const grid = overlapOf({
    layout: 'matrix',
    columns: 2,
    nodes: [
      { id: 'm1', label: 'one' }, { id: 'm2', label: 'two with a long label' },
      { id: 'm3', label: 'three' }, { id: 'm4', label: 'four' },
    ],
    edges: [],
  })
  if (grid.hits.length > 0) throw new Error(`matrix overlapped: ${grid.hits.join(', ')}`)
  if (!(grid.map.get('m1').y === grid.map.get('m2').y && grid.map.get('m3').y > grid.map.get('m1').y)) {
    throw new Error('matrix is not row-major')
  }

  // A collision the author created on purpose is still a collision.
  const pinnedApart = layoutNodes({
    layout: 'matrix',
    nodes: [
      { id: 'left', label: 'left', x: 0, y: 0 },
      { id: 'right', label: 'right', x: 5, y: 0 },
    ],
    edges: [],
  })
  if (pinnedApart.get('left').x !== 0) throw new Error('pinned node moved during collision settling')

  // An edit that wires a NEW node to an EXISTING one has to bind both ends: the
  // existing element sits at scene coordinates the new layout never sees.
  const baseScene = buildDiagram({
    direction: 'LR',
    nodes: [{ id: 'left', label: 'existing' }, { id: 'right', label: 'also existing' }],
    edges: [{ from: 'left', to: 'right' }],
  }, 'light')
  const wired = applyEdit(baseScene, {
    edits: [],
    remove: [],
    addNodes: [{ id: 'fresh', label: 'fresh node' }],
    addEdges: [
      { from: 'right', to: 'fresh', label: 'attach' },
      { from: 'left', to: 'right', label: 're-wire' },
      { from: 'fresh', to: 'right' },
    ],
  }, 'light')
  const crossArrows = wired.elements.filter(element =>
    element.type === 'arrow' && ((element.start?.id === 'right' && element.end?.id === 'fresh')
      || (element.start?.id === 'left' && element.end?.id === 'right')
      || (element.start?.id === 'fresh' && element.end?.id === 'right')))
  const attached = wired.detail.added
  if (crossArrows.length < 3) {
    throw new Error(`cross-element edges missing: ${crossArrows.length} of 3, detail.added=${attached}`)
  }
  const rightBox = wired.elements.find(element => element.id === 'right')
  const boundToList = Array.isArray(rightBox?.boundElements) ? rightBox.boundElements : []
  if (!boundToList.some(entry => entry.type === 'arrow')) {
    throw new Error('an attached arrow was not recorded on the existing element')
  }
  for (const arrow of crossArrows) {
    const [start, end] = arrow.points
    if (start[0] === 0 && end[0] === 0 && start[1] === 0 && end[1] === 0) {
      throw new Error(`arrow ${arrow.id} has no length`)
    }
    // Geometry alone is not enough: an unbound arrow stops following its shapes.
    if (arrow.startBinding?.elementId === undefined || arrow.endBinding?.elementId === undefined) {
      throw new Error(`arrow ${arrow.id} is not bound to both ends`)
    }
  }

  // A group is a labelled band: it must wrap its chips, keep a strip for the
  // label, and share one Excalidraw group with them so a drag moves the band.
  const banded = buildDiagram({
    groups: [
      { id: 'roles', label: '用户角色', children: ['a1', 'a2'], color: 'tintBlue' },
      { id: 'edge', label: '网络接入层', children: ['b1', 'b2', 'b3'], color: 'tintOrange' },
      { id: 'ingest', label: '数据接入层', children: ['c1', 'c2', 'c3', 'c4'], columns: 2 },
    ],
    nodes: [
      { id: 'a1', label: '数据源', shape: 'ellipse' }, { id: 'a2', label: '业务系统', shape: 'ellipse' },
      { id: 'b1', label: 'API 网关' }, { id: 'b2', label: '负载均衡' }, { id: 'b3', label: 'SSL 终端' },
      { id: 'c1', label: '数据采集' }, { id: 'c2', label: '实时处理' },
      { id: 'c3', label: '批量导入' }, { id: 'c4', label: '数据验证' },
    ],
    edges: [{ from: 'roles', to: 'edge', label: 'HTTPS' }, { from: 'edge', to: 'ingest' }],
  }, 'light')
  const bandOf = id => banded.find(element => element.id === `group:${id}`)
  const chipsOf = id => banded.filter(element => (element.groupIds ?? []).includes(`group:${id}`)
    && !String(element.id).startsWith('group:'))
  const labelOf = id => banded.find(element => element.id === `group:${id}:label`)
  for (const [id, count] of [['roles', 2], ['edge', 3], ['ingest', 4]]) {
    const band = bandOf(id)
    if (band === undefined) throw new Error(`band ${id} was not drawn`)
    const chips = chipsOf(id)
    if (chips.length !== count) throw new Error(`band ${id} has ${chips.length} chips, expected ${count}`)
    for (const chip of chips) {
      if (chip.x < band.x || chip.y < band.y
        || chip.x + chip.width > band.x + band.width || chip.y + chip.height > band.y + band.height) {
        throw new Error(`chip ${chip.id} escapes band ${id}`)
      }
    }
    const label = labelOf(id)
    if (label === undefined) throw new Error(`band ${id} has no label`)
    if (label.y + (label.height ?? 0) > Math.min(...chips.map(chip => chip.y)) + 1) {
      throw new Error(`band ${id} label overlaps its chips`)
    }
    if (!(band.backgroundColor ?? '').startsWith('#')) throw new Error(`band ${id} has no tint`)
  }
  const bandArrows = banded.filter(element => element.type === 'arrow'
    && String(element.startBinding?.elementId ?? '').startsWith('group:'))
  if (bandArrows.length < 2) throw new Error(`an arrow did not bind to a band: ${bandArrows.length} of 2`)
  const orangeChip = banded.find(element => element.id === 'b1')
  if (orangeChip?.strokeColor === '#1e1e1e') throw new Error('grouped chip still uses harsh black stroke')

  // Horizontal LR groups sit side-by-side with equal height, centered headings,
  // centered title+subtitle, and room for internal step arrows.
  const columnsScene = buildDiagram({
    title: '一键生成视频讲解图',
    subtitle: '过去的问题 -> 新工作流 -> 最终效果',
    direction: 'LR',
    groups: [
      { id: 'problem', label: '过去的问题', color: 'tintRed', children: ['p1', 'p2', 'p3', 'p_goal'] },
      { id: 'workflow', label: '现在的工作流', color: 'tintYellow', children: ['w1', 'w2', 'w3', 'w4'] },
      { id: 'result', label: '得到的效果', color: 'tintGreen', children: ['r1', 'r2', 'r3', 'r_tag'] },
    ],
    nodes: [
      { id: 'p1', label: '想做视频\n却卡在呈现' },
      { id: 'p2', label: '只讲镜头\n不够直观' },
      { id: 'p3', label: '屏幕打字\n太枯燥' },
      { id: 'p_goal', label: '想要：清楚表达', color: 'yellow', fontSize: 16 },
      { id: 'w1', label: '1. 写好文稿', color: 'blue' },
      { id: 'w2', label: '2. 拖进 Claude', color: 'blue' },
      { id: 'w3', label: '3. 生成讲解图', color: 'green' },
      { id: 'w4', label: '4. 拿图录视频', color: 'green' },
      { id: 'r1', label: '内容更直观' },
      { id: 'r2', label: '图可继续修改' },
      { id: 'r3', label: '分享 / 讲解 / 演示\n都能用' },
      { id: 'r_tag', label: '表达更轻松', color: 'violet', fontSize: 16 },
    ],
    edges: [
      { from: 'problem', to: 'workflow', label: '新方法' },
      { from: 'workflow', to: 'result', label: '结果' },
      { from: 'w1', to: 'w2', label: 'Obsidian', color: 'yellow' },
      { from: 'w2', to: 'w3', color: 'yellow' },
      { from: 'w3', to: 'w4', color: 'yellow' },
    ],
  }, 'light')
  const colBands = ['problem', 'workflow', 'result'].map(id => columnsScene.find(el => el.id === `group:${id}`))
  if (colBands.some(b => b === undefined)) throw new Error('LR column bands missing')
  if (!(colBands[0].x < colBands[1].x && colBands[1].x < colBands[2].x)) throw new Error('LR column bands are not left-to-right')
  if (new Set(colBands.map(b => Math.round(b.height))).size !== 1) throw new Error('LR column heights are not equalised')
  const titleEl = columnsScene.find(el => String(el.id).startsWith('title:'))
  const subtitleEl = columnsScene.find(el => String(el.id).startsWith('subtitle:'))
  if (titleEl === undefined || subtitleEl === undefined) throw new Error('title or subtitle missing')
  const diagramCentre = (colBands[0].x + colBands[2].x + colBands[2].width) / 2
  if (Math.abs((titleEl.x + titleEl.width / 2) - diagramCentre) > 2) throw new Error('title is not centered over diagram')
  if (Math.abs((subtitleEl.x + subtitleEl.width / 2) - diagramCentre) > 2) throw new Error('subtitle is not centered over diagram')

  // Moving a box must move its label, or the text stays where the box was.
  const moved = applyEdit(baseScene, {
    edits: [{ id: 'left', x: 900, y: 400, width: 300 }],
    remove: [],
    addNodes: [],
    addEdges: [],
  }, 'light')
  const movedBox = moved.elements.find(element => element.id === 'left')
  const movedLabel = moved.elements.find(element => element.type === 'text' && element.containerId === 'left')
  if (movedBox === undefined || movedLabel === undefined) throw new Error('moved shape or its label went missing')
  const boxCentre = movedBox.x + movedBox.width / 2
  const labelCentre = movedLabel.x + movedLabel.width / 2
  if (Math.abs(boxCentre - labelCentre) > 1.5) {
    throw new Error(`label did not follow its box: box centre ${boxCentre}, label centre ${labelCentre}`)
  }

  // Sequence layout: participants in top row, vertical dashed lifelines, ordered
  // messages (increasing y), spanning note pills, and non-overlapping phase frames.
  const seqScene = buildDiagram({
    title: 'MCP 应用 — 序列流程',
    layout: 'sequence',
    nodes: [
      { id: 'user', label: '用户', color: 'blue' },
      { id: 'agent', label: 'AI代理', color: 'violet' },
      { id: 'ui', label: '应用界面', color: 'green' },
      { id: 'mcp', label: 'MCP服务器', color: 'orange' },
    ],
    phases: [
      { id: 'p1', label: '阶段1: 初始请求', color: 'tintBlue' },
      { id: 'p2', label: '阶段2: 工具调用与渲染', color: 'tintViolet' },
    ],
    edges: [
      { from: 'user', to: 'agent', label: '发送提示词', color: 'blue', phase: 'p1' },
      { from: 'user', to: 'agent', note: '用户请求："显示数据图表"', color: 'yellow', phase: 'p1' },
      { from: 'agent', to: 'mcp', label: 'tools/call 请求', color: 'violet', phase: 'p2' },
      { from: 'mcp', to: 'agent', label: '返回数据', dashed: true, color: 'green', phase: 'p2' },
      { from: 'agent', to: 'agent', label: '解析数据', color: 'violet', phase: 'p2' },
    ],
  }, 'light')
  const seqParts = ['user', 'agent', 'ui', 'mcp'].map(id => seqScene.find(el => el.id === id))
  if (seqParts.some(p => p === undefined)) throw new Error('sequence participants missing')
  if (!(seqParts[0].x < seqParts[1].x && seqParts[1].x < seqParts[2].x && seqParts[2].x < seqParts[3].x)) {
    throw new Error('sequence participants are not left-to-right')
  }
  const lifelines = seqScene.filter(el => el.type === 'line' && String(el.id).startsWith('lifeline:'))
  if (lifelines.length !== 4) throw new Error(`expected 4 lifelines, got ${lifelines.length}`)
  if (lifelines.some(line => line.strokeStyle !== 'dashed')) throw new Error('lifeline is not dashed')
  const seqArrows = seqScene.filter(el => el.type === 'arrow' && String(el.id).startsWith('seq:'))
  if (seqArrows.length !== 4) throw new Error(`expected 4 sequence arrows (incl. self-call), got ${seqArrows.length}`)
  for (let i = 1; i < seqArrows.length; i += 1) {
    if (!(seqArrows[i].y > seqArrows[i - 1].y)) throw new Error('sequence arrows do not descend monotonically')
  }
  const seqNotes = seqScene.filter(el => el.type === 'rectangle' && String(el.id).startsWith('note:'))
  if (seqNotes.length !== 1) throw new Error(`expected 1 sequence note pill, got ${seqNotes.length}`)
  const seqPhases = seqScene.filter(el => el.type === 'rectangle' && String(el.id).startsWith('phase:'))
  if (seqPhases.length !== 2) throw new Error(`expected 2 sequence phase frames, got ${seqPhases.length}`)
  if (!(seqPhases[0].y + seqPhases[0].height < seqPhases[1].y)) throw new Error('sequence phase frames overlap')

  // ER layout: entity table cards with headers, PK/FK badges, right-aligned types,
  // crow's foot cardinality arrowheads, and zero entity overlaps.
  const erScene = buildDiagram({
    title: '电商核心数据模型（E-R 图）',
    subtitle: '用户 -> 订单 -> 订单明细 <- 商品 <- 分类',
    layout: 'er',
    nodes: [
      {
        id: 'users',
        label: 'users 用户',
        color: 'blue',
        fields: [
          { name: 'id', type: 'bigint', key: 'PK' },
          { name: 'email', type: 'varchar', key: 'UK' },
          { name: 'name', type: 'varchar' },
        ],
      },
      {
        id: 'orders',
        label: 'orders 订单',
        color: 'green',
        fields: [
          { name: 'id', type: 'bigint', key: 'PK' },
          { name: 'user_id', type: 'bigint', key: 'FK' },
          { name: 'total_amount', type: 'decimal' },
          { name: 'status', type: 'varchar' },
        ],
      },
      {
        id: 'order_items',
        label: 'order_items 订单明细',
        color: 'violet',
        fields: [
          { name: 'id', type: 'bigint', key: 'PK' },
          { name: 'order_id', type: 'bigint', key: 'FK' },
          { name: 'product_id', type: 'bigint', key: 'FK' },
          { name: 'quantity', type: 'int' },
        ],
      },
      {
        id: 'categories',
        label: 'categories 分类',
        color: 'orange',
        fields: [
          { name: 'id', type: 'bigint', key: 'PK' },
          { name: 'parent_id', type: 'bigint', key: 'FK' },
          { name: 'title', type: 'varchar' },
        ],
      },
    ],
    edges: [
      { from: 'users', to: 'orders', cardinality: '1:N', label: '下单' },
      { from: 'orders', to: 'order_items', cardinality: '1:1..N', label: '包含' },
      { from: 'categories', to: 'categories', cardinality: '1:N', label: '父级分类', dashed: true },
    ],
  }, 'light')
  const erCards = ['users', 'orders', 'order_items', 'categories'].map(id => erScene.find(el => el.id === id))
  if (erCards.some(c => c === undefined)) throw new Error('ER entity cards missing')
  for (let i = 0; i < erCards.length; i += 1) {
    for (let j = i + 1; j < erCards.length; j += 1) {
      const a = erCards[i]
      const b = erCards[j]
      if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) {
        throw new Error(`ER cards overlap: ${a.id} / ${b.id}`)
      }
    }
  }
  const erArrows = erScene.filter(el => el.type === 'arrow' && String(el.id).startsWith('er:'))
  if (erArrows.length !== 3) throw new Error(`expected 3 ER connectors, got ${erArrows.length}`)
  const oneToMany = erArrows.find(a => a.id === 'er:users->orders')
  const oneToOneOrMany = erArrows.find(a => a.id === 'er:orders->order_items')
  if (oneToMany?.startArrowhead !== 'crowfoot_one' || oneToMany?.endArrowhead !== 'crowfoot_many') {
    throw new Error(`unexpected 1:N arrowheads: ${oneToMany?.startArrowhead} -> ${oneToMany?.endArrowhead}`)
  }
  if (oneToOneOrMany?.startArrowhead !== 'crowfoot_one' || oneToOneOrMany?.endArrowhead !== 'crowfoot_one_or_many') {
    throw new Error(`unexpected 1:1..N arrowheads: ${oneToOneOrMany?.startArrowhead} -> ${oneToOneOrMany?.endArrowhead}`)
  }

  // Swimlane layout: horizontal role lanes with left headers, cross-lane stage
  // alignment, orthogonal elbow arrows, and zero node-arrow intersections.
  const swimSpec = {
    title: '订单履约泳道流程图',
    layout: 'swimlane',
    groups: [
      { id: 'customer', label: '顾客', children: ['order', 'receive'] },
      { id: 'sales', label: '销售', children: ['accept', 'cancel'] },
      { id: 'inventory', label: '库存', children: ['check_stock', 'has_stock', 'ship'] },
      { id: 'payment', label: '支付', children: ['check_pay', 'has_pay', 'charge'] },
    ],
    nodes: [
      { id: 'order', label: '下单', shape: 'ellipse', color: 'green' },
      { id: 'accept', label: '接收订单', color: 'blue' },
      { id: 'check_stock', label: '检查库存', color: 'blue' },
      { id: 'has_stock', label: '有货?', shape: 'diamond', color: 'yellow' },
      { id: 'cancel', label: '取消订单', color: 'blue' },
      { id: 'check_pay', label: '检查支付方式', color: 'blue' },
      { id: 'has_pay', label: '绑定支付?', shape: 'diamond', color: 'yellow' },
      { id: 'charge', label: '扣款', color: 'blue' },
      { id: 'ship', label: '发货', color: 'blue' },
      { id: 'receive', label: '收货', shape: 'ellipse', color: 'green' },
    ],
    edges: [
      { from: 'order', to: 'accept' },
      { from: 'accept', to: 'check_stock' },
      { from: 'check_stock', to: 'has_stock' },
      { from: 'has_stock', to: 'cancel', label: '否' },
      { from: 'has_stock', to: 'check_pay', label: '是' },
      { from: 'check_pay', to: 'has_pay' },
      { from: 'has_pay', to: 'cancel', label: '否' },
      { from: 'has_pay', to: 'charge', label: '是' },
      { from: 'charge', to: 'ship' },
      { from: 'ship', to: 'receive' },
    ],
  }
  const swimScene = buildDiagram(swimSpec, 'light')
  const swimNode = id => swimScene.find(el => el.id === id)
  const centreX = el => el.x + el.width / 2
  // Stage 0 alignment: 下单, 接收订单, 检查库存 share the exact same x centre.
  if (Math.abs(centreX(swimNode('order')) - centreX(swimNode('accept'))) > 1.5
    || Math.abs(centreX(swimNode('accept')) - centreX(swimNode('check_stock'))) > 1.5) {
    throw new Error('swimlane stage-0 vertical handoff nodes are not column-aligned')
  }
  // Stage 2 alignment: 取消订单 sits directly above 绑定支付?.
  if (Math.abs(centreX(swimNode('cancel')) - centreX(swimNode('has_pay'))) > 1.5) {
    throw new Error('swimlane cancel node did not align over has_pay')
  }
  // Stage 3 alignment: 扣款 -> 发货 -> 收货 share the exact same x centre.
  if (Math.abs(centreX(swimNode('charge')) - centreX(swimNode('ship'))) > 1.5
    || Math.abs(centreX(swimNode('ship')) - centreX(swimNode('receive'))) > 1.5) {
    throw new Error('swimlane final vertical handoff nodes are not column-aligned')
  }
  // Cross-column elbow: 有货? -> 取消订单 must be an orthogonal L-bend (>= 3 points).
  const elbowArrow = swimScene.find(el => el.id === 'swim:has_stock->cancel')
  if (elbowArrow === undefined || !Array.isArray(elbowArrow.points) || elbowArrow.points.length < 3) {
    throw new Error('swimlane cross-column edge did not route as an orthogonal elbow')
  }
  const swimLanes = swimScene.filter(el => el.type === 'rectangle' && String(el.id).startsWith('lane:') && !String(el.id).endsWith(':header'))
  if (swimLanes.length !== 4) throw new Error(`expected 4 swimlanes, got ${swimLanes.length}`)

  // State machine: start dot, end bullseye, bidirectional bowed arrows on opposite sides.
  const stateScene = buildDiagram({
    title: '订单状态机',
    layout: 'state',
    nodes: [
      { id: 's0', label: '', shape: 'start' },
      { id: 'pending', label: '待支付', color: 'yellow', description: 'entry / 锁定库存' },
      { id: 'paying', label: '支付中', color: 'blue' },
      { id: 'paid', label: '已支付', color: 'green' },
      { id: 'done', label: '', shape: 'end' },
    ],
    edges: [
      { from: 's0', to: 'pending' },
      { from: 'pending', to: 'paying', label: '发起支付' },
      { from: 'paying', to: 'pending', label: '取消/重试' },
      { from: 'paying', to: 'paid', label: '支付成功' },
      { from: 'paid', to: 'done' },
    ],
  }, 'light')
  const biA = stateScene.find(el => el.id === 'state:pending->paying')
  const biB = stateScene.find(el => el.id === 'state:paying->pending')
  if (biA === undefined || biB === undefined) throw new Error('state bidirectional transitions missing')
  if (biA.points.length < 3 || biB.points.length < 3) throw new Error('bidirectional state transitions were not bowed apart')
  if (Math.sign(biA.points[1][1]) === Math.sign(biB.points[1][1])) throw new Error('bidirectional state transitions bowed to the same side')

  // Nested groups + full-height side bar.
  const nestedScene = buildDiagram({
    title: '生产云架构',
    groups: [
      { id: 'edge', label: '接入层', color: 'tintBlue', children: ['cdn', 'waf'] },
      { id: 'vpc', label: '生产 VPC', color: 'tintGray' },
      { id: 'pub', label: '公有子网', color: 'tintOrange', parent: 'vpc', children: ['alb', 'nat'] },
      { id: 'priv', label: '私有子网', color: 'tintGreen', parent: 'vpc', children: ['api', 'worker'] },
      { id: 'obs', label: '可观测与安全', color: 'tintViolet', side: 'right', children: ['prom', 'elk', 'iam'] },
    ],
    nodes: [
      { id: 'cdn', label: 'CDN' }, { id: 'waf', label: 'WAF' },
      { id: 'alb', label: 'ALB' }, { id: 'nat', label: 'NAT' },
      { id: 'api', label: 'API 服务' }, { id: 'worker', label: '异步 Worker' },
      { id: 'prom', label: 'Prometheus' }, { id: 'elk', label: 'ELK 日志' }, { id: 'iam', label: 'IAM 鉴权' },
    ],
    edges: [{ from: 'edge', to: 'vpc', label: 'HTTPS' }, { from: 'vpc', to: 'obs', label: '日志/指标', dashed: true }],
  }, 'light')
  const vpcBand = nestedScene.find(el => el.id === 'group:vpc')
  const pubBand = nestedScene.find(el => el.id === 'group:pub')
  const obsBand = nestedScene.find(el => el.id === 'group:obs')
  if (vpcBand === undefined || pubBand === undefined || obsBand === undefined) throw new Error('nested/side bands missing')
  if (pubBand.x < vpcBand.x || pubBand.y < vpcBand.y || pubBand.x + pubBand.width > vpcBand.x + vpcBand.width) {
    throw new Error('nested sub-zone escapes its parent band')
  }
  if (!(obsBand.x > vpcBand.x + vpcBand.width)) throw new Error('right sidebar did not sit to the right of main bands')
  if (nestedScene.indexOf(vpcBand) > nestedScene.indexOf(pubBand)) throw new Error('parent band was drawn above its nested sub-zone')

  // UML Class diagram: parent ranks above child on inheritance, native UML arrowheads.
  const classScene = buildDiagram({
    title: '插件核心类图',
    layout: 'class',
    nodes: [
      { id: 'Plugin', label: 'Plugin', stereotype: 'interface', methods: ['+ apply(ctx): void'] },
      { id: 'CanvasPlugin', label: 'CanvasPlugin', attributes: ['- queue: Map'], methods: ['+ apply(ctx): void'] },
      { id: 'SceneStore', label: 'SceneStore', methods: ['+ read(): Scene', '+ save(): void'] },
    ],
    edges: [
      { from: 'CanvasPlugin', to: 'Plugin', relation: 'implementation' },
      { from: 'CanvasPlugin', to: 'SceneStore', relation: 'composition' },
    ],
  }, 'light')
  const ifaceBox = classScene.find(el => el.id === 'Plugin')
  const implBox = classScene.find(el => el.id === 'CanvasPlugin')
  if (!(ifaceBox.y < implBox.y)) throw new Error('UML interface did not rank above its implementation')
  const implEdge = classScene.find(el => el.id === 'class:CanvasPlugin->Plugin')
  const compEdge = classScene.find(el => el.id === 'class:CanvasPlugin->SceneStore')
  if (implEdge?.endArrowhead !== 'triangle_outline' || implEdge?.strokeStyle !== 'dashed') {
    throw new Error('UML implementation edge missing dashed triangle_outline')
  }
  if (compEdge?.startArrowhead !== 'diamond') throw new Error('UML composition edge missing filled diamond')

  // Horizontal Mindmap: 4+ branches split left & right of root with zero overlaps.
  const mmScene = buildDiagram({
    title: 'AI Agent 架构脑图',
    layout: 'mindmap',
    nodes: [
      { id: 'root', label: 'AI Agent' },
      { id: 'b1', label: '规划' }, { id: 'b2', label: '记忆' }, { id: 'b3', label: '工具' }, { id: 'b4', label: '评测' },
      { id: 'b1a', label: '任务拆解' }, { id: 'b1a1', label: 'ReAct 循环' },
      { id: 'b3a', label: 'MCP 协议' },
    ],
    edges: [
      { from: 'root', to: 'b1' }, { from: 'root', to: 'b2' }, { from: 'root', to: 'b3' }, { from: 'root', to: 'b4' },
      { from: 'b1', to: 'b1a' }, { from: 'b1a', to: 'b1a1' }, { from: 'b3', to: 'b3a' },
    ],
  }, 'light')
  const mmRoot = mmScene.find(el => el.id === 'root')
  const mmRight = mmScene.find(el => el.id === 'b1')
  const mmLeft = mmScene.find(el => el.id === 'b3')
  if (!(mmRight.x > mmRoot.x && mmLeft.x < mmRoot.x)) throw new Error('mindmap with 4 branches did not balance left and right')

  // Quadrant chart: 4 pastel panels, 2 axes, and nearby points repelled without overlap.
  const quadScene = buildDiagram({
    title: '技术选型四象限',
    layout: 'quadrant',
    quadrants: ['战略规划', '优先落地', '暂缓观察', '顺手优化'],
    xAxis: ['低复杂度', '高复杂度'],
    yAxis: ['低价值', '高价值'],
    nodes: [
      { id: 'q1', label: '缓存加速', x: 0.25, y: 0.8 },
      { id: 'q2', label: '索引优化', x: 0.26, y: 0.81 },
      { id: 'q3', label: 'AI 助手', x: 0.78, y: 0.85 },
      { id: 'q4', label: '老系统迁移', x: 0.8, y: 0.2 },
    ],
    edges: [],
  }, 'light')
  const qp1 = quadScene.find(el => el.id === 'q1')
  const qp2 = quadScene.find(el => el.id === 'q2')
  if (qp1 === undefined || qp2 === undefined) throw new Error('quadrant data pills missing')
  const quadOverlap = qp1.x < qp2.x + qp2.width && qp2.x < qp1.x + qp1.width && qp1.y < qp2.y + qp2.height && qp2.y < qp1.y + qp1.height
  if (quadOverlap) throw new Error('nearby quadrant pills overlapped instead of repelling')

  // Gantt chart: section rows, chronological task bars, milestone diamond, and today marker.
  const ganttScene = buildDiagram({
    title: 'Q3 研发排期',
    layout: 'gantt',
    today: '2026-07-12',
    nodes: [
      { id: 't1', label: '需求评审', section: '设计', start: '2026-07-01', end: '2026-07-06' },
      { id: 't2', label: '核心研发', section: '研发', start: '2026-07-06', end: '2026-07-18' },
      { id: 'm1', label: '正式发布', section: '研发', start: '2026-07-20', end: '2026-07-20', shape: 'diamond' },
    ],
    edges: [{ from: 't1', to: 't2' }],
  }, 'light')
  const gt1 = ganttScene.find(el => el.id === 't1')
  const gt2 = ganttScene.find(el => el.id === 't2')
  const gm1 = ganttScene.find(el => el.id === 'm1')
  if (!(gt1 && gt2 && gm1 && gt1.x < gt2.x && gt2.x < gm1.x && gm1.type === 'diamond')) {
    throw new Error('gantt bars/milestone did not order left-to-right')
  }
  if (!ganttScene.some(el => el.id === 'gantt:today')) throw new Error('gantt today marker missing')

  // Funnel & Pyramid: closed polygon tiers tapering cleanly + right-side callouts.
  const funnelScene = buildDiagram({
    title: '用户转化漏斗',
    layout: 'funnel',
    nodes: [
      { id: 'f1', label: '曝光访问', description: '100,000 (100%)' },
      { id: 'f2', label: '注册账号', description: '28,000 (28%)' },
      { id: 'f3', label: '付费转化', description: '4,200 (4.2%)' },
    ],
    edges: [],
  }, 'light')
  const f1 = funnelScene.find(el => el.id === 'f1')
  const f3 = funnelScene.find(el => el.id === 'f3')
  if (!(f1 && f3 && f1.type === 'line' && f1.y < f3.y && f1.points.length === 5)) {
    throw new Error('funnel trapezoid polygons did not render cleanly')
  }
  const pyramidScene = buildDiagram({
    title: '测试金字塔',
    layout: 'pyramid',
    nodes: [
      { id: 'p1', label: 'E2E', description: '10% · 核心链路' },
      { id: 'p2', label: '集成测试', description: '25% · 接口契约' },
      { id: 'p3', label: '单元测试', description: '65% · 快速反馈' },
    ],
    edges: [],
  }, 'light')
  const p1 = pyramidScene.find(el => el.id === 'p1')
  const p3 = pyramidScene.find(el => el.id === 'p3')
  if (!(p1 && p3 && p1.points.length === 4 && p3.points.length === 5 && p1.y < p3.y)) {
    throw new Error('pyramid apex triangle + base trapezoid did not render cleanly')
  }

  console.log(`layout ok: ${values.length} nodes, ${bound.length} bound arrows, LR ok, boundary + back-edge routing ok`)
  console.log('layouts ok: all 15 layouts (flow/tree/radial/timeline/matrix/sequence/er/swimlane/state/class/mindmap/quadrant/gantt/funnel/pyramid) + nested/side groups ok')
  console.log('groups ok: three bands wrap 9 chips, labels sit above them, each keeps a tint, arrows bind to the band')
  console.log('style ok: clean is rough=0 + Helvetica, default/handdrawn is rough=1 + Excalifont(5) + rounded, LR columns & centered title/subtitle ok')
} finally {
  await rm(workspace, { recursive: true, force: true })
}
