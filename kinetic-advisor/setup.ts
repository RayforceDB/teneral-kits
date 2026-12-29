// What `./one setup kinetic-advisor` tries before anything is kept: whether the hub knows the token, and that it is an
// advisor's. The token goes to that hub and nowhere else, and nothing here says it back.

type Checked = { ok: true; values?: Record<string, string>; said?: string[]; left?: string[] } | { ok: false; why: string; stop?: boolean };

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
    } catch (err) { return { ok: false, why: `${url.host} could not be reached: ${(err instanceof Error ? err.message : String(err)).replaceAll(token, '[token]').slice(0, 200)}` }; }
    if (r.status === 401) return { ok: false, why: 'the hub does not know this token: make one on the hub with kinetic-hub token create advisor --advisor' };
    let d: Record<string, unknown> = {};
    try { d = await r.json() as Record<string, unknown>; } catch { /* said below */ }
    const result = d.result as { tools?: { name?: unknown }[] } | undefined;
    if (r.status !== 200 || !Array.isArray(result?.tools)) return { ok: false, why: `${url.host} answered ${r.status}: is it a Kinetic hub?` };
    const names = new Set(result.tools.map((t) => t?.name));
    if (names.has('item_give')) return { ok: false, why: 'this token may run the hub: it is a lead\'s or an operator\'s. The advisor\'s is made with kinetic-hub token create advisor --advisor' };
    if (!names.has('advice_wanted')) return { ok: false, why: 'this token is no advisor\'s: make one with kinetic-hub token create advisor --advisor, on Kinetic 1.12 or newer' };
    return {
      ok: true, values: { hub: url.origin, token },
      said: [`${url.host} knows the token: the agent may advise its lead.`],
      left: ['Only the lead\'s questions wake the agent. If it led this hub before: it drops the kit kinetic-brain and its intention to watch the hub, and its lead token is revoked there.'],
    };
  },
};
