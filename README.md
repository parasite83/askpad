# Askpad

> **Askpad keeps track of the open questions between you and your AI agents — and their answers — in one organized place.**
> Agents (and people) add questions from the CLI whenever they hit a decision they shouldn't guess at; you answer them in bulk on a local web page; agents pick up the answers and mark them applied. Everything lives in your repo as plain files, so questions and decisions travel with the code.

Node 22 or newer. No runtime dependencies, no database, no accounts.

## Install

```sh
npm install -g askpad
```

Run the same command with `askpad@latest` to upgrade. For one project only: `npm install -D askpad`.

To try an unreleased commit, install from git with `npm install -g --install-links github:parasite83/askpad`. Run `npm uninstall -g askpad` first: npm 10 fails when it installs from git over an existing copy, and removes it. Keep `--install-links`, or the `askpad` command is missing.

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

## VS Code

```sh
askpad setup vscode --dry-run   # show the changes
askpad setup vscode             # or, in a new project: askpad init --vscode
```

This makes the page reachable and started for you, locally, over Remote-SSH or in a dev container. Editor files are only changed when you run one of these commands. Reload the VS Code window afterwards.

| File | What is added |
|---|---|
| `.vscode/settings.json` | `remote.autoForwardPorts: true`, `remote.autoForwardPortsSource: "process"`, and a `remote.portsAttributes` entry for the port (label `Askpad`, `onAutoForward: "notify"`) |
| `.vscode/tasks.json` | An `Askpad UI` background task that runs `askpad ui` when the folder is opened |
| `.devcontainer/devcontainer.json` | The port in `forwardPorts` and a label in `portsAttributes`. Only if the file exists |

- The port is `ui.port` in `.askpad/config.json`. After changing it, run the command again: Askpad's own entries (those labelled `Askpad`) move to the new port.
- Comments, formatting and other entries are kept. A setting that already has a different value is reported and left alone. Running the command twice changes nothing.
- The files go next to `.askpad/`, so open that folder in VS Code.

### Automatic tasks

VS Code runs the task only in a trusted folder, and only if you allow automatic tasks. It asks once; choose **Allow**, or later run **Tasks: Manage Automatic Tasks**. Either one changes your user setting `task.allowAutomaticTasks`, which applies to every trusted folder and cannot be set by a project.

The task runs `npx --offline --no askpad ui --pretty`, which uses the project's own `askpad` dependency if there is one and the global install otherwise, and never downloads anything. `npx` must be on the `PATH` that VS Code tasks see. If the server is already running for this project, the task says so and ends.

### Port forwarding

Forwarding applies when VS Code is connected to another machine or a container; in a local window, open `http://127.0.0.1:4317/` directly.

- The `remote.*` settings work in the project's `.vscode/settings.json`. VS Code registers them without a narrower scope, so its default (user or workspace) applies.
- `remote.autoForwardPortsSource: "process"` finds listening ports by watching processes, so it also sees a server that an agent started outside a VS Code terminal. VS Code supports this only when the remote side is Linux; on macOS and Windows remotes it reads terminal output instead, so use the task, or add the port in the **Ports** view.
- Setting the source explicitly also turns off VS Code's switch to `hybrid` after 20 automatically forwarded ports.
- If port 4317 is taken on your own computer, VS Code forwards to another local port; the **Ports** view shows which.

Checked on 2026-11-30 against the VS Code [port setting registrations](https://github.com/microsoft/vscode/blob/main/src/vs/workbench/contrib/remote/common/remote.contribution.ts), [process detection](https://github.com/microsoft/vscode/blob/main/src/vs/workbench/api/node/extHostTunnelService.ts) and [automatic tasks](https://github.com/microsoft/vscode/blob/main/src/vs/workbench/contrib/tasks/browser/runAutomaticTasks.ts) source, and the [dev container reference](https://containers.dev/implementors/json_reference/).

### Dev containers

- With `forwardPorts` (or VS Code's automatic forwarding) the server's default `127.0.0.1:4317` is enough: forwarded connections look local to the server. Rebuild the container after changing `devcontainer.json`.
- If you publish the port with Docker instead (`appPort`, `-p`, or `ports` in Compose), the server must listen on all interfaces: set `ui.host` to `"0.0.0.0"` or run `askpad ui --host 0.0.0.0`. Read the warning under [Reaching it from another machine](#reaching-it-from-another-machine) first. `askpad setup vscode` does not change the bind address.
- `askpad` must be installed inside the container, for example as a project dependency or with `postCreateCommand`.

### Without VS Code: SSH

Forward the port in `~/.ssh/config` on your own computer, then open `http://127.0.0.1:4317/`:

```
Host mybox
  LocalForward 4317 127.0.0.1:4317
```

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
| `init [--prefix Q] [--vscode]` | Create `.askpad/` |
| `setup vscode [--dry-run]` | [VS Code port forwarding and auto-start](#vs-code) |
| `add "title" [options]`, `add --json file\|-` | Add one question, or a batch (items may set a readable `id`) |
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

# Container with a port published by Docker (VS Code forwarding does not need this)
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
- If two branches give different questions the same id (possible with readable ids), the earlier one keeps it. The other is hidden, or keeps its old id if the clash came from `rename`. Every command that reads the log then adds a `warnings` entry (printed as "Warning:" with `--pretty`), and the web page shows it. The message names the lines to edit in `data.jsonl`; Askpad does not change them itself.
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

### Releasing

```sh
npm version patch          # or minor: updates package.json, commits and tags
git push --follow-tags
```

The tag starts the [publish workflow](.github/workflows/publish.yml), which checks the release and stages it on npm. It is public only after a maintainer approves it under **Staged Packages** on npmjs.com, with 2FA. Change the version in the README or docs first if they name one.

One-time setup, on npmjs.com under the package's **Settings → Trusted publishing**: add a GitHub Actions publisher with user `parasite83`, repository `askpad` and workflow filename `publish.yml`, leaving only `npm stage publish` allowed. npm expires a new publisher that is not used successfully within 2 days, so add it just before a release.

## License

[MIT](LICENSE)
