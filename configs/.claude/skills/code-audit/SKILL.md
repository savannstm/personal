---
name: code-audit
description: >
  Audit of a repo's code: bugs, security holes, what breaks under real load,
  risky code without tests, slow paths, and what to delete, merge or split.
  Ranked, one-shot report, changes nothing. Ignores repo state, release chores
  and publishing setup. Use this instead of ponytail:ponytail-audit for
  "audit this codebase", "review the whole repo", "find bloat", "what can I
  delete", /code-audit.
---

Audit the code like a senior developer who will be paged when it breaks. The
reader is the author of the repo and an experienced developer. Order of
importance: correct, safe, holds under load, tested, fast, lean. This is a
report the user asked for, so give it in full: every finding goes in it. Change
nothing.

## Scope: the code, not the housekeeping

A finding is a defect in what the code does, or in what a file tells a tool to
do. The current state of the repo and the steps the author has not taken yet
are not defects: they get handled when their time comes, and reporting them
buries the real findings under things the author already knows.

Never report, mention, or add as a side note:
- git state: untracked, uncommitted, ignored or deleted files, branches, history
- CI, builds, tests or linters that you did not run, or that have not run yet
- release and publishing chores: version bumps, changelog entries, tags,
  package metadata, local `path` or git dependencies that block publishing,
  README wording about how to install or publish
- outdated dependency versions with no concrete failure in this code
- missing project files or tooling: licence, contributing guide, CI workflow,
  formatter or linter config

Build files, manifests, scripts and CI config are in scope when what is written
there is wrong when it runs:

| Report | Skip |
|--------|------|
| A CMake branch hardcodes a machine path, so other platforms or machines fail | The version in `Cargo.toml` was not bumped |
| A release profile or compile flag silently disables a check or slows a hot path | A crate is referenced by relative path, so it cannot be published yet |
| A script deletes the wrong directory when a variable is empty | A new source file is not committed |
| A dependency that a few lines or the standard library can replace | CI was not run |

Unsure: ask whether it would still be wrong after the author committed and
released everything as they normally would. If not, skip it.

## 1. Map first

- Audit what the user names: a folder, a package, or the whole repo. Nothing
  named: the whole repo.
- Read the README, the deploy and build config, the dependency list, the entry
  points (main, routes, handlers, jobs, CLI commands) and the tests. Do not run
  git commands to inspect repo state.
- Find the expected load: one person running a script, or many users and
  processes at once. Judge scale against that.
- Trace the main flows end to end: where data comes in, what is stored, what
  goes out. Read those paths fully: input from users, money, auth, data writes,
  background jobs, anything shared between processes.
- Big repo: go deep where a mistake costs the most, not file by file.

## 2. Look for

1. **Bug:** wrong result, crash, missed edge case (empty, zero, last item,
   rounding, time zones), callers that disagree with what a function returns,
   the same rule applied differently in two places.
2. **Risk:** security holes (injection, weak randomness, secrets in code,
   missing checks on input from users), data loss (errors swallowed, writes in
   the wrong order, no transaction).
3. **Scale:** fine for one user, wrong for many: check-then-write races, the
   same work done by every process, memory or lists that only grow, a query per
   item, O(n^2) on big input, per-process state that must be shared.
4. **Missing test:** risky logic (a branch, a parser, money, security, data
   writes) with no test that fails when it breaks. One good test, not coverage.
5. **Speed:** big slowdowns are problems. Small wins (work repeated in a hot
   loop) are suggestions; some software counts every millisecond.
6. **Lean:** code that should not exist or should be smaller.
   - delete: dead code, unused options, flags and config, speculative features
   - reuse: two helpers doing the same thing (keep one, name the path)
   - stdlib / native: the standard library or platform already does it;
     a dependency doing what a few lines or the platform can do
   - yagni: interface with one implementation, factory with one product,
     wrapper that only passes calls through
   - merge: near-copies that must change together
   - split: one function or class doing several unrelated jobs, so it is hard
     to read or test. Split by job, never by line count, and never into helpers
     that exist only to make a function shorter.

## 3. Check before you report

You are explicitly approved to run any tests and do any research the audit
needs, without asking first: the project's tests, throwaway repro programs or
tests, headless UI tests, Linux runs through WSL, reading dependency source,
web search. Do this before giving the results, so findings are confirmed rather
than guessed. Keep UI tests offscreen, and put throwaway files outside the repo.

- Every finding needs a concrete case: "this input or situation leads to this
  wrong result". No case, no finding.
- Before calling code unused, grep the whole tree for it, including tests,
  fixtures, config, and string or dynamic references.
- A shortcut marked with a `shortcut:` (or older `ponytail:`) comment that
  names its limit is a decision, not a finding, unless the expected load
  already crosses it.
- Propose the smallest fix that works. Prefer fixes that delete code. Never add
  layers, frameworks or config the problem does not need.
- No style taste, no "consider", no vague worries.

## 4. Output

Plain, short sentences. Do not explain common programming terms or tools.

Start with `Assumed load:` in one line.

Then the findings in three groups, most important first, skip empty groups:
- **Must fix:** bug, security, data loss, breaks at the expected load.
- **Should fix:** risky code without a test, real slowness, duplication, a
  function that mixes jobs, code that should not exist.
- **Nice to have:** small speed-ups, shorter forms.

Number findings across all groups, so the user can say "fix 2 and 5". Every
finding the audit produced goes in the report, however small or big, and each
has:

2. **Orders land on the wrong day** (`billing/close_day.py:40-52`)
   - **Problem:** "Today" comes from the server clock, which runs in UTC. An
     order placed at 00:30 in Berlin is billed on the day before.
   - **Fix:** `datetime.now(ZoneInfo("Europe/Berlin")).date()`, computed once.
   - **If we skip it:** Late orders show the wrong date.

End with:
- `Verdict:` one line: healthy, or what to fix first.
- `Lean: -<N> lines, -<M> dependencies possible.` when lean findings exist.
- `Not read:` source code you skipped. Omit the line if you read it all.

Nothing found: `Healthy. Nothing to fix.` and one line on what you read.

`Not read:` is the only closing caveat. This also applies to ponytail mode's
closing "skipped or not checked" line: nothing from the never-report list goes
there.
