/**
 * Host half of `dsh-excalidraw-canvas`.
 *
 * Owns the canvas documents, the queue of pending agent operations, the HTTP
 * surface the browser half talks to, and the three agent tools. All geometry is
 * computed in the browser, where Excalidraw can measure text; this half only
 * validates intent and stores bytes.
 *
 * @module dsh-excalidraw-canvas
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Schema as z, defineTool } from './lib/host-runtime.js'
import { applyEdit as hostApplyEdit, buildDiagram as hostBuildDiagram, imageElements as hostImageElements, mergeDiagram as hostMergeDiagram } from './lib/host-diagram.js'
import { exportSceneHeadless } from './src/host/headless-export.js'
import { commitWithRetry } from './src/host/guarded-write.js'
import { parseMermaid } from './mermaid.js'

export const name = 'excalidraw'
export const inject = ['tools', 'webServer']

/** Model-facing configuration. */
export const Config = z.object({
  /** Directory holding the `.excalidraw` documents, relative to the workspace root. */
  directory: z.string().default('excalidraw'),
  /** Open the canvas panel in the browser after an agent draw. */
  openOnDraw: z.boolean().default(true),
  /** Milliseconds an agent write waits for the open panel to apply it. */
  applyTimeoutMs: z.number().default(8000),
  /** Milliseconds an export waits for the open panel to produce the file. */
  exportTimeoutMs: z.number().default(20000),
})

const ROUTE = '/plugins/dsh-excalidraw-canvas'
const FONT_ROUTE = `${ROUTE}/fonts`
const PACKAGE_DIR = dirname(fileURLToPath(import.meta.url))
const FONT_DIR = join(PACKAGE_DIR, 'assets', 'fonts')
const NAME_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,63}$/u
const SHAPES = ['rect', 'round', 'ellipse', 'diamond', 'text', 'start', 'end']
const COLORS = ['blue', 'green', 'red', 'yellow', 'violet', 'orange', 'teal', 'gray', 'white',
  'tintRed', 'tintYellow', 'tintGreen', 'tintBlue', 'tintOrange', 'tintViolet', 'tintTeal', 'tintGray']
const EDGE_COLORS = ['blue', 'green', 'red', 'yellow', 'violet', 'orange', 'teal', 'gray']
const MAX_BODY_BYTES = 32 * 1024 * 1024

/** A failure that carries the HTTP status the route answers with. */
class HttpError extends Error {
  /**
   * @param status - HTTP status code.
   * @param message - diagnostic text returned to the caller.
   */
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

/**
 * Resolve the one directory every canvas lives in.
 * @param ctx - plugin context, for the workspace's default directory.
 * @param config - resolved plugin configuration.
 * @returns absolute directory path.
 */
/**
 * The session's workspace root, or the process default when the session cannot be resolved.
 * @param ctx - plugin context.
 * @param sessionId - session whose workspace holds the document.
 * @returns the workspace directory and how it was found.
 */
function workspaceOf(ctx, config, sessionId) {
  const directories = ctx.get('workingDirectory')
  const defaultDirectory = directories?.defaultDirectory ?? process.cwd()
  if (typeof sessionId !== 'string' || sessionId === '' || directories === undefined) {
    return { root: defaultDirectory, source: 'default', detail: 'no session' }
  }
  try {
    const agent = ctx.get('agents')?.get?.(sessionId)
    if (agent === undefined || agent === null) {
      return { root: defaultDirectory, source: 'default', detail: 'no live agent for this session' }
    }
    return { root: directories.get(agent.session), source: 'session', detail: 'resolved' }
  } catch (error) {
    return { root: defaultDirectory, source: 'default', detail: `resolution failed: ${String(error?.message ?? error)}` }
  }
}

/**
 * The configured canvas folder inside one workspace.
 * @param workspace - workspace root.
 * @param config - resolved plugin configuration.
 * @returns the absolute canvas folder.
 */
function canvasFolder(workspace, config) {
  return resolve(workspace, config.directory)
}

/**
 * Resolve the document a browser or tool call means.
 *
 * Two spellings are accepted, because a conversation link carries a
 * workspace-relative path while the tools name a canvas in the canvas folder:
 * - `path` — any `.excalidraw` file inside the workspace, as
 *   `dsh-resource://file/session/<id>/<path>` spells it;
 * - `name` — a canvas in the configured folder, without the extension.
 * @param ctx - plugin context.
 * @param config - resolved plugin configuration.
 * @param request - `{ name }` or `{ path }`, plus the owning session.
 * @returns the resolved workspace, document, display name, and queue key.
 */
function resolveTarget(ctx, config, request) {
  const workspace = workspaceOf(ctx, config, request.session)
  const root = resolve(workspace.root)
  if (typeof request.path === 'string' && request.path.trim() !== '') {
    const raw = request.path.trim().replace(/\\/g, '/')
    // A configured folder may sit outside the workspace (one shared library for
    // every panel), and then its addresses are absolute. Accept those only when
    // they name a document in that folder; everything else stays workspace-relative.
    if (isAbsolute(raw)) {
      const file = resolve(raw)
      const folder = resolve(canvasFolder(root, config))
      if (file !== folder && !file.startsWith(folder + sep)) {
        throw new HttpError(400, 'path leaves the canvas folder')
      }
      if (extname(file).toLowerCase() !== '.excalidraw') throw new HttpError(400, 'not an .excalidraw document')
      return {
        workspace,
        root,
        file,
        name: basename(file).replace(/\.excalidraw$/i, ''),
        path: raw,
        key: file,
        session: request.session ?? null,
      }
    }
    const relative = raw.replace(/^\/+/, '')
    if (relative.split('/').includes('..')) throw new HttpError(400, 'path may not climb out of the workspace')
    const file = resolve(root, relative)
    if (file !== root && !file.startsWith(root + sep)) throw new HttpError(400, 'path leaves the workspace')
    if (extname(file).toLowerCase() !== '.excalidraw') throw new HttpError(400, 'not an .excalidraw document')
    return {
      workspace,
      root,
      file,
      name: basename(file).replace(/\.excalidraw$/i, ''),
      path: relative,
      key: file,
      session: request.session ?? null,
    }
  }
  const trimmed = String(request.name ?? '').trim().replace(/\.excalidraw$/i, '')
  if (!NAME_PATTERN.test(trimmed) || trimmed.includes('..')) {
    throw new HttpError(400, `invalid canvas name "${String(request.name)}"`)
  }
  const folder = canvasFolder(root, config)
  return {
    workspace,
    root,
    file: join(folder, `${trimmed}.excalidraw`),
    name: trimmed,
    path: `${config.directory}/${trimmed}.excalidraw`.replace(/\\/g, '/'),
    key: join(folder, `${trimmed}.excalidraw`),
    session: request.session ?? null,
  }
}

/**
 * List the canvases in one workspace's canvas folder.
 * @param ctx - plugin context.
 * @param config - resolved plugin configuration.
 * @param sessionId - owning session.
 * @returns the folder plus one entry per document.
 */
async function listCanvases(ctx, config, sessionId) {
  const workspace = workspaceOf(ctx, config, sessionId)
  const root = resolve(workspace.root)
  const folder = canvasFolder(root, config)
  let names = []
  try {
    names = (await readdir(folder)).filter(entry => entry.toLowerCase().endsWith('.excalidraw'))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const canvases = []
  for (const entry of names.sort()) {
    const name = entry.slice(0, -'.excalidraw'.length)
    const file = join(folder, entry)
    const document = await readDocument(file)
    const count = Array.isArray(document.scene?.elements)
      ? document.scene.elements.filter(element => element?.isDeleted !== true).length
      : 0
    canvases.push({
      name,
      path: `${config.directory}/${entry}`.replace(/\\/g, '/'),
      rev: document.rev,
      updatedAt: document.updatedAt,
      elementCount: count,
    })
  }
  return { workspace, root, folder, canvases }
}

/**
 * The resource address of a canvas document.
 *
 * A tab opened by a file link is keyed by this address, so the agent's open has
 * to name the same address or the sidebar opens a second tab for one file - two
 * editors saving the same document from underneath each other.
 * @param sessionId - the session whose workspace holds the file.
 * @param root - that workspace's root.
 * @param file - absolute document path.
 * @returns the `dsh-resource://file/session/<id>/<path>` address.
 */
function resourceAddressOf(sessionId, root, file) {
  const relative = file === root || !file.startsWith(root + sep) ? file : file.slice(root.length + 1)
  const encoded = relative
    .split(sep)
    .map(segment => encodeURIComponent(segment).replace(/%3A/gi, ':'))
    .join('/')
  return `dsh-resource://file/session/${encodeURIComponent(sessionId)}/${encoded}`
}

/**
 * Read a scene document and the revision that identifies its bytes.
 * @param file - absolute document path.
 * @returns the scene, or `exists: false` when the document is absent.
 */
async function readDocument(file) {
  let text
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return { exists: false, scene: null, rev: '0:0', updatedAt: null }
    throw error
  }
  const info = await stat(file)
  let scene
  try {
    scene = JSON.parse(text)
  } catch {
    throw new HttpError(500, `${file} is not valid JSON`)
  }
  return { exists: true, scene, rev: `${Math.round(info.mtimeMs)}:${info.size}`, updatedAt: info.mtimeMs }
}

/**
 * One queue per document, so two writers inside this process never interleave:
 * a Host-side (panel-closed) write and a browser save can arrive at once, and
 * the second must see the first's revision rather than race it to the rename.
 */
const documentLocks = new Map()

/**
 * Run one writer alone for a document.
 * @param file - absolute document path.
 * @param run - the write to perform.
 * @returns whatever `run` returns.
 */
async function withDocumentLock(file, run) {
  const prior = documentLocks.get(file) ?? Promise.resolve()
  let release
  const gate = new Promise(resolve => { release = resolve })
  const tail = prior.then(() => gate)
  documentLocks.set(file, tail)
  await prior
  try {
    return await run()
  } finally {
    release()
    tail.then(() => {
      if (documentLocks.get(file) === tail) documentLocks.delete(file)
    })
  }
}

/**
 * Replace a scene document atomically and report the new revision.
 *
 * `expectedRev` is an optimistic guard: the write only happens if the document
 * still looks the way the caller read it. It catches a panel save that lands
 * between a Host-side read and write, and an editor outside DSH altogether.
 * @param file - absolute document path.
 * @param scene - Excalidraw scene envelope.
 * @param expectedRev - revision the caller based its scene on, if it read one.
 * @returns the new revision string.
 */
async function writeDocument(file, scene, expectedRev) {
  return withDocumentLock(file, async () => {
    if (typeof expectedRev === 'string') {
      const current = await readDocument(file)
      const unchanged = expectedRev === '0:0' ? current.exists === false : current.rev === expectedRev
      if (!unchanged) throw new HttpError(409, 'the document changed on disk')
    }
    await mkdir(dirname(file), { recursive: true })
    const temporary = `${file}.${randomUUID()}.tmp`
    await writeFile(temporary, JSON.stringify(scene), 'utf8')
    await rename(temporary, file)
    const info = await stat(file)
    return `${Math.round(info.mtimeMs)}:${info.size}`
  })
}

/**
 * Read and parse a JSON request body.
 * @param request - Node incoming message.
 * @returns the parsed body, or `{}` for an empty body.
 */
async function readBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'request body too large')
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim() === '') return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new HttpError(400, 'request body is not valid JSON')
  }
}

/**
 * Answer one request with JSON.
 * @param response - Node server response.
 * @param status - HTTP status code.
 * @param value - JSON-serializable payload.
 */
function sendJson(response, status, value) {
  const body = Buffer.from(JSON.stringify(value), 'utf8')
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.length),
    'cache-control': 'no-store',
  })
  response.end(body)
}

/**
 * Serve one font file from the package's bundled assets.
 * @param request - Node incoming message.
 * @param response - Node server response.
 */
async function serveFont(request, response) {
  const path = decodeURIComponent((request.url ?? '').split('?')[0])
  const relative = (path.startsWith(FONT_ROUTE) ? path.slice(FONT_ROUTE.length) : path).replace(/^\/+/, '')
  if (relative === '' || relative.includes('..')) {
    response.writeHead(404)
    response.end()
    return
  }
  const file = join(FONT_DIR, relative)
  if (extname(file) !== '.woff2') {
    response.writeHead(404)
    response.end()
    return
  }
  try {
    const bytes = await readFile(file)
    response.writeHead(200, {
      'content-type': 'font/woff2',
      'content-length': String(bytes.length),
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    })
    response.end(bytes)
  } catch {
    response.writeHead(404)
    response.end()
  }
}

/**
 * Describe a scene as the compact summary the model reads.
 * @param scene - Excalidraw scene envelope.
 * @returns nodes, edges, and counts.
 */
function summarize(scene) {
  const elements = Array.isArray(scene?.elements) ? scene.elements.filter(element => element?.isDeleted !== true) : []
  const labels = new Map()
  for (const element of elements) {
    if (element.type === 'text' && element.containerId) {
      labels.set(element.containerId, element.originalText ?? element.text ?? '')
    }
  }
  const nodes = elements
    .filter(element => element.type !== 'text' && element.type !== 'arrow' && element.type !== 'line')
    .map(element => ({
      id: element.id,
      type: element.type,
      label: labels.get(element.id) ?? '',
      x: Math.round(element.x ?? 0),
      y: Math.round(element.y ?? 0),
      width: Math.round(element.width ?? 0),
      height: Math.round(element.height ?? 0),
    }))
  const edges = elements
    .filter(element => element.type === 'arrow' || element.type === 'line')
    .map(element => ({
      id: element.id,
      from: element.startBinding?.elementId ?? null,
      to: element.endBinding?.elementId ?? null,
      label: labels.get(element.id) ?? '',
    }))
  const texts = elements
    .filter(element => element.type === 'text' && !element.containerId)
    .map(element => ({ id: element.id, text: element.originalText ?? element.text ?? '' }))
  return { nodes, edges, texts, elementCount: elements.length }
}

/**
 * Render a summary as the text the model reads.
 * @param canvas - canvas name and revision.
 * @param summary - result of {@link summarize}.
 * @returns a compact multi-line description.
 */
function formatSummary(canvas, summary) {
  const lines = [`Canvas "${canvas.name}" (revision ${canvas.rev}, ${summary.elementCount} elements)`]
  if (summary.nodes.length > 0) {
    lines.push('nodes:')
    for (const node of summary.nodes) {
      lines.push(`- ${node.id} [${node.type}] "${node.label}" at (${node.x},${node.y}) ${node.width}x${node.height}`)
    }
  }
  if (summary.edges.length > 0) {
    lines.push('edges:')
    for (const edge of summary.edges) {
      const label = edge.label ? ` "${edge.label}"` : ''
      lines.push(`- ${edge.from ?? '?'} -> ${edge.to ?? '?'}${label}`)
    }
  }
  if (summary.texts.length > 0) {
    lines.push('texts:')
    for (const text of summary.texts) lines.push(`- ${text.id}: "${text.text}"`)
  }
  if (summary.elementCount === 0) lines.push('(empty canvas)')
  return lines.join('\n')
}

/**
 * Plugin entry: canvas storage, browser routes, and agent tools.
 * @param ctx - plugin context.
 * @param config - resolved configuration.
 * @returns when every registration is in place.
 */
export async function apply(ctx, config) {
  /** Pending operations per canvas name, with the waiters an agent call is blocked on. */
  const queues = new Map()
  /** Last timestamp an open browser panel polled `/api/ops` for a given canvas key. */
  const panelSeen = new Map()
  /** How recently a panel must have polled to be considered actively open on a canvas. */
  const PANEL_ACTIVE_MS = 3500
  /** Canvas names whose panel an agent asked the browser to open. */
  const openRequests = new Map()
  /** What the browser half reported about its own activation, newest last. */
  const clientLog = []
  /** Recent requests, so a failing browser call is diagnosable from the Host. */
  const requestLog = []

  /**
   * Record one handled request.
   * @param route - route path suffix.
   * @param detail - request identity and outcome.
   */
  const noteRequest = (route, detail) => {
    requestLog.push({ at: Date.now(), route, ...detail })
    while (requestLog.length > 24) requestLog.shift()
  }

  /**
   * Identity of one canvas: two sessions may each own an `excalidraw/flow` file,
   * so a queue and an open request are keyed by the resolved document, not by
   * the bare name the model used.
   * @param canvas - canvas name.
   * @param sessionId - session that owns the workspace, when known.
   * @returns the resolved root, the document path, and the queue key.
   */
  /**
   * Resolve a request (`{ name }` or `{ path }`) into one document identity.
   * @param request - name or workspace-relative path, plus its session.
   * @returns the resolution, including the queue key.
   */
  const identityOf = request => resolveTarget(ctx, config, request)

  /**
   * Read `name` / `path` / `session` off a query string or a request body.
   * @param source - URL search params or a parsed JSON body.
   * @returns the request shape the resolvers take.
   */
  const requestOf = source => {
    const read = key => (source instanceof URLSearchParams
      ? source.get(key) ?? undefined
      : (typeof source?.[key] === 'string' ? source[key] : undefined))
    return { name: read('name'), path: read('path'), session: read('session') }
  }

  /**
   * The queue record for one canvas key.
   * @param key - queue identity.
   * @returns its queue, created on demand.
   */
  const queueOf = (key) => {
    let queue = queues.get(key)
    if (queue === undefined) {
      queue = { ops: [], waiters: new Map() }
      queues.set(key, queue)
    }
    return queue
  }

  /**
   * Queue one operation for the browser half.
   * @param key - queue identity.
   * @param op - operation envelope for the browser.
   * @returns the operation id.
   */
  const enqueue = (key, op) => {
    const queue = queueOf(key)
    const entry = { id: randomUUID(), op, at: Date.now() }
    queue.ops.push(entry)
    return entry.id
  }

  /**
   * Ask the browser to show one canvas.
   * @param identity - resolved canvas identity.
   */
  const requestOpen = (identity) => {
    if (config.openOnDraw !== true) return
    const workspace = workspaceOf(ctx, config, identity.session)
    const address = identity.file === undefined || identity.session === undefined
      ? null
      : resourceAddressOf(identity.session, resolve(workspace.root), identity.file)
    openRequests.set(identity.key, {
      id: randomUUID(),
      name: identity.name,
      address,
      at: Date.now(),
      session: identity.session ?? null,
    })
  }

  /**
   * Wait until the browser reports the queued operations handled.
   * @param key - queue identity.
   * @param ids - operation ids to wait for.
   * @param timeoutMs - bound on the wait.
   * @returns whether the browser answered in time, and what it reported.
   */
  const waitForApply = (key, ids, timeoutMs) => {
    if (ids.length === 0) return Promise.resolve({ answered: true, detail: null })
    const queue = queueOf(key)
    return new Promise((resolveWait) => {
      const timer = setTimeout(() => {
        for (const id of ids) queue.waiters.delete(id)
        resolveWait({ answered: false, detail: null })
      }, timeoutMs)
      timer.unref?.()
      for (const id of ids) {
        queue.waiters.set(id, answer => {
          clearTimeout(timer)
          resolveWait({ answered: true, detail: answer?.detail ?? null, applied: answer?.applied !== false })
        })
      }
    })
  }

  /**
   * Record that the browser handled one batch of operations.
   * @param key - queue identity.
   * @param ids - operation ids the browser handled.
   * @param answer - what the browser reported, forwarded to the waiting tool.
   */
  const settle = (key, ids, answer) => {
    const queue = queues.get(key)
    if (queue === undefined) return
    const handled = new Set(ids)
    queue.ops = queue.ops.filter(entry => !handled.has(entry.id))
    for (const id of handled) {
      const waiter = queue.waiters.get(id)
      if (waiter === undefined) continue
      queue.waiters.delete(id)
      waiter(answer)
    }
  }

  // ---------------------------------------------------------------------------
  // Browser routes
  // ---------------------------------------------------------------------------
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: FONT_ROUTE,
    handler: (request, response) => serveFont(request, response),
  }), 'dsh-excalidraw-canvas: bundled fonts')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${ROUTE}/api/state`,
    handler: async (request, response) => {
      try {
        const url = new URL(request.url ?? '/', 'http://localhost')
        const session = url.searchParams.get('session') ?? undefined
        const listed = await listCanvases(ctx, config, session)
        sendJson(response, 200, {
          root: listed.folder,
          workspace: listed.root,
          resolution: listed.workspace,
          session: session ?? null,
          canvases: listed.canvases,
          client: clientLog[clientLog.length - 1] ?? null,
          clientLog,
          requestLog,
          open: [...openRequests.values()],
          pending: queues.size,
        })
      } catch (error) {
        sendJson(response, error.status ?? 500, { error: String(error.message ?? error) })
      }
    },
  }), 'dsh-excalidraw-canvas: canvas inventory')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${ROUTE}/api/hello`,
    handler: async (request, response) => {
      try {
        if (request.method !== 'POST') throw new HttpError(405, 'POST required')
        const body = await readBody(request)
        clientLog.push({
          at: Date.now(),
          stage: typeof body.stage === 'string' ? body.stage : 'unknown',
          error: typeof body.error === 'string' ? body.error.slice(0, 4000) : null,
          notes: body.notes !== undefined && body.notes !== null ? JSON.stringify(body.notes).slice(0, 2000) : null,
        })
        while (clientLog.length > 40) clientLog.shift()
        sendJson(response, 200, { ok: true })
      } catch (error) {
        sendJson(response, error.status ?? 500, { error: String(error.message ?? error) })
      }
    },
  }), 'dsh-excalidraw-canvas: client heartbeat')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${ROUTE}/api/scene`,
    handler: async (request, response) => {
      try {
        const url = new URL(request.url ?? '/', 'http://localhost')
        const identity = identityOf(requestOf(url.searchParams))
        const canvas = identity.name
        const document = await readDocument(identity.file)
        sendJson(response, 200, {
          name: canvas,
          exists: document.exists,
          rev: document.rev,
          updatedAt: document.updatedAt,
          scene: document.scene,
          ops: (queues.get(identity.key)?.ops ?? []).map(entry => entry.op),
          opIds: (queues.get(identity.key)?.ops ?? []).map(entry => entry.id),
        })
      } catch (error) {
        sendJson(response, error.status ?? 500, { error: String(error.message ?? error) })
      }
    },
  }), 'dsh-excalidraw-canvas: scene read')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${ROUTE}/api/save`,
    handler: async (request, response) => {
      try {
        if (request.method !== 'POST') throw new HttpError(405, 'POST required')
        const body = await readBody(request)
        const identity = identityOf(requestOf(body))
        const canvas = identity.name
        const file = identity.file
        const current = await readDocument(file)
        if (body.create === true && current.exists) {
          noteRequest('save', { name: canvas, session: body.session ?? null, status: 409, file, create: true })
          sendJson(response, 409, { error: `canvas "${canvas}" already exists`, exists: true, rev: current.rev })
          return
        }
        if (typeof body.baseRev === 'string' && body.baseRev !== current.rev && current.exists && body.baseRev !== '0:0') {
          noteRequest('save', { name: canvas, session: body.session ?? null, status: 409, file })
          sendJson(response, 409, {
            error: 'the document changed on disk',
            rev: current.rev,
            scene: current.scene,
          })
          return
        }
        // Pass the revision this save was based on: the lock covers an in-process
        // race, this covers a file edited outside DSH between the check and the write.
        const rev = await writeDocument(file, body.scene ?? { type: 'excalidraw', version: 2, source: 'dsh-excalidraw-canvas', elements: [] }, current.rev)
        noteRequest('save', { name: canvas, session: body.session ?? null, status: 200, file })
        sendJson(response, 200, { name: canvas, rev })
      } catch (error) {
        noteRequest('save', { status: error.status ?? 500, error: String(error.message ?? error) })
        sendJson(response, error.status ?? 500, { error: String(error.message ?? error) })
      }
    },
  }), 'dsh-excalidraw-canvas: scene save')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${ROUTE}/api/ops`,
    handler: async (request, response) => {
      try {
        if (request.method === 'GET') {
          const url = new URL(request.url ?? '/', 'http://localhost')
          const identity = identityOf(requestOf(url.searchParams))
          panelSeen.set(identity.key, Date.now())
          const queue = queues.get(identity.key)
          sendJson(response, 200, {
            ops: (queue?.ops ?? []).map(entry => ({ id: entry.id, op: entry.op })),
            open: [...openRequests.values()].filter(entry => entry.name === identity.name),
          })
          return
        }
        if (request.method !== 'POST') throw new HttpError(405, 'GET or POST required')
        const body = await readBody(request)
        const identity = identityOf(requestOf(body))
        if (body.ack === true) {
          settle(identity.key, Array.isArray(body.ids) ? body.ids.map(String) : [], {
            applied: body.applied !== false,
            detail: body.detail ?? null,
          })
          if (Array.isArray(body.openedIds)) {
            const handled = new Set(body.openedIds.map(String))
            for (const [key, value] of openRequests) if (handled.has(value.id)) openRequests.delete(key)
          }
        }
        sendJson(response, 200, { ok: true })
      } catch (error) {
        sendJson(response, error.status ?? 500, { error: String(error.message ?? error) })
      }
    },
  }), 'dsh-excalidraw-canvas: operation queue')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${ROUTE}/api/asset`,
    handler: async (request, response) => {
      try {
        if (request.method !== 'POST') throw new HttpError(405, 'POST required')
        const body = await readBody(request)
        const identity = identityOf(requestOf(body))
        const canvas = identity.name
        const root = dirname(identity.file)
        // jpg and jpeg are the same file on disk; the panel asks for `jpg`.
        const wanted = body.format === 'jpeg' ? 'jpg' : body.format
        const format = wanted === 'svg' || wanted === 'png' || wanted === 'jpg' ? wanted : undefined
        if (format === undefined) throw new HttpError(400, 'format must be png, jpg or svg')
        const encoded = typeof body.data === 'string' ? body.data : ''
        if (encoded === '') throw new HttpError(400, 'data is empty')
        const bytes = Buffer.from(encoded, 'base64')
        const file = join(root, `${canvas}.${format}`)
        await mkdir(root, { recursive: true })
        await writeFile(file, bytes)
        sendJson(response, 200, { path: file, bytes: bytes.length })
      } catch (error) {
        sendJson(response, error.status ?? 500, { error: String(error.message ?? error) })
      }
    },
  }), 'dsh-excalidraw-canvas: export asset')

  // The authoring conventions ship as a runtime skill: a skill directory on disk
  // is only discovered when the filesystem provider is mounted and configured,
  // while this registration reaches every agent that has `ctx.skills`.
  ctx.inject(['skills'], (owner) => {
    const skills = owner.get('skills')
    if (skills === undefined) return
    let content
    try {
      content = readFileSync(join(PACKAGE_DIR, 'skills', 'excalidraw-diagrams.md'), 'utf8')
        .replace(/^---[\s\S]*?---\s*/, '')
    } catch {
      return
    }
    owner.effect(() => skills.register({
      name: 'excalidraw-diagrams',
      description: 'Author Excalidraw diagrams in the DSH canvas panel with the excalidraw_* tools: diagrams '
        + 'that argue instead of labelling boxes, evidence over placeholders, container discipline, five layouts '
        + '(flow, tree, radial, timeline, matrix), pasting a Mermaid flowchart, clean vs hand-drawn style, '
        + 'edge-attached arrows, screenshot rows, and the draw/export/inspect loop.',
      whenToUse: 'The user asks to draw, sketch, diagram, or update a flow, architecture, sequence, concept, '
        + 'mind map, org chart, timeline or comparison grid in the Excalidraw canvas panel, pastes a Mermaid '
        + 'diagram to visualize, refers to an existing canvas, or asks to arrange screenshots or images on the '
        + 'canvas.',
      source: 'runtime',
      content,
    }), 'dsh-excalidraw-canvas: diagram skill')
  })

  // ---------------------------------------------------------------------------
  // Agent tools
  // ---------------------------------------------------------------------------
  const nodeShape = {
    type: 'object',
    additionalProperties: false,
    properties: {
      id: { type: 'string', required: true, description: 'Stable node id, also the element id used by later edits.' },
      label: { type: 'string', required: true, description: 'Text shown inside the node; wrap with \\n for several lines.' },
      shape: { type: 'string', enum: SHAPES, description: 'rect (default), round, ellipse, diamond, or text for a bare label.' },
      color: { type: 'string', enum: COLORS, description: 'Fill accent of the node.' },
      x: { type: 'number', description: 'Explicit x in scene coordinates; omit to place automatically.' },
      y: { type: 'number', description: 'Explicit y in scene coordinates; omit to place automatically.' },
      width: { type: 'number', description: 'Explicit width; omit to size from the label.' },
      height: { type: 'number', description: 'Explicit height; omit to size from the label.' },
      fontSize: {
        type: 'number',
        description: 'Label size in scene units, default 20. Use 28-32 for a hero node and 14-16 for a '
          + 'detail, so typography carries the hierarchy instead of extra boxes.',
      },
      fields: {
        type: 'array',
        description: 'ER layout only (`layout: "er"`): structured columns/attributes shown inside an entity table card.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            name: { type: 'string', required: true, description: 'Column or attribute name (e.g. "user_id").' },
            type: { type: 'string', description: 'Optional data type right-aligned in the row (e.g. "bigint", "varchar").' },
            key: { type: 'string', enum: ['PK', 'FK', 'UK'], description: 'Optional key badge on the left (PK, FK, or UK).' },
          },
        },
      },
      description: {
        type: 'string',
        description: 'Optional secondary text: state actions in `state` layout (e.g. "entry / 锁定库存"), or right-side metric/explanation callout in `funnel`/`pyramid` layouts.',
      },
      quadrant: {
        type: 'integer',
        description: 'Quadrant layout only (`layout: "quadrant"`): fallback quadrant 1..4 (1 top-right, 2 top-left, 3 bottom-left, 4 bottom-right) when x/y are omitted.',
      },
      start: {
        type: 'string',
        description: 'Gantt layout only (`layout: "gantt"`): task start as a YYYY-MM-DD date or numeric timeline offset (e.g. "0" or "2026-07-01").',
      },
      end: {
        type: 'string',
        description: 'Gantt layout only (`layout: "gantt"`): task end as a YYYY-MM-DD date or numeric timeline offset; equal to `start` (or `shape: "diamond"`) draws a milestone.',
      },
      section: {
        type: 'string',
        description: 'Gantt layout only (`layout: "gantt"`): optional swimlane/track name grouping tasks in the left column.',
      },
      stereotype: {
        type: 'string',
        description: 'Class layout only (`layout: "class"`): optional UML stereotype above the class name (e.g. "interface", "abstract", "service").',
      },
      attributes: {
        type: 'array',
        items: { type: 'string' },
        description: 'Class layout only (`layout: "class"`): attribute rows shown in the middle compartment (e.g. ["- repo: OrderRepo"]).',
      },
      methods: {
        type: 'array',
        items: { type: 'string' },
        description: 'Class layout only (`layout: "class"`): method rows shown in the bottom compartment (e.g. ["+ createOrder(req): Order"]).',
      },
    },
  }

  const edgeShape = {
    type: 'object',
    additionalProperties: false,
    properties: {
      from: { type: 'string', required: true, description: 'Source node id (or left participant id for a sequence note).' },
      to: { type: 'string', required: true, description: 'Target node id (or right participant id for a sequence note).' },
      label: { type: 'string', description: 'Text on the edge.' },
      note: { type: 'string', description: 'Sequence layout only: draw a spanning pastel note pill across from..to instead of an arrow.' },
      phase: { type: 'string', description: 'Sequence layout only: optional phase id (matching an entry in `phases`) grouping contiguous steps inside a soft tinted frame.' },
      cardinality: {
        type: 'string',
        enum: ['1:1', '1:N', 'N:1', 'N:M', '1:0..N', '0..N:1', '1:1..N', '1..N:1', '1..N:1..N'],
        description: 'ER layout only (`layout: "er"`): crow\'s foot cardinality rendered at both ends (defaults to "1:N").',
      },
      relation: {
        type: 'string',
        enum: ['inheritance', 'implementation', 'composition', 'aggregation', 'dependency', 'association'],
        description: 'Class layout only (`layout: "class"`): UML relationship marker (triangle_outline, dashed triangle_outline, filled/outline diamond, dashed/solid arrow).',
      },
      dashed: { type: 'boolean', description: 'Draw the edge dashed (e.g. return arrows in sequence or optional relations in ER).' },
      arrow: { type: 'string', enum: ['end', 'both', 'none'], description: 'Arrowheads; defaults to end.' },
      color: { type: 'string', enum: EDGE_COLORS, description: 'Optional accent colour for the arrow stroke (or note pill fill in sequence layout).' },
    },
  }

  /**
   * Identify an image by its leading bytes.
   *
   * Only the four types DSH accepts as attachments travel: a canvas that holds
   * anything else would render a placeholder for every viewer but the author.
   * @param raw - the file's bytes.
   * @returns the mime type, or undefined when it is not a supported image.
   */
  const sniffImage = (raw) => {
    if (raw.length >= 24 && raw[0] === 0x89 && raw[1] === 0x50 && raw[2] === 0x4e && raw[3] === 0x47) return 'image/png'
    if (raw.length >= 3 && raw[0] === 0xff && raw[1] === 0xd8 && raw[2] === 0xff) return 'image/jpeg'
    if (raw.length >= 6 && raw.subarray(0, 3).toString('latin1') === 'GIF') return 'image/gif'
    if (raw.length >= 16 && raw.subarray(0, 4).toString('latin1') === 'RIFF' && raw.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
    return undefined
  }

  /**
   * Pixel size of a supported image, read from its header.
   *
   * The aspect ratio is all the layout needs, so this reads the smallest amount
   * of header that carries it instead of decoding the picture.
   * @param raw - the file's bytes.
   * @param mimeType - the type `sniffImage` reported.
   * @returns `{ width, height }` in pixels, or undefined when unreadable.
   */
  const imageSize = (raw, mimeType) => {
    if (mimeType === 'image/png') return { width: raw.readUInt32BE(16), height: raw.readUInt32BE(20) }
    if (mimeType === 'image/gif') return { width: raw.readUInt16LE(6), height: raw.readUInt16LE(8) }
    if (mimeType === 'image/jpeg') {
      let offset = 2
      while (offset + 9 < raw.length) {
        if (raw[offset] !== 0xff) {
          offset += 1
          continue
        }
        const marker = raw[offset + 1]
        const length = raw.readUInt16BE(offset + 2)
        // SOF0..SOF3 carry the frame size; the other markers only carry metadata.
        if (marker >= 0xc0 && marker <= 0xc3) {
          return { height: raw.readUInt16BE(offset + 5), width: raw.readUInt16BE(offset + 7) }
        }
        if (length < 2) return undefined
        offset += 2 + length
      }
      return undefined
    }
    // WebP: VP8X stores canvas size - 1, VP8 the visible frame, VP8L a packed pair.
    const chunk = raw.subarray(12, 16).toString('latin1')
    if (chunk === 'VP8X') {
      return { width: raw.readUIntLE(24, 3) + 1, height: raw.readUIntLE(27, 3) + 1 }
    }
    if (chunk === 'VP8 ') {
      return { width: raw.readUInt16LE(26) & 0x3fff, height: raw.readUInt16LE(28) & 0x3fff }
    }
    if (chunk === 'VP8L') {
      const bits = raw.readUInt32LE(21)
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
    }
    return undefined
  }

  /**
   * Locate an image a conversation message referenced by its `sha256:` id.
   *
   * DSH stores attachments content-addressed under the profile's attachment
   * root, so the id alone names the file: an image the user pasted is readable
   * without asking them for a path. Both the normalized-image store and the
   * verbatim one are checked, and a miss is reported rather than guessed at.
   * @param attachmentId - `sha256:<hex>` as printed in the conversation.
   * @returns an absolute path, or undefined when nothing is stored under it.
   */
  const attachmentPath = async (attachmentId) => {
    const digest = String(attachmentId).trim().replace(/^sha256:/, '')
    if (!/^[0-9a-f]{64}$/i.test(digest)) return undefined
    const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
    const shard = digest.slice(0, 2)
    const candidates = [
      join(home, 'attachments', 'v1', 'objects', shard, digest),
      join(home, 'attachments', 'v1', 'file-objects', shard, digest),
    ]
    for (const candidate of candidates) {
      try {
        await stat(candidate)
        return candidate
      } catch {
        // Try the next store; a miss is the normal case for the other one.
      }
    }
    return undefined
  }

  /**
   * Place images as a strip or a grid with one gap between every pair.
   *
   * Widths follow from a shared height, so a row of screenshots of different
   * shapes still lines up on both edges. The block is centred on `centreX` and
   * starts at `topY`.
   * @param sizes - `{ width, height }` in pixels, in the wanted order.
   * @param options - `{ height, gap, columns, centreX, topY }`.
   * @returns one `{ x, y, width, height }` per image.
   */
  const layoutImages = (sizes, options) => {
    const height = options.height
    const gap = options.gap
    const columns = Math.max(1, Math.min(sizes.length, options.columns ?? sizes.length))
    const widths = sizes.map(size => Math.round(height * (size.width / size.height) * 10) / 10)
    const rows = []
    for (let index = 0; index < widths.length; index += columns) rows.push(widths.slice(index, index + columns))
    const widest = Math.max(...rows.map(row => row.reduce((sum, width) => sum + width, 0) + gap * (row.length - 1)))
    const boxes = []
    let y = options.topY
    for (const row of rows) {
      let x = options.centreX - (row.reduce((sum, width) => sum + width, 0) + gap * (row.length - 1)) / 2
      for (const width of row) {
        boxes.push({ x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, width, height })
        x += width + gap
      }
      y += height + gap
    }
    return { boxes, width: widest, height: rows.length * height + gap * (rows.length - 1) }
  }

  /**
   * Queue a diagram operation and report what the browser did.
   * @param canvas - canvas name.
   * @param op - diagram operation.
   * @param timeoutMs - how long to wait for the browser.
   * @returns whether the browser applied it.
   */
  /**
   * Turn a browser answer into the tool's canonical result.
   * @param outcome - `{ answered, applied, detail }` from the browser.
   * @param canvas - canvas name.
   * @param copy - the three sentences for done, refused, and queued.
   * @returns the declared tool value.
   */
  const describeOutcome = (outcome, canvas, copy) => {
    if (outcome?.applied === true) return { applied: true, summary: copy.done }
    if (outcome?.answered === true) {
      const reason = outcome.detail?.error
      return {
        applied: false,
        summary: `${copy.failed}${reason === undefined ? '' : `: ${reason}`}. Canvas "${canvas}" was not changed.`,
      }
    }
    return { applied: false, summary: copy.queued }
  }

  /** Whether an open browser panel is currently polling this exact canvas. */
  const isPanelActive = key => (Date.now() - (panelSeen.get(key) ?? 0)) < PANEL_ACTIVE_MS

  /**
   * Execute a write operation directly on the Host in pure Node.js when no
   * browser panel is actively open on that canvas.
   * @param identity - resolved canvas identity.
   * @param op - draw / edit / images / clear operation.
   * @returns canonical dispatch outcome.
   */
  const applyOnHost = async (identity, op) => {
    // Read-transform-write with a retry: a panel save or an outside editor can
    // change the file between the read and the write, and its change is merged
    // into rather than replaced (see src/host/guarded-write.js).
    const committed = await commitWithRetry({
      read: () => readDocument(identity.file),
      write: (scene, rev) => writeDocument(identity.file, scene, rev),
      build: existing => applyOnHostOnce(identity, op, existing),
      attempts: 2,
    })
    if (committed.ok === true) {
      return { answered: true, applied: true, detail: committed.detail, background: true, attempts: committed.attempts }
    }
    return {
      answered: true,
      applied: false,
      detail: { ...(committed.detail ?? {}), error: String(committed.error?.message ?? committed.error) },
      background: true,
      attempts: committed.attempts,
    }
  }

  /**
   * Turn the document on disk into the scene a background operation produces.
   * @param identity - resolved canvas identity.
   * @param op - draw / edit / images / clear operation.
   * @param existing - the document as it was read, with its revision.
   * @returns `{ scene, detail }`, or throws a 409 to ask for a retry.
   */
  const applyOnHostOnce = async (identity, op, existing) => {
    const baseScene = existing.exists && existing.scene !== null
      ? existing.scene
      : {
        type: 'excalidraw',
        version: 2,
        source: 'dsh-excalidraw-canvas',
        elements: [],
        appState: {
          viewBackgroundColor: '#ffffff',
          gridSize: null,
          currentItemFontFamily: 5,
          currentItemRoughness: 1,
          currentItemRoundness: 'round',
        },
        files: {},
      }
    let elements = Array.isArray(baseScene.elements) ? baseScene.elements : []
    const files = { ...(baseScene.files ?? {}) }
    const detail = { changed: 0, matched: 0, removed: 0, added: 0, nodes: 0, arrows: 0, error: null }
    const theme = baseScene.appState?.viewBackgroundColor === '#121212' ? 'dark' : 'light'

    try {
      if (op.kind === 'draw') {
        const live = elements.filter(element => !element?.isDeleted)
        elements = op.mode === 'merge' ? hostMergeDiagram(live, op, theme) : hostBuildDiagram(op, theme)
        detail.nodes = (op.nodes ?? []).length
        detail.arrows = (op.edges ?? []).length
      } else if (op.kind === 'edit') {
        const live = elements.filter(element => !element?.isDeleted)
        const result = hostApplyEdit(live, op, theme)
        elements = result.elements
        detail.changed = result.detail.changed
        detail.matched = result.detail.matched
        detail.removed = result.detail.removed
        detail.added = result.detail.added
        if (typeof result.detail.rerouted === 'number') detail.rerouted = result.detail.rerouted
      } else if (op.kind === 'images') {
        for (const fileEntry of op.files ?? []) {
          if (fileEntry?.id) files[fileEntry.id] = fileEntry
        }
        const added = hostImageElements(op.placements ?? [])
        elements = [...elements, ...added]
        detail.added = added.length
      } else if (op.kind === 'clear') {
        elements = []
      }
      const nextScene = {
        ...baseScene,
        type: 'excalidraw',
        version: 2,
        source: baseScene.source ?? 'dsh-excalidraw-canvas',
        elements,
        files,
      }
      return { scene: nextScene, detail }
    } catch (error) {
      detail.error = String(error?.message ?? error)
      throw error
    }
  }

  const dispatch = async (canvas, op, timeoutMs, session) => {
    const identity = identityOf({ name: canvas, session })
    if (isPanelActive(identity.key)) {
      const id = enqueue(identity.key, op)
      requestOpen(identity)
      const outcome = await waitForApply(identity.key, [id], timeoutMs)
      if (outcome.answered === true) return outcome
      // Panel closed mid-flight: drop the unanswered queue entry and finish on Host.
      settle(identity.key, [id], { applied: false, detail: null })
    }
    const outcome = await applyOnHost(identity, op)
    requestOpen(identity)
    return outcome
  }

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'excalidraw_read',
    description:
      'Read an Excalidraw canvas from the workspace, or list the canvases that exist. '
      + 'Returns every node id, label, shape and position plus the arrows between them, so a later '
      + 'excalidraw_edit can name what it changes. Omit `name` to list canvases.',
    parameters: {
      name: { type: 'string', description: 'Canvas name without the .excalidraw extension.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          summary: { type: 'string', required: true },
          canvases: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string', required: true },
                elementCount: { type: 'integer', required: true },
              },
            },
          },
          nodes: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                label: { type: 'string', required: true },
                x: { type: 'integer', required: true },
                y: { type: 'integer', required: true },
              },
            },
          },
          edges: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                from: { type: 'string', required: true },
                to: { type: 'string', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.summary }],
    },
    async execute(args, exec) {
      const session = exec?.agent?.session?.id
      if (args.name === undefined || args.name.trim() === '') {
        const listed = await listCanvases(ctx, config, session)
        const canvases = listed.canvases.map(canvas => ({ name: canvas.name, elementCount: canvas.elementCount }))
        const summary = canvases.length === 0
          ? `No canvases yet in ${listed.folder}. Create one with excalidraw_draw.`
          : `Canvases in ${listed.folder}:\n${canvases.map(canvas => `- ${canvas.name} (${canvas.elementCount} elements)`).join('\n')}`
        return { summary, canvases, nodes: [], edges: [] }
      }
      const target = resolveTarget(ctx, config, { name: args.name, session })
      const canvas = target.name
      const document = await readDocument(target.file)
      if (!document.exists) {
        return {
          summary: `Canvas "${canvas}" does not exist. Create it with excalidraw_draw.`,
          canvases: [],
          nodes: [],
          edges: [],
        }
      }
      const summary = summarize(document.scene)
      return {
        summary: formatSummary({ name: canvas, rev: document.rev }, summary),
        canvases: [{ name: canvas, elementCount: summary.elementCount }],
        nodes: summary.nodes.map(node => ({ id: node.id, label: node.label, x: node.x, y: node.y })),
        edges: summary.edges.map(edge => ({ from: edge.from ?? '', to: edge.to ?? '' })),
      }
    },
  })), 'dsh-excalidraw-canvas: read tool')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'excalidraw_draw',
    description:
      'Draw a diagram on an Excalidraw canvas in the DSH right sidebar. Give nodes with ids and labels plus '
      + 'arrows between those ids; the layout, sizing, and arrow attachment are computed automatically in the '
      + 'browser, so do not compute coordinates unless you want to place something precisely. '
      + '`mode: replace` (default) redraws the whole canvas, `merge` adds to what is there. '
      + 'The panel opens by itself and shows the result. '
      + 'Rules that keep the picture readable: never draw a retry loop (a cycle edge is routed around the '
      + 'outside and looks cramped) - end that branch in a node whose label states the action, such as '
      + '"提示：密码错误\\n返回重试"; use `diamond` only for a yes/no question, one short line, with '
      + 'width 320 and height 150; label branch arrows "是"/"否"; leave x/y out so the layout decides.',
    parameters: {
      name: { type: 'string', required: true, description: 'Canvas name, for example "checkout-architecture".' },
      title: { type: 'string', description: 'Optional centered heading drawn above the diagram.' },
      subtitle: { type: 'string', description: 'Optional muted subtitle centered below the title (e.g. "过去的问题 -> 新工作流 -> 最终效果").' },
      direction: { type: 'string', enum: ['TB', 'LR'], description: 'Flow or group direction: TB top-to-bottom (default, stacked bands) or LR left-to-right (side-by-side columns).' },
      mode: { type: 'string', enum: ['replace', 'merge'], description: 'replace clears the canvas first (default); merge keeps existing content.' },
      style: {
        type: 'string',
        enum: ['handdrawn', 'clean'],
        description: 'handdrawn (default) uses Excalidraw sketch lines (roughness 1), rounded cards, and the '
          + 'Excalifont + Xiaolai handwriting typeface for warm, approachable diagrams. Use clean (roughness 0, '
          + 'sans-serif, sharp corners) only when the user explicitly asks for a crisp straight-line diagram.',
      },
      layout: {
        type: 'string',
        enum: ['flow', 'tree', 'radial', 'timeline', 'matrix', 'sequence', 'er', 'swimlane', 'state', 'class', 'mindmap', 'quadrant', 'gantt', 'funnel', 'pyramid'],
        description: 'How to place the nodes: flow (default), tree, radial, timeline, matrix, sequence (participants + lifelines + notes/phases), '
          + 'er (entity table cards + crow\'s foot), swimlane (cross-functional role lanes + orthogonal elbows), state (start/end + bowed bidirectional arrows), '
          + 'class (3-compartment UML cards + native UML arrowheads), mindmap (XMind-style curved branches), quadrant (2x2 axes + scatter pills), '
          + 'gantt (section tracks + timeline bars + milestones), funnel (conversion trapezoids + callouts), pyramid (apex-to-base hierarchy + callouts).',
      },
      quadrants: {
        type: 'array',
        items: { type: 'string' },
        description: 'Quadrant layout only: up to 4 quadrant titles in order [Q1 top-right, Q2 top-left, Q3 bottom-left, Q4 bottom-right].',
      },
      xAxis: {
        type: 'array',
        items: { type: 'string' },
        description: 'Quadrant layout only: [lowLabel, highLabel] for the horizontal X axis.',
      },
      yAxis: {
        type: 'array',
        items: { type: 'string' },
        description: 'Quadrant layout only: [lowLabel, highLabel] for the vertical Y axis.',
      },
      ticks: {
        type: 'array',
        items: { type: 'string' },
        description: 'Gantt layout only: optional timeline header labels (e.g. ["W1", "W2", "W3", "W4", "W5", "W6"]).',
      },
      today: {
        type: 'string',
        description: 'Gantt layout only: optional vertical marker position (YYYY-MM-DD or number) showing current progress.',
      },
      todayLabel: {
        type: 'string',
        description: 'Gantt layout only: optional caption above the `today` marker line (defaults to "当前").',
      },
      phases: {
        type: 'array',
        description: 'Sequence layout only: soft pastel background frames wrapping contiguous steps in `edges` that '
          + 'carry matching `phase` ids, with the phase label shown cleanly at the top-left of each frame.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string', required: true, description: 'Phase id referenced by `edges[].phase`.' },
            label: { type: 'string', required: true, description: 'Phase heading shown at top-left (e.g. "阶段1: 初始请求").' },
            color: {
              type: 'string',
              enum: ['tintRed', 'tintYellow', 'tintGreen', 'tintBlue', 'tintOrange', 'tintViolet', 'tintTeal', 'tintGray'],
              description: 'Soft background tint for the phase frame; defaults to tintGray.',
            },
          },
        },
      },
      columns: {
        type: 'integer',
        description: 'Grid width for layout "matrix"; defaults to the square root of the node count.',
      },
      groups: {
        type: 'array',
        description: 'Labelled tinted containers that hold nodes: with direction "TB" (default) bands stack vertically '
          + 'for layered architectures; with direction "LR" columns sit side-by-side of equal height for stage/comparison '
          + 'cards (e.g. Problem -> Workflow -> Result). Chips without an explicit color inherit a soft near-white fill '
          + 'with their container\'s border accent. The container and its chips share one Excalidraw group. An arrow may '
          + 'point at "<id>" or "group:<id>" to land on the container edge.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string', required: true, description: 'Group id, referenced as "<id>" or "group:<id>" by arrows.' },
            label: { type: 'string', description: 'Centered heading shown at the top of the container.' },
            children: {
              type: 'array',
              items: { type: 'string' },
              description: 'Node ids inside the container, in reading order (may be omitted on a parent container that only holds nested child groups).',
            },
            parent: {
              type: 'string',
              description: 'Optional parent group id for 2-level nested architecture zones (e.g. a subnet inside a VPC).',
            },
            side: {
              type: 'string',
              enum: ['left', 'right'],
              description: 'Optional full-height spanning sidebar placed beside the main vertical band stack (e.g. Observability / Security).',
            },
            columns: {
              type: 'integer',
              description: 'Chips per row inside the container; defaults to one row in TB mode and 1 column in LR mode.',
            },
            width: {
              type: 'number',
              description: 'Explicit container width. In TB mode, every band shares the widest band\'s width unless pinned.',
            },
            color: {
              type: 'string',
              enum: ['tintRed', 'tintYellow', 'tintGreen', 'tintBlue', 'tintOrange', 'tintViolet', 'tintTeal', 'tintGray'],
              description: 'Soft pastel fill and border of the container; defaults to tintGray.',
            },
            x: { type: 'number', description: 'Explicit container x in scene coordinates.' },
            y: { type: 'number', description: 'Explicit container y in scene coordinates.' },
          },
        },
      },
      animate: {
        type: 'boolean',
        description: 'Write excalidraw-animate order metadata: title first, then one wave per rank, then the '
          + 'arrows. The canvas itself does not play it; it is for exporting through excalidraw-animate.',
      },
      animateDuration: {
        type: 'integer',
        description: 'Milliseconds each animated element takes to appear; default 500.',
      },
      nodes: { type: 'array', required: true, description: 'Boxes to draw.', items: nodeShape },
      edges: { type: 'array', description: 'Arrows between node ids.', items: edgeShape },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          applied: { type: 'boolean', required: true },
          summary: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.summary }],
    },
    async execute(args, exec) {
      const { name: canvas } = resolveTarget(ctx, config, { name: args.name, session: exec?.agent?.session?.id })
      // An arrow may point at a node or at a band, so both names are legal.
      const ids = new Set(args.nodes.map(node => node.id))
      for (const group of args.groups ?? []) {
        ids.add(group.id)
        ids.add(`group:${group.id}`)
      }
      for (const edge of args.edges ?? []) {
        if (!ids.has(edge.from) && !(args.mode === 'merge')) throw new Error(`edge references unknown node "${edge.from}"`)
        if (!ids.has(edge.to) && !(args.mode === 'merge')) throw new Error(`edge references unknown node "${edge.to}"`)
      }
      const outcome = await dispatch(canvas, {
        kind: 'draw',
        mode: args.mode ?? 'replace',
        direction: args.direction ?? (args.layout === 'er' || args.layout === 'swimlane' || args.layout === 'state' ? 'LR' : 'TB'),
        style: args.style ?? null,
        layout: args.layout ?? 'flow',
        ...(args.columns === undefined ? {} : { columns: args.columns }),
        ...((args.groups ?? []).length === 0 ? {} : { groups: args.groups }),
        ...((args.phases ?? []).length === 0 ? {} : { phases: args.phases }),
        ...(args.quadrants === undefined ? {} : { quadrants: args.quadrants }),
        ...(args.xAxis === undefined ? {} : { xAxis: args.xAxis }),
        ...(args.yAxis === undefined ? {} : { yAxis: args.yAxis }),
        ...(args.ticks === undefined ? {} : { ticks: args.ticks }),
        ...(args.today === undefined ? {} : { today: args.today }),
        ...(args.todayLabel === undefined ? {} : { todayLabel: args.todayLabel }),
        animate: args.animate === true,
        ...(args.animateDuration === undefined ? {} : { animateDuration: args.animateDuration }),
        title: args.title ?? null,
        subtitle: args.subtitle ?? null,
        nodes: args.nodes,
        edges: args.edges ?? [],
      }, config.applyTimeoutMs, exec?.agent?.session?.id)
      const nodes = outcome?.detail?.nodes ?? args.nodes.length
      const arrows = outcome?.detail?.arrows ?? (args.edges ?? []).length
      return describeOutcome(outcome, canvas, {
        done: `Drew ${nodes} nodes and ${arrows} arrows on canvas "${canvas}".`,
        failed: 'The open Excalidraw panel refused the operation',
        queued: `Queued the diagram for canvas "${canvas}"; it is drawn as soon as the Excalidraw panel is open.`,
      })
    },
  })), 'dsh-excalidraw-canvas: draw tool')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'excalidraw_mermaid',
    description:
      'Convert a Mermaid diagram into a hand-drawn Excalidraw diagram on the canvas. Supports all 8 major Mermaid '
      + 'diagram types: `flowchart`/`graph`, `sequenceDiagram`, `erDiagram`, `stateDiagram`/`stateDiagram-v2`, '
      + '`classDiagram`, `mindmap`, `quadrantChart`, and `gantt`. Parsed on the Host so unsupported types return a clear error.',
    parameters: {
      name: { type: 'string', required: true, description: 'Canvas name without the extension.' },
      mermaid: { type: 'string', required: true, description: 'The Mermaid source, code fences allowed.' },
      title: { type: 'string', description: 'Optional heading above the diagram.' },
      direction: {
        type: 'string',
        enum: ['TB', 'LR'],
        description: 'Override the direction written in the Mermaid header.',
      },
      layout: {
        type: 'string',
        enum: ['flow', 'tree', 'radial', 'timeline', 'matrix', 'sequence', 'er', 'swimlane', 'state', 'class', 'mindmap', 'quadrant', 'gantt', 'funnel', 'pyramid'],
        description: 'Placement strategy; automatically inferred from the Mermaid diagram type when omitted.',
      },
      columns: { type: 'integer', description: 'Grid width when layout is "matrix".' },
      style: {
        type: 'string',
        enum: ['handdrawn', 'clean'],
        description: 'Line style; handdrawn (default) gives the Excalidraw sketch look, clean uses straight lines.',
      },
      mode: {
        type: 'string',
        enum: ['replace', 'merge'],
        description: 'replace clears the canvas first (default); merge adds beside what is drawn.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          applied: { type: 'boolean', required: true },
          summary: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.summary }],
    },
    async execute(args, exec) {
      const parsed = parseMermaid(args.mermaid)
      const { name: canvas } = resolveTarget(ctx, config, { name: args.name, session: exec?.agent?.session?.id })
      const outcome = await dispatch(canvas, {
        kind: 'draw',
        mode: args.mode ?? 'replace',
        direction: args.direction ?? parsed.direction,
        style: args.style ?? null,
        layout: args.layout ?? parsed.layout ?? 'flow',
        ...(args.columns === undefined ? {} : { columns: args.columns }),
        ...((parsed.phases ?? []).length === 0 ? {} : { phases: parsed.phases }),
        ...(parsed.quadrants === undefined ? {} : { quadrants: parsed.quadrants }),
        ...(parsed.xAxis === undefined ? {} : { xAxis: parsed.xAxis }),
        ...(parsed.yAxis === undefined ? {} : { yAxis: parsed.yAxis }),
        animate: false,
        title: args.title ?? parsed.title ?? null,
        nodes: parsed.nodes,
        edges: parsed.edges,
      }, config.applyTimeoutMs, exec?.agent?.session?.id)
      const nodes = outcome?.detail?.nodes ?? parsed.nodes.length
      const arrows = outcome?.detail?.arrows ?? parsed.edges.length
      return describeOutcome(outcome, canvas, {
        done: `Read ${nodes} nodes and ${arrows} arrows from Mermaid onto canvas "${canvas}".`,
        failed: 'The open Excalidraw panel refused the operation',
        queued: `Queued the Mermaid diagram for canvas "${canvas}"; it is drawn as soon as the panel is open.`,
      })
    },
  })), 'dsh-excalidraw-canvas: mermaid tool')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'excalidraw_edit',
    description:
      'Change an existing Excalidraw canvas by element id: rename labels, move or resize nodes, recolor them, '
      + 'delete elements, or add nodes and arrows to what is already drawn. Read the canvas with '
      + 'excalidraw_read first to learn the ids. Rebuilding a label keeps its typeface and size unless fontSize '
      + 'is given, and reroute re-attaches every arrow after a resize.',
    parameters: {
      name: { type: 'string', required: true, description: 'Canvas name without the extension.' },
      style: {
        type: 'string',
        enum: ['clean', 'handdrawn'],
        description: 'Line style for the nodes and arrows this edit adds; existing elements keep their own.',
      },
      edits: {
        type: 'array',
        description: 'Per-element changes, matched by element id.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string', required: true, description: 'Element or node id.' },
            label: { type: 'string', description: 'New text for the element.' },
            x: { type: 'number', description: 'New x position.' },
            y: { type: 'number', description: 'New y position.' },
            width: { type: 'number', description: 'New width.' },
            height: { type: 'number', description: 'New height.' },
            color: { type: 'string', enum: COLORS, description: 'New fill accent.' },
            fontSize: { type: 'number', description: 'New label font size.' },
          },
        },
      },
      remove: { type: 'array', description: 'Element ids to delete.', items: { type: 'string' } },
      addNodes: { type: 'array', description: 'Nodes to add, laid out beside the existing content.', items: nodeShape },
      addEdges: { type: 'array', description: 'Arrows to add between existing or added node ids.', items: edgeShape },
      reroute: {
        type: 'boolean',
        description: 'Recompute every arrow so it meets its shapes at the edge instead of running through the '
          + 'label. Use after moving or resizing shapes, and once on a canvas drawn before boundary attachment existed.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          applied: { type: 'boolean', required: true },
          summary: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.summary }],
    },
    async execute(args, exec) {
      const { name: canvas } = resolveTarget(ctx, config, { name: args.name, session: exec?.agent?.session?.id })
      const edits = args.edits ?? []
      const remove = args.remove ?? []
      const addNodes = args.addNodes ?? []
      const addEdges = args.addEdges ?? []
      const reroute = args.reroute === true
      if (edits.length + remove.length + addNodes.length + addEdges.length === 0 && !reroute) {
        return { applied: false, summary: 'Nothing to do: no edits, removals, or additions were given.' }
      }
      const outcome = await dispatch(canvas, {
        kind: 'edit',
        edits,
        remove,
        addNodes,
        addEdges,
        reroute,
        style: args.style ?? null,
      }, config.applyTimeoutMs, exec?.agent?.session?.id)
      const detail = outcome?.detail
      const changed = detail?.changed ?? edits.length
      const matched = detail?.matched ?? edits.length
      const removed = detail?.removed ?? remove.length
      const added = detail?.added ?? addNodes.length
      const missed = Math.max(0, edits.length - matched)
      const rerouted = detail?.rerouted
      return describeOutcome(outcome, canvas, {
        done: `Updated canvas "${canvas}": ${changed} changed, ${removed} removed, ${added} added`
          + (rerouted === undefined ? '' : `, ${rerouted} arrows re-attached to shape edges`)
          + (missed > 0 ? `; ${missed} edit(s) named an id that is not on the canvas.` : '.'),
        failed: 'The open Excalidraw panel refused the operation',
        queued: `Queued the changes for canvas "${canvas}"; they apply as soon as the Excalidraw panel is open.`,
      })
    },
  })), 'dsh-excalidraw-canvas: edit tool')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'excalidraw_add_images',
    description:
      'Place images - screenshots, photos, exported charts - on an Excalidraw canvas. The bytes are read from '
      + 'a file in the workspace (or from an image the user attached to the conversation) and embedded in the '
      + 'document, so the .excalidraw file stays self-contained. Do not compute positions: the tool scales every '
      + 'image to one shared height, keeps an equal gap between them, and anchors the block below the existing '
      + 'content. Use layout "grid" with `columns` when a single row would be wider than the canvas is tall. '
      + 'To caption or annotate them afterwards, use excalidraw_edit with an explicit x/y.',
    parameters: {
      name: { type: 'string', required: true, description: 'Canvas name without the .excalidraw extension.' },
      images: {
        type: 'array',
        required: true,
        description: 'Images to place, in reading order.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            path: { type: 'string', description: 'png/jpeg/webp/gif file: workspace-relative or absolute.' },
            attachmentId: { type: 'string', description: 'Conversation attachment id ("sha256:..."), instead of a path.' },
          },
        },
      },
      layout: {
        type: 'string',
        enum: ['row', 'grid'],
        description: 'row (default) puts every image on one line; grid wraps after `columns` images.',
      },
      columns: { type: 'integer', description: 'Images per row for layout "grid", 1 to 6; default 3.' },
      height: { type: 'number', description: 'Shared height in canvas units, default 420; widths follow the aspect ratio.' },
      gap: { type: 'number', description: 'Space between images, and between grid rows; default 44.' },
      anchor: {
        type: 'string',
        enum: ['below', 'right', 'origin'],
        description: 'Where the block starts: below the existing content (default), to its right, or at the origin.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          applied: { type: 'boolean', required: true },
          summary: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.summary }],
    },
    async execute(args, exec) {
      const session = exec?.agent?.session?.id
      const target = resolveTarget(ctx, config, { name: args.name, session })
      const canvas = target.name
      const document = await readDocument(target.file)
      if (!document.exists) {
        return {
          applied: false,
          summary: `Canvas "${canvas}" does not exist yet. Draw it first with excalidraw_draw, then add images.`,
        }
      }

      const entries = args.images ?? []
      if (entries.length === 0) return { applied: false, summary: 'No images were given.' }
      const limit = 20 * 1024 * 1024
      const files = []
      const sizes = []
      let total = 0
      for (const [index, entry] of entries.entries()) {
        let file = undefined
        if (typeof entry.attachmentId === 'string' && entry.attachmentId !== '') {
          file = await attachmentPath(entry.attachmentId)
          if (file === undefined) {
            return {
              applied: false,
              summary: `No stored image for attachment ${entry.attachmentId}. `
                + 'Pass its file path as "path" instead.',
            }
          }
        } else if (typeof entry.path === 'string' && entry.path !== '') {
          file = resolve(target.root, entry.path)
        } else {
          return { applied: false, summary: `Image ${index + 1} needs a "path" or an "attachmentId".` }
        }
        let raw
        try {
          raw = await readFile(file)
        } catch (error) {
          return { applied: false, summary: `Cannot read ${file}: ${error.message}` }
        }
        if (raw.length > limit) {
          return { applied: false, summary: `${basename(file)} is larger than 20 MB; use a smaller copy.` }
        }
        const mimeType = sniffImage(raw)
        if (mimeType === undefined) {
          return { applied: false, summary: `${basename(file)} is not a png, jpeg, webp, or gif image.` }
        }
        const size = imageSize(raw, mimeType)
        if (size === undefined || size.width === 0 || size.height === 0) {
          return { applied: false, summary: `Cannot read the pixel size of ${basename(file)}.` }
        }
        total += raw.length
        if (total > 40 * 1024 * 1024) {
          return { applied: false, summary: 'These images add up to more than 40 MB; add fewer, or smaller copies.' }
        }
        const fileId = `image:${randomUUID().slice(0, 8)}`
        files.push({ id: fileId, mimeType, dataURL: `data:${mimeType};base64,${raw.toString('base64')}`, created: Date.now() })
        sizes.push(size)
      }

      const live = (document.scene?.elements ?? []).filter(element => element.isDeleted !== true)
      const bounds = live.reduce((box, element) => ({
        minX: Math.min(box.minX, element.x),
        minY: Math.min(box.minY, element.y),
        maxX: Math.max(box.maxX, element.x + element.width),
        maxY: Math.max(box.maxY, element.y + element.height),
      }), { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity })
      const hasContent = Number.isFinite(bounds.minX)
      const height = Math.min(1200, Math.max(80, Math.round(args.height ?? 420)))
      const gap = Math.min(400, Math.max(4, Math.round(args.gap ?? 44)))
      const columns = args.layout === 'grid' ? Math.min(6, Math.max(1, Math.round(args.columns ?? 3))) : sizes.length
      const plan = layoutImages(sizes, { height, gap, columns, centreX: 0, topY: 0 })
      const anchor = args.anchor ?? 'below'
      const centreX = anchor === 'right' && hasContent ? bounds.maxX + 64 + plan.width / 2
        : hasContent ? (bounds.minX + bounds.maxX) / 2
          : plan.width / 2
      const topY = anchor === 'below' && hasContent ? bounds.maxY + 64
        : anchor === 'right' && hasContent ? (bounds.minY + bounds.maxY) / 2 - plan.height / 2
          : 0
      const { boxes } = layoutImages(sizes, { height, gap, columns, centreX, topY })
      const placements = boxes.map((box, index) => ({
        id: `image-${randomUUID().slice(0, 8)}`,
        fileId: files[index].id,
        ...box,
      }))

      const outcome = await dispatch(canvas, { kind: 'images', files, placements }, config.applyTimeoutMs, session)
      const shape = args.layout === 'grid' ? `${columns}-column grid` : 'row'
      const where = anchor === 'right' ? 'to the right of the existing content'
        : anchor === 'origin' ? 'at the scene origin'
          : 'below the existing content'
      return describeOutcome(outcome, canvas, {
        done: `Placed ${placements.length} image${placements.length === 1 ? '' : 's'} on canvas "${canvas}" `
          + `as a ${shape} at ${height}px high with ${gap}px gaps, ${where}.`,
        failed: 'The open Excalidraw panel refused the operation',
        queued: `Queued ${placements.length} images for canvas "${canvas}"; they appear when the panel is open.`,
      })
    },
  })), 'dsh-excalidraw-canvas: images tool')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'excalidraw_export',
    description:
      'Export a canvas next to its document as PNG or SVG, for embedding in documents or chat. '
      + 'Uses the open Excalidraw panel when active, or renders automatically in the background via headless Chrome.',
    parameters: {
      name: { type: 'string', required: true, description: 'Canvas name without the extension.' },
      format: { type: 'string', required: true, enum: ['png', 'svg'], description: 'Image format.' },
      scale: {
        type: 'integer',
        description: 'Pixel multiplier for a PNG, 1 to 4. Defaults to 2; use 3 or 4 for a hand drawing that will be '
          + 'looked at closely or printed. Excalidraw renders at 1x unless told otherwise, which is why a single '
          + 'drawing can look soft.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          exported: { type: 'boolean', required: true },
          summary: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.summary }],
    },
    async execute(args, exec) {
      const target = resolveTarget(ctx, config, { name: args.name, session: exec?.agent?.session?.id })
      const canvas = target.name
      const file = target.file
      const document = await readDocument(file)
      if (!document.exists) throw new Error(`canvas "${canvas}" does not exist`)
      const identity = target
      identity.session = exec?.agent?.session?.id ?? null
      const format = args.format === 'svg' ? 'svg' : 'png'
      const scale = Math.min(4, Math.max(1, Math.round(args.scale ?? 2)))
      const quality = format === 'png' ? ` at ${scale}x` : ''

      // Fast path: if the browser panel is actively open on this canvas, let it export.
      if (isPanelActive(identity.key)) {
        const id = enqueue(identity.key, { kind: 'export', format, scale })
        requestOpen(identity)
        const outcome = await waitForApply(identity.key, [id], config.exportTimeoutMs)
        if (outcome.applied === true) {
          return { exported: true, summary: `Exported canvas "${canvas}" as ${format.toUpperCase()}${quality} beside its document.` }
        }
        settle(identity.key, [id], { applied: false, detail: null })
      }

      // Background fallback: render directly via headless Chrome using bundled client + fonts.
      const rendered = await exportSceneHeadless({
        scene: document.scene,
        format,
        scale,
        packageDir: PACKAGE_DIR,
        timeoutMs: config.exportTimeoutMs,
      })
      if (rendered.ok === true) {
        const outDir = dirname(identity.file)
        const outFile = join(outDir, `${canvas}.${format}`)
        await mkdir(outDir, { recursive: true })
        await writeFile(outFile, rendered.bytes)
        return {
          exported: true,
          summary: `Exported canvas "${canvas}" as ${format.toUpperCase()}${quality} beside its document (rendered in background).`,
        }
      }

      return {
        exported: false,
        summary: `Could not export canvas "${canvas}" in background (${rendered.reason}). Open the Excalidraw panel or set EXCALIDRAW_CHROME_PATH and retry.`,
      }
    },
  })), 'dsh-excalidraw-canvas: export tool')
}
