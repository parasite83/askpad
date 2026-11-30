# Askpad

> **Askpad keeps track of the open questions between you and your AI agents — and their answers — in one organized place.**
> Agents (and people) add questions from the CLI whenever they hit a decision they shouldn't guess at; you answer them in bulk on a local web page; agents pick up the answers and mark them applied. Everything lives in your repo as plain files, so questions and decisions travel with the code.

Node 22 or newer. No runtime dependencies, no database, no accounts.

## Install

Askpad is not on npm yet. Install it from its git repository:

```sh
npm install -g --install-links github:parasite83/askpad
```

Keep `--install-links`: without it, npm 10 leaves a global install from git pointing at a temporary folder, and the `askpad` command is missing.

Or from a clone: `npm install && npm install -g .`

`askpad --version` shows which version you have.

## Quick start

```sh
cd your-project
askpad init
askpad add "Which auth library?" --context "We need SSO for admins." -c architecture \
  -s "Lucia::lighter, no adapter lock-in" -s "Auth.js" \
  --recommend a --reason "fewer moving parts"
askpad ui                          # answer on http://127.0.0.1:4317/
askpad list --status answered      # what an agent should act on
askpad apply <id>                  # after acting on the answer
```

Commit the `.askpad/` folder.

## Tell your agents

Paste this into your project's `CLAUDE.md` (or `AGENTS.md`):

```markdown
## Open questions (askpad)
- When you hit a decision you shouldn't guess, record it: `askpad add "<question>" --context "<self-contained background>" -s "<option>::<why>" --recommend a`. Then continue with other work.
- At the start of work, run `askpad list --status answered` and act on the answers.
- After acting on an answer, run `askpad apply <id>`.
- Full guide: `askpad help agents`.
```

The full guide is also in [docs/AGENTS.md](docs/AGENTS.md).

## CLI

| Command | Purpose |
|---|---|
| `init [--prefix Q]` | Create `.askpad/` |
| `add "title" [options]`, `add --json file\|-` | Add one question, or a batch |
| `list`, `search <text>` | Find questions; filter by status, category, source and text |
| `show <id>... [--history]` | Full detail and event log |
| `update <id>...` | Edit fields |
| `answer <id>...` | Record an answer |
| `defer`, `apply`, `reopen`, `delete`, `restore` | Change status |
| `rename <id> <slug>` | Give a readable ID; the old one keeps working |
| `category add\|remove\|rename` | Manage categories |
| `ui` | Start the web page |

Output is JSON; add `--pretty` to read it yourself. `askpad <command> --help` lists flags, examples and JSON shapes. Changes are attributed to `--by`, else `ASKPAD_ACTOR`, else git `user.name`, else your system user name.

Statuses: `open` → `later` or `answered` → `applied`. `reopen` returns a question to `open` and keeps the last answer.

## Web page

`askpad ui` shows every question with its suggestions, an "Other" field and a note.

- Changes save as you make them. If a save fails, your text stays in the field and in the browser, with a retry button.
- CLI changes appear live. If something you are editing changes elsewhere, you choose which version to keep.
- Filter and search (kept in the URL), group by category, select several (shift-click for a range) and act on them at once. Delete and bulk actions can be undone.
- Keys: `j`/`k` move, `1`–`9` pick, `o` Other, `n` Note, `x` select, `d` later, `u` undo, `/` search, `?` help.

### Reaching it from another machine

By default the server listens on `127.0.0.1` only. It has **no login**: anyone who can reach it can read and change your questions, so expose it only on networks you trust.

```sh
# Tailscale
askpad ui --host 0.0.0.0 --allow-host mybox.tailnet.ts.net

# Dev container with a forwarded port
askpad ui --host 0.0.0.0
```

Requests are refused unless their `Host` is `localhost`, a loopback address, the `--host` address or an `--allow-host` name.

## Configuration

`.askpad/config.json`:

```json
{
  "version": 1,
  "prefix": "Q",
  "categories": ["architecture", "ux"],
  "useMainTree": true,
  "ui": { "host": "127.0.0.1", "port": 4317, "allowedHosts": [] }
}
```

`ui.by` optionally sets the name recorded for changes made on the web page.

## How data is stored

- `.askpad/data.jsonl` is an append-only log with one event per line. Current state is built by replaying it.
- The CLI and the server take a lock for every write, so they can run at the same time.
- `init` marks the log `merge=union` in `.gitattributes`, so additions from two branches merge without conflicts.
- A broken line stops Askpad with an error naming the line number. It never repairs the file by itself; fix or remove that line by hand.
- In a git worktree, Askpad uses the main tree's `.askpad/`. Pass `--local`, or set `"useMainTree": false`, to use the worktree's own.

## Development

```sh
npm install        # also builds
npm test
npm run typecheck
npm run build      # CLI and server to dist/, page to dist/ui/
```

The design is in [docs/DESIGN.md](docs/DESIGN.md).

## License

[MIT](LICENSE)
