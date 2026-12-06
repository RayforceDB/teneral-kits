// What `./one setup agentmail` tries before anything is kept: whether AgentMail knows the key.
// The key goes to AgentMail and nowhere else, and nothing here says it back.

type Checked = { ok: true; values?: Record<string, string>; said?: string[]; left?: string[] } | { ok: false; why: string; stop?: boolean };

export const checks = {
  async key(values: Record<string, string>, o: { fetch: typeof fetch }): Promise<Checked> {
    const key = (values.api_key ?? '').trim();
    let r: Response;
    try { r = await o.fetch('https://api.agentmail.to/v0/inboxes', { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000), redirect: 'error' }); }
    catch (err) { return { ok: false, why: `AgentMail could not be reached: ${(err instanceof Error ? err.message : String(err)).slice(0, 200).replaceAll(key, '[key]')}` }; }
    if (r.status === 401 || r.status === 403) return { ok: false, why: 'AgentMail does not know this key' };
    let d: Record<string, unknown> = {};
    try { d = await r.json() as Record<string, unknown>; } catch { /* said below */ }
    if (r.status !== 200) return { ok: false, why: `AgentMail answered ${r.status}` };
    const inboxes = Array.isArray(d.inboxes) ? d.inboxes.length : null;
    return { ok: true, values: { api_key: key }, said: [inboxes === null ? 'AgentMail knows the key.' : `AgentMail knows the key: it opens ${inboxes === 1 ? 'one inbox' : `${inboxes} inboxes`}.`], left: inboxes === 0 ? ['The account has no inbox yet: make one in the AgentMail console, and the agent is told of what comes to it.'] : [] };
  },
};
