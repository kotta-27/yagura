// What the page may ask of the main process.
import { contextBridge, ipcRenderer, webUtils } from 'electron'

const on = (channel: string, fn: (...args: any[]) => void) => {
  const handler = (_e: unknown, ...args: unknown[]) => fn(...args)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const api = {
  state: () => ipcRenderer.invoke('state'),
  saveWorkspace: (value: unknown) => ipcRenderer.send('workspace:save', value),
  saveConfig: (value: unknown) => ipcRenderer.send('config:save', value),

  agent: (cmd: Record<string, unknown>) => ipcRenderer.invoke('agent', cmd),
  onBridge: (fn: (ev: any) => void) => on('bridge:event', fn),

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
  captureWeb: (wcId: number, rect: { x: number; y: number; width: number; height: number }) => ipcRenderer.invoke('web:capture', wcId, rect),
  actWeb: (wcId: number, req: Record<string, unknown>): Promise<{ ok: boolean; text: string; image?: unknown; parts?: unknown }> => ipcRenderer.invoke('web:act', wcId, req),
  emulateWeb: (wcId: number, view: { width: number; height: number; scale: number; mobile: boolean } | null) => ipcRenderer.send('web:emulate', wcId, view),
  /** The path of a file dropped onto the page. */
  pathOf: (file: File) => webUtils.getPathForFile(file),

  gitBranch: (cwd: string): Promise<string | null> => ipcRenderer.invoke('git:branch', cwd),
  gitWorktree: (dir: string, name: string) => ipcRenderer.invoke('git:worktree', dir, name),
  diffGit: (cwd: string, scope: 'work' | 'last'): Promise<{ repo: boolean; root: string; patch: string; note: string }> => ipcRenderer.invoke('diff:git', cwd, scope),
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
}

contextBridge.exposeInMainWorld('yagura', api)

export type YaguraApi = typeof api
