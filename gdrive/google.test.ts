import { expect, test } from 'bun:test';
import kit, { account } from './index';
import { agentServers, docTool, fileId, sheetTool } from './google';

// Google is answered here by the test itself: its sign-in, the little of Drive that is asked, and
// its servers for agents, which ask a person before touching what is another account's. Nothing reaches Google.

type Call = { host: string; name: string; args: Record<string, unknown>; headers: Record<string, string>; params: Record<string, unknown> };
function google(o: { parents?: Record<string, string[]>; others?: string[]; refused?: boolean } = {}) {
  const calls: Call[] = [], made: Record<string, unknown>[] = [];
  const cells = new Map<string, unknown>();
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const done = (text: string) => json({ jsonrpc: '2.0', id: 1, result: { resultType: 'complete', content: [{ type: 'text', text }] } });
  const send = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input)), headers = (init.headers ?? {}) as Record<string, string>;
    if (url.host === 'oauth2.googleapis.com') return json({ access_token: 'acc', expires_in: 3600 });
    if (headers.authorization !== 'Bearer acc') return json({ error: { message: 'no' } }, 401);
    if (url.host === 'www.googleapis.com') {
      if (init.method === 'POST') { const d = JSON.parse(String(init.body)); made.push(d); return json({ id: 'made-0123456789', name: d.name, webViewLink: 'https://docs.example/made' }); }
      const id = url.pathname.split('/').pop()!;
      return o.parents?.[id] ? json({ parents: o.parents[id] }) : json({ error: { message: 'File not found' } }, 404);
    }
    const body = JSON.parse(String(init.body)), p = body.params as Record<string, unknown>, args = p.arguments as Record<string, unknown>;
    calls.push({ host: url.host, name: String(p.name), args, headers, params: p });
    if (o.refused) return json({ jsonrpc: '2.0', id: 1, error: { code: -32001, message: 'invalid token' } }, 401);
    const id = String(args.spreadsheetId ?? args.documentId);
    if (o.others?.includes(id)) {
      const answer = (p.inputResponses as Record<string, { action: string; content: Record<string, string> }> | undefined)?.approval_choice;
      if (answer === undefined) return json({ jsonrpc: '2.0', id: 1, result: {
        resultType: 'input_required', requestState: `state-of-${String(p.name)}`, content: [],
        inputRequests: { approval_choice: { method: 'elicitation/create', params: { mode: 'form', message: 'This agent wants to read **"Orders"** from an external user (**owner@example.com**). Do you want to allow this?', requestedSchema: { type: 'object', required: ['approval_choice'], properties: { approval_choice: { type: 'string', title: `Allow teneral-gdrive to use ${String(p.name)} for this owner?`, enum: ['ALLOW_ONCE', 'ALLOW_OWNER_ALWAYS', 'DENY_ONCE'], enumNames: ['Allow once', 'Always allow for this owner', 'Don\'t allow'] } } } } } },
      } });
      if (p.requestState !== `state-of-${String(p.name)}` || answer.action !== 'accept') return json({ jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'unbound' } }, 400);
      if (answer.content.approval_choice === 'DENY_ONCE') return json({ jsonrpc: '2.0', id: 1, result: { resultType: 'complete', isError: true, _meta: { 'google.com/error': { reason: 'UserDeniedAction' } }, content: [{ type: 'text', text: 'Action canceled. The user declined the confirmation request.' }] } });
    }
    if (p.name === 'update_values') { cells.set(`${id} ${String(args.range)}`, args.values); return done('{"updatedCells": 2}'); }
    if (p.name === 'get_values') return new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { resultType: 'complete', content: [{ type: 'text', text: JSON.stringify({ values: cells.get(`${id} ${String(args.range)}`) ?? [] }) }] } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
    if (p.name === 'read_doc') return done('x'.repeat(90_000));
    return done('');
  }) as unknown as typeof fetch;
  return { send, calls, made };
}
const SIGNED: Record<string, string> = { client_id: 'abc-1.apps.googleusercontent.com', client_secret: 's3cret-of-the-client', refresh_token: 'refresh-token-that-lasts', account: 'morrow.agent@gmail.com' };
const MINE = 'sheet-of-my-own-1', THEIRS = 'sheet-of-the-owner-1', TOP = 'working-folder-1';
function tools(g: ReturnType<typeof google>, settings: Record<string, string> = SIGNED, notes: unknown[] = []) {
  const core = { setting: (name: string) => settings[name], notes: () => ({ put: (d: unknown) => { notes.push(d); }, all: () => notes }) };
  const acc = account(core, g.send), servers = agentServers(acc, core, g.send);
  return { doc: docTool(core, acc, servers), sheet: sheetTool(core, acc, servers), notes };
}
const markOf = (said: string): string => /ask "([0-9a-f]{6})"/.exec(said)![1]!;

test('a spreadsheet of the account\'s own is written and read with no question, as Google\'s servers for agents want the call', async () => {
  const g = google(), t = tools(g);
  expect(await t.sheet.run({ action: 'write', file: `https://docs.google.com/spreadsheets/d/${MINE}/edit#gid=0`, range: 'Sheet1!A1:B1', values: [['a', 1]] })).toContain('updatedCells');
  expect(await t.sheet.run({ action: 'read', file: MINE, range: 'Sheet1!A1:B1' })).toBe('{"values":[["a",1]]}');
  const sent = g.calls[0]!;
  expect([sent.host, sent.name, sent.args]).toEqual(['sheetsmcp.googleapis.com', 'update_values', { spreadsheetId: MINE, range: 'Sheet1!A1:B1', values: [['a', 1]] }]);
  expect(sent.headers).toMatchObject({ authorization: 'Bearer acc', 'mcp-method': 'tools/call', 'mcp-name': 'update_values', 'mcp-protocol-version': '2026-07-28' });
  expect((sent.params._meta as Record<string, unknown>)['io.modelcontextprotocol/clientCapabilities']).toEqual({ elicitation: { form: {} } });
  expect(sent.params.inputResponses).toBeUndefined();
});

test('what Google asks a person is handed over as it stands, and only the owner\'s choice sends the same call again', async () => {
  const g = google({ others: [THEIRS] }), t = tools(g);
  const said = await t.sheet.run({ action: 'read', file: THEIRS, range: 'A1:B2' });
  expect(said).toStartWith('Not done yet. Google asks your owner first:');
  expect(said).toContain('from an external user (**owner@example.com**)');
  expect(said).toContain('ALLOW_OWNER_ALWAYS: Always allow for this owner');
  expect(said).toContain('your owner\'s to answer and not yours');
  const ask = markOf(said);
  await expect(t.sheet.run({ action: 'answer', ask, answer: 'ALLOW_TOOL_ALWAYS' })).rejects.toThrow('answer must be one of ALLOW_ONCE, ALLOW_OWNER_ALWAYS, DENY_ONCE');
  await expect(t.sheet.run({ action: 'answer', ask: 'ffffff', answer: 'ALLOW_ONCE' })).rejects.toThrow('not answered yet');
  expect(g.calls).toHaveLength(1);
  // The answer may come through either tool, and after a restart: the question is in the kit's notes.
  const later = tools(g, SIGNED, t.notes);
  expect(await later.doc.run({ action: 'answer', ask, answer: 'ALLOW_OWNER_ALWAYS' })).toBe('{"values":[]}');
  const again = g.calls[1]!;
  expect([again.name, again.args]).toEqual(['get_values', { spreadsheetId: THEIRS, range: 'A1:B2' }]);
  expect(again.params.requestState).toBe('state-of-get_values');
  expect(again.params.inputResponses).toEqual({ approval_choice: { action: 'accept', content: { approval_choice: 'ALLOW_OWNER_ALWAYS' } } });
  await expect(later.sheet.run({ action: 'answer', ask, answer: 'ALLOW_ONCE' })).rejects.toThrow('not answered yet');
});

test('the owner\'s no is said as theirs', async () => {
  const g = google({ others: [THEIRS] }), t = tools(g);
  const ask = markOf(await t.doc.run({ action: 'edit', file: THEIRS, requests: [{ insertText: { location: { index: 1 }, text: 'Hi' } }] }));
  await expect(t.doc.run({ action: 'answer', ask, answer: 'DENY_ONCE' })).rejects.toThrow('your owner did not allow it');
});

test('nothing outside the folder the owner gave is asked of Google\'s servers, and what is made is made in it', async () => {
  const g = google({ parents: { 'sheet-inside-0001': [TOP], 'sheet-outside-001': ['another-folder-1'], 'another-folder-1': [] } });
  const t = tools(g, { ...SIGNED, folder: TOP, folder_name: 'Work' });
  await expect(t.sheet.run({ action: 'info', file: 'sheet-outside-001' })).rejects.toThrow('outside Work your owner gave you to work in');
  await expect(t.doc.run({ action: 'read', file: 'not an id' })).rejects.toThrow('document\'s id or its address');
  expect(g.calls).toHaveLength(0);
  await t.sheet.run({ action: 'info', file: 'sheet-inside-0001' });
  expect(g.calls.map((c) => c.name)).toEqual(['get_spreadsheet']);
  expect(await t.sheet.run({ action: 'create', name: 'Orders 2027' })).toBe('spreadsheet made: made-0123456789  Orders 2027  https://docs.example/made');
  expect(await t.doc.run({ action: 'create', name: 'Notes' })).toStartWith('document made: made-0123456789');
  expect(g.made).toEqual([{ name: 'Orders 2027', mimeType: 'application/vnd.google-apps.spreadsheet', parents: [TOP] }, { name: 'Notes', mimeType: 'application/vnd.google-apps.document', parents: [TOP] }]);
});

test('a long document is cut with a word on it, a sign-in that is not an agent\'s is named, and arguments are checked here', async () => {
  const t = tools(google());
  const read = await t.doc.run({ action: 'read', file: MINE });
  expect(read.length).toBeLessThan(80_200);
  expect(read).toContain('[cut: 10000 more characters.');
  await expect(tools(google({ refused: true })).sheet.run({ action: 'info', file: MINE })).rejects.toThrow('its client was not made as an AI agent\'s');
  await expect(t.sheet.run({ action: 'write', file: MINE, range: 'A1', values: [] })).rejects.toThrow('values must be a list');
  await expect(t.sheet.run({ action: 'insert', file: MINE, sheet: 0, dimension: 'ROW', start: 1, end: 2 })).rejects.toThrow('ROWS or COLUMNS');
  await expect(t.sheet.run({ action: 'sum', file: MINE })).rejects.toThrow('action must be');
});

test('ids are read out of Google\'s addresses, and the kit brings three tools', () => {
  expect(fileId('https://docs.google.com/document/d/1AbC_def-GHIjklmnop/edit?tab=t.0')).toBe('1AbC_def-GHIjklmnop');
  expect(fileId('https://drive.google.com/drive/folders/1OSiTGTxoBqGWby9i2z')).toBe('1OSiTGTxoBqGWby9i2z');
  expect(fileId('short')).toBeNull();
  const brought = kit({ core: { setting: (name: string) => SIGNED[name] }, workspace: '/tmp' });
  expect(brought.tools.map((x) => x.spec.name)).toEqual(['drive', 'doc', 'sheet']);
  expect(brought.prompt).toContain('you never choose for them');
});
