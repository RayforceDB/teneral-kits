// What `./one setup zulip` tries before anything is kept: whose account the key is. The key goes
// to the organization it belongs to and nowhere else, and nothing here says it back.

type Checked = { ok: true; values?: Record<string, string>; said?: string[]; left?: string[] } | { ok: false; why: string; stop?: boolean };
const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 200);

export const checks = {
  async account(values: Record<string, string>, o: { fetch: typeof fetch }): Promise<Checked> {
    let site = (values.site ?? '').trim();
    if (!/^https?:\/\//i.test(site)) site = `https://${site}`;
    let url: URL;
    try { url = new URL(site); } catch { return { ok: false, why: 'the address of the organization is not an address' }; }
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return { ok: false, why: 'the address must begin with https:// and hold no name or password' };
    const email = (values.email ?? '').trim(), key = (values.api_key ?? '').trim();
    let r: Response;
    try {
      r = await o.fetch(new URL('/api/v1/users/me', url.origin), { headers: { Authorization: `Basic ${Buffer.from(`${email}:${key}`).toString('base64')}` }, signal: AbortSignal.timeout(15_000) });
    } catch (err) { return { ok: false, why: `${url.host} could not be reached: ${reason(err).replaceAll(key, '[key]')}` }; }
    let d: Record<string, unknown> = {};
    try { d = await r.json() as Record<string, unknown>; } catch { /* said below */ }
    if (r.status === 401 || r.status === 403) return { ok: false, why: 'the organization does not know this e-mail with this key' };
    if (r.status !== 200 || d.result !== 'success' || typeof d.user_id !== 'number') return { ok: false, why: `the organization answered ${r.status}${typeof d.msg === 'string' ? `: ${d.msg.slice(0, 160)}` : ''}` };
    const name = typeof d.full_name === 'string' ? d.full_name : email;
    const bot = d.is_bot === true;
    return {
      ok: true,
      values: { site: url.origin, email, api_key: key },
      said: [`Connected: ${name} (${typeof d.email === 'string' ? d.email : email}), ${bot ? 'a bot' : 'a person\'s account'}, in ${url.host}.`],
      left: [
        'Make yourself its owner there: in ./one talk type /owner zulip and send the code it gives to the agent in a direct message from your own account.',
        ...(bot ? [
          'Add the bot to the channels it is to take part in: a bot is in no channel until someone adds it, and a mention in a channel it is not in does not reach it.',
          'Other agents of this project hear a bot in a channel only once it has addressed them; a direct message and a mention are always heard.',
        ] : []),
      ],
    };
  },
};
