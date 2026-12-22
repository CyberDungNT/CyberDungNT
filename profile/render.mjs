// Draws every card in light and dark into cards/, then writes ../README.md.
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import sharp from 'sharp'
import * as simpleIcons from 'simple-icons'
import subsetFont from 'subset-font'

const here = (p) => new URL(p, import.meta.url)
const require = createRequire(import.meta.url)
const config = JSON.parse(await readFile(here('config.json'), 'utf8'))

const LOOP = 13 // seconds per build, hold, clear
const CLEAR = 12.1 // when the clear starts
const FULL = 1280
const HALF = 630
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

// ---------- helpers ----------

const n = (v) => String(Math.round(v * 100) / 100)
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const num = (v) => v.toLocaleString('en-US')
const plural = (v, word) => `${num(v)} ${word}${v === 1 ? '' : 's'}`
const sha = (s) => createHash('sha1').update(s).digest('hex')

// Seeded, so the same input always gives the same card and CI only commits real changes.
function random(seed) {
  let a = parseInt(sha(seed).slice(0, 8), 16)
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
  }
}

function mix(a, b, t) {
  const ch = (hex, i) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16)
  return '#' + [0, 1, 2].map((i) => Math.round(ch(a, i) + (ch(b, i) - ch(a, i)) * t).toString(16).padStart(2, '0')).join('')
}

function wrap(text, max) {
  const lines = ['']
  for (const word of text.split(/\s+/)) {
    const last = lines.length - 1
    if (!lines[last]) lines[last] = word
    else if (lines[last].length + 1 + word.length <= max) lines[last] += ' ' + word
    else lines.push(word)
  }
  return lines
}

const shortDate = (iso, year) => {
  const [y, m, d] = iso.split('-').map(Number)
  return `${MONTHS[m - 1]} ${d}${year ? `, ${y}` : ''}`
}
const dateRange = (a, b) => (a === b ? shortDate(a, true) : `${shortDate(a, a.slice(0, 4) !== b.slice(0, 4))} to ${shortDate(b, true)}`)

// ---------- card: one SVG with its own font, keyframes and text ----------

// Hidden state of each move. The visible state is always the plain, finished drawing.
const MOVES = {
  pop: { from: 'opacity:0;transform:scale(.2)', over: 'opacity:1;transform:scale(1.14)', to: 'opacity:1;transform:none', time: 0.34 },
  flip: { from: 'opacity:0;transform:scaleX(0)', over: 'opacity:1;transform:scaleX(1.05)', to: 'opacity:1;transform:none', time: 0.5 },
  drop: { from: 'opacity:0;transform:translateY(-70px)', over: 'opacity:1;transform:translateY(3px)', to: 'opacity:1;transform:none', time: 0.36 },
  fade: { from: 'opacity:0', over: 'opacity:.8', to: 'opacity:1', time: 0.24 },
}

class Card {
  constructor(name, mode, width, height, title) {
    Object.assign(this, { name, mode, width, height: Math.round(height), title, body: [], defs: [], css: new Map(), chars: { 400: new Set(), 700: new Set() } })
    this.c = config.colors[mode]
    this.sq = this.c.squares
    this.accent = mode === 'light' ? this.sq[3] : this.sq[4]
  }

  add(...parts) {
    this.body.push(...parts)
    return this
  }

  keyframes(id, frames, easing = 'ease-out') {
    this.css.set(id, `@keyframes ${id}{${frames}}.${id}{animation:${id} ${LOOP}s ${easing} infinite}`)
    return id
  }

  // Class for something that appears `at` seconds into the loop.
  at(move, at) {
    const tick = Math.round(at / 0.05)
    const id = move[0] + move[1] + tick
    if (!this.css.has(id)) {
      const { from, over, to, time } = MOVES[move]
      const start = tick * 0.05
      const end = CLEAR + Math.min(start, 4) * 0.08
      const p = (s) => n((s / LOOP) * 100) + '%'
      this.keyframes(id, `0%,${p(start)}{${from}}${p(start + time * 0.65)}{${over}}${p(start + time)},${p(end)}{${to}}${p(end + 0.35)},to{${from}}`)
    }
    return 'a ' + id
  }

  text(x, y, str, { size = 20, weight = 400, fill = this.c.text, anchor, cls } = {}) {
    str = String(str).normalize('NFC')
    for (const ch of str) this.chars[weight].add(ch)
    this.add(
      `<text x="${n(x)}" y="${n(y)}" font-size="${size}"${weight === 700 ? ' font-weight="700"' : ''} fill="${fill}"` +
        `${anchor ? ` text-anchor="${anchor}"` : ''}${cls ? ` class="${cls}"` : ''}>${esc(str)}</text>`,
    )
  }

  heading(str, sub) {
    this.add(square(30, 32, 16, this.accent))
    this.text(58, 48, str, { size: 24, weight: 700 })
    if (sub) this.text(this.width - 30, 47, sub, { size: 18, fill: this.c.muted, anchor: 'end' })
  }

  sampleLabel(x, y) {
    const w = 11 * 9.6 + 20
    this.add(`<rect x="${n(x - w)}" y="${y - 18}" width="${n(w)}" height="26" rx="5" fill="${this.sq[0]}" stroke="${this.c.border}"/>`)
    this.text(x - w / 2, y, 'Sample data', { size: 16, fill: this.c.muted, anchor: 'middle' })
  }

  async svg() {
    let css = ''
    for (const weight of [400, 700]) {
      if (!this.chars[weight].size) continue
      const font = await subsetFont(FONTS[weight], [...this.chars[weight]].sort().join(''), { targetFormat: 'woff2' })
      css += `@font-face{font-family:JBM;font-weight:${weight};src:url(data:font/woff2;base64,${font.toString('base64')}) format("woff2")}`
    }
    css += 'text{font-family:JBM,"JetBrains Mono",ui-monospace,Menlo,Consolas,monospace;white-space:pre}'
    if (this.css.size) {
      css += `@media (prefers-reduced-motion:no-preference){.a{transform-box:fill-box;transform-origin:center}${[...this.css.values()].join('')}}`
    }
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" width="${this.width}" height="${this.height}" viewBox="0 0 ${this.width} ${this.height}" role="img">` +
      `<title>${esc(this.title)}</title><style>${css}</style>` +
      (this.defs.length ? `<defs>${this.defs.join('')}</defs>` : '') +
      `<rect x=".5" y=".5" width="${this.width - 1}" height="${this.height - 1}" rx="14" fill="${this.c.card}" stroke="${this.c.border}"/>` +
      `${this.body.join('')}</svg>\n`
    )
  }
}

const FONTS = {}
for (const [weight, file] of [[400, 'Regular'], [700, 'Bold']]) {
  FONTS[weight] = await readFile(require.resolve(`jetbrains-mono/fonts/webfonts/JetBrainsMonoNL-${file}.woff2`))
}

const square = (x, y, s, fill, cls) =>
  `<rect x="${n(x)}" y="${n(y)}" width="${n(s)}" height="${n(s)}" rx="${n(s * 0.2)}" fill="${fill}"${cls ? ` class="${cls}"` : ''}/>`

// Many same-coloured squares as one path. The round-joined stroke gives the rounded corners.
function squares(points, s, fill, cls) {
  if (!points.length) return ''
  const r = s * 0.18
  const w = n(s - 2 * r)
  const d = points.map(([x, y]) => `M${n(x + r)} ${n(y + r)}h${w}v${w}h-${w}z`).join('')
  return `<path d="${d}" fill="${fill}" stroke="${fill}" stroke-width="${n(2 * r)}" stroke-linejoin="round"${cls ? ` class="${cls}"` : ''}/>`
}

// Collects squares by colour and animation class, so a big grid stays a small number of elements.
class Layer {
  groups = new Map()
  put(x, y, fill, cls = '') {
    const key = fill + '|' + cls
    if (!this.groups.has(key)) this.groups.set(key, [])
    this.groups.get(key).push([x, y])
  }
  draw(s) {
    return [...this.groups].map(([key, points]) => squares(points, s, ...key.split('|'))).join('')
  }
}

// ---------- icons ----------

const logos = new Map(Object.values(simpleIcons).filter((i) => i?.slug).map((i) => [i.slug, i.path]))
// Simple 24x24 line icons for things simple-icons does not have.
const LINE_ICONS = {
  csharp: 'M10 7.5a5.5 5.5 0 1 0 0 9M15.5 8v8M19 8v8M13.5 10.5h7.5M13.5 13.5h7.5',
  signalr: 'M12 12h.01M8.5 15.5a5 5 0 0 1 0-7M15.5 8.5a5 5 0 0 1 0 7M5.5 18.5a9.2 9.2 0 0 1 0-13M18.5 5.5a9.2 9.2 0 0 1 0 13',
  tesseract: 'M3 8V3h5M16 3h5v5M21 16v5h-5M8 21H3v-5M8 9V8h8v1M12 8v8M10.5 16h3',
  hanzi: 'M12 3v4M4 7h16M7.5 7c1 6 5 11 12.5 13.5M16.5 7c-1 6-5 11-12.5 13.5',
  linkedin: 'M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM7.5 10.5V17M7.5 7.2v.01M11.5 17v-6.5M11.5 13.5a2.7 2.7 0 0 1 5.4 0V17',
  email: 'M3 5h18v14H3zM3 6l9 7 9-7',
  other: 'M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16',
}
function icon(slug, x, y, size, color) {
  const place = `transform="translate(${n(x)} ${n(y)}) scale(${n(size / 24)})"`
  if (logos.has(slug)) return `<path ${place} fill="${color}" d="${logos.get(slug)}"/>`
  return `<path ${place} fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="${LINE_ICONS[slug] ?? LINE_ICONS.other}"/>`
}

// ---------- 5x7 pixel font ----------

const GLYPHS = Object.fromEntries(
  `A 01110 10001 10001 11111 10001 10001 10001
B 11110 10001 10001 11110 10001 10001 11110
C 01110 10001 10000 10000 10000 10001 01110
D 11110 10001 10001 10001 10001 10001 11110
E 11111 10000 10000 11110 10000 10000 11111
F 11111 10000 10000 11110 10000 10000 10000
G 01110 10001 10000 10111 10001 10001 01110
H 10001 10001 10001 11111 10001 10001 10001
I 11111 00100 00100 00100 00100 00100 11111
J 00111 00010 00010 00010 00010 10010 01100
K 10001 10010 10100 11000 10100 10010 10001
L 10000 10000 10000 10000 10000 10000 11111
M 10001 11011 10101 10101 10001 10001 10001
N 10001 11001 10101 10101 10011 10001 10001
O 01110 10001 10001 10001 10001 10001 01110
P 11110 10001 10001 11110 10000 10000 10000
Q 01110 10001 10001 10001 10101 10010 01101
R 11110 10001 10001 11110 10100 10010 10001
S 01111 10000 10000 01110 00001 00001 11110
T 11111 00100 00100 00100 00100 00100 00100
U 10001 10001 10001 10001 10001 10001 01110
V 10001 10001 10001 10001 10001 01010 00100
W 10001 10001 10001 10101 10101 11011 10001
X 10001 10001 01010 00100 01010 10001 10001
Y 10001 10001 01010 00100 00100 00100 00100
Z 11111 00001 00010 00100 01000 10000 11111
0 01110 10001 10011 10101 11001 10001 01110
1 00100 01100 00100 00100 00100 00100 01110
2 01110 10001 00001 00110 01000 10000 11111
3 11110 00001 00001 01110 00001 00001 11110
4 00010 00110 01010 10010 11111 00010 00010
5 11111 10000 11110 00001 00001 10001 01110
6 01110 10000 10000 11110 10001 10001 01110
7 11111 00001 00010 00100 01000 01000 01000
8 01110 10001 10001 01110 10001 10001 01110
9 01110 10001 10001 01111 00001 00001 01110
- 00000 00000 00000 11111 00000 00000 00000
_ 00000 00000 00000 00000 00000 00000 11111
. 00000 00000 00000 00000 00000 00110 00110`
    .split('\n')
    .map((line) => [line[0], line.slice(2).split(' ')]),
)

// ---------- data ----------

// Made-up numbers, only used (and labelled) when nothing has been fetched.
function sampleData() {
  const rnd = random('sample')
  const days = []
  const start = Date.UTC(2025, 11, 21)
  for (let i = 0; i < 366; i++) {
    const inStreak = i >= 250 && i < 274
    const count = inStreak || rnd() > 0.55 ? 1 + Math.floor(rnd() ** 2 * 12) : 0
    days.push({ date: new Date(start + i * 864e5).toISOString().slice(0, 10), count, level: count ? Math.min(4, 1 + Math.floor(count / 3)) : 0 })
  }
  return {
    totals: { commits: 480, pullRequests: 36, issues: 12, stars: 25, repos: 9 },
    languages: { JavaScript: 520, CSS: 210, 'C#': 130, HTML: 90, Shell: 50 },
    calendar: { total: days.reduce((s, d) => s + d.count, 0), days },
  }
}

let data
let sample = false
try {
  data = JSON.parse(await readFile(here('data/github.json'), 'utf8'))
} catch (err) {
  if (err.code !== 'ENOENT') throw err
  data = sampleData()
  sample = true
  console.log('No data/github.json: using sample data, labelled on the cards.')
}
const sampleNote = sample ? ' (sample data)' : ''

function streaks(days) {
  let run = []
  let longest = []
  for (const day of days) {
    run = day.count ? [...run, day] : []
    if (run.length > longest.length) longest = run
  }
  // Today may still be empty without breaking the streak.
  let end = days.length
  if (end && !days[end - 1].count) end--
  let begin = end
  while (begin > 0 && days[begin - 1].count) begin--
  return { longest, current: days.slice(begin, end) }
}

// Whole percentages that always add up to exactly 100 (largest remainder).
function languageShares(sizes) {
  const sorted = Object.entries(sizes).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const total = sorted.reduce((s, [, v]) => s + v, 0)
  const top = sorted.length > 6 ? [...sorted.slice(0, 5), ['Other', sorted.slice(5).reduce((s, [, v]) => s + v, 0)]] : sorted
  const list = top.map(([name, v]) => ({ name, exact: (v / total) * 100, pct: Math.floor((v / total) * 100) }))
  const left = 100 - list.reduce((s, l) => s + l.pct, 0)
  const byRest = [...list].sort((a, b) => b.exact - b.pct - (a.exact - a.pct))
  for (let i = 0; i < left && list.length; i++) byRest[i % byRest.length].pct++
  return list
}

// ---------- portrait ----------

// Spreads the mid tones, where skin sits, so eyes, nose and mouth stay apart in only 7 shades.
const TONE_CURVE = [[0, 0], [0.12, 0.12], [0.3, 0.3], [0.42, 0.5], [0.55, 0.72], [0.7, 0.88], [1, 1]]

// 40x40 tones from 0 (darkest) to 6 (lightest), or -1 for the background.
async function portraitTones() {
  const size = 40
  const { file, crop, outline } = config.photo
  const image = sharp(await readFile(here(file))).rotate()
  const meta = await image.clone().toBuffer({ resolveWithObject: true })
  const box = crop ?? (() => {
    const s = Math.min(meta.info.width, meta.info.height)
    return { left: Math.floor((meta.info.width - s) / 2), top: Math.floor((meta.info.height - s) / 2), size: s }
  })()
  const { data: px, info } = await sharp(meta.data)
    .extract({ left: box.left, top: box.top, width: box.size, height: box.size })
    .removeAlpha()
    .toColourspace('srgb')
    .resize(size, size, { kernel: 'lanczos3' })
    .sharpen({ sigma: 0.8, m1: 1, m2: 2 })
    .raw()
    .toBuffer({ resolveWithObject: true })
  const rgb = (i) => [px[i * info.channels], px[i * info.channels + 1], px[i * info.channels + 2]]

  let inside
  if (outline) {
    inside = (x, y) => {
      const u = box.left + ((x + 0.5) * box.size) / size
      const v = box.top + ((y + 0.5) * box.size) / size
      let hit = false
      for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
        const [xi, yi] = outline[i]
        const [xj, yj] = outline[j]
        if (yi > v !== yj > v && u < ((xj - xi) * (v - yi)) / (yj - yi) + xi) hit = !hit
      }
      return hit
    }
  } else {
    // No outline: flood in from the top and sides over colours close to their neighbour.
    const bg = new Set()
    const queue = []
    const visit = (x, y, from) => {
      const i = y * size + x
      if (x < 0 || y < 0 || x >= size || y >= size || bg.has(i)) return
      if (from !== undefined && Math.hypot(...rgb(i).map((v, k) => v - rgb(from)[k])) > 26) return
      bg.add(i)
      queue.push([x, y])
    }
    for (let i = 0; i < size; i++) visit(i, 0)
    for (let i = 0; i < size * 0.5; i++) visit(0, i), visit(size - 1, i)
    while (queue.length) {
      const [x, y] = queue.pop()
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) visit(x + dx, y + dy, y * size + x)
    }
    inside = (x, y) => !bg.has(y * size + x)
  }

  const luma = Array.from({ length: size * size }, (_, i) => {
    const [r, g, b] = rgb(i)
    return inside(i % size, Math.floor(i / size)) ? 0.299 * r + 0.587 * g + 0.114 * b : null
  })
  const sorted = luma.filter((v) => v !== null).sort((a, b) => a - b)
  const lo = sorted[Math.floor(sorted.length * 0.02)]
  const hi = sorted[Math.floor(sorted.length * 0.98)]
  return luma.map((v) => {
    if (v === null) return -1
    const level = Math.min(1, Math.max(0, (v - lo) / (hi - lo || 1)))
    const i = Math.max(1, TONE_CURVE.findIndex(([x]) => level <= x))
    const [x0, y0] = TONE_CURVE[i - 1]
    const [x1, y1] = TONE_CURVE[i]
    return Math.min(6, Math.floor((y0 + ((y1 - y0) * (level - x0)) / (x1 - x0)) * 7))
  })
}
const tones = await portraitTones()

// ---------- cards ----------

const cards = {}

cards.header = (mode) => {
  const card = new Card('header', mode, FULL, 420, `${config.fullName}: ${config.role}`)
  const { sq, c } = card
  const rnd = random('header')

  // Portrait. Dark tones are full squares on light cards and near-empty ones on dark cards.
  const stops = mode === 'light' ? [mix(sq[4], c.text, 0.55), sq[4], sq[3], sq[2], sq[1]] : [mix(sq[1], sq[0], 0.35), sq[2], sq[3], sq[4], mix(sq[4], c.text, 0.6)]
  const shades = Array.from({ length: 7 }, (_, i) => {
    const p = (i / 6) * 4
    const k = Math.min(3, Math.floor(p))
    return mix(stops[k], stops[k + 1], p - k)
  })
  const back = new Layer()
  const face = new Layer()
  tones.forEach((tone, i) => {
    const x = i % 40
    const y = Math.floor(i / 40)
    back.put(30 + x * 9, 30 + y * 9, sq[0])
    if (tone >= 0) face.put(30 + x * 9, 30 + y * 9, shades[tone], card.at('fade', 0.2 + ((x + 39 - y) / 78) * 1.9 + rnd() * 0.5))
  })
  card.add(back.draw(7.4), face.draw(7.4))

  // Name grid.
  const name = config.shortName.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'D').toUpperCase().slice(0, 8)
  const cols = 51
  const rows = 11
  const pitch = 16
  const gx = 432
  const gy = 40
  const lit = new Set()
  const first = Math.floor((cols - (name.length * 6 - 1)) / 2)
  ;[...name].forEach((ch, i) =>
    (GLYPHS[ch] ?? []).forEach((row, y) => [...row].forEach((bit, x) => bit === '1' && lit.add(`${first + i * 6 + x},${y + 2}`))),
  )
  const base = new Layer()
  const noise = new Layer()
  const letters = []
  const points = []
  const sweepIn = (x) => 0.9 + (x / cols) * 1.9
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const px = gx + x * pitch
      const py = gy + y * pitch
      base.put(px, py, sq[0])
      const level = rnd() < 0.55 ? 1 + Math.floor(rnd() ** 1.4 * 4) : 0
      // The opening random graph: gone at rest, back again for the start of each loop.
      if (level) {
        const tick = Math.round(sweepIn(x) / 0.05)
        const p = (s) => n((s / LOOP) * 100) + '%'
        const id = card.keyframes(`no${tick}`, `0%,${p(tick * 0.05 - 0.15)}{opacity:1}${p(tick * 0.05 + 0.15)},${p(CLEAR + 0.3)}{opacity:0}${p(CLEAR + 0.8)},to{opacity:1}`)
        noise.put(px, py, sq[level], id)
      }
      if (lit.has(`${x},${y}`)) {
        letters.push(square(px, py, 13.4, card.accent, card.at('pop', sweepIn(x) + 0.1 + y * 0.02)))
        points.push([px, py])
      }
    }
  }
  card.defs.push(
    `<clipPath id="n"><path d="${points.map(([x, y]) => `M${x} ${y}h13.4v13.4h-13.4z`).join('')}"/></clipPath>`,
    `<linearGradient id="s"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".75"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>`,
  )
  const sweep = card.keyframes(
    'sweep',
    `0%,25%{transform:none}38%{transform:translateX(1060px)}38.01%,62%{transform:none}75%{transform:translateX(1060px)}75.01%,to{transform:none}`,
    'linear',
  )
  card.add(
    base.draw(13.4),
    noise.draw(13.4).replaceAll('<path ', '<path opacity="0" '), // hidden at rest; the keyframes bring it back
    ...letters,
    `<g clip-path="url(#n)"><rect x="${gx - 200}" y="${gy}" width="180" height="${rows * pitch}" fill="url(#s)" class="${sweep}"/></g>`,
  )

  // Role and location, shrunk or wrapped to fit.
  const width = cols * pitch
  let size = 28
  let lines = [config.role]
  if (config.role.length * size * 0.6 > width) {
    size = Math.max(24, Math.floor(width / (config.role.length * 0.6)))
    lines = wrap(config.role, Math.floor(width / (size * 0.6))).slice(0, 2)
  }
  let y = lines.length > 1 ? 272 : 286
  lines.forEach((line, i) => card.text(gx, y + i * (size + 8), line, { size, weight: 700, cls: card.at('fade', 2.7 + i * 0.15) }))
  y += (lines.length - 1) * (size + 8) + 46
  card.add(square(gx, y - 15, 16, card.accent, card.at('pop', 3)))
  card.text(gx + 28, y, config.location, { size: 22, fill: c.muted, cls: card.at('fade', 3) })
  card.add(square(gx, y + 21, 16, sq[2], card.at('pop', 3.15)))
  card.text(gx + 28, y + 36, `github.com/${config.username}`, { size: 22, fill: c.muted, cls: card.at('fade', 3.15) })
  return card
}

cards.about = (mode) => {
  const items = config.about
  const rowH = 58
  const card = new Card('about', mode, FULL, 100 + items.length * rowH, `About ${config.fullName}, as a git log`)
  const { c, sq } = card
  card.heading('git log --graph')
  const x = 48
  items.forEach((item, i) => {
    const y = 104 + i * rowH
    const t = 0.3 + i * 0.75
    card.add(square(x - 11, y - 11, 22, i === 0 ? card.accent : sq[3], card.at('pop', t)))
    if (i < items.length - 1) {
      for (let k = 0; k < 4; k++) card.add(square(x - 3.5, y + 14.5 + k * 8, 6, sq[2], card.at('pop', t + 0.2 + k * 0.12)))
    }
    const cls = card.at('fade', t + 0.1)
    let tx = 88
    const put = (str, opts) => {
      card.text(tx, y + 7.5, str, { ...opts, cls })
      tx += (str.length + 1) * opts.size * 0.6
    }
    put(sha(`${item.message}\n${item.date}`).slice(0, 7), { size: 22, fill: card.accent })
    if (i === 0) put('(HEAD -> main)', { size: 22, weight: 700, fill: card.accent })
    const room = FULL - 60 - String(item.date).length * 12 - tx
    put(item.message, { size: Math.max(16, Math.min(22, Math.floor(room / (item.message.length * 0.6)))) })
    card.text(FULL - 30, y + 7, item.date, { size: 20, fill: c.muted, anchor: 'end', cls })
  })
  return card
}

cards.stack = (mode) => {
  const items = config.stack.slice(0, 16)
  const tile = 140
  const gap = (FULL - 60 - tile * 8) / 7
  const card = new Card('stack', mode, FULL, 74 + Math.ceil(items.length / 8) * (tile + gap) + 14, `Stack: ${items.map((s) => s.name).join(', ')}`)
  const { c, sq } = card
  card.heading('Stack')
  items.forEach((item, i) => {
    const x = 30 + (i % 8) * (tile + gap)
    const y = 74 + Math.floor(i / 8) * (tile + gap)
    const lines = wrap(item.name, 12).slice(0, 2)
    card.add(`<g class="${card.at('flip', 0.2 + i * 0.17)}"><rect x="${n(x)}" y="${n(y)}" width="${tile}" height="${tile}" rx="14" fill="${sq[0]}"/>`)
    card.add(icon(item.icon, x + tile / 2 - 25, y + (lines.length > 1 ? 18 : 26), 50, card.accent))
    lines.forEach((line, k) => card.text(x + tile / 2, y + (lines.length > 1 ? 97 : 111) + k * 22, line, { size: 18, anchor: 'middle', fill: c.text }))
    card.add('</g>')
  })
  return card
}

cards.stats = (mode) => {
  const t = data.totals
  const items = [['Commits', t.commits], ['PRs', t.pullRequests], ['Issues', t.issues], ['Stars', t.stars], ['Repos', t.repos]]
  const card = new Card('stats', mode, HALF, 420, `Stats${sampleNote}: ${items.map(([k, v]) => `${num(v)} ${k.toLowerCase()}`).join(', ')}`)
  const { c, sq } = card
  card.heading('Stats', sample ? '' : 'all time, log scale')
  if (sample) card.sampleLabel(HALF - 30, 47)
  const maxRows = 10
  const max = Math.max(1, ...items.map(([, v]) => v))
  const floor = 356
  const pitch = 25
  items.forEach(([label, value], i) => {
    const cx = 30 + 57 + i * 114
    const rows = value ? Math.max(1, Math.round((Math.log1p(value) / Math.log1p(max)) * maxRows)) : 0
    for (let col = 0; col < 3; col++) card.add(square(cx - 36.5 + col * pitch, floor - 23, 23, sq[0]))
    for (let row = 0; row < rows; row++) {
      const fill = [sq[2], sq[3], sq[4]][Math.min(2, Math.floor((row / maxRows) * 3))]
      for (let col = 0; col < 3; col++) {
        card.add(square(cx - 36.5 + col * pitch, floor - 23 - row * pitch, 23, fill, card.at('drop', 0.2 + i * 0.22 + row * 0.16 + col * 0.05)))
      }
    }
    const top = floor - Math.max(1, rows) * pitch
    card.text(cx, top - 10, num(value), { size: value > 99999 ? 20 : 26, weight: 700, anchor: 'middle', cls: card.at('fade', 0.4 + i * 0.22 + rows * 0.16) })
    card.text(cx, floor + 30, label, { size: 19, fill: c.muted, anchor: 'middle' })
  })
  return card
}

cards.languages = (mode) => {
  const list = languageShares(data.languages)
  const card = new Card('languages', mode, HALF, 420, `Languages${sampleNote}: ${list.map((l) => `${l.name} ${l.pct || '<1'}%`).join(', ') || 'none yet'}`)
  const { c, sq } = card
  card.heading('Languages', sample ? '' : '1 square = 1%')
  if (sample) card.sampleLabel(HALF - 30, 47)
  // One hue, strongest first; the legend repeats the fill order.
  const ramp = mode === 'light'
    ? [sq[3], sq[4], sq[2], mix(sq[4], c.text, 0.6), sq[1], c.muted]
    : [sq[4], sq[3], mix(sq[4], c.text, 0.6), sq[2], sq[1], c.muted]
  const cells = list.flatMap((l, i) => Array(l.pct).fill(ramp[i]))
  for (let i = 0; i < 100; i++) {
    const x = 30 + (i % 10) * 31
    const y = 82 + Math.floor(i / 10) * 31
    card.add(square(x, y, 28, sq[0]))
    if (cells[i]) card.add(square(x, y, 28, cells[i], card.at('pop', 0.2 + i * 0.03)))
  }
  let start = 0
  list.forEach((l, i) => {
    const y = 106 + i * 50
    const cls = card.at('fade', 0.3 + start * 0.03)
    start += l.pct
    card.add(square(366, y - 16, 18, ramp[i], cls))
    card.text(394, y, l.name.length > 12 ? l.name.slice(0, 11) + '…' : l.name, { size: 20, cls })
    card.text(HALF - 30, y, l.pct ? `${l.pct}%` : '<1%', { size: 20, weight: 700, anchor: 'end', cls })
  })
  if (!list.length) card.text(366, 106, 'No code yet', { size: 20, fill: c.muted })
  return card
}

cards.streak = (mode) => {
  const { days, total } = data.calendar
  const { longest, current } = streaks(days)
  const card = new Card(
    'streak', mode, FULL, 330,
    `Contributions${sampleNote}: ${num(total)} in the last year, current streak ${plural(current.length, 'day')}, longest streak ${plural(longest.length, 'day')}`,
  )
  const { c, sq } = card
  card.heading('Contributions', sample ? '' : 'last 12 months')
  if (sample) card.sampleLabel(FULL - 30, 47)

  const pitch = 17
  const gx = 30
  const gy = 116
  const startDay = days.length ? new Date(days[0].date + 'T00:00:00Z').getUTCDay() : 0
  const place = new Map(days.map((d, i) => [d.date, [Math.floor((i + startDay) / 7), (i + startDay) % 7]]))
  const back = new Layer()
  const graph = new Layer()
  let lastLabel = -9
  days.forEach((d, i) => {
    const [col, row] = place.get(d.date)
    back.put(gx + col * pitch, gy + row * pitch, sq[0])
    if (d.level) graph.put(gx + col * pitch, gy + row * pitch, sq[d.level], card.at('fade', 0.2 + col * 0.025 + row * 0.03))
    if (d.date.endsWith('-01') || i === 0) {
      const late = i === 0 && Number(d.date.slice(8)) > 15 // a stub month would collide with the next label
      if (!late && col - lastLabel > 2 && col < 51) {
        card.text(gx + col * pitch, gy - 12, MONTHS[Number(d.date.slice(5, 7)) - 1], { size: 16, fill: c.muted })
        lastLabel = col
      }
    }
  })
  card.add(back.draw(14), graph.draw(14))
  // Longest streak, one day at a time.
  const span = Math.min(3, longest.length * 0.14)
  longest.forEach((d, i) => {
    const [col, row] = place.get(d.date)
    card.add(
      `<rect x="${gx + col * pitch}" y="${gy + row * pitch}" width="14" height="14" rx="2.8" fill="${card.accent}" stroke="${c.text}" stroke-width="2" class="${card.at('pop', 1.9 + (i / longest.length) * span)}"/>`,
    )
  })

  const ly = gy + 7 * pitch + 36
  card.text(gx, ly, 'Less', { size: 16, fill: c.muted })
  sq.forEach((fill, i) => card.add(square(gx + 48 + i * pitch, ly - 12, 14, fill)))
  card.text(gx + 48 + 5 * pitch + 7, ly, 'More', { size: 16, fill: c.muted })
  if (longest.length) {
    card.add(`<rect x="${gx + 222}" y="${ly - 12}" width="14" height="14" rx="2.8" fill="${card.accent}" stroke="${c.text}" stroke-width="2"/>`)
    card.text(gx + 246, ly, 'Longest streak', { size: 16, fill: c.muted })
  }

  const facts = [
    [num(total), 'contributions', days.length ? dateRange(days[0].date, days.at(-1).date) : ''],
    [plural(current.length, 'day'), 'current streak', current.length ? dateRange(current[0].date, current.at(-1).date) : 'Starts with the next commit'],
    [plural(longest.length, 'day'), 'longest streak', longest.length ? dateRange(longest[0].date, longest.at(-1).date) : 'No streak yet'],
  ]
  facts.forEach(([big, label, dates], i) => {
    const y = 102 + i * 80
    const cls = card.at('fade', 0.8 + i * 0.7)
    card.add(square(956, y - 20, 8, i === 2 ? card.accent : sq[3], cls), square(956, y - 9, 8, sq[2], cls), square(956, y + 2, 8, sq[1], cls))
    card.text(978, y, big, { size: 26, weight: 700, cls })
    card.text(978 + (big.length + 0.7) * 15.6, y, label, { size: 17, fill: c.muted, cls })
    card.text(978, y + 27, dates, { size: 16, fill: c.muted, cls })
  })
  return card
}

cards.projects = (mode) => {
  const card = new Card('projects', mode, FULL, 80, 'Projects')
  card.heading('Projects')
  const rnd = random('projects')
  for (let i = 0; i < 44; i++) {
    const x = 1250 - (44 - i) * 22 + 4
    card.add(square(x, 31, 18, card.sq[0]))
    const level = Math.floor(rnd() * 5)
    if (level) card.add(square(x, 31, 18, card.sq[level], card.at('pop', 0.1 + i * 0.05)))
  }
  return card
}

const projects = config.projects.slice(0, 4)
projects.forEach((project, index) => {
  cards[`project-${index + 1}`] = (mode) => {
    const card = new Card(`project-${index + 1}`, mode, HALF, 260, `${project.name}: ${project.description}`)
    const { c, sq } = card
    // A mirrored 5x5 pattern made from the repo name, like GitHub's default avatars.
    const bits = parseInt(sha(project.name).slice(0, 8), 16)
    for (let y = 0; y < 5; y++) {
      for (let x = 0; x < 5; x++) {
        const px = HALF - 30 - 5 * 16 + x * 16 + 2
        const py = 30 + y * 16
        card.add(square(px, py, 14, sq[0]))
        const on = (bits >>> (y * 3 + Math.min(x, 4 - x))) & 1
        if (on) card.add(square(px, py, 14, y % 2 ? sq[3] : card.accent, card.at('pop', 0.3 + index * 0.15 + (x + y) * 0.12)))
      }
    }
    const size = Math.min(28, Math.floor(470 / (project.name.length * 0.6)))
    card.text(30, 56, project.name, { size, weight: 700 })
    wrap(project.description, 40).slice(0, 3).forEach((line, i) => card.text(30, 96 + i * 29, line, { size: 19, fill: c.muted }))
    const y = 224
    card.add(square(30, y - 16, 18, card.accent, card.at('pop', 0.9 + index * 0.15)))
    card.text(56, y, project.language, { size: 19 })
    let x = HALF - 30
    ;[...project.tags].slice(0, 3).reverse().forEach((tag, i) => {
      const w = tag.length * 10.2 + 22
      x -= w
      card.add(`<g class="${card.at('pop', 1.5 + index * 0.15 - i * 0.15)}"><rect x="${n(x)}" y="${y - 23}" width="${n(w)}" height="32" rx="6" fill="${sq[0]}"/>`)
      card.text(x + w / 2, y - 1, tag, { size: 17, anchor: 'middle' })
      card.add('</g>')
      x -= 8
    })
    return card
  }
})

const links = config.links.slice(0, 4)
links.forEach((link, index) => {
  cards[`link-${index + 1}`] = (mode) => {
    const card = new Card(`link-${index + 1}`, mode, 300, 88, link.label)
    card.add(icon(link.icon, 24, 26, 36, card.accent))
    card.text(76, 53, link.label, { size: 25, weight: 700 })
    for (let i = 0; i < 6; i++) {
      const x = 242 + (i % 2) * 17
      const y = 19 + Math.floor(i / 2) * 17
      card.add(square(x, y, 14, card.sq[0]))
      card.add(square(x, y, 14, card.sq[[1, 2, 2, 3, 3, 4][i]], card.at('pop', 0.3 + index * 0.25 + i * 0.12)))
    }
    return card
  }
})

cards.footer = (mode) => {
  const card = new Card('footer', mode, FULL, 170, 'git push origin main: Everything up-to-date')
  const { c, sq } = card
  card.text(30, 50, '$', { size: 24, weight: 700, fill: card.accent })
  ;[...'git push origin main'].forEach((ch, i) => ch !== ' ' && card.text(58.8 + i * 14.4, 50, ch, { size: 24, weight: 700, cls: card.at('fade', 0.2 + i * 0.05) }))
  const count = 61
  for (let i = 0; i < count; i++) {
    const x = 30 + i * 20.05
    card.add(square(x, 76, 17, sq[0]))
    card.add(square(x, 76, 17, sq[1 + Math.min(3, Math.floor((i / count) * 4))], card.at('pop', 1.4 + i * 0.03)))
  }
  card.text(30, 134, 'Everything up-to-date', { size: 24, fill: c.muted, cls: card.at('fade', 3.4) })
  return card
}

// ---------- write files ----------

await mkdir(here('cards/'), { recursive: true })
const written = new Set()
const titles = {}
for (const [name, draw] of Object.entries(cards)) {
  for (const mode of ['light', 'dark']) {
    const card = draw(mode)
    const svg = await card.svg()
    const { width, height } = await sharp(Buffer.from(svg)).metadata() // throws if the SVG is not valid
    if (width !== card.width || height !== card.height) throw new Error(`${name}-${mode}: unexpected size ${width}x${height}`)
    titles[name] = card.title
    written.add(`${name}-${mode}.svg`)
    await writeFile(here(`cards/${name}-${mode}.svg`), svg)
  }
}
for (const file of await readdir(here('cards/'))) if (file.endsWith('.svg') && !written.has(file)) await rm(here(`cards/${file}`))

const picture = (name, width, url) => {
  const src = `profile/cards/${name}`
  const html =
    `<picture><source media="(prefers-color-scheme: dark)" srcset="${src}-dark.svg">` +
    `<source media="(prefers-color-scheme: light)" srcset="${src}-light.svg">` +
    `<img src="${src}-light.svg" width="${width}" alt="${esc(titles[name])}"></picture>`
  return url ? `<a href="${esc(url)}">${html}</a>` : html
}
const row = (...items) => `<p align="center">\n${items.map((i) => '  ' + i).join('\n')}\n</p>`
const projectCards = projects.map((p, i) => picture(`project-${i + 1}`, '49%', p.url))
const blocks = [
  '<!-- Generated by profile/render.mjs. Edit profile/config.json instead. -->',
  row(picture('header', '100%')),
  row(picture('about', '100%')),
  row(picture('stack', '100%')),
  row(picture('stats', '49%'), picture('languages', '49%')),
  row(picture('streak', '100%')),
]
if (projects.length) blocks.push(row(picture('projects', '100%')))
for (let i = 0; i < projectCards.length; i += 2) blocks.push(row(...projectCards.slice(i, i + 2)))
if (links.length) blocks.push(row(...links.map((l, i) => picture(`link-${i + 1}`, '23%', l.url))))
blocks.push(row(picture('footer', '100%')))
await writeFile(here('../README.md'), blocks.join('\n\n') + '\n')
console.log(`Drew ${written.size} valid SVGs and README.md.`)
