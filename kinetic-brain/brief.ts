// What the kit's tools answer by default: the facts the lead needs, in brief text, instead of the hub's whole
// JSON. Every request carries every tool result before it, so a short answer is paid for once, a long one on
// every turn after it. `full: true` on any tool gives the hub's answer whole.

type Row = Record<string, unknown>;
const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);

/** At most this many characters of one text field, this many entries of a list, and this many characters in all. */
export const FIELD_MAX = 500, LIST_MAX = 10, BRIEF_MAX = 3000;
/** Said where something was left out. */
export const MORE = 'full: true gives all';

/** One text, on one line, clipped. */
export function clipped(v: unknown, max = FIELD_MAX): string {
  const s = (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : v === null || v === undefined ? '' : JSON.stringify(v) ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)} [...]` : s;
}
/** The whole answer, cut at the cap with a word of what to ask for. */
export function capped(s: string, max = BRIEF_MAX): string {
  return s.length > max ? `${s.slice(0, max)}\n[... ${s.length - max} more characters; ${MORE}]` : s;
}
const empty = (v: unknown): boolean => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0) || (isRow(v) && Object.keys(v).length === 0);
const flat = (v: unknown): boolean => !isRow(v) && !(Array.isArray(v) && v.some((x) => isRow(x) || Array.isArray(x)));
/** A value on one line: a list of plain values joined, an object as k=v. */
function inline(v: unknown, depth = 0): string {
  if (Array.isArray(v)) {
    const shown = v.slice(0, LIST_MAX).map((x) => inline(x, depth + 1));
    return `${isRow(v[0]) ? '[' : ''}${shown.join(isRow(v[0]) ? '; ' : ', ')}${v.length > LIST_MAX ? ` (+${v.length - LIST_MAX} more)` : ''}${isRow(v[0]) ? ']' : ''}`;
  }
  if (isRow(v)) {
    if (depth > 2) return '{...}';
    return Object.entries(v).filter(([, x]) => !empty(x)).map(([k, x]) => `${k}=${isRow(x) || Array.isArray(x) ? `{${inline(x, depth + 1)}}` : clipped(x, 200)}`).join(' ');
  }
  return clipped(v);
}

/** Any answer, in brief: objects as indented key: value lines, lists cut at LIST_MAX, texts at FIELD_MAX, empty fields left out. */
export function brief(v: unknown, max = BRIEF_MAX): string {
  const out: string[] = [];
  const walk = (x: unknown, pad: string, depth: number): void => {
    if (Array.isArray(x)) {
      // Entries of a list at the top are shown whole; deeper, each on one line.
      for (const e of x.slice(0, LIST_MAX)) {
        if (isRow(e) && depth === 0 && !Object.values(e).every(flat)) { out.push(`${pad}-`); walk(e, `${pad}  `, depth + 1); } else out.push(`${pad}- ${clipped(inline(e), 300)}`);
      }
      if (x.length > LIST_MAX) out.push(`${pad}- (+${x.length - LIST_MAX} more; ${MORE})`);
      return;
    }
    if (isRow(x)) {
      // A map below the top (by project, by node) is cut like a list.
      const entries = Object.entries(x).filter(([, e]) => !empty(e));
      const keep = depth === 0 ? entries : entries.slice(0, LIST_MAX);
      if (keep.length < entries.length) out.push(`${pad}(${entries.length - keep.length} more below; ${MORE})`);
      for (const [k, e] of keep) {
        if (flat(e) || depth >= 4) out.push(`${pad}${k}: ${inline(e)}`);
        else { out.push(`${pad}${k}:`); walk(e, `${pad}  `, depth + 1); }
      }
      return;
    }
    out.push(`${pad}${clipped(x)}`);
  };
  walk(v, '', 0);
  return capped(out.join('\n'), max);
}

const sha12 = (v: unknown): string => clipped(isRow(v) ? v.sha : v, 40).slice(0, 12);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const more = (all: unknown[], shown: number): string[] => (all.length > shown ? [`(+${all.length - shown} more; ${MORE})`] : []);
const age = (ms: unknown): string => {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '';
  const m = Math.round(ms / 60_000);
  return m < 60 ? `${m}m` : m < 2880 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};

/** tasks_list: one line a task. */
export function tasksBrief(v: unknown): string {
  const all = list(v);
  const rows = all.slice(0, LIST_MAX).filter(isRow).map((t) => `#${clipped(t.id, 20)} ${clipped(t.role, 32)} ${clipped(t.repo, 140)}#${clipped(t.number, 20)} ${clipped(t.state, 20)}`
    + `${typeof t.priority === 'number' && t.priority !== 0 ? ` p${t.priority}` : ''}${typeof t.failures === 'number' && t.failures > 0 ? ` failures ${t.failures}` : ''}${t.verdict ? ` verdict ${clipped(t.verdict, 20)}` : ''}${t.origin ? ` by ${clipped(t.origin, 20)}` : ''} "${clipped(t.title, 120)}"`);
  return capped([`${all.length} task${all.length === 1 ? '' : 's'}${all.length > LIST_MAX ? `, the newest ${LIST_MAX}` : ''}:`, ...rows, ...more(all, LIST_MAX)].join('\n'));
}

/** task_get, with its thread and journal summarised (index.ts summary): the card, the last of the thread and of what the agents did. */
export function taskBrief(t: Row): string {
  const lines = [`task ${clipped(t.id, 20)}: ${clipped(t.role, 32)} of ${clipped(t.repo, 140)}#${clipped(t.number, 20)} "${clipped(t.title, 200)}", ${clipped(t.state, 20)}${t.verdict ? `, verdict ${clipped(t.verdict, 20)}` : ''}${typeof t.priority === 'number' && t.priority !== 0 ? `, priority ${t.priority}` : ''}${t.origin ? `, given by ${clipped(t.origin, 40)}` : ''}`];
  if (t.why) lines.push(`why: ${clipped(t.why)}`);
  if (t.instructions) lines.push(`instructions: ${clipped(t.instructions)}`);
  if (Array.isArray(t.context) && t.context.length) lines.push(`context: ${inline(t.context)}`);
  if (Array.isArray(t.requires) && t.requires.length) lines.push(`requires: ${t.requires.join(', ')}`);
  for (const k of ['scope', 'pull_url', 'comment_url', 'ref', 'head', 'parent']) if (!empty(t[k])) lines.push(`${k}: ${clipped(t[k], 300)}`);
  const attempts = list(t.attempts).filter(isRow);
  if (attempts.length) lines.push(`attempts: ${attempts.slice(-5).map((a) => `${clipped(a.n, 5)} ${clipped(a.outcome, 20) || 'running'}${a.login ? ` @${clipped(a.login, 39)}` : ''}${a.reason ? ` (${clipped(a.reason, 80)})` : ''}`).join('; ')}`);
  if (typeof t.patch_chars === 'number' && t.patch_chars > 0) lines.push(`patch: ${t.patch_chars} characters (patch: true shows it)`);
  const thread = list(t.thread).map((x) => clipped(x, 300));
  if (thread.length) lines.push(`thread (last ${Math.min(thread.length, 8)} of ${thread.length}):`, ...thread.slice(-8).map((x) => `  ${x}`));
  const j = isRow(t.journal) ? t.journal : {};
  const last = list(j.last).map((x) => clipped(x, 300));
  if (last.length) lines.push(`journal: ${clipped(j.entries, 10)} entries; last:`, ...last.slice(-5).map((x) => `  ${x}`));
  return capped(lines.join('\n'));
}

/** project_items: one line an item, with its tasks. */
export function itemsBrief(v: unknown, limit = LIST_MAX): string {
  const all = Array.isArray(v) ? v : isRow(v) && Array.isArray(v.items) ? v.items : null;
  if (all === null) return brief(v);
  const rows = all.slice(0, limit).filter(isRow).map((i) => {
    const tasks = list(i.tasks).filter(isRow).map((t) => `${clipped(t.id, 20)} ${clipped(t.role, 20)} ${clipped(t.state, 20)}`);
    const labels = list(i.labels).map((l) => (isRow(l) ? clipped(l.name, 40) : clipped(l, 40)));
    return `#${clipped(i.number, 20)} ${clipped(i.kind, 6)} ${clipped(i.state, 10)} "${clipped(i.title, 120)}"${i.author ? ` by @${clipped(i.author, 39)}` : ''}${labels.length ? ` [${labels.join(', ')}]` : ''}${tasks.length ? ` tasks: ${tasks.join('; ')}` : ''}`;
  });
  return capped([`${all.length} item${all.length === 1 ? '' : 's'}${all.length > limit ? `, the first ${limit}` : ''}:`, ...rows, ...more(all, limit)].join('\n'));
}

/** One backlog entry on a line: what it is, its next step, why, who may take it, and what the lead decided on it before. */
export function entryLine(e: Row): string {
  const takers = list(e.takers).filter(isRow).map((t) => clipped(t.name ?? t.pin, 40));
  const overlaps = list(e.overlaps).filter(isRow).map((o) => `#${clipped(o.number, 20)}`);
  const assign = isRow(e.assign) ? clipped(e.assign.name ?? e.assign.pin, 40) : '';
  return `${clipped(e.repo, 140)}#${clipped(e.number, 20)} ${clipped(e.step, 10)} -> ${clipped(e.next_role, 32)}${e.people === true ? ' (a person waits)' : ''}${age(e.age_ms) ? `, waited ${age(e.age_ms)}` : ''}: ${clipped(e.why, 300)}`
    + `${isRow(e.round) ? ` [round from ${clipped(e.round.from, 10)}]` : ''}${e.not_autofilled ? ` [not auto-filled: ${clipped(e.not_autofilled, 30)}${e.detail ? `, ${clipped(e.detail, 200)}` : ''}]` : ''}`
    + `${overlaps.length ? ` overlaps ${overlaps.join(', ')}` : ''}${e.waits_for !== undefined ? ` waits for #${clipped(e.waits_for, 20)}` : ''}${assign ? `; assign ${assign}` : takers.length ? `; takers ${takers.slice(0, 5).join(', ')}` : '; no free taker'}`
    + (isRow(e.was) ? `; you decided ${decidedLine(e.was)}, and that is over` : '');
}

/** A decision on an entry: defer until what, or skip, and why. */
export const decidedLine = (d: Row): string => `${clipped(d.decision, 10)}${list(d.until).length ? ` until ${list(d.until).slice(0, 10).map((u) => clipped(u, 160)).join(', ')}` : ''}: ${clipped(d.why, 200)}`;

/** backlog: what waits, by entry, what was left out, and what the lead decided on. */
export function backlogBrief(v: unknown): string {
  if (!isRow(v)) return brief(v);
  const all = list(v.entries).filter(isRow);
  const decided = list(v.decided).filter(isRow);
  const ex = isRow(v.excluded) ? Object.entries(v.excluded).filter(([, n]) => typeof n === 'number' && n > 0).map(([k, n]) => `${k} ${n}`) : [];
  const head = `backlog: ${clipped(v.total ?? all.length, 10)} entries, ${clipped(v.takeable ?? '?', 10)} takeable by ${clipped(v.free ?? '?', 10)} free slots${ex.length ? `; left out: ${ex.join(', ')}` : ''}`;
  return capped([head, ...all.slice(0, LIST_MAX).map((e) => `- ${entryLine(e)}`), ...more(all, LIST_MAX), ...(decided.length ? ['decided by you, left out while it stands:', ...decided.slice(0, LIST_MAX).map((d) => `- ${clipped(d.repo, 140)}#${clipped(d.number, 20)} ${clipped(d.next_role, 32)}, ${decidedLine(d)}`), ...more(decided, LIST_MAX)] : [])].join('\n'));
}

/** lead_actions: what only the lead takes further, each with why, the evidence and its next step. */
export function actionsBrief(v: unknown): string {
  if (!isRow(v) || !Array.isArray(v.actions)) return brief(v);
  const all = v.actions.filter(isRow);
  if (all.length === 0) return 'no follow-ups: nothing waits on you alone.';
  const line = (a: Row): string => {
    const ups = list(a.upstream).filter(isRow).map((u) => `${clipped(list(u.path).at(-1), 160)} (${clipped(u.state, 20)})`);
    const evidence = isRow(a.evidence) ? clipped(JSON.stringify(a.evidence), 300) : '';
    return `- ${clipped(a.repo, 140)}#${clipped(a.number, 20)} ${clipped(a.reason, 40)} (id ${clipped(a.id, 20)}${a.acknowledged === true ? ', acknowledged' : ''}): ${clipped(a.detail, 300)}. Next: ${clipped(a.next, 400)}`
      + `${evidence === '' ? '' : ` Evidence: ${evidence}.`}${ups.length ? ` Waits on: ${ups.slice(0, 5).join(', ')}${ups.length > 5 ? ` and ${ups.length - 5} more` : ''}.` : ''}`;
  };
  return capped([`${all.length} follow-up${all.length === 1 ? '' : 's'} only you take further:`, ...all.slice(0, LIST_MAX).map(line), ...more(all, LIST_MAX)].join('\n'));
}

/** backlog_decide: what stands now, and what was refused with why. */
export function decisionsBrief(v: unknown): string {
  const all = isRow(v) ? list(v.decisions).filter(isRow) : [];
  if (all.length === 0) return brief(v);
  return capped(all.map((d) => `- ${clipped(d.repo, 140)}#${clipped(d.number, 20)}: ${d.error ? `NOT taken: ${clipped(d.error, 300)}` : `${clipped(d.decision, 10)}${list(d.until).length ? ` until ${list(d.until).map((u) => clipped(u, 160)).join(', ')}` : ''} (${clipped(d.next_role, 32)})`}`).join('\n'));
}

/** pr_status: the way to a merge, blockers and what people said first. */
export function prBrief(p: Row): string {
  const result = isRow(p.result_of) ? ` (the result of task ${clipped(p.result_of.task, 20)})` : '';
  const lines = [`${clipped(p.repo, 140)}#${clipped(p.number, 20)} "${clipped(p.title, 200)}" ${clipped(p.state, 10)}${p.draft === true ? ' draft' : ''}, head ${sha12(p.head)}${p.kinetic === true ? ', opened by Kinetic' : ''}${result}: ${p.ready_to_merge === true ? 'READY to merge' : 'not ready'}`];
  if (isRow(p.held)) lines.push(`held: by ${clipped(p.held.by, 64) || '?'} (${clipped(p.held.by_kind, 20) || '?'}): ${clipped(p.held.why) || '(reason shown to maintainers)'}`);
  const blockers = list(p.blockers).filter(isRow);
  if (blockers.length) lines.push('blockers:', ...blockers.slice(0, LIST_MAX).map((b) => `- ${clipped(b.kind, 40)}${b.detail ? `: ${clipped(b.detail, 300)}` : ''}${Array.isArray(b.tasks) && b.tasks.length ? ` (tasks ${b.tasks.map((t) => (isRow(t) ? clipped(t.task ?? t.id, 20) : clipped(t, 20))).join(', ')})` : ''}`));
  const attention = list(p.attention).filter(isRow);
  if (attention.length) lines.push(`attention (people since the head${attention.length > 4 ? `, the newest 4 of ${attention.length}` : ''}):`, ...attention.slice(0, 4).map((a) => `- @${clipped(a.author, 39)} ${clipped(a.kind, 10)}${a.state ? ` ${clipped(a.state, 20)}` : ''}: ${clipped(a.text, 240)}${a.note ? ` (${clipped(a.note, 120)})` : ''}`));
  const roles = list(p.roles).filter(isRow);
  if (roles.length) lines.push(`roles: ${roles.slice(0, LIST_MAX).map((r) => `${clipped(r.role, 32)} ${clipped(r.verdict, 20) || clipped(r.state, 20)} (task ${clipped(r.task, 20)}${r.current === false || r.stale === true ? ', stale' : ''})`).join('; ')}`);
  const running = list(p.running).filter(isRow);
  if (running.length) lines.push(`running: ${running.map((r) => `${clipped(r.role, 32)} task ${clipped(r.task, 20)} ${clipped(r.state, 20)}`).join('; ')}`);
  if (Array.isArray(p.missing_roles) && p.missing_roles.length) lines.push(`missing roles: ${p.missing_roles.join(', ')}`);
  const c = isRow(p.checks) ? p.checks : null;
  if (c) lines.push(`checks: ${clipped(c.state, 20)}${list(c.failing).length ? `, failing ${list(c.failing).slice(0, 5).map((x) => inline(x)).join(', ')}` : ''}${list(c.pending).length ? `, pending ${list(c.pending).length}` : ''}`);
  const r = isRow(p.reviews) ? p.reviews : null;
  if (r && r.state !== 'none') lines.push(`reviews: ${clipped(r.state, 30)}${list(r.reviews).length ? ` (${list(r.reviews).filter(isRow).slice(0, 5).map((x) => `@${clipped(x.author, 39)} ${clipped(x.state, 20)}`).join(', ')})` : ''}`);
  if (Array.isArray(p.depends_on) && p.depends_on.length) lines.push(`depends on: ${p.depends_on.filter(isRow).map((d) => `#${clipped(d.number, 20)}${d.merged === true ? ' merged' : ''}`).join(', ')}`);
  if (Array.isArray(p.linked_issues) && p.linked_issues.length) lines.push(`closes: ${p.linked_issues.map((n) => `#${clipped(n, 20)}`).join(', ')}`);
  if (p.url) lines.push(String(p.url));
  return capped(lines.join('\n'));
}

/** prs_status: one line a pull request, ready ones first as the hub orders them. */
export function prsBrief(v: unknown): string {
  const all = (isRow(v) ? list(v.prs) : list(v)).filter(isRow);
  const rows = all.slice(0, LIST_MAX).map((p) => `${clipped(p.repo, 140)}#${clipped(p.number, 20)} "${clipped(p.title, 80)}": ${p.ready_to_merge === true ? 'READY' : `blocked: ${list(p.blockers).filter(isRow).map((b) => clipped(b.kind, 40)).join(', ') || '?'}`}${isRow(p.held) ? ' (held)' : ''}${list(p.attention).length ? ` (${list(p.attention).length} said since the head)` : ''}, head ${sha12(p.head)}`);
  return capped([`${all.length} pull request${all.length === 1 ? '' : 's'}:`, ...rows, ...more(all, LIST_MAX)].join('\n'));
}

/** room_read: the newest messages, one line each. */
export function roomBrief(v: unknown, newest = 8): string {
  const all = (Array.isArray(v) ? v : isRow(v) && Array.isArray(v.messages) ? v.messages : []).filter(isRow);
  const who = (f: unknown): string => (!isRow(f) ? '?' : f.kind === 'person' ? `@${clipped(f.login, 39)}` : f.kind === 'agent' ? `agent of task ${clipped(f.task, 20)}` : f.name === 'hub' ? 'the hub' : `lead ${clipped(f.name, 40)}`);
  const rows = all.slice(-newest).map((m) => `#${clipped(m.seq, 20)} ${who(m.from)} ${clipped(m.kind, 20) || 'message'}${m.reply_to !== undefined ? ` to #${clipped(m.reply_to, 20)}` : ''}${m.decision ? ` (${clipped(m.decision, 10)})` : ''}: ${clipped(m.text, 200)}`);
  return capped([`${all.length > newest ? `the newest ${newest} of ${all.length}` : `${all.length}`} message${all.length === 1 ? '' : 's'}:`, ...rows].join('\n'));
}

/** events_since: one line an event. */
export function eventsBrief(v: unknown): string {
  const all = list(v).filter(isRow);
  const rows = all.slice(0, 12).map((e) => `#${clipped(e.seq, 20)} ${clipped(e.type, 40)} ${clipped(e.subject, 80)}: ${clipped(inline(e.data), 120)}`);
  return capped([...rows, ...more(all, 12)].join('\n'));
}

/** roles: name, kind and the beginning of the prompt. */
export function rolesBrief(v: unknown): string {
  const all = list(v).filter(isRow);
  return capped(all.map((r) => `${clipped(r.name, 40)}${r.project ? ` (${clipped(r.project, 140)})` : ''} v${clipped(r.version, 10)}${r.kind ? ` ${clipped(r.kind, 10)}` : ''}${Array.isArray(r.requires) && r.requires.length ? ` requires ${r.requires.join(',')}` : ''}: ${clipped(r.prompt, 160)}`).join('\n'), 4000);
}

/** findings_list: one line per finding, with the outcome when decided. */
export function findingsBrief(v: unknown): string {
  if (!isRow(v) || !Array.isArray(v.findings)) return brief(v);
  const all = v.findings;
  if (!all.length) return 'No findings.';
  const rows = all.slice(0, LIST_MAX).filter(isRow).map((f) => {
    const place = f.path ? ` ${clipped(f.path, 100)}${f.line ? `:${clipped(f.line, 10)}` : ''}` : '';
    const outcome = f.issue_url ? ` ${clipped(f.issue_url, 160)}` : f.merged_into ? ` into #${clipped(f.merged_into, 20)}` : f.why ? `: ${clipped(f.why, 100)}` : '';
    return `finding #${clipped(f.id, 20)} ${clipped(f.repo, 100)} ${clipped(f.state, 12)} ${clipped(f.severity, 12)}${place} ${clipped(f.title, 120)} (${clipped(f.reports, 10)} report${f.reports === 1 ? '' : 's'})${outcome}`;
  });
  return capped([...rows, ...more(all, LIST_MAX)].join('\n'), 1900);
}
