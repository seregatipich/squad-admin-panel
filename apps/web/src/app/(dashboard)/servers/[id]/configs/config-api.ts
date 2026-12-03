import { apiFetch } from '@/lib/api';
import type { BlameResponse, Version, WriteResult } from './config-model';
import type { DriftItem } from './DriftPanel';
import type { FileItem } from './FileList';

/**
 * garnison-backend config routes (`crates/panel/src/features/servers/routes.rs:152-205`) and the
 * adapters from their DTOs (`service/configs.rs`) to the shapes the config page renders.
 */

/** `GET /servers/{id}/config` item (`FileState`, configs.rs:230). */
export interface FileStateDto {
  file: string;
  sha256: string | null;
  size: number | null;
  version: number | null;
  version_sha256: string | null;
  drifted: boolean;
}

/** `GET /servers/{id}/config/{file}` (`FileView`, configs.rs:287). */
export interface FileViewDto {
  file: string;
  content: string;
  sha256: string;
  version: number | null;
  drifted: boolean;
}

/** `VersionInfo` (configs.rs:323): a versions row and the answer of every write. */
export interface VersionInfoDto {
  file: string;
  version: number;
  sha256: string;
  author_player_id: number | null;
  author_service_account_id: string | null;
  created_at: string;
}

/** `BlameLine` (configs.rs:564). */
interface BlameLineDto {
  line: number;
  text: string;
  version: number;
  author_player_id: number | null;
  author_service_account_id: string | null;
  created_at: string;
}

/** Base path of one server's config files. */
export function configPath(serverId: string, file?: string): string {
  const base = `/api/v1/servers/${serverId}/config`;
  return file === undefined ? base : `${base}/${encodeURIComponent(file)}`;
}

/** Error code of a write refused because the file changed on disk (`config_conflict`, 409). */
export const CONFIG_CONFLICT = 'config_conflict';
/** Error code of a read of a file that is not on disk (`agent_not_found`, 404). */
export const FILE_NOT_FOUND = 'agent_not_found';

/** Files `POST …/reset-default` has a default for (configs.rs:464); others answer `404 no_default`. */
export const RESET_DEFAULT_FILES: readonly string[] = ['Server.cfg', 'rnsquadjs.json'];

/** Who wrote a version: the panel itself, a service account, or `player:<id>`. */
export function authorLabel(dto: {
  author_player_id: number | null;
  author_service_account_id: string | null;
}): string {
  if (dto.author_player_id !== null) return `player:${dto.author_player_id}`;
  if (dto.author_service_account_id !== null) return 'сервисный аккаунт';
  return 'system';
}

/**
 * A list row. The backend does not say how the game picks a file up and does not reload configs
 * after a write, so every file is `requires_restart`.
 */
export function toFileItem(dto: FileStateDto): FileItem {
  return {
    name: dto.file,
    size: dto.size ?? 0,
    sha256: dto.sha256,
    behavior: 'requires_restart',
    exists: dto.sha256 !== null,
  };
}

/**
 * Drift rows derived from the list: a file on disk whose content differs from its latest stored
 * version. A file with no stored version yet is not drift (there is nothing to revert to).
 */
export function toDriftItems(files: readonly FileStateDto[]): DriftItem[] {
  return files.flatMap((dto) =>
    dto.version === null
      ? []
      : [
          {
            name: dto.file,
            state: dto.sha256 === null ? 'missing' : dto.drifted ? 'drift' : 'in_sync',
            disk_sha256: dto.sha256,
            version_sha256: dto.version_sha256,
            tip_version_id: String(dto.version),
          } satisfies DriftItem,
        ],
  );
}

/** A versions row as the history table shows it; the version number is its id. */
export function toVersion(dto: VersionInfoDto): Version {
  return {
    id: String(dto.version),
    sha256: dto.sha256,
    parent_version_id: null,
    author_player_id: dto.author_player_id === null ? null : String(dto.author_player_id),
    author_canonical_name: authorLabel(dto),
    author_ip: null,
    message: null,
    size: 0,
    created_at: dto.created_at,
  };
}

/** `GET …/blame` (`{ file, lines }`) as the blame table shows it. */
export function toBlame(body: { lines?: BlameLineDto[] }): BlameResponse {
  const authors: Record<string, string> = {};
  const lines = (body.lines ?? []).map((line) => {
    const author = line.author_player_id === null ? null : String(line.author_player_id);
    if (author !== null) authors[author] = authorLabel(line);
    return {
      text: line.text,
      version_id: String(line.version),
      author_player_id: author,
      created_at: line.created_at,
    };
  });
  return { lines, authors };
}

/** The answer of a write (`VersionInfo`): the new disk hash; the change applies after a restart. */
export function toWriteResult(dto: VersionInfoDto): WriteResult {
  return { sha256: dto.sha256, behavior: 'requires_restart' };
}

/** `GET …/config`: the files on disk joined with their stored versions. */
export async function fetchConfigFiles(
  serverId: string,
  init?: { signal?: AbortSignal },
): Promise<FileStateDto[]> {
  const body = await apiFetch<{ items: FileStateDto[] }>(configPath(serverId), init);
  return body.items;
}

/** `GET …/config/{file}`. */
export function fetchConfigFile(
  serverId: string,
  file: string,
  init?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<FileViewDto> {
  return apiFetch<FileViewDto>(configPath(serverId, file), init);
}

/** `GET …/config/{file}/versions/{version}`: a stored version with its content. */
export function fetchConfigVersion(
  serverId: string,
  file: string,
  version: string,
): Promise<VersionInfoDto & { content: string }> {
  return apiFetch(`${configPath(serverId, file)}/versions/${encodeURIComponent(version)}`);
}

/** `GET …/config/{file}/versions`: newest first, one page of at most `limit`. */
export async function fetchConfigVersions(
  serverId: string,
  file: string,
  limit = 100,
): Promise<Version[]> {
  const body = await apiFetch<{ items: VersionInfoDto[] }>(
    `${configPath(serverId, file)}/versions?limit=${limit}`,
  );
  return body.items.map(toVersion);
}

/** `GET …/config/{file}/blame`. */
export async function fetchConfigBlame(serverId: string, file: string): Promise<BlameResponse> {
  return toBlame(await apiFetch<{ lines?: BlameLineDto[] }>(`${configPath(serverId, file)}/blame`));
}

/**
 * `PUT …/config/{file}` (`PutConfigBody`, deny_unknown_fields): `base_sha256` is the hash the
 * content replaces, `null` creates the file. A stale base answers `409 config_conflict`.
 */
export async function writeConfig(
  serverId: string,
  file: string,
  content: string,
  baseSha256: string | null,
): Promise<WriteResult> {
  return toWriteResult(
    await apiFetch<VersionInfoDto>(configPath(serverId, file), {
      method: 'PUT',
      json: { content, base_sha256: baseSha256 },
    }),
  );
}

/** `POST …/config/{file}/restore` `{ version }`: writes a stored version again as a new one. */
export async function restoreConfig(
  serverId: string,
  file: string,
  version: string,
): Promise<WriteResult> {
  return toWriteResult(
    await apiFetch<VersionInfoDto>(`${configPath(serverId, file)}/restore`, {
      method: 'POST',
      json: { version: Number(version) },
    }),
  );
}

/** `POST …/config/{file}/reset-default`. */
export async function resetConfig(serverId: string, file: string): Promise<WriteResult> {
  return toWriteResult(
    await apiFetch<VersionInfoDto>(`${configPath(serverId, file)}/reset-default`, {
      method: 'POST',
    }),
  );
}

/**
 * Drift resolution. The backend has no drift endpoints: accepting stores the disk content as a
 * new version (a PUT of that content on its own hash), reverting restores the latest version.
 */
export async function resolveConfigDrift(
  serverId: string,
  item: DriftItem,
  action: 'accept' | 'revert',
): Promise<WriteResult> {
  if (action === 'revert') {
    if (item.tip_version_id === null) throw new Error(`${item.name}: нет версии для отката`);
    return restoreConfig(serverId, item.name, item.tip_version_id);
  }
  const disk = await fetchConfigFile(serverId, item.name);
  return writeConfig(serverId, item.name, disk.content, disk.sha256);
}
