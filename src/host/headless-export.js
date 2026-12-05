/**
 * Zero-dependency headless PNG/SVG exporter for background `excalidraw_export`.
 *
 * When no DSH browser panel is open, this spins up a one-shot loopback HTTP
 * server serving the already-bundled `lib/client.js` and `assets/fonts/`,
 * opens a local Chrome/Chromium/Edge binary in `--headless` mode, renders the
 * scene via Excalidraw's own `exportToBlob` / `exportToSvg` (with full
 * Excalifont + Xiaolai CJK hand-drawn fonts), and returns the raw bytes.
 *
 * @module dsh-excalidraw-canvas/host/headless-export
 */
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { access, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join } from 'node:path'

/** Common Chrome / Chromium / Edge executable paths across platforms. */
const CHROME_CANDIDATES = process.platform === 'darwin'
  ? [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  ]
  : process.platform === 'win32'
    ? [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    ]
    : [
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/snap/bin/chromium',
    ]

/** Find an executable local Chromium-family browser, or undefined if absent. */
export async function findBrowser() {
  const override = process.env.EXCALIDRAW_CHROME_PATH ?? process.env.CHROME_PATH
  const list = override ? [override, ...CHROME_CANDIDATES] : CHROME_CANDIDATES
  for (const candidate of list) {
    try {
      await access(candidate)
      return candidate
    } catch {
      // Try next candidate.
    }
  }
  return undefined
}

/** Minimal HTML harness that loads `lib/client.js` and posts the rendered bytes back. */
function harnessHtml(token, format, scale) {
  return `<!doctype html>
<html>
<head><meta charset="utf-8"><title>dsh-excalidraw-canvas headless export</title></head>
<body>
<script>
(function () {
  var noop = function () { return null; };
  var stubReact = {
    createElement: noop,
    createContext: function (v) { return { Provider: noop, Consumer: noop, _currentValue: v }; },
    forwardRef: function (fn) { return fn; },
    memo: function (c) { return c; },
    lazy: function (fn) { return fn; },
    Fragment: Symbol.for('react.fragment'),
    Component: function Component() {},
    PureComponent: function PureComponent() {},
    useState: function (v) { return [typeof v === 'function' ? v() : v, noop]; },
    useEffect: noop,
    useLayoutEffect: noop,
    useMemo: function (fn) { return fn(); },
    useCallback: function (fn) { return fn; },
    useRef: function (v) { return { current: v }; },
    useContext: noop,
    useReducer: function (r, i) { return [i, noop]; },
    useImperativeHandle: noop,
    useId: function () { return 'id'; },
    useTransition: function () { return [false, function (fn) { fn(); }]; },
    useDeferredValue: function (v) { return v; },
    useSyncExternalStore: function (_s, g) { return g(); },
    startTransition: function (fn) { fn(); },
    Children: { map: function () { return []; }, forEach: noop, toArray: function () { return []; }, count: function () { return 0; } },
    cloneElement: noop,
    isValidElement: function () { return false; },
    version: '18.3.1',
  };
  stubReact.default = stubReact;
  var stubDom = { createPortal: noop, flushSync: function (fn) { return fn(); }, version: '18.3.1' };
  stubDom.default = stubDom;
  var stubJsx = { jsx: noop, jsxs: noop, Fragment: stubReact.Fragment };
  var req = function (id) {
    if (id === 'react') return stubReact;
    if (id === 'react-dom' || id === 'react-dom/client') return stubDom;
    if (id === 'react/jsx-runtime') return stubJsx;
    return {};
  };
  var loadedExports = null;
  window.__ModuleLoader__ = {
    load: function (entry) {
      loadedExports = entry.factory(req);
    },
  };
  window.__runExport = async function () {
    var post = function (payload) {
      return fetch('/result?token=' + encodeURIComponent(${JSON.stringify(token)}), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
    };
    try {
      var exporters = loadedExports && loadedExports.headlessExporters;
      if (!exporters) throw new Error('headlessExporters not found in client bundle');
      var res = await fetch('/scene?token=' + encodeURIComponent(${JSON.stringify(token)}));
      var scene = await res.json();
      var rawElements = Array.isArray(scene.elements) ? scene.elements.filter(function (e) { return e && !e.isDeleted; }) : [];
      var elements = exporters.restoreElements(rawElements, null, { repairBindings: true, refreshDimensions: true });
      var files = scene.files || {};
      var multiplier = ${Math.min(4, Math.max(1, Math.round(scale)))};
      var options = {
        elements: elements,
        appState: Object.assign({}, scene.appState || {}, {
          exportBackground: true,
          viewBackgroundColor: (scene.appState && scene.appState.viewBackgroundColor) || '#ffffff',
          exportWithDarkMode: false,
          exportScale: multiplier,
        }),
        files: files,
        exportPadding: 24,
      };
      var format = ${JSON.stringify(format)};
      if (format === 'svg') {
        var svg = await exporters.exportToSvg(options);
        var bytes = new TextEncoder().encode(svg.outerHTML);
        var bin = '';
        for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        await post({ ok: true, data: btoa(bin) });
      } else {
        var blob = await exporters.exportToBlob(Object.assign({}, options, {
          mimeType: 'image/png',
          getDimensions: function (w, h) {
            return { width: Math.round(w * multiplier), height: Math.round(h * multiplier), scale: multiplier };
          },
        }));
        var dataUrl = await new Promise(function (resolve, reject) {
          var reader = new FileReader();
          reader.onload = function () { resolve(reader.result); };
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });
        await post({ ok: true, data: String(dataUrl).split(',')[1] || '' });
      }
    } catch (err) {
      await post({ ok: false, error: String((err && err.stack) || err) });
    }
  };
})();
</script>
<script src="/client.js"></script>
<script>window.__runExport();</script>
</body>
</html>`
}

/**
 * Render an Excalidraw scene to PNG or SVG bytes using local headless Chrome.
 * @param options - `{ scene, format, scale, packageDir, timeoutMs }`.
 * @returns `{ ok: true, bytes: Buffer }` or `{ ok: false, reason: string }`.
 */
export async function exportSceneHeadless({ scene, format = 'png', scale = 2, packageDir, timeoutMs = 20000 }) {
  const browserPath = await findBrowser()
  if (browserPath === undefined) {
    return {
      ok: false,
      reason: 'no local Chrome/Chromium executable found (set EXCALIDRAW_CHROME_PATH or open the Excalidraw panel)',
    }
  }

  const clientJs = await readFile(join(packageDir, 'lib', 'client.js'))
  const fontDir = join(packageDir, 'assets', 'fonts')
  const token = randomBytes(16).toString('hex')
  const html = harnessHtml(token, format, scale)
  const sceneJson = Buffer.from(JSON.stringify(scene), 'utf8')

  let resolveResult
  const resultPromise = new Promise((resolve) => { resolveResult = resolve })

  const server = createServer(async (req, res) => {
    const parsed = new URL(req.url ?? '/', 'http://127.0.0.1')
    const pathname = decodeURIComponent(parsed.pathname)
    if (pathname === '/render') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(html)
      return
    }
    if (pathname === '/client.js') {
      res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' })
      res.end(clientJs)
      return
    }
    if (pathname === '/scene' && parsed.searchParams.get('token') === token) {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(sceneJson)
      return
    }
    if (pathname === '/result' && req.method === 'POST' && parsed.searchParams.get('token') === token) {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"ok":true}')
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (body.ok === true && typeof body.data === 'string' && body.data !== '') {
          resolveResult({ ok: true, bytes: Buffer.from(body.data, 'base64') })
        } else {
          resolveResult({ ok: false, reason: String(body.error ?? 'headless render returned empty data') })
        }
      } catch (error) {
        resolveResult({ ok: false, reason: `invalid render payload: ${error.message}` })
      }
      return
    }
    if (pathname.startsWith('/plugins/dsh-excalidraw-canvas/fonts/') || pathname.startsWith('/fonts/')) {
      const prefix = pathname.startsWith('/fonts/') ? '/fonts/' : '/plugins/dsh-excalidraw-canvas/fonts/'
      const relative = pathname.slice(prefix.length).replace(/^\/+/, '')
      if (relative !== '' && !relative.includes('..') && extname(relative) === '.woff2') {
        try {
          const bytes = await readFile(join(fontDir, relative))
          res.writeHead(200, { 'content-type': 'font/woff2', 'content-length': String(bytes.length) })
          res.end(bytes)
          return
        } catch {
          // Fall through to 404.
        }
      }
    }
    res.writeHead(404)
    res.end()
  })

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  let child = null
  let timer = null
  try {
    child = spawn(browserPath, [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      `http://127.0.0.1:${port}/render`,
    ], { stdio: 'ignore' })

    const exitPromise = new Promise((resolve) => {
      child.once('error', err => resolve({ ok: false, reason: `failed to launch browser: ${err.message}` }))
      child.once('exit', code => resolve({ ok: false, reason: `browser exited early (code ${code})` }))
    })
    const timeoutPromise = new Promise((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, reason: `headless export timed out after ${timeoutMs}ms` }), timeoutMs)
      timer.unref?.()
    })

    return await Promise.race([resultPromise, exitPromise, timeoutPromise])
  } finally {
    if (timer !== null) clearTimeout(timer)
    if (child !== null && child.exitCode === null) {
      try { child.kill('SIGKILL') } catch { /* already exited */ }
    }
    server.close()
  }
}
