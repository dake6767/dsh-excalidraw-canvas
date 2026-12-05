/**
 * Guard the Mermaid reader: the shapes Mermaid writes must survive as the
 * generator's spec, edge labels and dashed/plain links must keep their meaning,
 * and a diagram type this canvas cannot draw must be refused with a reason.
 *
 * Usage: `node scripts/check-mermaid.mjs`
 */
import { parseMermaid } from '../mermaid.js'

const problems = []
const expect = (condition, message) => { if (!condition) problems.push(message) }

const flow = parseMermaid(`flowchart LR
  web[Browser] -->|HTTP| gw(API 网关)
  gw --> db[(Postgres)]
  gw --> q{命中缓存?}
  q -->|是| hit[直接返回]
  q -->|否| miss((回源))
  hit -.-> metrics
  hit --- audit`)

expect(flow.direction === 'LR', `direction was ${flow.direction}`)
const shapeOf = Object.fromEntries(flow.nodes.map(node => [node.id, node.shape]))
expect(shapeOf.gw === 'round', `(label) should be round, got ${shapeOf.gw}`)
expect(shapeOf.q === 'diamond', `{label} should be diamond, got ${shapeOf.q}`)
expect(shapeOf.miss === 'ellipse', `((label)) should be ellipse, got ${shapeOf.miss}`)
const db = flow.nodes.find(node => node.id === 'db')
expect(db?.label === 'Postgres', `cylinder label should be Postgres, got ${db?.label}`)
expect(db?.color === 'teal', 'a database cylinder should take the teal store colour')
expect(flow.nodes.find(node => node.id === 'web')?.label === 'Browser', 'square label was lost')
const edge = (from, to) => flow.edges.find(item => item.from === from && item.to === to)
expect(edge('web', 'gw')?.label === 'HTTP', 'edge label after -->|HTTP| was lost')
expect(edge('q', 'hit')?.label === '是', 'branch label 是 was lost')
expect(edge('hit', 'metrics')?.dashed === true, '-.-> should be dashed')
expect(edge('hit', 'audit')?.arrow === 'none', '--- should have no arrowhead')
expect(edge('gw', 'db')?.arrow === undefined, '--> keeps its arrowhead by default')

const chained = parseMermaid('graph TD\nA[开始] --> B[处理] --> C[结束]')
expect(chained.edges.length === 2, `a chained line should yield 2 edges, got ${chained.edges.length}`)
expect(chained.nodes.length === 3, `a chained line should declare 3 nodes, got ${chained.nodes.length}`)

const fenced = parseMermaid('```mermaid\nflowchart TB\n  s((start)) --> e\n```')
expect(fenced.direction === 'TB', 'a fenced block should still parse')
expect(fenced.nodes.length === 2, 'a fenced block should declare both nodes')

const seq = parseMermaid(`sequenceDiagram
  participant user as 用户
  participant agent as AI代理
  participant mcp as MCP服务器
  rect rgb(230, 244, 255)
    user->>agent: 发送提示词
    Note over user,agent: 用户请求："显示数据图表"
  end
  loop 工具调用
    agent->>mcp: tools/call 请求
    mcp-->>agent: 返回数据
  end`)
expect(seq.layout === 'sequence', `sequenceDiagram layout was ${seq.layout}`)
expect(seq.nodes.length === 3, `expected 3 sequence participants, got ${seq.nodes.length}`)
expect(seq.nodes[0]?.label === '用户', `participant alias lost: ${seq.nodes[0]?.label}`)
expect(seq.edges.length === 4, `expected 4 sequence steps (3 arrows + 1 note), got ${seq.edges.length}`)
expect(seq.edges[1]?.note === '用户请求："显示数据图表"', 'sequence Note over was lost')
expect(seq.edges[3]?.dashed === true, '-->> should produce a dashed arrow')
expect((seq.phases ?? []).length === 2, `expected 2 sequence phases, got ${(seq.phases ?? []).length}`)

const er = parseMermaid(`erDiagram
  USERS ||--o{ ORDERS : "下单"
  ORDERS ||--|{ ORDER_ITEMS : "包含"
  USERS {
    bigint id PK
    varchar email UK
    varchar name
  }
  ORDERS {
    bigint id PK
    bigint user_id FK
    decimal amount
  }`)
expect(er.layout === 'er', `erDiagram layout was ${er.layout}`)
expect(er.nodes.length === 3, `expected 3 ER entities, got ${er.nodes.length}`)
expect(er.nodes.find(n => n.id === 'USERS')?.fields?.length === 3, 'USERS fields were lost')
expect(er.nodes.find(n => n.id === 'USERS')?.fields?.[0]?.key === 'PK', 'PK badge was lost')
expect(er.edges.length === 2, `expected 2 ER relations, got ${er.edges.length}`)
expect(er.edges[0]?.cardinality === '1:N', `expected 1:N, got ${er.edges[0]?.cardinality}`)
expect(er.edges[1]?.cardinality === '1:1..N', `expected 1:1..N, got ${er.edges[1]?.cardinality}`)

const state = parseMermaid(`stateDiagram-v2
  state "待支付" as Pending
  [*] --> Pending : 创建订单
  Pending : entry / 锁定库存
  Pending --> Paid : 支付成功
  Paid --> [*]`)
expect(state.layout === 'state', `stateDiagram layout was ${state.layout}`)
expect(state.nodes.some(n => n.shape === 'start'), 'stateDiagram [*] start missing')
expect(state.nodes.some(n => n.shape === 'end'), 'stateDiagram [*] end missing')
expect(state.nodes.find(n => n.id === 'Pending')?.label === '待支付', 'state alias lost')
expect(state.nodes.find(n => n.id === 'Pending')?.description === 'entry / 锁定库存', 'state description lost')

const cls = parseMermaid(`classDiagram
  class Plugin {
    <<interface>>
    +apply(ctx) void
  }
  class CanvasPlugin {
    -queue Map
    +apply(ctx) void
  }
  Plugin <|.. CanvasPlugin
  CanvasPlugin *-- SceneStore`)
expect(cls.layout === 'class', `classDiagram layout was ${cls.layout}`)
expect(cls.nodes.find(n => n.id === 'Plugin')?.stereotype === 'interface', 'class stereotype lost')
expect(cls.edges[0]?.relation === 'implementation', `expected implementation, got ${cls.edges[0]?.relation}`)
expect(cls.edges[1]?.relation === 'composition', `expected composition, got ${cls.edges[1]?.relation}`)

const mm = parseMermaid(`mindmap
  root((AI Agent))
    规划
      任务拆解
    记忆
    工具
    评测`)
expect(mm.layout === 'mindmap', `mindmap layout was ${mm.layout}`)
expect(mm.nodes.length === 6, `expected 6 mindmap nodes, got ${mm.nodes.length}`)
expect(mm.nodes[0]?.label === 'AI Agent', `mindmap root label lost: ${mm.nodes[0]?.label}`)
expect(mm.edges.length === 5, `expected 5 mindmap edges, got ${mm.edges.length}`)

const quad = parseMermaid(`quadrantChart
  title 技术方案选型
  x-axis 低成本 --> 高成本
  y-axis 低价值 --> 高价值
  quadrant-1 战略规划
  quadrant-2 立即落地
  缓存加速: [0.2, 0.85]
  AI 助手: [0.8, 0.9]`)
expect(quad.layout === 'quadrant', `quadrantChart layout was ${quad.layout}`)
expect(quad.title === '技术方案选型', 'quadrantChart title lost')
expect(quad.nodes.length === 2, `expected 2 quadrant points, got ${quad.nodes.length}`)
expect(quad.quadrants?.[0] === '战略规划', 'quadrant-1 title lost')

const gantt = parseMermaid(`gantt
  title Q3 研发排期
  dateFormat YYYY-MM-DD
  section 设计
    原型评审 :a1, 2026-07-01, 5d
  section 研发
    核心开发 :active, b1, after a1, 10d
    上线发布 :milestone, m1, after b1, 0d`)
expect(gantt.layout === 'gantt', `gantt layout was ${gantt.layout}`)
expect(gantt.nodes.length === 3, `expected 3 gantt tasks, got ${gantt.nodes.length}`)
expect(gantt.nodes[2]?.shape === 'diamond', 'gantt milestone was not diamond')
expect(gantt.edges.length === 2, `expected 2 after-dependencies, got ${gantt.edges.length}`)

for (const [source, name] of [
  ['pie\n  "A" : 40', 'pie'],
  ['journey\n  title Day', 'journey'],
]) {
  let refused = false
  try {
    parseMermaid(source)
  } catch (error) {
    refused = error.message.includes(name)
  }
  expect(refused, `${name} should be refused by name`)
}

if (problems.length > 0) {
  console.error('mermaid check failed:')
  for (const line of problems) console.error(`  - ${line}`)
  process.exit(1)
}
console.log(`mermaid ok: all 8 types (flow=${flow.nodes.length}, seq=${seq.nodes.length}, er=${er.nodes.length}, state=${state.nodes.length}, class=${cls.nodes.length}, mindmap=${mm.nodes.length}, quadrant=${quad.nodes.length}, gantt=${gantt.nodes.length}), unsupported refused`)
