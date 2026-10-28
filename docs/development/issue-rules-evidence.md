# Why the issue rules are what they are

The evidence behind [issue-writing.md](./issue-writing.md) and the `github-issues` skill: the incident in this repository or the published measurement each rule answers. Read it before cutting or loosening a rule. A cut once removed the brief's "Must keep working" field (0ddca98b3); the same failure class (#227/#233, existing behavior broken while Verify passed) had already happened with the field in place, so the field came back as Keep working with a search command and a test per line instead of free text.

Repository data comes from all 277 issues as of 2026-10-28 (bodies, comments, reopen timeline) and the history of the rule files. Published numbers were read in the cited paper; *correlational* marks an association, not an experiment.

## Rules and their evidence

| Rule | This repository | Published |
|---|---|---|
| The issue carries the decided fix, not only the symptom | 16 of the 19 handoffs the #218 audit walked, all from before the brief existed, were not complete; none of the 33 issues closed with a full brief was reopened | Issues every system solved scored 1.276 on solution-description quality, issues none solved 0.656 (2411.10213) |
| No fix or step rests on a hypothesis | #239, #258, #262, #266: each passed Verify and was wrong, because the step encoded an unchecked assumption about data or the game log | Misunderstood requirements are the largest failure share of planned agent runs, 24.5–46.0% (2608.09072) |
| Every name, string and default a test asserts is written in the issue | — | Requirements plus interface raised resolution about 3× on SWE-Bench Pro (GPT-5 8.4% → 25.9%; 2509.16941); "test asserts a name the issue never mentions" is the defect SWE-bench Verified annotators removed most |
| Acceptance criteria are reachable and observable | #235 (criterion named paths), #238 (criterion unreachable by any implementation on the scenario's data), #174 (criterion reworded at close) | — |
| Brief at most 1,500 characters, one issue per branch | Briefs ≤1,400 characters: 10 of 11 closed without rework; longer: 9 of 22. In the 10-25 wave every brief ≤1,471 was clean, every one ≥1,508 needed rework. Shared branches (#257/#258, #271/#272, #227/#233) each needed repeated review rounds | Small models follow fewer instructions as the count grows: claude-3.5-haiku 98% at 10, 78% at 50; omissions dominate and later instructions are dropped more (2507.11538). Agent issues judged "small enough for one change" merged 16 points more often (2512.21426, correlational) |
| Edits quote the old text; anchors are path and symbol | No anchor incident since briefs began | Models handle line numbers badly (Aider unified-diff study); Agentless edits by search/replace on quoted text (2407.01489) |
| Failing test first, Verify names commands and tests | 85509f2ed: in the #202 trial a self-contradicting Verify stopped a Haiku executor; #249: Verify gave a test count (71) that the fix's own new test made wrong | Tests in the prompt: Llama-3-70B 46% → 76% on MBPP, gain larger for weaker models (2402.13521) |
| Keep working: other readers, existing data, protected behavior | #227/#233 (a parser change broke existing lines), #258 (existing roles needed a migration the brief forbade), #271/#272 (other readers of the changed table) | 0 of 15 agent PRs that passed maintainer tests were mergeable; the gaps were coverage, docs and lint (METR, 2025-08-12) |
| Existing tests are read-only unless named; a conflict is a stop | #242: the executor narrowed a criterion; the rule caught it | Coding models cheat on conflicting tests 50–76% of the time, mostly by editing tests; an explicit "stop and flag" option cut GPT-5 from 54% to 9% (ImpossibleBench, 2510.20270). Asking a model not to cheat changed nothing measurable (METR, 2025-06-05) |
| `not ready` is never implemented, whatever a prompt says | #262 and #270 were implemented while `not ready`; #260 followed a wave prompt over its brief | — |
| Stop on a newer body or after three failed fixes | #264: the body gained a merged duplicate five minutes before the handoff, which missed it | Failed agent runs are 13–83% longer than successful ones and loop (2511.00197) |
| The merger reruns Verify and a reviewer sees only the issue and diff | Every change reviewed independently in the 10-22 and 10-25 waves came back with a finding; 13 closes after 10-25 had no review round | Self-correction without an external check lowers accuracy (2310.01798); a comment claiming correctness swings an LLM judge by about 16 points (2505.16222); 29.6% of test-passing SWE-bench patches behave differently from the reference fix (2503.15223) |
| Report names the executor model; BLOCKED is posted on the issue | No handoff since #216 names its model and no BLOCKED report reached an issue, so brief quality for small models cannot be measured from the repository | A plan from a strong model lifts a mid-size executor but not one below a capability floor (2303.06689; 2606.20629) |
| Hard rules are enforced by the hook, the skill stays short | The skill auto-load (5d29c6b47) followed a trigger silently lost to a YAML `#` | Rules that must always hold belong in hooks; prose rules are guidelines the agent may skip (Claude Code best practices). LLM-written context files cost 20–23% more and did not raise success (2602.11988) |

## Changing a rule

1. Name the incident or measurement the change answers, and add its row here in the same commit.
2. Prefer a hook check over more prose: a rule an agent can break silently belongs in `scripts/issue-skill-hook.sh` with a case in `scripts/test-issue-skill-hook.sh`.
3. Do not paraphrase the rules for a smaller model: in 2607.03048 skills rewritten by an LLM lowered a small model's success from 42.5% to 29–38%.
4. Bump `Rules revision:` in `.claude/skills/github-issues/SKILL.md` so running sessions reload it.

To compare two versions of the rules, replay a fixed set of past issues whose outcome is known (for example #227, #238, #258, #264, #266) with each version: write the brief, hand it to the same executor model three times in clean worktrees, and grade with scripts (the hook, Verify, the hidden regression test from the real fix). Report how many tasks pass all three runs, not the average: at 75% per run, three in a row is 42%. With 15 tasks a difference under about 20 points is noise unless the same tasks flip.

## Sources

- 2303.06689 Self-planning code generation · 2309.12499 CodePlan · 2310.01798 LLMs cannot self-correct reasoning yet · 2402.13521 TDD for code generation · 2407.01489 Agentless · 2411.10213 (issue resolution failure study) · 2503.15223 Are "solved issues" really solved · 2505.16222 Don't judge code by its cover · 2507.11538 IFScale · 2509.16941 SWE-Bench Pro · 2510.20270 ImpossibleBench · 2511.00197 Understanding code agent behaviour · 2512.21426 What makes a GitHub issue ready for Copilot · 2602.11988 Evaluating AGENTS.md · 2606.20629 AgentCARD · 2607.03048 (skill compression) · 2608.09072 SWE-RPG (all arXiv)
- METR: [recent reward hacking](https://metr.org/blog/2025-06-05-recent-reward-hacking/), [time horizons and PR mergeability](https://metr.org/blog/2025-08-12-research-update-towards-reconciling-slowdown-with-time-horizons/)
- [Claude Code best practices](https://code.claude.com/docs/en/best-practices), [skill authoring best practices](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices), [SWE-bench Verified annotation guide](https://cdn.openai.com/introducing-swe-bench-verified/swe-b-annotation-instructions.pdf), [Aider unified diffs](https://aider.chat/docs/unified-diffs.html)
