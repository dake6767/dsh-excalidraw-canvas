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

for (const [source, name] of [
  ['sequenceDiagram\n  A->>B: hi', 'sequenceDiagram'],
  ['classDiagram\n  A <|-- B', 'classDiagram'],
  ['stateDiagram-v2\n  [*] --> A', 'stateDiagram'],
  ['mindmap\n  root', 'mindmap'],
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
console.log(`mermaid ok: ${flow.nodes.length} nodes, ${flow.edges.length} edges, shapes/labels/dashes kept, 4 unsupported types refused`)
