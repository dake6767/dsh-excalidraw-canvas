/**
 * Bundle the one Harness API the Host half needs (`defineTool`) into a
 * self-contained module.
 *
 * The plugin is installed into the profile as a link to this directory, so its
 * bare `@deepseek-ai/*` imports do not resolve at runtime; the tool-definition
 * builder is therefore vendored here at build time instead of imported.
 */
import { build } from 'esbuild'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = dirname(here)

const result = await build({
  stdin: {
    contents: "export { defineTool } from '@deepseek-ai/dsh-tools'\nexport { default as Schema } from '@deepseek-ai/schemastery'\n",
    resolveDir: root,
    loader: 'js',
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  minify: true,
  legalComments: 'none',
  logLevel: 'warning',
})

await mkdir(join(root, 'lib'), { recursive: true })
await writeFile(join(root, 'lib', 'host-runtime.js'), result.outputFiles[0].text, 'utf8')
console.log(`host runtime: ${(result.outputFiles[0].contents.length / 1024).toFixed(0)} KiB -> lib/host-runtime.js`)

// Bundle the shared diagram engine against the pure-Node Excalidraw v2 shim so
// the Host can execute draw/mermaid/edit/add_images directly when no panel is open.
const shimPath = join(root, 'src', 'host', 'excalidraw-shim.js')
const diagramResult = await build({
  entryPoints: [join(root, 'src', 'client', 'diagram.js')],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  minify: true,
  legalComments: 'none',
  logLevel: 'warning',
  plugins: [{
    name: 'host-excalidraw-shim',
    setup(b) {
      b.onResolve({ filter: /^@excalidraw\/excalidraw$/ }, () => ({ path: shimPath }))
    },
  }],
})

await writeFile(join(root, 'lib', 'host-diagram.js'), diagramResult.outputFiles[0].text, 'utf8')
console.log(`host diagram: ${(diagramResult.outputFiles[0].contents.length / 1024).toFixed(0)} KiB -> lib/host-diagram.js`)
