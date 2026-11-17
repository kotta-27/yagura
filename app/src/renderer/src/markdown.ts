import MarkdownIt from 'markdown-it'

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
  if (!silent) {
    const open = state.push('link_open', 'a', 1)
    open.attrs = [['href', '#'], ['class', 'gh-ref'], ['data-ref', m[1]], ['interestfor', 'gh-card']]
    state.push('text', '', 0).content = m[0]
    state.push('link_close', 'a', -1)
  }
  state.pos += m[0].length
  return true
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
