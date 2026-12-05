/**
 * Pure-Node Excalidraw v2 element materializer for background Host execution.
 *
 * Implements the two functions `src/client/diagram.js` imports from
 * `@excalidraw/excalidraw` (`convertToExcalidrawElements` and `restoreElements`)
 * without DOM or Canvas, producing standard `.excalidraw` v2 scenes that open
 * identically in DSH's Excalidraw panel, excalidraw.com, VS Code, or Obsidian.
 *
 * @module dsh-excalidraw-canvas/host/excalidraw-shim
 */
import { randomInt } from 'node:crypto'

const LINE_HEIGHT = 1.25
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'

/** Random positive 31-bit integer for Excalidraw `seed` / `versionNonce`. */
function nonce() {
  return randomInt(1, 2147483647)
}

/** Lexicographically ordered fractional index key (`a0000`, `a0001`, ...). */
function indexKey(n) {
  let value = Math.max(0, n)
  let out = ''
  for (let i = 0; i < 4; i += 1) {
    out = BASE62[value % 62] + out
    value = Math.floor(value / 62)
  }
  return `a${out}`
}

/**
 * CJK-aware text metrics matching Excalifont / Xiaolai proportions closely
 * enough for background scene layout; the browser panel refines exact glyph
 * metrics automatically on load via Excalidraw's own `restoreElements`.
 * @param text - string, possibly multi-line.
 * @param fontSize - font size in scene units.
 * @returns `{ width, height }`.
 */
function measureText(text, fontSize = 20) {
  const lines = String(text ?? '').split('\n')
  let maxWidth = 0
  for (const line of lines) {
    let w = 0
    for (const ch of line) {
      const cp = ch.codePointAt(0) ?? 32
      if (cp > 0x2e80) w += fontSize * 1.0
      else if (cp === 32) w += fontSize * 0.34
      else if (cp >= 65 && cp <= 90) w += fontSize * 0.64
      else w += fontSize * 0.54
    }
    maxWidth = Math.max(maxWidth, w)
  }
  return {
    width: Math.max(1, Math.round(maxWidth * 10) / 10),
    height: Math.max(fontSize * LINE_HEIGHT, Math.round(lines.length * fontSize * LINE_HEIGHT * 10) / 10),
  }
}

/** Bounding box span of a polyline's relative `points`. */
function pointsExtent(points) {
  if (!Array.isArray(points) || points.length === 0) return { width: 0, height: 0 }
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const pt of points) {
    const px = Number(pt?.[0] ?? 0)
    const py = Number(pt?.[1] ?? 0)
    minX = Math.min(minX, px)
    minY = Math.min(minY, py)
    maxX = Math.max(maxX, px)
    maxY = Math.max(maxY, py)
  }
  return {
    width: Number.isFinite(minX) ? Math.abs(maxX - minX) : 0,
    height: Number.isFinite(minY) ? Math.abs(maxY - minY) : 0,
  }
}

/** Midpoint of a polyline in scene coordinates, for centering a bound arrow label. */
function polylineMidpoint(x, y, points) {
  if (!Array.isArray(points) || points.length === 0) return { x, y }
  if (points.length === 1) return { x: x + points[0][0], y: y + points[0][1] }
  if (points.length % 2 === 1) {
    const mid = points[Math.floor(points.length / 2)]
    return { x: x + mid[0], y: y + mid[1] }
  }
  const left = points[points.length / 2 - 1]
  const right = points[points.length / 2]
  return { x: x + (left[0] + right[0]) / 2, y: y + (left[1] + right[1]) / 2 }
}

/** Shared Excalidraw v2 base properties for every element. */
function baseElement(skeleton, type, width, height, now, order) {
  const element = {
    id: String(skeleton.id ?? `el-${nonce()}`),
    type,
    x: Number.isFinite(skeleton.x) ? skeleton.x : 0,
    y: Number.isFinite(skeleton.y) ? skeleton.y : 0,
    width,
    height,
    angle: Number.isFinite(skeleton.angle) ? skeleton.angle : 0,
    strokeColor: skeleton.strokeColor ?? '#1e1e1e',
    backgroundColor: skeleton.backgroundColor ?? 'transparent',
    fillStyle: skeleton.fillStyle ?? 'solid',
    strokeWidth: skeleton.strokeWidth ?? 2,
    strokeStyle: skeleton.strokeStyle ?? 'solid',
    roughness: skeleton.roughness ?? 1,
    opacity: skeleton.opacity ?? 100,
    groupIds: Array.isArray(skeleton.groupIds) ? [...skeleton.groupIds] : [],
    frameId: skeleton.frameId ?? null,
    index: skeleton.index ?? indexKey(order),
    roundness: skeleton.roundness ?? null,
    seed: Number.isInteger(skeleton.seed) ? skeleton.seed : nonce(),
    version: Number.isInteger(skeleton.version) ? skeleton.version : 1,
    versionNonce: Number.isInteger(skeleton.versionNonce) ? skeleton.versionNonce : nonce(),
    isDeleted: skeleton.isDeleted === true,
    boundElements: Array.isArray(skeleton.boundElements) ? [...skeleton.boundElements] : [],
    updated: now,
    link: skeleton.link ?? null,
    locked: skeleton.locked === true,
  }
  if (skeleton.customData !== undefined) element.customData = skeleton.customData
  return element
}

/**
 * Convert Excalidraw element skeletons into full Excalidraw v2 elements.
 * @param skeletons - array of skeleton specs from `diagram.js`.
 * @returns array of Excalidraw v2 elements.
 */
export function convertToExcalidrawElements(skeletons) {
  if (!Array.isArray(skeletons) || skeletons.length === 0) return []
  const now = Date.now()
  const out = []
  const byId = new Map()
  let order = 0

  for (const skeleton of skeletons) {
    if (!skeleton || typeof skeleton !== 'object') continue
    const type = skeleton.type ?? 'rectangle'

    if (type === 'text') {
      const text = String(skeleton.text ?? '')
      const fontSize = skeleton.fontSize ?? 20
      const fontFamily = skeleton.fontFamily ?? 5
      const measured = measureText(text, fontSize)
      const width = Number.isFinite(skeleton.width) ? skeleton.width : measured.width
      const height = Number.isFinite(skeleton.height) ? skeleton.height : measured.height
      const el = {
        ...baseElement(skeleton, 'text', width, height, now, order++),
        text,
        fontSize,
        fontFamily,
        textAlign: skeleton.textAlign ?? 'left',
        verticalAlign: skeleton.verticalAlign ?? 'top',
        containerId: skeleton.containerId ?? null,
        originalText: skeleton.originalText ?? text,
        autoResize: true,
        lineHeight: skeleton.lineHeight ?? LINE_HEIGHT,
      }
      out.push(el)
      byId.set(el.id, el)
      continue
    }

    if (type === 'line' || type === 'arrow') {
      const points = Array.isArray(skeleton.points) && skeleton.points.length >= 2
        ? skeleton.points.map(pt => [Number(pt[0] ?? 0), Number(pt[1] ?? 0)])
        : [[0, 0], [Number(skeleton.width ?? 100), Number(skeleton.height ?? 0)]]
      const extent = pointsExtent(points)
      const el = {
        ...baseElement(skeleton, type, extent.width, extent.height, now, order++),
        points,
        lastCommittedPoint: null,
        startBinding: skeleton.startBinding ?? null,
        endBinding: skeleton.endBinding ?? null,
        startArrowhead: type === 'arrow' ? (skeleton.startArrowhead ?? null) : null,
        endArrowhead: type === 'arrow' ? (skeleton.endArrowhead === undefined ? 'arrow' : skeleton.endArrowhead) : null,
        ...(type === 'arrow' ? { elbowed: skeleton.elbowed === true } : { polygon: false }),
      }
      if (type === 'arrow') {
        // Resolve bindings against elements already created in this batch (deferred pass below handles forward refs).
        if (skeleton.start?.id) el._pendingStart = String(skeleton.start.id)
        if (skeleton.end?.id) el._pendingEnd = String(skeleton.end.id)
      }
      out.push(el)
      byId.set(el.id, el)

      if (skeleton.label && typeof skeleton.label.text === 'string' && skeleton.label.text !== '') {
        const labelText = skeleton.label.text
        const fontSize = skeleton.label.fontSize ?? 16
        const fontFamily = skeleton.label.fontFamily ?? 5
        const measured = measureText(labelText, fontSize)
        const mid = polylineMidpoint(el.x, el.y, points)
        const textId = `${el.id}:label`
        const textEl = {
          ...baseElement({
            id: textId,
            x: mid.x - measured.width / 2,
            y: mid.y - measured.height / 2,
            strokeColor: skeleton.label.strokeColor ?? el.strokeColor,
            backgroundColor: 'transparent',
            strokeWidth: 1,
            roughness: el.roughness,
            groupIds: el.groupIds,
          }, 'text', measured.width, measured.height, now, order++),
          text: labelText,
          fontSize,
          fontFamily,
          textAlign: skeleton.label.textAlign ?? 'center',
          verticalAlign: 'middle',
          containerId: el.id,
          originalText: labelText,
          autoResize: true,
          lineHeight: LINE_HEIGHT,
        }
        el.boundElements = [...el.boundElements, { id: textId, type: 'text' }]
        out.push(textEl)
        byId.set(textEl.id, textEl)
      }
      continue
    }

    if (type === 'image') {
      const width = Number.isFinite(skeleton.width) ? skeleton.width : 200
      const height = Number.isFinite(skeleton.height) ? skeleton.height : 200
      const el = {
        ...baseElement(skeleton, 'image', width, height, now, order++),
        strokeColor: 'transparent',
        fileId: skeleton.fileId ?? null,
        status: skeleton.status ?? 'saved',
        scale: Array.isArray(skeleton.scale) ? [...skeleton.scale] : [1, 1],
        crop: skeleton.crop ?? null,
      }
      out.push(el)
      byId.set(el.id, el)
      continue
    }

    // Container shapes: rectangle, ellipse, diamond.
    const width = Number.isFinite(skeleton.width) ? skeleton.width : 160
    const height = Number.isFinite(skeleton.height) ? skeleton.height : 64
    const el = baseElement(skeleton, type, width, height, now, order++)
    out.push(el)
    byId.set(el.id, el)

    if (skeleton.label && typeof skeleton.label.text === 'string' && skeleton.label.text !== '') {
      const labelText = skeleton.label.text
      const fontSize = skeleton.label.fontSize ?? 20
      const fontFamily = skeleton.label.fontFamily ?? 5
      const measured = measureText(labelText, fontSize)
      const textId = `${el.id}:label`
      const textEl = {
        ...baseElement({
          id: textId,
          x: el.x + (el.width - measured.width) / 2,
          y: el.y + (el.height - measured.height) / 2,
          strokeColor: skeleton.label.strokeColor ?? '#2b2d30',
          backgroundColor: 'transparent',
          strokeWidth: 1,
          roughness: el.roughness,
          groupIds: el.groupIds,
        }, 'text', measured.width, measured.height, now, order++),
        text: labelText,
        fontSize,
        fontFamily,
        textAlign: skeleton.label.textAlign ?? 'center',
        verticalAlign: skeleton.label.verticalAlign ?? 'middle',
        containerId: el.id,
        originalText: labelText,
        autoResize: true,
        lineHeight: LINE_HEIGHT,
      }
      el.boundElements = [...el.boundElements, { id: textId, type: 'text' }]
      out.push(textEl)
      byId.set(textEl.id, textEl)
    }
  }

  // Resolve deferred arrow bindings within this batch.
  for (const el of out) {
    if (el.type !== 'arrow') continue
    if (el._pendingStart !== undefined) {
      const target = byId.get(el._pendingStart)
      if (target !== undefined) {
        el.startBinding = { elementId: target.id, focus: 0, gap: 1 }
        if (!target.boundElements.some(b => b.id === el.id)) {
          target.boundElements = [...target.boundElements, { id: el.id, type: 'arrow' }]
        }
      }
      delete el._pendingStart
    }
    if (el._pendingEnd !== undefined) {
      const target = byId.get(el._pendingEnd)
      if (target !== undefined) {
        el.endBinding = { elementId: target.id, focus: 0, gap: 1 }
        if (!target.boundElements.some(b => b.id === el.id)) {
          target.boundElements = [...target.boundElements, { id: el.id, type: 'arrow' }]
        }
      }
      delete el._pendingEnd
    }
  }

  return out
}

/**
 * Normalise elements and repair container/arrow bindings.
 * @param elements - array of Excalidraw elements.
 * @param _local - unused local element map.
 * @param opts - `{ repairBindings?, refreshDimensions? }`.
 * @returns normalised element array.
 */
export function restoreElements(elements, _local = null, opts = {}) {
  if (!Array.isArray(elements)) return []
  const now = Date.now()
  const next = elements.map((raw, idx) => {
    const el = {
      angle: 0,
      strokeColor: '#1e1e1e',
      backgroundColor: 'transparent',
      fillStyle: 'solid',
      strokeWidth: 2,
      strokeStyle: 'solid',
      roughness: 1,
      opacity: 100,
      groupIds: [],
      frameId: null,
      roundness: null,
      seed: nonce(),
      version: 1,
      versionNonce: nonce(),
      isDeleted: false,
      boundElements: [],
      updated: now,
      link: null,
      locked: false,
      ...raw,
      index: indexKey(idx),
    }
    if (!Array.isArray(el.boundElements)) el.boundElements = []
    else el.boundElements = el.boundElements.filter(Boolean).map(entry => ({ ...entry }))
    if (el.type === 'text' && opts?.refreshDimensions === true) {
      const measured = measureText(el.text ?? el.originalText ?? '', el.fontSize ?? 20)
      el.width = measured.width
      el.height = measured.height
      if (el.lineHeight === undefined) el.lineHeight = LINE_HEIGHT
      if (el.autoResize === undefined) el.autoResize = true
    }
    return el
  })

  if (opts?.repairBindings !== true) return next

  const liveById = new Map()
  for (const el of next) {
    if (!el.isDeleted) liveById.set(el.id, el)
  }

  // Drop dangling boundElements pointing at missing/deleted elements, then
  // ensure every bound text & arrow is reflected on its target container.
  for (const el of next) {
    if (el.isDeleted) continue
    el.boundElements = el.boundElements.filter(ref => liveById.has(ref.id))
  }
  for (const el of next) {
    if (el.isDeleted) continue
    if (el.type === 'text' && el.containerId) {
      const owner = liveById.get(el.containerId)
      if (owner !== undefined) {
        if (!owner.boundElements.some(ref => ref.id === el.id)) {
          owner.boundElements.push({ id: el.id, type: 'text' })
        }
        if (owner.type === 'rectangle' || owner.type === 'ellipse' || owner.type === 'diamond') {
          el.x = owner.x + (owner.width - el.width) / 2
          el.y = owner.y + (owner.height - el.height) / 2
        }
      }
    }
    if (el.type === 'arrow') {
      for (const binding of [el.startBinding, el.endBinding]) {
        const targetId = binding?.elementId
        if (!targetId) continue
        const target = liveById.get(targetId)
        if (target !== undefined && !target.boundElements.some(ref => ref.id === el.id)) {
          target.boundElements.push({ id: el.id, type: 'arrow' })
        }
      }
    }
  }
  return next
}
