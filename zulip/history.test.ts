import { expect, test } from 'bun:test';
import { zulipAt, zulipHistory } from './index';

function mock(status = 200) {
  const calls: URLSearchParams[] = [];
  zulipAt({ core: { chat: () => ({}) } as any, workspace: '' }, {
    credentials: () => ({ site: 'https://realm.invalid', email: 'bot@invalid', api_key: 'fake' }),
    send: (async (input) => {
      calls.push(new URL(String(input)).searchParams);
      return status === 200 ? Response.json({ result: 'success', messages: [] })
        : new Response('private response', { status });
    }) as typeof fetch,
  });
  return calls;
}
const run = (terms: unknown[]) => zulipHistory.run({ narrow: JSON.stringify(terms), anchor: 'newest' });

test('history normalizes only unambiguous single user IDs and retains negation', async () => {
  const calls = mock();
  const rest = [{ operator: 'dm', operand: [9] }, { operator: 'sender', operand: 'a@example.org' }, ['topic', '123']];
  expect(await run([{ operator: 'sender', operand: '42', negated: true }, ['dm-including', '9'], ...rest])).toContain('UNTRUSTED ZULIP HISTORY');
  expect(JSON.parse(calls[0].get('narrow')!)).toEqual([
    { operator: 'sender', operand: 42, negated: true }, { operator: 'dm-including', operand: 9 }, ...rest,
  ]);
  expect(calls[0].get('include_anchor')).toBe('false');
  await run([]);
  expect(calls[1].get('narrow')).toBe('[]');
});

test('bad history inputs fail locally without echoing JSON or broadening filters', async () => {
  const calls = mock();
  await expect(zulipHistory.run({ narrow: 'private input', anchor: 'newest' })).rejects.toThrow(/^narrow must be a JSON array of \{operator, operand\} filters$/);
  await expect(run([{ operator: 'is', operand: 'channel' }])).rejects.toThrow('exact name');
  await expect(run([{ operator: 'is', operand: 'group-dm' }])).rejects.toThrow('one-to-one');
  for (const operand of ['0', '01', '9007199254740993', -1, [1], '1,2']) {
    await expect(run([{ operator: 'dm-including', operand }])).rejects.toThrow('one positive safe integer');
  }
  expect(calls).toHaveLength(0);
});

test('unknown channel gets safe 400 guidance, not a retry or a guessed ID', async () => {
  const calls = mock(400);
  const terms = [{ operator: 'channel', operand: '123' }];
  const error = await run(terms).catch(e => e);
  expect(error.message).toContain('HTTP 400; response omitted');
  expect(error.message).toContain('channel name');
  expect(error.message).not.toContain('private response');
  expect(calls).toHaveLength(1);
  expect(calls[0].get('narrow')).toBe(JSON.stringify(terms));
  mock(403);
  await expect(run([])).rejects.toThrow(/^Zulip HTTP 403; response omitted$/);
});
