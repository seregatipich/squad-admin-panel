# worker-audit-archiver - Troubleshooting

- **No heartbeat in `/api/v1/health/workers`:** `REDIS_URL` is not set in the container environment. Add it to the compose environment for this worker.
- **Container restarting:** the only fatal path is an uncaught rejection; check `docker compose logs worker-audit-archiver --since 5m`.
- **Heartbeat is live but nothing is archived:** expected, the worker is a stub (status `"архивация не реализована (P1)"`).
