/**
 * Creating and adopting servers and the Steam builds they start from. DTOs are hand-written from
 * garnison-backend `crates/panel/src/features/servers`: `types.rs:71-114` (`CreateServerBody`,
 * `AdoptServerBody`, both `deny_unknown_fields`), `types.rs:224` (`BuildCheckBody`), `types.rs:259`
 * (`ServerCreated`), `repo/builds.rs:8` (`Build`), `agent-proto/src/servers.rs:8` (`Ports`).
 * Listing builds needs `servers:read`; create, adopt and the build check need `servers:manage`
 * (`routes.rs:46-58`, `routes.rs:212-213`).
 */
import type { JobView, ServerView } from './server-admin';
import { type CallOptions, getJson, sendJson } from './transport';

/** Highest slot (`repo/servers.rs:10`). */
export const MAX_SLOT = 10;
/** Most extra start parameters (`agent-proto/src/servers.rs:20`). */
export const MAX_EXTRA_ARGS = 16;

export interface CreateServerBody {
  name: string;
  slot?: number;
  build_id?: string;
  allowed_cpus?: string;
  memory_max_mb?: number;
  seed_live_at?: number;
  seed_hysteresis?: number;
  extra_args?: string[];
}

export interface Ports {
  game: number;
  query: number;
  beacon: number;
  rcon: number;
}

export interface AdoptServerBody {
  dir: string;
  name: string;
  custom_ports?: Ports;
  extra_args?: string[];
}

/** `202` of `POST /servers` and `POST /servers/adopt`. */
export interface ServerCreated {
  server: ServerView;
  job: JobView;
}

/** A row of `builds`. */
export interface Build {
  build_id: string;
  branch: string;
  /** `downloading | ready | failed | deleted`. */
  state: string;
  size_bytes: number | null;
  ready_at: string | null;
  created_at: string;
  updated_at: string;
}

export function createServer(body: CreateServerBody): Promise<ServerCreated> {
  return sendJson('POST', '/servers', body);
}

export function adoptServer(body: AdoptServerBody): Promise<ServerCreated> {
  return sendJson('POST', '/servers/adopt', body);
}

/** Newest builds first: `GET /builds?limit=` answers `{ items, next_cursor }`. */
export async function listBuilds(limit: number, options?: CallOptions): Promise<Build[]> {
  const page = await getJson<{ items: Build[] }>('/builds', { limit }, options);
  return page.items;
}

/** `POST /builds/check`: asks Steam for a newer build on `branch` (default `public`); `202` with the job. */
export function checkBuilds(branch?: string): Promise<{ job: JobView }> {
  return sendJson('POST', '/builds/check', branch ? { branch } : undefined);
}
