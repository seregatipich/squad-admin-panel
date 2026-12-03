import { describe, expect, it } from 'vitest';
import * as root from '../src/index.js';

describe('api-client barrel', () => {
  it('re-exports the client, the guards, the error helpers and the paging helpers', () => {
    for (const name of [
      'createApiClient',
      'authFailureMiddleware',
      'isMeView',
      'isMyPermissionsView',
      'isPermission',
      'knownGrants',
      'activeRoles',
      'PERMISSIONS',
      'classifyAuthFailure',
      'ERROR_CODES',
      'isErrorBody',
      'parseErrorBody',
      'collectPages',
      'DEFAULT_PAGE_LIMIT',
      'isPage',
      'isWsServerFrame',
      'WS_CLOSE',
    ]) {
      expect(root, name).toHaveProperty(name);
    }
  });
});
