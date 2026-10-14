export const PLAYER_LINK_TYPES = ['alt', 'family_share', 'same_household', 'unrelated'] as const;
export type PlayerLinkType = (typeof PLAYER_LINK_TYPES)[number];

const PLAYER_LINK_STATUSES = ['confirmed', 'rejected'] as const;
export type PlayerLinkStatus = (typeof PLAYER_LINK_STATUSES)[number];

export const LINK_TYPE_LABELS_RU: Record<PlayerLinkType, string> = {
  alt: 'Альт',
  family_share: 'Family Share',
  same_household: 'Общий дом',
  unrelated: 'Не связаны',
};

interface PlayerLinkOtherPlayer {
  id: string;
  current_name: string;
  steam_id64: string | null;
}

interface PlayerLinkCreatedBy {
  player_id: string;
  name: string;
}

/** A confirmed/rejected `player_links` row, from the viewpoint of one side of the pair. */
export interface PlayerLink {
  id: string;
  link_type: PlayerLinkType;
  status: PlayerLinkStatus;
  note: string | null;
  created_at: string;
  updated_at: string;
  created_by: PlayerLinkCreatedBy | null;
  other_player: PlayerLinkOtherPlayer | null;
}

/** Verdict annotation attached to a candidate row (`null` if undecided). */
export interface CandidateLinkAnnotation {
  id: string;
  link_type: PlayerLinkType;
  status: PlayerLinkStatus;
  note: string | null;
  decided_by_name: string | null;
  decided_at: string;
}

interface AltCandidateSignal<T> {
  value: T;
  weight: number;
}

/** One row of the candidate engine response (`GET .../alt-candidates`). */
export interface AltCandidate {
  player_id: string;
  current_name: string | null;
  steam_id64: string | null;
  shared_ip_count: number;
  ignored_shared_ip_count: number;
  min_time_delta_seconds: number | null;
  score: number;
  confidence: 'low' | 'medium' | 'high';
  has_active_ban: boolean;
  has_permanent_ban: boolean;
  signals: {
    shared_ips: AltCandidateSignal<number>;
    shared_names: AltCandidateSignal<string[]>;
    young_account: AltCandidateSignal<boolean>;
    steamid_proximity: AltCandidateSignal<boolean>;
  };
  link: CandidateLinkAnnotation | null;
}

/**
 * Splits the candidate list into the unresolved set (undecided or confirmed) and the rejected
 * set, which stays visible but collapsed instead of being dropped.
 */
export function splitCandidates(candidates: AltCandidate[]): {
  unresolved: AltCandidate[];
  rejected: AltCandidate[];
} {
  const unresolved: AltCandidate[] = [];
  const rejected: AltCandidate[] = [];
  for (const candidate of candidates) {
    if (candidate.link?.status === 'rejected') {
      rejected.push(candidate);
    } else {
      unresolved.push(candidate);
    }
  }
  return { unresolved, rejected };
}

function formatDecisionDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

/** Renders the "отклонено админом N дата" mark for a rejected candidate/link. */
export function formatRejectedMark(link: CandidateLinkAnnotation): string {
  const name = link.decided_by_name ?? 'неизвестным админом';
  return `Отклонено админом ${name} ${formatDecisionDate(link.decided_at)}`;
}

/** Response shape of `GET /players/:id/links`. */
export interface LinksResponse {
  links: PlayerLink[];
}

/** Response shape of `GET /players/:id/alt-candidates`. */
export interface CandidateResponse {
  candidates: AltCandidate[];
  total: number;
}

/**
 * Narrows an untyped `.json()` result to {@link LinksResponse}: a shallow shape check that
 * catches a proxy error page or a changed API contract before it crashes the player card.
 */
export function parseLinksResponse(json: unknown): LinksResponse | null {
  if (!json || typeof json !== 'object') return null;
  const value = json as Record<string, unknown>;
  if (!Array.isArray(value.links)) return null;
  return { links: value.links as PlayerLink[] };
}

/** Narrows an untyped `.json()` result to {@link CandidateResponse}. */
export function parseCandidateResponse(json: unknown): CandidateResponse | null {
  if (!json || typeof json !== 'object') return null;
  const value = json as Record<string, unknown>;
  if (!Array.isArray(value.candidates) || typeof value.total !== 'number') return null;
  return { candidates: value.candidates as AltCandidate[], total: value.total };
}
