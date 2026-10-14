import { workerContract } from '../_shared/contract.js';

workerContract({
  name: 'steam-refresh',
  envOverrides: { STEAM_API_KEY: '', STEAM_REFRESH_INTERVAL_MS: '3600000' },
});
