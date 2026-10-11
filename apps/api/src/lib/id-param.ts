import { z } from 'zod';

/** Route params of an `/:id` path whose id is a UUID. */
export const idParam = z.object({ id: z.guid() });
