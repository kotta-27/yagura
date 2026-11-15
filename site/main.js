// The hero's board ticks like the real sidebar; the log streams in; keys jump around.

const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches

// ── the prompt types itself ───────────────────────────
const typed = document.getElementById('typed')
const COMMAND = 'yagura-app .'
if (reduced) typed.textContent = COMMAND
else COMMAND.split('').forEach((ch, i) => setTimeout(() => (typed.textContent += ch), 500 + i * 85))

// ── the headline's first word retypes itself: watch your agents, steer them, review them ──
const word = document.getElementById('word')
const WORDS = ['watch', 'steer', 'review']
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let heroInView = true
new IntersectionObserver(([e]) => (heroInView = e.isIntersecting)).observe(document.querySelector('.hero'))
async function retype() {
  await sleep(2300 + 3200) // after the headline is drawn, and a moment to read it
  for (let i = 0; ; i++) {
    while (!heroInView || document.hidden) await sleep(500)
    const from = WORDS[i % WORDS.length]
    const to = WORDS[(i + 1) % WORDS.length]
    word.classList.add('typing')
    for (let n = from.length - 1; n >= 0; n--) (word.textContent = from.slice(0, n), await sleep(65))
    await sleep(280)
    for (let n = 1; n <= to.length; n++) (word.textContent = to.slice(0, n), await sleep(105 + Math.random() * 60))
    await sleep(500)
    word.classList.remove('typing')
    await sleep(to === 'watch' ? 4200 : 3000)
  }
}
if (!reduced) retype()

// ── the board: three spaces, their agents, the five hours ──
const agents = [
  { space: 'yagura', name: 'native select picker', state: 'edit style.css', secs: 252 },
  { space: 'yagura', name: 'find old select uses', state: 'grep', secs: 35, sub: true },
  { space: 'storefront', name: 'checkout bar overlap', state: '2/3 edit', secs: 478 },
  { space: 'api', name: 'per-key rate limit', state: 'go test', secs: 80 },
  { space: 'yagura', name: 'readme in english', state: 'done', secs: null, done: true },
]
const rows = document.getElementById('rows')
const sum = document.getElementById('board-sum')
const fmt = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
function draw() {
  rows.innerHTML = agents
    .map(
      (a) =>
        `<div class="row${a.wait ? ' wait' : ''}${a.done ? ' done' : ''}${a.sub ? ' sub' : ''}" role="row">` +
        `<span>${a.space}</span><span class="ag">${a.name}</span>` +
        `<span class="st">${a.wait ? 'NEEDS YOU' : a.state}</span><span class="tm">${a.secs == null ? '—' : fmt(a.secs)}</span></div>`,
    )
    .join('')
  const running = agents.filter((a) => !a.done && !a.wait).length
  const asking = agents.filter((a) => a.wait).length
  sum.innerHTML = `${running} running` + (asking ? ` · <span class="n">${asking} needs you</span>` : '')
}
// Every few seconds the first agent stops to ask, then carries on; the steps move along.
const STEPS = ['edit style.css', 'read Overlays.vue', 'npm run check', 'edit Overlays.vue']
let tick = 0
function step() {
  tick++
  for (const a of agents) if (a.secs != null && !a.wait) a.secs++
  if (tick % 9 === 0) agents[0].wait = !agents[0].wait
  if (tick % 9 === 4 && !agents[0].wait) agents[0].state = STEPS[((tick / 9) | 0) % STEPS.length]
  if (tick % 13 === 0) agents[2].state = agents[2].state === '2/3 edit' ? '3/3 preview' : '2/3 edit'
  draw()
}
draw()
if (!reduced) setInterval(step, 1000)

// The five hours: a bar of blocks, and the time left counting down.
const bar = document.getElementById('limit-bar')
const pct = document.getElementById('limit-pct')
const leftEl = document.getElementById('limit-left')
let used = 46
let left = 3 * 3600 + 7 * 60
function limit() {
  const n = 22
  const full = Math.round((used / 100) * n)
  bar.innerHTML = '█'.repeat(full) + `<span class="rest">${'░'.repeat(n - full)}</span>`
  pct.textContent = `${Math.round(used)}%`
  leftEl.textContent = `${Math.floor(left / 3600)}h${String(Math.floor((left % 3600) / 60)).padStart(2, '0')}m`
}
limit()
if (!reduced)
  setInterval(() => {
    left = Math.max(0, left - 60)
    used = Math.min(99, used + 0.05)
    limit()
  }, 1000)

// ── the town at night: a row of buildings, their windows lit by agents at work ──
const town = document.getElementById('town')
function buildTown() {
  // A fixed seed, so the skyline is the same on every visit.
  let seed = 27
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  const probe = document.createElement('span')
  probe.textContent = 'M'
  town.append(probe)
  const cw = probe.getBoundingClientRect().width || 7.2
  probe.remove()
  const W = Math.ceil(town.clientWidth / cw)
  const H = 8
  const grid = Array.from({ length: H }, () => Array(W).fill(' '))
  for (let x = 1; x < W - 4; ) {
    const w = 5 + Math.floor(rnd() * 7)
    const h = 3 + Math.floor(rnd() * (H - 3))
    if (x + w >= W) break
    const top = H - 1 - h
    grid[top][x] = '┌'
    grid[top][x + w - 1] = '┐'
    for (let i = x + 1; i < x + w - 1; i++) grid[top][i] = '─'
    for (let y = top + 1; y < H - 1; y++) {
      grid[y][x] = '│'
      grid[y][x + w - 1] = '│'
      for (let i = x + 1; i < x + w - 1; i++) grid[y][i] = (i - x) % 2 === 0 ? '\0' : ' '
    }
    x += w + Math.floor(rnd() * 3)
  }
  for (let i = 0; i < W; i++) grid[H - 1][i] = '▁'
  town.innerHTML =
    grid
      .slice(0, -1)
      .map((r) => r.join('').replace(/\0/g, () => `<i${rnd() < 0.18 ? ' class="on"' : ''}>▪</i>`))
      .join('\n') + `\n<span class="ground">${grid[H - 1].join('')}</span>`
}
buildTown()
let townW = innerWidth
addEventListener('resize', () => {
  if (Math.abs(innerWidth - townW) < 40) return
  townW = innerWidth
  buildTown()
})
// Now and then a light goes on or off; once in a while one turns amber — it needs you.
if (!reduced)
  setInterval(() => {
    const ws = town.getElementsByTagName('i')
    if (!ws.length) return
    const w = ws[(Math.random() * ws.length) | 0]
    if (w.classList.contains('ask')) w.classList.remove('ask', 'on')
    else if (!w.classList.contains('on')) w.classList.add('on', ...(Math.random() < 0.12 ? ['ask'] : []))
    else w.classList.remove('on')
  }, 450)

// ── things appear as they come into view ──────────────
const seen = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue
      e.target.classList.add('in')
      seen.unobserve(e.target)
    }
  },
  { rootMargin: '0px 0px -10% 0px' },
)
for (const el of document.querySelectorAll('.reveal')) seen.observe(el)

// The log streams in line by line once it's on screen.
const log = document.getElementById('watchlog')
new IntersectionObserver(
  ([e], obs) => {
    if (!e.isIntersecting) return
    obs.disconnect()
    ;[...log.children].forEach((li, i) => setTimeout(() => li.classList.add('in'), reduced ? 0 : i * 260))
  },
  { threshold: 0.2 },
).observe(log)

// ── the tour: the window follows the steps, its light on the part each one is about ──
const steps = [...document.querySelectorAll('.step')]
const screen = document.querySelector('.screen')
const zoom = document.getElementById('zoom')
const dim = document.getElementById('tour-dim')
const spotsEl = document.getElementById('tour-spots')
const counter = document.getElementById('tour-n')
const stamp = document.getElementById('tour-stamp')
const dotsEl = document.getElementById('tour-dots')
const regions = (s) => s.split(';').map((r) => r.split(',').map(Number))
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

/** Shows one picture, zoomed so the regions (x, y, w, h in % of it) fill the window, the rest in shadow. */
function frame(shot, rs, max = 2.2) {
  for (const img of zoom.querySelectorAll('img')) img.classList.toggle('on', img.dataset.shot === shot)
  const x0 = Math.min(...rs.map((r) => r[0]))
  const y0 = Math.min(...rs.map((r) => r[1]))
  const x1 = Math.max(...rs.map((r) => r[0] + r[2]))
  const y1 = Math.max(...rs.map((r) => r[1] + r[3]))
  // A small window (a phone) gets closer in; the picture is unreadable otherwise.
  const narrow = innerWidth < 980
  const fit = narrow ? 94 : 78
  const s = clamp(Math.min(fit / (x1 - x0), fit / (y1 - y0)), 1, narrow ? max * 1.6 : max)
  const tx = clamp(50 - (s * (x0 + x1)) / 2, 100 - 100 * s, 0)
  const ty = clamp(50 - (s * (y0 + y1)) / 2, 100 - 100 * s, 0)
  zoom.style.transform = `translate(${tx}%, ${ty}%) scale(${s})`
  const pad = 0.5
  dim.setAttribute('d', 'M0 0H100V100H0Z' + rs.map(([x, y, w, h]) => `M${x - pad} ${y - pad}v${h + 2 * pad}h${w + 2 * pad}v${-h - 2 * pad}Z`).join(''))
  while (spotsEl.children.length < rs.length) spotsEl.append(Object.assign(document.createElement('div'), { className: 'spot' }))
  ;[...spotsEl.children].forEach((el, i) => {
    const r = rs[i]
    el.hidden = !r
    if (r) Object.assign(el.style, { left: `${r[0] - pad}%`, top: `${r[1] - pad}%`, width: `${r[2] + 2 * pad}%`, height: `${r[3] + 2 * pad}%` })
  })
}

let current = -1
let flip = null
function activate(i) {
  if (i === current) return
  current = i
  const st = steps[i]
  steps.forEach((el, j) => el.classList.toggle('on', j === i))
  ;[...dotsEl.children].forEach((el, j) => el.classList.toggle('on', j === i))
  counter.textContent = `${String(i + 1).padStart(2, '0')}/${String(steps.length).padStart(2, '0')} ${st.dataset.tag}`
  screen.classList.toggle('amber', st.classList.contains('amber'))
  screen.classList.remove('allowed')
  stamp.classList.remove('show')
  for (const k of st.querySelectorAll('[data-allow]')) (k.classList.remove('done'), (k.textContent = 'y'))
  clearInterval(flip)
  const max = Number(st.dataset.max) || undefined
  frame(st.dataset.shot, regions(st.dataset.r), max)
  // A step with two moments (drag, then the result) plays them in turn.
  if (st.dataset.alt) {
    const phases = st.querySelectorAll('[data-phase]')
    let at = 0
    const show = () => {
      phases.forEach((p, j) => p.classList.toggle('on', j === at))
      if (at) frame(st.dataset.alt, regions(st.dataset.altR))
      else frame(st.dataset.shot, regions(st.dataset.r), max)
    }
    show()
    if (!reduced) flip = setInterval(() => ((at = 1 - at), show()), 2600)
  }
}

steps.forEach((st, i) => {
  const b = document.createElement('button')
  b.type = 'button'
  b.textContent = st.dataset.tag
  b.setAttribute('aria-label', `Step ${i + 1}: ${st.querySelector('h3').textContent}`)
  b.addEventListener('click', () => st.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' }))
  dotsEl.append(b)
})
activate(0)
const watch = new IntersectionObserver(
  (entries) => {
    for (const e of entries) if (e.isIntersecting) activate(steps.indexOf(e.target))
  },
  { rootMargin: '-50% 0px -50% 0px' },
)
for (const st of steps) watch.observe(st)

// The approval step can be answered from here: y, or a click on the key.
function allow() {
  if (!steps[current]?.querySelector('[data-allow]') || screen.classList.contains('allowed')) return
  screen.classList.add('allowed')
  for (const k of steps[current].querySelectorAll('[data-allow]')) (k.classList.add('done'), (k.textContent = '✓'))
  stamp.textContent = '✓ allowed — npm run check -- settings is running'
  stamp.classList.add('show')
}
for (const k of document.querySelectorAll('[data-allow]')) k.addEventListener('click', allow)
addEventListener('keydown', (e) => {
  if (e.key === 'y' && !e.metaKey && !e.ctrlKey && !e.altKey) allow()
})

// ── copy the install script ───────────────────────────
for (const b of document.querySelectorAll('[data-copy]')) {
  b.addEventListener('click', async () => {
    await navigator.clipboard.writeText(document.getElementById(b.dataset.copy).textContent)
    b.textContent = 'copied'
    b.classList.add('done')
    setTimeout(() => ((b.textContent = 'copy'), b.classList.remove('done')), 1600)
  })
}

// ── keys, as the header says: t l d f i ───────────────
const JUMP = { t: '#tour', l: '#log', d: '#doors', f: '#faq', i: '#install' }
addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.target.closest?.('input, textarea')) return
  const to = JUMP[e.key]
  if (to) document.querySelector(to).scrollIntoView({ behavior: reduced ? 'auto' : 'smooth' })
})
