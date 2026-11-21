// Pointing at what is seen in a page: what lies in an area of it, and where in the source each thing is written.
// Three parts, none of which knows of Electron or of yagura (so a tool run from a terminal can use them as they are):
//   DESCRIBE_SELECTION  runs in the page: the elements in an area, and for each the components that drew it
//   resolveSource       a file as the page names it, found in the working folder (the page may name a path
//                       inside a container; the file is then the one in the folder whose path ends the same)
//   lineOf              the line in that file where the element is written, by its tag, id, classes and text

/** A component that drew an element, and the file it is written in as the page names it. */
export interface PickedComponent {
  name: string
  file: string
}

/** One element of a selection, as DESCRIBE_SELECTION returns it. */
export interface PickedElement {
  box: { x: number; y: number; width: number; height: number }
  selector: string
  text: string
  html: string
  tag: string
  id: string
  classes: string[]
  /** Nearest first; empty when the page does not say (a build for release, a page without a framework). */
  components: PickedComponent[]
  /** "file:line:column" a development tool wrote on the element, if any. */
  at: string
}

/** Where an element is written: a file from the working folder, the line if it could be told, and the components above it. */
export interface PickedSource {
  file: string
  line: number | null
  component: string
  parents: string[]
}

/** Runs in a page: describes what lies in an area of it (CSS px): the elements it mostly covers, outermost only. */
export const DESCRIBE_SELECTION = `(r) => {
  const pathOf = (el) => {
    const parts = [];
    for (let e = el; e && e !== document.body && parts.length < 4; e = e.parentElement) {
      if (e.id) { parts.unshift('#' + CSS.escape(e.id)); break; }
      let part = e.tagName.toLowerCase();
      const cls = [...e.classList].filter((c) => !/^[_-]|[0-9a-f]{6}/.test(c)).slice(0, 2);
      if (cls.length) part += cls.map((c) => '.' + CSS.escape(c)).join('');
      const sib = e.parentElement ? [...e.parentElement.children].filter((s) => s.tagName === e.tagName) : [];
      if (sib.length > 1) part += ':nth-of-type(' + (sib.indexOf(e) + 1) + ')';
      parts.unshift(part);
    }
    return parts.join(' > ') || el.tagName.toLowerCase();
  };
  // Which components drew it, nearest first, with the file each is written in. A framework says so only in
  // development: Vue keeps the component on the element (and its file on the component); a build for release has none.
  const componentsOf = (el) => {
    const out = [];
    for (let e = el; e && !out.length; e = e.parentElement) {
      for (let i = e.__vueParentComponent; i && out.length < 4; i = i.parent) {
        const file = i.type && i.type.__file;
        if (file) out.push({ name: i.type.__name || i.type.name || '', file: String(file) });
      }
    }
    return out;
  };
  // A place a development tool wrote on the element itself (file:line:column), on it or the nearest element above.
  const markedAt = (el) => {
    for (let e = el, n = 0; e && n < 4; e = e.parentElement, n++) {
      const v = e.getAttribute && (e.getAttribute('data-v-inspector') || e.getAttribute('data-source-loc') || e.getAttribute('data-inspector-relative-path'));
      if (v) return String(v);
    }
    return '';
  };
  const visible = (el) => { const st = getComputedStyle(el); return st.display !== 'none' && st.visibility !== 'hidden'; };
  const inside = [...document.body.querySelectorAll('*')].filter((el) => {
    if (!visible(el)) return false;
    const b = el.getBoundingClientRect();
    if (b.width < 2 || b.height < 2) return false;
    const ix = Math.max(0, Math.min(b.right, r.x + r.width) - Math.max(b.left, r.x));
    const iy = Math.max(0, Math.min(b.bottom, r.y + r.height) - Math.max(b.top, r.y));
    return ix * iy >= 0.6 * b.width * b.height;
  });
  const set = new Set(inside);
  let picked = inside.filter((el) => { for (let p = el.parentElement; p; p = p.parentElement) if (set.has(p)) return false; return true; });
  if (picked.length === 0) {
    const center = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    let holder = center;
    while (holder && holder !== document.body) {
      const b = holder.getBoundingClientRect();
      if (b.left <= r.x && b.top <= r.y && b.right >= r.x + r.width && b.bottom >= r.y + r.height) break;
      holder = holder.parentElement;
    }
    picked = [center, holder].filter((e, i, a) => !!e && a.indexOf(e) === i);
  }
  return picked.slice(0, 8).map((el) => {
    const b = el.getBoundingClientRect();
    return {
      box: { x: b.left, y: b.top, width: b.width, height: b.height },
      selector: pathOf(el),
      text: (el.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 120),
      html: el.outerHTML.replace(/\\s+/g, ' ').slice(0, 400),
      tag: el.tagName.toLowerCase(),
      id: el.id || '',
      classes: [...el.classList].slice(0, 8),
      components: componentsOf(el),
      at: markedAt(el),
    };
  });
}`

/**
 * A file as the page names it, as a path from the working folder: itself when it lies in the folder, else the
 * file in the folder whose path ends with the most of the same segments (a dev server in a container names
 * /app/src/x.vue for what is src/x.vue here). `exists` says whether a path from the folder is a file. Null: not found.
 */
export function resolveSource(file: string, cwd: string, exists: (rel: string) => boolean): string | null {
  const clean = file.split('?')[0].replace(/\\/g, '/')
  if (clean.startsWith(cwd + '/')) {
    const rel = clean.slice(cwd.length + 1)
    return exists(rel) ? rel : null
  }
  const parts = clean.split('/').filter((p) => p && p !== '.' && p !== '..')
  // At least a folder and a name must agree: a bare file name could be anyone's.
  for (let i = 0; i < parts.length - 1; i++) {
    const rel = parts.slice(i).join('/')
    if (exists(rel)) return rel
  }
  return null
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The line (from 1) of a source file where an element is written: among the places its tag opens, the one that
 * agrees best with its id, its classes and its text. Null when the tag does not occur or nothing tells the
 * places apart from a mere guess (several places, none agreeing with anything).
 */
export function lineOf(source: string, el: Pick<PickedElement, 'tag' | 'id' | 'classes' | 'text'>): number | null {
  const lines = source.split('\n')
  const open = new RegExp(`<${escapeRe(el.tag)}(?=[\\s>/]|$)`, 'i')
  const close = `</${el.tag}>`
  const words = el.text.split(/\s+/).filter((w) => w.length > 2).slice(0, 6)
  let best: { line: number; score: number } | null = null
  let found = 0
  for (let i = 0; i < lines.length; i++) {
    if (!open.test(lines[i])) continue
    found++
    // The tag with its attributes may run over a few lines, and its text follows.
    const some = lines.slice(i, i + 8).join('\n')
    const head = some.slice(0, some.indexOf('>') + 1 || some.length)
    // Its own text ends where it closes (when that is near): what follows belongs to the next thing.
    const tagText = some.slice(0, some.indexOf(close) + 1 || some.length)
    let score = 0
    if (el.id && new RegExp(`id=["']${escapeRe(el.id)}["']`).test(head)) score += 5
    for (const c of el.classes) if (new RegExp(`class=["'][^"']*(?<![\\w-])${escapeRe(c)}(?![\\w-])`).test(head)) score += 2
    for (const w of words) if (tagText.includes(w)) score += 1
    if (!best || score > best.score) best = { line: i + 1, score }
  }
  if (!best) return null
  return found === 1 || best.score > 0 ? best.line : null
}

/**
 * Where an element is written, given how to look into the working folder. The component nearest the element
 * whose file is found is where it is written; a mark a development tool left on the element says the line outright.
 */
export function sourceOf(el: PickedElement, cwd: string, exists: (rel: string) => boolean, read: (rel: string) => string | null): PickedSource | null {
  const marked = /^(.*?):(\d+)(?::\d+)?$/.exec(el.at)
  if (marked) {
    const file = resolveSource(marked[1].startsWith('/') ? marked[1] : `${cwd}/${marked[1]}`, cwd, exists)
    if (file) return { file, line: Number(marked[2]), component: el.components[0]?.name ?? '', parents: el.components.slice(1).map((c) => c.name).filter(Boolean) }
  }
  for (let i = 0; i < el.components.length; i++) {
    const file = resolveSource(el.components[i].file, cwd, exists)
    if (!file) continue
    const text = read(file)
    return { file, line: text === null ? null : lineOf(text, el), component: el.components[i].name, parents: el.components.slice(i + 1).map((c) => c.name).filter(Boolean) }
  }
  return null
}

/** A source as it is written in a note to the agent: `src/a/B.vue:12` (B, in C < D). */
export function sourceText(s: PickedSource): string {
  const inside = [s.component, ...s.parents].filter(Boolean)
  return `\`${s.file}${s.line ? `:${s.line}` : ''}\`${inside.length ? ` (${inside[0]}${inside.length > 1 ? `, in ${inside.slice(1).join(' < ')}` : ''})` : ''}`
}
