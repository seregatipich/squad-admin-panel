import { expect, it } from 'vitest';
import { forbiddenBody } from '../src/lib/forbidden.js';

it('answers with the error code and the missing keys as an array', () => {
  expect(forbiddenBody(['player:view'])).toEqual({ error: 'forbidden', required: ['player:view'] });
  expect(forbiddenBody(['mod:warn', 'mod:kick']).required).toEqual(['mod:warn', 'mod:kick']);
});

it('carries its own copy of the list', () => {
  const keys = ['ban'];
  const body = forbiddenBody(keys);
  keys.push('kick');
  expect(body.required).toEqual(['ban']);
});
