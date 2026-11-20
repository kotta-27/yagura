// Starts one agent session through the bridge and prints its events, shortened, until the
// turn ends: what the app would receive, without the app.
//
//   npm run probe -- "subagent を 2 本並列で起動して…"
//   npm run probe -- --model claude-sonnet-5-5 --cwd ../app "README を要約して"
//   npm run probe -- --raw "…"        events in full, one JSON per line
//   npm run probe -- --council --cwd .. "Should we …?"   a council on the question (6 sessions), until its verdict
//
// It runs in an empty temporary folder unless --cwd says otherwise. Uses the Claude account
// signed in on this machine (a real request: it counts against the usage limits).
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const opt = (name: string, fallback: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args.splice(i, 2)[1] : fallback;
};
const raw = args.includes("--raw") ? (args.splice(args.indexOf("--raw"), 1), true) : false;
const council = args.includes("--council") ? (args.splice(args.indexOf("--council"), 1), true) : false;
const model = opt("--model", "claude-haiku-5-5");
const cwd = resolve(opt("--cwd", mkdtempSync(join(tmpdir(), "yagura-probe-"))));
const limit = Number(opt("--timeout", "180")) * 1000;
const prompt = args.join(" ");
if (!prompt) {
  console.error('使い方: npm run probe -- [--model M] [--cwd DIR] [--raw] [--timeout 秒] "指示"');
  process.exit(2);
}

const main = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "main.ts");
const bridge = spawn(process.execPath, ["--no-warnings", main], { stdio: ["pipe", "pipe", "inherit"] });
const QUIET = new Set(["delta", "usage", "models", "commands", "rate_limit", "session_ready", "ready", "status"]);
const short = (v: unknown, n = 90) => {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > n ? s.slice(0, n) + "…" : s;
};
const ids = new Map<string, string>();
/** Tool-use ids made readable: t1, t2, … in the order they appear. */
const nick = (id: unknown) => (typeof id === "string" ? (ids.get(id) ?? (ids.set(id, `t${ids.size + 1}`), ids.get(id)!)) : id);

console.error(`model ${model} · cwd ${cwd}`);
bridge.stdin.write(JSON.stringify(council ? { cmd: "council", id: "probe", cwd, model, question: prompt } : { cmd: "spawn", id: "probe", cwd, model, prompt, mode: "bypassPermissions" }) + "\n");
const timer = setTimeout(() => (console.error("時間切れ"), bridge.kill(), process.exit(1)), limit);

createInterface({ input: bridge.stdout }).on("line", (line) => {
  let e: Record<string, any>;
  try {
    e = JSON.parse(line);
  } catch {
    return;
  }
  if (raw) console.log(line);
  else if (!QUIET.has(e.ev)) {
    const sub = e.sub ? `  ↳${nick(e.sub)}` : "";
    switch (e.ev) {
      case "tool_use":
        console.log(`tool_use  ${nick(e.toolUseId)} ${e.name} ${short(e.input)}${sub}`);
        break;
      case "tool_result":
        console.log(`result    ${nick(e.toolUseId)}${e.isError ? " ✗" : ""} ${short(e.text)}${sub}`);
        break;
      case "text":
      case "thinking":
        if (String(e.text ?? "").trim()) console.log(`${e.ev.padEnd(9)} ${short(e.text, 140)}${sub}`);
        break;
      case "task":
        console.log(`task      ${e.taskId} → ${nick(e.toolUseId)} ${e.kind ?? ""}${e.background ? " (background)" : ""}`);
        break;
      case "task_progress":
        console.log(`progress  ${e.taskId} tools ${e.tools} · ${e.tokens} tok · last ${e.last}`);
        break;
      case "task_update":
        console.log(`update    ${e.taskId} ${e.status ?? ""}${e.background != null ? ` background=${e.background}` : ""}`);
        break;
      case "task_done":
        console.log(`done      ${e.taskId} ${e.status} ${short(e.summary)}`);
        break;
      default: {
        const { ev, id, ...rest } = e;
        // A council's answers are what is being looked at: in full.
        console.log(`${String(ev).padEnd(9)} ${ev === "council" && rest.state === "said" ? JSON.stringify(rest) : short(rest, 160)}`);
      }
    }
  }
  if (e.ev === "council" && (e.at === "verdict" || e.at === "error")) {
    clearTimeout(timer);
    setTimeout(() => (bridge.kill(), process.exit(e.at === "verdict" ? 0 : 1)), 300);
  }
  if (e.ev === "result" || (e.ev === "error" && e.id === "probe")) {
    clearTimeout(timer);
    bridge.stdin.write(JSON.stringify({ cmd: "close", id: "probe" }) + "\n");
    setTimeout(() => (bridge.kill(), process.exit(e.ev === "result" && e.ok ? 0 : 1)), 300);
  }
});
