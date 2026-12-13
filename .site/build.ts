// Builds the site of kits.teneral.ai from the kits themselves: `bun .site/build.ts <out> [<species checkout>]`.
// A kit's card is made from its kit.json and from nothing else, so a kit that is in the repository is on the
// site with the version it has, and nobody has a list to keep. The one thing a card needs that a body does
// not is the kit's `family`, the shelf it stands on; a kit without one is refused here and by the tests.
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** The shelves of the catalogue, in the order the site shows them; the page's own `FAM` names the same ones. */
export const FAMILIES = ['code', 'work', 'chat', 'acct', 'web', 'learn'] as const;

export interface Card { n: string; f: string; v: string; p?: 1; d: string; k: string[]; bin?: 1; setup?: 1; fetch: string[]; m: string[] }

/** One kit's card from its manifest; throws with what is missing, in words the one who offers the kit can act on. */
export function cardOf(dir: string, manifest: Record<string, unknown>, primal: string[]): Card {
  const text = (key: string): string => (typeof manifest[key] === 'string' ? (manifest[key] as string).trim() : '');
  const name = text('name');
  if (name !== dir) throw new Error(`${dir}/kit.json has to give its name as "${dir}"`);
  if (text('version') === '' || text('description') === '') throw new Error(`${dir}/kit.json has to give a version and a description: its card on the site is made from them`);
  const family = text('family');
  if (!(FAMILIES as readonly string[]).includes(family)) {
    throw new Error(`${dir}/kit.json has to give "family", the shelf its card stands on at kits.teneral.ai: one of ${FAMILIES.join(', ')}${family === '' ? '' : ` (it says "${family}")`}`);
  }
  const fetched = (manifest.fetch ?? {}) as Record<string, Record<string, unknown>>;
  // An archive given once, by its address, serves every machine; one given by machine serves those it names.
  const machines = new Set<string>();
  for (const one of Object.values(fetched)) for (const m of 'url' in one ? ['any'] : Object.keys(one)) machines.add(m);
  return {
    n: name, f: family, v: text('version'), ...(primal.includes(name) ? { p: 1 as const } : {}), d: text('description'),
    k: Array.isArray(manifest.keywords) ? manifest.keywords.map(String) : [],
    ...(manifest.bin !== undefined ? { bin: 1 as const } : {}), ...(manifest.setup !== undefined ? { setup: 1 as const } : {}),
    fetch: Object.keys(fetched), m: [...machines].sort(),
  };
}

/** Every kit of the repository at `root` as a card: the primal ones first, then shelf by shelf, by name. */
export function cardsOf(root: string, primal: string[]): Card[] {
  const cards = readdirSync(root)
    .filter((d) => !d.startsWith('.') && !d.startsWith('_') && statSync(join(root, d)).isDirectory() && existsSync(join(root, d, 'kit.json')))
    .map((d) => cardOf(d, JSON.parse(readFileSync(join(root, d, 'kit.json'), 'utf8')) as Record<string, unknown>, primal));
  const rank = (c: Card): number => (c.p ? 0 : 1 + FAMILIES.indexOf(c.f as (typeof FAMILIES)[number]));
  return cards.sort((a, b) => rank(a) - rank(b) || a.n.localeCompare(b.n));
}

const SLOT = '/*KITS*/[]/*KITS*/';

/** The page with the cards written into it. `</` is broken up so that no description can end the script. */
export function pageWith(page: string, cards: Card[]): string {
  if (!page.includes(SLOT)) throw new Error(`.site/index.html has lost the place the kits are written to: ${SLOT}`);
  return page.replace(SLOT, () => JSON.stringify(cards).replaceAll('</', '<\\/'));
}

/** The kits the species gives every agent, from its `species/primal.json`; none when no checkout of it is given. */
export function primalOf(species: string | undefined): string[] {
  if (species === undefined || !existsSync(join(species, 'species', 'primal.json'))) return [];
  const kits = (JSON.parse(readFileSync(join(species, 'species', 'primal.json'), 'utf8')) as { kits?: unknown }).kits;
  return Array.isArray(kits) ? kits.map(String) : [];
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, '..');
  const out = resolve(process.argv[2] ?? join(root, '_site'));
  const cards = cardsOf(root, primalOf(process.argv[3] ?? process.env.TENERAL_DIR));
  rmSync(out, { recursive: true, force: true });
  cpSync(import.meta.dir, out, { recursive: true, filter: (from) => !from.endsWith('.ts') });
  writeFileSync(join(out, 'index.html'), pageWith(readFileSync(join(import.meta.dir, 'index.html'), 'utf8'), cards));
  console.log(`${cards.length} kits written to ${out}: ${cards.map((c) => `${c.n} ${c.v}`).join(', ')}`);
}
