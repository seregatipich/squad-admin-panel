import type { ServerLive, ServerPorts } from '@/lib/server-model';

export interface HostMetrics {
  cpu_percent: number;
  ram_used_bytes: number;
  ram_total_bytes: number;
  disk_used_bytes: number;
  disk_total_bytes: number;
  net_rx_bytes_per_sec: number;
  net_tx_bytes_per_sec: number;
  load_avg_1m: number;
  load_avg_5m: number;
  load_avg_15m: number;
  sampled_at: string;
}

/**
 * A server as the dashboard shows it: the backend row (`GET /servers`, with `display_name` and
 * `status` aliased from `name` and `observed_state`) plus the live snapshot of
 * `GET /servers/{id}/state` when the server runs.
 */
export interface ServerRow {
  id: string;
  display_name: string;
  /** `observed_state` in the panel's badge vocabulary (`crashed` reads `failed`). */
  status: string;
  observed_state: string;
  desired_state: string;
  slot: number | null;
  ports: ServerPorts | null;
  build_id: string | null;
  memory_max_mb: number | null;
  /** Players at which seeding ends. */
  seed_live_at: number | null;
  live: ServerLive | null;
}

export interface AuditRow {
  id: string;
  created_at: string;
  actor_kind: string;
  /**
   * Ник игрока из `players.canonical_name`, когда действие сделал пользователь.
   * У автоматики (`actor_kind: system`) здесь `null`: имя подсистемы лежит в `actor_system_label`.
   */
  actor_name?: string | null;
  actor_player_id?: string | null;
  actor_token_id?: string | null;
  actor_system_label?: string | null;
  /** Дополнительные факты записи. Журнал читает только короткие строковые поля. */
  context?: Record<string, unknown> | null;
  action_type: string;
  target_type: string | null;
  target_id: string | null;
  status_code: number | null;
  duration_ms?: number | null;
}
