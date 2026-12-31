# yagura

A workspace for coding agents. Spaces on the left divide your work; each space holds tabs, and tabs can be split.
What a pane can show:

| Kind | What it is |
|---|---|
| `agent` | Claude (Agent SDK). Images shown alongside, approvals with diffs, slash commands such as `/model` |
| `shell` | A plain terminal (run `claude` here for the real Claude Code) |
| `web` | A page preview (headless Chrome, up to 30 fps as it changes). Select an area to give the agent instructions about it |

A server stays running, so closing the window (or detaching with `⌃Q d`) leaves everything running; `yagura` brings you back.
The sidebar shows your Claude Code usage limits. The 5-hour limit is shown large, with the share used and the time left until it resets
(a ring and the time left when the sidebar is folded); the weekly limits are shown small. They turn yellow at 60% and red at 85%.
kitty images that programs in a shell print (terminal-browser, icat, …) are relayed to the outer terminal.

## Requirements

- macOS (the app and the terminal version are only tried there)
- Node 22.18 or later (the bridge's TypeScript runs as is)
- Claude Code installed and signed in (`claude` once in a terminal): agents use that account and its usage limits
- Rust (cargo) only for the terminal version

## Quick start (desktop app)

```sh
cd bridge && npm install
cd ../app && npm install
npm run dist                                    # builds app/dist/mac-arm64/yagura.app
ln -s "$PWD/bin/yagura-app" ~/.local/bin/       # then, in any folder:
yagura-app                                      # opens a space for that folder
```

Or run it from the source without building the .app: `npm run build && npm start` in `app/`.
If an agent pane says the bridge couldn't load a package, run `npm install` in `bridge/` and restart yagura.

## Layout

```
bridge/  Node + @anthropic-ai/claude-agent-sdk. Talks to the server in JSON lines
tui/     Rust. yagura server (PTY, vt100, drawn with ratatui) and yagura (the client)
app/     Electron + Vue. The desktop app, with the same structure (space › tab › split). Shares the bridge
playground/  A small Vue app (Vite, vue-router) to try the agents' browser tools on: `npm install && npm run dev`, then preview localhost:5390
```

## Running

```sh
cd bridge && npm install
cd ../tui && cargo build --release
./target/release/yagura          # starts the server if needed and connects
./target/release/yagura kill     # stops the server and everything in it
```

| Environment variable | Use |
|---|---|
| `YAGURA_SOCKET` | Socket path (default `~/.yagura/yagura.sock`; at most 104 bytes) |
| `YAGURA_MODEL` | Default model for agents (e.g. `claude-haiku-5-5`) |
| `OLLAMA_HOST` | Where Ollama listens, for [local models](#local-models-ollama) (default `127.0.0.1:11434`) |
| `YAGURA_PICKER=halfblocks` | Skips asking the terminal which image protocol it supports |
| `YAGURA_BRIDGE` | Path to the bridge script (default: the one in this repo) |
| `YAGURA_SUMMARY_MODEL` | Model that names each agent's task in the sidebar (default `claude-haiku-5-5`) |

Logs: `~/.yagura/server.log`, `~/.yagura/bridge.log`.
Spaces with a worktree are created at `~/.yagura/worktrees/<repo>/<name>` (branch `yagura/<name>`).

## Desktop app (Electron)

Opens the same workspace in a window. Terminals use xterm.js + node-pty, previews use `<webview>` (real Chromium),
and agents use the same bridge as the TUI. The main process holds conversations and terminal output, so closing the
window or reloading it picks up where you were.

Agent conversations survive quitting the app (`~/.yagura/transcripts/`). The next launch shows the last conversation
as it was, and sending a message resumes the same Claude Code session (nothing starts until you send).
Closing a pane deletes its conversation record. Terminal contents are lost on quit.

```sh
cd bridge && npm install
cd ../app && npm install
npm run build && npm start     # for development: npm run dev (renderer on localhost:5350)
```

Link the launcher onto your PATH (`ln -s "$PWD/app/bin/yagura-app" ~/.local/bin/`, from the repository root), and
typing `yagura-app` in a folder opens a space for it (if the app is running, the space is added to the open window).
Started from Claude Code's shell (an agent running `yagura-app`), yagura takes the time zone from your login shell rather
than the `TZ=UTC` that shell has, so times such as the usage limit's reset stay in your own zone.

`npm run dist` (in `app/`) builds `app/dist/mac-arm64/yagura.app`, which carries the bridge with it and needs no Node
installed. Once it is there, `yagura-app` opens it, so the Dock and `⌘Tab` show yagura rather than Electron. It runs
what it was built from: after changing the source, run `npm run dist` again and restart it. It is not signed, so it is
for the machine that built it.

Run from the repository (no `yagura.app` built), changes to the renderer (`src/renderer`) don't need a restart. The
main process holds the agents and terminals, so building and pressing `⌘R` (View → Reload) loads the new UI without
stopping anything.
Started with `yagura-app --dev`, Vite serves the UI and changes show as soon as you save (no build, no `⌘R`).
Only changes to the main process, the preload script or the bridge need the app restarted.

| Key | Action |
|---|---|
| `⌘T` / `⇧⌘A` / `⇧⌘T` | New tab (choose the kind) / agent / terminal |
| `⌘D` / `⇧⌘D` | Split right / split down |
| `⌥⌘←↑↓→` | Move between panes |
| `⇧⌥⌘←↑↓→` | Move the pane in that direction (swaps with its neighbor, or goes to that edge of the tab if there is none) |
| `⌃⌘←↑↓→` / `⌃⌘=` | Resize the pane (moves the nearest divider that way) / even out the panes. Double-click a divider for half and half |
| `⇧⌘↩` | Maximize the pane |
| `⌘1`–`⌘8` / `⌘9` / `⇧⌘[` `⇧⌘]` | Go to a tab / the last tab / previous, next tab |
| `⌃⇧⌘[` `⌃⇧⌘]` | Move the tab left / right (or drag it in the tab bar) |
| `⌃⌘1`–`⌃⌘9` / `⌃⌘[` `⌃⌘]` | Go to a space / previous, next space |
| `⇧⌘P` | Show the tab's preview (opens one beside the pane if there is none) |
| `⌘R` / `⌘[` `⌘]` / `⌘L` | Preview: reload / back, forward / address field (yagura itself reloads with `⌥⇧⌘R`) |
| `⇧⌘S` | Select an area in the preview (on release, the image is attached to the agent's input) |
| `⇧⌘M` | Cycle the preview's screen size (fit → phone → tablet → PC …) |
| `⇧⌘G` | Open Changes (the diff) on the right: as a tab of the preview when the tab has one |
| `⌘K` | Find panes, spaces and actions by name (agents by what you last asked them; ones needing you first) |
| `⌘J` | Go to the next agent that needs you (waiting for approval, then done and unseen) |
| `⌘B` | Fold / unfold the sidebar (folded, it becomes a strip of space initials, status marks and the usage ring) |
| `⌘+` / `⌘-` / `⌘0` | Zoom the whole window in / out / back to 100%. The level is kept for next time (`~/.yagura/app-window.json`) |
| `⌘W` / `⇧⌘N` / `⌘,` / `⌘/` | Close pane / new space / settings / keyboard shortcuts |

### Rearranging panes

In a tab with two or more panes, drag a pane's header onto another pane. Dropped near an edge, it goes on that side
(left, right, above, below); dropped in the middle, the two panes swap places. The target is highlighted before you
drop (`Esc` cancels).
With the keyboard, `⇧⌥⌘` + an arrow swaps the pane with its neighbor in that direction; with no neighbor there, the pane
moves to that edge of the tab, spanning its full width (or height).

The `⇄` button in the header switches what the pane shows — agent, terminal, preview or Changes — in the same place
(e.g. show Changes where the preview was). The old pane closes; an agent with a conversation or a terminal asks first.
"Move to new tab" in the same menu gives the pane a tab of its own.
`⌘K` has "Switch this pane to …", "Move pane left/right/up/down" and "Move pane to new tab" too.

### Renaming tabs

Double-click a tab to name it (`Enter` or clicking elsewhere confirms, `Esc` cancels).
Clearing the name goes back to the focused pane's name. Also in `⌘K` ("Rename current tab"). Names survive restarts.

### Renaming and deleting spaces

Hovering a space in the sidebar shows Rename and Delete buttons at its top right; double-clicking also renames
(`Enter` confirms, `Esc` cancels; an empty name keeps the old one). Also in `⌘K` ("Rename current space", "Delete current space…").
Deleting closes all its tabs: agent conversations are lost and terminals exit (you're asked first if there's anything in it).
The folder's files, and a worktree's folder and branch, are left alone. The last space can't be deleted.

### Tabs in a preview

A preview can hold several pages as tabs: `+` at the right end of its bar opens a new tab beside the current one.
With two or more, a row of tabs shows above the bar; click one to bring it forward, and `×` (or a middle click) closes it.
Pages behind stay loaded, so one comes back as it was left. The tabs are remembered with the layout.
The screen size is the pane's, shared by its tabs. Agents' browser tools, `⌘R`, `⌘[` `⌘]` and `⌘L` act on the tab in front,
and a page an agent shows opens in that tab.

### Preview screen sizes (responsive)

A preview can lay out a page at a different screen width than the pane's. The button right of the URL field chooses
phone 390×844 / tablet 768×1024 / PC 1280 / PC wide 1440 / Full HD 1920 / a custom width; the page is laid out at that
width and scaled down to fit the pane (the button shows the scale).
Clicking and area selection keep working, and the screen width is included in what the agent receives. The size is remembered per pane.
Asking the agent to "preview it at desktop size" opens it at that width.
Phone and tablet sizes are just windows of that width: touch input and mobile user agents are not emulated.

### Pointing at something in the preview

`⇧⌘S` (or "Select area" in the preview's bar) lets you point at what you see: hover and click takes one element, dragging
takes an area. A picture of it is attached to the agent's input together with where it is in the page, the elements in
it (a selector and the text of each) and the HTML of the first, so "make this smaller" needs no describing.

When the page says which component drew an element, the note also says where it is written:
`#send — "Send" → src/components/AppButton.vue:6 (AppButton, in ChatBox < AskView < App)`. A Vue app served for
development says so (a build for release does not); a mark a development tool leaves on elements
(`data-v-inspector="file:line:col"`) is read as it is. The file is looked for in the space's folder only: one the page
names by another path (a dev server in a container names its own) is found by how the path ends. The line is the place in
that file where the element's tag, id, classes and text agree best, and is left out when nothing tells the places apart.

### Agents using the preview

An agent can use the page in the preview of its tab: read it (the elements it can act on, numbered, and the text),
take a screenshot, click, type into fields (one key at a time, so pages that check each key see it typed; or choose in a `<select>`),
press keys, scroll, and wait until some text shows or goes away (an answer streaming in, a spinner) instead of looking again and again. Ask it to "click Sign up
in the preview and check the form", say. An arrow in the accent colour shows the agent's pointer: it glides to what it clicks
(or to the field it types into), presses, and the click lands as it arrives; it fades after a few seconds idle. Clicks and keys are made inside the page, so they never touch the window's own focus:
what you are typing in the agent's input stays yours, even while the agent types into the page. (The page sees them as
script-made events with a user gesture; a page that only accepts trusted events won't react.)
It can also go through several pages at once (`browser_visit`, given route paths such as `/sign-in` or URLs) and report,
for each, where it landed, the console errors and warnings it logged, the start of its text and a picture. In a Vue app the
paths go through the app's own router, so hash routing and a base path need no thought and an unknown route is pointed out;
elsewhere a path is put on the shown URL (after `#/` when the app routes in the fragment). Together with
[vue-component-graph](https://github.com/kotta-27/vue-component-graph)'s `impact`, which lists the pages a change reaches,
an agent can check exactly those pages after a change.
To judge whether something moved smoothly, an agent records it (`browser_record_start`, then what should move, then
`browser_record_stop`). The report says whether frames came evenly (and when they hitched), which CSS animations and
transitions ran, whether the watched element animated (changed frame after frame) or jumped (changed at once), how evenly
text arrived (stalls in a streamed reply), long tasks and layout shift, with a filmstrip of the screen. Every picture is
also saved with a player (`~/.yagura/recordings/<time>/player.html`; the newest 20 are kept): play it back at 0.25× to 2×,
step picture by picture, and click a mark on the timeline (a hitch, a stall, an animation, a jump) to go to that moment.
The agent can open it in the preview, or open it in any browser yourself. If no frames were
drawn while recording (a page held back in the background, say), the report says so rather than calling it smooth.
Reading, screenshots, scrolling, waiting, visiting and recording need no approval; clicking, typing and keys are asked about like any other tool
(the page may be signed in somewhere), unless the permission mode or "always allow" says otherwise.
With no preview in its tab the agent is told to open one first. Pages inside iframes can't be acted on yet. App only (not the TUI).

### Whiteboards

Ask an agent to explain something on a board ("draw the sign-in flow on a whiteboard", "show me a mock-up of this screen")
and it draws one in the preview beside the conversation, like an artifact: cards (sticky notes) of HTML — notes, tables,
code, inline SVG diagrams, mock-ups of screens — with arrows between them. Drag the background to move around, `⌘`+scroll
(or `+` / `−`) to zoom, `F` to fit, and drag a card by its title to rearrange it. When the agent draws the same board again
(an update), the cards you moved stay where you put them; "Rearrange" puts them back. Cards are built from ready-made parts, so boards look alike whoever draws them: notes and callouts, tables, big numbers and bars,
charts (lines, columns, a whole split into its parts, sparklines, heat maps — each written as a table), sequence diagrams,
layers, trees, timelines and schedules, choices with pros and cons and 2×2 grids, and screen mock-ups with their controls
(ask "show me the whiteboard parts" to see them all on a board).
A board is laid out to suit what it holds, not always as cards and arrows: a flow along its arrows (the default); a note
read top to bottom (`doc`); columns under headings for options, categories or a kanban (`groups`); swimlanes for who does
what (`lanes`); tiles of one size for a cheat sheet (`grid`); a mind map round a central card (`mindmap`); and events
along a time axis (`timeline`). Lanes, mind maps and timelines turn to run downwards when the pane is too narrow for them
across; a note keeps to the pane's width and is read at full size, its wider diagrams drawn smaller in their cards. "Theme" on the board switches its look, for every board: Note (sticky notes on paper), Ink (dark panels, like yagura itself)
or Draft (a drafting sheet). Boards are files
(`~/.yagura/boards/<pane>/<name>.html`), so they open in any browser too. The tool needs no approval.
Right after drawing, yagura measures the board as the preview shows it and tells the agent what shows badly — cards on
cards, arrow labels that cannot be read, arrows behind cards, text squeezed a character or two to a line, content cut off
at a card's edge — so the agent can draw it again before you have to point it out.

### Previewing claude.ai pages (Claude Design and others)

The preview is ordinary Chromium, so `https://claude.ai/artifact/…` opens as is.
Sign in to claude.ai inside the pane once (it is remembered).
When an agent mentions an artifact URL in an answer or tool result, that becomes its preview target (`⇧⌘P`),
and clicking such a link in the conversation opens it in the preview beside it. `localhost` links work the same; `⌘`-click opens a link in your browser.
"Open in new tab" links inside a page open in the same pane; popups with a size (sign-in windows and the like) open in a separate window.

### Issue and pull request numbers

`#123` in what an agent writes becomes a link. Hovering it (or focusing it with the keyboard) shows a card: open, draft,
merged or closed, the repository and number, the title, the author and when it was last updated. Clicking it opens it
on GitHub. The number is looked up in the repository of the agent's folder (the default `gh repo set-default` chose,
else the `upstream` remote, else `origin`) with the [GitHub CLI](https://cli.github.com), which must be installed and
signed in (`gh auth login`); an ssh alias in the remote (`git@github-work:…`) is followed to its host. A number of
another repository is written as GitHub writes it, `owner/name#123`, and is looked up there (on the host of the agent's
folder, else github.com); agents yagura starts are told to write it so. Only github.com
and hosts gh is signed in to are asked, and only a page on that host is opened. Numbers inside code, inside a link's text,
or stuck to letters or in a path or query (`abc#1`, `page/#2`, `?x=#3`, `#1a2b3c`) are left alone.

### Local models (Ollama)

While [Ollama](https://ollama.com) is running, the models installed in it appear in the model menu (`/model`) under "Local (Ollama)",
and in Settings → Agent model. Only models that can use tools are listed; an agent can do nothing without them.
An agent on a local model sends its requests to Ollama instead of Claude, and costs nothing.

- A conversation stays where it began: once something is said, switching between Claude and a local model takes a new tab.
  Between local models it can be switched any time
- The Auto permission mode needs Claude, so a local model asks first instead
- The sidebar shows the request's first line instead of a made-up task name, so what you wrote is not sent to Claude
- Agents start with a long prompt, so give the model a context of 64k tokens or more (Ollama's settings, or `OLLAMA_CONTEXT_LENGTH`),
  and expect the first reply to take a while
- Anthropic does not support running Claude Code on other models: an update of the Agent SDK may break this

### What agents are doing, in the sidebar

Under each space, every agent at work gets a row saying what the task is and what it's doing now (click it to go to the agent).

- The task name is made by a small model each time you send a request: a few words, in the request's language.
  Attached images go along, and once the agent's first reply arrives (restating what it will do), the name is made again from it.
  Requests like "go ahead" are resolved from the previous reply. Until the name arrives, the request's first line is shown
- The current step is "2/3 Doing X" when the agent keeps a to-do list, otherwise the running tool, or what's waiting for approval
- Subagents are listed indented under their agent. Agents that finished while you weren't looking show "Done (unseen)"

### Notifications

When an agent finishes or needs approval while you're in another app, a macOS notification appears (click it to go to the pane).
The Dock badge counts agents that need you. An agent that finished in a tab you weren't looking at gets a "done" mark on the tab and in the sidebar,
which clears when you look at the pane. Notifications can be turned off in Settings.

A sound plays when an agent finishes. Replies shorter than 10 seconds in the pane you're looking at stay silent.
Settings → Sound picks it: Off, one of yagura's own tones (Bell, Chime, Drop, Soft — each rises when done and falls when stopped or failed),
or a macOS sound (those in `/System/Library/Sounds` and your own in `~/Library/Sounds`; Basso plays when work failed). Picking one plays it.

### Themes

Settings → Theme shows each theme as a small picture of the window and switches the colours at once (the arrow keys walk them):
Night (default), Mono, Phosphor, Indigo, Cobalt, Dusk, Tide, Slate, Moss, Ember, Sakura, and the light Paper, Sand, Snow and Mint.
The terminal follows, and so does the terminal version: it reads the same setting and paints its own ground in the theme
(Settings → Theme there too, `←` `→` to switch). Themes live in `app/src/shared/themes.json`, shared by both;
to add one, append an entry with every colour of the palette (the TUI picks it up on its next build).

### Fonts

Settings → Interface font and Code and terminal font choose from the fonts installed on the Mac (the second lists only
monospaced ones); each name in the list is shown in its own font, and picking one applies it at once, terminals included.
Beside the open list, a sample is drawn in the font under the pointer (or reached with the arrow keys): interface text and
Japanese for the interface font; code that tells `0O` `1lI` apart, a command and Japanese for the other. Looking chooses nothing.
Japanese a chosen font lacks is drawn in Zen Kaku Gothic New, as by default. "Default" goes back to JetBrains Mono.
App only: the terminal version is drawn in its terminal's font.

### The agent input

`!` at the start makes the input a shell command (`!git status`): the `!` becomes the input's mark, the box turns the
warning colour, and `Enter` runs it in the agent's folder instead of sending it to Claude (`Backspace` in the empty input
goes back to a message). Its output shows in the conversation as it comes (`Esc` stops it, and what it started), and is kept
with the conversation. What it printed (its last 4,000 characters) goes along with your next message, so Claude knows
what you saw, as in Claude Code.

`@` completes file names from the pane's folder (`Tab` / `Enter` inserts, `Esc` closes).
With git it uses `git ls-files` (untracked files included, ignored ones excluded); without git it walks the folder.

### While an agent works

The line under a working agent says what it is doing: the tool running, or between tools the one it ran last
("Thinking… after Bash npm test"), with the time, the number of tool calls, and — once it has gone 30 seconds without a
word to you — how long it has been quiet. An agent that works 40 seconds and three tool calls without writing to you is
reminded, with its next tool result, to say in a line or two what it has found and what it will do next (or a choice it
is making), so you can stop it early. `YAGURA_NUDGE_SECONDS` changes the 40 seconds; 0 turns the reminder off.

### Tool calls, folded

Two or more tool calls in a row (reading, searching, commands, web, …) fold into one line such as "Read 2 files, searched for 1 pattern, ran 2 shell commands",
worded as Claude Code words it. Click it to see the calls. While running it shows a spinner and the current tool; failures show a count
(the mark is ✓ if the last call succeeded). Images returned by tools show as thumbnails even when folded.
Edits (Edit / Write) and subagents are not folded; they keep a row each. Runs inside a subagent fold the same way.

### Subagents

Each subagent an agent starts gets one row: its type, task, tool count, tokens and elapsed time, with a line below it
that shows what it's doing now (and the start of its report once done). Rows don't mix however many run in parallel.
Click a row to see the prompt it was given, its tool calls and its report (markdown). Subagents started by a subagent nest inside it.
Asked for a code review (a pull request, a diff, `/code-review`), an agent hands it to a subagent and relays the findings,
saying which it would act on, so the review's reading stays out of the conversation. Say so to have it review in the conversation instead.

| Mark | Meaning |
|---|---|
| `Needs approval` | One of the subagent's tools is waiting for approval. The approval box says which subagent it came from |
| `Background` | The conversation has moved on while the subagent keeps running. The count of running subagents shows under the input |
| `■ Stopped` | It stopped before finishing (including when the app quit) |

Running subagents are also listed in the sidebar under their space (task, elapsed time, what it's doing now; the color changes when waiting for approval).
You can follow them from another tab or space; clicking a row goes to the agent's pane. Finished subagents drop off the list.

### Status from a repository's tools

yagura does not decide what a repository's work has to pass; the repository does, with its own hooks, checks and reviews.
yagura shows where a working folder stands in them and whether it waits for you, by reading what those tools write.

A tool writes one small JSON file per thing it reports to `.yagura/status/<id>.json` in the working folder (a worktree has
its own; add `.yagura/` to your global gitignore):

```json
{ "version": 1, "label": "Self-review", "state": "passed", "detail": "2 rounds",
  "needs": "Confirm: is the retry limit right?", "head": "<commit it is about>", "open": "tmp/review.md" }
```

| Field | |
|---|---|
| `version`, `label`, `state` | Required. `version` is `1`. `state` is `running`, `waiting` (for you), `passed`, `failed` or `idle` |
| `detail` | A few words more: `2 rounds`, `1 failed` |
| `needs` | What you are asked to do or decide. With it the item counts as waiting for you, whatever its state |
| `progress` | `{ "done": 12, "total": 49 }`, drawn as a bar while `running` |
| `pid` | The process doing a `running` thing: gone without a final state, the item is no longer shown |
| `head` | The commit a result is about: once the folder is on another commit it is shown as out of date and asks for nothing |
| `until` | A time (ms since the epoch) after which it is not shown: for results that only matter for a while |
| `open` | A file (from the working folder) or URL that says more: clicking the item opens it in the pane beside the conversation |

Where it shows: the status bar lists the items of the focused pane's folder (a pane in a subfolder shows the nearest
folder above it that has `.yagura/status`), what waits for you first; the sidebar marks each space that has something
waiting for you (`Needs you 2`), so with many spaces open you see where to go. A folder that writes nothing takes no part
and shows nothing. A file that does not follow the contract is shown as `<id>: unreadable` with the reason, so whoever
wrote it finds out. Write the file whole (write a temporary file, then rename it).

yagura only reads these files. An item that asks something of you has a `Reply` button beside it: it quotes what is asked
into the input of the folder's agent and goes there, so you answer the agent, which runs the repository's tools and has
them record the answer. Nothing is written back to `.yagura/status/` by yagura.

yagura's own checks use it: `npm run check` writes `.yagura/status/check.json` (`Check 12/49 · 1 failed`).

### Team pane (who is doing what)

> Frozen: Team and Council are kept but offered in no menu unless `config.json` has `"labs": ["team", "council"]`.
> They were built before it was settled that yagura shows what a repository's own tools do rather than adding
> agent mechanisms of its own, and that what is shown beside a conversation goes into one pane. They go if they stay unused.

A Team pane (with `labs`: `⌘T` then `m`, or `⇄` on any pane) shows the space's agents as figures in a small town of bricks, seen from
above at an angle. Each folder is a plot with a house: its sign names the folder and its window is lit while someone works
there. The files agents edited are bricks stacked beside the house, the latest on top, in the colour of the agent that
edited them, and red (`clash`) when more than one agent edited the file within 30 minutes. Each agent stands on the plot of
the file it touched last and walks over when it moves on. Above it: its name and what it is doing; beside its head `!` when
it needs your approval, `✓` when it finished unseen, `z` when resting. The list beside (or under) the town has the same per
agent: state, elapsed time, files edited. Clicking a figure, its name or a row goes to that agent.

Agents are also kept from overwriting each other: before an agent edits a file that another agent of the same yagura edited
within the last 10 minutes, the edit is held back once and the agent is told who edited it and when, to read the file again
and, if both need the same part, to ask that agent (`SendMessage`) or you. Its next edit of that file goes through.

### Council pane (a question, three stances)

A Council pane (with `labs`: `⌘T` then `c`, or `⇄` on any pane) puts one question to three members that each look at it from a stance of
their own: **Cautious** (what could break, what it costs later), **Bold** (what acting now is worth, the smallest version that
helps) and **User's side** (how it looks to the people who use it). Ask something that can be answered for or against —
"Should we ship the Team pane as it is?", "Is it right to keep this in the bridge?" — and press `Enter`.

Each member reads the project (it can read and search, and change nothing) and answers alone, without seeing the others;
then each reads the others' answers and answers again, rebutting what does not hold or changing its vote. The votes are then
counted: for, against, or for on a condition. A vote counts only if one of its reasons names something that can be checked
(a file and line, a quoted fact); the others are shown as "Not counted". You decide: the council shows where the stances
agree, where they stay apart, and what each rests on.

On the floor each member is a flat shape of its own — Cautious round, Bold spiky, User's side wavy — that stirs while it
thinks (with what it is reading under its name), says how it votes, and reaches an arm out to the member it rebuts. The count
is at the middle; under the floor is a card per member with its claim, its reasons and their evidence, its rebuttals, and its
vote before and after when it changed. A council is six sessions (three members, two rounds) in the space's folder, with the
model new agents use; `Stop` ends one under way. What was said stays with the pane.

### Changes pane (reviewing diffs)

Reads the diff file by file and hunk by hunk in one stream: side by side when there's room, unified when narrow (`s` toggles).
It follows file changes within a few seconds. Code is coloured by [Shiki](https://shiki.style) in the theme's own colours
(TypeScript, JavaScript, Vue, Ruby, ERB, Python, Go, Rust, Clojure, CSS, YAML, Markdown and more; files too large to show unfolded stay plain).
Between hunks a bar says how many unchanged lines are left out, and a wrapped line's rest hangs deeper than its indent.

`⇧⌘G` (or Changes in the status bar) opens it on the right without changing the layout when the tab has a preview: it becomes
a tab beside the preview's pages. The page behind stays the one agents, `⇧⌘P` and Select area act on; a page tab, or an agent
showing a page, brings the page back. With no preview, it opens split off to the right of the focused pane.

| View | What it shows |
|---|---|
| Uncommitted | Changes since `HEAD`, plus new files (up to 120 files / 400 KB) |
| Last commit | What the last commit changed |
| Pull request | What a pull request from this branch would show: its commits since it left the remote's default branch (`origin/HEAD`, else `origin/main` or `origin/master`), as last fetched. Uncommitted changes are not included |
| Agent edits | Files the space's agents changed with Edit / Write, against copies taken before their first edit. Works without git (changes made through Bash aren't caught; the copies last until the agent's pane closes) |

Hover a line and press `+` (or `c`) to comment; "Send to agent" (`⌘Enter`) attaches all comments to the input of the agent in the same tab.
`j` `k` move between hunks, `[` `]` between files, `r` refreshes.

Settings (`~/.yagura/config.json`) are shared with the TUI. The app's layout is kept in `~/.yagura/app-workspace.json`.
`YAGURA_STATE_DIR` changes where state is kept, and `YAGURA_CWD` the folder opened first.
Colors and corner radii are collected in `:root` in `app/src/renderer/src/style.css`.

## Keys (TUI)

Press them after the command key (`⌃Q` by default). `⌃Q ?` lists them.
The command key can be changed in the settings screen (`⌃Q ,`) by pressing the key you want (a key with Ctrl / Option, or a function key).
Pressing the command key twice sends the key itself to the program inside.

The "+ tab", "+ space" and key-list buttons, the web pane's "select an area", "URL" and "reload" buttons, and "show on the right"
when a URL appears in a shell also work with a click.

| Key | Action |
|---|---|
| `t` / `\|` / `-` | New tab / split right / split down (choose agent, shell, web or changes) |
| `h j k l` / `H J K L` | Move between panes / resize |
| `1-9` `n` `p` | Switch tabs |
| `S` `(` `)` | New space / previous / next space |
| `x` `X` `z` | Close pane / close space / maximize |
| `f` `[` `]` | Show the agent's image full screen / previous / next |
| `[` | In a shell: copy mode (below) |
| `o` | Open a preview in a web pane on the right: in a shell, the `http://localhost:…` it printed; in an agent, the HTML file it made or the server it started. Reloads when the agent rewrites it |
| `v` | Select an area in a web pane (drag / click). On release the image is attached to the agent's input, where you write and send the message |
| `g` `r` | Web pane URL input / reload |
| `b` | Fold the sidebar to a rail (spaces, and the 5-hour limit with its time left) / open it. Windows under 100 columns start folded |
| `,` | Settings (command key, default for new tabs, agent model and permission mode, theme) |
| `←↑↓→` | Move the pane (swaps with its neighbor, or goes to that edge of the tab) |
| `c` / `T` | Change what the pane shows, in place / move the pane to a new tab |
| `e` / `E` | Rename the tab / the space |
| `d` `q` | Detach / quit |

In an agent pane: `Enter` sends, `⇧Enter` adds a line, `y a n e` answer approvals, `⇧Tab` cycles the permission mode, `⌃C` interrupts, `⌃V` or drop attaches images, `⌃O` expands or collapses folded tool runs and subagents.
In copy mode (`⌃Q [` in a shell) the pane stops moving and a cursor goes through the screen and its history:

| Key | Action |
|---|---|
| `h j k l` `w b e` `0 ^ $` | Move by character, word, line |
| `g` `G` / `H M L` | Oldest line / last line; top, middle, bottom of the view |
| `⌃U` `⌃D` / `PgUp` `PgDn` | Half a page / a page |
| `v` / `V` | Select / select whole lines (`o` jumps to the other end) |
| `y` or `Enter` | Copy the selection and leave |
| `/` `?` then `n` `N` | Search down / up (lowercase ignores case), next / previous match |
| `Esc` or `q` | Leave |

Dragging with the mouse in a shell selects within that pane and copies on release (unless the program in it reads the mouse itself).
Copies go to the clipboard of the terminal you attached from (OSC 52), and also through `pbcopy` when that terminal is on the same Mac,
since terminals don't say whether they took an OSC 52 copy. Programs in a shell that copy with OSC 52 (nvim, tmux, ssh sessions) reach
the same clipboard; requests to read the clipboard are not answered.

In a changes pane: `j` `k` hunk, `[` `]` file, `1` `2` `3` uncommitted / last commit / agent edits, `c` comment on the hunk, `⌃S` send the comments to the agent, `r` refresh.

The terminal version shows what the app does: subagent cards, folded tool runs, each agent's task and current step in the sidebar,
the 5-hour limit with its countdown, a changes pane, and a sound when an agent finishes while you look elsewhere (the macOS sound picked in either version, else the terminal's bell; `sound` and `chime` in the config).

## How the web pane is drawn

Frames come from Chrome's screen streaming (CDP screencast). If the terminal supports it, pixels are placed in POSIX shared memory
and only the name is passed with the kitty image protocol (`t=s`). The terminal is asked on connect; without support, ordinary image
transfer is used (at most 4 per second). `YAGURA_SHM=0` / `1` overrides the check.

## Development commands

For checking changes without touching the workspace in use. Separate instances keep their state in `/tmp/yagura-check/<name>/` and start fresh every time.

| Command | Where | What it does |
|---|---|---|
| `npm test` | `app/` | Unit tests for how agent panes are built from bridge events (`applyEvent`) |
| `npm run check` | `app/` | Builds, then runs `scripts/scenarios/*.mjs` one by one in separate instances (no window shown). Prints screenshot paths |
| `npm run check -- tabs spaces` | `app/` | Only the named scenarios. `--show` shows the window, `--keep` leaves it open afterwards, `--no-build` skips the build |
| `npm run check -- --for=src/renderer/src/team.ts` | `app/` | Only the scenarios recorded to run these source files (comma-separated); `--changed` takes what git says has changed. A file that reaches every scenario, or that the record does not know, runs them all |
| `npm run check:map` | `app/` | Records which source files each scenario runs (`scripts/scenario-map.json`), from the page's JS coverage. Run it after adding scenarios or source files |
| `npm run check:skewed` | `app/` | The same with the window zoomed (one `⌘+`) and the clock in another time zone, for what only shows away from the usual setup. `--zoom=N` and `--tz=Area/City` set either alone |
| `npm run sandbox` | `app/` | Opens a separate instance to try things by hand. With a scenario name (`-- subagents`) it starts in that scenario's state |
| `npm run reload` | `app/` | Reloads the UI of the app running in development mode (`yagura-app --dev`) |
| `npm run probe -- "prompt"` | `bridge/` | Runs one agent turn through the bridge and prints the events the app would get, shortened. Takes `--model`, `--cwd`, `--raw` (calls Claude for real) |
| `npm run probe -- --council --cwd .. "Should we …?"` | `bridge/` | Runs a council on the question through the bridge and prints each member's answers and the verdict (six sessions, for real) |

While a run goes, the yagura in use shows how far it has come in its status bar (`Check 12/49 · 1 failed`, then the result for ten minutes):
an agent or its verifier may be running the scenarios in the background. It is written as any repository's tools would write it
("Status from a repository's tools").

A scenario is a file with `export default async (t) => {}`. `t` has `page` (Playwright), `send(ev)` (feeds a bridge event to the window),
`menu(action, arg)` (does what a menu shortcut does), `fullScreen(on)`, `shot(name)`, `saved()` / `config()` (the saved state) and `assert`.
The starting state comes from `export const workspace` (build it with `workspace()` from `check.mjs`), `export const config` and `export const files`.
Scenarios that need a visible window (full screen, for one) set `export const visible = true`; ones that call Claude for real set
`export const live = true` and run only when named.

### Agents working on yagura

`.claude/settings.json` runs `.claude/hooks/verify.ts` for agents (Claude Code) working in this repository. It notes the
files an agent changes and the checks it runs, and before the agent ends its turn it holds it back once if a change has not
been checked: `npm test` and `npm run typecheck` for `app/src` and `app/tests`, `npm run check` for the screen and the
scenarios, `npx tsc` for the bridge, and saying that yagura needs a restart for changes to `main`, `preload` or the bridge.

The checks themselves can be handed to the `verifier` subagent (`.claude/agents/verifier.md`): it runs what the changed files
call for, opens the screenshots the scenarios took, and reports only what failed or looks wrong, so the agent that made the
change neither waits for the runs nor judges its own work.

## Acknowledgements

Passing pixels through shared memory, and asking the terminal on connect which transfer to use, follow
[terminal-browser](https://github.com/zenbu-labs/terminal-browser) (MIT License, Copyright 2026 Zenbu Labs, Inc.).

## License

[MIT](LICENSE).
