'use client';

import { EmptyState, Table, TableBody, TableHead, TableRow, Td, Th } from '@/components/ui';
import {
  DAMAGE_UNAVAILABLE_HINT,
  type DossierVehicle,
  type DossierVehicleKill,
  formatDamage,
  LIFETIME_ONLY_NOTE,
  vehicleDisplayName,
  vehicleTitle,
} from './dossier';
import { GameAssetIcon } from './GameAssetIcon';
import { LogSourceEmptyState, type LogSourceServer } from './LogSourceNotice';

/**
 * «Техника» tab: «На технике» from `vehicles` and
 * «Уничтожено» from `vehicle_kills`.
 *
 * A catalogued row shows the vehicle's Russian display name and carries the raw
 * asset id in its `title`; an uncatalogued row shows the raw asset id and is
 * titled {@link VEHICLE_UNCATALOGUED_HINT}. Both aggregates are lifetime-only,
 * so the header states {@link LIFETIME_ONLY_NOTE}.
 *
 * @param vehicles Rows the player drove/crewed.
 * @param vehicleKills Rows the player destroyed.
 * @param logSourceServers External servers in the viewed scope; one whose SquadGame.log feed is
 *   down replaces the empty text with the log source explanation.
 * @param logSourceShared The aggregate spans all servers, so the notice must not attribute them to the player.
 */
export function DossierVehiclesTab({
  vehicles,
  vehicleKills,
  logSourceServers = [],
  logSourceShared = false,
}: {
  vehicles: readonly DossierVehicle[];
  vehicleKills: readonly DossierVehicleKill[];
  logSourceServers?: readonly LogSourceServer[];
  logSourceShared?: boolean;
}) {
  if (vehicles.length === 0 && vehicleKills.length === 0) {
    return (
      <LogSourceEmptyState
        servers={logSourceServers}
        shared={logSourceShared}
        fallback={
          <EmptyState
            title="Нет данных по технике."
            description="Панель не получила ни одного события с техникой."
          />
        }
      />
    );
  }

  return (
    <div className="space-y-6">
      <p className="text-xs text-ink-3">{LIFETIME_ONLY_NOTE}</p>

      {vehicles.length > 0 ? (
        <section className="space-y-2">
          <h3 className="text-[13px] font-semibold text-ink">На технике</h3>
          <Table ariaLabel="Техника, на которой играл игрок">
            <TableHead sticky={false}>
              <tr>
                <Th>Техника</Th>
                <Th align="right">Убийства</Th>
                <Th align="right">Урон</Th>
              </tr>
            </TableHead>
            <TableBody>
              {vehicles.map((row) => (
                <TableRow key={row.vehicle_asset_id}>
                  <Td>
                    <span className="flex items-center gap-2" title={vehicleTitle(row)}>
                      <GameAssetIcon
                        kind="vehicle"
                        asset={row.catalog_asset_id ?? row.vehicle_asset_id}
                        vehicleClass={row.vehicle_class}
                      />
                      {vehicleDisplayName(row)}
                    </span>
                  </Td>
                  <Td numeric>{row.kills}</Td>
                  <Td numeric>
                    {row.damage === null ? (
                      <span title={DAMAGE_UNAVAILABLE_HINT}>{formatDamage(row.damage)}</span>
                    ) : (
                      formatDamage(row.damage)
                    )}
                  </Td>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      ) : null}

      {vehicleKills.length > 0 ? (
        <section className="space-y-2">
          <h3 className="text-[13px] font-semibold text-ink">Уничтожено</h3>
          <Table ariaLabel="Техника, уничтоженная игроком">
            <TableHead sticky={false}>
              <tr>
                <Th>Техника</Th>
                <Th>Оружие</Th>
                <Th align="right">Уничтожено</Th>
              </tr>
            </TableHead>
            <TableBody>
              {vehicleKills.map((row) => (
                <TableRow key={`${row.victim_vehicle_asset_id}:${row.weapon}`}>
                  <Td>
                    <span
                      className="flex items-center gap-2"
                      title={vehicleTitle({
                        vehicle_asset_id: row.victim_vehicle_asset_id,
                        unlocalized: row.unlocalized,
                      })}
                    >
                      <GameAssetIcon
                        kind="vehicle"
                        asset={row.catalog_asset_id ?? row.victim_vehicle_asset_id}
                        vehicleClass={row.vehicle_class}
                      />
                      {vehicleDisplayName({
                        ...row,
                        vehicle_asset_id: row.victim_vehicle_asset_id,
                      })}
                    </span>
                  </Td>
                  <Td>
                    <span className="flex items-center gap-2">
                      <GameAssetIcon kind="weapon" asset={row.weapon} />
                      <span className="font-mono">{row.weapon}</span>
                    </span>
                  </Td>
                  <Td numeric>{row.destroyed_count}</Td>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      ) : null}
    </div>
  );
}
