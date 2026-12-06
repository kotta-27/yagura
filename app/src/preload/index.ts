// What the page may ask of the main process.
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { RefResult } from '../main/github'
import type { AppCommand, BrowserReply, BrowserRequest } from '../../../bridge/src/protocol.ts'
import type { PageMark } from '../main/browser'

import type { StatusItem } from '../shared/status.ts'
import type { PickedElement, PickedSource } from '../shared/pick.ts'

/** By working folder: where its status is kept, and what it says. */
export type FolderStatus = Record<string, { root: string; items: StatusItem[] }>

const on = (channel: string, fn: (...args: any[]) => void) => {
  const handler = (_e: unknown, ...args: unknown[]) => fn(...args)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const api = {
  state: () => ipcRenderer.invoke('state'),
  saveWorkspace: (value: unknown) => ipcRenderer.send('workspace:save', value),
  saveConfig: (value: unknown) => ipcRenderer.send('config:save', value),

  agent: (cmd: AppCommand) => ipcRenderer.invoke('agent', cmd),
  onBridge: (fn: (ev: any) => void) => on('bridge:event', fn),

  /** Runs a command typed as `!command` in an agent's input; its output comes as shell_* events. */
  shellRun: (id: string, command: string, cwd: string): Promise<string> => ipcRenderer.invoke('shell:run', id, command, cwd),
  shellStop: (runId: string) => ipcRenderer.send('shell:stop', runId),

  ptyCreate: (o: { id: string; cwd: string; cols: number; rows: number }) => ipcRenderer.invoke('pty:create', o),
  ptyWrite: (id: string, data: string) => ipcRenderer.send('pty:write', id, data),
  ptyResize: (id: string, cols: number, rows: number) => ipcRenderer.send('pty:resize', id, cols, rows),
  ptyKill: (id: string) => ipcRenderer.send('pty:kill', id),
  /** What is running in front of these terminals' shells, by program name. */
  ptyBusy: (ids: string[]): Promise<string[]> => ipcRenderer.invoke('pty:busy', ids),
  onPtyData: (fn: (id: string, data: string) => void) => on('pty:data', fn),
  onPtyTitle: (fn: (id: string, title: string) => void) => on('pty:title', fn),
  onPtyExit: (fn: (id: string) => void) => on('pty:exit', fn),

  saveImage: (bytes: Uint8Array, ext: string): Promise<string> => ipcRenderer.invoke('image:save', bytes, ext),
  /** Where each picked element is written, in the working folder (shared/pick.ts): null where the page does not say. */
  pickSources: (cwd: string, elements: PickedElement[]): Promise<(PickedSource | null)[]> => ipcRenderer.invoke('pick:sources', cwd, elements),
  captureWeb: (wcId: number, rect: { x: number; y: number; width: number; height: number }) => ipcRenderer.invoke('web:capture', wcId, rect),
  actWeb: (wcId: number, req: BrowserRequest): Promise<BrowserReply> => ipcRenderer.invoke('web:act', wcId, req),
  emulateWeb: (wcId: number, view: { width: number; height: number; scale: number; mobile: boolean } | null) => ipcRenderer.send('web:emulate', wcId, view),
  /** The path of a file dropped onto the page. */
  pathOf: (file: File) => webUtils.getPathForFile(file),

  gitBranch: (cwd: string): Promise<string | null> => ipcRenderer.invoke('git:branch', cwd),
  /** Issue or pull request #n of the folder's GitHub repository (title, state, URL), or why not. */
  ghRef: (cwd: string, n: number, repo?: string): Promise<RefResult> => ipcRenderer.invoke('gh:ref', cwd, n, repo),
  gitWorktree: (dir: string, name: string) => ipcRenderer.invoke('git:worktree', dir, name),
  diffGit: (cwd: string, scope: 'work' | 'last' | 'pr'): Promise<{ repo: boolean; root: string; patch: string; note: string }> => ipcRenderer.invoke('diff:git', cwd, scope),
  diffFiles: (cwd: string, pairs: { path: string; snapshot: string | null }[]): Promise<{ repo: boolean; root: string; patch: string; note: string }> =>
    ipcRenderer.invoke('diff:files', cwd, pairs),
  pickDir: (start: string): Promise<string | null> => ipcRenderer.invoke('dir:pick', start),
  dirExists: (path: string): Promise<boolean> => ipcRenderer.invoke('dir:exists', path),
  openPath: (path: string) => ipcRenderer.send('open:path', path),
  openUrl: (url: string) => ipcRenderer.send('open:url', url),

  notify: (note: { title: string; body: string; pane: string }) => ipcRenderer.send('notify', note),
  badge: (count: number) => ipcRenderer.send('badge', count),
  /** The macOS alert sounds (and the user's own) by name, and playing one. */
  systemSounds: (): Promise<string[]> => ipcRenderer.invoke('sound:list'),
  playSound: (name: string) => ipcRenderer.send('sound:play', name),
  onFocusPane: (fn: (id: string) => void) => on('focus-pane', fn),
  listFiles: (cwd: string): Promise<string[]> => ipcRenderer.invoke('files:list', cwd),

  onMenu: (fn: (action: string, arg: unknown) => void) => on('menu', fn),
  onOpenSpace: (fn: (cwd: string) => void) => on('open-space', fn),
  onFullscreen: (fn: (full: boolean) => void) => on('fullscreen', fn),
  onZoom: (fn: (factor: number) => void) => on('zoom', fn),
  /** What repositories' tools say about these working folders (shared/status.ts): now, and whenever it changes. */
  watchStatus: (cwds: string[]): Promise<FolderStatus> => ipcRenderer.invoke('status:watch', cwds),
  onStatus: (fn: (all: FolderStatus) => void) => on('status', fn),
  /** Where an agent clicks, types or presses a key in a web pane's page, as it does (see PageMark in browser.ts). */
  onWebMark: (fn: (wcId: number, mark: PageMark) => void) => on('web:mark', fn),
}

contextBridge.exposeInMainWorld('yagura', api)

export type YaguraApi = typeof api
