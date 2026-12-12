import { test, expect } from 'bun:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { maintained, intakePoller, INTAKE } from './intake';
import { githubNotificationPoller, type JournalEvent, type Stimulus } from './github';

const policy = () => maintained({ setting: key => key === 'maintainedRepositories' ? 'Org/A:pr org/B:issue org/C:both' : undefined });
const t = '2026-01-01T00:00:00Z';
const later = '2026-01-02T00:00:00Z';
const item = (number: number, created_at = later) => ({ number, created_at, title: 'title', ...(number % 2 ? { pull_request: {} } : {}) });

test('local policy overrides setup without reading credentials or ordinary watches', () => {
  const dir = mkdtempSync(join(tmpdir(), 'intake-'));
  try {
    writeFileSync(join(dir,'maintained-repositories.txt'), 'ORG/one:issue\norg/ONE:pr\norg/two:pr\norg/ignored:*');
    const repos = maintained({ profile: () => dir, setting: () => { throw Error('unnecessary settings read'); } });
    expect([...repos.keys()]).toEqual(['org/one','org/two']);
    expect([...repos.get('org/one')!].sort()).toEqual(['issue','pr']);
    expect(maintained({setting: key => key === 'repositories' ? 'org/a' : undefined}).size).toBe(0);
  } finally { rmSync(dir,{recursive:true}); }
});

test('simultaneous independent policies: silent baseline, tied openings, edits and restart', async () => {
  const events: JournalEvent[] = [];
  let rows = [item(1,t), item(2,t)];
  const send = async (url: string) => {
    const u = new URL(url);
    const repoUrl = url.split('/issues')[0];
    const withContext = (r: ReturnType<typeof item>) => ({ ...r, repository_url: repoUrl, body: null });
    if (!u.search) return Response.json(withContext(rows.find(r => r.number === Number(u.pathname.split('/').pop()))!));
    expect(u.searchParams.get('state')).toBe('all');
    return Response.json([...rows].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.number - a.number)
      .slice(0, 50).map(withContext));
  };
  const told: string[] = [];
  const poll = () => Promise.all([...policy()].map(([repo,kinds]) => intakePoller(repo,kinds,events,
    c => events.push({type:'note',kind:INTAKE,text:'',data:c}), s => {
      told.push(s.text.split('\n')[0]); events.push({type:'stimulus',...s});
    }, send as typeof fetch).poll()));
  await poll(); expect(told).toEqual([]);
  rows.unshift(...Array.from({length:61},(_,i) => item(i+3)));
  for (let i = 0; i < 4; i++) await poll();
  expect(new Set(told).size).toBe(122);
  for(const [repo,kinds] of policy()) for(let i=3;i<64;i++) expect(told.includes(`GitHub maintainer intake ${repo}#${i}`)).toBe(kinds.has(i%2?'pr':'issue'));
  rows[0].title = 'edited'; await poll(); expect(told.length).toBe(122);
  // Simulate journal append succeeding just before a crash writing the new cursor.
  events.splice(events.findLastIndex(e=>e.kind===INTAKE),1); await poll(); expect(told.length).toBe(122);
  rows.unshift(item(64)); await poll(); expect(told.length).toBe(124);
});

test('only a verified mentioning opening covered by intake is handed to the claim callback', async () => {
  const told: Stimulus[] = [];
  const claimed: {repository:string; number:number; body:string}[] = [];
  const row = (n: number, reason: string, repo = 'org/a', updated = later) => ({
    id: String(n), reason, updated_at: updated, repository: { full_name: repo },
    subject: { type: 'Issue', title: 'issue', url: `https://api.github.com/repos/${repo}/issues/${n}` },
  });
  let rows = [row(100, 'mention', 'org/a', t)];
  const send = async (url: string) => {
    if (new URL(url).pathname === '/notifications') return Response.json(rows);
    if (new URL(url).pathname.endsWith('/comments')) return Response.json([]);
    const n = Number(url.split('/').pop());
    const created_at = n === 7 || n === 8 ? '2025-12-31T23:00:00Z' : later;
    return Response.json({ created_at, updated_at: n === 8 ? later : created_at, body: n === 6 || n === 9 ? '@me-too' : 'hello @me!' });
  };
  const p = githubNotificationPoller({
    personal: { login: () => 'me', openings: policy(), claimOpeningMention: opening => { claimed.push(opening); } },
    token: () => 'fixture', events: () => [], send: send as typeof fetch,
  }, s => told.push(s));
  await p.poll();
  rows = [
    row(1, 'mention'), row(2, 'mention', 'ORG/B'), row(3, 'subscribed'), row(4, 'team_mention'),
    row(5, 'author'), row(6, 'mention'), row(7, 'mention'), row(8, 'mention', 'org/b'), row(9, 'mention', 'org/b'),
  ];
  await p.poll();
  await p.poll();
  expect(claimed.map(o => [o.repository, o.number, o.body])).toEqual([['org/b', 2, 'hello @me!']]);
  expect(told.map(({ text }) => JSON.parse(text.split('\n')[2]!))).toMatchObject([
    { repository: 'org/b', number: 8, body: 'hello @me!' },
    { repository: 'org/a', number: 1, body: 'hello @me!' },
  ]);
});
