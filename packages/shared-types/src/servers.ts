import type { LogSourceSummary } from './server-settings.js';

/** The two fields of a `GET /api/v1/servers` row that every server picker shows. */
export interface ServerOption {
  id: string;
  display_name: string;
}

/**
 * The fields of a `GET /api/v1/servers` row that the pickers, filters and log source notices read.
 * The servers page reads more of the row and declares its own view of it.
 */
export interface ServerListItem extends ServerOption {
  slug: string;
  /** Source of `SquadGame.log` events; `null` for servers hosted by the panel. */
  log_source: LogSourceSummary | null;
}

/** Body of `GET /api/v1/servers`. */
export interface ServerListResponse {
  items: ServerListItem[];
  total: number;
}
