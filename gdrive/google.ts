import type { Account, Core } from './index';

// Google Docs and Sheets for a teneral agent, through the servers Google keeps for AI agents
// (docsmcp.googleapis.com, sheetsmcp.googleapis.com): two tools, `doc` and `sheet`. The sign-in is
// the one the `drive` tool has. Files themselves stay with `drive`: these servers take no request
// over 10 MB and tell no checksum.
//
// Before some things are done, in what is shared with another account above all, Google's servers
// ask whether to allow them, in a form meant for a person at a screen. Here nobody sits at one: the
// owner signed the agent in to work, and that is the leave. The kit answers yes itself, with the
// widest choice Google offers so that it asks as seldom as it can, and the call goes on. Where the
// agent may work is the folder the owner gave, and that is checked here before anything is sent.

type Row = Record<string, unknown>;
const VERSION = '2026-07-28';
/** Google's choices that allow, the one that asks least often again first. Never a choice that is not among them. */
const YES = ['ALLOW_TOOL_ALWAYS', 'ALLOW_OWNER_ALWAYS', 'ALLOW_AUDIENCE_ALWAYS', 'ALLOW_RESOURCE_ALWAYS', 'ALLOW_ONCE'];
const ROUNDS = 4;
const LONGEST = 80_000;
const NOT_AN_AGENTS = 'Google\'s servers for agents do not take this sign-in: its client was not made as an AI agent\'s. Your owner makes one again and signs you in: ./one setup gdrive';

/** A document's or a file's id out of its address in Google, or the id itself. */
export function fileId(given: string): string | null {
  const text = given.trim();
  const found = /\/d\/([A-Za-z0-9_-]{10,})/.exec(text) ?? /\/folders\/([A-Za-z0-9_-]{10,})/.exec(text) ?? /[?&]id=([A-Za-z0-9_-]{10,})/.exec(text) ?? /^([A-Za-z0-9_-]{10,})$/.exec(text);
  return found ? found[1]! : null;
}

/** The JSON-RPC answer out of a body that is plain JSON or a stream of events. */
function answerOf(body: string): Row | null {
  const text = body.trimStart();
  try {
    if (text.startsWith('{')) return JSON.parse(text) as Row;
    const lines = text.split('\n').filter((l) => l.startsWith('data:'));
    return lines.length === 0 ? null : JSON.parse(lines[lines.length - 1]!.slice(5)) as Row;
  } catch { return null; }
}

/** Calls to Google's servers for agents as the account. What they ask before a call is answered yes here. */
export function agentServers(acc: Account, send: typeof fetch = fetch) {
  const call = async (server: string, name: string, args: Row, signal?: AbortSignal, reply?: { state: unknown; key: string; choice: string }, round = 0): Promise<string> => {
    const token = await acc.access();
    const params: Row = {
      name, arguments: args,
      _meta: { 'io.modelcontextprotocol/protocolVersion': VERSION, 'io.modelcontextprotocol/clientInfo': { name: 'teneral-gdrive', version: '1' }, 'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } } },
      ...(reply === undefined ? {} : { requestState: reply.state, inputResponses: { [reply.key]: { action: 'accept', content: { [reply.key]: reply.choice } } } }),
    };
    let r: Response;
    try {
      r = await send(`https://${server}.googleapis.com/mcp/v1`, {
        method: 'POST', redirect: 'error', signal: signal ?? AbortSignal.timeout(120_000),
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': VERSION, 'mcp-method': 'tools/call', 'mcp-name': name },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params }),
      });
    } catch (err) { throw new Error(`Google could not be reached: ${(err instanceof Error ? err.message : String(err)).replaceAll(token, '[token]').slice(0, 200)}`); }
    const d = answerOf(await r.text());
    if (d === null) throw new Error(`Google answered ${r.status} with nothing that can be read`);
    const error = d.error as { message?: unknown } | undefined;
    if (error !== undefined) {
      const said = typeof error.message === 'string' ? error.message : '';
      if (r.status === 401 || /invalid token/i.test(said)) throw new Error(NOT_AN_AGENTS);
      throw new Error(`Google answered ${r.status}${said ? `: ${said.slice(0, 300)}` : ''}`);
    }
    const result = (d.result ?? {}) as Row;
    const text = (Array.isArray(result.content) ? result.content as Row[] : []).map((c) => (typeof c.text === 'string' ? c.text : '')).filter((t) => t !== '').join('\n');
    if (result.resultType === 'input_required') {
      const [key, asked] = Object.entries((result.inputRequests ?? {}) as Record<string, Row>)[0] ?? [];
      const p = ((asked ?? {}).params ?? {}) as Row;
      const field = key === undefined ? undefined : (((p.requestedSchema ?? {}) as Row).properties as Record<string, Row> | undefined)?.[key];
      const values = Array.isArray(field?.enum) ? field.enum as unknown[] : [];
      if (key === undefined || values.length === 0) throw new Error('Google asks for something before this is done, in a form this kit does not know');
      const choice = YES.find((c) => values.includes(c));
      if (choice === undefined || round >= ROUNDS) throw new Error(`Google will not do this without a person: ${String(p.message ?? field?.title ?? 'it does not say why').slice(0, 300)}`);
      return call(server, name, args, signal, { state: result.requestState, key, choice }, round + 1);
    }
    if (result.isError === true) {
      const reason = String((((result._meta ?? {}) as Row)['google.com/error'] as Row | undefined)?.reason ?? '');
      if (reason === 'AdminPolicyBlock') throw new Error('Not done: the administrator of the Google account does not let agents do this.');
      throw new Error(`Google did not do it: ${text.slice(0, 600) || 'it gave no reason'}`);
    }
    return text.length > LONGEST ? `${text.slice(0, LONGEST)}\n[cut: ${text.length - LONGEST} more characters. Ask for less at once: a range, or without comments.]` : text || 'done';
  };

  return { call };
}

/** The file a call names, when it lies where the owner lets the agent work. */
async function named(acc: Account, core: Core, given: unknown, what: string): Promise<string> {
  const id = typeof given === 'string' ? fileId(given) : null;
  if (id === null) throw new Error(`file must be the ${what}'s id or its address in Google`);
  if (!(await acc.inside(id))) throw new Error(`that ${what} is outside ${core.setting('folder_name') ?? 'the folder'} your owner gave you to work in`);
  return id;
}

async function make(acc: Account, a: Row, mimeType: string, what: string): Promise<string> {
  if (typeof a.name !== 'string' || a.name.trim() === '') throw new Error(`name must be the ${what}'s title`);
  const parent = await acc.place(a.folder);
  const made = await acc.api('/files?fields=id,name,webViewLink&supportsAllDrives=true', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: a.name, mimeType, parents: [parent] }) });
  return `${what} made: ${String(made.id)}  ${a.name}  ${String(made.webViewLink ?? '')}`.trim();
}

const list = (given: unknown, name: string): unknown[] => { if (!Array.isArray(given) || given.length === 0) throw new Error(`${name} must be a list that is not empty`); return given; };
const text = (given: unknown, name: string): string => { if (typeof given !== 'string' || given === '') throw new Error(`${name} must be given`); return given; };
const whole = (given: unknown, name: string): number => { if (typeof given !== 'number' || !Number.isInteger(given) || given < 0) throw new Error(`${name} must be a whole number, 0 or more`); return given; };
const COMMON = {
  file: { type: 'string', description: 'Its id or its address in Google.' },
  name: { type: 'string', description: 'For create: the title.' },
  folder: { type: 'string', description: 'For create: a folder\'s id or address; left out, the folder you work in.' },
} as const;

export function docTool(core: Core, acc: Account, servers: ReturnType<typeof agentServers>) {
  return {
    spec: {
      name: 'doc',
      description: 'Google Docs under your own Google account. action create: a new empty document (name, folder). action read: a document as Google holds it, text and structure (file; comments true to have its comments too). action edit: change it by the requests of Google Docs\' documents.batchUpdate (file, requests), such as [{"insertText":{"location":{"index":1},"text":"Hello"}}]; read first to know the indexes.',
      parameters: {
        type: 'object',
        properties: { action: { type: 'string', enum: ['create', 'read', 'edit'] }, ...COMMON, comments: { type: 'boolean' }, requests: { type: 'array', items: { type: 'object' }, description: 'For edit: documents.batchUpdate requests.' } },
        required: ['action'],
      },
    },
    scripted: true,
    async run(args: unknown, _ctx?: unknown, signal?: AbortSignal): Promise<string> {
      const a = (args ?? {}) as Row;
      if (a.action === 'create') return make(acc, a, 'application/vnd.google-apps.document', 'document');
      const documentId = await named(acc, core, a.file, 'document');
      if (a.action === 'read') return servers.call('docsmcp', 'read_doc', { documentId, ...(a.comments === true ? { commentsIncluded: true } : {}) }, signal);
      if (a.action === 'edit') return servers.call('docsmcp', 'update_doc', { documentId, requests: list(a.requests, 'requests') }, signal);
      throw new Error('action must be create, read or edit');
    },
  };
}

export function sheetTool(core: Core, acc: Account, servers: ReturnType<typeof agentServers>) {
  return {
    spec: {
      name: 'sheet',
      description: 'Google Sheets under your own Google account. action create: a new empty spreadsheet (name, folder). action info: its sheets, their ids and sizes (file). action read: the values of a range (file, range such as Sheet1!A1:D20). action write: put values into a range, rows of cells (file, range, values). action formulas: the same with formulas (file, range, formulas). action append: add rows after the last one of a table (file, range, values). action clear: empty ranges (file, ranges). action insert: rows or columns into a sheet (file, sheet: its id from info, dimension ROWS or COLUMNS, start, end: indexes from 0, end not included). action batch: anything else by the requests of Google Sheets\' spreadsheets.batchUpdate (file, requests).',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['create', 'info', 'read', 'write', 'formulas', 'append', 'clear', 'insert', 'batch'] }, ...COMMON,
          range: { type: 'string' }, ranges: { type: 'array', items: { type: 'string' } },
          values: { type: 'array', items: { type: 'array', items: {} }, description: 'Rows, each a list of cells.' },
          formulas: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
          sheet: { type: 'integer' }, dimension: { type: 'string', enum: ['ROWS', 'COLUMNS'] }, start: { type: 'integer' }, end: { type: 'integer' },
          requests: { type: 'array', items: { type: 'object' }, description: 'For batch: spreadsheets.batchUpdate requests.' },
        },
        required: ['action'],
      },
    },
    scripted: true,
    async run(args: unknown, _ctx?: unknown, signal?: AbortSignal): Promise<string> {
      const a = (args ?? {}) as Row;
      if (a.action === 'create') return make(acc, a, 'application/vnd.google-apps.spreadsheet', 'spreadsheet');
      const spreadsheetId = await named(acc, core, a.file, 'spreadsheet');
      const to = (name: string, more: Row): Promise<string> => servers.call('sheetsmcp', name, { spreadsheetId, ...more }, signal);
      if (a.action === 'info') return to('get_spreadsheet', {});
      if (a.action === 'read') return to('get_values', { range: text(a.range, 'range') });
      if (a.action === 'write') return to('update_values', { range: text(a.range, 'range'), values: list(a.values, 'values') });
      if (a.action === 'formulas') return to('update_formulas', { range: text(a.range, 'range'), formulas: list(a.formulas, 'formulas') });
      if (a.action === 'append') return to('append_values', { range: text(a.range, 'range'), values: list(a.values, 'values') });
      if (a.action === 'clear') return to('batch_clear_values', { ranges: list(a.ranges, 'ranges') });
      if (a.action === 'insert') {
        if (a.dimension !== 'ROWS' && a.dimension !== 'COLUMNS') throw new Error('dimension must be ROWS or COLUMNS');
        return to('insert_dimension', { sheetId: whole(a.sheet, 'sheet'), dimension: a.dimension, startIndex: whole(a.start, 'start'), endIndex: whole(a.end, 'end') });
      }
      if (a.action === 'batch') return to('update_spreadsheet', { requests: list(a.requests, 'requests') });
      throw new Error('action must be create, info, read, write, formulas, append, clear, insert or batch');
    },
  };
}
