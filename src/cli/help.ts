export const GLOBAL_FLAGS = `Global flags (any command):
  --pretty          Human-readable output instead of JSON
  --by <name>       Who is making the change (default: $ASKPAD_ACTOR, then git user.name)
  --local           In a git worktree, use this tree's .askpad/ instead of the main tree's
  -h, --help        Show help for the command`;

export const MAIN_HELP = `askpad — open questions between you and your AI agents, and their answers.

Usage: askpad <command> [options]

Commands:
  init                      Create .askpad/ in the current folder (--vscode: also set up VS Code)
  setup vscode              Set up VS Code port forwarding and auto-start (--dry-run)
  add <title>               Add a question (or a batch with --json)
  list                      List questions (filters: --status -c --source -q)
  show <id>...              Full detail of one or more questions (--history for the event log)
  search <text>             Full-text search over title, context, suggestions, answer, note
  update <id>...            Edit a question's fields
  answer <id>...            Record an answer (--pick, --other, --note, or --recommended)
  defer <id>...             Park open questions for later
  apply <id>...             Mark answered questions as applied (acted on)
  reopen <id>...            Return questions to open (the last answer is kept)
  delete <id>...            Delete (reversible)
  restore <id>...           Undo a delete
  rename <id> <slug>        Give a question a readable id, e.g. Q-auth-library
  category add|remove|rename   Manage categories
  ui                        Start the local web UI
  help [command|agents]     Show help; 'askpad help agents' prints the full agent guide

Output is JSON by default (add --pretty for people). Errors go to stderr as
{"error":{"code","message"}} with a non-zero exit code (1 = failed, 2 = bad usage).
If a merge left two questions claiming one id, output also has
"warnings":[{"code":"duplicate_id","id","message","kept","ignored","otherLines"}] (exit code unchanged).
Ids: any command taking <id> accepts several, unique prefixes, and old ids after a rename.
Statuses: open -> later | answered -> applied.  'reopen' returns any of them to open.

${GLOBAL_FLAGS}

'askpad --version' prints the installed version.
Run 'askpad <command> --help' for flags, examples and the JSON shape.`;

const QUESTION_SHAPE = `Question JSON:
  { "id":"Q-7k2m", "title":"…", "context":"markdown", "categories":["ux"], "source":"src/a.ts",
    "mode":"single|multiple",
    "suggestions":[{"key":"a","label":"Lucia","explanation":"…"}],
    "recommended":{"key":"a","reason":"…"},
    "status":"open|later|answered|applied",
    "answer":{"selected":["a"],"other":null,"note":null},
    "deleted":false, "aliases":["old ids"],
    "createdAt":"…","createdBy":"…","updatedAt":"…","updatedBy":"…" }
  (context, source, recommended, answer are omitted when empty)`;

export const COMMAND_HELP: Record<string, string> = {
  init: `askpad init [--prefix Q] [--vscode]

Create .askpad/ (config.json, data.jsonl, .gitignore) here and add
'.askpad/data.jsonl merge=union' to .gitattributes. Commit the folder.
Other commands find .askpad/ from any subfolder.

  --vscode   Also run 'askpad setup vscode'. Without it, no editor files are touched.

Output: {"ok":true,"dir":"/abs/path/.askpad"}   with --vscode also "vscode":{root,port,dryRun,files}`,

  setup: `askpad setup vscode [--dry-run]

Set up VS Code (also over Remote-SSH or in a dev container) for the web page, using
ui.port from .askpad/config.json:
  .vscode/settings.json             auto-forward the port, labelled "Askpad"
  .vscode/tasks.json                an "Askpad UI" task that runs when the folder is opened
  .devcontainer/devcontainer.json   forwardPorts and a label (only if the file exists)

Comments, formatting and other entries are kept. A setting that already has a different value
is reported, not changed. Safe to run again, for example after changing ui.port.
  --dry-run   Show the changes without writing

Output: {"ok":true,"root":"/abs/path","port":4317,"dryRun":false,"files":[
  {"file":".vscode/settings.json","status":"created|updated|unchanged|skipped",
   "changes":[{"setting","action":"add|update","value","from"?}],
   "skipped":[{"setting","reason","current"?,"wanted"?}], "reason"?}]}
A file is "skipped" when nothing was written but something needs your attention or it is absent.`,

  add: `askpad add <title> [options]
askpad add --json <file|->

Add one question, or a batch from JSON.

Options:
  --context <markdown>       Background; must make sense without opening other files
  -c, --category <name>      Category (repeatable; created automatically)
  --source <text>            File, link or ticket the question came from
  -s, --suggest <label[::explanation]>   Suggested answer (repeatable). Keys a, b, c… are assigned in order
  --recommend <key>          Mark a suggestion as recommended (e.g. a)
  --reason <text>            Why it is recommended
  --multi                    Allow several suggestions to be picked (default: single choice)
  --json <file|->            Add questions from JSON: one object or an array (use - for stdin)

Examples:
  askpad add "Which auth library?" --context "We need SSO for admins." -c architecture \\
    -s "Lucia::lighter, no adapter lock-in" -s "Auth.js" --recommend a --reason "fewer moving parts"
  echo '[{"title":"Use Redis?","suggestions":[{"label":"Yes"},{"label":"No"}]}]' | askpad add --json -

Batch item fields: title (required), id (readable slug: "auth-library" becomes Q-auth-library),
context, categories[], source, mode ("single"|"multiple"),
suggestions[{key?,label,explanation?}], recommended{key,reason?}. A batch is all-or-nothing;
an id that is already in use (or used twice) fails it.

Output: {"questions":[Question…]}

${QUESTION_SHAPE}`,

  list: `askpad list [options]

List questions. Filters combine (AND). By default shows open, later and answered questions;
applied and deleted ones are hidden.

Options:
  --status <s>[,<s>]    open | later | answered | applied (comma-separated or repeated). Overrides the default
  -c, --category <name> Only questions in this category (repeatable: any of them)
  --source <text>       Source contains text
  -q, --query <text>    Full-text search
  --all                 Include applied questions (all statuses)
  --deleted             Show only deleted questions

Examples:
  askpad list --status answered        # answered but not yet applied: what an agent should act on
  askpad list --status open -c infra --pretty

Output: {"count":2,"questions":[Question…]}

${QUESTION_SHAPE}`,

  show: `askpad show <id>... [--history]

Full detail for one or more questions (deleted ones too).
  --history    Also include the event log per question

Output: {"questions":[Question…]}  with --history each question gets "history":[{op,at,by,data}…]`,

  search: `askpad search <text> [--status ..] [-c ..] [--source ..] [--all] [--deleted]

Same as 'list -q <text>': matches title, context, suggestions, answer, note, source, categories.
Output: {"count":n,"questions":[…]}`,

  update: `askpad update <id>... [options]

Edit fields on one or more questions. Only the flags you give are changed.

Options:
  --title <text>  --context <markdown>  --source <text>
  --clear-context  --clear-source
  -c, --category <name>        REPLACE the categories (repeatable)
  --add-category <name>        Add a category (repeatable)
  --remove-category <name>     Remove a category (repeatable)
  -s, --suggest <label[::explanation]>   REPLACE all suggestions (repeatable; keys a, b, c…)
  --recommend <key> [--reason <text>]    Set the recommendation
  --clear-recommend            Remove the recommendation
  --multi | --single           Change the choice mode

Output: {"questions":[…]}`,

  answer: `askpad answer <id>... [--pick a,b] [--other <text>] [--note <text>] [--recommended]

Record an answer; status becomes 'answered'. Applying to several ids gives them all the same answer.

Options:
  --pick <keys>      Suggestion keys, comma-separated (single-choice questions take one)
  --other <text>     Custom answer text
  --note <text>      Free-text note next to the answer
  --recommended      Pick each question's recommended suggestion (fails if one has none)

With only --note the note is saved and the status is unchanged.
Applied questions must be reopened first.

Example: askpad answer Q-7k2m --pick a --note "only if it supports OIDC"
Output: {"questions":[…]}`,

  defer: `askpad defer <id>...   Mark open questions as 'later'. Output: {"questions":[…]}`,
  apply: `askpad apply <id>...   Mark answered questions as 'applied' once you have acted on the answer.
Run this after you implement an answer. Output: {"questions":[…]}`,
  reopen: `askpad reopen <id>...  Return questions to 'open'. The last answer is kept so it can be edited. Output: {"questions":[…]}`,
  delete: `askpad delete <id>...  Delete questions (nothing is lost; use 'restore'). Output: {"questions":[…]}`,
  restore: `askpad restore <id>... Undo a delete. Output: {"questions":[…]}`,

  rename: `askpad rename <id> <slug>

Give a question a readable id. 'auth-library' becomes Q-auth-library (the prefix is added
unless you already include it). The old id keeps working as an alias.
Output: {"questions":[Question]}`,

  category: `askpad category add <name>
askpad category remove <name>
askpad category rename <old> <new>

Categories are also created automatically when a question uses them.
remove / rename also update every question that uses the category (rename merges if <new> exists).
Output: {"categories":["…"],"changed":["Q-…"]}   ('add' returns just categories)`,

  ui: `askpad ui [--host <addr>] [--port <n>] [--allow-host <name>]... [--open]

Start the local web UI (default http://127.0.0.1:4317). Settings default to config.json "ui".
  --allow-host   Extra Host header to accept (repeatable), e.g. for Tailscale:
                 askpad ui --host 0.0.0.0 --allow-host mybox.tailnet.ts.net
  --open         Open the browser

If this project's server is already running on that port, says so and exits with code 0
(JSON: "alreadyRunning":true).
The running server keeps its own settings; to change --host or --allow-host, stop it first.`,
};

export const AGENT_GUIDE = `# Using askpad (agent guide)

Askpad holds the open questions between you and the human, and their answers, in the repo
(.askpad/). Use it instead of guessing when a decision is theirs.

## When to ask
Add a question when you hit a decision you should not guess: product behaviour, naming that is
hard to change, picking a library, security or cost trade-offs, anything where two reasonable
people would choose differently. Keep going on other work; do not block on the answer.

## How to ask
  askpad add "Which auth library?" --context "We need SSO for admins; see src/auth/README.md" \\
    -c architecture --source src/auth/README.md \\
    -s "Lucia::lighter, no adapter lock-in" -s "Auth.js::bigger ecosystem" \\
    --recommend a --reason "fewer moving parts"
- The title is the question. The context must make sense without opening other files.
- Offer concrete suggestions; mark a recommendation if you have one (the human is never forced to take it).
- Many questions at once: askpad add --json file.json  (or --json - with stdin).
  Give each item an "id" slug (e.g. "auth-library") to get a readable id without renaming.

## At the start of work
  askpad list --status answered        # answered, not yet applied
For each: act on the answer (it is in answer.selected keys -> suggestions[].label, answer.other, answer.note),
then:
  askpad apply <id>...
If an answer is unclear, add a follow-up question or 'reopen' it with --note context.

## Other useful commands
  askpad list --status open            what is still waiting for the human
  askpad show <id>... --history        full detail and who changed what
  askpad search <text>                 find a past decision before asking again
  askpad update <id> --context "…"     improve a question
  askpad delete <id>...                remove a question that no longer matters (reversible)

## Warnings
If output has "warnings" with code "duplicate_id", two questions claim one id (usually after a merge).
One of them is hidden or kept its old id, and answers under that id may belong to either.
Tell the human, with the message, before acting on or changing that id.

## Conventions
- Output is JSON on stdout; errors are JSON on stderr with a non-zero exit code.
- Set ASKPAD_ACTOR (or pass --by) so changes are attributed to you, e.g. ASKPAD_ACTOR=claude.
- Statuses: open -> later | answered -> applied. Never edit .askpad/data.jsonl by hand.
`;
