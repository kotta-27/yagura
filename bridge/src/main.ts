// yagura bridge: runs Claude Agent SDK sessions and speaks JSON lines.
// stdin  ← commands from the TUI
// stdout → events to the TUI
import { createSdkMcpServer, query, tool } from "@anthropic-ai/claude-agent-sdk";
import type {
  HookCallbackMatcher,
  HookEvent,
  PermissionMode,
  PermissionResult,
  PermissionUpdate,
  Query,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { chromium } from "playwright-core";
import type { Browser, BrowserContext, CDPSession, Page } from "playwright-core";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { extname, join } from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";
import { BOARD_LAYOUTS, boardHtml, boardSlug } from "./board.ts";
import { Quiet } from "./quiet.ts";
import { BOARD_GUIDE, partsBoard, partsReference } from "./board-parts.ts";
import { boardReport } from "./board-check.ts";
import type { BoardFindings } from "./board-check.ts";
import { Claims, clashReason } from "./claims.ts";
import { OPINION_SCHEMA, REPLY_SCHEMA, STANCES, openingPrompt, readOpinion, readReply, rebuttalPrompt, systemPrompt, verdictOf } from "./council.ts";
import type { Opinion, Stance } from "./council.ts";
import { bareModel, isLocal, localModels, modeFor, modelOptions, sameProvider } from "./local.ts";
import { MAX_VISITS, MAX_WAIT } from "./protocol.ts";
import type { BrowserReply, BrowserRequest, Command, WebRect } from "./protocol.ts";

type ImageRef = { path: string; mediaType: string };

// A packaged app runs this script with its own binary as Node (ELECTRON_RUN_AS_NODE). That is for this
// process only: left in the environment, every command an agent runs would inherit it, and any Electron
// program it starts (an app under development, `code`) would come up as plain Node instead.
delete process.env.ELECTRON_RUN_AS_NODE;

const IMAGE_DIR = join(tmpdir(), "yagura-images");
mkdirSync(IMAGE_DIR, { recursive: true });

function emit(ev: Record<string, unknown>) {
  process.stdout.write(JSON.stringify(ev) + "\n");
}

// Push-based async iterable so a session can take prompts over time.
class Inbox implements AsyncIterable<SDKUserMessage> {
  private queue: SDKUserMessage[] = [];
  private waiting: ((r: IteratorResult<SDKUserMessage>) => void) | null = null;
  private closed = false;

  push(msg: SDKUserMessage) {
    if (this.waiting) {
      const w = this.waiting;
      this.waiting = null;
      w({ value: msg, done: false });
    } else {
      this.queue.push(msg);
    }
  }

  close() {
    this.closed = true;
    this.waiting?.({ value: undefined, done: true });
    this.waiting = null;
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const msg = this.queue.shift();
        if (msg) return Promise.resolve({ value: msg, done: false });
        if (this.closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => (this.waiting = resolve));
      },
    };
  }
}

type Pending = {
  resolve: (r: PermissionResult) => void;
  suggestions?: PermissionUpdate[];
  /** The permission mode "always" switches to (approving a plan). */
  mode?: string;
  input: Record<string, unknown>;
};

type Session = {
  inbox: Inbox;
  q: Query;
  pending: Map<string, Pending>;
};

const sessions = new Map<string, Session>();
/** How long each session has worked without a word to the user (quiet.ts). */
const quiet = new Map<string, Quiet>();
let reqSeq = 0;

const MEDIA_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

function userMessage(text: string, images: string[] = []): SDKUserMessage {
  const content: Array<Record<string, unknown>> = [];
  for (const p of images) {
    const mediaType = MEDIA_TYPES[extname(p).toLowerCase()];
    if (!mediaType) continue;
    const data = readFileSync(p).toString("base64");
    content.push({ type: "image", source: { type: "base64", media_type: mediaType, data } });
  }
  if (text.trim()) content.push({ type: "text", text });
  return {
    type: "user",
    message: { role: "user", content } as unknown as SDKUserMessage["message"],
    parent_tool_use_id: null,
  } as SDKUserMessage;
}

// Decode a base64 image block to a temp file so the TUI can load it by path.
function saveImage(block: { source?: { type?: string; media_type?: string; data?: string } }): ImageRef | null {
  const src = block.source;
  if (src?.type !== "base64" || !src.data) return null;
  const mediaType = src.media_type ?? "image/png";
  const ext = mediaType.split("/")[1] ?? "png";
  const hash = createHash("sha1").update(src.data).digest("hex").slice(0, 16);
  const path = join(IMAGE_DIR, `${hash}.${ext}`);
  writeFileSync(path, Buffer.from(src.data, "base64"));
  return { path, mediaType };
}

function toolResultParts(content: unknown): { text: string; images: ImageRef[] } {
  if (typeof content === "string") return { text: content, images: [] };
  const texts: string[] = [];
  const images: ImageRef[] = [];
  if (Array.isArray(content)) {
    for (const b of content) {
      if (b?.type === "text") texts.push(b.text);
      else if (b?.type === "image") {
        const img = saveImage(b);
        if (img) images.push(img);
      }
    }
  }
  return { text: texts.join("\n"), images };
}

/** How each session was started, with the mode and model it was switched to since: enough to start it over. */
const started = new Map<string, Extract<Command, { cmd: "spawn" }>>();
/** The model a session was asked to run on (null: the default). */
const chosen = (model: string | null | undefined) => model ?? process.env.YAGURA_MODEL;

function forward(id: string, msg: SDKMessage) {
  switch (msg.type) {
    case "system":
      if (msg.subtype === "init") {
        emit({
          ev: "init",
          id,
          sessionId: msg.session_id,
          // One that is not Claude's keeps its provider's name, so the conversation goes on there after a quit.
          model: isLocal(chosen(started.get(id)?.model)) ? chosen(started.get(id)?.model) : msg.model,
          cwd: msg.cwd,
          mode: msg.permissionMode,
          apiKeySource: msg.apiKeySource,
        });
      } else if (msg.subtype === "local_command_output") {
        // Output of a slash command the CLI ran itself (/usage, /context, ...).
        emit({ ev: "text", id, text: msg.content, sub: null });
      } else if (msg.subtype === "task_started") {
        // A subagent (or another task a tool call started): `toolUseId` is the call it belongs to.
        if (!msg.tool_use_id || msg.skip_transcript || msg.ambient) return;
        emit({
          ev: "task",
          id,
          taskId: msg.task_id,
          toolUseId: msg.tool_use_id,
          kind: msg.task_type ?? null,
          background: !!msg.is_backgrounded,
          at: Date.now(),
        });
      } else if (msg.subtype === "task_progress") {
        emit({
          ev: "task_progress",
          id,
          taskId: msg.task_id,
          toolUseId: msg.tool_use_id ?? null,
          tokens: msg.usage.total_tokens,
          tools: msg.usage.tool_uses,
          ms: msg.usage.duration_ms,
          last: msg.last_tool_name ?? null,
        });
      } else if (msg.subtype === "task_updated") {
        // Sent when a running task moves to the background, or changes state.
        emit({ ev: "task_update", id, taskId: msg.task_id, background: msg.patch.is_backgrounded ?? null, status: msg.patch.status ?? null, at: Date.now() });
      } else if (msg.subtype === "task_notification") {
        // How a task ended. For one in the background this, not the tool result, carries what it found.
        if (msg.skip_transcript || msg.ambient) return;
        emit({
          ev: "task_done",
          id,
          taskId: msg.task_id,
          toolUseId: msg.tool_use_id ?? null,
          status: msg.status,
          summary: msg.summary,
          tokens: msg.usage?.total_tokens ?? null,
          tools: msg.usage?.tool_uses ?? null,
          ms: msg.usage?.duration_ms ?? null,
          at: Date.now(),
        });
      }
      return;
    case "stream_event": {
      if (msg.parent_tool_use_id) return;
      const e = msg.event;
      if (e.type === "content_block_delta" && e.delta.type === "text_delta") {
        emit({ ev: "delta", id, text: e.delta.text });
      }
      return;
    }
    case "assistant": {
      const sub = msg.parent_tool_use_id;
      for (const b of msg.message.content) {
        if (b.type === "text") {
          emit({ ev: "text", id, text: b.text, sub });
          if (!sub && b.text.trim()) quiet.get(id)?.said(Date.now());
        }
        else if (b.type === "thinking") emit({ ev: "thinking", id, text: b.thinking, sub });
        else if (b.type === "tool_use") emit({ ev: "tool_use", id, toolUseId: b.id, name: b.name, input: b.input, sub, at: Date.now() });
      }
      return;
    }
    case "user": {
      const content = msg.message.content;
      if (!Array.isArray(content)) return;
      for (const b of content) {
        if (b.type !== "tool_result") continue;
        const { text, images } = toolResultParts(b.content);
        emit({ ev: "tool_result", id, toolUseId: b.tool_use_id, text, images, isError: !!b.is_error, sub: msg.parent_tool_use_id, at: Date.now() });
      }
      return;
    }
    case "prompt_suggestion":
      // What the user might say next, guessed after a turn: shown faintly in the input.
      if (msg.suggestion?.trim()) emit({ ev: "suggestion", id, text: msg.suggestion.trim() });
      return;
    case "rate_limit_event": {
      // Subscription usage windows (5h / weekly); account-wide, not per session.
      const r = msg.rate_limit_info;
      emit({ ev: "rate_limit", id, status: r.status, kind: r.rateLimitType, utilization: r.utilization, resetsAt: r.resetsAt });
      // The numbers shown come from /usage: asked again now rather than at the next poll (not too often).
      if (Date.now() - usageAskedAt > 30_000) {
        usageAskedAt = Date.now();
        refreshUsage();
      }
      return;
    }
    case "result":
      emit({
        ev: "result",
        id,
        ok: msg.subtype === "success" && !msg.is_error,
        cost: isLocal(chosen(started.get(id)?.model)) ? 0 : msg.total_cost_usd,
        turns: msg.num_turns,
        durationMs: msg.duration_ms,
      });
      return;
  }
}

// ── the agent's own browser: the page in the preview ──────────────────────
// The host owns the page, so each call is handed to it as a "browser" event and waits for its
// "browser_result". Hosts that do not ask for these tools never see such an event.

const browserCalls = new Map<string, (r: BrowserReply) => void>();
/** How long a call waits for the host before giving up. */
const BROWSER_TIMEOUT = 40_000;

function askBrowser(id: string, request: BrowserRequest, timeout = BROWSER_TIMEOUT) {
  const reqId = `b${++reqSeq}`;
  type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
  return new Promise<{ content: Content[]; isError?: boolean }>((resolve) => {
    const timer = setTimeout(() => browserCalls.get(reqId)?.({ ok: false, text: "The preview did not answer in time" }), timeout);
    browserCalls.set(reqId, (r) => {
      clearTimeout(timer);
      browserCalls.delete(reqId);
      const content: Content[] = r.parts
        ? r.parts.map((p): Content => ("text" in p ? { type: "text", text: p.text } : { type: "image", data: p.image.data, mimeType: p.image.mediaType }))
        : [{ type: "text", text: r.text }];
      if (r.image && !r.parts) content.push({ type: "image", data: r.image.data, mimeType: r.image.mediaType });
      resolve({ content, ...(r.ok ? {} : { isError: true }) });
    });
    emit({ ev: "browser", id, reqId, ...request });
  });
}

const TARGET = {
  ref: z.number().int().min(1).optional().describe("The element's number from browser_snapshot"),
  selector: z.string().optional().describe("A CSS selector, instead of ref"),
};

function browserTools(id: string) {
  return [
    tool(
      "browser_snapshot",
      "Reads the page shown in the preview (yagura's web pane beside this conversation): its URL and title, the elements " +
        "you can act on, each with a number [n], and the text on the page. Read it before clicking or typing, and use the numbers as `ref`. " +
        "Open a page first with the preview tool.",
      {},
      async () => askBrowser(id, { action: "snapshot" }),
    ),
    tool(
      "browser_screenshot",
      "Takes a picture of what the preview shows now, to check how it looks.",
      {},
      async () => askBrowser(id, { action: "screenshot" }),
    ),
    tool(
      "browser_click",
      "Clicks an element in the preview's page (scrolled into view first) with a real mouse click, and returns the page as browser_snapshot reads it afterwards. " +
        "If what it starts takes a while (an answer streaming in, a request), follow with browser_wait_for rather than reading or screenshotting again and again.",
      TARGET,
      async (a) => askBrowser(id, { action: "click", ...a }),
    ),
    tool(
      "browser_type",
      "Replaces the content of a text field in the preview's page with `text`, typed one key at a time as a person would " +
        "(each character gets its keydown, input and keyup; for a <select>, chooses the option with that label or value). " +
        "`submit: true` presses Enter afterwards. Returns the page as browser_snapshot reads it afterwards.",
      { ...TARGET, text: z.string(), submit: z.boolean().optional() },
      // Typed a key at a time, a long text takes a while.
      async (a) => askBrowser(id, { action: "type", ...a }, BROWSER_TIMEOUT + [...a.text].length * 40),
    ),
    tool(
      "browser_press",
      "Presses a key in the preview's page, on whatever has focus: Enter, Tab, Escape, ArrowDown, Backspace, a single character, " +
        "or a combination such as Shift+Tab or Meta+a. Returns the page as browser_snapshot reads it afterwards.",
      { key: z.string() },
      async (a) => askBrowser(id, { action: "press", ...a }),
    ),
    tool(
      "browser_wait_for",
      "Waits until the preview's page shows `text`, no longer shows `gone`, or has an element matching `selector` (any of them together), " +
        "checking every 0.2s, then returns the page as browser_snapshot reads it. Use it for anything that takes time — " +
        "an answer streaming in, a spinner going away, a page loading — instead of reading or screenshotting repeatedly. " +
        "`timeout` is in seconds (default 10, at most 120); on timeout it says so and returns the page as it is.",
      {
        text: z.string().optional(),
        gone: z.string().optional(),
        selector: z.string().optional(),
        timeout: z.number().min(1).max(MAX_WAIT).optional(),
      },
      async (a) => askBrowser(id, { action: "wait", ...a }, ((a.timeout ?? 10) + 15) * 1000),
    ),
    tool(
      "browser_visit",
      "Goes through pages of the app in the preview one by one and reports each: the URL it landed on, its title, " +
        "console errors and warnings logged while it loaded, the start of its text, and a picture (unless `screenshots: false`). " +
        "Use it to check the pages a change reaches — for a Vue app, pass the pages vue-component-graph's `impact` lists as they are. " +
        "`pages` takes route paths (/sign-in) or URLs, at most 10. A route path goes through the app's own Vue Router when it has one " +
        "(so hash routing and a base path are taken care of, and an unknown route is pointed out); otherwise it is put on the URL shown " +
        "(after #/ for an app routed in the fragment). Put real values in for :params (/products/1, not /products/:id). " +
        "Open the app with the preview tool first. The preview is left on the last page.",
      { pages: z.array(z.string()).min(1).max(MAX_VISITS), screenshots: z.boolean().optional() },
      async (a) => askBrowser(id, { action: "visit", ...a }, a.pages.length * 20_000 + 15_000),
    ),
    tool(
      "browser_record_start",
      "Starts recording how the preview's page moves, to judge whether something animated and ran smoothly: every frame's timing, " +
        "the CSS animations and transitions that run, how the element matching `selector` changes frame by frame (place, size, opacity, transform; " +
        "it may appear later), text arriving, long tasks and layout shifts, and pictures of the screen. " +
        "Then do what should move (browser_click, browser_type, …) and call browser_record_stop. Omit `selector` to watch the whole page.",
      { selector: z.string().optional() },
      async (a) => askBrowser(id, { action: "record", ...a }),
    ),
    tool(
      "browser_record_stop",
      "Stops the recording browser_record_start began and reports: whether frames were smooth (and the hitches), which animations ran, " +
        "whether the watched element ANIMATED (changed over many frames) or JUMPED (changed at once), how evenly text arrived (stalls), " +
        "long tasks and layout shift, followed by a filmstrip of pictures (`filmstrip`: how many, 0–8, default 6). " +
        "Every picture is also saved with a player (its path is in the report): open that path with the preview tool to watch the recording " +
        "back, or let the user watch it, with the hitches, stalls and animations marked on its timeline. " +
        "Give `text`, `gone` or `selector` to wait first until that happens (as browser_wait_for does; `timeout` in seconds, default 10).",
      {
        text: z.string().optional(),
        gone: z.string().optional(),
        selector: z.string().optional(),
        timeout: z.number().min(1).max(MAX_WAIT).optional(),
        filmstrip: z.number().int().min(0).max(8).optional(),
      },
      async (a) => askBrowser(id, { action: "record_stop", ...a }, ((a.timeout ?? 10) + 20) * 1000),
    ),
    tool(
      "browser_scroll",
      "Scrolls the preview's page: to an element (ref or selector), or by most of a screen up or down.",
      { ...TARGET, direction: z.enum(["up", "down"]).optional() },
      async (a) => askBrowser(id, { action: "scroll", ...a }),
    ),
  ];
}

/** Tools that only look at or move around the page, and so need no approval. */
const QUIET_BROWSER_TOOLS = ["browser_snapshot", "browser_screenshot", "browser_scroll", "browser_wait_for", "browser_visit", "browser_record_start", "browser_record_stop"].map((t) => `mcp__yagura__${t}`);

// ── whiteboards: what an agent draws to explain something, shown beside the conversation ──

const STATE_DIR = process.env.YAGURA_STATE_DIR ?? join(homedir(), ".yagura");

const CARD = z.object({
  id: z.string().min(1).max(60).describe("Stays the same when the board is drawn again, so the card keeps the place the user dragged it to"),
  title: z.string().max(200).optional(),
  html: z
    .string()
    .max(40_000)
    .optional()
    .describe("The card's content as HTML, using the board's classes (see the tool's description)"),
  text: z.string().max(20_000).optional().describe("Plain text instead of html, shown as written"),
  x: z.number().optional(),
  y: z.number().optional(),
  w: z.number().min(120).max(1600).optional().describe("Width in px; leave out to fit the content"),
  color: z.enum(["yellow", "blue", "green", "pink", "purple", "gray", "white"]).optional(),
  group: z.string().max(60).optional().describe("Layouts groups, lanes and grid: the column, lane or section the card is in"),
  when: z.string().max(40).optional().describe("Layout timeline: when it happened or happens, shown on the axis"),
});

/** How long the whiteboard tool waits for the app to measure the board it drew. */
const BOARD_CHECK_TIMEOUT = 15_000;

/** `check`: the host measures the board in its preview (the app does; the terminal version shows no boards). */
function whiteboardTool(id: string, check: boolean) {
  return tool(
    "whiteboard",
    "Draws a whiteboard in the pane beside this conversation (the preview), to explain something visually instead of with long text: " +
      "a design or a screen mock-up, how parts of a system connect, a flow, options side by side, a plan. " +
      "Cards (sticky notes) hold HTML and `links` draw labelled arrows between cards. The user can pan, zoom and drag cards. " +
      "Call it again with the same `name` to update the board: cards keep their ids, and the places the user dragged them to. " +
      "Use it when the user asks for a board, notes, a diagram or a picture of something, or when a picture explains better than prose. " +
      BOARD_GUIDE,
    {
      name: z.string().min(1).max(80).describe("The board's title; the same name updates the same board"),
      cards: z.array(CARD).min(1).max(40),
      links: z.array(z.object({ from: z.string(), to: z.string(), label: z.string().max(80).optional() })).max(80).optional(),
      layout: z.enum(BOARD_LAYOUTS).optional().describe("How the cards are laid out, by what the board holds (see the description); auto when left out"),
      theme: z
        .enum(["note", "ink", "draft"])
        .optional()
        .describe("Only when the user asks for a look: note = sticky notes on paper (default), ink = dark panels like yagura itself, draft = a drafting sheet. The user's own choice on the board wins"),
    },
    async ({ name, cards, links, layout, theme }) => {
      const slug = boardSlug(name);
      const dir = join(STATE_DIR, "boards", id.replace(/[^\w-]/g, ""));
      mkdirSync(dir, { recursive: true });
      const path = join(dir, `${slug}.html`);
      // Pages that loaded before this are older drawings.
      const drawnAt = Date.now();
      writeFileSync(path, boardHtml({ title: name, cards, links, layout }, `${id}/${slug}`, theme));
      emit({ ev: "preview", id, url: path, width: null, board: true });
      const unknown = (links ?? []).flatMap((l) => [l.from, l.to]).filter((c) => !cards.some((k) => k.id === c));
      const note = unknown.length ? ` Links to cards that are not on the board were left out: ${[...new Set(unknown)].join(", ")}.` : "";
      const checked = check ? `\n\n${await checkBoard(id, drawnAt)}` : "";
      return { content: [{ type: "text", text: `Drew "${name}" (${cards.length} card${cards.length === 1 ? "" : "s"}) in the pane beside the conversation: ${path}.${note}${checked}` }] };
    },
  );
}

/** How the board just drawn shows in the preview, measured there by the app: what to fix, or that nothing needs it. */
async function checkBoard(id: string, drawnAt: number): Promise<string> {
  const r = await askBrowser(id, { action: "board_check", after: drawnAt }, BOARD_CHECK_TIMEOUT);
  const text = r.content[0]?.type === "text" ? r.content[0].text : "";
  if (r.isError) return `The board was not checked: ${text}.`;
  try {
    return boardReport(JSON.parse(text) as BoardFindings);
  } catch {
    return "The board was not checked: the preview's answer could not be read.";
  }
}

/** How each part of a board is written; asked for once before drawing, so the tool's own description stays short. */
function whiteboardPartsTool(id: string) {
  return tool(
    "whiteboard_parts",
    "Lists the parts a whiteboard card can be built from — notes, tables, charts, diagrams, choices, screen mock-ups — with the HTML of each. " +
      "Call it once before your first whiteboard in a conversation. `show: true` also draws them all on a board beside the conversation, " +
      "for when the user asks what a board can show.",
    { show: z.boolean().optional() },
    async ({ show }) => {
      let shown = "";
      if (show) {
        const dir = join(STATE_DIR, "boards", id.replace(/[^\w-]/g, ""));
        mkdirSync(dir, { recursive: true });
        const path = join(dir, "whiteboard-parts.html");
        writeFileSync(path, boardHtml(partsBoard(), `${id}/whiteboard-parts`));
        emit({ ev: "preview", id, url: path, width: null, board: true });
        shown = `\n\nShown on a board beside the conversation: ${path}`;
      }
      return { content: [{ type: "text", text: partsReference() + shown }] };
    },
  );
}

// Lets an agent show a page in the web pane beside it. Only hosts that act on the
// "preview" event ask for it, so the tool never claims what did not happen.
function previewServer(id: string, browser: boolean) {
  return createSdkMcpServer({
    name: "yagura",
    version: "1.0.0",
    tools: [
      whiteboardTool(id, browser),
      whiteboardPartsTool(id),
      ...(browser ? browserTools(id) : []),
      tool(
        "preview",
        "Shows a page in yagura's web pane beside this conversation, which the user calls the preview (プレビュー). " +
          "Use it whenever the user asks to open or show something in the preview, instead of an external browser. " +
          "Takes a URL such as http://localhost:3000, a page published on claude.ai (https://claude.ai/artifact/… — a design canvas, a document), " +
          "or the absolute path of a local HTML file. " +
          "`width` is optional: the viewport width in CSS px the page is laid out for, whatever the pane's own size " +
          "(390 for a phone, 768 for a tablet, 1280 or 1440 for a desktop). Omit it to keep the size the pane has.",
        { url: z.string(), width: z.number().int().min(240).max(3840).optional() },
        async ({ url, width }) => {
          emit({ ev: "preview", id, url, width: width ?? null });
          return { content: [{ type: "text", text: `Shown in the web pane${width ? ` at ${width}px wide` : ""}: ${url}` }] };
        },
      ),
    ],
  });
}

// Keeps each file as it was before the session first edits it, so a host can show what
// the agent changed even outside a git repository. `dir` is where the copies go.
/** After each of the agent's own tool calls: a reminder to tell the user where the work is, once it has been quiet a while. */
function quietHooks(id: string): Partial<Record<HookEvent, HookCallbackMatcher[]>> {
  quiet.set(id, new Quiet(Date.now()));
  return {
    PostToolUse: [
      {
        hooks: [
          async (input) => {
            // A subagent's tools are its own work, not a silence towards the user.
            if ((input as { agent_id?: string }).agent_id) return {};
            const text = quiet.get(id)?.tool(Date.now());
            return text ? { hookSpecificOutput: { hookEventName: "PostToolUse" as const, additionalContext: text } } : {};
          },
        ],
      },
    ],
  };
}

// ── two agents, one file: the second is told before it overwrites the first ──

/** Which agent edited which file lately, across every session this bridge runs. */
const claims = new Claims();
/** What each agent was last asked, in a line: how another agent is told who it is. */
const asked = new Map<string, string>();
const noteAsked = (id: string, text: string | undefined) => {
  const line = (text ?? "").split("\n").find((l) => l.trim())?.trim();
  if (line) asked.set(id, line.length > 80 ? `${line.slice(0, 80)}…` : line);
};

/** Before an edit: held back once when another agent edited the file within the last minutes (claims.ts). */
function claimHooks(id: string): Partial<Record<HookEvent, HookCallbackMatcher[]>> {
  return {
    PreToolUse: [
      {
        matcher: "Edit|Write|MultiEdit|NotebookEdit",
        hooks: [
          async (input) => {
            const args = ((input as { tool_input?: unknown }).tool_input ?? {}) as Record<string, unknown>;
            const path = String(args.file_path ?? args.notebook_path ?? "");
            if (!path) return {};
            const now = Date.now();
            const clash = claims.check(id, path, now);
            if (clash) {
              const who = `pane ${clash.by}${asked.has(clash.by) ? `, asked ${JSON.stringify(asked.get(clash.by))}` : ""}`;
              emit({ ev: "clash", id, path, by: clash.by });
              return { hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "deny" as const, permissionDecisionReason: clashReason(path, who, now - clash.at) } };
            }
            claims.note(id, path, now);
            return {};
          },
        ],
      },
    ],
  };
}

/** Several sets of hooks as one: the hooks of an event run in the order given. */
function mergeHooks(...sets: Partial<Record<HookEvent, HookCallbackMatcher[]>>[]) {
  const out: Partial<Record<HookEvent, HookCallbackMatcher[]>> = {};
  for (const set of sets) for (const [ev, list] of Object.entries(set) as [HookEvent, HookCallbackMatcher[]][]) out[ev] = [...(out[ev] ?? []), ...list];
  return out;
}

function baselineHooks(id: string, dir: string): Partial<Record<HookEvent, HookCallbackMatcher[]>> {
  const seen = new Set<string>();
  mkdirSync(dir, { recursive: true });
  return {
    PreToolUse: [
      {
        matcher: "Edit|Write|MultiEdit|NotebookEdit",
        hooks: [
          async (input) => {
            const args = ((input as { tool_input?: unknown }).tool_input ?? {}) as Record<string, unknown>;
            const path = String(args.file_path ?? args.notebook_path ?? "");
            if (path && !seen.has(path)) {
              seen.add(path);
              let snapshot: string | null = null;
              try {
                if (statSync(path).isFile()) {
                  snapshot = join(dir, `${seen.size}${extname(path)}`);
                  copyFileSync(path, snapshot);
                }
              } catch {
                // Not there yet: the session is about to create it.
              }
              emit({ ev: "baseline", id, path, snapshot });
            }
            return {};
          },
        ],
      },
    ],
    // What each edit did to the file, as hunks with their line numbers: shown in the conversation.
    PostToolUse: [
      {
        matcher: "Edit|Write|MultiEdit",
        hooks: [
          async (input) => {
            const h = input as { tool_use_id?: string; tool_response?: { structuredPatch?: unknown; type?: string } };
            const hunks = h.tool_response?.structuredPatch;
            if (h.tool_use_id && Array.isArray(hunks)) emit({ ev: "patch", id, toolUseId: h.tool_use_id, hunks, created: h.tool_response?.type === "create" });
            return {};
          },
        ],
      },
    ],
  };
}

/**
 * Reviews run in a subagent: the conversation keeps to the work, the review's dozens of reads stay out
 * of it, and the reviewer comes to the code without the conversation's view of it. Asked for here
 * rather than left to each user's CLAUDE.md, so every agent yagura starts does it.
 */
const REVIEW_IN_SUBAGENT = `# Code review
When asked to review code (a pull request, a diff, a branch or files, including through the code-review skill or /code-review), don't review it in this conversation. Start a subagent with the Agent tool instead: give it the target (the PR's URL or number, the branch, or the files), the goal and anything the user asked to focus on, have it use the code-review skill if it is available, and tell it to report findings rather than edit files or post comments. When it reports, relay its findings, saying which you would act on. Review in this conversation only when the user asks for that.`;

/**
 * yagura links `#123` to the issue or pull request of the repository of the agent's folder, and
 * `owner/name#123` to that repository's: so a number of another repository is written with its name.
 */
const ISSUE_REFS = `# Issue and pull request numbers
Write an issue or pull request of the repository you are working in as #123. Write one of any other repository (one you looked at with --repo or in another folder, an upstream or a dependency) as owner/name#123, never as a bare #123: the conversation links #123 to the working repository's number.`;

function spawn(c: Extract<Command, { cmd: "spawn" }>) {
  const inbox = new Inbox();
  const pending = new Map<string, Pending>();
  started.set(c.id, c);
  const local = isLocal(chosen(c.model));
  const mode = modeFor(chosen(c.model), c.mode ?? "default");
  const q = query({
    prompt: inbox,
    options: {
      cwd: c.cwd,
      ...modelOptions(chosen(c.model)),
      resume: c.resume,
      permissionMode: mode,
      includePartialMessages: true,
      // One more answer after every turn: too slow on this machine's own models.
      promptSuggestions: !local,
      systemPrompt: { type: "preset", preset: "claude_code", append: `${REVIEW_IN_SUBAGENT}\n\n${ISSUE_REFS}` },
      // Questions come back as plain text; the TUI has no picker for them yet.
      disallowedTools: ["AskUserQuestion"],
      // Clicking and typing go through approval like any other tool: the page may be signed in somewhere.
      ...(c.preview
        ? { mcpServers: { yagura: previewServer(c.id, !!c.browser) }, allowedTools: ["mcp__yagura__preview", "mcp__yagura__whiteboard", "mcp__yagura__whiteboard_parts", ...(c.browser ? QUIET_BROWSER_TOOLS : [])] }
        : {}),
      // The clash check first: an edit it holds back has no snapshot taken for it.
      hooks: mergeHooks(quietHooks(c.id), claimHooks(c.id), c.baseline ? baselineHooks(c.id, c.baseline) : {}),
      canUseTool: (toolName, input, opts) =>
        new Promise<PermissionResult>((resolve) => {
          const reqId = `p${++reqSeq}`;
          // A plan approved "always" goes on accepting edits, as Claude Code's own choice does.
          const suggestions: PermissionUpdate[] | undefined =
            toolName === "ExitPlanMode" ? [{ type: "setMode", mode: "acceptEdits", destination: "session" }] : opts.suggestions;
          pending.set(reqId, { resolve, suggestions, input, mode: toolName === "ExitPlanMode" ? "acceptEdits" : undefined });
          opts.signal.addEventListener("abort", () => {
            pending.delete(reqId);
            emit({ ev: "permission_cancel", id: c.id, reqId });
          });
          // `toolUseId` names the call being asked about, so a host can tell which subagent made it.
          emit({
            ev: "permission",
            id: c.id,
            reqId,
            tool: toolName,
            input,
            reason: opts.decisionReason ?? null,
            toolUseId: opts.toolUseID ?? null,
            fromSub: !!opts.agentID,
            // What "always" would allow, in words; null when there is nothing to remember.
            always: describeAlways(suggestions),
          });
        }),
    },
  });
  sessions.set(c.id, { inbox, q, pending });
  /** Whether this is still the pane's session: one started over in its place has taken the pane. */
  const current = () => sessions.get(c.id)?.q === q;
  // A pane opens its session before anything is typed, so it is ready by the first message.
  // (A local session's list of models is of no use: the CLI fills it with Claude's.)
  q.initializationResult()
    .then((r) => current() && emit({ ev: "session_ready", id: c.id, models: local ? [] : r.models, commands: r.commands }))
    .catch((err) => current() && emit({ ev: "error", id: c.id, message: err instanceof Error ? err.message : String(err) }));
  if (c.prompt) {
    noteAsked(c.id, c.prompt);
    inbox.push(userMessage(c.prompt, c.images));
    emit({ ev: "status", id: c.id, state: "running" });
  }

  (async () => {
    try {
      let described = false;
      for await (const msg of q) {
        forward(c.id, msg);
        // Once the session is up, tell the TUI which slash commands and models it can offer.
        if (!described && msg.type === "system" && msg.subtype === "init") {
          described = true;
          q.supportedCommands()
            .then((list) => emit({ ev: "commands", id: c.id, list }))
            .catch(() => {});
          if (!local)
            q.supportedModels()
              .then((list) => emit({ ev: "models", id: c.id, list }))
              .catch(() => {});
        }
      }
      if (current()) emit({ ev: "closed", id: c.id });
    } catch (err) {
      if (current()) emit({ ev: "error", id: c.id, message: err instanceof Error ? err.message : String(err) });
    } finally {
      if (current()) {
        sessions.delete(c.id);
        started.delete(c.id);
        quiet.delete(c.id);
        claims.forget(c.id);
      }
    }
  })();
}

const PLACES: Record<string, string> = {
  session: "for this session",
  localSettings: "in this project (just you)",
  projectSettings: "in this project",
  userSettings: "in every project",
  cliArg: "for this session",
};

/** What a set of permission updates would allow, in a line: "Bash(npm install:*) in this project". */
export function describeAlways(updates: PermissionUpdate[] | undefined): string | null {
  if (!updates?.length) return null;
  const parts = updates.map((u) => {
    const where = PLACES[u.destination] ?? "";
    if (u.type === "addRules" || u.type === "replaceRules") {
      const rules = u.rules.map((r) => (r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName)).join(", ");
      return `${rules} ${where}`.trim();
    }
    if (u.type === "setMode") return u.mode === "acceptEdits" ? `accepting edits ${where}`.trim() : `${u.mode} mode ${where}`.trim();
    if (u.type === "addDirectories") return `access to ${u.directories.join(", ")} ${where}`.trim();
    return null;
  });
  const said = parts.filter(Boolean);
  return said.length ? said.join("; ") : null;
}

// Subscription usage comes from the CLI's own /usage, which runs locally (no model call).
// A dedicated, unsaved session asks for it now and then and on request.
let usageInbox: Inbox | null = null;
let usageQuery: Query | null = null;
let usageAskedAt = 0;
/** When /usage was last sent, and last answered: a session that stops answering is replaced. */
let usageSentAt = 0;
let usageAnsweredAt = 0;

function dropUsageSession() {
  usageQuery?.close();
  usageInbox = null;
  usageQuery = null;
}

function parseUsage(text: string) {
  const items = [];
  for (const line of text.split("\n")) {
    const m = line.match(/^(Current [^:]+):\s*(\d+(?:\.\d+)?)% used(?:\s*·\s*resets (.+))?$/);
    if (m) items.push({ label: m[1], pct: Number(m[2]), resets: m[3] ?? null });
  }
  return items;
}

let localSaid = "[]";

/** Says which local models there are, when that has changed since it was last said. */
async function refreshLocal() {
  const list = await localModels();
  const text = JSON.stringify(list);
  if (text === localSaid) return;
  localSaid = text;
  emit({ ev: "local_models", id: "", list });
}

function refreshUsage() {
  // Asks left unanswered for over two minutes: the session is stuck, so start another.
  if (usageInbox && usageSentAt - usageAnsweredAt > 120_000) dropUsageSession();
  if (!usageInbox) {
    const inbox = new Inbox();
    usageInbox = inbox;
    usageAnsweredAt = Date.now();
    const q = query({
      prompt: inbox,
      options: { cwd: homedir(), persistSession: false },
    });
    usageQuery = q;
    // Once the session ends, however it ends, the next ask starts another (unless one already has).
    const ended = () => {
      if (usageInbox === inbox) {
        usageInbox = null;
        usageQuery = null;
      }
    };
    (async () => {
      let described = false;
      for await (const msg of q) {
        // The same session tells every pane, before any of its own starts, what models and commands exist.
        if (!described && msg.type === "system" && msg.subtype === "init") {
          described = true;
          q.supportedModels().then((list) => emit({ ev: "models", id: "", list })).catch(() => {});
          q.supportedCommands().then((list) => emit({ ev: "commands", id: "", list })).catch(() => {});
        }
        // The CLI hands back local command output as a synthetic assistant message.
        let text = "";
        if (msg.type === "system" && msg.subtype === "local_command_output") text = msg.content;
        else if (msg.type === "assistant") {
          for (const b of msg.message.content) if (b.type === "text") text += b.text;
        }
        const items = parseUsage(text);
        if (items.length) {
          usageAnsweredAt = Date.now();
          emit({ ev: "usage", items });
        }
      }
    })()
      .catch(() => {})
      .finally(ended);
  }
  usageSentAt = Date.now();
  usageInbox.push(userMessage("/usage"));
}

// What an agent is working on, in a few words, for the sidebar: the request alone is often
// "do it" or "go on", which says nothing without the conversation before it. A small model
// in a session of its own, with no tools and none of the user's settings, names it once per
// request.
const SUMMARY_MODEL = process.env.YAGURA_SUMMARY_MODEL ?? "claude-haiku-5-5";
const SUMMARY_PROMPT =
  "You label the task a coding agent is working on right now, for a sidebar. Reply with the label only: " +
  "one short noun phrase in the language of the request (Japanese: about 8–16 characters, no 。, e.g. コマンド集約の実装), " +
  "naming the concrete work (the feature, file or problem), never the user's wording such as 'do it' or 'continue'.\n" +
  "What to go by, in this order: the agent's own reply to the request, which says what it is about to do; " +
  "then the request and any picture attached to it (a screenshot often carries the meaning of a short request); " +
  "the earlier context only to resolve what a request refers back to (対応して, つづき, yes) — it is about earlier work, so never label that work otherwise.";

// ── councils: one question, a few members with a stance each (council.ts) ──

/** Councils under way, by the pane that shows them: stopping one ends its members' sessions. */
const councils = new Map<string, AbortController>();
/** What a member may use: it reads to check what it says, and changes nothing. */
const COUNCIL_TOOLS = ["Read", "Grep", "Glob"];
/** Turns a member may take to read the project before it has to answer. */
const COUNCIL_TURNS = 14;

/** One member's answer to a prompt, in the form the schema asks for; null when it gave none. */
async function ask(stance: Stance, prompt: string, schema: Record<string, unknown>, c: Extract<Command, { cmd: "council" }>, stop: AbortController): Promise<unknown> {
  let answer: unknown = null;
  for await (const msg of query({
    prompt,
    options: {
      cwd: c.cwd,
      ...modelOptions(chosen(c.model)),
      systemPrompt: systemPrompt(stance),
      tools: COUNCIL_TOOLS,
      allowedTools: COUNCIL_TOOLS,
      maxTurns: COUNCIL_TURNS,
      persistSession: false,
      settingSources: [],
      outputFormat: { type: "json_schema", schema },
      abortController: stop,
    },
  })) {
    if (msg.type === "assistant") {
      // What it is reading, so the pane shows it is at work and on what.
      for (const b of msg.message.content) {
        // (Its answer is itself given through a tool, which is no reading.)
        if (b.type !== "tool_use" || !COUNCIL_TOOLS.includes(b.name)) continue;
        const input = b.input as Record<string, unknown>;
        emit({ ev: "council", id: c.id, at: "reading", member: stance.id, tool: b.name, what: String(input.file_path ?? input.pattern ?? "") });
      }
    }
    if (msg.type === "result" && msg.subtype === "success") answer = msg.structured_output ?? null;
  }
  return answer;
}

/**
 * Runs a council: every member answers alone, then each reads the others and answers again, then the votes
 * are counted. The pane hears of each step as a "council" event: start, thinking / said / failed per member
 * and round, and the verdict. A member that fails is left out of the rest.
 */
async function runCouncil(c: Extract<Command, { cmd: "council" }>) {
  councils.get(c.id)?.abort();
  const stop = new AbortController();
  councils.set(c.id, stop);
  const tell = (e: Record<string, unknown>) => !stop.signal.aborted && emit({ ev: "council", id: c.id, ...e });
  tell({ at: "start", question: c.question, members: STANCES.map(({ id, name, shape }) => ({ id, name, shape })) });
  /** One round: each member's answer, or null where it failed. */
  const round = <T>(at: "opening" | "rebuttal", members: Stance[], one: (s: Stance) => Promise<T | null>) =>
    Promise.all(
      members.map(async (s) => {
        tell({ at, member: s.id, state: "thinking" });
        try {
          const said = await one(s);
          if (said) tell({ at, member: s.id, state: "said", opinion: said });
          else tell({ at, member: s.id, state: "failed", message: "It gave no answer in the form asked for" });
          return [s, said] as const;
        } catch (err) {
          tell({ at, member: s.id, state: "failed", message: err instanceof Error ? err.message : String(err) });
          return [s, null] as const;
        }
      }),
    );
  try {
    const first = new Map<Stance, Opinion>();
    for (const [s, o] of await round("opening", STANCES, async (s) => readOpinion(await ask(s, openingPrompt(c.question), OPINION_SCHEMA, c, stop)))) if (o) first.set(s, o);
    if (stop.signal.aborted) return;
    const sat = [...first.keys()];
    const final: Record<string, Opinion> = {};
    // Alone, a member has nobody to answer: its first answer stands.
    if (sat.length < 2) for (const [s, o] of first) final[s.id] = o;
    else {
      const replies = await round("rebuttal", sat, async (s) => {
        const others = sat.filter((o) => o !== s).map((o) => ({ stance: o, opinion: first.get(o)! }));
        return readReply(await ask(s, rebuttalPrompt(c.question, s, first.get(s)!, others), REPLY_SCHEMA, c, stop), first.get(s)!, others.map((o) => o.stance.id));
      });
      // A member whose second answer failed keeps its first.
      for (const [s, r] of replies) final[s.id] = r ?? first.get(s)!;
    }
    if (stop.signal.aborted) return;
    tell({ at: "verdict", verdict: verdictOf(final), sat: sat.length });
  } finally {
    if (councils.get(c.id) === stop) councils.delete(c.id);
  }
}

async function summarize(c: Extract<Command, { cmd: "summarize" }>) {
  // What is said to a local model stays on this machine: the sidebar shows the request's first line instead.
  if (isLocal(chosen(started.get(c.id)?.model))) return;
  const parts = [`Request:\n${c.text}`];
  if (c.plan) parts.push(`The agent's reply to it (what it will do):\n${c.plan}`);
  if (c.context) parts.push(`Earlier context (the agent's previous reply, shortened; only for what the request refers back to):\n${c.context}`);
  let label = "";
  try {
    const message = userMessage(parts.join("\n\n"), c.images ?? []);
    for await (const msg of query({
      prompt: (async function* () {
        yield message;
      })(),
      options: { model: SUMMARY_MODEL, systemPrompt: SUMMARY_PROMPT, tools: [], maxTurns: 1, persistSession: false, settingSources: [], cwd: homedir() },
    })) {
      if (msg.type === "assistant") for (const b of msg.message.content) if (b.type === "text") label += b.text;
    }
  } catch {
    return;
  }
  label = label.trim().split("\n")[0].replace(/^["「『]|["」』。.]$/g, "").slice(0, 60);
  // `turn` says which request it names, so a late answer cannot rename a newer one.
  if (label) emit({ ev: "summary", id: c.id, text: label, turn: c.turn ?? null });
}

// ── web panes: a headless Chrome page streamed as JPEG frames ──────────────

const WEB_DIR = join(tmpdir(), "yagura-web");
mkdirSync(WEB_DIR, { recursive: true });

type WebPage = { ctx: BrowserContext; page: Page; cdp: CDPSession; size: { width: number; height: number }; scale: number };
const webs = new Map<string, WebPage>();
let browserP: Promise<Browser> | null = null;

function browser(scale: number) {
  // System Chrome, so nothing extra has to be downloaded. The scale factor is set on the
  // browser itself: screencast frames come at the real surface size, not the emulated one.
  browserP ??= chromium.launch({ channel: "chrome", headless: true, args: [`--force-device-scale-factor=${scale}`] });
  return browserP;
}

/** Milliseconds between frames taken from a page (about 30 per second). */
const FRAME_GAP = 33;

// Frames are pushed by Chrome when the page changes.
async function startScreencast(w: WebPage) {
  await w.cdp.send("Page.startScreencast", {
    format: "jpeg",
    quality: 80,
    maxWidth: Math.round(w.size.width * w.scale),
    maxHeight: Math.round(w.size.height * w.scale),
    everyNthFrame: 1,
  });
}

async function webOpen(c: Extract<Command, { cmd: "web_open" }>) {
  const b = await browser(c.scale);
  const size = { width: Math.max(200, c.width), height: Math.max(150, c.height) };
  const ctx = await b.newContext({ viewport: size, deviceScaleFactor: c.scale });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  const w: WebPage = { ctx, page, cdp, size, scale: c.scale };
  webs.set(c.id, w);
  // Chrome sends frames faster than is worth forwarding. The newest one is held and sent
  // when its turn comes, so the last frame of a burst always arrives.
  let sentAt = 0;
  let held: string | null = null;
  let timer: NodeJS.Timeout | null = null;
  const flush = () => {
    timer = null;
    if (held === null) return;
    emit({ ev: "web_frame", id: c.id, data: held });
    held = null;
    sentAt = Date.now();
  };
  cdp.on("Page.screencastFrame", (f) => {
    cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
    held = f.data;
    const wait = FRAME_GAP - (Date.now() - sentAt);
    if (wait <= 0) flush();
    else timer ??= setTimeout(flush, wait);
  });
  const report = () => page.title().then((title) => emit({ ev: "web_url", id: c.id, url: page.url(), title })).catch(() => {});
  page.on("framenavigated", (fr) => fr === page.mainFrame() && report());
  page.on("load", report);
  await startScreencast(w);
  await page.goto(c.url).catch((err) => emit({ ev: "web_error", id: c.id, message: String(err).split("\n")[0] }));
}

// Drawn into the page itself, so it shows on top of the picture in any terminal.
function drawSelection(r: WebRect | null) {
  const id = "__yagura_selection";
  let box = document.getElementById(id);
  if (!r) return box?.remove();
  if (!box) {
    box = document.createElement("div");
    box.id = id;
    Object.assign(box.style, {
      position: "fixed",
      zIndex: "2147483647",
      pointerEvents: "none",
      border: "2px dashed #f0a541",
      background: "rgba(240, 165, 65, 0.12)",
      borderRadius: "3px",
    });
    document.documentElement.appendChild(box);
  }
  Object.assign(box.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
}

// The elements a selection is about: the outermost ones mostly inside it, or else the
// smallest one that holds it. Runs in the page.
function describeSelection(r: WebRect) {
  const pathOf = (el: Element): string => {
    const parts: string[] = [];
    for (let e: Element | null = el; e && e !== document.body && parts.length < 4; e = e.parentElement) {
      if (e.id) {
        parts.unshift(`#${CSS.escape(e.id)}`);
        break;
      }
      let part = e.tagName.toLowerCase();
      const cls = [...e.classList].filter((c) => !/^[_-]|[0-9a-f]{6}/.test(c)).slice(0, 2);
      if (cls.length) part += cls.map((c) => `.${CSS.escape(c)}`).join("");
      const siblings = e.parentElement ? [...e.parentElement.children].filter((s) => s.tagName === e!.tagName) : [];
      if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(e) + 1})`;
      parts.unshift(part);
    }
    return parts.join(" > ") || el.tagName.toLowerCase();
  };
  const visible = (el: Element) => {
    const st = getComputedStyle(el);
    return st.display !== "none" && st.visibility !== "hidden";
  };
  const inside = [...document.body.querySelectorAll("*")].filter((el) => {
    if (el.id === "__yagura_selection" || !visible(el)) return false;
    const b = el.getBoundingClientRect();
    if (b.width < 2 || b.height < 2) return false;
    const ix = Math.max(0, Math.min(b.right, r.x + r.w) - Math.max(b.left, r.x));
    const iy = Math.max(0, Math.min(b.bottom, r.y + r.h) - Math.max(b.top, r.y));
    return ix * iy >= 0.6 * b.width * b.height;
  });
  const set = new Set(inside);
  let picked = inside.filter((el) => {
    for (let p = el.parentElement; p; p = p.parentElement) if (set.has(p)) return false;
    return true;
  });
  if (picked.length === 0) {
    // Nothing lies mostly inside: name what sits at the centre, and what holds the whole area.
    const center = document.elementFromPoint(r.x + r.w / 2, r.y + r.h / 2);
    let holder = center;
    while (holder && holder !== document.body) {
      const b = holder.getBoundingClientRect();
      if (b.left <= r.x && b.top <= r.y && b.right >= r.x + r.w && b.bottom >= r.y + r.h) break;
      holder = holder.parentElement;
    }
    picked = [center, holder].filter((e, i, a): e is Element => !!e && a.indexOf(e) === i);
  }
  return picked.slice(0, 8).map((el) => {
    const b = el.getBoundingClientRect();
    return {
      box: { x: b.left, y: b.top, w: b.width, h: b.height },
      selector: pathOf(el),
      tag: el.tagName.toLowerCase(),
      text: ((el as HTMLElement).innerText || "").replace(/\s+/g, " ").trim().slice(0, 120),
      html: el.outerHTML.replace(/\s+/g, " ").slice(0, 400),
    };
  });
}

async function webHandle(c: Command): Promise<boolean> {
  if (c.cmd === "web_open") {
    await webOpen(c);
    return true;
  }
  if (!c.cmd.startsWith("web_")) return false;
  const w = webs.get(c.id ?? "");
  if (!w) return true;
  switch (c.cmd) {
    case "web_resize":
      w.size = { width: Math.max(200, c.width), height: Math.max(150, c.height) };
      await w.page.setViewportSize(w.size);
      await w.cdp.send("Page.stopScreencast").catch(() => {});
      await startScreencast(w);
      break;
    case "web_nav":
      if (c.url) await w.page.goto(c.url).catch((err) => emit({ ev: "web_error", id: c.id, message: String(err).split("\n")[0] }));
      else if (c.action === "reload") await w.page.reload();
      else if (c.action === "back") await w.page.goBack();
      else if (c.action === "forward") await w.page.goForward();
      break;
    case "web_mouse":
      if (c.kind === "click") await w.page.mouse.click(c.x, c.y);
      else if (c.kind === "down") {
        await w.page.mouse.move(c.x, c.y);
        await w.page.mouse.down();
      } else if (c.kind === "up") await w.page.mouse.up();
      else if (c.kind === "move") await w.page.mouse.move(c.x, c.y);
      else if (c.kind === "wheel") {
        await w.page.mouse.move(c.x, c.y);
        await w.page.mouse.wheel(0, c.dy ?? 0);
      }
      break;
    case "web_key":
      if (c.text) await w.page.keyboard.type(c.text);
      else if (c.key) await w.page.keyboard.press(c.key);
      break;
    case "web_select":
      await w.page.evaluate(drawSelection, c.rect).catch(() => {});
      break;
    case "web_capture": {
      let r = c.rect;
      const elements = await w.page.evaluate(describeSelection, r).catch(() => []);
      // A click points at an element: show the whole element, not the one cell clicked.
      const pointed = elements[0]?.box;
      if (pointed && r.w * r.h < 40 * 40) {
        const pad = 8;
        const x = Math.max(0, pointed.x - pad);
        const y = Math.max(0, pointed.y - pad);
        r = {
          x,
          y,
          w: Math.min(w.size.width, pointed.x + pointed.w + pad) - x,
          h: Math.min(w.size.height, pointed.y + pointed.h + pad) - y,
        };
      }
      await w.page.evaluate(drawSelection, null).catch(() => {});
      const path = join(WEB_DIR, `${c.id}-pick-${Date.now()}.png`);
      const clip = { x: Math.max(0, r.x), y: Math.max(0, r.y), width: Math.max(1, r.w), height: Math.max(1, r.h) };
      await w.page.screenshot({ path, clip }).catch(() => {});
      emit({ ev: "web_capture", id: c.id, path, url: w.page.url(), rect: r, viewport: w.size, elements });
      break;
    }
    case "web_close":
      webs.delete(c.id);
      await w.ctx.close().catch(() => {});
      break;
  }
  return true;
}

async function handle(c: Command) {
  if (await webHandle(c)) return;
  if (c.cmd === "spawn") return spawn(c);
  if (c.cmd === "usage") return refreshUsage();
  if (c.cmd === "local_models") return refreshLocal();
  if (c.cmd === "summarize") return void summarize(c);
  if (c.cmd === "council") return void runCouncil(c).catch((err) => emit({ ev: "council", id: c.id, at: "error", message: err instanceof Error ? err.message : String(err) }));
  if (c.cmd === "council_stop") {
    councils.get(c.id)?.abort();
    councils.delete(c.id);
    return void emit({ ev: "council", id: c.id, at: "stopped" });
  }
  if (c.cmd === "browser_result") return browserCalls.get(c.reqId)?.(c);
  const s = sessions.get(c.id);
  if (!s) return emit({ ev: "error", id: c.id, message: "no such session" });
  switch (c.cmd) {
    case "send":
      quiet.get(c.id)?.said(Date.now());
      noteAsked(c.id, c.text);
      s.inbox.push(userMessage(c.text, c.images));
      emit({ ev: "status", id: c.id, state: "running" });
      return;
    case "permission": {
      const p = s.pending.get(c.reqId);
      if (!p) return;
      s.pending.delete(c.reqId);
      p.resolve(
        c.allow
          ? { behavior: "allow", updatedInput: p.input, updatedPermissions: c.always ? p.suggestions : undefined }
          : { behavior: "deny", message: c.message ?? "User denied this tool call." },
      );
      if (c.allow && c.always && p.mode) emit({ ev: "mode", id: c.id, mode: p.mode });
      return;
    }
    case "interrupt":
      await s.q.interrupt();
      return;
    case "mode": {
      const from = started.get(c.id)!;
      const mode = modeFor(chosen(from.model), c.mode);
      await s.q.setPermissionMode(mode);
      started.set(c.id, { ...from, mode });
      emit({ ev: "mode", id: c.id, mode });
      return;
    }
    case "model": {
      const from = started.get(c.id)!;
      if (!sameProvider(chosen(from.model), chosen(c.model))) {
        // Where a session sends its requests is fixed when it starts. Before anything is said it is started
        // over; a conversation stays where it is (the app offers a new tab instead).
        if (asked.has(c.id) || from.resume) return emit({ ev: "model", id: c.id, model: from.model ?? null });
        sessions.delete(c.id);
        s.inbox.close();
        s.q.close();
        spawn({ ...from, model: c.model });
        emit({ ev: "mode", id: c.id, mode: modeFor(chosen(c.model), from.mode ?? "default") });
        return emit({ ev: "model", id: c.id, model: c.model });
      }
      await s.q.setModel(bareModel(chosen(c.model)));
      started.set(c.id, { ...from, model: c.model });
      emit({ ev: "model", id: c.id, model: c.model });
      return;
    }
    case "close":
      s.inbox.close();
      s.q.close();
      return;
  }
}

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let c: Command;
  try {
    c = JSON.parse(line);
  } catch {
    return emit({ ev: "error", id: null, message: `bad command: ${line.slice(0, 80)}` });
  }
  handle(c).catch((err) => emit({ ev: "error", id: c.id, message: String(err) }));
});
rl.on("close", () => {
  for (const s of sessions.values()) s.q.close();
  usageQuery?.close();
  browserP?.then((b) => b.close()).catch(() => {});
  process.exit(0);
});
emit({ ev: "ready" });
refreshUsage();
void refreshLocal();
setInterval(refreshLocal, 60_000);
// Every minute: /usage runs locally (no model call), and the limits move in steps the server takes on its own.
setInterval(refreshUsage, 60_000);
