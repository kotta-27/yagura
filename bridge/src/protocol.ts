// What the bridge and the programs that run it say to each other, in JSON lines: the commands it
// takes, and the browser requests it passes on for the app to carry out in a preview. Types and
// limits only, so the app's main process and preload can share them (`import type` there, or the
// limits as values) without loading anything of the bridge's. The terminal version mirrors the
// commands it sends in Rust (tui/src/bridge.rs).
import type { PermissionMode } from "@anthropic-ai/claude-agent-sdk";

export type { PermissionMode };

/** A screen area the terminal version names, in its own pixels. */
export type WebRect = { x: number; y: number; w: number; h: number };

/** A picture handed back to an agent. */
export type BrowserImage = { data: string; mediaType: string };

/** What an agent's browser tool asks of the preview beside it; the app carries it out (app/src/main/browser.ts). */
export type BrowserRequest = {
  action: "snapshot" | "screenshot" | "click" | "type" | "press" | "scroll" | "wait" | "visit" | "record" | "record_stop" | "board_check";
  ref?: number;
  selector?: string;
  text?: string;
  submit?: boolean;
  key?: string;
  direction?: "up" | "down";
  /** For wait: text that has to go away, and how many seconds to wait at most (up to MAX_WAIT). */
  gone?: string;
  timeout?: number;
  /** For visit: route paths (/sign-in) or URLs (up to MAX_VISITS), and whether to take a picture of each. */
  pages?: string[];
  screenshots?: boolean;
  /** For record_stop: how many pictures of the recording to hand back. */
  filmstrip?: number;
  /** For board_check: when the board was drawn (ms since the epoch); the page loaded before that is an older one. */
  after?: number;
};

/** The answer to a BrowserRequest. `parts`, when given, is the whole answer in order: text and pictures interleaved. */
export type BrowserReply = {
  ok: boolean;
  text: string;
  image?: BrowserImage;
  parts?: Array<{ text: string } | { image: BrowserImage }>;
};

/** Pages one browser_visit goes through at most. */
export const MAX_VISITS = 10;
/** Seconds a browser_wait (or a recording) waits at most. */
export const MAX_WAIT = 120;

/** What the bridge is told, one per line on its stdin. */
export type Command =
  | { cmd: "spawn"; id: string; cwd: string; prompt?: string; images?: string[]; mode?: PermissionMode; model?: string | null; resume?: string; preview?: boolean; browser?: boolean; baseline?: string }
  | { cmd: "send"; id: string; text: string; images?: string[] }
  | { cmd: "permission"; id: string; reqId: string; allow: boolean; always?: boolean; message?: string }
  | { cmd: "interrupt"; id: string }
  | { cmd: "mode"; id: string; mode: PermissionMode }
  | { cmd: "model"; id: string; model: string | null }
  | { cmd: "usage"; id?: string }
  /** Looks again at which local models there are (local.ts); a change comes back as a "local_models" event. */
  | { cmd: "local_models"; id?: string }
  | { cmd: "summarize"; id: string; text: string; images?: string[]; plan?: string; context?: string; turn?: number }
  // The terminal version's web pane (a headless Chrome the bridge runs); the app has its own.
  | { cmd: "web_open"; id: string; url: string; width: number; height: number; scale: number }
  | { cmd: "web_resize"; id: string; width: number; height: number }
  | { cmd: "web_nav"; id: string; url?: string; action?: "reload" | "back" | "forward" }
  | { cmd: "web_mouse"; id: string; kind: "click" | "down" | "up" | "move" | "wheel"; x: number; y: number; dy?: number }
  | { cmd: "web_key"; id: string; key?: string; text?: string }
  | { cmd: "web_close"; id: string }
  | { cmd: "web_select"; id: string; rect: WebRect | null }
  | { cmd: "web_capture"; id: string; rect: WebRect }
  | ({ cmd: "browser_result"; id: string; reqId: string } & BrowserReply)
  /** Puts a question to a council (council.ts) in a folder; `id` is the pane that shows it. `council_stop` ends one under way. */
  | { cmd: "council"; id: string; cwd: string; question: string; model?: string | null }
  | { cmd: "council_stop"; id: string }
  | { cmd: "close"; id: string };

/**
 * What the app's page sends its main process for the bridge: a command, with what main itself keeps of
 * it before passing it on (the bridge ignores these): carrying on a conversation from before a quit,
 * and the message as typed, apart from the notes added to it.
 */
export type AppCommand = Command & { keep?: boolean; shown?: string; notes?: string[]; reviews?: string[] };
