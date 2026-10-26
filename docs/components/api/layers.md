# Layer catalog

The `layers` table (`packages/db/src/schema/layers.ts`, served by `GET /api/v1/layers`) lists the Squad layers the map picker can send to the game. It feeds the set-next / change-now pickers and the lookups that turn the layer id the game reports into a map and gamemode (`GET /api/v1/servers/:id/map`, the seeding tracker).

## Two names, one id

| Column | Holds | Used for |
|---|---|---|
| `layer_id` | The Squad layer id, e.g. `Kohat_RAAS_v2`, `AlBasrah_AAS_v3_CL`, `JensensRange_ADF-PLAAGF`. Unique. `NULL` only on a legacy row that names no layer of the game. | Everything the game sees: `AdminChangeLayer`, `AdminSetNextLayer`, `LayerRotation.cfg`, and every lookup of what `ShowNextMap` / `ShowServerInfo` report. |
| `name` | A display name for people, e.g. `Kohat Toi RAAS v2`. Unique. Never sent to the game. | The picker label and search. The game's match log prints the same style (`on layer Harju RAAS v1`), which is why `matches.layer` holds display names. |

Ids are single tokens of `[A-Za-z0-9_-]`: none contains a space or an apostrophe. The worker refuses anything else (`LAYER_NAME_PATTERN` in `apps/workers/src/rcon/commands.ts`), and the routes `POST /api/v1/servers/:serverId/map/{next,change}` look the posted `layer` up by `layer_id` only (404 `unknown_layer` for a display name). `map` is the map's display name (`Kohat Toi`, `Sanxian Islands`), `gamemode` the `gamemode` field of the list (`TerritoryControl`, not the `TC` token of the id) and `version` everything after the second underscore (`v1`, `v3_CL`, `v1_WP`).

## What migration 0167 seeds

`0167_layer_ids.sql` adds `layer_id` (nullable, unique) and upserts the 209 playable layers of Squad 10.6 (`depot_version = 'SquadLayerList 472ece8fa7d9'`):

* 17 of the 24 rows of migration 0042 are matched by their display name and keep their uuid, name and `teams`; they gain the id and the 10.6 map, gamemode and version.
* 192 rows are inserted; `teams` is `{}` (the list carries faction setups per layer, the panel does not read them yet).
* The 7 legacy rows that name no layer of 10.6 (`Yehorivka RAAS v11`, `Belaya Pass RAAS v1`, `Tallil Outskirts Destruction v1` and the `Narva`, `Belaya`, `Gorodok` and `Yehorivka` seed layers) stay with `layer_id = NULL` and `deprecated = true`. The picker does not offer a row without an id.

The release before 0167 never selects `layer_id` and `name` keeps its meaning, so rolling back the application against the migrated schema leaves the catalog exactly as broken as it was, not worse.

## Where the ids come from, and how two sources compare

The id source was settled by comparing two independent lists.

| Source | Layers |
|---|---|
| `fantinodavide/SquadLayerList` `layers.json`, commit `472ece8fa7d954f2932f6d45e812ee040192b2a2` ("Squad 10.6: Layers update", 2026-10-03), the list SquadJS pulls | 277 layers; 209 playable after dropping the `Training` (34), `Fireteam` (31), `Tutorial` (2) and `Lobby` (1) game modes |
| Data read from the game client, Steam app 393380, build `26005399` (depot 393381, `BP_SQLayer_C` assets; the export is described in [game-assets.md](../web/game-assets.md)) | 292 layer assets; 221 are `kind = gameplay` |

Compared by id: all 209 playable layers of the list exist in the client as gameplay layers with the same gamemode, and the 14 seed layers are the same 14. The client has 12 more gameplay assets that the list has no playable entry for: 8 `JensensRange_Training_*`, 2 `PacificProvingGrounds_*-*` and 2 `Tutorial_*` layers, all of game mode `Training` or `Tutorial`, which no map vote offers. The owner's earlier figure of 277 is the unfiltered list, not a count of playable layers. The owner's servers run Squad 10.6.2 and the client is build `26005399`; the two sources agree on every seeded row, so the catalog uses the ids present in both.

Regenerate the seed (a throwaway script outside the repository) by taking `.Maps[]` of the pinned `layers.json` whose `gamemode` is not `Training`, `Fireteam`, `Tutorial` or `Lobby`, and mapping `rawName` to `layer_id`, `mapName` to `map`, `gamemode` to `gamemode`, the part after the second underscore of `rawName` to `version` and `gamemode = 'Seed'` to `is_seed`; check the result against `layers.tsv` of a client export by `layer_id`. Nothing refreshes the table on its own: a Squad update needs a new migration.

## Not verified

* **Whether the game rejects a display name.** The panel sent `AdminSetNextLayer Gorodok RAAS v1` for every pick before this change. That the game answers an unknown-layer error to a spaced name (and the panel then showed success, see #182) is a hypothesis: a capture on the Training server would settle it. The fix does not depend on the answer, because ids are what the game prints and `LayerRotation.cfg` lists.
* **That every seeded id loads on 10.6.2.** The ids come from the list for 10.6 and the client of build `26005399`; none was sent to a running server.
