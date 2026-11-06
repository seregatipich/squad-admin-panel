import type { ServerRow } from './types';

/** Статусы, которым на дашборде отдаём основное место, пока в парке есть хотя бы один такой сервер. */
export function isFeaturedServerStatus(status: string): boolean {
  return (
    status === 'running' ||
    status === 'starting' ||
    status === 'stopping' ||
    status === 'installing' ||
    status === 'failed'
  );
}

export function fleetEmphasizesFeatured(servers: readonly ServerRow[]): boolean {
  return servers.some((s) => isFeaturedServerStatus(s.status));
}

export function partitionFleetForDashboard(servers: readonly ServerRow[]): {
  emphasizeFeatured: boolean;
  featured: ServerRow[];
  deprioritized: ServerRow[];
} {
  const featured = servers.filter((s) => isFeaturedServerStatus(s.status));
  const emphasizeFeatured = featured.length > 0;
  const deprioritized = emphasizeFeatured
    ? servers.filter((s) => !isFeaturedServerStatus(s.status))
    : [];
  return { emphasizeFeatured, featured, deprioritized };
}
