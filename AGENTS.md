# Working on Askpad

Instructions for agents changing this repository. To *use* Askpad in a project, see [docs/AGENTS.md](docs/AGENTS.md).

Askpad keeps track of the open questions between people and AI agents, and their answers, as plain files in a repo. The approved design is [docs/DESIGN.md](docs/DESIGN.md).

## Commands

```sh
npm install        # also builds
npm test           # Vitest
npm run typecheck  # CLI/server and UI have separate TypeScript configs
npm run build      # CLI and server to dist/, page to dist/ui/
```

Run the built CLI with `node dist/cli/index.js`.

## Layout

- `src/core`: events, replay, lock, storage, queries. The CLI and server read and write data only through it.
- `src/cli`: commands and help text.
- `src/server`: JSON API, live updates (SSE), static files.
- `src/ui`: Preact page, built with Vite. `draft.ts` (autosave and conflicts) and `logic.ts` stay free of DOM access so they can be tested.
- `test`: tests.

## Rules

- TypeScript strict. No runtime dependencies; anything the page needs is a dev dependency that Vite bundles.
- `data.jsonl` is append-only: change state by appending events, including for undo. Never repair a broken log automatically.
- Every write goes through the lock (`Store.mutate` or `Store.writeConfig`).
- `src/ui` imports only types and pure code from `src/core` (nothing that needs Node).
- Text written by agents is untrusted: render markdown only through `src/ui/markdown.tsx`.
- Never overwrite a field the person is editing, and never lose typed text.
- When you change a command or flag, update `src/cli/help.ts` and the README.
- `docs/AGENTS.md` must equal `AGENT_GUIDE` in `src/cli/help.ts`; a test checks this.
- Add or update tests with each change.
