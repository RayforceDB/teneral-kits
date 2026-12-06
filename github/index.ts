import { join } from 'node:path';
import { githubAccount, GITHUB_ACCOUNT_KIND } from './account';
import {
  github, githubNotificationPoller, githubRepository, sameGithubRepository, watchedRepositories,
  GITHUB_CURSOR_KIND, GITHUB_NOTIFICATION_CURSOR_KIND, GITHUB_SPECIES_RECORD_KIND, GITHUB_SOURCE,
  type GithubCursor, type GithubNotificationCursor, type JournalEvent, type Sensor, type Upstream,
} from './github';

// The kit, as an agent loads it: the sensors of github.ts and account.ts over the body's core
// (teneral's body/kit-core.ts). What they tell goes on the kit's plain line, under `agent:github`;
// where they were is the kit's own notes. It is primal: every agent has it.

/** The parts of the body's core this kit uses. */
export interface Core {
  setting: (name: string) => string | undefined;
  line: () => { emit: (text: string) => void; delivered: () => { source: string; text: string }[] };
  notes: (kind: string) => { put: (data: unknown) => void; all: () => unknown[] };
  species: () => { url: string; branch: string } | null;
}

/** `owner/name` of a remote on GitHub, however git names it; null for one that is elsewhere. */
export function slugOf(url: string): string | null {
  return /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com(?::\d+)?\/)([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(url.trim())?.[1] ?? null;
}

/**
 * Which repositories are watched: the ones the owner names, in full, and the one the species is
 * published in, for its commits alone unless the owner names it too. Only settings are read.
 */
export function githubWatches(core: Pick<Core, 'setting' | 'species'>): { repository: string; upstream?: Upstream; commitsOnly?: boolean }[] {
  const projects = new Map<string, string>();
  for (const repository of watchedRepositories({ TENERAL_GITHUB_REPOSITORIES: core.setting('TENERAL_GITHUB_REPOSITORIES'), TENERAL_GITHUB_REPOSITORY: core.setting('TENERAL_GITHUB_REPOSITORY') })) projects.set(repository.toLowerCase(), repository);
  let upstream: Upstream | undefined;
  try {
    const species = core.species();
    const slug = species === null ? null : core.setting('TENERAL_SPECIES_REPO') ?? slugOf(species.url);
    if (species !== null && slug) upstream = { repository: githubRepository(slug), branch: species.branch };
  } catch { /* no species on GitHub; the repositories the owner named are still watched */ }
  const watches: { repository: string; upstream?: Upstream; commitsOnly?: boolean }[] = [];
  if (upstream) {
    const project = projects.delete(upstream.repository.toLowerCase());
    watches.push({ repository: upstream.repository, upstream, commitsOnly: !project });
  }
  for (const repository of projects.values()) watches.push({ repository });
  return watches;
}

export default (env: { core: Core }): { sensors: Sensor[] } => {
  const { core } = env;
  const line = core.line();
  const emit = (s: { text: string }): void => { line.emit(s.text); };
  /** What a sensor reads to know where it was: the kit's notes of one kind, and what it told. */
  const read = (...kinds: string[]) => (): JournalEvent[] => [
    ...kinds.flatMap(kind => core.notes(kind).all().map(data => ({ type: 'note', kind, data, text: '' }))),
    ...line.delivered().map((told) => ({ type: 'stimulus', source: GITHUB_SOURCE, text: told.text })),
  ];
  // The agent's own account: what `./one setup github` signed it in to.
  const token = (): string => core.setting('token')?.trim() ?? '';
  const hasToken = (): boolean => token() !== '';
  const cursors = core.notes(GITHUB_CURSOR_KIND);
  const sensors: Sensor[] = githubWatches(core).map((watch) => () => github({
    ...watch,
    events: watch.upstream ? read(GITHUB_CURSOR_KIND, GITHUB_SPECIES_RECORD_KIND) : read(GITHUB_CURSOR_KIND),
    recordSpeciesCommit: data => core.notes(GITHUB_SPECIES_RECORD_KIND).put(data),
    checkpoint: (cursor: GithubCursor) => {
      // One note replaces all feed cursors for a repository; one that says what the last already said is not set down again.
      const pending = cursors.all().findLast((data) => typeof data === 'object' && data !== null && !Array.isArray(data) && 'repository' in data && sameGithubRepository((data as { repository: unknown }).repository, watch.repository));
      if (pending !== undefined && JSON.stringify(pending) === JSON.stringify(cursor)) return;
      cursors.put(cursor);
    },
  })(emit as never));
  // Which account the stored token belongs to, told when it is new.
  if (hasToken()) sensors.push(() => githubAccount({
    token,
    events: () => core.notes(GITHUB_ACCOUNT_KIND).all().map((data) => ({ type: 'note', kind: GITHUB_ACCOUNT_KIND, data })),
    note: (login) => { core.notes(GITHUB_ACCOUNT_KIND).put({ login }); },
  })(emit as never));
  // What GitHub notifies the agent's own account of, when it has one. A minute after the start, then every minute.
  if (hasToken()) sensors.push(() => {
    const worker = githubNotificationPoller({
      events: read(GITHUB_NOTIFICATION_CURSOR_KIND), token,
      checkpoint: (cursor: GithubNotificationCursor) => { core.notes(GITHUB_NOTIFICATION_CURSOR_KIND).put(cursor); },
    }, emit as never);
    let every: ReturnType<typeof setInterval> | undefined;
    const first = setTimeout(() => { void worker.poll(); every = setInterval(() => { void worker.poll(); }, 60_000); }, 60_000);
    return () => { clearTimeout(first); if (every !== undefined) clearInterval(every); worker.stop(); };
  });
  return { sensors };
};
