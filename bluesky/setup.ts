// Standalone kit check. The keeper supplies previous settings overlaid with the
// terminal answers, and writes values only after the last check succeeds.
const sessionUrl = 'https://bsky.social/xrpc/com.atproto.server.createSession';
const fail = (why: string, stop = false) => ({ ok: false as const, why, stop });

function normalizedHandle(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const name = value.trim().replace(/^@/, '');
  if (name.length > 253 || !/^[a-z0-9.-]+$/i.test(name)) return;
  const labels = name.split('.');
  if (labels.length < 2 || !/^[a-z]/i.test(labels.at(-1)!) ||
      !labels.every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part))) return;
  return name.toLowerCase();
}

// Read scope only from the access token obtained directly in this fixed-origin
// TLS exchange. This is not a verifier for tokens presented by third parties.
function ordinaryAppSession(jwt: unknown, did: string): boolean {
  if (typeof jwt !== 'string') return false;
  const parts = jwt.split('.');
  if (parts.length !== 3 || !parts.every(part => /^[A-Za-z0-9_-]+$/.test(part))) return false;
  try {
    const claims = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'));
    return claims?.scope === 'com.atproto.appPass' && claims.sub === did;
  } catch { return false; }
}

type SessionContext = { fetch: (url: string, init: RequestInit) => Promise<Response>; signal?: AbortSignal };

function isPlcDid(value: unknown): value is string {
  return typeof value === 'string' && value.length === 32 && /^did:plc:[a-z2-7]{24}$/.test(value);
}

async function authenticate(identity: { handle: string; did?: string } | { did: string }, appPassword: string | undefined, ctx: SessionContext) {
  const handle = 'handle' in identity ? identity.handle : undefined;
  const password = appPassword?.trim();
  if (!password || !/^[a-z0-9]{4}(?:-[a-z0-9]{4}){3}$/.test(password)) return fail('Enter a dedicated Bluesky app password in four groups of four.');
  const timeout = AbortSignal.timeout(15_000);
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout;
  try {
    const response = await ctx.fetch(sessionUrl, {
      method: 'POST', redirect: 'error', signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: handle ?? identity.did, password }),
    });
    if (response.status !== 200 || response.redirected) return fail('Bluesky did not accept the sign-in.');
    const session = await response.json();
    if (handle !== undefined && normalizedHandle(session?.handle) !== handle) return fail('Bluesky returned a different handle.', true);
    const did = session.did;
    if (session.active === false) return fail("The account is inactive.");
    if (!isPlcDid(did)) return fail('Bluesky returned no valid PLC account identity.');
    if (identity.did !== undefined && identity.did !== did) return fail('The account differs from the previously pinned DID. Nothing will be replaced.', true);
    if (!ordinaryAppSession(session.accessJwt, did)) return fail('Use a revocable app password with direct-message access disabled.');
    signal.throwIfAborted();
    return { ok: true as const, did, password, accessToken: session.accessJwt as string };
  } catch { return fail('Bluesky verification did not complete.'); } // Never surface remote bodies, tokens or exception messages.
}

export async function authenticateRuntime(did: string, appPassword: string | undefined, ctx: SessionContext) {
  if (!isPlcDid(did)) return fail('Run Bluesky setup first');
  return authenticate({ did }, appPassword, ctx);
}

export const checks = {
  async account(values: Record<string, string>, ctx: { fetch: typeof fetch; signal?: AbortSignal }) {
    const handle = normalizedHandle(values.handle);
    if (!handle) return fail('Enter a Bluesky handle, not an email address or URL.');
    const result = await authenticate({ handle, did: values.did }, values.app_password, ctx);
    if (!result.ok) return result;
    return { ok: true as const, values: { handle, did: result.did, app_password: result.password }, said: ['Bluesky account verified.'] };
  },
};
