# Completion evidence and parallel-wave handoff

Details behind "Definition of done" and "Completion verification" in [`CLAUDE.md`](../../.claude/CLAUDE.md); the mechanical checks are `scripts/verify-done.sh` ([agent-harness.md](agent-harness.md)).

## Completion evidence (issue work only)

After `bash scripts/verify-done.sh --wait` passes, post **one** comment on the issue headed **`Completion evidence — 100% verified`** (`gh issue comment <n> --body-file <file>`; the URL `gh` prints is the proof). Link instead of restating; five parts:

1. **Requirements:** each acceptance criterion → the file that implements it and the test that shows it.
2. **Tests:** exact commands with counts; for a bug fix, the regression test red before and green after.
3. **Runtime check:** the scenario, the tool and an excerpt of the result, or `Not applicable — <why>`.
4. **Delivery:** branch, commits, `dev` SHA, full URLs of the `deploy` and `master` `ci` runs, `verify-done.sh --wait` passed.
5. **Limitations:** `None`. Anything skipped, unavailable or failed means it is not complete: post a `## Close-out status — not complete` comment and keep the issue open.

* Tick each box in the body with the Edit tool as the comment cites its evidence; a box the comment does not show stays unticked.
* No caveat outside Limitations: "did not re-run X" or "not run on the stand" anywhere in the comment makes it not complete.
* Only a step that waits on the owner, the Training server or a later event may move out, and only when everything the fix itself can show is shown. It goes into a new sub-issue (`gh issue create --parent <n>`) in the short owner-step form: Problem and Solution, read-only Steps, Acceptance criteria, `Parent: #<n>`, and `## Executor brief` = `owner step: <who does what>`. The close then says `Limitations: None — <step> moved to #<m>`. A failed criterion never moves, and a separate finding goes to Out of scope with its own issue.
* No secrets or private data. If code or CI changes after posting, post a superseding comment before closing. If commenting is unavailable, the task stays in progress with that blocker.

## Close-out audit

A handoff comment is not the end of the issue: the orchestrator that integrated the branch posts the completion evidence and closes it in the same session. Run this after every wave, and before reporting a batch done, to find issues whose handoff work has reached `master` but which are still open:

```bash
git fetch -q origin master
for n in $(gh issue list --state open --limit 200 --json number -q '.[].number'); do
  # Bodies of the handoff comments that no completion or close-out comment has answered yet.
  pending=$(gh api "repos/{owner}/{repo}/issues/$n/comments" --paginate --slurp | jq -r '
    add // [] | map(.body) as $b
    | ([range(0; $b|length) | select($b[.] | contains("Feature-branch handoff evidence"))] | last) as $h
    | if $h == null then empty
      elif any($b[$h+1:][]; test("Completion evidence — 100% verified|Close-out status|Close-out progress|Progress — not")) then empty
      else $b[$h] end')
  [ -n "$pending" ] || continue
  shas=$(grep -oE 'Fix commit: `?[0-9a-f]{7,40}' <<<"$pending" | grep -oE '[0-9a-f]{7,40}$')
  [ -n "$shas" ] || shas=$(grep -oE '\b[0-9a-f]{9,40}\b' <<<"$pending" | head -1)
  for sha in $shas; do
    git merge-base --is-ancestor "$sha" origin/master 2>/dev/null && { echo "#$n: $sha is on master"; break; }
  done
done
```

It skips issues whose last handoff already has a newer completion or close-out comment. A progress or blocker comment posted after a handoff starts with the heading `## Close-out status — not complete` so the audit can see it; free-form "Progress:" notes are not recognised. Each hit is a candidate, not a verdict: a handoff written to this doc has one `Fix commit: <sha>` line, which is the one checked; for an older handoff without it the first SHA in the comment is checked, which can be the base revision: confirm the fix commit is on `master`, then post the completion evidence and close, or post a blocker comment saying what is still missing.

## Parallel-wave handoff (feature-branch terminal state)

When parallel task agents each push one work branch and an orchestrator integrates them serially, a task agent is done when its branch is implemented, tested, committed and pushed, checked with:

```bash
bash scripts/verify-done.sh --feature      # clean tree, on a work branch, pushed, branched off dev
```

The judgment checks of "Completion verification" in `CLAUDE.md` still apply. Before handing off, the agent posts a **`Feature-branch handoff evidence — not yet 100% complete`** comment and returns its URL. It contains: the branch; one line `Fix commit: <sha>` with the branch tip, in exactly that form (the close-out audit reads it); one line `Executor: <model>`; requirement coverage; test and gate commands with results; the runtime check; who verified what; every skip; and a statement that completion is pending the merge to `dev`, the stand deploy, `master` `ci` and the orchestrator's verification. A later handoff on the same issue starts with `Supersedes <url of the previous handoff>`. The orchestrator then merges, promotes, runs `verify-done.sh --wait` and posts the completion evidence; a handoff comment never substitutes for it.
