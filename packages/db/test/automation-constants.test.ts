import {
  AUTOMATION_ACTION_TYPES as SHARED_ACTION_TYPES,
  AUTOMATION_RUN_STATUSES as SHARED_RUN_STATUSES,
} from '@squad/shared-types';
import { describe, expect, it } from 'vitest';
import {
  AUTOMATION_ACTION_TYPES,
  AUTOMATION_RUN_STATUSES,
} from '../src/schema/automation-rules.js';

describe('automation vocabulary shared with the panel', () => {
  it('keeps the run statuses of the schema and of shared-types identical', () => {
    expect([...AUTOMATION_RUN_STATUSES]).toEqual([...SHARED_RUN_STATUSES]);
  });

  it('keeps the action types of the schema and of shared-types identical', () => {
    expect([...AUTOMATION_ACTION_TYPES]).toEqual([...SHARED_ACTION_TYPES]);
  });
});
