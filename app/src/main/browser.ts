// What an agent does in a web pane's page: reads it, looks at it, clicks, types, presses keys
// and scrolls. Clicks and keys are made inside the page (in an isolated world, so the page never
// sees our variables): keyboard input sent from outside goes wherever yagura's window has focus,
// which is usually the user's own message box, and a click from outside takes that focus away.
// Events made inside the page are not "trusted", but they carry a user gesture, so popups and the
// like still open.
import type { WebContents } from 'electron'
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// The request and reply are the bridge's protocol; the limits too, so the tools' descriptions and the work agree.
import { MAX_VISITS, MAX_WAIT } from '../../../bridge/src/protocol.ts'
import type { BrowserReply, BrowserRequest } from '../../../bridge/src/protocol.ts'
// How a whiteboard is measured right after it is drawn; what is found is told to the agent by the bridge.
import { BOARD_CHECK, boardLoaded } from '../../../bridge/src/board-check.ts'

/**
 * Where an action happens in the page, for the window to show over the preview as it happens (the
 * page itself is never drawn on, so screenshots and recordings stay as the page is). In the page's
 * CSS px; `vw` is the page's width in those, to scale them to the pane. `travel` is how long the
 * shown cursor takes to get there; the click (or the typing) waits that long, so it lands as it arrives.
 */
export type PageMark =
  | { kind: 'click'; x: number; y: number; box: Rect; vw: number; travel: number }
  | { kind: 'type'; box: Rect; vw: number; travel: number }
  | { kind: 'press'; key: string }

/** How long the preview's cursor glides to where an agent clicks or types (see PageMark). */
export const CURSOR_TRAVEL_MS = 320
type Rect = { x: number; y: number; width: number; height: number }
type Mark = (m: PageMark) => void

/** The isolated world the lookups run in (any number the page itself does not use). */
const WORLD = 4721
/** Most elements listed in one reading of a page. */
const MAX_ELEMENTS = 250
/** Most characters of the page's text in one reading. */
const MAX_TEXT = 3000
/** Widest screenshot handed back, in pixels: wider costs tokens and shows nothing more. */
const MAX_SHOT_WIDTH = 1280
const SCRIPT_TIMEOUT = 15_000
/** Longest a recording runs before it stops by itself, in seconds. */
const MAX_RECORDING_S = 180
/** Milliseconds between the steps of a typed key (keydown and input, keyup, the next key). */
const KEY_GAP = 8

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// ── in the page (strings, so no bundler touches them) ───────

/** Numbers the elements one can act on and returns them, with the page's text. */
const SNAPSHOT = `(() => {
  const refs = (globalThis.__yaguraRefs = [])
  const vw = innerWidth, vh = innerHeight
  const clean = (s, n = 80) => (s || '').replace(/\\s+/g, ' ').trim().slice(0, n)
  const ROLES = { a: 'link', button: 'button', select: 'combobox', textarea: 'textbox', summary: 'button' }
  const INPUTS = { checkbox: 'checkbox', radio: 'radio', button: 'button', submit: 'button', reset: 'button', range: 'slider', file: 'file input', image: 'button' }
  const nameOf = (el) => {
    const by = el.getAttribute('aria-labelledby')
    const labelled = by && by.split(/\\s+/).map((id) => document.getElementById(id)?.innerText ?? '').join(' ')
    const label = el.labels?.length ? [...el.labels].map((l) => l.innerText).join(' ') : ''
    return clean(el.getAttribute('aria-label') || labelled || label || el.getAttribute('placeholder') || el.getAttribute('alt') || el.getAttribute('title') ||
      el.innerText || (el.type === 'submit' || el.type === 'button' ? el.value : ''))
  }
  const lines = []
  let hidden = 0
  const sel = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[contenteditable=""],[contenteditable=true],[tabindex]:not([tabindex="-1"]),' +
    '[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=combobox],[role=textbox],[role=slider],[role=searchbox],[role=treeitem]'
  for (const el of document.querySelectorAll(sel)) {
    const b = el.getBoundingClientRect()
    if (b.width < 1 || b.height < 1) continue
    const st = getComputedStyle(el)
    if (st.visibility === 'hidden' || Number(st.opacity) === 0) continue
    if (refs.length >= ${MAX_ELEMENTS}) { hidden++; continue }
    refs.push(el)
    const tag = el.tagName.toLowerCase()
    const role = el.getAttribute('role') || (tag === 'input' ? INPUTS[el.type] || 'textbox' : ROLES[tag]) || (el.isContentEditable ? 'textbox' : tag)
    const bits = []
    if (tag === 'input' && role === 'textbox' && el.type !== 'text') bits.push(el.type)
    if (tag === 'a') bits.push('→ ' + clean(el.getAttribute('href'), 60))
    if ('value' in el && (role === 'textbox' || role === 'slider') && el.value) bits.push('value=' + JSON.stringify(el.type === 'password' ? '•••' : clean(el.value, 60)))
    if (tag === 'select') bits.push('selected=' + JSON.stringify(clean(el.selectedOptions[0]?.text ?? '', 40)) + ' options=' + JSON.stringify([...el.options].slice(0, 12).map((o) => clean(o.text, 30))))
    if (el.checked || el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-selected') === 'true') bits.push('checked')
    if (el.getAttribute('aria-expanded')) bits.push('expanded=' + el.getAttribute('aria-expanded'))
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') bits.push('disabled')
    if (el === document.activeElement) bits.push('focused')
    if (b.bottom < 0) bits.push('above the view')
    else if (b.top > vh) bits.push('below the view')
    else if (b.right < 0 || b.left > vw) bits.push('outside the view')
    lines.push('[' + refs.length + '] ' + role + ' ' + JSON.stringify(nameOf(el)) + (bits.length ? ' ' + bits.join(', ') : ''))
  }
  const text = (document.body?.innerText ?? '').replace(/\\n\\s*\\n+/g, '\\n').trim()
  return {
    url: location.href,
    title: document.title,
    view: vw + '×' + vh,
    scroll: Math.round(scrollY) + ' of ' + Math.max(0, document.documentElement.scrollHeight - vh),
    lines,
    hidden,
    text: text.slice(0, ${MAX_TEXT}),
    cut: text.length > ${MAX_TEXT},
  }
})()`

/** Finds the element asked for, brings it into view, and says where its middle is. */
const FIND = (target: { ref?: number; selector?: string }) => `(() => {
  const t = ${JSON.stringify(target)}
  let el
  if (t.selector) {
    try { el = document.querySelector(t.selector) } catch { return { error: 'Not a valid CSS selector: ' + t.selector } }
    if (!el) return { error: 'Nothing on the page matches ' + t.selector }
  } else {
    el = (globalThis.__yaguraRefs ?? [])[t.ref - 1]
    if (!el) return { error: 'No element [' + t.ref + ']. Read the page again (browser_snapshot) for current numbers' }
    if (!el.isConnected) return { error: 'Element [' + t.ref + '] is no longer on the page. Read the page again (browser_snapshot)' }
  }
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
  const b = el.getBoundingClientRect()
  const x = b.left + b.width / 2, y = b.top + b.height / 2
  const hit = document.elementFromPoint(x, y)
  const name = (e) => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + ' "' + (e.getAttribute('aria-label') || e.innerText || e.value || '').replace(/\\s+/g, ' ').trim().slice(0, 40) + '"'
  return { x, y, box: { x: b.left, y: b.top, width: b.width, height: b.height }, vw: innerWidth, name: name(el), covered: hit && hit !== el && !el.contains(hit) && !hit.contains(el) ? name(hit) : null, tag: el.tagName.toLowerCase() }
})()`

/** The element a request names, or null (in the page). */
const LOOKUP = `(t) => {
  if (t.selector) { try { return document.querySelector(t.selector) } catch { return null } }
  const el = (globalThis.__yaguraRefs ?? [])[t.ref - 1]
  return el && el.isConnected ? el : null
}`

/** Shared by the scripts that act: what can take focus, and a keyboard event's details. */
const HELPERS = `
  const FOCUSABLE = 'a[href],button,input,select,textarea,summary,[tabindex],[contenteditable=""],[contenteditable=true]'
  const keyInit = (k) => ({ key: k.key, code: k.code, keyCode: k.keyCode, which: k.keyCode, altKey: !!(k.modifiers & 1), ctrlKey: !!(k.modifiers & 2),
    metaKey: !!(k.modifiers & 4), shiftKey: !!(k.modifiers & 8), bubbles: true, cancelable: true, composed: true, view: window })
  const isField = (t) => t.isContentEditable || t.tagName === 'TEXTAREA' ||
    (t.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'range', 'color'].includes(t.type))
  // A field a script will not edit (no execCommand) still takes text through its own value setter,
  // which frameworks that watch the value see as a change.
  const insert = (t, text) => {
    if (document.execCommand('insertText', false, text)) return
    if (!('value' in t)) return
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(t), 'value')?.set
    const from = t.selectionStart ?? t.value.length, to = t.selectionEnd ?? from
    set?.call(t, t.value.slice(0, from) + text + t.value.slice(to))
    t.setSelectionRange?.(from + text.length, from + text.length)
    t.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }))
  }
  const current = () => (document.activeElement && document.activeElement !== document.body ? document.activeElement : document.body)
`

/** Clicks an element the way a mouse does: pointer and mouse events at its middle, focus, then click. */
const CLICK = (target: { ref?: number; selector?: string }) => `(() => {
  ${HELPERS}
  const el = (${LOOKUP})(${JSON.stringify(target)})
  if (!el) return { error: 'The element is gone' }
  const b = el.getBoundingClientRect()
  const x = b.left + b.width / 2, y = b.top + b.height / 2
  const hit = document.elementFromPoint(x, y)
  const to = hit && el.contains(hit) ? hit : el
  const at = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, screenX: x, screenY: y, view: window, button: 0 }
  const ptr = { ...at, pointerId: 1, pointerType: 'mouse', isPrimary: true }
  to.dispatchEvent(new PointerEvent('pointerover', ptr))
  to.dispatchEvent(new MouseEvent('mouseover', at))
  to.dispatchEvent(new PointerEvent('pointermove', ptr))
  to.dispatchEvent(new MouseEvent('mousemove', at))
  to.dispatchEvent(new PointerEvent('pointerdown', { ...ptr, buttons: 1 }))
  if (to.dispatchEvent(new MouseEvent('mousedown', { ...at, buttons: 1 }))) {
    const f = to.closest(FOCUSABLE)
    if (f) f.focus()
    else if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur()
  }
  to.dispatchEvent(new PointerEvent('pointerup', ptr))
  to.dispatchEvent(new MouseEvent('mouseup', at))
  to.dispatchEvent(new MouseEvent('click', { ...at, detail: 1 }))
  return {}
})()`

/**
 * Replaces a field's content with text, one key at a time: every character gets its keydown,
 * keypress, input and keyup, so pages that check each key see it typed. A <select> takes the option instead.
 */
const TYPE = (target: { ref?: number; selector?: string }, text: string, keys: (KeyEvent | null)[]) => `(async () => {
  ${HELPERS}
  const el = (${LOOKUP})(${JSON.stringify(target)})
  if (!el) return { error: 'The field is gone' }
  const text = ${JSON.stringify(text)}
  if (el.tagName === 'SELECT') {
    const opt = [...el.options].find((o) => o.text.trim() === text || o.value === text) ?? [...el.options].find((o) => o.text.trim().toLowerCase().includes(text.toLowerCase()))
    if (!opt) return { error: 'No option ' + JSON.stringify(text) + '. Options: ' + JSON.stringify([...el.options].map((o) => o.text.trim())) }
    el.value = opt.value
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
    return { selected: opt.text.trim() }
  }
  el.focus()
  if (!el.contains(document.activeElement)) return { error: "It doesn't take text (not a field, or disabled)" }
  if (typeof el.select === 'function' && 'value' in el) el.select()
  else if (el.isContentEditable) getSelection().selectAllChildren(el)
  const keys = ${JSON.stringify(keys)}
  const chars = [...text]
  if (!chars.length && !document.execCommand('delete') && 'value' in el) insert(el, '')
  // A person's keys come apart in time, and frameworks update what they show in between (Vue's
  // v-model does after the input event): a keyup handler must see the value the key made.
  const pause = () => new Promise((r) => setTimeout(r, ${KEY_GAP}))
  for (const [i, ch] of chars.entries()) {
    const t = current()
    const init = keyInit(keys[i] ?? { key: ch, code: '', keyCode: 0, modifiers: 0 })
    if (t.dispatchEvent(new KeyboardEvent('keydown', init)) && t.dispatchEvent(new KeyboardEvent('keypress', { ...init, charCode: ch.codePointAt(0) }))) {
      // A line break is a new line in a text area, never Enter submitting a form.
      insert(t, ch === '\\r' ? '\\n' : ch)
    }
    await pause()
    t.dispatchEvent(new KeyboardEvent('keyup', init))
    await pause()
  }
  return {}
})()`

/** Presses a key on what has focus, doing what the browser would by default unless the page prevents it. */
const PRESS = (k: KeyEvent) => `(() => {
  ${HELPERS}
  const k = ${JSON.stringify(k)}
  const t = current()
  const init = keyInit(k)
  let did = ''
  const go = t.dispatchEvent(new KeyboardEvent('keydown', init))
  if (!go) did = 'the page handled it'
  else if (k.text) {
    if (t.dispatchEvent(new KeyboardEvent('keypress', { ...init, charCode: k.text.charCodeAt(0) }))) {
      if (k.key === 'Enter') {
        if (t.tagName === 'TEXTAREA' || t.isContentEditable) insert(t, '\\n')
        else if (isField(t) && t.form) { t.form.requestSubmit(); did = 'submitted the form' }
        else if (t.matches('a[href],button,summary,[role=button],[role=link],input[type=submit],input[type=button],input[type=checkbox],input[type=radio]')) { t.click(); did = 'activated ' + t.tagName.toLowerCase() }
      } else if (k.key === ' ' && !isField(t) && t.matches('button,summary,[role=button],[role=checkbox],[role=switch],input[type=checkbox],input[type=radio]')) {
        t.click()
        did = 'activated ' + t.tagName.toLowerCase()
      } else if (isField(t)) insert(t, k.text)
    }
  } else if (isField(t) && k.key === 'Backspace') document.execCommand('delete')
  else if (isField(t) && k.key === 'Delete') document.execCommand('forwardDelete')
  else if (k.key === 'Tab') {
    const all = [...document.querySelectorAll(FOCUSABLE)].filter((e) => !e.disabled && e.tabIndex >= 0 && e.getClientRects().length)
    const next = all[(all.indexOf(t) + (k.modifiers & 8 ? all.length - 1 : 1)) % all.length]
    next?.focus()
    if (next) did = 'moved focus'
  } else if (k.modifiers & 6 && k.key.toLowerCase() === 'a') document.execCommand('selectAll')
  t.dispatchEvent(new KeyboardEvent('keyup', init))
  return { did }
})()`

/** Whether what a wait is for has come: text shown, text gone, an element there. */
const WAIT_CHECK = (t: { text?: string; gone?: string; selector?: string }) => `(() => {
  const t = ${JSON.stringify(t)}
  const body = document.body?.innerText ?? ''
  if (t.text && !body.includes(t.text)) return false
  if (t.gone && body.includes(t.gone)) return false
  if (t.selector) {
    let el
    try { el = document.querySelector(t.selector) } catch { return { error: 'Not a valid CSS selector: ' + t.selector } }
    const b = el?.getBoundingClientRect()
    if (!b || b.width < 1 || b.height < 1) return false
  }
  return true
})()`

/**
 * Asks a Vue app's own router where a route path leads (in the page's main world, where the app
 * lives), and goes there as a RouterLink would. Null when the page has no Vue Router.
 */
const VUE_ROUTE = (path: string) => `(async () => {
  const router = document.querySelector('[data-v-app]')?.__vue_app__?.config?.globalProperties?.$router
  if (!router?.resolve || !router?.push) return null
  const to = router.resolve(${JSON.stringify(path)})
  await router.push(${JSON.stringify(path)}).catch(() => {})
  return { href: to.href, known: to.matched.length > 0, now: router.currentRoute.value.fullPath }
})()`

/** Resolves once the page has stopped changing for a moment (or after a few seconds of constant change). */
const QUIET = `new Promise((done) => {
  const started = Date.now()
  let calm
  const end = () => { seen.disconnect(); clearTimeout(calm); clearTimeout(cap); done(Date.now() - started) }
  const seen = new MutationObserver(() => { clearTimeout(calm); calm = setTimeout(end, 300) })
  seen.observe(document, { subtree: true, childList: true, characterData: true, attributes: true })
  calm = setTimeout(end, 300)
  const cap = setTimeout(end, 5000)
})`

/** The start of a page's text, for a glance at what is on it. */
const GLANCE = `({ title: document.title, text: (document.body?.innerText ?? '').replace(/\\s+/g, ' ').trim().slice(0, 300) })`

/**
 * Starts recording how the page moves: every frame's time, how the watched element looks at each
 * frame (place, size, opacity, transform), the animations running, text changes, long tasks and
 * layout shifts. Kept in the isolated world until RECORD_STOP; stops itself after a few minutes.
 */
const RECORD_START = (selector: string | null) => `(() => {
  globalThis.__yaguraRec?.stop()
  const SEL = ${JSON.stringify(selector)}
  let target = null
  if (SEL) {
    try { target = document.querySelector(SEL) } catch { return { error: 'Not a valid CSS selector: ' + SEL } }
  }
  const t0 = performance.now()
  const at = (t) => Math.round((t - t0) * 10) / 10
  const desc = (e) => !e?.tagName ? 'page' : e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + [...e.classList].slice(0, 2).map((c) => '.' + c).join('')
  const current = () => {
    if (SEL && !target?.isConnected) target = document.querySelector(SEL)
    return SEL ? target : document.body
  }
  const textLength = () => current()?.textContent?.length ?? 0
  const look = () => {
    const el = current()
    if (!el) return 'gone'
    const st = getComputedStyle(el)
    if (st.display === 'none' || st.visibility === 'hidden') return 'hidden'
    const b = el.getBoundingClientRect()
    return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height), Number(st.opacity).toFixed(2), st.transform].join('|')
  }
  const view = () => innerWidth + '×' + innerHeight
  const rec = { selector: SEL, frames: [], texts: [[0, textLength()]], looks: SEL ? [[0, look()]] : [], views: [[0, view()]], animations: {}, longTasks: [], shift: 0, visible: document.visibilityState === 'visible', stopped: false }
  const seen = new MutationObserver(() => {
    const n = textLength()
    if (n !== rec.texts[rec.texts.length - 1][1]) rec.texts.push([at(performance.now()), n])
  })
  seen.observe(document.documentElement, { subtree: true, childList: true, characterData: true })
  const tick = (now) => {
    if (rec.stopped) return
    const t = at(now)
    rec.frames.push(t)
    const v = view()
    if (v !== rec.views[rec.views.length - 1][1]) rec.views.push([t, v])
    if (SEL) {
      const l = look()
      if (l !== rec.looks[rec.looks.length - 1][1]) rec.looks.push([t, l])
    }
    for (const a of document.getAnimations()) {
      if (a.playState !== 'running') continue
      const name = a.animationName ?? (a.transitionProperty ? 'transition ' + a.transitionProperty : a.id || 'script animation')
      const key = name + ' ' + desc(a.effect?.target)
      const timing = a.effect?.getTiming?.() ?? {}
      const known = rec.animations[key]
      if (known) known.last = t
      else rec.animations[key] = { name, target: desc(a.effect?.target), duration: typeof timing.duration === 'number' ? timing.duration : null, iterations: timing.iterations ?? 1, first: t, last: t }
    }
    if (rec.frames.length < 40000) requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  let perf
  try {
    perf = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.startTime < t0) continue
        if (e.entryType === 'longtask') rec.longTasks.push([at(e.startTime), Math.round(e.duration)])
        else if (e.entryType === 'layout-shift' && !e.hadRecentInput) rec.shift += e.value
      }
    })
    perf.observe({ entryTypes: ['longtask', 'layout-shift'] })
  } catch {}
  const cap = setTimeout(() => rec.stop(), ${MAX_RECORDING_S} * 1000)
  rec.stop = () => {
    if (rec.stopped) return
    rec.stopped = true
    seen.disconnect()
    perf?.disconnect()
    clearTimeout(cap)
    rec.end = at(performance.now())
  }
  globalThis.__yaguraRec = rec
  return { startedAt: performance.timeOrigin + t0, watching: SEL ? (target ? desc(target) : 'nothing yet (it is looked for at every frame)') : 'the whole page' }
})()`

const RECORD_STOP = `(() => {
  const r = globalThis.__yaguraRec
  if (!r) return null
  r.stop()
  globalThis.__yaguraRec = null
  return { selector: r.selector, frames: r.frames, texts: r.texts, looks: r.looks, views: r.views, animations: Object.values(r.animations), longTasks: r.longTasks, shift: r.shift, end: r.end, visible: r.visible }
})()`

const VIEW_SIZE = `({ width: innerWidth, height: innerHeight })`

// ── keys ────────────────────────────────────────────────────

type KeyEvent = { key: string; code: string; keyCode: number; text?: string; modifiers: number }

const NAMED_KEYS: Record<string, [code: string, keyCode: number, text?: string]> = {
  Enter: ['Enter', 13, '\r'],
  Tab: ['Tab', 9],
  Escape: ['Escape', 27],
  Backspace: ['Backspace', 8],
  Delete: ['Delete', 46],
  Space: ['Space', 32, ' '],
  ArrowUp: ['ArrowUp', 38],
  ArrowDown: ['ArrowDown', 40],
  ArrowLeft: ['ArrowLeft', 37],
  ArrowRight: ['ArrowRight', 39],
  Home: ['Home', 36],
  End: ['End', 35],
  PageUp: ['PageUp', 33],
  PageDown: ['PageDown', 34],
}
const ALIASES: Record<string, string> = { esc: 'Escape', return: 'Enter', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', ' ': 'Space', del: 'Delete' }
const MODIFIERS: Record<string, number> = { alt: 1, option: 1, control: 2, ctrl: 2, meta: 4, cmd: 4, command: 4, shift: 8 }

/** "Enter", "Shift+Tab", "Meta+a" as the protocol wants a key; null for a name it does not know. */
export function keyEventOf(spec: string): KeyEvent | null {
  const parts = spec.split('+')
  // "Control++" means the plus key held with Control.
  if (spec.endsWith('++')) parts.splice(-2, 2, '+')
  let modifiers = 0
  for (const m of parts.slice(0, -1)) {
    const bit = MODIFIERS[m.trim().toLowerCase()]
    if (!bit) return null
    modifiers |= bit
  }
  const last = parts[parts.length - 1]
  const name = ALIASES[last.toLowerCase()] ?? Object.keys(NAMED_KEYS).find((k) => k.toLowerCase() === last.toLowerCase())
  if (name) {
    const [code, keyCode, text] = NAMED_KEYS[name]
    return { key: name === 'Space' ? ' ' : name, code, keyCode, text: modifiers & 6 ? undefined : text, modifiers }
  }
  if ([...last].length !== 1) return null
  const shifted = modifiers & 8 && /^[a-z]$/.test(last) ? last.toUpperCase() : last
  const upper = last.toUpperCase()
  const code = /^[A-Z]$/.test(upper) ? `Key${upper}` : /^[0-9]$/.test(last) ? `Digit${last}` : ''
  const keyCode = /^[A-Z0-9]$/.test(upper) ? upper.charCodeAt(0) : 0
  // Held with Control or Command, a letter is a shortcut, not something typed.
  return { key: shifted, code, keyCode, text: modifiers & 6 ? undefined : shifted, modifiers }
}

// ── doing it ────────────────────────────────────────────────

function withTimeout<T>(p: Promise<T>, what: string, ms = SCRIPT_TIMEOUT): Promise<T> {
  return Promise.race([p, sleep(ms).then(() => Promise.reject(new Error(`${what} took too long (is the page busy or showing a dialog?)`)))])
}

/** Runs a script in the page's isolated world; `gesture` lets what it does count as the user's doing (popups, fullscreen, …). */
const inPage = (wc: WebContents, code: string, gesture = false, ms = SCRIPT_TIMEOUT) =>
  withTimeout(wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code }], gesture), 'The page', ms)

async function cdp(wc: WebContents, method: string, params: Record<string, unknown> = {}) {
  if (!wc.debugger.isAttached()) wc.debugger.attach('1.3')
  return withTimeout(wc.debugger.sendCommand(method, params), method)
}

/** Waits for what an action set off: a moment for scripts, and a page that started loading to finish. */
async function settle(wc: WebContents) {
  await sleep(350)
  const until = Date.now() + 8000
  while (wc.isLoading() && Date.now() < until) await sleep(100)
}

async function snapshot(wc: WebContents): Promise<string> {
  const s = await inPage(wc, SNAPSHOT)
  const out = [`URL: ${s.url}`, `Title: ${s.title || '(none)'}`, `Viewport: ${s.view} CSS px, scrolled ${s.scroll}`, '']
  if (s.lines.length) out.push('Elements (use the number as `ref`):', ...s.lines)
  else out.push('No elements to act on.')
  if (s.hidden) out.push(`… ${s.hidden} more not listed`)
  out.push('', `Text on the page${s.cut ? ` (first ${MAX_TEXT} characters)` : ''}:`, s.text || '(none)')
  return out.join('\n')
}

async function find(wc: WebContents, r: BrowserRequest) {
  if (r.ref === undefined && !r.selector) throw new Error('Give `ref` (a number from browser_snapshot) or `selector`')
  const at = await inPage(wc, FIND({ ref: r.ref, selector: r.selector }))
  if (at.error) throw new Error(at.error)
  return at as { x: number; y: number; box: Rect; vw: number; name: string; covered: string | null; tag: string }
}

async function press(wc: WebContents, spec: string, mark: Mark): Promise<string> {
  const k = keyEventOf(spec)
  if (!k) throw new Error(`Unknown key: ${spec}. Use names such as Enter, Tab, Escape, ArrowDown, or one character, with Shift+ / Control+ / Alt+ / Meta+ in front`)
  mark({ kind: 'press', key: spec })
  const r = await inPage(wc, PRESS(k), true)
  return r.did ? ` (${r.did})` : ''
}

/**
 * Where a route path leads from the page shown, when the app cannot be asked: an app routed in
 * the fragment (`#/list`) takes the path there; otherwise it replaces the path. URLs stay as they are.
 */
export function routeUrl(current: string, page: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(page)) return page
  let here: URL
  try {
    here = new URL(current)
  } catch {
    return page
  }
  const path = page.startsWith('/') ? page : `/${page}`
  const hashed = /^#!?\//.exec(here.hash)
  if (hashed) return `${current.split('#')[0].replace(/\?.*$/, '')}${hashed[0].slice(0, -1)}${path}`
  // about:blank and file pages have no origin to put a path on.
  if (here.origin === 'null') return page
  return `${here.origin}${path}`
}

/** Widest picture of a page in a visit: several come back at once. */
const VISIT_SHOT_WIDTH = 800

/** Goes through pages one by one, saying for each where it landed, what it shows and what it logged. */
async function visit(wc: WebContents, r: BrowserRequest): Promise<BrowserReply> {
  const pages = (r.pages ?? []).slice(0, MAX_VISITS)
  if (!pages.length) throw new Error('Give `pages`: route paths such as /sign-in, or URLs')
  const shots = r.screenshots !== false
  const parts: NonNullable<BrowserReply['parts']> = []
  const logged: string[] = []
  const listen = (e: { level?: string; message?: string; sourceId?: string; lineNumber?: number }) => {
    if (e.level !== 'error' && e.level !== 'warning') return
    // Electron's own advice to app developers, not something the page did.
    if (String(e.message ?? '').startsWith('Electron Security Warning')) return
    const where = e.sourceId ? ` (${e.sourceId.replace(/^.*\//, '')}:${e.lineNumber ?? '?'})` : ''
    logged.push(`${e.level}: ${String(e.message ?? '').split('\n')[0].slice(0, 200)}${where}`)
  }
  wc.on('console-message', listen as never)
  let problems = 0
  try {
    for (const [i, page] of pages.entries()) {
      logged.length = 0
      let via = ''
      let note = ''
      const isUrl = /^[a-z][a-z0-9+.-]*:/i.test(page)
      const routed = isUrl ? null : await withTimeout(wc.executeJavaScript(VUE_ROUTE(page), true), 'The page').catch(() => null)
      if (routed) {
        via = 'Vue Router'
        if (!routed.known) note = 'No route matches this path in the app\'s router.'
      } else {
        via = isUrl ? 'URL' : 'URL worked out from the page shown'
        await wc.loadURL(routeUrl(wc.getURL(), page)).catch((err: Error) => (note = `Didn't load: ${err.message.split('\n')[0]}`))
      }
      await settle(wc)
      const quiet = await inPage(wc, QUIET).catch(() => 0)
      const seen = await inPage(wc, GLANCE).catch(() => ({ title: '', text: '' }))
      const lines = [`## ${i + 1}. ${page}`, `URL: ${wc.getURL()} (reached by ${via}; settled after ${(quiet / 1000).toFixed(1)}s)`, `Title: ${seen.title || '(none)'}`]
      if (note) lines.push(note)
      lines.push(logged.length ? `Console (${logged.length}):\n${logged.slice(0, 10).map((l) => `  ${l}`).join('\n')}` : 'Console: no errors or warnings')
      lines.push(`Text: ${seen.text || '(none)'}`)
      if (note || logged.some((l) => l.startsWith('error'))) problems++
      parts.push({ text: lines.join('\n') })
      if (shots) {
        const shot = await screenshot(wc, VISIT_SHOT_WIDTH).catch(() => null)
        if (shot?.image) parts.push({ image: shot.image })
      }
    }
  } finally {
    wc.off('console-message', listen as never)
  }
  const head = `Visited ${pages.length} page${pages.length === 1 ? '' : 's'}${problems ? `; ${problems} with errors` : ', no errors'}${(r.pages?.length ?? 0) > MAX_VISITS ? ` (only the first ${MAX_VISITS})` : ''}. The preview now shows the last one.`
  parts.unshift({ text: head })
  return { ok: true, text: parts.flatMap((p) => ('text' in p ? [p.text] : [])).join('\n\n'), parts }
}

// ── recording how the page moves ────────────────────────────

/** What the page hands back when a recording stops. Times are milliseconds from its start. */
export type PageRecording = {
  selector: string | null
  frames: number[]
  texts: [number, number][]
  looks: [number, string][]
  /** The viewport's size (w×h) at the start and whenever it changed: a pane being resized moves the page too. */
  views?: [number, string][]
  animations: { name: string; target: string; duration: number | null; iterations: number; first: number; last: number }[]
  longTasks: [number, number][]
  shift: number
  end: number
  visible: boolean
}

/** A frame later than this after the one before shows as a hitch (about three frames missed at 60 Hz). */
export const HITCH_MS = 50
/** A pause in arriving text this long reads as a stall. */
export const STALL_MS = 500

const secs = (ms: number) => `${(ms / 1000).toFixed(2)}s`
function quantile(sorted: number[], q: number) {
  if (!sorted.length) return 0
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]
}
const gapsOf = (times: number[]) => times.slice(1).map((t, i) => Math.round((t - times[i]) * 10) / 10)

/** How the watched element changed between two of its looks, in words. */
function lookChange(from: string, to: string): string {
  if (from === to) return 'no change'
  if (from === 'gone' || from === 'hidden') return to === 'gone' || to === 'hidden' ? `${from} → ${to}` : 'appeared'
  if (to === 'gone' || to === 'hidden') return 'disappeared'
  const [x1, y1, w1, h1, o1, t1] = from.split('|')
  const [x2, y2, w2, h2, o2, t2] = to.split('|')
  const out: string[] = []
  if (x1 !== x2 || y1 !== y2) out.push(`moved (${x1},${y1}) → (${x2},${y2})`)
  if (w1 !== w2 || h1 !== h2) out.push(`resized ${w1}×${h1} → ${w2}×${h2}`)
  if (o1 !== o2) out.push(`opacity ${o1} → ${o2}`)
  if (t1 !== t2) out.push(`transform ${t1} → ${t2}`)
  return out.join(', ') || 'no change'
}

/** Runs of changes that follow each other frame after frame (indexes into looks); an animation is a run of three or more. */
function runsOf(looks: [number, string][]): [number, number][] {
  const runs: [number, number][] = []
  for (let i = 1; i < looks.length; i++) {
    const last = runs[runs.length - 1]
    if (last && looks[i][0] - looks[last[1]][0] <= HITCH_MS) last[1] = i
    else runs.push([i, i])
  }
  return runs
}

/**
 * Reads a recording as an agent needs it: were the frames smooth, did things animate or jump,
 * how did text arrive. `paints` are the times the screen was redrawn, when known.
 */
export function recordingReport(r: PageRecording, paints: number[] | null = null): string {
  const out: string[] = []
  const changes = [...r.texts.slice(1).map(([t]) => t), ...r.looks.slice(1).map(([t]) => t), ...r.animations.flatMap((a) => [a.first, a.last])]
  const from = changes.length ? Math.min(...changes) : 0
  const to = changes.length ? Math.max(...changes) : r.end
  out.push(`Recorded ${secs(r.end)}${r.selector ? `, watching ${r.selector}` : ''}. ${changes.length ? `Things changed from ${secs(from)} to ${secs(to)}.` : 'Nothing on the page changed.'}`)

  // Frames: measured over the stretch where something moved (the whole recording if nothing did).
  const frames = r.frames.filter((t) => t >= from - 20 && t <= to + 20)
  if (r.frames.length < 2) out.push('Frames: none were drawn while recording (the preview may be hidden or in the background), so smoothness cannot be judged.')
  else {
    const gaps = gapsOf(frames.length >= 2 ? frames : r.frames)
    const sorted = [...gaps].sort((a, b) => a - b)
    const hitches = gaps.map((g, i) => [frames[i + 1], g]).filter(([, g]) => g > HITCH_MS)
    const span = Math.max(1, (frames.at(-1) ?? 0) - (frames[0] ?? 0))
    const verdict = hitches.length ? `NOT SMOOTH — ${hitches.length} hitch${hitches.length === 1 ? '' : 'es'} over ${HITCH_MS}ms` : 'smooth'
    out.push(`Frames: ${verdict} (${gaps.length} frames, ${Math.round((gaps.length / span) * 1000)} per second; gap median ${quantile(sorted, 0.5)}ms, 95% under ${quantile(sorted, 0.95)}ms, longest ${sorted.at(-1)}ms)`)
    if (hitches.length) out.push(`  Hitches: ${hitches.slice(0, 6).map(([t, g]) => `${g}ms before ${secs(t)}`).join(', ')}${hitches.length > 6 ? ', …' : ''}`)
    if (!r.visible) out.push('  The page was not visible when the recording started; frames may have been held back.')
  }
  if (paints && paints.length >= 2) {
    const active = paints.filter((t) => t >= from - 20 && t <= to + 120)
    out.push(`Screen updates: ${active.length} while things changed (${paints.length} in all)`)
  }

  // A viewport that changed size moves and reflows the page by itself; say so, so that is not taken for the app.
  const views = r.views ?? []
  const resized = views.slice(1).map(([t]) => t)
  if (resized.length) out.push(`Viewport: resized ${views[0][1]} → ${views.at(-1)![1]} between ${secs(resized[0])} and ${secs(resized.at(-1)!)} (the pane changed size; what moved then may be the page following it, not the app)`)
  const duringResize = (a: number, b: number) => resized.some((t) => t >= a - HITCH_MS && t <= b + HITCH_MS)

  // Animations the browser ran (CSS animations and transitions, Web Animations).
  if (r.animations.length) {
    out.push(`Animations: ${r.animations.length} ran`)
    for (const a of r.animations.slice(0, 10)) {
      const length = a.duration ? `${Math.round(a.duration)}ms${a.iterations !== 1 ? ` × ${a.iterations}` : ''}` : 'no set length'
      out.push(`  ${a.name} on ${a.target} (${length}), seen ${secs(a.first)}–${secs(a.last)}`)
    }
  } else out.push('Animations: no CSS animation, transition or Web Animation ran (an animation driven by script would show only in the watched element below)')

  // The watched element: animated (changing frame after frame) or jumped (changing at once).
  if (r.selector) {
    const looks = r.looks
    if (looks.length < 2) out.push(`Watched element: did not change (${looks[0]?.[1] === 'gone' ? 'never found' : 'stayed as it was'})`)
    else {
      const runs = runsOf(looks)
      const longest = runs.reduce((m, x) => (x[1] - x[0] > m[1] - m[0] ? x : m))
      const steps = longest[1] - longest[0] + 1
      const visible = (i: number) => looks[i][1] !== 'gone' && looks[i][1] !== 'hidden'
      if (steps >= 3) {
        const [a, b] = longest
        // From what was there before the run (or, for something appearing, its first visible look) to where it ended.
        const before = looks[a - 1][1]
        const startLook = visible(a - 1) ? before : looks[a][1]
        const what = [visible(a - 1) ? '' : `${lookChange(before, looks[a][1])}, then`, lookChange(startLook, looks[b][1])].filter(Boolean).join(' ')
        const note = duringResize(looks[a][0], looks[b][0]) ? ' (while the viewport was being resized)' : ''
        out.push(`Watched element: ANIMATED — changed over ${steps} frames in a row, ${secs(looks[a][0])}–${secs(looks[b][0])}: ${what}${note}`)
        if (runs.length > 1) out.push(`  Besides that it changed at once ${runs.length - 1} more time${runs.length === 2 ? '' : 's'}`)
      } else {
        out.push(`Watched element: JUMPED — changed at once (no in-between frames) ${runs.length === 1 ? '' : `${runs.length} separate times`}`.trimEnd())
        for (const [a, b] of runs.slice(0, 4)) out.push(`  ${secs(looks[a][0])}: ${lookChange(looks[a - 1][1], looks[b][1])}`)
      }
    }
  }

  // Text arriving (a streamed reply, a counter): how evenly.
  const texts = r.texts
  if (texts.length > 1) {
    const times = texts.slice(1).map(([t]) => t)
    const pauses = gapsOf(times)
    const sorted = [...pauses].sort((a, b) => a - b)
    const stalls = pauses.map((g, i) => [times[i + 1], g]).filter(([, g]) => g >= STALL_MS)
    const jumps = texts.slice(1).map(([t, n], i) => [t, n - texts[i][1]])
    const biggest = jumps.reduce((m, j) => (Math.abs(j[1]) > Math.abs(m[1]) ? j : m), [0, 0])
    out.push(
      `Text: ${times.length} update${times.length === 1 ? '' : 's'} from ${secs(times[0])} to ${secs(times.at(-1)!)}, ${texts[0][1]} → ${texts.at(-1)![1]} characters` +
        (pauses.length ? `; pause median ${quantile(sorted, 0.5)}ms, longest ${sorted.at(-1)}ms` : '') +
        `; biggest single change ${biggest[1] > 0 ? '+' : ''}${biggest[1]} at ${secs(biggest[0])}`,
    )
    if (stalls.length) out.push(`  Stalls (${STALL_MS}ms or more): ${stalls.slice(0, 6).map(([t, g]) => `${secs(g)} before ${secs(t)}`).join(', ')}`)
  } else out.push('Text: did not change')

  if (r.longTasks.length) {
    const longest = r.longTasks.reduce((m, x) => (x[1] > m[1] ? x : m))
    out.push(`Long tasks: ${r.longTasks.length} (the page's script held the screen for ${r.longTasks.reduce((n, x) => n + x[1], 0)}ms in all; longest ${longest[1]}ms at ${secs(longest[0])})`)
  } else out.push('Long tasks: none')
  out.push(`Layout shift: ${r.shift.toFixed(3)}${r.shift > 0.1 ? ' — content jumped around noticeably (over 0.1)' : ''}`)
  return out.join('\n')
}

// ── marks on a recording, and the player that shows it ──────

export type Marker = { t: number; until?: number; kind: 'hitch' | 'stall' | 'animation' | 'motion' | 'jump' | 'longtask' | 'resize'; label: string }
/** Most marks put on one recording's timeline. */
const MAX_MARKERS = 200

/** What happened when in a recording, for the player's timeline: each mark leads to its moment. */
export function recordingMarkers(r: PageRecording): Marker[] {
  const out: Marker[] = []
  for (let i = 1; i < r.frames.length; i++) {
    const gap = r.frames[i] - r.frames[i - 1]
    if (gap > HITCH_MS) out.push({ t: r.frames[i - 1], until: r.frames[i], kind: 'hitch', label: `Frame held ${Math.round(gap)}ms` })
  }
  const times = r.texts.slice(1).map(([t]) => t)
  for (let i = 1; i < times.length; i++) {
    const gap = times[i] - times[i - 1]
    if (gap >= STALL_MS) out.push({ t: times[i - 1], until: times[i], kind: 'stall', label: `No new text for ${secs(gap)}` })
  }
  for (const a of r.animations) out.push({ t: a.first, until: a.last, kind: 'animation', label: `${a.name} on ${a.target}` })
  if (r.selector && r.looks.length > 1) {
    for (const [a, b] of runsOf(r.looks)) {
      const change = lookChange(r.looks[a - 1][1], r.looks[b][1])
      if (b - a + 1 >= 3) out.push({ t: r.looks[a][0], until: r.looks[b][0], kind: 'motion', label: `${r.selector} animated: ${change}` })
      else out.push({ t: r.looks[a][0], kind: 'jump', label: `${r.selector} jumped: ${change}` })
    }
  }
  for (const [t, d] of r.longTasks) out.push({ t, until: t + d, kind: 'longtask', label: `Long task ${d}ms` })
  for (const [t, v] of (r.views ?? []).slice(1)) out.push({ t, kind: 'resize', label: `Viewport ${v}` })
  return out.sort((a, b) => a.t - b.t).slice(0, MAX_MARKERS)
}

/** JSON that can sit inside a <script> element whatever its text holds. */
const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')

/**
 * A page that plays a recording back: the screen pictures at their own times, at a chosen speed,
 * with the marks on the timeline (a click goes there) and the report beside it. Pictures are
 * files next to it, so it opens from disk as is.
 */
export function playerHtml(o: { title: string; url: string; duration: number; frames: { t: number; file: string }[]; markers: Marker[]; report: string; note?: string }): string {
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width" />
<title>Recording — ${o.title.replace(/[<&]/g, (c) => (c === '<' ? '&lt;' : '&amp;'))}</title>
<style>
  :root { color-scheme: light dark; --ink: #1d2330; --dim: #6b7385; --line: #d6dae2; --paper: #f4f5f7; --card: #fff;
    --hitch: #d93a3a; --stall: #e08a1e; --animation: #2f7bd6; --motion: #2a9d6f; --jump: #8a56d8; --longtask: #b02a6b; --resize: #7d8798; }
  @media (prefers-color-scheme: dark) { :root { --ink: #e6e8ee; --dim: #9aa2b2; --line: #343a46; --paper: #15181e; --card: #1d2129; } }
  body { margin: 0; font: 14px/1.45 system-ui, sans-serif; color: var(--ink); background: var(--paper); }
  main { display: grid; gap: 12px; padding: 14px; max-width: 1100px; margin: 0 auto; }
  header h1 { font-size: 15px; margin: 0; }
  header p { margin: 2px 0 0; color: var(--dim); word-break: break-all; }
  .stage { background: var(--card); border: 1px solid var(--line); border-radius: 8px; display: grid; place-items: center; min-height: 200px; overflow: hidden; }
  .stage img { max-width: 100%; max-height: 62vh; display: block; }
  .controls { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  button, select { font: inherit; color: inherit; background: var(--card); border: 1px solid var(--line); border-radius: 6px; padding: 4px 10px; cursor: pointer; }
  #time { font-variant-numeric: tabular-nums; color: var(--dim); min-width: 11ch; }
  .timeline { position: relative; margin: 0 8px; }
  .timeline button { position: absolute; height: 8px; min-width: 6px; padding: 0; border: 0; border-radius: 2px; opacity: 0.85; }
  .timeline button:hover, .timeline button:focus-visible { opacity: 1; outline: 2px solid var(--ink); }
  #seek { width: calc(100% - 16px); margin: 0 8px; }
  .legend, .marks { display: flex; flex-wrap: wrap; gap: 4px 14px; color: var(--dim); font-size: 12px; }
  .legend i, .marks i { display: inline-block; width: 10px; height: 10px; border-radius: 2px; margin-right: 4px; vertical-align: -1px; }
  .marks { flex-direction: column; gap: 2px; max-height: 180px; overflow: auto; }
  .marks button { text-align: left; border: 0; background: none; padding: 2px 4px; color: var(--ink); }
  .marks button:hover { background: var(--card); }
  details pre { white-space: pre-wrap; background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 10px; margin: 6px 0 0; font-size: 12px; }
  .note { color: var(--stall); }
</style>
<main>
  <header><h1 id="title"></h1><p id="url"></p><p class="note" id="note" hidden></p></header>
  <div class="stage"><img id="frame" alt="The screen at this moment" /></div>
  <div class="timeline" id="timeline" aria-label="Marks"></div>
  <input id="seek" type="range" min="0" step="1" aria-label="Position" />
  <div class="controls">
    <button id="play" type="button">Play</button>
    <button id="back" type="button" title="Previous picture (←)">◀︎</button>
    <button id="next" type="button" title="Next picture (→)">▶︎</button>
    <span id="time"></span>
    <label>Speed <select id="speed"><option value="0.25">0.25×</option><option value="0.5">0.5×</option><option value="1" selected>1×</option><option value="2">2×</option></select></label>
  </div>
  <div class="legend" id="legend"></div>
  <div class="marks" id="marks"></div>
  <details open><summary>Report</summary><pre id="report"></pre></details>
</main>
<script type="application/json" id="data">${scriptJson(o)}</script>
<script>
  const data = JSON.parse(document.getElementById('data').textContent)
  const $ = (id) => document.getElementById(id)
  const KINDS = { hitch: 'Hitch', stall: 'Text stall', animation: 'Animation', motion: 'Element animated', jump: 'Element jumped', longtask: 'Long task', resize: 'Viewport resized' }
  const frames = data.frames
  const end = Math.max(data.duration, frames.length ? frames[frames.length - 1].t : 0, 1)
  $('title').textContent = data.title || 'Recording'
  $('url').textContent = data.url
  if (data.note) { $('note').hidden = false; $('note').textContent = data.note }
  $('report').textContent = data.report
  $('seek').max = String(Math.round(end))
  for (const f of frames) new Image().src = f.file
  let now = 0, playing = false, last = 0
  const fmt = (ms) => (ms / 1000).toFixed(2) + 's'
  /** The last picture taken at or before a moment. */
  const frameAt = (t) => {
    let lo = 0, hi = frames.length - 1, at = 0
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (frames[mid].t <= t) { at = mid; lo = mid + 1 } else hi = mid - 1 }
    return at
  }
  const show = () => {
    if (frames.length) { const f = frames[frameAt(now)]; if ($('frame').getAttribute('src') !== f.file) $('frame').src = f.file }
    $('seek').value = String(Math.round(now))
    $('time').textContent = fmt(now) + ' / ' + fmt(end)
    $('play').textContent = playing ? 'Pause' : 'Play'
  }
  const go = (t) => { now = Math.min(end, Math.max(0, t)); show() }
  const tick = (ts) => {
    if (!playing) return
    now += (ts - last) * Number($('speed').value)
    last = ts
    if (now >= end) { now = end; playing = false }
    show()
    if (playing) requestAnimationFrame(tick)
  }
  const toggle = () => {
    if (!playing && now >= end) now = 0
    playing = !playing
    if (playing) { last = performance.now(); requestAnimationFrame(tick) }
    show()
  }
  const step = (d) => { playing = false; const i = frameAt(now); const j = Math.min(frames.length - 1, Math.max(0, i + d)); go(frames[j]?.t ?? 0) }
  $('play').onclick = toggle
  $('back').onclick = () => step(-1)
  $('next').onclick = () => step(1)
  $('seek').oninput = () => { playing = false; go(Number($('seek').value)) }
  addEventListener('keydown', (e) => {
    if (e.target.tagName === 'SELECT') return
    if (e.key === ' ') { e.preventDefault(); toggle() }
    else if (e.key === 'ArrowLeft') step(-1)
    else if (e.key === 'ArrowRight') step(1)
  })
  // A mark leads to a moment just before what it marks, paused, so it can be played or stepped through.
  const jump = (m) => { playing = false; go(m.t - 150) }
  // Each kind of mark has a lane of its own, so marks of the same moment (a long task and the hitch it causes) both show.
  const lanes = Object.keys(KINDS).filter((k) => data.markers.some((m) => m.kind === k))
  $('timeline').style.height = Math.max(1, lanes.length) * 11 + 'px'
  const used = new Set()
  for (const m of data.markers) {
    used.add(m.kind)
    const b = document.createElement('button')
    b.type = 'button'
    b.style.top = lanes.indexOf(m.kind) * 11 + 'px'
    b.style.left = (m.t / end) * 100 + '%'
    b.style.width = 'max(6px, ' + (((m.until ?? m.t) - m.t) / end) * 100 + '%)'
    b.style.background = 'var(--' + m.kind + ')'
    b.title = fmt(m.t) + ' ' + m.label
    b.setAttribute('aria-label', b.title)
    b.onclick = () => jump(m)
    $('timeline').append(b)
    const row = document.createElement('button')
    row.type = 'button'
    row.innerHTML = '<i></i>'
    row.firstChild.style.background = 'var(--' + m.kind + ')'
    row.append(fmt(m.t) + (m.until ? '–' + fmt(m.until) : '') + '  ' + m.label)
    row.onclick = () => jump(m)
    $('marks').append(row)
  }
  for (const k of Object.keys(KINDS)) {
    if (!used.has(k)) continue
    const s = document.createElement('span')
    s.innerHTML = '<i></i>'
    s.firstChild.style.background = 'var(--' + k + ')'
    s.append(KINDS[k])
    $('legend').append(s)
  }
  if (!data.markers.length) $('marks').textContent = 'Nothing marked: no hitches, stalls, animations or jumps.'
  go(0)
</script>
</html>
`
}

// ── recording ───────────────────────────────────────────────

let recordingsDir = join(tmpdir(), 'yagura-recordings')
/** Where recordings are kept (the app puts them in its state folder). */
export function setRecordingsDir(dir: string) {
  recordingsDir = dir
}
/** How many recordings are kept on disk; older ones go when a new one starts. */
const KEEP_RECORDINGS = 20
/** Most screen pictures saved for one recording (a few minutes of steady change). */
const MAX_SAVED = 6000
/** Most pictures held in memory for the filmstrip (older ones are thinned out). */
const MAX_PAINTS = 300

type Recorder = {
  /** When the page started recording (epoch ms): screen pictures are timed from it too. */
  started: number
  dir: string
  saved: { t: number; file: string }[]
  writes: Promise<unknown>[]
  dropped: number
  paints: { at: number; data: string }[]
  listen: (...a: unknown[]) => void
}
const recorders = new WeakMap<WebContents, Recorder>()

/** Keeps the newest recordings, removing the rest. */
function pruneRecordings() {
  try {
    const all = readdirSync(recordingsDir).filter((n) => /^\d{8}-\d{6}/.test(n)).sort()
    for (const n of all.slice(0, Math.max(0, all.length - KEEP_RECORDINGS + 1))) rmSync(join(recordingsDir, n), { recursive: true, force: true })
  } catch {
    // Nothing kept yet.
  }
}

const stamp = (d = new Date()) => {
  const p = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`
}

async function recordStart(wc: WebContents, r: BrowserRequest): Promise<BrowserReply> {
  await recordEnd(wc)
  const started = await inPage(wc, RECORD_START(r.selector ?? null))
  if (started.error) throw new Error(started.error)
  pruneRecordings()
  const dir = join(recordingsDir, stamp())
  mkdirSync(join(dir, 'frames'), { recursive: true })
  // The screen itself, as Chrome redraws it: every picture is saved for the player, and some are kept for a filmstrip.
  const rec: Recorder = { started: started.startedAt ?? Date.now(), dir, saved: [], writes: [], dropped: 0, paints: [], listen: () => {} }
  rec.listen = (_e: unknown, method: unknown, params: unknown) => {
    if (method !== 'Page.screencastFrame') return
    const p = params as { data: string; sessionId: number }
    wc.debugger.sendCommand('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {})
    const at = Math.round(Date.now() - rec.started)
    if (rec.saved.length < MAX_SAVED) {
      const file = `frames/${String(rec.saved.length).padStart(5, '0')}.jpg`
      rec.saved.push({ t: at, file })
      rec.writes.push(writeFile(join(dir, file), Buffer.from(p.data, 'base64')).catch(() => {}))
    } else rec.dropped++
    rec.paints.push({ at, data: p.data })
    if (rec.paints.length > MAX_PAINTS) rec.paints = rec.paints.filter((_, i) => i % 2 === 0 || i === rec.paints.length - 1)
  }
  recorders.set(wc, rec)
  try {
    await cdp(wc, 'Page.startScreencast', { format: 'jpeg', quality: 70, maxWidth: 1280, maxHeight: 1600, everyNthFrame: 1 })
    wc.debugger.on('message', rec.listen as never)
  } catch {
    // Without pictures the recording still says how the page moved.
  }
  return { ok: true, text: `Recording, watching ${started.watching}. Now do what should move (click, type, …), then call browser_record_stop.` }
}

/** Stops the screen side of a recording, giving its pictures once they are all on disk. */
async function recordEnd(wc: WebContents) {
  const rec = recorders.get(wc)
  if (!rec) return null
  recorders.delete(wc)
  wc.debugger.off('message', rec.listen as never)
  await cdp(wc, 'Page.stopScreencast').catch(() => {})
  await Promise.all(rec.writes)
  return rec
}

async function recordStop(wc: WebContents, r: BrowserRequest): Promise<BrowserReply> {
  let waited = ''
  if (r.text || r.gone || r.selector) {
    const w = await waitUntil(wc, r)
    waited = w.met ? `Waited ${secs(w.ms)} for ${w.what}. ` : `Waited ${secs(w.ms)} for ${w.what}; it did not happen, so this is how far it got. `
  }
  // A moment for what the last change set off to finish drawing.
  await sleep(250)
  const data = (await inPage(wc, RECORD_STOP)) as PageRecording | null
  const screen = await recordEnd(wc)
  if (!data) return { ok: false, text: 'Nothing was recording here (the page may have been reloaded or left). Start again with browser_record_start' }
  let report = waited + recordingReport(data, screen ? screen.saved.map((p) => p.t) : null)
  if (screen) {
    const note = screen.dropped ? `Only the first ${MAX_SAVED} pictures were kept (${screen.dropped} more were not).` : undefined
    const player = join(screen.dir, 'player.html')
    writeFileSync(player, playerHtml({ title: wc.getTitle(), url: wc.getURL(), duration: data.end, frames: screen.saved, markers: recordingMarkers(data), report, note }))
    report += `\nPlayer: ${player} (${screen.saved.length} pictures; open it with the preview tool to watch it back, with the hitches, stalls and animations marked on its timeline)`
  }
  const parts: NonNullable<BrowserReply['parts']> = [{ text: report }]
  const count = Math.min(8, Math.max(0, r.filmstrip ?? 6))
  if (screen && count && screen.paints.length) {
    // Spread over the time the screen changed, first and last always in; small, as several come at once.
    const picks = new Set<number>()
    for (let i = 0; i < count; i++) picks.add(Math.round((i * (screen.paints.length - 1)) / Math.max(1, count - 1)))
    const shown = [...picks].map((i) => screen.paints[i])
    parts.push({ text: `Filmstrip: ${shown.length} pictures of the screen at ${shown.map((p) => secs(p.at)).join(', ')} (taken when it was redrawn)` })
    const { nativeImage } = await import('electron')
    for (const p of shown) {
      let image = nativeImage.createFromBuffer(Buffer.from(p.data, 'base64'))
      if (image.getSize().width > 480) image = image.resize({ width: 480, quality: 'good' })
      parts.push({ image: { data: image.toJPEG(70).toString('base64'), mediaType: 'image/jpeg' } })
    }
  }
  return { ok: true, text: report, parts }
}

/** Lays a picture with see-through parts onto white (as JPEG would turn them black). Pixels come premultiplied. */
function onWhite(bgra: Buffer) {
  for (let i = 0; i < bgra.length; i += 4) {
    const gap = 255 - bgra[i + 3]
    if (!gap) continue
    bgra[i] = Math.min(255, bgra[i] + gap)
    bgra[i + 1] = Math.min(255, bgra[i + 1] + gap)
    bgra[i + 2] = Math.min(255, bgra[i + 2] + gap)
    bgra[i + 3] = 255
  }
  return bgra
}

/** Waits until the page shows text, loses text, or has an element; says whether it came and how long it took. */
async function waitUntil(wc: WebContents, r: BrowserRequest) {
  if (!r.text && !r.gone && !r.selector) throw new Error('Give `text` to wait for, `gone` (text to wait to disappear) or `selector`')
  const limit = Math.min(MAX_WAIT, Math.max(1, r.timeout ?? 10)) * 1000
  const started = Date.now()
  const what = [r.text && `"${r.text}" to show`, r.gone && `"${r.gone}" to go`, r.selector && `${r.selector} to appear`].filter(Boolean).join(' and ')
  for (;;) {
    // A page in the middle of loading cannot be asked; it is asked again.
    const met = await inPage(wc, WAIT_CHECK({ text: r.text, gone: r.gone, selector: r.selector })).catch(() => false)
    if (met?.error) throw new Error(met.error)
    if (met === true) return { met: true, ms: Date.now() - started, what, limit }
    if (Date.now() - started >= limit) return { met: false, ms: Date.now() - started, what, limit }
    await sleep(200)
  }
}

async function waitFor(wc: WebContents, r: BrowserRequest): Promise<BrowserReply> {
  const w = await waitUntil(wc, r)
  if (!w.met) return { ok: false, text: `Waited ${w.limit / 1000}s for ${w.what}, and it did not happen.\n\n${await snapshot(wc)}` }
  await settle(wc)
  return { ok: true, text: `After ${(w.ms / 1000).toFixed(1)}s: ${w.what} — done.\n\n${await snapshot(wc)}` }
}

async function screenshot(wc: WebContents, widest = MAX_SHOT_WIDTH): Promise<BrowserReply> {
  // Taken by the page's renderer rather than off the screen, so an emulated screen comes out at its own size.
  const view = await inPage(wc, VIEW_SIZE)
  const shot = (await cdp(wc, 'Page.captureScreenshot', { format: 'png' })) as { data: string }
  // Imported here so the key handling above stays loadable without Electron (the unit tests).
  const { nativeImage } = await import('electron')
  let image = nativeImage.createFromBuffer(Buffer.from(shot.data, 'base64'))
  if (image.getSize().width > widest) image = image.resize({ width: widest, quality: 'good' })
  const { width, height } = image.getSize()
  // A page with no background of its own is see-through in a webview; the pane shows it on white.
  image = nativeImage.createFromBitmap(onWhite(image.toBitmap()), { width, height })
  return {
    ok: true,
    text: `Screenshot of ${wc.getURL()} (${view.width}×${view.height} CSS px, image ${width}×${height})`,
    image: { data: image.toJPEG(80).toString('base64'), mediaType: 'image/jpeg' },
  }
}

/** How long a board just drawn may take to show in the preview before it goes unchecked. */
const BOARD_WAIT = 8_000

/** Waits until the board drawn at `r.after` is the page shown, then measures how it shows (the reply's text is the findings, as JSON). */
async function boardCheck(wc: WebContents, r: BrowserRequest): Promise<BrowserReply> {
  for (const end = Date.now() + BOARD_WAIT; ; await sleep(100)) {
    // A page still loading cannot be asked; it is asked again.
    const loaded = await withTimeout(wc.executeJavaScript(boardLoaded(r.after ?? 0)), 'The page', 2_000).catch(() => false)
    if (loaded) break
    if (Date.now() > end) return { ok: false, text: 'The board did not show in the preview in time' }
  }
  // In the page's own world: the board's script keeps its cards there.
  return { ok: true, text: JSON.stringify(await withTimeout(wc.executeJavaScript(BOARD_CHECK), 'The board')) }
}

async function run(wc: WebContents, r: BrowserRequest, mark: Mark): Promise<BrowserReply> {
  switch (r.action) {
    case 'snapshot':
      return { ok: true, text: await snapshot(wc) }
    case 'screenshot':
      return screenshot(wc)
    case 'click': {
      const at = await find(wc, r)
      mark({ kind: 'click', x: at.x, y: at.y, box: at.box, vw: at.vw, travel: CURSOR_TRAVEL_MS })
      await sleep(CURSOR_TRAVEL_MS)
      const done = await inPage(wc, CLICK({ ref: r.ref, selector: r.selector }), true)
      if (done.error) throw new Error(done.error)
      await settle(wc)
      const note = at.covered ? ` On screen it is covered by ${at.covered}; the click went to the element itself.` : ''
      return { ok: true, text: `Clicked ${at.name}.${note}\n\n${await snapshot(wc)}` }
    }
    case 'type': {
      const at = await find(wc, r)
      const text = r.text ?? ''
      const keys = [...text].map((ch) => keyEventOf(ch))
      mark({ kind: 'type', box: at.box, vw: at.vw, travel: CURSOR_TRAVEL_MS })
      await sleep(CURSOR_TRAVEL_MS)
      const typed = await inPage(wc, TYPE({ ref: r.ref, selector: r.selector }, text, keys), true, SCRIPT_TIMEOUT + keys.length * KEY_GAP * 4)
      if (typed.error) throw new Error(`${typed.error}: ${at.name}`)
      let done = typed.selected !== undefined ? `Chose "${typed.selected}" in ${at.name}.` : `Typed ${JSON.stringify(text)} into ${at.name}.`
      if (r.submit) done += ` Pressed Enter${await press(wc, 'Enter', mark)}.`
      await settle(wc)
      return { ok: true, text: `${done}\n\n${await snapshot(wc)}` }
    }
    case 'press': {
      const did = await press(wc, r.key ?? '', mark)
      await settle(wc)
      return { ok: true, text: `Pressed ${r.key}${did}.\n\n${await snapshot(wc)}` }
    }
    case 'scroll': {
      let what: string
      if (r.ref !== undefined || r.selector) {
        what = `Scrolled ${(await find(wc, r)).name} into view.`
      } else {
        const view = await inPage(wc, VIEW_SIZE)
        const dy = Math.round(view.height * 0.8) * (r.direction === 'up' ? -1 : 1)
        await cdp(wc, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x: view.width / 2, y: view.height / 2, deltaX: 0, deltaY: dy })
        what = `Scrolled ${r.direction === 'up' ? 'up' : 'down'}.`
      }
      await sleep(250)
      return { ok: true, text: `${what}\n\n${await snapshot(wc)}` }
    }
    case 'wait':
      return waitFor(wc, r)
    case 'visit':
      return visit(wc, r)
    case 'record':
      return recordStart(wc, r)
    case 'record_stop':
      return recordStop(wc, r)
    case 'board_check':
      return boardCheck(wc, r)
    default:
      return { ok: false, text: `Unknown action: ${String(r.action)}` }
  }
}

/** Carries out one request in a web pane's page; failures come back as text the agent can act on. */
export async function actInPage(wc: WebContents | undefined, r: BrowserRequest, mark: Mark = () => {}): Promise<BrowserReply> {
  if (!wc || wc.isDestroyed()) return { ok: false, text: 'The preview has closed' }
  try {
    return await run(wc, r, mark)
  } catch (err) {
    return { ok: false, text: err instanceof Error ? err.message : String(err) }
  }
}
