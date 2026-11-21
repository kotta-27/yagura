// Issue and pull request numbers (#123) in a conversation, looked up on GitHub with the gh CLI
// for the repository of the agent's folder. Commands are run through `run`, so this can be tried
// without gh or a network.

/** What a card shows of an issue or a pull request. */
export interface RefInfo {
  number: number
  kind: 'pr' | 'issue'
  state: 'open' | 'draft' | 'merged' | 'closed'
  title: string
  url: string
  /** owner/name */
  repo: string
  author: string
  updatedAt: string
}
export type RefResult = RefInfo | { error: string }

/**
 * Runs a command in a folder: whether it succeeded, and what it printed (gh prints the API's answer
 * even for a 404). `env` changes the environment for this run (undefined removes a variable).
 */
export type Run = (cmd: string, args: string[], cwd: string, env?: Record<string, string | undefined>) => Promise<{ ok: boolean; out: string }>

export interface Repo {
  host: string
  /** owner/name */
  repo: string
}

/** A host name as DNS has it (nothing that could pass for an option or a path). */
const HOST = /^[a-z0-9][a-z0-9.-]*$/i
/** owner/name of letters, digits, `.`, `-`, `_`; no `.` or `..` for either. */
const isRepo = (s: string) => /^[\w.-]+\/[\w.-]+$/.test(s) && s.split('/').every((part) => !/^\.+$/.test(part))

/**
 * The repository a remote's URL points at: https:// or ssh:// (a port allowed), or scp-like
 * (git@host:owner/name). `ssh` says whether the host may be an alias from ~/.ssh/config.
 */
export function parseRemote(url: string): (Repo & { ssh: boolean }) | null {
  const u = url.trim()
  const withScheme = /^([a-z][a-z0-9+.-]*):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+?)(?:\.git)?\/?$/i.exec(u)
  const scpLike = !withScheme && /^(?:[^@/:]+@)?([^/:]+):(?!\/)(.+?)(?:\.git)?\/?$/.exec(u)
  const [host, repo, ssh] = withScheme ? [withScheme[2], withScheme[3], /ssh/i.test(withScheme[1])] : scpLike ? [scpLike[1], scpLike[2], true] : []
  if (!host || !repo || !HOST.test(host) || !isRepo(repo)) return null
  return { host: host.toLowerCase(), repo, ssh: !!ssh }
}

/** What `gh repo set-default --view` names: owner/name (on github.com) or host/owner/name. */
function parseDefault(out: string): Repo | null {
  const parts = out.trim().split('/')
  const [host, repo] = parts.length === 2 ? ['github.com', parts.join('/')] : parts.length === 3 ? [parts[0], `${parts[1]}/${parts[2]}`] : []
  return host && repo && HOST.test(host) && isRepo(repo) ? { host: host.toLowerCase(), repo } : null
}

/** The real host behind an alias in ~/.ssh/config (`Host github-work` → github.com), as gh finds it. */
async function sshHost(alias: string, cwd: string, run: Run): Promise<string> {
  const r = await run('ssh', ['-G', '--', alias], cwd)
  const name = r.ok && /^hostname\s+(\S+)$/im.exec(r.out)?.[1]
  return name && HOST.test(name) ? name.toLowerCase() : alias
}

/**
 * Only GitHub itself or a host gh is signed in to (in its own settings, not by a token in the
 * environment, which gh would hand to any host): a folder cloned from elsewhere doesn't get gh
 * asking a server we know nothing about, with the user's token, for a page to open.
 */
async function trusted(host: string, cwd: string, run: Run): Promise<boolean> {
  if (host === 'github.com') return true
  const r = await run('gh', ['auth', 'status', '--hostname', host], cwd, { GH_ENTERPRISE_TOKEN: undefined, GITHUB_ENTERPRISE_TOKEN: undefined })
  return r.ok
}

/** The repository numbers in this folder refer to: gh's chosen default, else upstream (a fork's), else origin. */
export async function repoOf(cwd: string, run: Run): Promise<Repo | null> {
  const chosen = await run('gh', ['repo', 'set-default', '--view'], cwd)
  let found: Repo | null = chosen.ok ? parseDefault(chosen.out) : null
  for (const remote of found ? [] : ['upstream', 'origin']) {
    const url = await run('git', ['remote', 'get-url', remote], cwd)
    const r = url.ok ? parseRemote(url.out) : null
    if (!r) continue
    found = { host: r.ssh && r.host !== 'github.com' ? await sshHost(r.host, cwd, run) : r.host, repo: r.repo }
    break
  }
  return found && (await trusted(found.host, cwd, run)) ? found : null
}

/** An issue as the REST API gives it (pull requests are issues there too), or a pull from /pulls, as a card shows it. */
export function toInfo(json: any, repo: string): RefInfo {
  const pr = !!json.pull_request || 'merged_at' in json
  const merged = json.pull_request?.merged_at ?? json.merged_at
  const state: RefInfo['state'] = merged ? 'merged' : json.state === 'closed' ? 'closed' : json.draft ? 'draft' : 'open'
  return {
    number: Number(json.number),
    kind: pr ? 'pr' : 'issue',
    state,
    title: String(json.title ?? ''),
    url: String(json.html_url ?? ''),
    repo,
    author: String(json.user?.login ?? ''),
    updatedAt: String(json.updated_at ?? ''),
  }
}

const REPO_KEEP_MS = 300_000

function parse(out: string): any {
  try {
    return JSON.parse(out)
  } catch {
    return null
  }
}

/** Looks numbers up, remembering answers for a while (a pull request's state changes, so not for long). */
export class RefLookup {
  private repos = new Map<string, { at: number; repo: Promise<Repo | null> }>()
  private refs = new Map<string, { at: number; keep: number; value: Promise<RefResult> }>()

  private run: Run
  private now: () => number
  private keepMs: { found: number; failed: number }

  constructor(run: Run, now: () => number = Date.now, keepMs = { found: 120_000, failed: 20_000 }) {
    this.run = run
    this.now = now
    this.keepMs = keepMs
  }

  /**
   * Issue or pull request `n` of the folder's repository, or of `repo` (owner/name, written as
   * `owner/name#123`) on the same host as the folder's (GitHub when the folder has none).
   */
  get(cwd: string, n: number, repo?: string): Promise<RefResult> {
    if (!Number.isSafeInteger(n) || n < 1) return Promise.resolve({ error: 'Not an issue number' })
    if (repo !== undefined && !isRepo(repo)) return Promise.resolve({ error: 'Not a repository' })
    const key = `${cwd}\n${repo ?? ''}\n${n}`
    const kept = this.refs.get(key)
    if (kept && this.now() - kept.at < kept.keep) return kept.value
    if (this.refs.size > 500) this.refs.clear()
    const entry = { at: this.now(), keep: this.keepMs.found, value: this.fetch(cwd, n, repo) }
    // A failure (gh signed out, offline) is tried again sooner.
    void entry.value.then((r) => 'error' in r && (entry.keep = this.keepMs.failed))
    this.refs.set(key, entry)
    return entry.value
  }

  private async fetch(cwd: string, n: number, named?: string): Promise<RefResult> {
    // Looked up again now and then: `gh repo set-default` may have chosen another since.
    let kept = this.repos.get(cwd)
    if (!kept || this.now() - kept.at > REPO_KEEP_MS) this.repos.set(cwd, (kept = { at: this.now(), repo: repoOf(cwd, this.run) }))
    const folder = await kept.repo
    // Perhaps not a repository yet: asked again next time.
    if (!folder) this.repos.delete(cwd)
    // A named repository is on the folder's host (only a trusted one, as repoOf found it), else on GitHub.
    const r = named ? { host: folder?.host ?? 'github.com', repo: named } : folder
    if (!r) return { error: 'No GitHub repository for this folder' }
    const ask = (path: string) => this.run('gh', ['api', '--hostname', r.host, `repos/${r.repo}/${path}/${n}`], cwd)
    let answer = await ask('issues')
    let json = parse(answer.out)
    // A repository with issues turned off answers 410 even for its pull requests' numbers.
    if (String(json?.status) === '410') json = parse((answer = await ask('pulls')).out)
    // Nothing from the API at all: no gh, signed out, or offline.
    if (!json) return { error: `Couldn't read #${n} in ${r.repo} (is gh installed and signed in?)` }
    if (String(json.status) === '404') return { error: `No issue or pull request #${n} in ${r.repo}` }
    if (!answer.ok || !json.number) return { error: `Couldn't read #${n} in ${r.repo}${json.message ? `: ${json.message}` : ''}` }
    const info = toInfo(json, r.repo)
    // Only a page of that host is opened, whatever the answer says.
    if (!info.url.startsWith(`https://${r.host}/`)) return { error: `Couldn't read #${n} in ${r.repo}: unexpected link` }
    return info
  }
}
