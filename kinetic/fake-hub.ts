import type { Server, ServerWebSocket } from 'bun';

// A Kinetic hub for the kit's tests: the subset of the bus (hello, auth {token}, subscribe {topics,
// since} with replay, `event` notifications) and of MCP over HTTP (tools/call, tools/list,
// resources/read with a bearer token) that the brain uses, over an event log the test writes to.

type Row = Record<string, unknown>;
export interface Ev { seq: number; ts: number; type: string; subject: string; data: Row }
interface Peer { authed: string | null; topics: Set<string> | null }

const family = (type: string): string => {
  const f = type.split('.')[0]!;
  return f === 'task' ? 'tasks' : f === 'node' ? 'nodes' : f === 'room' ? 'rooms' : f === 'role' ? 'roles' : f === 'project' ? 'projects' : f;
};

export function fakeHub(o: { tokens: Record<string, string> }) {
  const events: Ev[] = [];
  const sockets = new Set<ServerWebSocket<Peer>>();
  const calls: { tool: string; args: Row; auth: string | null }[] = [];
  const auths: string[] = [];
  const subscribes: { topics: string[]; since?: number }[] = [];
  const tasks = new Map<string, Row>();
  const waiting: Row[] = [];
  /** What a tool answers, when the test says; otherwise what the hub would. */
  const answers = new Map<string, (args: Row, name: string) => unknown>();
  let connections = 0;

  const send = (ws: ServerWebSocket<Peer>, m: Row): void => { ws.send(JSON.stringify({ jsonrpc: '2.0', ...m })); };
  const matches = (p: Peer, e: Ev): boolean => p.topics !== null && (p.topics.has('all') || p.topics.has(family(e.type)));
  function push(type: string, subject: string, data: Row = {}): Ev {
    const e: Ev = { seq: events.length + 1, ts: Date.now(), type, subject, data };
    events.push(e);
    for (const ws of sockets) if (matches(ws.data, e)) send(ws, { method: 'event', params: e });
    return e;
  }
  const brainOf = (req: Request): string | null => {
    const bearer = /^Bearer (\S+)$/.exec(req.headers.get('authorization') ?? '')?.[1];
    return bearer === undefined ? null : o.tokens[bearer] ?? null;
  };
  class Refusal extends Error {}
  function tool(name: string, a: Row, brain: string): unknown {
    const answer = answers.get(name);
    if (answer !== undefined) return answer(a, name);
    switch (name) {
      case 'task_get': { const t = tasks.get(String(a.id)); if (!t) throw new Refusal('No such task'); return a.journal === false ? { ...t, journal: undefined } : t; }
      case 'tasks_list': return [...tasks.values()];
      case 'waiting_list': return waiting;
      case 'events_since': return events.filter((e) => e.seq > Number(a.since ?? 0));
      case 'room_post': {
        const e = push('room.message', String(a.room), {
          from: { kind: 'brain', name: brain }, kind: a.kind ?? 'message', text: a.text,
          mentions: Array.isArray(a.mentions) ? a.mentions : [], ...(a.reply_to !== undefined ? { reply_to: a.reply_to } : {}), ...(a.decision ? { decision: a.decision } : {}),
        });
        return { seq: e.seq, room: a.room };
      }
      case 'role_remove': throw new Refusal(`No role ${a.name}`);
      default: return { ok: true };
    }
  }

  const server: Server<Peer> = Bun.serve<Peer>({
    port: 0,
    async fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname === '/bus/v1') return srv.upgrade(req, { data: { authed: null, topics: null } }) ? undefined : new Response('upgrade', { status: 400 });
      if (url.pathname !== '/mcp' || req.method !== 'POST') return new Response('not found', { status: 404 });
      const brain = brainOf(req);
      if (brain === null) return Response.json({ error: 'unauthorized' }, { status: 401 });
      const m = await req.json() as Row;
      const ok = (result: unknown) => Response.json({ jsonrpc: '2.0', id: m.id, result });
      const params = (m.params ?? {}) as Row;
      if (m.method === 'tools/list') return ok({ tools: ['tasks_list', 'task_get', 'role_define', 'task_prioritize', 'room_post'].map((n) => ({ name: n })) });
      if (m.method === 'resources/read') { calls.push({ tool: `read ${params.uri}`, args: {}, auth: brain }); return ok({ contents: [{ uri: params.uri, mimeType: 'application/json', text: JSON.stringify([{ name: 'review', prompt: 'Review it.', version: 1 }]) }] }); }
      if (m.method !== 'tools/call') return Response.json({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } });
      const name = String(params.name), args = (params.arguments ?? {}) as Row;
      calls.push({ tool: name, args, auth: brain });
      try {
        const value = tool(name, args, brain);
        return ok({ content: [{ type: 'text', text: JSON.stringify(value) }] });
      } catch (err) {
        if (err instanceof Refusal) return ok({ content: [{ type: 'text', text: err.message }], isError: true });
        throw err;
      }
    },
    websocket: {
      open(ws) { sockets.add(ws); connections++; send(ws, { method: 'hello', params: { protocol: 'kinetic.bus.v1', nonce: 'n', now: Date.now() } }); },
      close(ws) { sockets.delete(ws); },
      message(ws, raw) {
        const m = JSON.parse(String(raw)) as Row;
        const p = (m.params ?? {}) as Row;
        if (m.method === 'auth') {
          const name = o.tokens[String(p.token)];
          auths.push(String(p.token));
          // As the hub does: the refusal, then the socket closed.
          if (name === undefined) { send(ws, { id: m.id, error: { code: 4003, message: 'Unknown token' } }); ws.close(4001, 'unauthorized'); return; }
          ws.data.authed = name;
          send(ws, { id: m.id, result: { kind: 'token', name } });
          return;
        }
        if (m.method === 'subscribe') {
          if (ws.data.authed === null) { send(ws, { id: m.id, error: { code: 4003, message: 'Topics not open to this client' } }); return; }
          const topics = (p.topics as string[]) ?? [];
          subscribes.push({ topics, ...(typeof p.since === 'number' ? { since: p.since } : {}) });
          const peer: Peer = { ...ws.data, topics: new Set(topics) };
          let last = typeof p.since === 'number' ? p.since : events.length;
          if (typeof p.since === 'number') for (const e of events) if (e.seq > p.since) { if (matches(peer, e)) send(ws, { method: 'event', params: e }); last = e.seq; }
          ws.data.topics = peer.topics;
          send(ws, { id: m.id, result: { seq: last, replayed: 0, more: false } });
        }
      },
    },
  });

  return {
    origin: `http://127.0.0.1:${server.port}`,
    events, calls, auths, subscribes, tasks, waiting, answers, push,
    connections: () => connections,
    live: () => [...sockets].filter((ws) => ws.data.topics !== null).length,
    /** Every socket closed from the hub's side, as when it restarts. */
    drop: () => { for (const ws of sockets) ws.close(1012, 'restart'); },
    stop: () => { server.stop(true); },
  };
}
