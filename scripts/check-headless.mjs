/**
 * End-to-end self-check for background (panel-closed) Host execution:
 * boots the real plugin `apply(ctx, config)` with NO browser panel connected,
 * then runs draw -> read -> edit -> mermaid -> export (PNG & SVG) and verifies
 * the files written on disk.
 *
 * Usage: `node scripts/check-headless.mjs`
 */
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'

const workspace = await mkdtemp(join(tmpdir(), 'dsh-excalidraw-headless-'))
try {
  const tools = new Map()
  const routes = []
  const ctx = {
    get(name) {
      if (name === 'workingDirectory') return { defaultDirectory: workspace, get: () => workspace }
      return undefined
    },
    effect(fn) { return fn?.() },
    inject() {},
    tools: {
      register(tool) {
        tools.set(tool.name, tool)
        return () => tools.delete(tool.name)
      },
    },
    webServer: {
      register(route) {
        routes.push(route)
        return () => {}
      },
    },
  }

  await apply(ctx, {
    directory: 'excalidraw',
    openOnDraw: true,
    applyTimeoutMs: 4000,
    exportTimeoutMs: 20000,
  })

  const draw = tools.get('excalidraw_draw')
  const read = tools.get('excalidraw_read')
  const edit = tools.get('excalidraw_edit')
  const mermaid = tools.get('excalidraw_mermaid')
  const exp = tools.get('excalidraw_export')

  // 1. Background draw must finish immediately without waiting for a panel.
  const t0 = Date.now()
  const drawn = await draw.execute({
    name: 'bg-arch',
    title: '后台渲染测试架构图',
    subtitle: '面板未打开也能直接落盘与导出',
    direction: 'LR',
    groups: [
      { id: 'input', label: '请求入口', color: 'tintBlue', children: ['web', 'cli'] },
      { id: 'core', label: '后台引擎', color: 'tintYellow', children: ['host', 'shim'] },
      { id: 'out', label: '产物输出', color: 'tintGreen', children: ['file', 'png'] },
    ],
    nodes: [
      { id: 'web', label: 'Web 面板' },
      { id: 'cli', label: 'CLI / 子代理' },
      { id: 'host', label: 'Host 布局引擎', color: 'blue' },
      { id: 'shim', label: 'Excalidraw v2 序列化', color: 'blue' },
      { id: 'file', label: '.excalidraw 文档' },
      { id: 'png', label: '2x PNG / SVG' },
    ],
    edges: [
      { from: 'input', to: 'core', label: '立即执行' },
      { from: 'core', to: 'out', label: '原子落盘' },
      { from: 'host', to: 'shim', color: 'yellow' },
    ],
  }, {})
  const elapsed = Date.now() - t0
  if (drawn.applied !== true) throw new Error(`background draw did not apply: ${drawn.summary}`)
  if (elapsed > 1500) throw new Error(`background draw stalled for ${elapsed}ms instead of running immediately`)

  // 2. Background read immediately sees the written document.
  const listed = await read.execute({ name: 'bg-arch' }, {})
  if (listed.nodes.length < 6) throw new Error(`expected >=6 nodes from read, got ${listed.nodes.length}`)

  // 3. Background edit updates the scene in place on disk.
  const edited = await edit.execute({
    name: 'bg-arch',
    edits: [{ id: 'cli', label: '后台子代理 / CLI' }],
  }, {})
  if (edited.applied !== true) throw new Error(`background edit failed: ${edited.summary}`)
  const afterEdit = await read.execute({ name: 'bg-arch' }, {})
  const updatedCli = afterEdit.nodes.find(n => n.id === 'cli')
  if (updatedCli?.label !== '后台子代理 / CLI') throw new Error(`edited label did not persist: ${updatedCli?.label}`)

  // 3b. The retry that protects a concurrent save is tested against a store
  //     whose revision changes *between the read and the write* — the exact
  //     window the guard exists for. A version that only changes the file before
  //     the call proves nothing: the Host would simply read the new file.
  const { commitWithRetry } = await import('../src/host/guarded-write.js')
  const racingStore = () => {
    const state = { rev: 'r1', external: false, scene: { elements: [] }, written: [] }
    return {
      state,
      read: async () => ({ rev: state.rev, scene: structuredClone(state.scene) }),
      build: current => ({ scene: { elements: [...current.scene.elements, 'host-edit'] }, detail: { added: 1 } }),
      write: async (scene, rev) => {
        if (rev !== state.rev) {
          const conflict = new Error('the document changed on disk')
          conflict.status = 409
          throw conflict
        }
        state.written.push(scene)
        state.scene = scene
        state.rev = `r${Number(state.rev.slice(1)) + 1}`
      },
    }
  }

  // The store moves the moment the Host has read: this is the race.
  const raced = racingStore()
  const originalRead = raced.read
  raced.read = async () => {
    const document = await originalRead()
    raced.state.external = true
    raced.state.scene = { elements: ['外部保存的元素'] }
    raced.state.rev = 'r1-moved'
    return document
  }
  const recovered = await commitWithRetry(raced)
  if (recovered.ok !== true || recovered.attempts !== 2) {
    throw new Error(`a revision conflict was not retried: ${JSON.stringify(recovered)}`)
  }
  const kept = JSON.stringify(raced.state.scene.elements)
  if (!kept.includes('外部保存的元素') || !kept.includes('host-edit')) {
    throw new Error(`the retry dropped one side of the race: ${kept}`)
  }

  // Negative control: with the retry switched off the same race loses the write.
  const noRetry = racingStore()
  const noRetryRead = noRetry.read
  noRetry.read = async () => {
    const document = await noRetryRead()
    noRetry.state.rev = 'r1-moved'
    return document
  }
  const refused = await commitWithRetry({ ...noRetry, attempts: 1 })
  if (refused.ok !== false || noRetry.state.written.length !== 0) {
    throw new Error('without the retry a 409 must leave the file untouched')
  }

  // 4. Background Mermaid conversion writes a valid scene directly.
  const seqRes = await mermaid.execute({
    name: 'bg-seq',
    title: 'Mermaid 后台时序图',
    mermaid: `sequenceDiagram
      participant U as 用户
      participant H as Host 后台
      U->>H: excalidraw_draw
      H-->>U: 立即落盘成功`,
  }, {})
  if (seqRes.applied !== true) throw new Error(`background mermaid failed: ${seqRes.summary}`)

  // 5. Background export via headless Chrome (when Chrome/Chromium is available).
  const pngRes = await exp.execute({ name: 'bg-arch', format: 'png', scale: 2 }, {})
  const svgRes = await exp.execute({ name: 'bg-arch', format: 'svg' }, {})
  if (pngRes.exported === true) {
    const pngBytes = await readFile(join(workspace, 'excalidraw', 'bg-arch.png'))
    if (pngBytes.length < 1000 || pngBytes[0] !== 0x89 || pngBytes[1] !== 0x50) {
      throw new Error('exported PNG is not a valid PNG file')
    }
    const svgText = await readFile(join(workspace, 'excalidraw', 'bg-arch.svg'), 'utf8')
    if (!svgRes.exported || !svgText.includes('<svg')) {
      throw new Error('exported SVG is not a valid SVG file')
    }
    // Optional preview output path when invoked with a destination argument.
    const previewDest = process.argv[2]
    if (previewDest) {
      const { writeFile } = await import('node:fs/promises')
      await writeFile(previewDest, pngBytes)
    }
    console.log(`headless ok: draw (${elapsed}ms) + read + edit + race-retry + mermaid + export PNG (${pngBytes.length}B) & SVG (${svgText.length}B)`)
  } else {
    const docInfo = await stat(join(workspace, 'excalidraw', 'bg-arch.excalidraw'))
    console.log(`headless ok (no Chrome installed for export): draw (${elapsed}ms, ${docInfo.size}B) + read + edit + race-retry + mermaid ok`)
  }
} finally {
  await rm(workspace, { recursive: true, force: true })
}
