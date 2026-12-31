// Models that are not Claude's: which ones are there, and how a session is pointed at one. For now
// those of Ollama on this machine, which answers in the form of Anthropic's own API. A model of a
// provider is written with its name in front ("ollama:qwen3:30b"), so another provider is one more
// entry in PROVIDERS. Anthropic does not support running Claude Code on other models: an update of
// the SDK may break it.

/** A model on offer, as the app's menu takes it (the shape of the SDK's ModelInfo). */
export type LocalModel = { value: string; displayName: string; description: string };

type Provider = { prefix: string; url: () => string; token: string; list: (url: string) => Promise<LocalModel[]> };

/** Where Ollama listens: OLLAMA_HOST as Ollama itself reads it (a host, a port or a URL), else its default. */
export function ollamaUrl(host = process.env.OLLAMA_HOST): string {
  const said = host?.trim();
  if (!said) return "http://127.0.0.1:11434";
  try {
    const bare = said.startsWith(":") ? `127.0.0.1${said}` : said;
    const scheme = /^https?:\/\//.test(bare);
    const url = new URL(scheme ? bare : `http://${bare}`);
    // Listening on every address is said with one that cannot be connected to.
    if (url.hostname === "0.0.0.0" || url.hostname === "[::]") url.hostname = "127.0.0.1";
    if (!url.port && !scheme) url.port = "11434";
    return url.origin;
  } catch {
    return "http://127.0.0.1:11434";
  }
}

type OllamaTag = { name: string; size?: number; details?: { parameter_size?: string; context_length?: number }; capabilities?: string[] };

/** How much each listed model can take in, in tokens. */
const contexts = new Map<string, number>();

/** Ollama's list as models on offer: those that can use tools, without which an agent can do nothing. */
export function ollamaModels(tags: OllamaTag[]): LocalModel[] {
  return tags
    // An Ollama too old to say what a model can do: all are offered.
    .filter((t) => !t.capabilities || t.capabilities.includes("tools"))
    .map((t) => ({
      value: `ollama:${t.name}`,
      displayName: t.name,
      description: [t.details?.parameter_size && `${t.details.parameter_size} parameters`, t.size && `${(t.size / 1e9).toFixed(1)} GB`].filter(Boolean).join(" · "),
    }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

const PROVIDERS: Provider[] = [
  {
    prefix: "ollama:",
    url: ollamaUrl,
    // Ollama takes any token, but the CLI has to have one.
    token: "ollama",
    list: async (url) => {
      const r = await fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(3000) });
      if (!r.ok) return [];
      const tags = ((await r.json()) as { models?: OllamaTag[] }).models ?? [];
      for (const t of tags) if (t.details?.context_length) contexts.set(`ollama:${t.name}`, t.details.context_length);
      return ollamaModels(tags);
    },
  },
];

const providerOf = (model: string | null | undefined) => PROVIDERS.find((p) => model?.startsWith(p.prefix));

export const isLocal = (model: string | null | undefined) => !!providerOf(model);

/** The permission mode a session on a model runs in: Auto's safety check is Claude's own, and without it every action is denied. */
export const modeFor = <M extends string>(model: string | null | undefined, mode: M): M | "default" => (mode === "auto" && isLocal(model) ? "default" : mode);

/** Whether a session on one model can go on with the other: where it sends its requests is fixed when it starts. */
export const sameProvider = (a: string | null | undefined, b: string | null | undefined) => providerOf(a) === providerOf(b);

/** The name the provider itself knows a model by. */
export const bareModel = (model: string | undefined) => model?.slice(providerOf(model)?.prefix.length ?? 0);

/** What a session needs to run on a model: its name, and for one that is not Claude's, the environment that points there. */
export function modelOptions(model: string | undefined): { model?: string; env?: Record<string, string | undefined> } {
  const p = providerOf(model);
  if (!p) return { model };
  const name = bareModel(model)!;
  const context = contexts.get(model!);
  return {
    model: name,
    env: {
      ...process.env,
      ANTHROPIC_BASE_URL: p.url(),
      ANTHROPIC_AUTH_TOKEN: p.token,
      // The account's own key must not be sent there.
      ANTHROPIC_API_KEY: "",
      // What asks for a Claude model by name (subagents, small jobs of the CLI) gets this one too.
      ANTHROPIC_DEFAULT_FABLE_MODEL: name,
      ANTHROPIC_DEFAULT_OPUS_MODEL: name,
      ANTHROPIC_DEFAULT_SONNET_MODEL: name,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: name,
      CLAUDE_CODE_SUBAGENT_MODEL: name,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      // The CLI takes a model it does not know to hold 200k tokens; one that holds less is compacted earlier.
      ...(context && context < 200_000 ? { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(context) } : {}),
    },
  };
}

/** Every provider's models; one that does not answer has none. */
export async function localModels(): Promise<LocalModel[]> {
  const lists = await Promise.all(PROVIDERS.map((p) => p.list(p.url()).catch(() => [])));
  return lists.flat();
}
