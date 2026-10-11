/**
 * Payload of `GET /api/v1/reports/analytics` (REPORT-5, #115), shared by the route that builds it
 * and the panel that renders it.
 */
export interface ReportAnalytics {
  server_id: string | null;
  from: string;
  to: string;
  summary: {
    total: number;
    by_status: { pending: number; in_review: number; resolved: number; rejected: number };
    avg_resolution_seconds: number | null;
    median_resolution_seconds: number | null;
  };
  trend: Array<{ day: string; count: number }>;
  by_server: Array<{
    server_id: string;
    server_name: string | null;
    total: number;
    resolved: number;
    rejected: number;
  }>;
  by_handler: Array<{
    player_id: string;
    name: string | null;
    handled: number;
    resolved: number;
    rejected: number;
    avg_resolution_seconds: number | null;
  }>;
  top_targets: Array<{
    player_id: string;
    name: string | null;
    count_30d: number;
    count_90d: number;
  }>;
  top_reporters: Array<{
    player_id: string;
    name: string | null;
    total: number;
    resolved: number;
    rejected: number;
    confirmed: number;
    accuracy: number;
    trusted: boolean;
    spam_flagged: boolean;
  }>;
}
