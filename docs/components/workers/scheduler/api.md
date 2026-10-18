# worker-scheduler - API surface

The worker has no HTTP surface. Scheduled tasks are managed through `apps/api/src/routes/server-scheduled-tasks.ts` (`/api/v1/servers/:id/scheduled-tasks`, see [route-reference.md](../../api/route-reference.md)); the API audits their mutations, and the scheduler writes `server.scheduled_task.execute` and `server.scheduled_task.skip_depot_update` audit rows as actor `task-scheduler`.
