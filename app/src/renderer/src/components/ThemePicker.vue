<script setup lang="ts">
// The themes as small pictures of the window, each painted in its own colours: a radio group,
// so the arrow keys walk it and the choice applies as it moves.
import { THEMES, cssVars, themeById } from '../../../shared/themes'
import { applyTheme, saveConfig, state } from '../store'

function pick(id: string) {
  state.config.theme = id
  applyTheme()
  saveConfig()
}
</script>

<template>
  <fieldset class="themes">
    <legend>Theme</legend>
    <label v-for="t in THEMES" :key="t.id" class="theme" :title="t.name">
      <input type="radio" name="theme" :value="t.id" :checked="themeById(state.config.theme).id === t.id" @change="pick(t.id)" />
      <span class="mock" :style="cssVars(t)" aria-hidden="true">
        <span class="side">
          <i class="logo" />
          <span class="card">
            <i class="line w60 bright" />
            <i class="badge warn" />
            <i class="badge green" />
          </span>
          <i class="line w50 dim" />
          <i class="line w40 dim" />
        </span>
        <span class="main">
          <span class="tabs"><i class="tab" /></span>
          <span class="pane">
            <i class="line w80" />
            <i class="line w55 dim" />
            <i class="chip" />
            <i class="row add" />
            <i class="row del" />
            <span class="ask"><i class="btn" /></span>
          </span>
        </span>
      </span>
      <span class="name">{{ t.name }}</span>
    </label>
  </fieldset>
</template>

<style scoped>
.themes {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(118px, 1fr));
  gap: 10px;
  margin: 0;
  padding: 0;
  border: 0;
}
legend {
  margin-bottom: 6px;
  padding: 0;
  color: var(--dim);
  font-size: 12px;
}
.theme {
  display: flex;
  flex-direction: column;
  gap: 4px;
  cursor: pointer;
}
/* The radio stays in the page for the keys and the screen reader; the picture shows the choice. */
.theme input {
  position: absolute;
  opacity: 0;
  pointer-events: none;
}
.name {
  color: var(--dim);
  font-size: 12px;
}
.theme:has(:checked) .name {
  color: var(--bright);
  font-weight: 700;
}

/* ── the picture: a window in miniature, in the theme's own variables ── */
.mock {
  display: flex;
  aspect-ratio: 16 / 10;
  overflow: hidden;
  background: var(--ink);
  border: 1px solid var(--line-strong);
  border-radius: var(--radius);
  outline: 2px solid transparent;
  outline-offset: 2px;
  transition: outline-color 0.12s, translate 0.12s;
}
.theme:hover .mock {
  translate: 0 -1px;
}
/* (the outline is the dialog's accent, not the theme's: it marks the choice in the current colours) */
.theme:has(:checked) .mock {
  outline-color: var(--sel);
}
.theme:has(:focus-visible) .mock {
  outline-color: var(--sel);
  outline-style: dashed;
}
.themes {
  --sel: var(--accent);
}
.mock i,
.mock span {
  display: block;
}
.side {
  width: 30%;
  padding: 5px 4px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  border-right: 1px solid var(--line);
  background: radial-gradient(60px 40px at 20% 0%, rgba(var(--accent-rgb), 0.12), transparent 70%), var(--ink);
}
.logo {
  width: 40%;
  height: 4px;
  margin: 0 auto 2px;
  background: var(--accent);
}
.card {
  display: flex !important;
  flex-direction: column;
  gap: 3px;
  padding: 4px;
  background: var(--raised);
  border: 1px solid var(--line-strong);
  box-shadow: inset 2px 0 0 var(--accent);
}
.badge {
  width: 70%;
  height: 4px;
}
.badge.warn {
  background: var(--warn);
}
.badge.green {
  width: 50%;
  background: color-mix(in srgb, var(--green) 30%, transparent);
  box-shadow: inset 2px 0 0 var(--green);
}
.main {
  flex: 1;
  display: flex !important;
  flex-direction: column;
  min-width: 0;
}
.tabs {
  height: 12%;
  padding: 0 4px;
  display: flex !important;
  align-items: flex-end;
  border-bottom: 1px solid var(--line);
}
.tab {
  width: 32%;
  height: 80%;
  background: var(--ground);
  border-top: 2px solid var(--accent);
}
.pane {
  flex: 1;
  margin: 4px;
  padding: 5px;
  display: flex !important;
  flex-direction: column;
  gap: 3px;
  background: var(--ground);
  border: 1px solid var(--accent);
}
.line {
  height: 3px;
  background: var(--text);
  opacity: 0.85;
}
.line.dim {
  background: var(--dim);
}
.line.bright {
  background: var(--bright);
}
.w40 { width: 40%; }
.w50 { width: 50%; }
.w55 { width: 55%; }
.w60 { width: 60%; }
.w80 { width: 80%; }
.chip {
  width: 38%;
  height: 4px;
  background: var(--code);
}
.row {
  height: 5px;
}
.row.add {
  background: var(--add-bg);
  box-shadow: inset 3px 0 0 var(--green);
}
.row.del {
  background: var(--del-bg);
  box-shadow: inset 3px 0 0 var(--red);
}
.ask {
  margin-top: auto;
  padding: 3px;
  background: var(--warn);
}
.btn {
  width: 28%;
  height: 4px;
  background: var(--accent);
}
</style>
