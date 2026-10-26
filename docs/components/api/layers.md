# Layer catalog

The `layers` table (`packages/db/src/schema/layers.ts`, served by `GET /api/v1/layers`) lists the Squad layers the map picker can send to the game. It feeds the set-next / change-now pickers and the lookups that turn the layer id the game reports into a map and gamemode (`GET /api/v1/servers/:id/map`, the seeding tracker).

## One identity: `name` is the Squad layer id

| Column | Holds | Example |
|---|---|---|
| `name` | The raw Squad layer id, unique. Sent to the game by `AdminChangeLayer` / `AdminSetNextLayer`, written in `LayerRotation.cfg`, and what `ShowNextMap` / `ShowServerInfo` report. | `Kohat_RAAS_v2`, `AlBasrah_AAS_v3_CL`, `JensensRange_ADF-PLAAGF` |
| `map` | The map's name for people. | `Kohat`, `Al Basrah`, `Fool's Road` |
| `gamemode` | The `gamemode` field of the layer list, not a token of the id. | `RAAS`, `TerritoryControl` (the id `Chora_TC_v1` says `TC`) |
| `version` | Everything after the second underscore of the id. | `v1`, `v3_CL`, `v1_WP` |
| `is_seed` | `gamemode = 'Seed'`. | |

There is no second column for the id (rejected in #263: two columns for one identity, while every lookup changes anyway). Ids are single tokens of `[A-Za-z0-9_-]` with no space or apostrophe. The worker refuses anything else (`RCON_LAYER_ID_PATTERN` in `packages/shared-types/src/rcon-commands.ts`, applied by `apps/workers/src/rcon/commands.ts`), the automation-rule validation refuses it for `AdminChangeLayer` / `AdminSetNextLayer` rules, and `POST /api/v1/servers/:serverId/map/{next,change}` look the posted `layer` up in `layers.name` only (404 `unknown_layer` otherwise). The picker shows `map + gamemode + version` («Kohat RAAS v2») and posts `name`. The current/next-map widget of the server page labels a layer the same way (`GET /api/v1/servers/:id/map` returns `version` next to `map` and `gamemode`) with the id underneath; a layer the catalog does not list shows its raw id.

`map` is the part of the list's `mapName` that the id spells: the shortest run of leading words of `mapName` that equals the id's first token ignoring case, spaces and apostrophes. So `Kohat_RAAS_v1` has map `Kohat` although the list says `Kohat Toi`, `Sumari_AAS_v1` has `Sumari` (list: `Sumari Bala`), and `AlBasrah_*` keeps `Al Basrah`. The short names are not the keys of the map art: `mapImageSrc` (`apps/web/src/lib/squad-assets.ts`) finds the image of `Kohat`, `Sumari` and `Al Basrah` but not of `Lashkar`, whose image is `Lashkar_Valley` (`mapImageSrc('Lashkar')` is `null`). `layers.map` is not fed to `MapArt` at all: the server cards pass it the A2S `map` string, and the widget shows no map art.

## Automation rules saved with a display name

`AdminChangeLayer` / `AdminSetNextLayer` automation rules stored before this change may carry a display name (`Narva RAAS v1`). The rule schema now refuses such an argument, so the engine skips the rule when its condition matches: it neither fires nor crashes. The skip is visible in two places:

* the automation and log-ingest workers log a warning `automation rule skipped: its action no longer validates, save the rule again` with the rule id, name and the validator message, at most once per hour per rule and process;
* `POST /api/v1/automation-rules/:id/dry-run` answers 400 `{ "error": "invalid_action", "detail": ... }` instead of recording a `no_match` run.

Re-save such a rule with a layer id (`PUT /api/v1/automation-rules/:id`); nothing rewrites stored rules automatically. See [worker-automation troubleshooting](../workers/automation/troubleshooting.md).

## What migration 0167 does

`0167_layers_raw_ids.sql` runs `DELETE FROM layers` and inserts the 209 playable layers of Squad 10.6 (`depot_version = 'SquadLayerList 472ece8fa7d9'`, the first 12 hex digits of the pinned commit in the table below, `teams = '{}'`: the list carries faction setups per layer, the panel does not read them yet). Nothing references `layers`.

* The 24 seed rows of migration 0042 are gone. None of their names is a Squad layer id; 7 name no layer of 10.6 at all (`Yehorivka RAAS v11`, `Belaya Pass RAAS v1`, the `Narva`, `Belaya`, `Gorodok` and `Yehorivka` seed layers and `Tallil Outskirts Destruction v1`).
* A row added to `layers` by hand (the catalog has no write API, so only by SQL) is deleted as well and has to be added again under its id.
* Same columns as before, so the release before 0167 keeps working against the migrated table; it only finds different strings. Re-running the migration ends with the same 209 rows.

To renumber the migration when another branch takes 0167, touch exactly: `packages/db/drizzle/0167_layers_raw_ids.sql` (file name), the matching entry of `packages/db/drizzle/meta/_journal.json` (`idx`, `tag`, a `when` later than the previous entry), `packages/db/drizzle/meta/<idx>_snapshot.json` (file name and its `id` / `prevId`, or drop the snapshot and run `pnpm db:generate layers_raw_ids --custom` again), and the number in this file, `docs/operations/migrations.md` and `docs/architecture/decisions.md`. The migration test finds the file by slug, so it needs no change.

## Where the ids come from, and how two sources compare

The id source was settled by comparing two independent lists.

| Source | Layers |
|---|---|
| `fantinodavide/SquadLayerList` `layers.json`, commit `472ece8fa7d954f2932f6d45e812ee040192b2a2` ("Squad 10.6: Layers update", 2026-10-03), the list SquadJS pulls | 277 layers; 209 playable after dropping the `Training` (34), `Fireteam` (31), `Tutorial` (2) and `Lobby` (1) game modes |
| Data read from the game client, Steam app 393380, build `26005399` (depot 393381, `BP_SQLayer_C` assets; the export is described in [game-assets.md](../web/game-assets.md)) | 292 layer assets; 221 are `kind = gameplay` |

Compared by id: all 209 playable layers of the list exist in the client as gameplay layers with the same gamemode, and the 14 seed layers are the same 14. The client has 12 more gameplay assets that the list has no playable entry for: 8 `JensensRange_Training_*`, 2 `PacificProvingGrounds_*-*` and 2 `Tutorial_*` layers, all of game mode `Training` or `Tutorial`, which no map vote offers. The 277 of the first row is the unfiltered list, not a count of playable layers. The owner's servers run Squad 10.6.2 and the client is build `26005399`; the two sources agree on every seeded row.

Regenerate the seed (a throwaway script outside the repository) by taking `.Maps[]` of the pinned `layers.json` whose `gamemode` is not `Training`, `Fireteam`, `Tutorial` or `Lobby`, and mapping `rawName` to `name`, `gamemode` to `gamemode`, the part after the second underscore of `rawName` to `version`, `gamemode = 'Seed'` to `is_seed` and `mapName` to `map` by the rule above; check the ids against `layers.tsv` of a client export. Nothing refreshes the table on its own: a Squad update needs a new migration.

## Not verified

* **Whether the game rejects a spaced name.** The panel sent `AdminSetNextLayer Gorodok RAAS v1` for every pick before this change. That the game answers an unknown-layer error to it (and the panel then showed success, see #182) is a hypothesis: a capture on the Training server would settle it. The fix does not depend on the answer, because ids are what the game prints and `LayerRotation.cfg` lists.
* **That every seeded id loads on 10.6.2.** The ids come from the list for 10.6 and the client of build `26005399`; none was sent to a running server.
