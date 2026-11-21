<script setup lang="ts">
// The card for `#123` in a conversation (markdown.ts makes those links): hovered or focused, the
// link asks for this popover by `interestfor`, and the card shows the issue or pull request of the
// pane's repository (or of the one the link names, `owner/name#123`) — state, title, author.
// Clicked, the link opens it on GitHub.
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { flash, state } from '../store'
import type { RefResult } from '../../../main/github'

const api = window.yagura
const n = ref(0)
/** The repository the hovered link names, if it names one. */
const named = ref('')
const info = ref<RefResult | null>(null)

/**
 * Answers by folder and number, so a click after a hover needs no second look. Only what was found
 * stays (for a minute; main keeps its own copy too): a failure is asked about again next time.
 */
const known = new Map<string, Promise<RefResult>>()

const RESTART = 'Restart yagura to read issues and pull requests'

/** The folder whose repository a link means: its pane's (none outside a pane: main says so). */
function folderOf(link: Element): string {
  const pane = link.closest('[data-pane]')?.getAttribute('data-pane')
  return (pane && state.panes[pane]?.cwd) || ''
}

function lookUp(link: Element): Promise<RefResult> {
  const cwd = folderOf(link)
  const num = Number(link.getAttribute('data-ref'))
  const repo = link.getAttribute('data-repo') || undefined
  // A page from before this was added, or (after a build, reloaded) a newer page on a main process from before it.
  if (!api.ghRef) return Promise.resolve({ error: RESTART })
  const key = `${cwd}\n${repo ?? ''}\n${num}`
  let answer = known.get(key)
  if (!answer) {
    answer = api.ghRef(cwd, num, repo).catch((e: unknown) => ({ error: /No handler registered/.test(String(e)) ? RESTART : `Couldn't read #${num}` }))
    known.set(key, answer)
    void answer.then((r) => {
      if ('error' in r) known.delete(key)
      // Forgotten after a while even when found: a pull request gets merged, a title changes.
      else setTimeout(() => known.delete(key), 60_000)
    })
  }
  return answer
}

let asked = 0
async function onInterest(e: Event) {
  const link = (e as Event & { source?: Element }).source
  if (!link?.matches('a.gh-ref')) return
  const ask = ++asked
  n.value = Number(link.getAttribute('data-ref'))
  named.value = link.getAttribute('data-repo') ?? ''
  info.value = null
  const r = await lookUp(link)
  if (ask === asked) info.value = r
}

/** Longer than this after the click, a page found at last is not opened out of the blue. */
const OPEN_WITHIN_MS = 4000

/** Clicked anywhere it appears (an answer, a plan, a subagent's report): the page on GitHub. */
async function onClick(e: MouseEvent) {
  const link = (e.target as Element | null)?.closest?.('a.gh-ref')
  if (!link) return
  e.preventDefault()
  const at = Date.now()
  const r = await lookUp(link)
  if ('error' in r) flash(r.error, true)
  else if (Date.now() - at > OPEN_WITHIN_MS) flash(`#${r.number} took a while to find. Click again to open it`)
  // main only lets through a page of the repository's host; a browser page all the same.
  else if (/^https:\/\//.test(r.url)) api.openUrl(r.url)
}
onMounted(() => document.addEventListener('click', onClick, true))
onUnmounted(() => document.removeEventListener('click', onClick, true))

const STATES = { open: 'Open', draft: 'Draft', merged: 'Merged', closed: 'Closed' } as const
const found = computed(() => (info.value && !('error' in info.value) ? info.value : null))
const when = computed(() => {
  const t = found.value && Date.parse(found.value.updatedAt)
  if (!t) return ''
  const days = Math.round((t - Date.now()) / 86_400_000)
  const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
  if (Math.abs(days) >= 1) return rtf.format(days, 'day')
  const hours = Math.round((t - Date.now()) / 3_600_000)
  return Math.abs(hours) >= 1 ? rtf.format(hours, 'hour') : 'just now'
})
</script>

<template>
  <div id="gh-card" popover="hint" class="gh-card" @interest="onInterest">
    <template v-if="found">
      <div class="head">
        <span class="state" :class="found.state">{{ STATES[found.state] }}</span>
        <span class="where">{{ found.repo }} #{{ found.number }}</span>
      </div>
      <div class="title">{{ found.title }}</div>
      <div class="meta">{{ found.kind === 'pr' ? 'Pull request' : 'Issue' }} by {{ found.author }}<template v-if="when"> · updated {{ when }}</template></div>
      <div class="hint">Click to open on GitHub</div>
    </template>
    <div v-else-if="info && 'error' in info" class="meta">{{ info.error }}</div>
    <div v-else class="meta">{{ named }}#{{ n }} · Loading…</div>
  </div>
</template>

<style scoped>
.gh-card {
  /* Under the link, from its start; above it when there is no room below. */
  position-area: block-end span-inline-end;
  position-try-fallbacks: flip-block, flip-inline;
  margin: 6px 0;
  width: max-content;
  max-width: min(400px, calc(100vw - 16px));
  padding: 9px 12px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius);
  background: var(--raised);
  color: var(--text);
  font-size: 12px;
  line-height: 1.5;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
  opacity: 1;
  transition: opacity 0.1s, overlay 0.1s allow-discrete, display 0.1s allow-discrete;
}
@starting-style {
  .gh-card:popover-open {
    opacity: 0;
  }
}
.gh-card:not(:popover-open) {
  opacity: 0;
}
.head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}
.state {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 0 7px;
  border-radius: 9px;
  border: 1px solid currentColor;
  font-size: 11px;
  line-height: 17px;
  white-space: nowrap;
}
.state::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}
.state.open { color: var(--green); }
.state.draft { color: var(--dim); }
.state.merged { color: var(--magenta); }
.state.closed { color: var(--red); }
.where {
  color: var(--faint);
  font-family: var(--mono);
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.title {
  color: var(--bright);
  font-size: 13px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.meta {
  margin-top: 2px;
  color: var(--dim);
}
.hint {
  margin-top: 6px;
  color: var(--faint);
  font-size: 11px;
}
@media (prefers-reduced-motion: reduce) {
  .gh-card {
    transition: none;
  }
}
</style>
