import { expect, test } from 'bun:test';
import { AdviceMalformed, advisor, QuestionUnlisted } from './index';

// Synthetic only. What kinetic_advisor_answer may conclude from advice_wanted, and what it must pass on as it is.
type Reply = { status?: number; body?: unknown; text?: string; isError?: boolean; throws?: string; raw?: unknown };
const Q = (question: unknown, room: unknown = '#octo/csvkit/9', extra: Record<string, unknown> = {}) => ({ question, room, text: 'Keep it?', ...extra });

/** A hub whose answer to each tool is set by the test; every call is kept. */
function hub(replies: Record<string, Reply | ((n: number) => Reply)>) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const fetch = (async (_url: string, init: RequestInit) => {
    const { method, params } = JSON.parse(String(init.body));
    expect(method).toBe('tools/call');
    calls.push({ name: params.name, args: params.arguments });
    const r0 = replies[params.name] ?? { body: {} };
    const r = typeof r0 === 'function' ? r0(calls.filter((c) => c.name === params.name).length) : r0;
    if (r.throws) throw new Error(r.throws);
    if (r.raw !== undefined) return new Response(JSON.stringify(r.raw), { status: r.status ?? 200 });
    const text = r.text ?? JSON.stringify(r.body);
    return new Response(JSON.stringify({ result: { content: [{ type: 'text', text }], ...(r.isError ? { isError: true } : {}) } }), { status: r.status ?? 200 });
  }) as unknown as typeof fetch;
  return { calls, fetch, names: () => calls.map((c) => c.name) };
}
const said: string[] = [], emitted: string[] = [];
const core = {
  setting: (n: string) => ({ hub: 'https://hub.example.org', token: 'kht_advisor-token-for-the-test-0123456789' } as Record<string, string>)[n],
  line: () => ({ emit: (t: string) => { emitted.push(t); }, delivered: () => [] }), say: (l: string) => { said.push(l); },
};
const kit = (h: ReturnType<typeof hub>, over: { restMs?: number; waitS?: number } = {}) => {
  const k = advisor({ core, fetch: h.fetch, restMs: 5, retryMs: 5, waitS: 0, ...over });
  return { run: (name: string, args: unknown = {}) => k.tools.find((t) => t.spec.name === name)!.run(args), start: k.sensors[0]! };
};
const answer = (h: ReturnType<typeof hub>, question: unknown = 81) => kit(h).run('kinetic_advisor_answer', { question, text: 'Keep it.' });
const until = async (f: () => boolean) => { for (const end = Date.now() + 5000; !f(); await Bun.sleep(5)) if (Date.now() > end) throw new Error('timed out'); };

test('a question no longer listed is reported as not listed now, not as answered or withdrawn, and nothing is posted', async () => {
  // 81 was answered before (by this advisor, or anyone); the hub lists only 82 now.
  const h = hub({ advice_wanted: { body: { questions: [Q(82)] } } });
  const err = await answer(h).catch((e) => e);
  expect(err).toBeInstanceOf(QuestionUnlisted);
  expect(err.message).toStartWith('no answer was sent: question 81 is not listed as open now.');
  expect(err.message).toContain('does not mean it was answered or withdrawn');
  expect(err.message).toContain('room_read');
  // It never sends the agent to say it again some other way.
  for (const w of ['kinetic_advisor_tell', 'again', 'repost', 'retry']) expect(err.message).not.toContain(w);
  expect(h.names()).toEqual(['advice_wanted']);
});

test('a #control mention that left the list after a later advisor message is not taken for answered', async () => {
  let open = [Q(97, '#control')];
  const h = hub({ advice_wanted: () => ({ body: { questions: open } }), room_post: { body: { ok: true } } });
  const k = kit(h);
  await k.run('kinetic_advisor_tell', { room: '#control', text: 'Unrelated.' });
  open = []; // what the hub does with a mention once the advisor wrote after it
  const err = await k.run('kinetic_advisor_answer', { question: 97, text: 'Noted.' }).catch((e) => e);
  expect(err).toBeInstanceOf(QuestionUnlisted);
  expect(err.message).toContain('#control leaves the list after any later message of yours');
  expect(h.names()).toEqual(['room_post', 'advice_wanted']);
});

test('a listed question is answered with one lookup and one post, and nothing more', async () => {
  const h = hub({ advice_wanted: { body: { questions: [Q(81)] } }, room_post: { body: { id: 5 } } });
  expect(await answer(h)).toBe('Answered in #octo/csvkit/9.');
  expect(h.calls).toEqual([{ name: 'advice_wanted', args: { wait_seconds: 0 } }, { name: 'room_post', args: { room: '#octo/csvkit/9', kind: 'answer', reply_to: 81, text: 'Keep it.' } }]);
});

test('an advice_wanted answer that is no list is never read as an empty one', async () => {
  for (const r of [{ text: 'not json' }, { body: {} }, { body: [] }, { body: { questions: null } }, { body: { questions: { 81: Q(81) } } }, { body: 'questions' }] as Reply[]) {
    const h = hub({ advice_wanted: r });
    const err = await answer(h).catch((e) => e);
    expect(err).toBeInstanceOf(AdviceMalformed);
    expect(err).not.toBeInstanceOf(QuestionUnlisted);
    await expect(kit(h).run('kinetic_advisor_questions')).rejects.toBeInstanceOf(AdviceMalformed);
    expect(h.names()).toEqual(['advice_wanted', 'advice_wanted']);
  }
});

test('entries the kit cannot read make absence unknown, but the ones it can read still answer', async () => {
  const bad = [Q('81'), Q(83, 7), Q(84, ''), { question: 85, room: '#r' }, Q(86, '#r', { options: 'keep' }), null, 'x', Q(1.5)];
  const list = { body: { questions: [...bad, Q(82, '#octo/csvkit/8')] } };
  let h = hub({ advice_wanted: list });
  const err = await answer(h, 81).catch((e) => e);
  expect(err).toBeInstanceOf(QuestionUnlisted);
  expect(err.message).toContain(`the hub listed ${bad.length} it cannot, so whether it is open is not known`);
  expect(err.message).not.toContain('not listed as open now');
  expect(h.names()).toEqual(['advice_wanted']);
  h = hub({ advice_wanted: list, room_post: { body: {} } });
  expect(await answer(h, 82)).toBe('Answered in #octo/csvkit/8.');
  const shown = await kit(h).run('kinetic_advisor_questions');
  expect(shown).toContain('"question": 82');
  expect(shown).toContain(`and ${bad.length} more the hub listed that the kit cannot read: this list is not whole`);
});

test('the sensor tells what it can read, says once what it cannot, and takes no malformed answer for an empty one', async () => {
  said.length = 0; emitted.length = 0;
  let n = 0;
  const h = hub({
    advice_wanted: () => {
      n++;
      if (n <= 7) return { text: 'not json' }; // a list that is none, past the point where failures are said
      return { body: { questions: [Q('90'), Q(91, '#octo/csvkit/9', { options: [null, { label: 'keep' }] }), Q(92, '#control')] } };
    },
  });
  const stop = kit(h).start();
  await until(() => emitted.length === 2 && n >= 10);
  stop();
  expect(emitted[0]).toStartWith('Kinetic question 91 ');
  expect(emitted[0]).toContain('- keep');
  expect(emitted[1]).toStartWith('Kinetic question 92 ');
  expect(said).toEqual(['failed: the hub answered advice_wanted with something that is not a list of questions', 'the hub answers again', 'the hub lists 1 question the kit cannot read: they are not told']);
});

test('a failure of transport is passed on as it is, never as a missing question, and the post is not repeated', async () => {
  const cases: [Reply, string][] = [
    [{ status: 502, body: { questions: [] } }, 'the hub answered 502'],
    [{ status: 403, body: { questions: [] } }, 'the hub answered 403'], // a valid-looking empty list under a non-2xx is not an answer
    [{ status: 404, body: { questions: [] } }, 'the hub answered 404'],
    [{ throws: 'socket hang up' }, 'the hub could not be reached: socket hang up'],
  ];
  for (const [r, why] of cases) {
    const h = hub({ advice_wanted: r });
    const err = await answer(h).catch((e) => e);
    expect(err.message).toContain(why);
    expect(err).not.toBeInstanceOf(QuestionUnlisted);
    expect(h.names()).toEqual(['advice_wanted']);
  }
  const h = hub({ advice_wanted: { body: { questions: [Q(81)] } }, room_post: { status: 502, body: {} } });
  const err = await answer(h).catch((e) => e);
  expect(err.message).toBe('the hub answered 502');
  expect(h.names()).toEqual(['advice_wanted', 'room_post']);
});

test('a refusal stays a refusal, of the lookup or of the post, and is never reported as answered', async () => {
  let h = hub({ advice_wanted: { isError: true, text: 'Advisor tokens only' } });
  let err = await answer(h).catch((e) => e);
  expect(err.message).toBe('the hub refused: Advisor tokens only');
  expect(err).not.toBeInstanceOf(QuestionUnlisted);
  expect(h.names()).toEqual(['advice_wanted']);
  h = hub({ advice_wanted: { body: { questions: [Q(81)] } }, room_post: { isError: true, text: 'Question 81 is already answered' } });
  err = await answer(h).catch((e) => e);
  expect(err.message).toBe('the hub refused: Question 81 is already answered');
  expect(h.names()).toEqual(['advice_wanted', 'room_post']);
});

/** Runs the sensor for ms against a list, with a fetch that stops it past cap calls, so a busy loop ends and is counted. */
async function sense(questions: unknown[], ms: number, cap = 100) {
  said.length = 0; emitted.length = 0;
  let stop = () => {};
  const h = hub({ advice_wanted: (n) => { if (n >= cap) stop(); return { body: { questions } }; } });
  stop = kit(h, { restMs: 10_000, waitS: 50 }).start();
  await Bun.sleep(ms);
  stop();
  return h.calls.length;
}

test('a list of only unreadable entries rests the sensor between polls, like a list with questions does', async () => {
  // The hub answers a long poll at once when its list is not empty, whatever the kit can read of it.
  expect(await sense([Q('1'), null], 100)).toBe(1);
  expect(said).toEqual(['the hub lists 2 questions the kit cannot read: they are not told']);
  expect(emitted).toEqual([]);
  // Controls: readable, or readable and unreadable, rest the same.
  expect(await sense([Q(5)], 100)).toBe(1);
  expect(emitted).toHaveLength(1);
  expect(await sense([Q(6), Q('7')], 100)).toBe(1);
  expect(emitted).toHaveLength(1);
});

test('a 4xx with a JSON-RPC error is the hub\'s refusal; one that looks like success, a 429 or a 5xx is a failure of transport', async () => {
  const lookup = async (r: Reply) => { const h = hub({ advice_wanted: r }); const err = await answer(h).catch((e) => e); expect(h.names()).toEqual(['advice_wanted']); return err; };
  const denied = { error: { code: -32602, message: 'Not for advisors' } };
  for (const status of [400, 403, 404, 422]) {
    const err = await lookup({ status, raw: denied });
    expect(err.message).toBe('the hub refused: Not for advisors');
    expect(err).not.toBeInstanceOf(QuestionUnlisted);
  }
  // Controls: the same error body on 200 is a refusal as before; on 429 or 5xx it is a failure of transport.
  expect((await lookup({ status: 200, raw: denied })).message).toBe('the hub refused: Not for advisors');
  for (const status of [429, 500, 502, 503]) expect((await lookup({ status, raw: denied })).message).toBe(`the hub answered ${status}`);
  // Apparent success under a 4xx, with or without a result, is never an answer.
  for (const status of [400, 403, 404, 429]) {
    const err = await lookup({ status, body: { questions: [Q(81)] } });
    expect(err.message).toBe(`the hub answered ${status}`);
    expect(err).not.toBeInstanceOf(QuestionUnlisted);
    expect((await lookup({ status, raw: {} })).message).toBe(`the hub answered ${status}`);
  }
  // 401 keeps its own words, with or without an error body.
  for (const raw of [denied, {}]) expect((await lookup({ status: 401, raw })).message).toContain('does not know the advisor\'s token');
  // A refusal of the post on a 4xx is a refusal, sent once, and never reported as answered.
  const h = hub({ advice_wanted: { body: { questions: [Q(81)] } }, room_post: { status: 409, raw: { error: { code: -32000, message: 'Question 81 is already answered' } } } });
  expect((await answer(h).catch((e) => e)).message).toBe('the hub refused: Question 81 is already answered');
  expect(h.names()).toEqual(['advice_wanted', 'room_post']);
});
