# Completion evidence and parallel-wave handoff

Details behind the "Definition of done" and "Completion verification" rules in [`CLAUDE.md`](../../CLAUDE.md). The mechanical checks are implemented by `scripts/verify-done.sh` (see [agent-harness.md](agent-harness.md)).

## GitHub issue completion evidence (issue-originated work only)

GitHub issue comments are the permanent review record for issue work; chat summaries, terminal output and CI status alone do not satisfy it. After `bash scripts/verify-done.sh --wait` passes, post **one** comment on the originating issue with the heading **`Completion evidence — 100% verified`** using `gh issue comment <number> --repo <owner/repo> ...`; the URL `gh` prints is the proof it was published. Keep it short and link instead of restating — five parts:

1. **Requirements** — a checklist mapping each requirement or acceptance criterion to the implementation file and the test that proves it.
2. **Tests** — the exact commands and their results with counts; for a bug fix, the regression test's red-before / green-after evidence.
3. **Runtime check** — the scenario exercised, the tool used, and an excerpt of the observed result (or `Not applicable — <why the change is not observable at runtime>`).
4. **Delivery** — work branch, delivered commit(s), current `dev` SHA, the `deploy` run URL and the `master` `ci` run URL (full URLs, not bare run ids), and `verify-done.sh --wait` passing.
5. **Limitations** — must say `None` for a 100% claim. If any required check or acceptance criterion was skipped, unavailable or failed, the issue is not 100% complete: post a progress/blocker comment instead and keep it open.

Tick each checkbox in the same edit that cites its evidence in this comment, one by one with the Edit tool; a box the comment does not prove stays unticked. No caveat may sit outside Limitations: a sentence elsewhere that admits an unrun test or an unmet target makes the claim not 100% (for example "I did not re-run the timing scenarios", "reviewed only by the orchestrator", "not run on the stand"). Only a step that waits on someone or something else can move: a separate finding goes to Out of scope with its own issue, never into Limitations, and a criterion restated and then moved counts as failed. When every criterion that the fix itself can prove is proven and only a step that waits on the owner, the Training server or a later event remains, move that step into a new sub-issue (edit the body, comment why) and close this one with `Limitations: None — <step> moved to #<m>`. `#<m>` is linked as a sub-issue of the issue being closed (`gh issue create --parent <n>`); if it already has another parent, the closed issue's body names it. The sub-issue uses the short owner-step form: Problem and Solution (at most 750 characters each), read-only Steps, Acceptance criteria, `Parent: #<n>`, and `## Executor brief` = `owner step: <who does what>`. A criterion that failed is never moved.

Never expose secrets, credentials or private user data in the comment. If code or CI changes after the comment is published, post a superseding comment before closing the issue. If GitHub commenting is unavailable, the task stays in progress and the access failure is reported as a blocker.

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

When many tasks run in parallel (one work branch each) and an **orchestrator integrates them serially**, a task agent's terminal state is a *pushed feature branch*, not a dev merge — so the default `scripts/verify-done.sh` (which requires `dev == origin/dev`, a green stand deploy, and a green `ci` run on the promoted tip) does **not** apply. For that flow, **done = implemented + tested + committed + pushed feature branch**, verified with:

```bash
bash scripts/verify-done.sh --feature      # clean tree, on a work branch, pushed, branched off dev
```

The judgment angles of "Completion verification" in `CLAUDE.md` (requirements walked, tests actually run and load-bearing, diff self-review, docs) still apply in full. The orchestrator then merges the branch into `dev`, promotes the tip, and runs the default `scripts/verify-done.sh --wait`.

Every parallel task agent must also post a **`Feature-branch handoff evidence — not yet 100% complete`** comment on its issue before handoff. That comment must include the branch, a line `Fix commit: <sha>` naming the tip commit of the fix (exactly that form, for the close-out audit), requirement coverage, exact test and quality-gate results, runtime verification evidence, verification provenance, and every skip or limitation. It must explicitly state that final completion is pending merge to `dev`, the stand deploy, the `master` `ci` run, and the integrating agent's completion verification. The task agent must return the published comment URL to the orchestrator. A later handoff on the same issue starts with `Supersedes <url of the previous handoff>`. After integration, the orchestrator is responsible for posting and verifying the final **`Completion evidence — 100% verified`** comment described above; a handoff comment can never substitute for it.
