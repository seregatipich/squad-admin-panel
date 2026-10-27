'use client';

import { EmptyState, Table, TableBody, TableHead, TableRow, Td, Th } from '@/components/ui';
import { formatDateTimeRu } from '@/lib/format';
import { type DossierKit, formatPlayTime, sortKits } from './dossier';
import { LogSourceEmptyState, type LogSourceServer } from './LogSourceNotice';

/** `—` for a never-played kit, otherwise the shared date-time format. */
function formatKitDate(iso: string | null): string {
  return formatDateTimeRu(iso);
}

/**
 * «Киты» tab: kit → played time → last played, longest first.
 *
 * @param kits Kit rows for the selected server, summed across servers for «Все серверы».
 */
export function DossierKitsTab({
  kits,
  logSourceServers = [],
}: {
  kits: readonly DossierKit[];
  logSourceServers?: readonly LogSourceServer[];
}) {
  if (kits.length === 0) {
    return (
      <LogSourceEmptyState
        servers={logSourceServers}
        fallback={
          <EmptyState
            title="Нет данных по китам."
            description="Панель не получила ни одной записи о выбранных китах."
          />
        }
      />
    );
  }

  return (
    <Table ariaLabel="Киты игрока">
      <TableHead sticky={false}>
        <tr>
          <Th>Кит</Th>
          <Th align="right">Время</Th>
          <Th align="right">Последний раз</Th>
        </tr>
      </TableHead>
      <TableBody>
        {sortKits(kits).map((row) => (
          <TableRow key={row.kit}>
            <Td className="font-mono">{row.kit}</Td>
            <Td numeric>{formatPlayTime(row.seconds)}</Td>
            <Td numeric className="whitespace-nowrap">
              {formatKitDate(row.last_played_at)}
            </Td>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
