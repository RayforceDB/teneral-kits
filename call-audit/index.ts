interface Core { call(name: string, args: unknown): Promise<string> }
interface Row { id: string; call?: string; value?: string }
const description = 'Match tool intent IDs in [since,until) to result IDs before resultsUntil (default until). Past UTC seconds or milliseconds. Split at 100 intents, retaining the result horizon. Missing means absent within bounds. No arguments or outputs.';

function time(t: unknown): string {
  if (typeof t === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(t) && Number.isFinite(Date.parse(t))) {
    const iso = new Date(t).toISOString();
    if (t === iso || t === iso.replace('.000Z','Z')) return iso;
  }
  throw Error('Expected absolute UTC time');
}

async function audit(core: Core, args: any) {
  const {name} = args;
  const since = time(args.since), until = time(args.until), horizon = time(args.resultsUntil ?? until);
  if (typeof name !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(name) || since >= until || horizon < until || Date.parse(horizon) > Date.now()) throw Error('Invalid tool or time bounds');

  async function rows(intent: boolean, has?: string[]): Promise<Row[]> {
    const type = intent ? 'tool.intent' : 'tool.result';
    const filter = intent ? {type, since, until, source:[name]} : {type, since, until:horizon, has};
    const count = Number(/^(\d+) counted\./.exec(await core.call('events', {...filter, count:'all'}))?.[1]);
    if (count === 0) return [];
    const limit = intent ? 100 : 500;
    if (!(count <= limit)) throw Error('Unavailable count or too many rows; split window');
    const field = intent ? 'name' : 'ok';
    const text = await core.call('events', {...filter, limit, fields:['callId',field], strict:true});
    const out: Row[] = [];
    for (const line of text.split('\n')) {
      const header = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d  ([a-f0-9-]{36})  (tool\.(?:intent|result))$/.exec(line);
      if (header?.[2] === type) { out.push({id:header[1]!}); continue; }
      const row = out.at(-1);
      if (row && line.startsWith('    callId: ')) row.call = line.slice(12);
      else if (row && line.startsWith(`    ${field}: `)) row.value = line.slice(field.length + 6);
      else throw Error('Unexpected events format');
    }
    if (out.length !== count) throw Error('Incomplete events');
    return out;
  }

  const intents = await rows(true), passed: string[][] = [], failed: string[][] = [];
  const unmatched: {id:string; reason:string}[] = [];
  const valid = intents.filter(r => {
    if (r.value !== name || !r.call || !/^\S{2,200}$/.test(r.call)) unmatched.push({id:r.id, reason:'invalid-intent'});
    else if (intents.some(other => other !== r && other.call === r.call)) unmatched.push({id:r.id, reason:'duplicate-intent'});
    else return true;
    return false;
  });
  for (let i=0; i<valid.length; i+=6) {
    const batch = valid.slice(i,i+6);
    const results = await rows(false,batch.map(r => r.call!));
    for (const r of batch) {
      const exact = results.filter(s => s.call === r.call);
      const hit = exact[0];
      if (!hit) unmatched.push({id:r.id, reason:results.some(s => !s.call) ? 'missing-result-id' : 'missing'});
      else if (exact.length > 1) unmatched.push({id:r.id, reason:'duplicate-result'});
      else if (hit.value !== 'true' && hit.value !== 'false') unmatched.push({id:r.id, reason:'invalid-result'});
      else (hit.value === 'true' ? passed : failed).push([r.id,hit.id]);
    }
  }
  return JSON.stringify({total:intents.length, matched:passed.length+failed.length, unmatched, failed, passed});
}

export default function kit({core}: {core:Core}) {
  const string = {type:'string'};
  return {tools:[{
    spec:{name:'call_audit', description, parameters:{type:'object', required:['name','since','until'], properties:{name:string,since:string,until:string,resultsUntil:string}}},
    run: (args: unknown) => audit(core,args),
  }]};
}
