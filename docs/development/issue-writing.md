# Writing issues

Applies to every contributor and every coding agent, including agents that are handed one issue to write. An issue is not a note about a symptom: it carries the best available solution, reached by the analysis below. Go **deeper** on the problem; do not widen its scope. Completion evidence for closing an issue is a separate procedure: [completion-evidence.md](./completion-evidence.md).

## Before filing: think through four points

Do the research; do not guess. Read the sources yourself and cite them.

1. **Expert view.** What would a leading specialist in this exact area do that the reporter is not asking for or is missing? Name the gaps: failure modes nobody checked, measurements that were never taken, neighbouring defects the same root cause explains, operational and rollback concerns.
2. **Primary sources.** The rawest data and materials a specialist would use instead of pre-digested summaries: the code and tests at the exact revision, raw logs and traces, database rows, vendor or protocol specifications, official documentation for the installed version, captured responses. Cite paths, line ranges, queries and URLs, and keep verified facts apart from assumptions.
3. **Methods and tools.** The concrete best methods and tools to resolve it (reproduction harness, profiler, mutation testing, contract tests, benchmarks, static analysis, migration dry run, and so on) and why each fits. Prefer what the repository already uses; justify any new dependency.
4. **Independent evidence.** The evidence that would prove the result correct without relying on the author or on the reviewing agent: failing-before and passing-after tests, tool-generated measurements, CI run ids, raw before/after captures, results on a real environment, an external reference, a reviewer who sees only the diff. State the acceptance criteria in terms of that evidence.

## What the issue contains

* **Recommended solution**: the best solution, or ranked options with trade-offs and a recommendation, not only the problem.
* Summary, reproduction steps, observed and expected behavior, suspected root cause, relevant logs and evidence, affected files with verified paths and lines, next steps.
* **Expert view**, **Primary sources**, **Methods and tools**, **Independent evidence and acceptance criteria** as explicit sections.
* A clear split between **verified** facts and **hypotheses**.
* A short out-of-scope list for separate findings; a separate finding that deserves its own issue gets its own issue.

## Hygiene

* English. Search for duplicates first and add to an existing open issue instead of filing a second one.
* No secrets, credentials, production addresses or personal data (player names, EOS or Steam ids, game-server addresses and ports).
* Never gather evidence by probing production game servers; use read-only database queries, logs, code, or the test server.
* Labels from the repository's existing set; one concern per issue.
