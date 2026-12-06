import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';

// Telegram for a teneral agent, as a bot: what is said to it in, the agent's answers out.
//
// This is the service's own half, and nothing else: how the Bot API is asked, what a message and
// a press of a button look like, how an answer is sent. Whose word is the owner's, when talk is
// worth waking for, what is known of who spoke and what the agent is told are the body's, and
// reach this code only as `core` and `line` (teneral's body/kit-core.ts).

/** The parts of the body's core this kit uses. */
interface Message { id: number; own: boolean; kind: 'direct' | 'channel'; mentioned: boolean; line: string; [more: string]: unknown }
interface Line {
  take: (m: Message & { again?: boolean }) => Promise<void>; paused: () => void; isOwner: (id: string) => boolean;
  delivered: () => { source: string; text: string }[];
  revise: (id: number, line: string) => void; forget: (id: number) => void; tell: (text: string) => void;
}
interface Core {
  setting: (name: string) => string | undefined; maybeSent: (message: string) => Error; chat: (spec: unknown) => Line;
  notes: (kind: string) => { put: (data: unknown) => void; all: () => unknown[] };
  keepImage: (bytes: Buffer) => Promise<string>; imageMaxBytes: number; say: (line: string) => void;
}
/** What the service said of the bot, as far as the body is told of it. */
interface Bot { name: string; all: boolean | undefined }
/** What a message of the agent's may carry besides its words. */
interface Carried { choices?: string[]; file?: string }
/** The largest picture fetched to be shown, as the body keeps them. */
let imageMax = 10 * 1024 * 1024;
/** What the hands below work with: set when the kit is loaded. */
let K: { core: Core; line: Line; workspace: string; credentials: () => TelegramCredentials | undefined; send?: typeof fetch };
const unsure = new WeakSet<Error>();
/** An error for a send whose outcome is not known, as the body knows such. */
const maybe = (message: string): Error => { const err = K.core.maybeSent(message); unsure.add(err); return err; };


// Telegram, as one more chat the agent takes part in (the body decides when a message wakes it
// and what it is told; this file only fetches and hands over). The agent is a bot there, and speaks
// to the service over the Bot API by long polling: one request waits at the server until something
// is said, and the next one, by naming the update it wants from, tells the server that everything
// before it was taken. No webhook, so nothing has to be reachable from outside.
//
// Three things about a bot that the agent and its owner must know, since none of them can be mended here:
//   in a group a bot is sent only what addresses it, a mention, a reply to one of its messages or a
//   command, unless its owner turned its privacy mode off with BotFather. Until then a group's
//   ordinary talk never reaches the agent, and no setting of the agent's own changes that;
//   the Bot API has no history. What was said before the agent listened, or while its bot was not in
//   the chat, cannot be read back: what a stimulus shows is all there is;
//   one bot is one stream of updates. A second process polling the same bot takes them away from
//   the first, so this adapter stops when the service says another is polling, and says so.
//
// A message is named to the agent by the number of the update that brought it (`telegram:123`):
// the service numbers its updates in order across every chat, which a message's own number, counted
// apart in each chat, does not do. Where the message stands, its chat and its number there, is in
// the line the agent is shown, and the hands below read it from what the body says was delivered.
// A message of the agent's own came in no update and is named by where it stands: `telegram:<chat>.<message>`.
//
// The bot's token is the whole of its identity. It is read from a file, goes into the address of a
// request and nowhere else: never into the journal, a log line, an error or what a tool answers.

export interface TelegramCredentials { token: string; api: string }
const TOKEN = /^[0-9]{3,20}:[A-Za-z0-9_-]{20,100}$/;
/** The token and where the Bot API is, from the owner's file. The address is the service's own unless the file names another, and is plain http only on this machine. */
export function telegramCredentials(path: string): TelegramCredentials | undefined {
  try {
    const d = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof d.token !== 'string' || !TOKEN.test(d.token)) return;
    const url = new URL(typeof d.api === 'string' && d.api !== '' ? d.api : 'https://api.telegram.org');
    const here = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]';
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && here)) || url.username || url.password) return;
    return { token: d.token, api: url.origin };
  } catch { return; }
}

/** A text with the token taken out of it, and anything shaped like the address of a bot's request. */
export const tokenless = (text: string, token: string): string => text.replaceAll(token, '[token]').replace(/bot[0-9]{3,20}:[A-Za-z0-9_-]{20,100}/g, 'bot[token]');

/** The service did not do what was asked. `status` is its HTTP answer, 0 when there was none; what it says never holds the token. */
export class TelegramError extends Error {
  constructor(readonly status: number, said: string, readonly retryAfter?: number) { super(said); }
}

/**
 * One call of the Bot API. The address holds the token, so nothing of a failure is passed on but
 * the kind of error and the service's own description, with the token taken out of it.
 */
export async function telegramCall(c: TelegramCredentials, method: string, params: Record<string, unknown> | FormData = {}, o: { send?: typeof fetch; ms?: number; signal?: AbortSignal } = {}): Promise<any> {
  const limit = AbortSignal.timeout(o.ms ?? 20_000);
  let r: Response;
  try {
    r = await (o.send ?? fetch)(`${c.api}/bot${c.token}/${method}`, {
      method: 'POST', ...(params instanceof FormData ? { body: params } : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params) }),
      redirect: 'error', signal: o.signal ? AbortSignal.any([o.signal, limit]) : limit,
    });
  } catch (err) {
    throw new TelegramError(0, `no answer from Telegram to ${method} (${err instanceof Error ? err.name : 'error'})`);
  }
  const d = await r.json().catch(() => undefined) as any;
  if (r.ok && d?.ok === true) return d.result;
  const seconds = Number(d?.parameters?.retry_after ?? r.headers.get('retry-after'));
  const said = typeof d?.description === 'string' ? d.description.replace(/\s+/g, ' ').slice(0, 200) : `HTTP ${r.status}`;
  throw new TelegramError(r.status === 200 ? 502 : r.status, tokenless(`Telegram ${method}: ${said}`, c.token), Number.isFinite(seconds) && seconds > 0 ? seconds : undefined);
}

/** The bytes of a file someone sent, by the service's id for it, when it is no larger than `max`. */
export async function telegramFile(c: TelegramCredentials, id: string, max: number, o: { send?: typeof fetch } = {}): Promise<{ bytes: Buffer; name: string; type: string }> {
  const file = await telegramCall(c, 'getFile', { file_id: id }, o);
  if (typeof file?.file_path !== 'string' || !/^[A-Za-z0-9_./-]{1,300}$/.test(file.file_path) || file.file_path.includes('..')) throw new TelegramError(0, 'Telegram named no file to fetch');
  const large = new TelegramError(0, `the file is larger than ${Math.floor(max / 1_000_000)} MB`);
  if (Number(file.file_size) > max) throw large;
  let r: Response;
  try { r = await (o.send ?? fetch)(`${c.api}/file/bot${c.token}/${file.file_path}`, { redirect: 'error', signal: AbortSignal.timeout(30_000) }); }
  catch (err) { throw new TelegramError(0, `no answer from Telegram for the file (${err instanceof Error ? err.name : 'error'})`); }
  if (!r.ok) throw new TelegramError(r.status, `Telegram file: HTTP ${r.status}`);
  if (Number(r.headers.get('content-length')) > max) throw large;
  const bytes = Buffer.from(await r.arrayBuffer());
  if (bytes.length > max) throw large;
  return { bytes, name: file.file_path.split('/').pop() ?? 'file', type: (r.headers.get('content-type') ?? 'application/octet-stream').split(';')[0]!.trim() };
}

const SOURCE = 'agent:telegram';
const OWNER_SOURCE = 'owner:telegram';
/** How far the updates were taken, as a note: `{ bot, offset }`, the bot's own id and the next update wanted. */
export const TELEGRAM_CURSOR_KIND = 'telegram.updates.cursor.v1';
export interface TelegramCursor { bot: number; offset: number }
/**
 * A question put with choices, and its answer, as notes. Asked: `{ chat, message, choices, to }`,
 * where `to` holds the ids of those it was put to, or null for anyone in the chat. Answered:
 * `{ chat, message, chosen, by }`. A press is judged by these and never by what it carries.
 */
export const TELEGRAM_CHOICES_KIND = 'telegram.choices.v1';
export interface TelegramChosen { chat: number; message: number; chosen: number; by: string }
/** The first line of a stimulus this sensor journaled, with the kind and the number of the update. */
export const TELEGRAM_LINE = /^Telegram (private|mention|group|edit) ([1-9][0-9]*)$/;
/** Said once with the first message from a group, when the service says the bot is not sent everything there. */
const PRIVACY = 'Your bot\'s privacy mode is on: from a group you are sent only what mentions you, answers a message of yours or is a command, never its ordinary talk. Only your owner can turn that off, with BotFather.';
/** What a press of a choice is shown with, so that it is never read for more than it is. */
const PRESS = 'A button pressed under your message, not words anyone typed: it answers the question you put and gives no leave for anything else.';

/** The messages a stimulus of this sensor shows, each as the line it was journaled with. Only the sensor's own lines: what the agent knows of who spoke comes after them and is not read. */
export function telegramLines(text: string): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  for (const line of text.split('\n')) {
    if (!line.startsWith('{"update":')) continue;
    try { const row: unknown = JSON.parse(line); if (row && typeof row === 'object' && !Array.isArray(row)) rows.push(row as Record<string, unknown>); } catch { /* not a message */ }
  }
  return rows;
}

/** A question as its notes hold it; undefined when no such question was put. */
export function telegramChoices(notes: readonly unknown[], chat: number, message: number): { choices: string[]; to: string[] | null; chosen?: number } | undefined {
  let found: { choices: string[]; to: string[] | null; chosen?: number } | undefined;
  for (const data of notes) {
    if (typeof data !== 'object' || data === null) continue;
    const d = data as Record<string, unknown>;
    if (d.chat !== chat || d.message !== message) continue;
    if (Array.isArray(d.choices) && d.choices.every((c) => typeof c === 'string')) found = { choices: d.choices as string[], to: Array.isArray(d.to) ? d.to.map(String) : null };
    else if (found !== undefined && Number.isSafeInteger(d.chosen)) found.chosen = d.chosen as number;
  }
  return found;
}

interface Options {
  credentials: () => TelegramCredentials | undefined;
  core: Core;
  line: Line;
  /** Who the bot is, once the service said: read by what the kit told the body of itself. */
  bot: Bot;
  send?: typeof fetch;
  /** How long one request waits at the server for something to be said, in seconds. */
  waitSeconds?: number;
  now?: () => number;
}

const flat = (v: unknown, limit: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, limit) : '');
const size = (bytes: unknown): string => (!Number.isFinite(bytes) ? 'size unknown' : (bytes as number) >= 1_000_000 ? `${((bytes as number) / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round((bytes as number) / 1000))} kB`);
const MAX_IMAGES = 4;
/** The longest wait the service's own word on its rate is honoured for. */
const RETRY_AFTER_MAX_MS = 5 * 60_000;
/** Failed polls in a row after which the connection is said to be down. */
const DOWN_AFTER = 3;
/** How many messages are remembered by where they stand, for telling an edit of one from a new one. */
const SEEN_KEPT = 2000;

/**
 * What a message carries besides its words: each thing named by its kind and size, the service's
 * ids of the files that can be fetched, and of those the ones that are images. Nothing is fetched
 * here, and a voice note is named and not listened to.
 */
function attachedTo(m: any): { attached: string[]; files: string[]; images: string[] } {
  const attached: string[] = [], files: string[] = [], images: string[] = [];
  const file = (f: any): string | undefined => (typeof f?.file_id === 'string' && /^[A-Za-z0-9_-]{10,200}$/.test(f.file_id) ? f.file_id : undefined);
  const add = (said: string, f: any, image = false): void => {
    attached.push(`${said}, ${size(f?.file_size)}`);
    const id = file(f);
    if (id === undefined) return;
    files.push(id);
    if (image && !(Number(f.file_size) > imageMax)) images.push(id);
  };
  if (Array.isArray(m.photo) && m.photo.length > 0) {
    // The service sends one picture in several sizes; the last is the largest.
    const p = m.photo.at(-1);
    add(`photo ${p?.width}x${p?.height}`, p, true);
  }
  if (m.animation) add(`animation ${flat(m.animation.file_name, 80) || 'without a name'}`, m.animation);
  else if (m.document) add(`document "${flat(m.document.file_name, 80) || 'without a name'}" (${flat(m.document.mime_type, 60) || 'type unknown'})`, m.document, typeof m.document.mime_type === 'string' && /^image\/(png|jpeg|webp|gif)$/.test(m.document.mime_type));
  if (m.voice) add(`voice note of ${m.voice.duration} s, not transcribed`, m.voice);
  if (m.audio) add(`audio "${flat(m.audio.title, 80) || flat(m.audio.file_name, 80) || 'without a name'}" of ${m.audio.duration} s`, m.audio);
  if (m.video) add(`video of ${m.video.duration} s`, m.video);
  if (m.video_note) add(`video note of ${m.video_note.duration} s`, m.video_note);
  if (m.sticker) attached.push(`sticker ${flat(m.sticker.emoji, 8)}`.trim());
  if (m.location) attached.push('location');
  if (m.contact) attached.push('contact');
  if (m.poll) attached.push(`poll "${flat(m.poll.question, 200)}"`);
  return { attached, files, images };
}

export function telegramPoller(o: Options) {
  const now = (): number => o.now?.() ?? Date.now();
  const log = (line: string): void => o.core.say(line);
  // How far the updates were taken, and the questions put with choices: the kit's own notes in the agent's journal.
  const cursor = o.core.notes(TELEGRAM_CURSOR_KIND), choices = o.core.notes(TELEGRAM_CHOICES_KIND);
  // Who the bot is, as the service says: by its id its own messages are told, by its name a mention of it.
  let me: { key: string; id: number; name: string; username: string; all: boolean | undefined } | undefined;
  let offset = 0, restoredFor = '', stopped = false, busy = false, hold = 0;
  let waiting: AbortController | undefined;
  // Polls that failed in a row, and since when: said to the agent once the connection is back.
  let failures = 0, downSince = 0;
  // Each message taken, by its chat and its number there: the update that brought it, and whether the agent was woken for it.
  const seen = new Map<string, { id: number; addressed: boolean }>();
  const settled = new Set<string>();
  // When talk wakes the agent, whose word is the owner's and what is known of who spoke are the body's: this is the line into it.
  const attention = o.line;
  const call = (c: TelegramCredentials, method: string, params: Record<string, unknown>, more: { ms?: number; signal?: AbortSignal } = {}): Promise<any> =>
    telegramCall(c, method, params, { ...(o.send ? { send: o.send } : {}), ...more });
  const remember = (key: string, id: number, addressed: boolean): void => {
    seen.set(key, { id, addressed });
    if (seen.size > SEEN_KEPT) seen.delete(seen.keys().next().value!);
  };

  /** Where the journal says listening stood, for this bot: its notes of that, and the updates its stimuli were journaled for. */
  function restore(key: string, bot: number): void {
    if (restoredFor === key) return;
    restoredFor = key;
    offset = 0;
    seen.clear();
    for (const data of cursor.all()) {
      const d = data as Partial<TelegramCursor> | null;
      if (d?.bot === bot && Number.isSafeInteger(d.offset) && (d.offset as number) > 0) offset = Math.max(offset, d.offset as number);
    }
    for (const e of attention.delivered()) {
      const said = TELEGRAM_LINE.exec(e.text.split('\n', 1)[0] ?? '');
      if (said === null) continue;
      // An edit is told under the number its message first came with: it says nothing of how far the updates were taken.
      if (said[1] !== 'edit') offset = Math.max(offset, Number(said[2]) + 1);
      telegramLines(e.text).forEach((row, at) => {
        if (!Number.isSafeInteger(row.update) || !Number.isSafeInteger(row.chat_id) || !Number.isSafeInteger(row.message_id) || row.pressed !== undefined) return;
        const key = `${row.chat_id}.${row.message_id}`;
        // The first message a stimulus shows is the one that woke the agent, unless it was talk that only paused.
        remember(key, row.update as number, (at === 0 && said[1] !== 'group') || seen.get(key)?.addressed === true);
      });
    }
  }

  /** A Telegram message as the body takes it. Who wrote it the service says, by the sender's id: never a name, and never anything it says. Whose word that is, the body says. */
  function toChat(c: TelegramCredentials, id: number, m: any, edited = false): Message | undefined {
    const from = m?.from, room = m?.chat;
    if (!Number.isSafeInteger(from?.id) || !Number.isSafeInteger(room?.id) || !Number.isSafeInteger(m.message_id)) return;
    if (room.type !== 'private' && room.type !== 'group' && room.type !== 'supergroup') return;
    const raw = typeof m.text === 'string' ? m.text : typeof m.caption === 'string' ? m.caption : '';
    const content = raw.slice(0, 6000);
    const { attached, files, images } = attachedTo(m);
    // Someone joined, a title changed, a message was pinned: the service's own doings, with nothing said.
    if (content === '' && attached.length === 0) return;
    const direct = room.type === 'private';
    const title = flat(room.title, 100) || `group ${room.id}`;
    // A forum's topic is part of the place: the same topic is the same place, and two topics of one group are two.
    const topic = !direct && m.is_topic_message === true && Number.isSafeInteger(m.message_thread_id) ? m.message_thread_id as number : undefined;
    const topicName = flat(m.reply_to_message?.forum_topic_created?.name, 100);
    const name = flat([from.first_name, from.last_name].filter((part: unknown) => typeof part === 'string').join(' '), 200) || `user ${from.id}`;
    const entities: any[] = Array.isArray(m.entities) ? m.entities : Array.isArray(m.caption_entities) ? m.caption_entities : [];
    const at = `@${me!.username}`.toLowerCase();
    const named = entities.some((e) => (e?.type === 'text_mention' && e.user?.id === me!.id)
      || (me!.username !== '' && (e?.type === 'mention' || e?.type === 'bot_command') && raw.slice(e.offset, e.offset + e.length).toLowerCase().endsWith(at)));
    // The service's own form of an answer. In a topic every message answers the one that opened the topic, which is no answer to anyone.
    const answered = m.reply_to_message && m.reply_to_message.forum_topic_created === undefined ? m.reply_to_message : undefined;
    const answers = answered?.from?.id === me!.id;
    const mentioned = !direct && (named || answers);
    // Asked of the body, and only to know whose pictures are fetched.
    const owner = from.id !== me!.id && attention.isOwner(String(from.id));
    return {
      id, place: direct ? `dm:${room.id}` : topic === undefined ? String(room.id) : `${room.id}\n${topic}`, kind: direct ? 'direct' : 'channel',
      sender: { id: String(from.id), name }, where: direct ? 'a direct message' : topic === undefined ? title : `${title} / ${topicName || `topic ${topic}`}`,
      ...(direct ? {} : { channel: { id: String(room.id), name: title } }),
      own: from.id === me!.id, bot: typeof from.is_bot === 'boolean' ? from.is_bot : undefined, mentioned, answers, text: content,
      line: JSON.stringify({
        update: id, chat_id: room.id, message_id: m.message_id, ...(topic === undefined ? {} : { topic_id: topic, ...(topicName === '' ? {} : { topic: topicName }) }),
        type: room.type, ...(direct ? {} : { chat: title }),
        sender_id: from.id, sender: name, ...(flat(from.username, 64) === '' ? {} : { username: flat(from.username, 64) }), ...(from.is_bot === true ? { bot: true } : {}),
        mentioned, self: false, ...(Number.isSafeInteger(m.date) ? { at: new Date(m.date * 1000).toISOString() } : {}),
        ...(edited || m.edit_date ? { edited: true } : {}),
        ...(answered && Number.isSafeInteger(answered.message_id) ? { answers: { message: `telegram:${room.id}.${answered.message_id}`, yours: answers } } : {}),
        content, ...(attached.length > 0 ? { attached } : {}), ...(files.length > 0 ? { files } : {}),
      }),
      // Only the owner's pictures are fetched and kept: what anyone else sends is named, and the agent
      // asks for a file when it wants it (chat_fetch). A picture that cannot be shown becomes a note in
      // the text and never ends the pass.
      ...(owner && images.length > 0 ? { more: async () => {
        const shown: string[] = [];
        for (const image of images.slice(0, MAX_IMAGES)) {
          try { shown.push(await o.core.keepImage((await telegramFile(c, image, imageMax, o.send ? { send: o.send } : {})).bytes)); }
          catch { shown.push('[Telegram image could not be shown]'); }
        }
        return shown;
      } } : {}),
    };
  }

  /** The same, of whatever the service sent: an update that cannot be read as a message is passed over, never asked for again and again. */
  const read = (c: TelegramCredentials, id: number, m: any, edited = false): Message | undefined => { try { return toChat(c, id, m, edited); } catch { return undefined; } };

  /**
   * A message its sender changed. The chat layer knows an edit of a message the agent was woken
   * for, which is told again as it reads now, and a change to one it only holds as context, which
   * is mended where it lies; both go by the number the message first came with. One this body has
   * no record of is taken as a new message when it addresses the agent, marked as edited, and is
   * otherwise let pass: the service does not say what it read before.
   */
  async function edited(c: TelegramCredentials, id: number, m: any): Promise<void> {
    const key = `${m?.chat?.id}.${m?.message_id}`;
    const was = seen.get(key);
    const reads = read(c, was?.id ?? id, m, true);
    if (reads === undefined || reads.own) return;
    const addresses = reads.kind === 'direct' || reads.mentioned;
    if (was === undefined) {
      if (!addresses) return;
      await attention.take(reads);
      remember(key, id, true);
    } else if (was.addressed) await attention.take({ ...reads, again: true });
    else if (addresses) {
      // A mention added by an edit addresses the agent now, though the message is not new.
      attention.forget(was.id);
      await attention.take(reads);
      was.addressed = true;
    } else attention.revise(was.id, reads.line);
  }

  /**
   * A choice was pressed under a message of the agent's. Who pressed is the service's word
   * (`callback_query.from.id`), and which question it was and whom it was put to is the journal's:
   * nothing the press itself carries is believed but which button it was. It reaches the agent as
   * a message from the one who pressed. It holds none of their words, so nothing that asks for the
   * owner's own words can be answered with it.
   */
  async function pressed(c: TelegramCredentials, id: number, q: any): Promise<void> {
    const from = q?.from, m = q?.message;
    if (typeof q?.id !== 'string' || !Number.isSafeInteger(from?.id)) return;
    // Answered whatever comes of it, so that the client stops waiting; a notice that fails costs nothing.
    const notice = async (text: string): Promise<void> => { try { await call(c, 'answerCallbackQuery', { callback_query_id: q.id, text }, { ms: 10_000 }); } catch { /* the press was still dealt with */ } };
    const room = m?.chat;
    const asked = Number.isSafeInteger(room?.id) && Number.isSafeInteger(m?.message_id) ? telegramChoices(choices.all(), room.id, m.message_id) : undefined;
    const which = Number(/^choice:([0-9]{1,2})$/.exec(String(q.data))?.[1] ?? NaN);
    const label = asked?.choices[which];
    if (asked === undefined || label === undefined) return notice('This question is no longer open.');
    const key = `${room.id}.${m.message_id}`;
    if (asked.chosen !== undefined || settled.has(key)) return notice('This was already answered.');
    if (asked.to !== null && !asked.to.includes(String(from.id))) return notice('This question was put to someone else.');
    const direct = room.type === 'private';
    const title = flat(room.title, 100) || `group ${room.id}`;
    const topic = !direct && m.is_topic_message === true && Number.isSafeInteger(m.message_thread_id) ? m.message_thread_id as number : undefined;
    const name = flat([from.first_name, from.last_name].filter((part: unknown) => typeof part === 'string').join(' '), 200) || `user ${from.id}`;
    await attention.take({
      id, place: direct ? `dm:${room.id}` : topic === undefined ? String(room.id) : `${room.id}\n${topic}`, kind: direct ? 'direct' : 'channel',
      sender: { id: String(from.id), name }, where: direct ? 'a direct message' : title, ...(direct ? {} : { channel: { id: String(room.id), name: title } }),
      own: false, bot: typeof from.is_bot === 'boolean' ? from.is_bot : undefined,
      // A press is said to the agent: it wakes it as a mention does, wherever it was pressed.
      mentioned: !direct, text: '',
      line: JSON.stringify({
        update: id, chat_id: room.id, message_id: m.message_id, ...(topic === undefined ? {} : { topic_id: topic }), type: room.type, ...(direct ? {} : { chat: title }),
        sender_id: from.id, sender: name, mentioned: !direct, self: false, at: new Date(now()).toISOString(),
        pressed: { choice: label, of: `telegram:${key}`, ...(flat(m.text ?? m.caption, 300) === '' ? {} : { question: flat(m.text ?? m.caption, 300) }) }, note: PRESS,
      }),
    });
    settled.add(key);
    try { choices.put({ chat: room.id, message: m.message_id, chosen: which, by: String(from.id) }); } catch { /* held in memory while this body lives */ }
    await notice(`Chosen: ${label}`.slice(0, 190));
    // The message keeps the one choice that was made, marked, in place of the buttons.
    try { await call(c, 'editMessageReplyMarkup', { chat_id: room.id, message_id: m.message_id, reply_markup: { inline_keyboard: [[{ text: `✓ ${label}`, callback_data: 'chosen' }]] } }, { ms: 10_000 }); } catch { /* the answer was taken all the same */ }
  }

  async function take(c: TelegramCredentials, u: any): Promise<void> {
    if (u.message !== undefined) {
      const m = read(c, u.update_id, u.message);
      if (m === undefined) return;
      await attention.take(m);
      remember(`${u.message.chat.id}.${u.message.message_id}`, u.update_id, m.kind === 'direct' || m.mentioned);
    } else if (u.edited_message !== undefined) await edited(c, u.update_id, u.edited_message);
    else if (u.callback_query !== undefined) await pressed(c, u.update_id, u.callback_query);
  }

  /** One request for updates, and everything it brought taken in order. True when the service answered. */
  async function poll(): Promise<boolean> {
    if (stopped || busy) return false;
    busy = true;
    try {
      const c = o.credentials();
      if (!c) return false;
      const key = JSON.stringify([c.api, c.token]);
      if (me?.key !== key) {
        me = undefined;
        const bot = await call(c, 'getMe', {}, { ms: 15_000 });
        if (!Number.isSafeInteger(bot?.id) || bot.id <= 0) throw new Error('Invalid identity');
        me = { key, id: bot.id, name: flat(bot.first_name, 100), username: flat(bot.username, 64), all: typeof bot.can_read_all_group_messages === 'boolean' ? bot.can_read_all_group_messages : undefined };
        o.bot.name = me.name; o.bot.all = me.all;
      }
      restore(key, me.id);
      const wait = o.waitSeconds ?? 25;
      waiting = new AbortController();
      // Naming the update wanted from tells the service that all before it were taken: it is named only once they were.
      const got = await call(c, 'getUpdates', { ...(offset > 0 ? { offset } : {}), timeout: wait, allowed_updates: ['message', 'edited_message', 'callback_query'] }, { ms: (wait + 15) * 1000, signal: waiting.signal });
      if (!Array.isArray(got)) throw new Error('Invalid update list');
      if (failures >= DOWN_AFTER) {
        // Nothing was lost: the service keeps what was not taken for a day. The agent is told, with what now arrives, why it comes late.
        const minutes = Math.max(1, Math.round((now() - downSince) / 60_000));
        attention.tell(`The connection to Telegram was down for about ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} until ${new Date(now()).toISOString().slice(11, 16)} UTC; what was said meanwhile reaches you late.`);
        log(`[telegram] connected again after ${minutes} min`);
      }
      failures = 0;
      const updates = got.filter((u: any) => Number.isSafeInteger(u?.update_id) && u.update_id >= offset).sort((a: any, b: any) => a.update_id - b.update_id);
      const from = offset;
      for (const u of updates) {
        if (stopped) return false;
        // What cannot be read as a message is passed over; a stimulus that could not be journaled throws, and its update is asked for again.
        await take(c, u);
        offset = u.update_id + 1;
      }
      if (offset > from) { try { cursor.put({ bot: me.id, offset }); } catch { /* set down after the next batch */ } }
      attention.paused();
      return true;
    } catch (err) {
      if (stopped) return false;
      if (err instanceof TelegramError && err.status === 409) {
        // The service gives a bot's updates to one listener. Asking again would take them from the other in turn, and each would lose some.
        stopped = true;
        log(/webhook/i.test(err.message)
          ? '[telegram] a webhook is set for this bot, so its updates could not be taken by polling, and listening to Telegram has stopped. Remove the webhook, then start this agent again.'
          : '[telegram] another process is polling this bot, so its updates could not be taken here, and listening to Telegram has stopped. One bot serves one individual: stop the other, or give this one a bot of its own, then start this agent again.');
        return false;
      }
      // The service limits the rate and says how long to wait: the next request is held that long.
      if (err instanceof TelegramError && err.status === 429) hold = Math.max(hold, Math.min(RETRY_AFTER_MAX_MS, Math.ceil((err.retryAfter ?? 2) * 1000)));
      if (failures === 0) downSince = now();
      failures += 1;
      if (failures === DOWN_AFTER) log('[telegram] the service could not be reached, or would not answer, three times running; asking again (token and response omitted).');
      return false;
    } finally {
      waiting = undefined;
      busy = false;
    }
  }
  return {
    poll, stop: () => { stopped = true; waiting?.abort(); },
    /** Whether listening goes on: false once it was stopped, by the body or because another listener holds the bot. */
    listening: (): boolean => !stopped,
    /** How long to wait before the next poll at the least, asked once: as the service said when it limited the rate. */
    held: (): number => { const ms = hold; hold = 0; return ms; },
  };
}

/** Telegram as a sensor: one long poll after another, with a pause that grows while there are no credentials or the service does not answer. */
export function telegram(o: Options): () => () => void {
  return () => {
    const p = telegramPoller(o);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wait = 0;
    const next = async (): Promise<void> => {
      // Two seconds after a failure, then twice as long, up to a minute; at once after an answer, which the server itself held back.
      wait = (await p.poll()) ? 0 : Math.min(60_000, Math.max(2000, wait * 2));
      if (p.listening()) timer = setTimeout(() => { void next(); }, Math.max(wait, p.held()));
    };
    void next();
    return () => { clearTimeout(timer); p.stop(); };
  };
}

// --- the agent's hands ---
//
// Telegram behind the body's chat tools. A message the agent was shown is
// named by the number of its update, and where it stands is read from the line the sensor
// journaled for it, never from anything the agent or a message says. A message of the agent's own
// is named by its chat and its number there, as the receipt of sending it said, and a note of
// each is kept, so that only what the agent really sent is changed or taken back as its own.
//
// What the agent writes is Markdown, as it writes everywhere. Telegram is sent its own HTML, made
// from that here; when the service will not have the markup, the same words go out plain rather
// than not at all. There is no history to read and no list of chats to ask for: the Bot API has
// neither, so `history` and `places` are left out and the tools say so.

/** The agent sent this message: `{ chat, message }`, with `topic` when it stands in one and `file` when it is a file with a caption. */
export const TELEGRAM_SENT_KIND = 'telegram.sent.v1';
/** The most characters of one message, and of what is said of a file. */
const LIMIT = 4096;
const CAPTION = 1024;
/** The largest file the Bot API takes from a bot, and the largest it shows as a picture. */
const FILE_MAX_BYTES = 50_000_000;
const PHOTO_MAX_BYTES = 10_000_000;
/** The largest attachment fetched for the agent. */
const FETCH_MAX_BYTES = 5_000_000;
/** The longest the service's word on its rate is waited out within one call; a longer one is told to the agent. */
const WAIT_MAX_S = 15;

function credentials(): TelegramCredentials {
  const c = K.credentials();
  if (!c) throw new Error('Telegram is not configured: your owner connects it with ./one setup telegram, at a terminal on their machine');
  return c;
}

/**
 * One call for a tool. A write that got no answer, or a fault of the server's, may have arrived;
 * a refusal did not. When the service limits the rate it says for how long: a short wait is
 * waited out once, a long one is told. What is thrown never holds the token (above).
 */
async function ask(method: string, params: Record<string, unknown> | FormData, write: boolean, signal?: AbortSignal): Promise<any> {
  const c = credentials();
  for (let waited = false; ; waited = true) {
    try { return await telegramCall(c, method, params, { ...(K.send ? { send: K.send } : {}), ...(signal ? { signal } : {}) }); }
    catch (err) {
      if (!(err instanceof TelegramError)) throw err;
      if (err.status === 429) {
        if (waited || err.retryAfter === undefined || err.retryAfter > WAIT_MAX_S) throw new Error(`Telegram limits how fast you write, and asks for ${err.retryAfter ?? 'some'} seconds before the next message. Nothing was sent`);
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, err.retryAfter! * 1000);
          signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('interrupted while waiting for Telegram; nothing was sent')); }, { once: true });
        });
        continue;
      }
      if (write && (err.status === 0 || err.status >= 500)) throw maybe(err.message);
      throw new Error(err.message);
    }
  }
}

// --- the agent's Markdown as Telegram's HTML ---

const escape = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const WORD = /[\p{L}\p{N}_]/u;

/** One line's marks: code, links, bold, italic, struck through. Everything else is escaped and stands as written. */
function inline(s: string): string {
  let out = '';
  for (let i = 0; i < s.length;) {
    const ch = s[i]!;
    if (!'`[*_~\\'.includes(ch)) { out += escape(ch); i += 1; continue; }
    const rest = s.slice(i);
    const before = i > 0 && WORD.test(s[i - 1]!);
    let m: RegExpExecArray | null;
    if (ch === '\\' && /^\\[\\`*_~[\]()#>|-]/.test(rest)) { out += escape(rest[1]!); i += 2; continue; }
    if ((m = /^`([^`]+)`/.exec(rest)) !== null) out += `<code>${escape(m[1]!)}</code>`;
    else if ((m = /^\[([^\]]+)\]\(((?:https?:\/\/|tg:\/\/|mailto:)[^\s)]+)\)/.exec(rest)) !== null) out += `<a href="${escape(m[2]!).replace(/"/g, '&quot;')}">${inline(m[1]!)}</a>`;
    else if ((m = /^\*\*(?=\S)(.+?)(?<=\S)\*\*/.exec(rest)) !== null) out += `<b>${inline(m[1]!)}</b>`;
    else if (!before && (m = /^__(?=\S)(.+?)(?<=\S)__(?![\p{L}\p{N}_])/u.exec(rest)) !== null) out += `<b>${inline(m[1]!)}</b>`;
    else if ((m = /^~~(?=\S)(.+?)(?<=\S)~~/.exec(rest)) !== null) out += `<s>${inline(m[1]!)}</s>`;
    else if ((m = /^\*(?=[^\s*])(.*?[^\s*])\*(?!\*)/.exec(rest)) !== null) out += `<i>${inline(m[1]!)}</i>`;
    // An underscore inside a word is part of a name, not a mark.
    else if (!before && (m = /^_(?=[^\s_])(.*?[^\s_])_(?![\p{L}\p{N}_])/u.exec(rest)) !== null) out += `<i>${inline(m[1]!)}</i>`;
    else { out += escape(ch); i += 1; continue; }
    i += m[0].length;
  }
  return out;
}

const cells = (row: string): string[] => row.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());
/** A table as text in columns of one width, for a block that keeps its spacing: Telegram has no tables. */
function table(rows: string[]): string {
  const grid = rows.filter((_, n) => n !== 1).map(cells);
  const width = (n: number): number => Math.max(...grid.map((row) => (row[n] ?? '').length));
  const columns = Math.max(...grid.map((row) => row.length));
  const lines = grid.map((row) => Array.from({ length: columns }, (_, n) => (row[n] ?? '').padEnd(width(n))).join(' | ').trimEnd());
  lines.splice(1, 0, Array.from({ length: columns }, (_, n) => '-'.repeat(Math.max(1, width(n)))).join('-+-'));
  return `<pre>${escape(lines.join('\n'))}</pre>`;
}

/**
 * Markdown as Telegram's HTML. Bold, italic, struck through, code in a line, a fenced block with
 * its language, links and quotes become its tags; a heading becomes bold, which is the nearest it
 * has; a list stays the text it is, and a table is laid out in a block that keeps it aligned.
 * Whatever is not one of these is escaped, so nothing the agent writes can be read as a tag.
 */
export function telegramHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = /^\s*(```|~~~)\s*([A-Za-z0-9_+#.-]*)[^`]*$/.exec(line);
    if (fence !== null) {
      const body: string[] = [];
      for (i += 1; i < lines.length && !new RegExp(`^\\s*${fence[1]}\\s*$`).test(lines[i]!); i++) body.push(lines[i]!);
      const code = escape(body.join('\n'));
      out.push(fence[2] ? `<pre><code class="language-${fence[2]}">${code}</code></pre>` : `<pre>${code}</pre>`);
    } else if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1] ?? '')) {
      const rows = [line];
      while (i + 1 < lines.length && /^\s*\|.*\|\s*$/.test(lines[i + 1]!)) rows.push(lines[++i]!);
      out.push(table(rows));
    } else if (/^\s*>/.test(line)) {
      const quoted = [line];
      while (i + 1 < lines.length && /^\s*>/.test(lines[i + 1]!)) quoted.push(lines[++i]!);
      out.push(`<blockquote>${quoted.map((q) => inline(q.replace(/^\s*>\s?/, ''))).join('\n')}</blockquote>`);
    } else {
      const heading = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
      // The mark of a list item is kept as written, and is not the opening of an emphasis.
      const item = /^(\s*(?:[-*+]|[0-9]{1,9}[.)])\s+)(.*)$/.exec(line);
      out.push(heading !== null ? `<b>${inline(heading[1]!)}</b>` : item !== null ? `${escape(item[1]!)}${inline(item[2]!)}` : inline(line));
    }
  }
  return out.join('\n');
}

// --- where a message stands ---

interface Stands { chat: number; message: number; topic?: number; sender?: number; direct: boolean; own: boolean; file?: boolean }

/** Every message this kit showed the agent, newest first, as the lines it was journaled with. */
function shown(): Record<string, unknown>[] {
  return K.line.delivered().flatMap((e) => (TELEGRAM_LINE.test(e.text.split('\n', 1)[0] ?? '') ? telegramLines(e.text) : [])).reverse();
}
const sentNotes = (): Record<string, unknown>[] =>
  K.core.notes(TELEGRAM_SENT_KIND).all().flatMap((data) => (typeof data === 'object' && data !== null ? [data as Record<string, unknown>] : []));

/**
 * Where the message named `id` stands. A number is an update the agent was shown; `<chat>.<message>`
 * is a message of its own, as its receipt named it, or one in a chat it was shown a message from.
 * No other chat can be named: a bot is not to write where nobody wrote to it.
 */
function stands(id: string): Stands {
  const there = /^(-?[1-9][0-9]{0,15})\.([1-9][0-9]{0,15})$/.exec(id);
  if (there !== null) {
    const [chat, message] = [Number(there[1]), Number(there[2])];
    const mine = sentNotes().find((d) => d.chat === chat && d.message === message);
    if (mine !== undefined) return { chat, message, ...(Number.isSafeInteger(mine.topic) ? { topic: mine.topic as number } : {}), direct: chat > 0, own: true, ...(mine.file === true ? { file: true } : {}) };
    if (!shown().some((row) => row.chat_id === chat)) throw new Error(`telegram:${id} stands in no chat you were shown a message from`);
    return { chat, message, direct: chat > 0, own: false };
  }
  if (!/^[1-9][0-9]{0,15}$/.test(id)) throw new Error('a Telegram message is named as its stimulus showed it, such as telegram:123, or as the receipt of your own message named it');
  const row = shown().find((r) => r.update === Number(id));
  if (row === undefined || !Number.isSafeInteger(row.chat_id) || !Number.isSafeInteger(row.message_id)) throw new Error(`telegram:${id} is no message you were shown`);
  return {
    chat: row.chat_id as number, message: row.message_id as number, ...(Number.isSafeInteger(row.topic_id) ? { topic: row.topic_id as number } : {}),
    ...(Number.isSafeInteger(row.sender_id) ? { sender: row.sender_id as number } : {}), direct: row.type === 'private',
    // A press is shown with the agent's own message it was pressed under.
    own: row.pressed !== undefined,
  };
}

/** A group by its id, or by the name a message from it was shown with. A bot cannot look a group up: it knows the ones it heard from. */
function group(channel: string): number {
  const rows = shown().filter((row) => row.type !== 'private' && Number.isSafeInteger(row.chat_id));
  const wanted = channel.trim().toLowerCase();
  const ids = new Set(rows.filter((row) => String(row.chat_id) === wanted || (typeof row.chat === 'string' && row.chat.toLowerCase() === wanted)).map((row) => row.chat_id as number));
  if (ids.size === 1) return [...ids][0]!;
  throw new Error(ids.size === 0 ? `you were shown no message from a Telegram group called ${channel}: name it by the chat_id its messages showed` : `${ids.size} groups you heard from are called ${channel}: name it by its chat_id`);
}

const keyboard = (choices: string[]): { inline_keyboard: { text: string; callback_data: string }[][] } => ({ inline_keyboard: choices.map((label, n) => [{ text: label, callback_data: `choice:${n}` }]) });

/** Sends `params` with `content` as HTML under `field`; refused as that, the same words go out plain. */
async function formatted(method: string, params: Record<string, unknown>, field: 'text' | 'caption', content: string, signal?: AbortSignal): Promise<any> {
  const form = (plain: boolean): Record<string, unknown> | FormData => {
    const all: Record<string, unknown> = { ...params, [field]: plain ? content : telegramHtml(content), ...(plain ? {} : { parse_mode: 'HTML' }) };
    if (!Object.values(all).some((v) => v instanceof File)) return all;
    const data = new FormData();
    for (const [name, value] of Object.entries(all)) {
      if (value instanceof File) data.append(name, value, value.name);
      else data.append(name, typeof value === 'string' ? value : JSON.stringify(value));
    }
    return data;
  };
  try { return await ask(method, form(false), true, signal); }
  catch (err) {
    // A refusal says the request was not taken, so nothing is sent twice. Only one of the markup is tried again:
    // any other, a chat that is not there or a message that reads the same already, would be refused plain as well, or worse, taken.
    if (!(err instanceof Error) || unsure.has(err) || !/^Telegram \w+: Bad Request: .*(parse|entit)/i.test(err.message)) throw err;
    return ask(method, form(true), true, signal);
  }
}

/**
 * One message to a chat, with what it carries, and the notes of it: that the agent sent it, and
 * the question it put when it has choices, with whom it was put to (`to`, null for anyone there).
 */
async function post(where: { chat: number; topic?: number; answering?: number }, content: string, more: Carried | undefined, to: string[] | null, signal?: AbortSignal): Promise<string> {
  const params: Record<string, unknown> = {
    chat_id: where.chat, ...(where.topic === undefined ? {} : { message_thread_id: where.topic }),
    ...(where.answering === undefined ? {} : { reply_parameters: { message_id: where.answering, allow_sending_without_reply: true } }),
    ...(more?.choices === undefined ? {} : { reply_markup: keyboard(more.choices) }),
  };
  let sent: any;
  if (more?.file === undefined) sent = await formatted('sendMessage', params, 'text', content, signal);
  else {
    const path = isAbsolute(more.file) ? more.file : join(K.workspace, more.file);
    let bytes: Buffer;
    try {
      if (!statSync(path).isFile()) throw new Error('not a file');
      if (statSync(path).size > FILE_MAX_BYTES) throw new Error(`larger than ${FILE_MAX_BYTES / 1_000_000} MB`);
      bytes = readFileSync(path);
    } catch (err) { throw new Error(`${more.file} cannot be sent: ${err instanceof Error ? err.message.replace(/^[A-Z]+: /, '').split(',')[0] : 'it cannot be read'}`); }
    // The bot's token opens the bot to whoever holds it: no file that holds it leaves this machine.
    if (bytes.includes(credentials().token)) throw new Error(`${more.file} holds the bot's token and is not sent anywhere`);
    const picture = /\.(png|jpe?g|webp)$/i.test(path) && bytes.length <= PHOTO_MAX_BYTES;
    sent = await formatted(picture ? 'sendPhoto' : 'sendDocument', { ...params, [picture ? 'photo' : 'document']: new File([new Uint8Array(bytes)], basename(path)) }, 'caption', content, signal);
  }
  const message = sent?.message_id;
  if (!Number.isSafeInteger(message)) throw maybe('no message id in Telegram\'s receipt');
  try {
    K.core.notes(TELEGRAM_SENT_KIND).put({ chat: where.chat, message, ...(where.topic === undefined ? {} : { topic: where.topic }), ...(more?.file === undefined ? {} : { file: true }) });
    if (more?.choices !== undefined) K.core.notes(TELEGRAM_CHOICES_KIND).put({ chat: where.chat, message, choices: more.choices, to });
  } catch { /* it was sent all the same; without its note it can be answered but not changed, and its buttons answer nothing */ }
  return `${where.chat}.${message}`;
}

/** A person as the agent names them: the service's numeric id. */
const userId = (value: string): number => {
  if (!/^[1-9][0-9]{0,15}$/.test(value)) throw new Error('a Telegram user is named by their numeric id, as sender_id shows it');
  return Number(value);
};

/** The reactions a bot may put on a message, by the names the agent knows them under. Telegram takes the sign itself, and only from its own list. */
const REACTIONS: Record<string, string> = {
  thumbs_up: '👍', '+1': '👍', thumbs_down: '👎', '-1': '👎', heart: '❤', fire: '🔥', clap: '👏', grin: '😁', thinking: '🤔', tada: '🎉',
  pray: '🙏', ok_hand: '👌', ok: '👌', eyes: '👀', '100': '💯', joy: '🤣', cry: '😢', handshake: '🤝', writing: '✍', salute: '🫡', shrug: '🤷',
};

/** The chat a stimulus came from, as the sensor wrote it down: where "is writing" is shown. Not for talk that only paused, most of which is answered with silence. */
export function telegramTypingTarget(stimulus: string): { chat_id: number; message_thread_id?: number } | undefined {
  if (!/^Telegram (private|mention|edit) [1-9][0-9]*$/.test(stimulus.split('\n', 1)[0] ?? '')) return undefined;
  // The first message shown is the one that woke the agent.
  const row = telegramLines(stimulus)[0];
  if (row === undefined || !Number.isSafeInteger(row.chat_id)) return undefined;
  return { chat_id: row.chat_id as number, ...(Number.isSafeInteger(row.topic_id) ? { message_thread_id: row.topic_id as number } : {}) };
}

/** Telegram, as the body's chat tools use it. */
export const telegramService = {
  limit: LIMIT,
  carries: { choices: true, file: { caption: CAPTION } },
  async reply(_ctx: unknown, id: string, content: string, everyone: boolean, signal?: AbortSignal, more?: Carried) {
    const at = stands(id);
    // In a group the answer is shown as one to the message it answers; between two it needs no such mark.
    // A question is put to whoever is answered, unless it was meant for everyone there.
    return post({ chat: at.chat, ...(at.topic === undefined ? {} : { topic: at.topic }), ...(at.direct || at.own ? {} : { answering: at.message }) }, content, more,
      at.direct ? [String(at.chat)] : everyone || at.sender === undefined ? null : [String(at.sender)], signal);
  },
  async send(_ctx: unknown, to: { user: string } | { channel: string; thread: string }, content: string, signal?: AbortSignal, more?: Carried) {
    if ('user' in to) return post({ chat: userId(to.user) }, content, more, [String(userId(to.user))], signal);
    const chat = group(to.channel);
    if (!/^([1-9][0-9]{0,15}|main)$/.test(to.thread.trim())) throw new Error('on Telegram, thread is the topic_id a message from that topic showed, or main for a group without topics');
    return post({ chat, ...(to.thread.trim() === 'main' ? {} : { topic: Number(to.thread) }) }, content, more, null, signal);
  },
  async react(_ctx: unknown, id: string, emoji: string, remove: boolean) {
    const at = stands(id);
    const sign = REACTIONS[emoji.toLowerCase()];
    if (sign === undefined && !remove) throw new Error(`Telegram lets a bot react only with its own few signs. Known here: ${Object.keys(REACTIONS).join(', ')}`);
    await ask('setMessageReaction', { chat_id: at.chat, message_id: at.message, reaction: remove ? [] : [{ type: 'emoji', emoji: sign }] }, false);
  },
  async edit(_ctx: unknown, id: string, content: string) {
    const at = stands(id);
    if (!at.own || /^[0-9]+$/.test(id)) throw new Error(`telegram:${id} is not a message of yours: name yours as its receipt did`);
    // Changing a message without naming its buttons takes them away: a question still open keeps them.
    const open = telegramChoices(K.core.notes(TELEGRAM_CHOICES_KIND).all(), at.chat, at.message);
    await formatted(at.file === true ? 'editMessageCaption' : 'editMessageText',
      { chat_id: at.chat, message_id: at.message, ...(open !== undefined && open.chosen === undefined ? { reply_markup: keyboard(open.choices) } : {}) }, at.file === true ? 'caption' : 'text', content);
  },
  async remove(_ctx: unknown, id: string) {
    const at = stands(id);
    if (!at.own || /^[0-9]+$/.test(id)) throw new Error(`telegram:${id} is not a message of yours: name yours as its receipt did`);
    await ask('deleteMessage', { chat_id: at.chat, message_id: at.message }, true);
  },
  async fetch(_ctx: unknown, file: string) {
    // Only a file a message named, by the service's own id for it: never an address.
    if (!/^[A-Za-z0-9_-]{10,200}$/.test(file)) throw new Error('name the file as the message showed it under files');
    let got: Awaited<ReturnType<typeof telegramFile>>;
    try { got = await telegramFile(credentials(), file, FETCH_MAX_BYTES, K.send ? { send: K.send } : {}); }
    catch (err) { throw new Error(err instanceof TelegramError ? err.message : 'the file could not be fetched'); }
    // Kept outside the workspace, under a name made of its content: it is somebody else's file, not part of the agent's code.
    const dir = join(tmpdir(), 'teneral-chat-files');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${createHash('sha256').update(got.bytes).digest('hex').slice(0, 16)}-${got.name.replace(/[^A-Za-z0-9._-]/g, '_').slice(-80)}`);
    writeFileSync(path, got.bytes, { mode: 0o600 });
    return { path, type: got.type, bytes: got.bytes.length };
  },
  typing(stimulus: string) {
    const to = telegramTypingTarget(stimulus);
    if (to === undefined) return undefined;
    return {
      // Telegram shows it for five seconds, or until a message of the bot's arrives, and has no way to take it back: stopping is not saying it again.
      refreshMs: 4000,
      say: async (writing: boolean) => { if (writing) await ask('sendChatAction', { ...to, action: 'typing' }, false); },
    };
  },
  async channelKey(_ctx: unknown) {
    const ids = new Map<string, string>();
    for (const row of shown()) if (typeof row.chat === 'string' && Number.isSafeInteger(row.chat_id)) ids.set(row.chat.toLowerCase(), String(row.chat_id));
    return (channel: string) => ids.get(channel.trim().toLowerCase()) ?? channel.trim().toLowerCase();
  },
  knows(_ctx: unknown, events: { type: string; source?: string; text?: string }[], user: string) {
    const id = userId(user);
    if (K.line.isOwner(String(id))) return true;
    // Someone who has written to the agent: the message that woke it, the first a stimulus shows, is theirs.
    // Whoever only stands in the talk that came along with it has not written to the agent.
    return events.some((e) => e.type === 'stimulus' && (e.source === 'agent:telegram' || e.source === 'owner:telegram') && /^Telegram (private|mention) [1-9][0-9]*\n/.test(e.text ?? '') && telegramLines(e.text ?? '')[0]?.sender_id === id);
  },
};

/** The kit over one agent's core: the line into the body, and what its listener is made of. */
export function telegramAt(env: { core: Core; workspace: string }, o: { send?: typeof fetch; waitSeconds?: number; now?: () => number } = {}) {
  const core = env.core;
  const path = core.setting('TENERAL_TELEGRAM_CREDENTIALS_FILE') || join(env.workspace, '.teneral', 'telegram.json');
  // What the owner answered at `./one setup telegram`; or the file a bot was connected with before a kit had a setup of its own.
  const credentials = (): TelegramCredentials | undefined => {
    const token = core.setting('token');
    return token && TOKEN.test(token) ? { token, api: 'https://api.telegram.org' } : telegramCredentials(path);
  };
  if (core.imageMaxBytes > 0) imageMax = core.imageMaxBytes;
  const bot: Bot = { name: '', all: undefined };
  const line = core.chat({
    title: 'Telegram', kinds: { direct: 'private', mention: 'mention', channel: 'group', edit: 'edit' }, channels: 'groups',
    // The service sends a bot a group's ordinary talk only with privacy mode off.
    ambient: core.setting('TENERAL_TELEGRAM_AMBIENT') !== '0', ownName: () => bot.name, ...(o.now ? { now: o.now } : {}),
    // The Bot API does not say who is in a group: the agent learns of them as they speak.
    entered: (said: string) => (said !== '' && bot.all === false ? `${said} ${PRIVACY}` : said),
    service: telegramService,
  });
  K = { core, line, workspace: env.workspace, credentials, ...(o.send ? { send: o.send } : {}) };
  return { line, options: { credentials, core, line, bot, ...o } };
}

// Without the credentials file it asks nobody anything.
export default (env: { core: Core; workspace: string }) => ({ sensors: [telegram(telegramAt(env).options)] });
