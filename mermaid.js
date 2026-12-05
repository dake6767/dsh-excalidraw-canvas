/**
 * A small Mermaid reader for the diagram generator.
 *
 * Only the form people actually paste is understood: `flowchart`/`graph` with
 * nodes, edges, edge labels and the common shapes. A `sequenceDiagram` needs
 * lifelines this canvas does not draw, so it is refused by name rather than
 * silently reinterpreted. Pure data in, pure data out: no DOM, so the Host can
 * validate a paste before the panel is ever opened.
 *
 * @module dsh-excalidraw-canvas/mermaid
 */

/** Fence and leading noise stripping, plus the direction token. */
const HEADER = /^\s*(?:```+\s*(?:mermaid)?\s*)?(flowchart|graph)\b\s*(TB|TD|BT|LR|RL)?/i

/** A link between two node references, with an optional `|label|`. */
const LINK = /\s*(-{2,3}>|={2,3}>|-\.->|-{2,3}|={2,3})(?:\s*\|([^|]*)\|)?\s*/

/**
 * One node reference, exactly: `id`, then an optional shape wrapper.
 * Group map: 2 cylinder, 3 subroutine, 4 square, 5 diamond, 6 ellipse,
 * 7 round, 8 asymmetric.
 */
const NODE = new RegExp(
  '^\\s*([A-Za-z_][\\w-]*)\\s*(?:'
  + '\\[\\(([^)]*)\\)\\]'            // [(database)]
  + '|\\[\\[([^\\]]*)\\]\\]'         // [[subroutine]]
  + '|\\[([^\\]]*)\\]'               // [rectangle]
  + '|\\{([^}]*)\\}'                 // {diamond}
  + '|\\(\\(([^)]*)\\)\\)'           // ((circle))
  + '|\\(([^)]*)\\)'                 // (round)
  + '|>([^\\]]*)\\]'                 // >asymmetric]
  + ')?\\s*$',
)

/**
 * Parse a Mermaid block into the generator's spec.
 * @param text - the pasted Mermaid source, fences allowed.
 * @returns `{ direction, nodes, edges }`.
 * @throws when the input is not a supported flowchart, naming what was found.
 */
export function parseMermaid(text) {
  const source = String(text ?? '').trim()
  if (source === '') throw new Error('the Mermaid block is empty')
  const header = HEADER.exec(source)
  if (header === null) {
    const other = /^(sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|pie|gantt|journey|mindmap|timeline)\b/m.exec(source)
    const found = other === null ? 'this input' : `Mermaid ${other[1]}`
    throw new Error(`${found} is not supported; only flowchart/graph can be read here`)
  }
  const raw = (header[2] ?? 'TD').toUpperCase()
  const direction = raw === 'LR' || raw === 'RL' ? 'LR' : 'TB'

  const lines = source
    .slice(header[0].length)
    .split('\n')
    .map(line => line.replace(/%%.*$/, '').trim())
    .filter(line => line !== '')

  /** id → node; a later definition refines an earlier one. */
  const nodes = new Map()
  const edges = []

  for (const line of lines) {
    // `subgraph`, `end`, `style`, `classDef` and friends are Mermaid's own
    // bookkeeping: they declare nothing this canvas draws.
    if (/^(end|subgraph|style|classDef|class|linkStyle|click|direction)\b/.test(line)) continue
    // Split the line at its links: [segment, link, segment, link, segment…]
    const pieces = []
    let rest = line
    for (;;) {
      const link = LINK.exec(rest)
      if (link === null) {
        pieces.push({ node: rest })
        break
      }
      pieces.push({ node: rest.slice(0, link.index) })
      pieces.push({ link: { kind: link[1], label: link[2] } })
      rest = rest.slice(link.index + link[0].length)
    }

    const declared = []
    for (const piece of pieces) {
      if (piece.link !== undefined) continue
      const node = readNode(piece.node)
      if (node === null) continue
      const previous = nodes.get(node.id)
      // A bare reference does not overwrite a label a later/earlier line gave.
      if (node.bare === true && previous !== undefined) {
        declared.push(previous.id)
        continue
      }
      nodes.set(node.id, { id: node.id, label: node.label, shape: node.shape, ...node.color === undefined ? {} : { color: node.color } })
      declared.push(node.id)
    }

    for (let i = 0; i < pieces.length; i += 1) {
      const piece = pieces[i]
      if (piece.link === undefined) continue
      const from = readNode(pieces[i - 1]?.node ?? '')
      const to = readNode(pieces[i + 1]?.node ?? '')
      if (from === null || to === null) continue
      const link = piece.link
      edges.push({
        from: from.id,
        to: to.id,
        ...link.label === undefined || link.label.trim() === '' ? {} : { label: link.label.trim() },
        ...link.kind.endsWith('>') ? {} : { arrow: 'none' },
        ...link.kind.includes('.') ? { dashed: true } : {},
      })
    }
  }
  if (nodes.size === 0) throw new Error('the Mermaid block declared no nodes')
  return { direction, nodes: [...nodes.values()], edges }
}

/**
 * Read one node reference.
 * @param text - the segment between two links.
 * @returns `{ id, label, shape, color?, bare }`, or null when it is not a node.
 */
function readNode(text) {
  const match = NODE.exec(String(text ?? ''))
  if (match === null) return null
  const id = match[1]
  const cylinder = match[2]
  const subroutine = match[3]
  const square = match[4]
  const diamond = match[5]
  const circle = match[6]
  const round = match[7]
  const asymmetric = match[8]
  if (cylinder === undefined && subroutine === undefined && square === undefined
    && diamond === undefined && circle === undefined && round === undefined && asymmetric === undefined) {
    return { id, label: id, shape: 'rect', bare: true }
  }
  const raw = cylinder ?? subroutine ?? square ?? diamond ?? circle ?? round ?? asymmetric ?? id
  const label = raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/^"(.*)"$/s, '$1')
    .replace(/^__(.*)__$/s, '$1')
    .trim()
  const shape = cylinder !== undefined ? 'rect'
    : circle !== undefined ? 'ellipse'
      : diamond !== undefined ? 'diamond'
        : round !== undefined || subroutine !== undefined ? 'round'
          : asymmetric !== undefined ? 'text'
            : 'rect'
  // A database cylinder is a store, and the palette already has a name for that.
  const color = cylinder !== undefined ? 'teal' : undefined
  return { id, label: label === '' ? id : label, shape, color, bare: false }
}
