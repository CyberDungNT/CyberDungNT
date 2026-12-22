// Local preview: shows README.md in light and dark at GitHub's README width.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'

const port = Number(process.env.PORT) || 4173
const pane = (mode, readme) => {
  // Show one theme regardless of the system setting, using the same files the README points to.
  const html = readme.replace(/<source[^>]*>/g, '').replace(/-light\.svg/g, `-${mode}.svg`)
  return `<section class="${mode}"><h2>${mode}</h2><article>${html}</article></section>`
}
const page = (readme) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>README preview</title>
<style>body{margin:0;display:flex;flex-wrap:wrap;font:16px/1.5 system-ui,sans-serif}section{flex:1 1 900px;padding:24px 0;box-sizing:border-box}
h2{max-width:846px;margin:0 auto 12px;font-size:14px}article{max-width:846px;margin:0 auto;padding:0 12px}article p{margin:0 0 16px}img{max-width:100%;box-sizing:content-box}
.light{background:#fff;color:#1f2328}.dark{background:#0d1117;color:#f0f6fc}</style>${pane('light', readme)}${pane('dark', readme)}</html>`

createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, 'http://localhost')
    if (pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      res.end(page(await readFile(new URL('../README.md', import.meta.url), 'utf8')))
      return
    }
    const card = pathname.match(/^\/profile\/cards\/([\w-]+\.svg)$/)
    if (!card) throw new Error('not found')
    const svg = await readFile(new URL(`cards/${card[1]}`, import.meta.url))
    res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store' })
    res.end(svg)
  } catch {
    res.writeHead(404).end('Not found')
  }
}).listen(port, '127.0.0.1', () => console.log(`Preview: http://127.0.0.1:${port}`))
