import { expect, test } from 'bun:test';
import { checks } from './setup';

test('the setup\'s check keeps a board\'s address as its origin and refuses one the token may not travel to', () => {
  expect(checks.board({ url: 'https://board.example/', token: 't', TENERAL_RAYBOARD_OWNER_ID: 'u_owner' })).toMatchObject({ ok: true, values: { url: 'https://board.example', token: 't', TENERAL_RAYBOARD_OWNER_ID: 'u_owner' }, left: [] });
  expect((checks.board({ url: 'http://localhost:8080', token: 't' }) as { left: string[] }).left).toHaveLength(1);
  expect(checks.board({ url: 'http://board.example', token: 't' })).toMatchObject({ ok: false, why: expect.stringContaining('HTTPS') });
  expect(checks.board({ url: 'nonsense', token: 't' })).toMatchObject({ ok: false });
});
