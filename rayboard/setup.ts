import { rayboardUrl } from './index';

// What `./one setup rayboard` looks at before anything is kept: that the address is one the token
// may travel to. The board itself is not asked anything here: the agent's first poll says, in its
// own line, whether the board knows the token.

type Checked = { ok: true; values?: Record<string, string>; said?: string[]; left?: string[] } | { ok: false; why: string; stop?: boolean };

export const checks = {
  board(values: Record<string, string>): Checked {
    let url: string;
    try { url = rayboardUrl((values.url ?? '').trim()); } catch (err) { return { ok: false, why: err instanceof Error ? err.message : String(err) }; }
    const owner = (values.TENERAL_RAYBOARD_OWNER_ID ?? '').trim();
    return {
      ok: true, values: { ...values, url },
      said: [`Kept: the board at ${new URL(url).host}. The board was not asked anything here; the agent says at its next turn if the board does not know the token.`],
      left: owner === '' ? ['No account there is held to be yours yet: set it up again with the id of your own account, and the agent takes that account\'s words for yours.'] : [],
    };
  },
};
