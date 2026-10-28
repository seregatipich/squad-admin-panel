# Remediation findings catalogue (traceability)

Every finding of the 2026-10-27 architecture audit (6 module reviews), the 2026-10-28 complexity review (3 reviews + knip + Biome) and every GitHub issue open at baseline `33d6699c6`, each mapped to the task that closes it. H01 imports this file into `docs/development/remediation/findings.md` and into `tasks.json` (`sources[]` of each task). Z0 fails if any row has no `done` task.

## A-API — API module audit
| ID | Finding | Task |
|---|---|---|
| A-API-1 | Routes are the service layer (107/122 route files query the DB; ~650 queries in routes vs ~145 in lib) | T30 |
| A-API-2 | Flat `lib` grab-bag; 9 route→route imports; 3 lib→plugins imports; `FastifyInstance` passed as service locator | T30, T33 |
| A-API-3 | Install, depot update run as detached promises; in-memory progress | T17 |
| A-API-4 | Reconciler, sweep, heartbeat watch, session prune in API plugins with process state and no lease | T17 |
| A-API-5a | Moderation: RCON first, ledger after; Discord notification XADD best-effort and lost | T13 |
| A-API-5b | Audit written after the response; only 21 in-transaction audits vs ~159 audited routes | T14 |
| A-API-5c | `softDeleteServer` holds `lockTx` idle across bridge IO (60 s idle timeout) | T06 |
| A-API-5d | `server-configs/write.ts` holds a transaction and advisory lock across bridge `fileRead`/`fileAtomicWrite` | T06 (T06.4) |
| A-API-6 | Two RCON paths; codec implemented twice; worker-then-direct block pasted | T12 |
| A-API-7a | `lib/audit.ts` duplicates `@squad/db` audit-append | T14 |
| A-API-7b | Redis key literals in several places | T19 |
| A-API-7c | `lib/steam-friends.ts` calls Steam directly, bypassing `@squad/steam-api` | T32 |
| A-API-7d | Match outcome rule spread over four places | T19 |
| A-API-8 | Responses not machine-readable (`response:` in 7 route files); web hand-writes types | T28 |
| A-API-9 | `map.md` drift | T40 |

## A-WRK — workers and messaging audit
| ID | Finding | Task |
|---|---|---|
| A-WRK-1a | log-ingest monolith: fire-and-forget `onLine` side effects, no per-server isolation | T31 (T31.7) |
| A-WRK-1b | Heartbeat gate excludes the tails; a dead tail does not make the worker unhealthy | T31 (T31.8) |
| A-WRK-1c | Head-of-line blocking across servers in `runStreamConsumer` | T16 |
| A-WRK-1d | No lease primitive; a second replica would double-run | T17 |
| A-WRK-2 | RNSquadJS cut-over drops most behaviour (4 event types, random ids, `ip: null`) | T42, T44, T45 |
| A-WRK-3 | No durable log cursor | T07 |
| A-WRK-4 | Events dual-written; three publish paths | T13 |
| A-WRK-5a | Payload schemas cover 26/32 types; `version` decorative; closed enum drops new types | T24 |
| A-WRK-5b | `LIVE_BUS_CHANNEL` redefined in 6 places; untyped live publishing in workers | T13 |
| A-WRK-6a | Dedup set after side effect: crash window re-runs non-idempotent handlers (Discord double post) | T15 (T15.4) |
| A-WRK-6b | Discord gives up after 10 attempts and acks (silent drop) | T15 |
| A-WRK-6c | DLQ write-only; no lag/pending/DLQ metrics | T15 |
| A-WRK-6d | `MAXLEN ~10000` trims unread entries silently | T15 (T15.5) |
| A-WRK-6e | Redis is one failure domain for events, commands, caches and logs | T39 (T39.5) |
| A-WRK-7 | Four RCON request/reply clients; deadline field missing on worker producers | T12 |
| A-WRK-8a | `presence-daily` overlap allowed; scheduler retry state in-process | T17 |
| A-WRK-8b | Catch-up only yesterday+today | T20 |
| A-WRK-8c | Two near-identical expirers | T31 |
| A-WRK-8d | Two writers of the leaderboard table; cache prefix duplicated | T19 |
| A-WRK-9 | `players` written from ~23 places; identity upsert twice with different rules | T18 |
| A-WRK-10 | Hand-rolled consumer loops (config-sync, rcon commands, diag-flush); stale comment in `server-poller.ts` | T16, T31 |

## A-DB — data layer audit
| ID | Finding | Task |
|---|---|---|
| A-DB-1 | No table ownership; DB as integration layer | T18 |
| A-DB-2 | Derived data partly not rebuildable; reconcile not scheduled; no `combat_events.event_id` | T20 |
| A-DB-3a | Teamkill rule in four copies | T19 |
| A-DB-3b | One combat fact stored three times (events JSON, `combat_events`, dossier) | T20 (T20.4) |
| A-DB-4a | `events` overloaded and mutated (bans_cfg state, runbook UPDATEs) | T21 |
| A-DB-4b | `events.server_id` FK declared in schema but documented as not enforced on the partitioned parent | T21 (T21.3) |
| A-DB-5a | `@squad/db` holds business logic; README says it does not | T26 |
| A-DB-5b | No query layer; duplicated queries (player name matching in 7 files, `CHAT_SCOPES` twice) | T18, T19 |
| A-DB-6 | Ban state derived from six stores per request | T22 |
| A-DB-7a | Retention opt-in: `combat_events`, `chat_messages`, `player_sessions` kept forever | T23b (P7) |
| A-DB-7b | 11 indexes on `combat_events`; unused indexes unmeasured | T23b |
| A-DB-7c | Partition rotation in a worker; pg_partman assumed but never installed; DEFAULT partitions as rescue | T23b |
| A-DB-8a | No enums; CHECK lists re-typed instead of generated from TS constants | T23c |
| A-DB-8b | 57 unindexed FKs; 9 CHECKs left `NOT VALID` | T23c |
| A-DB-8c | 17 schemaless JSONB columns | T23c |
| A-DB-8d | `players` mixes identity, role membership, Steam snapshot, playtime, last IP; three permission mechanisms on roles | T23d |
| A-DB-9 | Reference data (layers, vehicles) loaded by DDL migrations | T23 |
| A-DB-10 | `audit_log` chain-wide advisory lock is a global serialization point | T14 (T14.4) |

## A-WEB — web audit
| ID | Finding | Task |
|---|---|---|
| A-WEB-1 | API contract hand-mirrored; `parse` used ~11 times; ~132 local DTO types (#306) | T28 |
| A-WEB-2 | No server-state layer: `/api/v1/servers` fetched in 21 files; 7+ dashboard pollers; manual invalidation | T34 |
| A-WEB-3 | Oversized components; duplicated formatters (#300, #305) | T36 |
| A-WEB-4 | 52/64 pages client-only; metadata-only shim layouts | T37 |
| A-WEB-5 | Permissions as strings (#307); page gates on 5 pages only | T35 |
| A-WEB-6a | Three error idioms; ad-hoc 403 handling in 58 files | T34 (T34.6) |
| A-WEB-6b | 3 raw `fetch(`, 4 raw `WebSocket`s | T34 |
| A-WEB-6c | Loaders without abort let stale responses overwrite state (#304) | T34 (T34.7) |
| A-WEB-7 | No refresh on live-bus reconnect; README hook names stale; direct `getLiveBus()` use | T34, T40 |
| A-WEB-8 | Hardcoded Russian strings outside the dictionary | not doing (Decision 7) |
| A-WEB-9 | Duplicated widgets (`ServerOption` ×20, two `AddMemberModal`, `Row`, `Field`) | T34, T36 |
| A-WEB-10 | Docs drift (web README) | T40 |

## A-BR — bridge, packages, infrastructure audit
| ID | Finding | Task |
|---|---|---|
| A-BR-1 | Bridge cannot tell callers apart | T09 |
| A-BR-2 | Root daemon runs repo-controlled scripts | T08 |
| A-BR-3 | Go/TS share names, not payload contracts; `client.ts` wrappers untested | T27 |
| A-BR-4 | `shared-config` and `shared-types` dumping grounds; misnamed `SQUAD_APP_ID` | T26 |
| A-BR-5 | Single host baked in; external-server parallel path (56 branches) | T49 |
| A-BR-6 | Product logic in the root daemon (log retention days, Squad launch line, disk accounting) | T32 |
| A-BR-7a | Install keeps secrets in env and on the Redis command line; 17 image builds | T11 |
| A-BR-7b | Stand entrypoint exports file secrets back into the process environment | T11 (T11.5) |
| A-BR-7c | `systemd` installed in every worker image for one worker | T39 (T39.4) |
| A-BR-7d | Memory limits above host memory; pool budget hand-computed; ops script helpers duplicated | T39 |
| A-BR-8a | Correlation id lost at the bridge; no worker healthchecks | T38 |
| A-BR-8b | Bridge logs reach the DB only through a fragile journal mount | T38 (T38.4) |
| A-BR-8c | `/metrics` exists while docs say "No Prometheus" | T40 |
| A-BR-9 | Wide RPC surface; `host_agent_restart` open to every peer | T09 |
| A-BR-10a | `worker-rcon` on the host network forces Postgres/Redis onto host loopback; game containers can reach Postgres | T39 (T39.6) |
| A-BR-10b | Install bind mounts vs stand named volumes | T11 |

## A-X — cross-cutting audit
| ID | Finding | Task |
|---|---|---|
| A-X-1 | `map.md` contradicts the code in 6 places; phantom `stats` worker | T40 |
| A-X-2 | Import cycles (schema servers↔config-versions; ban-sync adapters) | T33 |
| A-X-3 | API layering (route→route imports, lib→plugins) (#299) | T30 |
| A-X-4 | 227 test files import `packages/db/test/helpers` by relative path | T26 |
| A-X-5 | Only workers have a boundary test | T30, T33 |
| A-X-6 | Unused dev dependency `@squad/shared-types` in `packages/db` | T33 |
| A-X-7 | God modules (`moderation-actions.ts`, `server-poller.ts`, `persist.ts`, `combat/store.ts`, `rcon/commands.ts`, `log-ingest/index.ts`) | T16, T18, T20, T30, T31 |
| A-X-8 | Roster payload defined three times; UUID regex ×8 | T25 |
| A-X-9 | No folder or naming convention for integration tests; 18 hand-rolled `waitFor` helpers (#301) | T33 (T33.5) |
| A-X-10 | `shared-types/api.ts` partial; `diag-flush` doc naming; web `lib/format.ts` imports a component | T28, T40, T36 |

## K — complexity review (2026-10-28)
| ID | Finding | Task |
|---|---|---|
| K-API-1 | `sendRcon()` single client; 27 outcome decodings | T12 |
| K-API-2 | 5–6 RCON status/roster cache parsers | T25 |
| K-API-3 | Audit helper duplicate | T14 |
| K-API-4 | Field-by-field `set()` copies; re-reads after writes; role read 4×; duplicate credential reads | T29 |
| K-API-5 | Finished-migration shims; two not-found classifiers | T29 |
| K-API-6 | Dead launch settings; two settings serializers | T29 |
| K-API-7 | Inline cache and rate limit (fails open) in leaderboards/dossier | T29 |
| K-API-8 | Role flags spelled 15×; two privilege-ceiling engines | T29 |
| K-API-9 | Ban permission computed three ways (#292) | T10 |
| K-API-10 | Discord interactions one 175-line handler | T29 |
| K-API-11 | Dead branches in stop, messaging, interactions | T29 |
| K-API-12 | `unbanPlayerOnServer` 60-line docstring; Russian code comments (#302) | T30 |
| K-API-13 | 403 responses carry `required` in three shapes (#303) | T29 (T29.9) |
| K-WRK-1 | `handleMessage` complexity 63; seat model mixed in | T31 |
| K-WRK-2 | Dead log-file chat and `!report` path | T03, T31 |
| K-WRK-3 | `RconCommandQueue` own loop; triple dedup | T16 |
| K-WRK-4 | ~10 identity lookups; arbitrary-row `or(...).limit(1)` | T18 |
| K-WRK-5 | Hand-built envelopes ×9; `'live-bus'` literal ×12 | T13 |
| K-WRK-6 | Each consumer builds its own blocking connection; 15 s timeouts | T16 |
| K-WRK-7 | `ServerPoller` abstract class with one subclass; duplicated reads | T31 |
| K-WRK-8 | config-sync own loop | T16 |
| K-WRK-9 | diag-flush rebuilds the worker lifecycle | T31 |
| K-WRK-10 | Two expirers; forwarding deps factories | T31 |
| K-WRK-11 | Re-export files, barrels, swallowing try/catch, unused kit options | T31 |
| K-PKG-1 | cron5 two day-matchers disagree (#308) | T04 |
| K-PKG-2 | Dossier aggregate dead mode, dual executor, repeated SQL | T19 |
| K-PKG-3 | Audit duplicate | T14 |
| K-PKG-4 | Two hand-written ReDoS analysers | T32 |
| K-PKG-5 | Test-only exports and misleading constants | T26, T33 |
| K-PKG-6 | RCON queue-and-wait ×3 | T12 |
| K-PKG-7 | 17 hand-listed subpath exports | T26 |
| K-PKG-8 | `fetchSteamProfiles`/`fetchSteamBans` clones | T32 |
| K-PKG-9 | Forwarding banname matcher; double compile | T32 |
| K-PKG-10 | Go: param struct copies, two size parsers, two reclaimed scanners, write allowlist twice, stale package doc | T27, T32 |
| K-PKG-11 | Unused `BridgeClient` circuit breaker | T32 |
| K-PKG-12 | Three redaction layers on the API log path | T32 |
| K-PKG-13 | One-off repair CLIs in the runtime barrel | T33 |
| K-KNIP | 25 local-only exports, 259 unused type exports | T33 |
| K-CC | 179 functions above cognitive complexity 15 | T29–T33 (ratchet to ≤ 60) |

## I — GitHub issues open at baseline
| Issue | Task | Note |
|---|---|---|
| #150 | Y | Steam login/CSRF on a non-canonical host |
| #151 | Y | lefthook on Windows |
| #152 | T11 | |
| #157 | Z0 | umbrella: each remaining item mapped or closed |
| #159 | H03 | Stryker on Vitest 5: upgrade if fixed upstream, otherwise the only allowed external exception (recorded) |
| #171, #181, #184, #193, #195 | Y (parser/dossier) | combat and vehicle data correctness; Training captures now allowed |
| #175 | T49 | external servers disappear |
| #176 | Y (P8) | cause of the 2026-10-16 crash: read-only analysis of host crash files |
| #182 | T12 | |
| #185 | T12 | journal landed; close after T12 keeps it |
| #186, #224, #286, #291 | Y | ghost matches and stand data repair |
| #189 | Y | message templates on the schedule page and broadcast composer |
| #194 | T12 | pause landed; close after T12 keeps it |
| #203 | Y | config restore overwrites the managed segment |
| #211, #247 | H07, Y | flakes |
| #223, #279, #284, #285, #287, #290, #230, #240, #245, #234 | Y (Training) | live captures and checks, now pre-approved on Training |
| #225, #232 | Y (P8) | read-only measurements on production data |
| #231 | Y | unban live check on a container server |
| #237 | Y (P8) | Rcon.cfg mode on installed servers |
| #241, #297 | Y | weapon icons and client-asset export |
| #243, #244 | Y | CI host stall check and memory exhaustion (tk104) |
| #260, #289 | T23 | |
| #274 | Y | nightly restart recorded as `server.stopped` (observation via stand DB) |
| #275, #276, #277 | Y | stand data repairs |
| #278 | Y (P8) | ufw RCON rules open to Anywhere |
| #280 | T49 | |
| #292 | T10 | |
| #293 | Y | boot-time docker prune deletes CI networks |
| #299 | T30 | |
| #300, #305 | T36 | |
| #301 | T33 | |
| #302 | T30 | |
| #303 | T29 | |
| #304 | T34 | |
| #306 | T28 | |
| #307 | T35 | |
| #308 | T04 | |
