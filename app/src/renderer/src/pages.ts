// The pages open in one preview, shown as tabs. The pane's own `url` and `title` stay those of
// the page shown, so everything that asks a preview for its page (agents, ⇧⌘P, reloading a
// file an agent changed) keeps meaning the one in front.

export interface WebPage {
  id: string
  url: string
  title: string
}

/** What of a pane the pages need (a structural type, so this module stands without the store). */
export interface PagedPane {
  url?: string
  title: string
  /** The pages open, in tab order; absent in panes from before there were tabs (one page: `url`). */
  pages?: WebPage[]
  /** Which of `pages` is shown. */
  page?: number
}

let seq = 0
const newId = () => `pg${Date.now().toString(36)}${++seq}`

/** The pane's pages, made from its one page the first time (or after a bad save). */
export function pagesOf(pane: PagedPane): WebPage[] {
  if (!pane.pages?.length) {
    pane.pages = [{ id: newId(), url: pane.url ?? '', title: pane.title }]
    pane.page = 0
  }
  if (!(pane.page! >= 0 && pane.page! < pane.pages.length)) pane.page = 0
  return pane.pages
}

/** The page shown. */
export function currentPage(pane: PagedPane): WebPage {
  return pagesOf(pane)[pane.page!]
}

/** Shows the page at `index`. */
export function showPage(pane: PagedPane, index: number) {
  const pages = pagesOf(pane)
  if (index < 0 || index >= pages.length) return
  pane.page = index
  pane.url = pages[index].url
  pane.title = pages[index].title
}

/** Opens a page right of the one shown and shows it. */
export function addPage(pane: PagedPane, url = ''): WebPage {
  const pages = pagesOf(pane)
  const page: WebPage = { id: newId(), url, title: 'Preview' }
  pages.splice(pane.page! + 1, 0, page)
  showPage(pane, pane.page! + 1)
  return page
}

/** Closes a page; the last one stays. The shown one gives way to its right neighbour, else its left. */
export function closePage(pane: PagedPane, id: string) {
  const pages = pagesOf(pane)
  const at = pages.findIndex((p) => p.id === id)
  if (at < 0 || pages.length < 2) return
  const shown = pane.page!
  pages.splice(at, 1)
  showPage(pane, at < shown || shown === pages.length ? shown - 1 : shown)
}

/** Records where a page went, or what it is called; for the page shown, the pane follows. */
export function updatePage(pane: PagedPane, id: string, change: Partial<Omit<WebPage, 'id'>>) {
  const pages = pagesOf(pane)
  const at = pages.findIndex((p) => p.id === id)
  if (at < 0) return
  Object.assign(pages[at], change)
  if (at === pane.page) {
    if (change.url !== undefined) pane.url = change.url
    if (change.title !== undefined) pane.title = change.title
  }
}

/** Shows `url` in a page of its own: the one already showing it (true: shown again, so it may need
    reloading), else a blank one, else a new tab right of the one shown. The other pages stay as they are. */
export function openPage(pane: PagedPane, url: string): boolean {
  const pages = pagesOf(pane)
  // A file's page is kept as the file:// address it loaded at.
  const plain = (u: string) => {
    if (!u.startsWith('file://')) return u
    try {
      return decodeURIComponent(new URL(u).pathname)
    } catch {
      return u
    }
  }
  const same = pages.findIndex((p) => plain(p.url) === plain(url))
  if (same >= 0) {
    showPage(pane, same)
    return true
  }
  const blank = pages.findIndex((p) => !p.url || p.url === 'about:blank')
  if (blank >= 0) {
    pages[blank].url = url
    showPage(pane, blank)
    return false
  }
  addPage(pane, url)
  return false
}
