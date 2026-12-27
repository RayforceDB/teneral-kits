import { createHash } from 'node:crypto';
import { expect, test } from 'bun:test';
import { delivery } from './answers';

// A published draft on an issue. Change just one component at a time and
// recompute the wire id so a stale digest alone can't explain a mismatch.
function checks(head = 'a'.repeat(40), revision = 2, runs = [77]) {
  const tuple = [1, 'o/r', 6, 'issue', 'round', 'fix', head, 20, [9, revision], ['checks', null, null, 1, null, null, runs]];
  const id = createHash('sha256').update(JSON.stringify(tuple)).digest('hex');
  return { v: 1, id, repo: 'o/r', number: 6, kind: 'issue', step: 'round', role: 'fix', head, pull: 20,
    draft: { id: 9, revision }, trigger: { kind: 'checks', runs, event: 1 } };
}
const identity = checks();
const entry = { repo: 'O/R', number: 6, kind: 'issue', step: 'round', next_role: 'fix', identity,
  draft: { ...identity.draft, issue: 6 }, round: { from: 'checks', pull: 20 }, kinetic: { pull: 20, legacy: false, blocker: 'checks-failing' } };
const listing = (seq: number, top: unknown[] = [entry], as_of: unknown = 1) => ({ seq, type: 'hub.underused', data: { as_of, top } });
const receipt = (patch = {}) => ({ seq: 8, type: 'hub.answered', data: { v: 1, question: 4, identity, answer: { kind: 'ask', message: 6 }, ...patch } });

test('projection is order independent, idempotent and uses the highest covered question, not latest receipt', () => {
  const q = listing(4), earlier = listing(2), later = listing(5), r = receipt();
  for (const events of [[r, q, earlier, later, r, q], [earlier, q, later, r, { ...receipt({ question: 2 }), seq: 9 }]]) {
    const changes = delivery(events);
    expect(changes.size).toBe(2);
    expect(changes.get(2)).toEqual([]);
    expect(changes.get(4)).toEqual([]);
    expect(q.data.top).toEqual([entry]);
  }
  const ambiguous = listing(2, [entry, { ...entry, repo: 'o/r', identity: undefined }]);
  expect(delivery([ambiguous, q, r])).toEqual(new Map([[4, []]]));
  expect(delivery([q, receipt({ answer: { kind: 'defer', decided: 7 } })]).get(4)).toEqual([]);
});

test('legacy, malformed and conflicting evidence never suppresses a listing', () => {
  const q = listing(4);
  for (const asOf of [null, -1, 0.1, '1', 4, 5]) expect(delivery([listing(4, [entry], asOf), receipt()]).size).toBe(0);
  expect(delivery([{ ...q, data: { top: [entry] } }, receipt()]).size).toBe(0);
  for (const patch of [{ identity: undefined }, { identity: { ...identity, v: 2 } }, { kind: 'pr' }, { next_role: 'audit' },
    { draft: { ...entry.draft, revision: 3 } }, { draft: { ...entry.draft, issue: 5 } }, { pull: 21 }, { round: { ...entry.round, from: 'review' } },
    { round: { ...entry.round, tasks: ['1'] } }, { kinetic: { ...entry.kinetic, blocker: 'findings' } }, { kinetic: { ...entry.kinetic, legacy: true } }])
    expect(delivery([listing(4, [{ ...entry, ...patch }]), receipt()]).size).toBe(0);
  for (const patch of [{ question: 0 }, { question: 3 }, { question: 4.1 }, { question: 6 }, { v: 2 }, { answer: { kind: 'ask', message: 8 } },
    { answer: { kind: 'skip', decided: 4 } }, { answer: { kind: 'later', decided: 5 } }, { answer: { kind: 'give', task: '3', attempt: 1, opened: 6, started: 6 } },
    { identity: checks('b'.repeat(40)) }, { identity: checks(undefined, 3) }, { identity: checks(undefined, 2, [78]) }, { identity: { ...identity, head: 'b'.repeat(40) } }])
    expect(delivery([q, receipt(patch)]).size).toBe(0);
  for (const bad of [checks('a'.repeat(12)), checks(undefined, 2, []), { ...identity, id: 'garbage' }, { ...identity, trigger: { kind: 'unknown' } }])
    expect(delivery([listing(4, [{ ...entry, identity: bad }]), receipt({ identity: bad })]).size).toBe(0);
});

test('carried review findings bind the exact tasks and completion episodes', () => {
  const tasks = ['12', '37'];
  const id = { v: 1, repo: 'o/r', number: 20, kind: 'pr', step: 'review', role: 'audit', pull: 20, head: 'a'.repeat(40),
    trigger: { kind: 'carried-findings', tasks, completions: [12, 43] }, id: 'dfae76f66552348141784cb074adfdde0e12dab9fb48bf1036c2a2cb4c17e070' };
  const item = { repo: 'o/r', number: 20, kind: 'pr', step: 'review', next_role: 'audit', identity: id,
    kinetic: { pull: 20, blocker: 'findings-unresolved', legacy: true, tasks } };
  const r = { ...receipt({ identity: id, question: 50, answer: { kind: 'skip', decided: 51 } }), seq: 52 };
  expect(delivery([listing(50, [item], 49), r]).get(50)).toEqual([]);
  for (const patch of [{ kinetic: { ...item.kinetic, tasks: ['37', '12'] } },
    { identity: { ...id, trigger: { ...id.trigger, completions: [12, 44] } } }])
    expect(delivery([listing(50, [{ ...item, ...patch }], 49), r]).size).toBe(0);
});
