> **Already answered (2026-11-30) — do not ask the three questions below again.**
> 1. GitHub repo: **public**.
> 2. npm name: plain **`askpad`** (the registry returned 404 for it on 2026-11-30).
> 3. License: **MIT**.

# Build Askpad — handover prompt

You are building **Askpad**, a small Node tool, in this (empty) folder. The design below has already been reviewed and **approved** — do not stop to propose it again. Build it in small steps, one commit per step, with tests.

Before writing code, ask me these three things in one message (and nothing else):
1. GitHub repo: public or private? (Create it with `gh repo create askpad --source . --push` once step 1 is committed.)
2. npm name: plain `askpad` (check `npm view askpad` first) or scoped `@<me>/askpad`?
3. License (default MIT).

Then save this whole file as `docs/DESIGN.md` in the first commit.

---

## Goal (put this at the top of README.md)

> **Askpad keeps track of the open questions between you and your AI agents — and their answers — in one organized place.**
> Agents (and people) add questions from the CLI whenever they hit a decision they shouldn't guess at; you answer them in bulk on a local web page; agents pick up the answers and mark them applied. Everything lives in your repo as plain files, so questions and decisions travel with the code.

---

## Original brief

Askpad is a small Node tool for collecting open questions in a project and answering them in bulk. AI agents (and people) add questions through a CLI; a person answers them on a local web page. It must work in any project.

Take the approach of pebble (`@markmdev/pebble`, https://github.com/markmdev/pebble): data in the project, an append-only JSONL file, a CLI that is friendly to agents, a local web UI. Look at it before designing.

### Storage
- A `.askpad/` folder in the project root, meant to be committed to git.
- `.askpad/config.json`: settings (ID prefix, port, categories and so on).
- `.askpad/data.jsonl`: append-only events (create, update, answer, delete, restore). Current state is built by replaying them.
- `askpad init` creates the folder. Commands find it from any subfolder.
- Concurrent writes from the CLI and the web server must not corrupt or lose data. A broken line gives a clear error with its line number.
- In git worktrees, follow how pebble handles it.

### A question
- ID (short, with prefix, renameable to a readable slug)
- title (the question) and optional context, in markdown; it must make sense without opening other files
- categories: zero or more
- source: optional file, link or ticket it came from
- suggested answers: a list, each with a label and optional explanation; one may be marked recommended, with an optional reason
- choice mode: single or multiple
- answer: selected suggestions and/or a custom "Other" text
- note: optional free text next to any answer
- status: open, later (deferred), answered, applied (the answer has been acted on)
- timestamps and who made each change

### CLI (`askpad`)
- init, add, list, show, update, answer, defer, apply, reopen, delete, restore, search, category (add/remove/rename), ui, setup vscode
- Bulk: commands accept several IDs; a batch of questions can be added from JSON (file or stdin).
- Filters on list and search: status, category, source, text.
- JSON output by default, `--pretty` for people (as pebble does).
- An agent must be able to fetch "answered but not applied" in one command.
- `--help` is complete enough that an agent can use the tool from it alone.

### Web UI (`askpad ui`)
- A local server with one page listing the questions.
- Answer inline: the suggestions as a list (recommended one marked, never preselected) plus "Other" with a text field, and the note field.
- Filter by status, category and source; full-text search; filters combine and survive a reload.
- Group by category.
- Multi-select (including shift-click range and select all filtered) with bulk actions: delete, add category, remove category, set status, accept recommendations.
- No save button: every change is stored at once. Text fields save after a short pause and on blur. Show saved / failed state; never lose typed text on an error.
- Delete and bulk actions can be undone.
- Changes made through the CLI appear without a reload, and never overwrite text being typed.
- Progress count (open / answered), keyboard navigation, light and dark theme, usable on a phone.
- Binds to localhost by default; host, port and allowed hosts are configurable, so it can be reached over Tailscale or from a dev container.

### Technical
- TypeScript (strict), Node 22, tests with Vitest.
- Keep it simple: few dependencies, no database, no accounts.
- CLI and server share one core library for reading and writing data.
- Installable from a git URL and ready to publish to npm as `askpad`; the built UI ships in the package.
- Docs: a README, plus a short snippet to paste into a project's CLAUDE.md that tells agents when and how to use Askpad.

---

## Approved design

### Lessons taken from pebble (verified in its source)
- Walk up from cwd to find the data folder.
- In a git worktree, use the **main tree's** `.askpad/` by default (`git rev-parse --git-common-dir` vs `--git-dir`); `--local` flag or `"useMainTree": false` in config opts out.
- JSON output by default, `--pretty` for humans; live UI updates over SSE.
- Improve on pebble: it appends with no lock and has no merge strategy, and uses express/chokidar/commander. Askpad adds a lock, a union-merge setup, and has **zero runtime dependencies** (`node:http`, `fs.watch`, `util.parseArgs`).

### Storage
```
.askpad/
  config.json
  data.jsonl
  .gitignore        # ignores data.lock
```
`init` also adds `.askpad/data.jsonl merge=union` to the project's `.gitattributes`, so appends from two branches merge without conflicts.

config.json:
```json
{
  "version": 1,
  "prefix": "Q",
  "categories": ["architecture", "ux", "infra"],
  "useMainTree": true,
  "ui": { "host": "127.0.0.1", "port": 4317, "allowedHosts": [] }
}
```

data.jsonl — one event per line, never edited:
```json
{"v":1,"op":"create","id":"Q-7k2m","at":"2026-11-30T09:30:00.000Z","by":"claude","data":{"title":"Which auth library?","context":"We need SSO…","categories":["architecture"],"source":"src/auth/README.md","mode":"single","suggestions":[{"key":"a","label":"Lucia","explanation":"…"},{"key":"b","label":"Auth.js"}],"recommended":{"key":"a","reason":"Lighter, no adapter lock-in"}}}
{"v":1,"op":"update","id":"Q-7k2m","at":"…","by":"zoltan","data":{"context":"…"}}
{"v":1,"op":"answer","id":"Q-7k2m","at":"…","by":"zoltan","data":{"selected":["a"],"other":null,"note":"only if it supports OIDC"}}
{"v":1,"op":"status","id":"Q-7k2m","at":"…","by":"claude","data":{"status":"applied"}}
{"v":1,"op":"rename","id":"Q-7k2m","at":"…","by":"claude","data":{"to":"Q-auth-library"}}
{"v":1,"op":"delete","id":"Q-auth-library","at":"…","by":"zoltan"}
{"v":1,"op":"restore","id":"Q-auth-library","at":"…","by":"zoltan"}
```
- Ops: `create`, `update` (changed fields only), `answer`, `status` (used by defer/apply/reopen), `rename`, `delete`, `restore`.
- Replay sorted by `at`, file order as tie-break, so state stays right after a union merge interleaves lines.
- Duplicate ids (two branches claim one): replay gives it to the earlier event, ignores the later `create` or `rename`, and reports a `duplicate_id` warning with line numbers in CLI output and on the page. Identical repeated lines are not a clash. Never auto-repair.
- IDs: prefix + 4 random base32 chars (`Q-7k2m`); after `rename` the old ID keeps working as an alias; unique prefixes of IDs are accepted.
- `by`: from `--by`, else `ASKPAD_ACTOR`, else git `user.name`; the UI uses git name or a configured value.
- Status flow: `open → later | answered`, `answered → applied`, `reopen` returns any to `open` (keeps the last answer so it can be edited).
- Concurrency: every write takes `.askpad/data.lock` (exclusive create, holds pid + timestamp, stale after a few seconds), validates against current state, appends one line in a single write, fsyncs, releases.
- Broken lines: reading fails with e.g. `data.jsonl:42: invalid JSON (Unexpected token…)`; a truncated last line (crash mid-write) gets a specific message. Never auto-repair.

### CLI
JSON by default, `--pretty` for humans; any command taking an ID takes several.

| Command | Purpose |
|---|---|
| `init [--prefix Q] [--vscode]` | Create `.askpad/` |
| `setup vscode [--dry-run]` | Merge port forwarding and an auto-start task into the editor files; opt-in |
| `add "title" [--context md] [-c cat]... [--source x] [-s "label::explanation"]... [--recommend a --reason ..] [--multi]` | Add one |
| `add --json file\|-` | Add a batch from a JSON array; items may set a readable `id` |
| `list [--status ..] [-c ..] [--source ..] [-q text] [--all]` | List; filters combine |
| `show <id>... [--history]` | Full detail / event log |
| `search <text> [filters]` | Full-text over title, context, suggestions, answer, note |
| `update <id> [--title ..] [--context ..] [-s ..] ...` | Edit fields |
| `answer <id> [--pick a,b] [--other text] [--note text]` | Record an answer |
| `defer` / `apply` / `reopen` / `delete` / `restore <id>...` | Status changes |
| `rename <id> <new-slug>` | Readable ID, e.g. `Q-auth-library` |
| `category add\|remove\|rename` | Rename also updates questions using it |
| `ui [--host] [--port] [--allow-host x] [--open]` | Start the web UI; exits 0 if this project's server already holds the port |

- Answered but not applied: `askpad list --status answered`.
- Every command's `--help` lists flags, examples and JSON shapes; `askpad help agents` prints the full agent guide.

### Web UI
```
┌───────────────────────────────────────────────────────────────┐
│ Askpad · myproject      ● 12 open  ✓ 5 answered  ⇥ 3 applied  ◐ │
│ [Search…………]  Status:[open✕]  Category:[▾]  Source:[▾]  Group ☑ │
├───────────────────────────────────────────────────────────────┤
│ ▾ architecture (4)                                            │
│ ☐ Q-7k2m  Which auth library?               open   saved ✓    │
│   We need SSO for… (markdown, expandable) · src/auth/README   │
│   ○ Lucia — lighter, no lock-in      ★ recommended: reason…   │
│   ○ Auth.js                                                   │
│   ○ Other [_________________]                                 │
│   Note [________________________________]                     │
│ ▾ ux (2) …                                                    │
├───────────────────────────────────────────────────────────────┤
│ 3 selected: Delete · +Category · −Category · Status ▾ · Accept ★│
└───────────────────────────────────────────────────────────────┘
```
- Radio buttons for single choice, checkboxes for multiple; recommended marked ★, never preselected.
- Clicks save immediately; text fields save ~600 ms after typing stops and on blur. Per-question saving / saved / failed + retry. On failure the typed text stays in the field and is also kept in localStorage.
- Live updates over SSE; a field being edited is never overwritten — show "changed elsewhere — show / keep mine".
- Filters live in the URL (survive reload, bookmarkable).
- Shift-click range, "select all filtered"; undo toast after delete and bulk actions (`u` also undoes) — undo writes reverse events.
- Keys: `j`/`k` move, `1`–`9` pick option, `o` Other, `n` Note, `x` select, `/` search, `d` defer, `?` help.
- Light/dark follows the system with a toggle; one column on phones.
- Security: binds `127.0.0.1`; checks `Host` against allowed hosts (DNS rebinding); writes also need a matching `Origin`. Tailscale: `--host 0.0.0.0 --allow-host mybox.tailnet.ts.net`.
- Markdown rendered with `marked`, sanitized with DOMPurify (agents write the context).

### Technical
- TypeScript strict, Node 22, Vitest. Zero runtime deps; UI is Preact + Vite (dev deps), built into `dist/ui` and shipped in the package.
- Layout: `src/core` (events, replay, lock, storage, queries), `src/cli`, `src/server`, `src/setup` (editor files), `src/ui`.
- Editor files are JSONC: edits splice the original text (own small parser, no dependency), never overwrite a different value, and find Askpad's own port entry by its `Askpad` label.
- `npm i -g github:<me>/askpad` works via a `prepare` build; `npm publish` works as-is.
- Docs: `README.md` (goal at the top, as above), `docs/AGENTS.md`, and a short CLAUDE.md snippet telling agents to add a question when they hit a decision they shouldn't guess, check `askpad list --status answered` at the start of work, and `askpad apply` after acting on an answer.

### Build steps (one commit each)
1. Core storage + replay + lock, with tests (incl. concurrent writers and broken-line errors).
2. CLI, with tests.
3. Server + API + SSE.
4. UI.
5. Docs + packaging; verify install from the git URL in a scratch project.
