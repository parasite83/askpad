# Using askpad (agent guide)

Askpad holds the open questions between you and the human, and their answers, in the repo
(.askpad/). Use it instead of guessing when a decision is theirs.

## When to ask
Add a question when you hit a decision you should not guess: product behaviour, naming that is
hard to change, picking a library, security or cost trade-offs, anything where two reasonable
people would choose differently. Keep going on other work; do not block on the answer.

## How to ask
  askpad add "Which auth library?" --context "We need SSO for admins; see src/auth/README.md" \
    -c architecture --source src/auth/README.md \
    -s "Lucia::lighter, no adapter lock-in" -s "Auth.js::bigger ecosystem" \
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
