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

/** Fence and leading noise stripping, plus the diagram header token. */
const HEADER = /^\s*(?:```+\s*(?:mermaid)?\s*)?(flowchart|graph)\b\s*(TB|TD|BT|LR|RL)?/i
const SEQ_HEADER = /^\s*(?:```+\s*(?:mermaid)?\s*)?sequenceDiagram\b/i
const ER_HEADER = /^\s*(?:```+\s*(?:mermaid)?\s*)?erDiagram\b/i
const STATE_HEADER = /^\s*(?:```+\s*(?:mermaid)?\s*)?stateDiagram(?:-v2)?\b/i
const CLASS_HEADER = /^\s*(?:```+\s*(?:mermaid)?\s*)?classDiagram\b/i
const MINDMAP_HEADER = /^\s*(?:```+\s*(?:mermaid)?\s*)?mindmap\b/i
const QUADRANT_HEADER = /^\s*(?:```+\s*(?:mermaid)?\s*)?quadrantChart\b/i
const GANTT_HEADER = /^\s*(?:```+\s*(?:mermaid)?\s*)?gantt\b/i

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
 * Parse a Mermaid `sequenceDiagram` block into a `layout: "sequence"` spec.
 * Supports `participant`/`actor`, solid/dashed arrows (`->>`, `-->>`, `->`, `-->`),
 * `Note over / left of / right of`, and `rect`/`alt`/`opt`/`loop` phase blocks.
 * @param body - lines after the `sequenceDiagram` header.
 * @returns `{ layout: 'sequence', direction: 'TB', nodes, edges, phases }`.
 */
function parseSequence(body) {
  const lines = body
    .replace(/```+\s*$/, '')
    .split('\n')
    .map(line => line.replace(/%%.*$/, '').trim())
    .filter(line => line !== '')

  const participants = new Map()
  const ensureParticipant = (id, label) => {
    if (!participants.has(id)) {
      participants.set(id, { id, label: label || id })
    } else if (label && participants.get(id).label === id) {
      participants.get(id).label = label
    }
  }

  const edges = []
  const phases = []
  const phaseColors = ['tintBlue', 'tintViolet', 'tintGreen', 'tintYellow', 'tintOrange', 'tintTeal']
  const phaseStack = []
  let phaseSeq = 0

  const currentPhase = () => (phaseStack.length > 0 ? phaseStack[phaseStack.length - 1] : undefined)

  for (const line of lines) {
    if (/^(autonumber|activate|deactivate|title\b)/i.test(line)) continue

    // `participant A as 用户` or `actor U`
    const partMatch = /^(?:participant|actor)\s+([A-Za-z_][\w-]*)(?:\s+as\s+(.+))?$/i.exec(line)
    if (partMatch !== null) {
      ensureParticipant(partMatch[1], partMatch[2]?.trim())
      continue
    }

    // Phase containers: `rect ...`, `loop ...`, `alt ...`, `opt ...`, `par ...`, `critical ...`
    const blockMatch = /^(rect|loop|alt|opt|par|critical|break)\b\s*(.*)$/i.exec(line)
    if (blockMatch !== null) {
      const kind = blockMatch[1].toLowerCase()
      const rawLabel = blockMatch[2].trim()
      // `rect rgb(...)` carries a colour expression rather than a human title.
      const label = kind === 'rect' && /^rgba?\(/i.test(rawLabel)
        ? `阶段 ${phaseSeq + 1}`
        : (rawLabel || `${blockMatch[1]} ${phaseSeq + 1}`)
      const id = `phase_${++phaseSeq}`
      const color = phaseColors[(phaseSeq - 1) % phaseColors.length]
      phases.push({ id, label, color })
      phaseStack.push(id)
      continue
    }
    if (/^else\b/i.test(line)) {
      if (phaseStack.length > 0) phaseStack.pop()
      const rawLabel = line.replace(/^else\s*/i, '').trim()
      const id = `phase_${++phaseSeq}`
      const color = phaseColors[(phaseSeq - 1) % phaseColors.length]
      phases.push({ id, label: rawLabel || 'else', color })
      phaseStack.push(id)
      continue
    }
    if (/^end\b/i.test(line)) {
      if (phaseStack.length > 0) phaseStack.pop()
      continue
    }

    // `Note over A,B: text` or `Note right of A: text` or `Note left of A: text`
    const noteMatch = /^Note\s+(?:over|left of|right of)\s+([A-Za-z_][\w-]*)(?:\s*,\s*([A-Za-z_][\w-]*))?\s*:\s*(.+)$/i.exec(line)
    if (noteMatch !== null) {
      const from = noteMatch[1]
      const to = noteMatch[2] ?? from
      ensureParticipant(from)
      ensureParticipant(to)
      const phase = currentPhase()
      edges.push({
        from,
        to,
        note: noteMatch[3].replace(/<br\s*\/?>/gi, '\n').trim(),
        color: 'yellow',
        ...(phase === undefined ? {} : { phase }),
      })
      continue
    }

    // Message arrows: `A->>B: label`, `B-->>A: label`, `A->B: label`, `A--xB: label`, `A->>+B: label`
    const msgMatch = /^([A-Za-z_](?:[\w-]*\w)?)\s*(-->>|->>|-->|->|--x|-x|--\)|-\)|--|-)\s*[+-]?\s*([A-Za-z_](?:[\w-]*\w)?)\s*(?::\s*(.*))?$/.exec(line)
    if (msgMatch !== null) {
      const from = msgMatch[1]
      const arrowToken = msgMatch[2]
      const to = msgMatch[3]
      const label = (msgMatch[4] ?? '').replace(/<br\s*\/?>/gi, '\n').trim()
      ensureParticipant(from)
      ensureParticipant(to)
      const dashed = arrowToken.startsWith('--')
      const phase = currentPhase()
      edges.push({
        from,
        to,
        ...(label === '' ? {} : { label }),
        ...(dashed ? { dashed: true } : {}),
        ...(phase === undefined ? {} : { phase }),
      })
    }
  }

  if (participants.size === 0) throw new Error('the Mermaid sequenceDiagram declared no participants')
  return {
    layout: 'sequence',
    direction: 'TB',
    nodes: [...participants.values()],
    edges,
    ...(phases.length > 0 ? { phases } : {}),
  }
}

/**
 * Map a Mermaid ER endpoint token (`||`, `|o`, `o|`, `}|`, `|{`, `}o`, `o{`) to
 * its cardinality side (`1`, `1..N`, or `N`).
 */
function erSide(token) {
  if (token.includes('{') || token.includes('}')) {
    return token.includes('|') ? '1..N' : 'N'
  }
  return '1'
}

/**
 * Parse a Mermaid `erDiagram` block into a `layout: "er"` spec.
 * Supports entity attribute blocks (`ENTITY { type name PK/FK/UK }`) and
 * crow's foot relationships (`A ||--o{ B : "label"`, solid `--` or dashed `..`).
 * @param body - lines after the `erDiagram` header.
 * @returns `{ layout: 'er', direction: 'LR', nodes, edges }`.
 */
function parseEr(body) {
  const lines = body
    .replace(/```+\s*$/, '')
    .split('\n')
    .map(line => line.replace(/%%.*$/, '').trim())
    .filter(line => line !== '')

  const entities = new Map()
  const ensureEntity = (id, label) => {
    if (!entities.has(id)) {
      entities.set(id, { id, label: label || id, fields: [] })
    } else if (label && entities.get(id).label === id) {
      entities.get(id).label = label
    }
    return entities.get(id)
  }

  const edges = []
  let activeEntity = null

  for (const line of lines) {
    if (activeEntity !== null) {
      if (line === '}') {
        activeEntity = null
        continue
      }
      // Attribute line: `bigint id PK "comment"` or `varchar email UK` or `decimal amount`
      const cleaned = line.replace(/"[^"]*"/g, '').trim()
      const parts = cleaned.split(/\s+/).filter(Boolean)
      if (parts.length >= 2) {
        const type = parts[0]
        const name = parts[1]
        const keyToken = parts.slice(2).join(',').split(/[,\s]+/).find(token => /^(PK|FK|UK)$/i.test(token))
        activeEntity.fields.push({
          name,
          type,
          ...(keyToken === undefined ? {} : { key: keyToken.toUpperCase() }),
        })
      } else if (parts.length === 1) {
        activeEntity.fields.push({ name: parts[0] })
      }
      continue
    }

    // Entity block start: `USERS {` or `USERS["用户"] {`
    const blockStart = /^([A-Za-z_][\w-]*)(?:\["([^"]+)"\])?\s*\{$/.exec(line)
    if (blockStart !== null) {
      activeEntity = ensureEntity(blockStart[1], blockStart[2]?.trim())
      continue
    }

    // Relationship line: `USERS ||--o{ ORDERS : "下单"` or `A }|..|{ B : maps`
    const relMatch = /^([A-Za-z_][\w-]*)\s+(\|\||\|o|o\||\}\||\}o)(--|\.\.)(\|\||o\||\|o|\|\{|o\{)\s+([A-Za-z_][\w-]*)\s*(?::\s*(.*))?$/.exec(line)
    if (relMatch !== null) {
      const from = relMatch[1]
      const leftToken = relMatch[2]
      const lineToken = relMatch[3]
      const rightToken = relMatch[4]
      const to = relMatch[5]
      const rawLabel = (relMatch[6] ?? '').trim().replace(/^"(.*)"$/, '$1').trim()
      ensureEntity(from)
      ensureEntity(to)
      const left = erSide(leftToken)
      const right = erSide(rightToken)
      const cardinality = `${left}:${right}`
      edges.push({
        from,
        to,
        cardinality,
        ...(rawLabel === '' ? {} : { label: rawLabel }),
        ...(lineToken === '..' ? { dashed: true } : {}),
      })
    }
  }

  if (entities.size === 0) throw new Error('the Mermaid erDiagram declared no entities')
  const nodes = [...entities.values()].map(entity => ({
    id: entity.id,
    label: entity.label,
    ...(entity.fields.length > 0 ? { fields: entity.fields } : {}),
  }))
  return { layout: 'er', direction: 'LR', nodes, edges }
}

/**
 * Parse a Mermaid `stateDiagram` / `stateDiagram-v2` block into `layout: "state"`.
 * Supports `[*]` start/end circles, `state "Label" as Id`, `Id : description`,
 * `direction TB/LR`, and `A --> B : trigger`.
 */
function parseState(body) {
  const lines = body
    .replace(/```+\s*$/, '')
    .split('\n')
    .map(line => line.replace(/%%.*$/, '').trim())
    .filter(line => line !== '')

  const nodes = new Map()
  const edges = []
  let direction = 'LR'
  const ensureState = (id, label, shape) => {
    if (!nodes.has(id)) {
      nodes.set(id, { id, label: label ?? id, ...(shape ? { shape } : {}) })
    } else if (label && nodes.get(id).label === id) {
      nodes.get(id).label = label
    }
    return nodes.get(id)
  }

  for (const line of lines) {
    const dirMatch = /^direction\s+(TB|TD|LR|RL|BT)\b/i.exec(line)
    if (dirMatch !== null) {
      const d = dirMatch[1].toUpperCase()
      direction = d === 'TB' || d === 'TD' || d === 'BT' ? 'TB' : 'LR'
      continue
    }
    if (/^(note\b|end note|\{|\})/i.test(line)) continue

    // `state "待支付" as Pending`
    const aliasMatch = /^state\s+"([^"]+)"\s+as\s+([A-Za-z_][\w-]*)\s*$/i.exec(line)
    if (aliasMatch !== null) {
      ensureState(aliasMatch[2], aliasMatch[1].trim())
      continue
    }

    // Transition: `[*] --> Pending : 创建订单` or `Pending --> Paid : 支付成功`
    const transMatch = /^(\[\*\]|[A-Za-z_][\w-]*)\s*(-->|->)\s*(\[\*\]|[A-Za-z_][\w-]*)\s*(?::\s*(.*))?$/.exec(line)
    if (transMatch !== null) {
      const rawFrom = transMatch[1]
      const rawTo = transMatch[3]
      const from = rawFrom === '[*]' ? '__start__' : rawFrom
      const to = rawTo === '[*]' ? '__end__' : rawTo
      if (rawFrom === '[*]') ensureState('__start__', '', 'start')
      else ensureState(from)
      if (rawTo === '[*]') ensureState('__end__', '', 'end')
      else ensureState(to)
      const label = (transMatch[4] ?? '').replace(/<br\s*\/?>/gi, '\n').trim()
      edges.push({ from, to, ...(label === '' ? {} : { label }) })
      continue
    }

    // State description line: `Pending : entry / 锁定库存`
    const descMatch = /^([A-Za-z_][\w-]*)\s*:\s*(.+)$/.exec(line)
    if (descMatch !== null) {
      const entry = ensureState(descMatch[1])
      const text = descMatch[2].trim()
      entry.description = entry.description ? `${entry.description}\n${text}` : text
    }
  }

  if (nodes.size === 0) throw new Error('the Mermaid stateDiagram declared no states')
  return { layout: 'state', direction, nodes: [...nodes.values()], edges }
}

/**
 * Parse a Mermaid `classDiagram` block into `layout: "class"`.
 * Supports `class Name { <<interface>> \n +field \n +method() }`, standalone
 * `Name : +member`, and UML links `<|--`, `<|..`, `*--`, `o--`, `-->`, `..>`.
 */
function parseClass(body) {
  const lines = body
    .replace(/```+\s*$/, '')
    .split('\n')
    .map(line => line.replace(/%%.*$/, '').trim())
    .filter(line => line !== '')

  const classes = new Map()
  const ensureClass = (id, label) => {
    if (!classes.has(id)) {
      classes.set(id, { id, label: label || id, attributes: [], methods: [], stereotype: '' })
    }
    return classes.get(id)
  }
  const addMember = (entry, raw) => {
    const trimmed = raw.trim()
    if (trimmed === '') return
    const stereo = /^<<\s*([^>]+)\s*>>$/.exec(trimmed)
    if (stereo !== null) {
      entry.stereotype = stereo[1].trim()
      return
    }
    if (/\([^)]*\)/.test(trimmed)) entry.methods.push(trimmed)
    else entry.attributes.push(trimmed)
  }

  const edges = []
  let direction = 'TB'
  let active = null

  for (const line of lines) {
    if (active !== null) {
      if (line === '}') {
        active = null
        continue
      }
      addMember(active, line)
      continue
    }
    const dirMatch = /^direction\s+(TB|TD|LR|RL|BT)\b/i.exec(line)
    if (dirMatch !== null) {
      const d = dirMatch[1].toUpperCase()
      direction = d === 'LR' || d === 'RL' ? 'LR' : 'TB'
      continue
    }
    // `class Foo {` or `class Foo`
    const clsBlock = /^class\s+([A-Za-z_][\w-]*)(?:\["([^"]+)"\])?\s*(\{)?$/.exec(line)
    if (clsBlock !== null) {
      const entry = ensureClass(clsBlock[1], clsBlock[2]?.trim())
      if (clsBlock[3] === '{') active = entry
      continue
    }
    // Stereotype outside block: `<<interface>> Foo`
    const extStereo = /^<<\s*([^>]+)\s*>>\s+([A-Za-z_][\w-]*)$/.exec(line)
    if (extStereo !== null) {
      ensureClass(extStereo[2]).stereotype = extStereo[1].trim()
      continue
    }
    // Relationship line: `Parent <|-- Child`, `Iface <|.. Impl`, `Order *-- Item`, `A --> B : uses`
    const relMatch = /^([A-Za-z_][\w-]*)\s+(?:(?:"[^"]*"\s+)?)?(<\|--|--\|>|<\|\.\.|\.\.\|>|\*--|--\*|o--|--o|-->|<--|\.\.>|\.\.<|--|\.\.)\s*(?:(?:"[^"]*"\s+)?)?([A-Za-z_][\w-]*)\s*(?::\s*(.*))?$/.exec(line)
    if (relMatch !== null) {
      const a = relMatch[1]
      const op = relMatch[2]
      const b = relMatch[3]
      const label = (relMatch[4] ?? '').trim()
      ensureClass(a)
      ensureClass(b)
      let from = a
      let to = b
      let relation = 'association'
      let dashed = false
      if (op === '<|--') { from = b; to = a; relation = 'inheritance' }
      else if (op === '--|>') { from = a; to = b; relation = 'inheritance' }
      else if (op === '<|..') { from = b; to = a; relation = 'implementation'; dashed = true }
      else if (op === '..|>') { from = a; to = b; relation = 'implementation'; dashed = true }
      else if (op === '*--') { from = a; to = b; relation = 'composition' }
      else if (op === '--*') { from = b; to = a; relation = 'composition' }
      else if (op === 'o--') { from = a; to = b; relation = 'aggregation' }
      else if (op === '--o') { from = b; to = a; relation = 'aggregation' }
      else if (op === '..>') { from = a; to = b; relation = 'dependency'; dashed = true }
      else if (op === '..<') { from = b; to = a; relation = 'dependency'; dashed = true }
      else if (op === '<--') { from = b; to = a; relation = 'association' }
      else if (op === '..') { from = a; to = b; relation = 'dependency'; dashed = true }
      edges.push({
        from,
        to,
        relation,
        ...(dashed ? { dashed: true } : {}),
        ...(label === '' ? {} : { label }),
      })
      continue
    }
    // Single-line member: `Order : +total Decimal`
    const memberLine = /^([A-Za-z_][\w-]*)\s*:\s*(.+)$/.exec(line)
    if (memberLine !== null) {
      addMember(ensureClass(memberLine[1]), memberLine[2])
    }
  }

  if (classes.size === 0) throw new Error('the Mermaid classDiagram declared no classes')
  const nodes = [...classes.values()].map(entry => ({
    id: entry.id,
    label: entry.label,
    ...(entry.stereotype ? { stereotype: entry.stereotype } : {}),
    ...(entry.attributes.length > 0 ? { attributes: entry.attributes } : {}),
    ...(entry.methods.length > 0 ? { methods: entry.methods } : {}),
  }))
  return { layout: 'class', direction, nodes, edges }
}

/**
 * Parse an indentation-based Mermaid `mindmap` block into `layout: "mindmap"`.
 */
function parseMindmap(body) {
  const rawLines = body
    .replace(/```+\s*$/, '')
    .split('\n')
    .filter(line => line.replace(/%%.*$/, '').trim() !== '')

  const nodes = []
  const edges = []
  const stack = []
  let seq = 0

  const stripShape = (text) => {
    const t = text.trim()
    const patterns = [
      /^[A-Za-z_][\w-]*\s*\(\((.+)\)\)$/,
      /^[A-Za-z_][\w-]*\s*\((.+)\)$/,
      /^[A-Za-z_][\w-]*\s*\[(.+)\]$/,
      /^\(\((.+)\)\)$/,
      /^\((.+)\)$/,
      /^\[(.+)\]$/,
      /^\{\{(.+)\}\}$/,
    ]
    for (const re of patterns) {
      const m = re.exec(t)
      if (m !== null) return m[1].replace(/^"(.*)"$/, '$1').trim()
    }
    return t.replace(/^"(.*)"$/, '$1').trim()
  }

  for (const raw of rawLines) {
    const cleaned = raw.replace(/%%.*$/, '')
    const trimmed = cleaned.trim()
    if (trimmed === '' || trimmed.startsWith('::icon(') || trimmed.startsWith(':::')) continue
    const indent = cleaned.search(/\S/)
    const id = `m${++seq}`
    const label = stripShape(trimmed)
    nodes.push({ id, label })
    while (stack.length > 0 && stack[stack.length - 1].indent >= indent) stack.pop()
    if (stack.length > 0) {
      edges.push({ from: stack[stack.length - 1].id, to: id })
    }
    stack.push({ id, indent })
  }

  if (nodes.length === 0) throw new Error('the Mermaid mindmap declared no topics')
  return { layout: 'mindmap', direction: 'TB', nodes, edges }
}

/**
 * Parse a Mermaid `quadrantChart` block into `layout: "quadrant"`.
 */
function parseQuadrant(body) {
  const lines = body
    .replace(/```+\s*$/, '')
    .split('\n')
    .map(line => line.replace(/%%.*$/, '').trim())
    .filter(line => line !== '')

  let title = null
  const quadrants = ['', '', '', '']
  let xAxis = null
  let yAxis = null
  const nodes = []
  let seq = 0

  for (const line of lines) {
    const t = /^title\s+(.+)$/i.exec(line)
    if (t !== null) { title = t[1].trim(); continue }

    const q = /^quadrant-([1-4])\s+(.+)$/i.exec(line)
    if (q !== null) { quadrants[Number(q[1]) - 1] = q[2].trim(); continue }

    const xa = /^x-axis\s+(.+?)\s*-->\s*(.+)$/i.exec(line)
    if (xa !== null) { xAxis = [xa[1].trim(), xa[2].trim()]; continue }

    const ya = /^y-axis\s+(.+?)\s*-->\s*(.+)$/i.exec(line)
    if (ya !== null) { yAxis = [ya[1].trim(), ya[2].trim()]; continue }

    const pt = /^(.+?):\s*\[\s*([0-9.]+)\s*,\s*([0-9.]+)\s*\]/.exec(line)
    if (pt !== null) {
      nodes.push({
        id: `q${++seq}`,
        label: pt[1].trim().replace(/^"(.*)"$/, '$1'),
        x: Number(pt[2]),
        y: Number(pt[3]),
      })
    }
  }

  if (nodes.length === 0) throw new Error('the Mermaid quadrantChart declared no data points')
  return {
    layout: 'quadrant',
    direction: 'TB',
    ...(title ? { title } : {}),
    ...(quadrants.some(Boolean) ? { quadrants } : {}),
    ...(xAxis ? { xAxis } : {}),
    ...(yAxis ? { yAxis } : {}),
    nodes,
    edges: [],
  }
}

/** Parse a duration token (`5d`, `2w`, `48h`) into days. */
function parseDurationDays(token) {
  const m = /^(\d+(?:\.\d+)?)\s*([dwh])$/i.exec(String(token ?? '').trim())
  if (m === null) return undefined
  const val = Number(m[1])
  const unit = m[2].toLowerCase()
  if (unit === 'w') return val * 7
  if (unit === 'h') return val / 24
  return val
}

/**
 * Parse a Mermaid `gantt` block into `layout: "gantt"`.
 * Supports `title`, `section`, `YYYY-MM-DD`, `Xd`/`Xw` durations, `after <id>`,
 * and `:done`, `:active`, `:crit`, `:milestone` status tags.
 */
function parseGantt(body) {
  const lines = body
    .replace(/```+\s*$/, '')
    .split('\n')
    .map(line => line.replace(/%%.*$/, '').trim())
    .filter(line => line !== '')

  let title = null
  let currentSection = ''
  const nodes = []
  const edges = []
  const byId = new Map()
  let seq = 0
  let cursorDay = 0

  const toDay = (token) => {
    const trimmed = String(token ?? '').trim()
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      const ms = Date.parse(trimmed)
      if (Number.isFinite(ms)) return ms / 86400000
    }
    const n = Number(trimmed)
    return trimmed !== '' && Number.isFinite(n) ? n : undefined
  }
  const formatDay = (day) => (day > 10000 ? new Date(Math.round(day) * 86400000).toISOString().slice(0, 10) : day)

  for (const line of lines) {
    if (/^(dateFormat|axisFormat|excludes|todayMarker|tickInterval)\b/i.test(line)) continue
    const t = /^title\s+(.+)$/i.exec(line)
    if (t !== null) { title = t[1].trim(); continue }
    const sec = /^section\s+(.+)$/i.exec(line)
    if (sec !== null) { currentSection = sec[1].trim(); continue }

    const colon = line.indexOf(':')
    if (colon < 0) continue
    const label = line.slice(0, colon).trim()
    if (label === '') continue
    const parts = line.slice(colon + 1).split(',').map(p => p.trim()).filter(Boolean)

    let id = null
    let isMilestone = false
    let color
    let afterId = null
    let startVal
    let endVal
    let duration

    for (const part of parts) {
      const lower = part.toLowerCase()
      if (lower === 'milestone') { isMilestone = true; continue }
      if (lower === 'done') { color = color ?? 'green'; continue }
      if (lower === 'crit') { color = 'red'; continue }
      if (lower === 'active') { color = color ?? 'blue'; continue }
      const afterMatch = /^after\s+([A-Za-z_][\w-]*)$/i.exec(part)
      if (afterMatch !== null) { afterId = afterMatch[1]; continue }
      const dur = parseDurationDays(part)
      if (dur !== undefined) { duration = dur; continue }
      const d = toDay(part)
      if (d !== undefined) {
        if (startVal === undefined) startVal = d
        else endVal = d
        continue
      }
      if (/^[A-Za-z_][\w-]*$/.test(part) && id === null) id = part
    }

    const taskId = id ?? `t${++seq}`
    if (afterId !== null && byId.has(afterId)) {
      startVal = byId.get(afterId).endDay
      edges.push({ from: afterId, to: taskId })
    }
    if (startVal === undefined) startVal = cursorDay
    if (endVal === undefined) {
      endVal = isMilestone ? startVal : startVal + (duration ?? 3)
    }
    cursorDay = Math.max(cursorDay, endVal)

    const record = {
      id: taskId,
      label,
      start: formatDay(startVal),
      end: formatDay(endVal),
      ...(currentSection ? { section: currentSection } : {}),
      ...(isMilestone ? { shape: 'diamond' } : {}),
      ...(color ? { color } : {}),
    }
    nodes.push(record)
    byId.set(taskId, { startDay: startVal, endDay: endVal })
  }

  if (nodes.length === 0) throw new Error('the Mermaid gantt chart declared no tasks')
  return {
    layout: 'gantt',
    direction: 'LR',
    ...(title ? { title } : {}),
    nodes,
    edges,
  }
}

/**
 * Parse a Mermaid block into the generator's spec.
 * Supports `flowchart`/`graph`, `sequenceDiagram`, `erDiagram`,
 * `stateDiagram`/`stateDiagram-v2`, `classDiagram`, `mindmap`,
 * `quadrantChart`, and `gantt`.
 * @param text - the pasted Mermaid source, fences allowed.
 * @returns `{ direction, nodes, edges, layout?, phases?, ... }`.
 */
export function parseMermaid(text) {
  const source = String(text ?? '').trim()
  if (source === '') throw new Error('the Mermaid block is empty')
  const seqHeader = SEQ_HEADER.exec(source)
  if (seqHeader !== null) return parseSequence(source.slice(seqHeader[0].length))
  const erHeader = ER_HEADER.exec(source)
  if (erHeader !== null) return parseEr(source.slice(erHeader[0].length))
  const stateHeader = STATE_HEADER.exec(source)
  if (stateHeader !== null) return parseState(source.slice(stateHeader[0].length))
  const classHeader = CLASS_HEADER.exec(source)
  if (classHeader !== null) return parseClass(source.slice(classHeader[0].length))
  const mindmapHeader = MINDMAP_HEADER.exec(source)
  if (mindmapHeader !== null) return parseMindmap(source.slice(mindmapHeader[0].length))
  const quadHeader = QUADRANT_HEADER.exec(source)
  if (quadHeader !== null) return parseQuadrant(source.slice(quadHeader[0].length))
  const ganttHeader = GANTT_HEADER.exec(source)
  if (ganttHeader !== null) return parseGantt(source.slice(ganttHeader[0].length))
  const header = HEADER.exec(source)
  if (header === null) {
    const other = /^(pie|journey|timeline)\b/m.exec(source)
    const found = other === null ? 'this input' : `Mermaid ${other[1]}`
    throw new Error(`${found} is not supported; supported Mermaid types are flowchart/graph, sequenceDiagram, erDiagram, stateDiagram, classDiagram, mindmap, quadrantChart, and gantt`)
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
