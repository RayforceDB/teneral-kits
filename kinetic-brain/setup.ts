// What `./one setup kinetic-brain` tries before anything is kept: whether the hub knows the token, and
// that it is an operator's or a lead's and not an agent's. The token goes to that hub and nowhere
// else, and nothing here says it back.

type Checked = { ok: true; values?: Record<string, string>; said?: string[]; left?: string[] } | { ok: false; why: string; stop?: boolean };
const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 200);

export const checks = {
  async hub(values: Record<string, string>, o: { fetch: typeof fetch }): Promise<Checked> {
    let site = (values.hub ?? '').trim();
    if (!/^[a-z]+:\/\//i.test(site)) site = `https://${site}`;
    let url: URL;
    try { url = new URL(site); } catch { return { ok: false, why: 'the hub\'s address is not an address' }; }
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return { ok: false, why: 'the hub\'s address must begin with https:// and hold no name or password' };
    const token = (values.token ?? '').trim();
    let r: Response;
    try {
      r = await o.fetch(new URL('/mcp', url.origin), {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
    } catch (err) { return { ok: false, why: `${url.host} could not be reached: ${reason(err).replaceAll(token, '[token]')}` }; }
    if (r.status === 401) return { ok: false, why: 'the hub does not know this token: make one on the hub with kinetic-hub token create lead --lead' };
    let d: Record<string, unknown> = {};
    try { d = await r.json() as Record<string, unknown>; } catch { /* said below */ }
    const result = d.result as { tools?: { name?: unknown }[] } | undefined;
    if (r.status !== 200 || !Array.isArray(result?.tools)) return { ok: false, why: `${url.host} answered ${r.status}: is it a Kinetic hub?` };
    const names = new Set(result.tools.map((t) => t?.name));
    if (!names.has('role_define') || !names.has('task_prioritize')) return { ok: false, why: 'this token is an agent\'s, for one attempt: the lead needs one made with kinetic-hub token create lead --lead' };
    return {
      ok: true,
      values: { hub: url.origin, token },
      said: [`${url.host} knows the token: the agent may steer the hub as its lead.`],
      left: [
        'The agent hears the hub from now on and leads it: it triages issues, gives real backlog work to agents with a reason, keeps each issue\'s work as a draft until its reviews approve it, publishes it, asks people what is theirs to decide, answers @lead, decides approvals and learns from what is merged or closed.',
        `It is woken once it holds an intention that names the hub's addresses: ${url.origin}/tasks, ${url.origin}/waiting and ${url.origin}/projects, which covers every project's issues and pull requests. It is told that intention when it first connects (kinetic_status gives it again); ask it to watch the hub.`,
      ],
    };
  },
};
