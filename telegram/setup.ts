// What `./one setup telegram` tries before anything is kept: which bot the token is, and whether
// something else already takes its messages. The token goes to Telegram and nowhere else, and
// nothing here says it back.

type Checked = { ok: true; values?: Record<string, string>; said?: string[]; left?: string[] } | { ok: false; why: string; stop?: boolean };
const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 200);

export const checks = {
  async bot(values: Record<string, string>, o: { fetch: typeof fetch }): Promise<Checked> {
    const token = (values.token ?? '').trim();
    const call = async (method: string): Promise<Record<string, unknown> | string> => {
      let r: Response;
      try { r = await o.fetch(`https://api.telegram.org/bot${token}/${method}`, { signal: AbortSignal.timeout(15_000) }); } catch (err) { return `Telegram could not be reached: ${reason(err).replaceAll(token, '[token]')}`; }
      let d: Record<string, unknown> = {};
      try { d = await r.json() as Record<string, unknown>; } catch { /* said below */ }
      if (r.status === 401 || r.status === 404) return 'Telegram does not know this token';
      if (r.status !== 200 || d.ok !== true || typeof d.result !== 'object' || d.result === null) return `Telegram answered ${r.status}${typeof d.description === 'string' ? `: ${d.description.slice(0, 160)}` : ''}`;
      return d.result as Record<string, unknown>;
    };
    const me = await call('getMe');
    if (typeof me === 'string') return { ok: false, why: me };
    if (me.is_bot !== true || typeof me.id !== 'number') return { ok: false, why: 'that token is not a bot\'s' };
    const hook = await call('getWebhookInfo');
    if (typeof hook === 'string') return { ok: false, why: hook };
    const username = typeof me.username === 'string' ? me.username : '';
    if (typeof hook.url === 'string' && hook.url !== '') {
      let host = hook.url;
      try { host = new URL(hook.url).host; } catch { /* said as it is */ }
      return { ok: false, stop: true, why: `This bot's messages are sent to a webhook (${host}): something else takes them, and the agent would hear nothing. Give the agent a bot of its own, or take the webhook away, then set it up again.` };
    }
    return {
      ok: true,
      values: { token },
      said: [`Connected: @${username} (${typeof me.first_name === 'string' ? me.first_name : ''}).`],
      left: [
        `Make yourself its owner there: in ./one talk type /owner telegram and send the code it gives to @${username} in a direct message from your own account.`,
        me.can_read_all_group_messages === true
          ? 'In a group it hears everything that is said: its privacy mode is off.'
          : 'In a group it hears only what mentions it, answers to it and commands: its privacy mode is on. To let it hear a whole group, send /setprivacy to @BotFather, choose the bot and Disable, then remove it from the group and add it again.',
        'One bot serves one agent: give every agent a bot of its own.',
      ],
    };
  },
};
