import { expect, test } from 'bun:test';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { FAMILIES, cardOf, cardsOf, pageWith } from './build';

const root = resolve(import.meta.dir, '..');
const page = readFileSync(join(import.meta.dir, 'index.html'), 'utf8');

test('every kit in the repository has a card, made from its own kit.json', () => {
  const kits = readdirSync(root).filter((d) => !d.startsWith('.') && !d.startsWith('_') && existsSync(join(root, d, 'kit.json'))).sort();
  const cards = cardsOf(root, ['code', 'github']);
  expect(cards.map((c) => c.n).sort()).toEqual(kits);
  for (const c of cards) {
    const m = JSON.parse(readFileSync(join(root, c.n, 'kit.json'), 'utf8')) as Record<string, string>;
    expect(c).toMatchObject({ v: m.version, d: m.description, f: m.family });
  }
  // The primal kits stand first.
  expect(cards.slice(0, 2).map((c) => c.n)).toEqual(['code', 'github']);
});

test('a kit without a family, or with one the site has no shelf for, is refused with what to write', () => {
  const m = { name: 'thing', version: '1.0.0', description: 'A thing.' };
  expect(() => cardOf('thing', m, [])).toThrow('thing/kit.json has to give "family", the shelf its card stands on at kits.teneral.ai: one of code, work, chat, acct, web, learn');
  expect(() => cardOf('thing', { ...m, family: 'misc' }, [])).toThrow('(it says "misc")');
  expect(() => cardOf('thing', { ...m, family: 'web', name: 'other' }, [])).toThrow('has to give its name as "thing"');
  expect(cardOf('thing', { ...m, family: 'web' }, [])).toEqual({ n: 'thing', f: 'web', v: '1.0.0', d: 'A thing.', k: [], fetch: [], m: [] });
});

test('a card says what the kit brings and which machines it serves', () => {
  const m = { name: 'tool', version: '2.0.0', description: 'A tool.', family: 'code', keywords: ['a'], bin: 'bin', setup: {}, fetch: { prog: { x64: { url: 'https://example.org/a.tar.gz' } }, data: { url: 'https://example.org/b.zip', sha256: 'x', dir: '' } } };
  expect(cardOf('tool', m, ['tool'])).toEqual({ n: 'tool', f: 'code', v: '2.0.0', p: 1, d: 'A tool.', k: ['a'], bin: 1, setup: 1, fetch: ['prog', 'data'], m: ['any', 'x64'] });
});

test('the page keeps the place the kits are written to, names the same shelves, and takes the cards as data', () => {
  const shelves = /const FAM=\{(.*?)\};\n/.exec(page)![1]!;
  expect([...shelves.matchAll(/(\w+):\{n:/g)].map((m) => m[1])).toEqual([...FAMILIES]);
  const built = pageWith(page, [{ n: 'thing', f: 'web', v: '1.0.0', d: 'Ends </script> early.', k: [], fetch: [], m: [] }]);
  expect(built).toContain('const KITS=[{"n":"thing"');
  expect(built).not.toContain('Ends </script>');
  expect(() => pageWith('<html></html>', [])).toThrow('has lost the place the kits are written to');
});

test('the rack does not show its backdrop as a grey field when the last row is not full', () => {
  const drawer = /\n\.drawer\{([^}]*)\}/.exec(page)![1]!;
  expect(drawer).not.toContain('background:var(--rule)');
  expect(/\n\.tile\{([^}]*)\}/.exec(page)![1]!).toContain('box-shadow:0 0 0 1px var(--rule)');
});
