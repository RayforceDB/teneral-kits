import { expect, test } from 'bun:test';
import { zulipAt } from './index';

const member = (user_id: number, full_name = "O'Brien") => ({ user_id, full_name, is_active: true, is_bot: false, email: 'private@invalid' });
const self = { result: 'success', user_id: 1, is_active: true, is_bot: true };
function kit(members: unknown[], o: { me?: object; directory?: () => Response; people?: boolean } = {}) {
  let service: any;
  const calls: string[] = [];
  zulipAt({ core: { chat(spec: any) { service = spec.service; return {}; } } as any, workspace: '' }, {
    people: o.people, credentials: () => ({ site: 'https://realm.invalid', email: 'test@invalid', api_key: 'fixture' }),
    send: (async (input, init) => {
      const url = new URL(String(input));
      calls.push(url.href);
      expect(init).toMatchObject({ method: 'GET', redirect: 'error', cache: 'no-store' });
      if (url.href === 'https://realm.invalid/api/v1/users/me') return Response.json(o.me ?? self);
      expect(url.href).toBe('https://realm.invalid/api/v1/users?include_custom_profile_fields=false');
      return o.directory?.() ?? Response.json({ result: 'success', members });
    }) as typeof fetch,
  });
  return { lookup: service.lookupPerson, calls };
}
test('all exact namesakes as canonical send ids; no other directory data', async () => {
  const rows = [member(1), member(11, "O'BRIEN Jr"), { ...member(12), is_active: false }, ...Array.from({ length: 8 }, (_, i) => member(20+i))];
  const { lookup, calls } = kit(rows);
  expect(await lookup("o'brien")).toEqual(rows.slice(-8).map(m => ({ id: String(m.user_id), name: m.full_name, label: 'Zulip account' })));
  expect(calls.length).toBe(2);
  expect(await lookup('Nobody')).toEqual([]);
});
test('never truncate or guess: malformed, ambiguous or partial snapshots and upstream errors', async () => {
  for (const k of [kit(Array.from({ length: 9 }, (_, i) => member(i+2))), kit([member(2), member(2)]), kit([member(2), member(0)]),
    kit([{ ...member(2), is_bot: true }]), kit([{ ...member(2), is_inaccessible_user: true }]),
    kit([], { directory: () => Response.json({ result: 'success', members: [], next: 'elsewhere' }) }),
    kit([], { directory: () => Response.redirect('https://other.invalid') }), kit([], { directory: () => { throw Error('private@invalid'); } })]) {
    await expect(k.lookup("O'Brien")).rejects.toThrow(/^Zulip person lookup unavailable$/);
  }
});
test('privacy opt-out, cancellation, invalid selector and non-bot configuration', async () => {
  expect(kit([], { people: false }).lookup).toBeUndefined();
  const k = kit([], { me: { ...self, is_bot: false } });
  for (const s of ['Unknown User', 'a@elsewhere.invalid', 'x\ny']) await expect(k.lookup(s)).rejects.toThrow();
  await expect(k.lookup('Alex', AbortSignal.abort())).rejects.toThrow();
  expect(k.calls).toEqual([]);
  await expect(k.lookup('Alex')).rejects.toThrow();
  expect(k.calls).toEqual(['https://realm.invalid/api/v1/users/me']);
});
test('safe name label and cancellation while the roster is being read', async () => {
  expect(await kit([member(2, 'Alex')]).lookup('Alex')).toEqual([{ id: '2', name: 'Alex', label: 'Alex' }]);
  const abort = new AbortController();
  const k = kit([], { directory: () => { abort.abort(); return Response.json({ result: 'success', members: [member(2)] }); } });
  await expect(k.lookup("O'Brien", abort.signal)).rejects.toThrow(/^Zulip person lookup unavailable$/);
});
