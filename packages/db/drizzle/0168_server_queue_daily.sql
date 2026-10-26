-- Daily tally of the public queue length (issue #273).
--
-- Nothing ever measured a queue: no code wrote a `player_sessions` row with mode 'queue', so
-- `server_daily_stats.avg_queue` was 0 on every day. Squad reports the queue in `ShowServerInfo`
-- (`PublicQueue_I`); the full RCON poll now adds each sample here (samples, sum, peak per server and
-- UTC day) and `recomputeServerDailyStats` reads `avg_queue` from it. The column is new and nothing
-- else changes, so the previous release simply ignores the table and keeps writing a flat zero.
-- Days before the deploy have no row and stay 0. Re-running the file changes nothing.

CREATE TABLE IF NOT EXISTS "server_queue_daily" (
	"server_id" uuid NOT NULL,
	"day" date NOT NULL,
	"sample_count" integer DEFAULT 0 NOT NULL,
	"queue_sum" bigint DEFAULT 0 NOT NULL,
	"queue_peak" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "server_queue_daily_server_id_day_pk" PRIMARY KEY("server_id","day"),
	CONSTRAINT "server_queue_daily_nonneg_chk" CHECK (sample_count >= 0 AND queue_sum >= 0 AND queue_peak >= 0)
);
--> statement-breakpoint
ALTER TABLE "server_queue_daily" DROP CONSTRAINT IF EXISTS "server_queue_daily_server_id_servers_id_fk";--> statement-breakpoint
ALTER TABLE "server_queue_daily" ADD CONSTRAINT "server_queue_daily_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;
