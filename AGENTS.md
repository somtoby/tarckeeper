# Rules for AI agents working on tarcKeeper (multi-tenant records app)

This repo is worked on by Claude (main agent) and, while Claude is away, by other tools such as Google Antigravity.

## Read first
1. `../tarc-ops/status/tarckeeper-clinic-app.md` (clone github.com/somtoby/tarc-ops next to this repo if it isn't there) for the goal, decisions and next steps.
2. Notes in `../tarc-ops/inbox/` that aren't in `inbox/done/`, in case your task is already covered.
3. `git pull` in both repos before you start.

## How to work
- Make a new branch: `agy/YYYY-MM-DD-short-topic`. Never commit to `main`, never force-push, never merge.
- Commit in small steps with plain messages saying what changed and why. Push the branch when done.
- Keep the existing style and structure; don't rewrite files you weren't asked to touch.
- When finished, add ONE note to `../tarc-ops/inbox/` (template: `inbox/_template.md`) with the branch name, what changed, what's left, and any status changes. Commit and push that note to tarc-ops `main`. Don't edit `tarc-ops/status/`.

## Never
- Put passwords, tokens, API keys, bank or ID numbers, or real customer or patient data in any file.
- Make the repo public, turn on hosting, change DNS, buy anything or contact anyone. Write these as questions for Toby in your note.
