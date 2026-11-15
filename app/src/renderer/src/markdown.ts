import MarkdownIt from 'markdown-it'

const md = new MarkdownIt({ html: false, linkify: true, breaks: true })
const rendered = new Map<string, string>()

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
