import MarkdownIt from 'markdown-it'
import type { Token } from 'markdown-it'

const md = new MarkdownIt({ html: false, linkify: true, breaks: true })
const rendered = new Map<string, string>()

/**
 * `#123`, an issue or pull request of the agent's repository: a link that shows a card about it
 * when hovered (GhCard.vue, the popover `gh-card`) and opens it when clicked. Not inside code or
 * a link's text, and not in the middle of a word, a path or a query (`abc#1`, `page/#2`, `?x=#3`,
 * `issue.#4`) or before letters (`#1a2b3c` is a colour). Japanese right before or after is fine
 * (`担当は#22845の`), and so is emphasis (`*#6*`, `_#6_`).
 */
md.inline.ruler.before('emphasis', 'issue_ref', (state, silent) => {
  if (state.src.charCodeAt(state.pos) !== 0x23 /* # */ || state.linkLevel > 0) return false
  if (state.pos > 0 && /[A-Za-z0-9/&#.:=?@+-]/.test(state.src[state.pos - 1])) return false
  const m = /^#([1-9]\d{0,6})(?![A-Za-z0-9])/.exec(state.src.slice(state.pos, state.pos + 10))
  if (!m) return false
  if (!silent) pushRef(state, m[1], null, m[0])
  state.pos += m[0].length
  return true
})

type Pushes = { push: (type: string, tag: string, nesting: Token["nesting"]) => Token }
function pushRef(state: Pushes, n: string, repo: string | null, text: string) {
  const open = state.push('link_open', 'a', 1)
  open.attrs = [['href', '#'], ['class', 'gh-ref'], ['data-ref', n], ...(repo ? [['data-repo', repo] as [string, string]] : []), ['interestfor', 'gh-card']]
  state.push('text', '', 0).content = text
  state.push('link_close', 'a', -1)
}

/**
 * `owner/name#123`, one of another repository as GitHub writes it: a link that carries the
 * repository (`data-repo`). Found once the text is whole again (`_` in `my_org/my_app` splits it
 * while inline rules run), at the start of a word and outside links and code.
 */
const REPO_REF = /(^|[^\w.\/-])([\w-][\w.-]*\/[\w.-]+)#([1-9]\d{0,6})(?![A-Za-z0-9])/g
md.core.ruler.after('text_join', 'repo_ref', (state) => {
  for (const block of state.tokens) {
    if (block.type !== 'inline' || !block.children) continue
    const out: typeof block.children = []
    let inLink = 0
    for (const t of block.children) {
      if (t.type === 'link_open') inLink++
      if (t.type === 'link_close') inLink--
      if (t.type !== 'text' || inLink > 0 || !t.content.includes('#')) {
        out.push(t)
        continue
      }
      let at = 0
      const push: Pushes['push'] = (type, tag, nesting) => {
        const token = new state.Token(type, tag, nesting)
        out.push(token)
        return token
      }
      const text = (content: string) => content && (push('text', '', 0).content = content)
      for (const m of t.content.matchAll(REPO_REF)) {
        const [whole, before, repo, n] = m
        if (repo.split('/').some((part) => /^\.+$/.test(part))) continue
        text(t.content.slice(at, m.index + before.length))
        pushRef({ push }, n, repo, whole.slice(before.length))
        at = m.index + whole.length
      }
      if (at === 0) out.push(t)
      else text(t.content.slice(at))
    }
    block.children = out
  }
})

/** Markdown an agent wrote, as HTML (raw HTML in it stays text). Style it with the `md` class. */
export function render(text: string) {
  let html = rendered.get(text)
  if (html === undefined) {
    html = md.render(text)
    if (rendered.size > 400) rendered.clear()
    rendered.set(text, html)
  }
  return html
}
