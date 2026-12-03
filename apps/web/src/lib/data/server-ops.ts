/**
 * Server metrics and scheduled tasks. DTOs are hand-written from garnison-backend:
 * `features/metrics/types.rs:29-130` (`MetricsQuery` with `deny_unknown_fields`, `MetricsPoint`,
 * `MetricsSeries`) and `features/servers/repo/scheduled_tasks.rs:8` (`Task`),
 * `service/scheduled_tasks.rs:151-190` (`NewTask`, `TaskPatch`, both `deny_unknown_fields`).
 * Metrics and the task list need `servers:read` (`metrics/routes.rs:23`, `servers/routes.rs:121`);
 * create, edit and delete a task need `servers:control` (`servers/routes.rs:128-146`).
 */
import { type CallOptions, getJson, sendEmpty, sendJson } from './transport';

/** One bucket of `GET /servers/{id}/metrics`; server series have no disk values. */
export interface MetricsPoint {
  at: string;
  /** Share of one CPU, above 100 with several cores. */
  cpu_pct: number;
  cpu_pct_max: number;
  mem_bytes: number;
  mem_bytes_max: number;
  mem_max_bytes: number | null;
  io_read_bytes: number;
  io_write_bytes: number;
  disk_free_bytes: number | null;
  disk_total_bytes: number | null;
}

export interface MetricsSeries {
  from: string;
  to: string;
  bucket_s: number;
  points: MetricsPoint[];
}

/** `GET /servers/{id}/metrics?from=&to=`; the backend picks the bucket (about 500 points). */
export function getServerMetrics(
  serverId: string,
  range: { from: string; to: string },
  options?: CallOptions,
): Promise<MetricsSeries> {
  return getJson(`/servers/${serverId}/metrics`, { from: range.from, to: range.to }, options);
}

export type TaskAction = 'restart' | 'stop' | 'start' | 'broadcast';
export type TaskMode = 'now' | 'round_end';

export const TASK_MESSAGE_MAX = 500;

/** `scheduled_tasks` row. */
export interface ScheduledTask {
  id: number;
  server_id: string;
  /** Five-field cron, UTC. */
  cron: string;
  action: TaskAction;
  mode: TaskMode;
  message: string | null;
  enabled: boolean;
  next_run_at: string;
  created_by_player_id: number | null;
  created_by_service_account_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface NewTaskBody {
  cron: string;
  action: TaskAction;
  mode?: TaskMode;
  message?: string;
  enabled?: boolean;
}

export type TaskPatchBody = Partial<NewTaskBody>;

/** `GET /servers/{id}/scheduled-tasks` answers `{ items, next_cursor: null }` (`servers/routes.rs:510`). */
export async function listScheduledTasks(
  serverId: string,
  options?: CallOptions,
): Promise<ScheduledTask[]> {
  const page = await getJson<{ items: ScheduledTask[] }>(
    `/servers/${serverId}/scheduled-tasks`,
    undefined,
    options,
  );
  return page.items;
}

export function createScheduledTask(serverId: string, body: NewTaskBody): Promise<ScheduledTask> {
  return sendJson('POST', `/servers/${serverId}/scheduled-tasks`, body);
}

export function patchScheduledTask(
  serverId: string,
  taskId: number,
  body: TaskPatchBody,
): Promise<ScheduledTask> {
  return sendJson('PATCH', `/servers/${serverId}/scheduled-tasks/${taskId}`, body);
}

export function deleteScheduledTask(serverId: string, taskId: number): Promise<void> {
  return sendEmpty('DELETE', `/servers/${serverId}/scheduled-tasks/${taskId}`);
}
