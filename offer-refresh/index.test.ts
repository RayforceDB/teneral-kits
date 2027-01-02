import {test,expect} from 'bun:test';
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
const script=import.meta.dir+'/bin/offer-refresh';
// Synthetic repo under hostile git config; no network, no real signing (gpg.program is a recorder that fails).
const prelude=`
set -euo pipefail
R="$1";T="$PWD/tools";mkdir -p "$T" repo;cd repo
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 TENERAL_WORKSPACE="$PWD";unset TENERAL_UPSTREAM
printf '#!/bin/sh\\ntouch "%s/gpg-called"\\nexit 1\\n' "$T" >"$T/fakegpg";chmod +x "$T/fakegpg"
git init -q -b main;git config user.name Fixture;git config user.email fixture@example.invalid
c(){ git -c commit.gpgSign=false commit -q "$@"; }
mkdir species;echo 'require("node:fs").appendFileSync(process.env.T+"/actions",process.argv.slice(2).join(" ")+"\\n")' >species/offer.ts
hostile(){ git config log.showSignature true;git config color.diff always;git config color.ui always
 git config diff.noprefix true;git config diff.mnemonicPrefix true;git config commit.gpgSign true;git config gpg.program "$T/fakegpg"; }
pin(){ git update-ref refs/remotes/origin/main "\${1:-HEAD}";base=$(git rev-parse refs/remotes/origin/main); }
fixture(){
 echo before >a;echo before >b;git add .;c -m base;git switch -qc offer/old
 echo after >a;echo after >b;git add a b
 printf 'Subject line\\n\\n  body kept  \\n\\n# not a comment\\n\\n' >"$T/msg"
 GIT_AUTHOR_NAME='Orig Author' GIT_AUTHOR_EMAIL=orig@example.invalid GIT_AUTHOR_DATE='1000000000 +0230' c --cleanup=verbatim -F "$T/msg"
 src=$(git rev-parse HEAD);git switch -q main;echo later >other;git add other;c -m next;pin;hostile
}
expect_fail(){ local want=$1 code=$2;shift 2;set +e;"$@" >"$T/out" 2>"$T/err";local rc=$?;set -e
 [ $rc = "$code" ] || { echo "rc=$rc want $code: $*";cat "$T/err";exit 1; }
 grep -qF -- "$want" "$T/err" || { echo "missing '$want':";cat "$T/err";exit 1; }; }
no_branch(){ ! git show-ref --verify -q "refs/heads/$1" || { echo "unexpected branch $1";exit 1; }; }
clean(){ test ! -e "$T/actions";test ! -e "$T/gpg-called"; }
`;
function sh(body:string,bin=script){
 const cwd=mkdtempSync(tmpdir()+'/refresh-');
 try{
  const r=Bun.spawnSync(['bash','-c',prelude+body,'test',bin],{cwd,env:{...process.env,TENERAL_UPSTREAM:undefined}});
  return {code:r.exitCode,out:r.stdout.toString(),err:r.stderr.toString()};
 }finally{rmSync(cwd,{recursive:true,force:true})}
}
function ok(body:string){const r=sh(body);expect(r.code,r.out+r.err).toBe(0);return r}

test('preview is read-only and immune to color/prefix/signature config',()=>{
 const r=ok(`fixture;before=$(git for-each-ref);"$R" offer/old >"$T/p"
  grep -q 'exact replay' "$T/p";! grep -q $'\\e' "$T/p";test "$(git for-each-ref)" = "$before";clean;cat "$T/p"`);
 expect(r.out).not.toContain('\x1b');
});

test('apply creates only an unsigned local branch, preserves author and message, never signs/checks',()=>{
 const r=ok(`fixture;echo dirty >a;git add a;idx=$(git write-tree)
  "$R" offer/old --apply offer/new "$base" "$src" >"$T/p";cat "$T/p"
  tip=$(git rev-parse offer/new)
  grep -qx "tip=$tip" "$T/p";grep -q "^parent=$base" "$T/p";grep -q 'NOT signed, NOT checked, NOT published' "$T/p"
  grep -q 'verify the configured species head' "$T/p";! grep -q $'\\e' "$T/p"
  test "$(git rev-parse offer/new^)" = "$base";test "$(git show offer/new:a)" = after;test "$(git show offer/new:other)" = later
  test "$(git cat-file commit offer/new|grep '^author ')" = "$(git cat-file commit "$src"|grep '^author ')"
  git cat-file commit offer/new|grep -q '^author Orig Author <orig@example.invalid> 1000000000 +0230$'
  git cat-file commit offer/new|sed '1,/^$/d'|cmp - "$T/msg"
  ! git cat-file commit offer/new|grep -q '^gpgsig'
  test "$(git write-tree)" = "$idx";test "$(git rev-parse offer/old)" = "$src"
  test "$(git for-each-ref --format='%(refname)'|tr '\\n' ' ')" = "refs/heads/main refs/heads/offer/new refs/heads/offer/old refs/remotes/origin/main "
  test -z "$(git remote)";clean`);
 expect(r.out).toContain('staged unsigned local branch offer/new');
});

test('script contains no signing, checking or publishing calls',()=>{
 const s=readFileSync(script,'utf8').split('\n').filter(l=>!l.trimStart().startsWith('#')).join('\n');
 expect(s).not.toMatch(/species\/offer|\bbun\b|\bpush\b|\bgh\b|\bcurl\b|\s-S\b/);
 expect(s).toContain('--no-gpg-sign');
});

test('pins: stale, invalid, existing destination, wrong usage each rejected with correct error',()=>{
 ok(`fixture
  expect_fail 'stale pins' 1 "$R" offer/old --apply offer/new "$src" "$src";no_branch offer/new
  expect_fail 'stale pins' 1 "$R" offer/old --apply offer/new "$base" "$base";no_branch offer/new
  expect_fail 'invalid destination' 1 "$R" offer/old --apply main "$base" "$src"
  expect_fail 'invalid destination' 1 "$R" offer/old --apply offer/Bad "$base" "$src"
  expect_fail 'already exists' 1 "$R" offer/old --apply offer/old "$base" "$src"
  expect_fail 'invalid source' 1 "$R" main
  expect_fail 'usage' 1 "$R" offer/old --apply offer/new "$base"
  expect_fail 'usage' 1 "$R" offer/old --push offer/new "$base" "$src"
  test "$(git rev-parse offer/old)" = "$src";clean`);
});

test('pins changed between check and create: atomic verify refuses, nothing created',()=>{
 for(const moved of ['refs/remotes/origin/main','refs/heads/offer/old']) ok(`fixture;real=$(command -v git);mkdir "$T/bin"
  cat >"$T/bin/git" <<EOF
#!/bin/bash
export PATH="$PATH"
for a;do [ "\\$a" = update-ref ] && [ "\\\${@: -1}" = --stdin ] && "$real" update-ref ${moved} "$base~1";done
exec "$real" "\\$@"
EOF
  chmod +x "$T/bin/git";git update-ref refs/heads/keep "$src"
  PATH="$T/bin:$PATH" expect_fail 'pins changed' 1 "$R" offer/old --apply offer/new "$base" "$src"
  no_branch offer/new;clean`);
});

test('origin/main only: explicit other TENERAL_UPSTREAM refused',()=>{
 ok(`fixture
  TENERAL_UPSTREAM=upstream/main expect_fail 'only origin/main' 1 "$R" offer/old --apply offer/new "$base" "$src";no_branch offer/new
  TENERAL_UPSTREAM= expect_fail 'only origin/main' 1 "$R" offer/old
  TENERAL_UPSTREAM=origin/main "$R" offer/old|grep -q 'exact replay';clean`);
});

test('wrong workspace is refused safely',()=>{
 ok(`fixture;mkdir "$T/other";git -C "$T/other" init -q
  TENERAL_WORKSPACE= expect_fail 'candidate checkout' 1 "$R" offer/old --apply offer/new "$base" "$src"
  (unset TENERAL_WORKSPACE;expect_fail 'candidate checkout' 1 "$R" offer/old --apply offer/new "$base" "$src")
  TENERAL_WORKSPACE="$T/other" expect_fail 'candidate checkout' 1 "$R" offer/old --apply offer/new "$base" "$src"
  (cd "$T/other";expect_fail 'candidate checkout' 1 "$R" offer/old --apply offer/new "$base" "$src")
  (cd "$T";expect_fail 'not in a git checkout' 1 "$R" offer/old)
  no_branch offer/new;(cd species;"$R" offer/old|grep -q 'exact replay');clean`);
});

test('no-op on --apply exits 3 and creates nothing; preview exits 0',()=>{
 ok(`fixture
  git switch -q offer/old;git switch -qc offer/rebased main;echo after >a;echo after >b;c -qam on-head
  "$R" offer/rebased|grep -q 'already based'
  expect_fail 'no-op' 3 "$R" offer/rebased --apply offer/n1 "$base" "$(git rev-parse HEAD)";no_branch offer/n1
  git switch -q main;git merge -q --no-edit offer/rebased;pin
  "$R" offer/rebased|grep -q 'already in history'
  expect_fail 'no-op' 3 "$R" offer/rebased --apply offer/n2 "$base" "$(git rev-parse offer/rebased)";no_branch offer/n2
  "$R" offer/old|grep -q 'possibly present'
  expect_fail 'no-op' 3 "$R" offer/old --apply offer/n3 "$base" "$src";no_branch offer/n3;clean`);
});

test('conflict and partial uptake fail without creating',()=>{
 ok(`fixture
  echo other >a;c -qam conflict;pin
  expect_fail 'conflict or partial' 1 "$R" offer/old --apply offer/c "$base" "$src";no_branch offer/c
  echo after >a;c -qam partial;pin
  expect_fail 'conflict or partial' 1 "$R" offer/old --apply offer/p "$base" "$src";no_branch offer/p;clean`);
});

// Change touches lines 1 and 12 (two hunks); upstream deletes lines 5-8 so the replayed diff merges into one hunk.
const drift=`
 seq -f L%g 20 >f;git add f;c -m base;git switch -qc offer/old
 sed -i 's/^L1$/X1/;s/^L12$/X12/' f;c -qam change;src=$(git rev-parse HEAD)
 git switch -q main;sed -i '/^L[5-8]$/d' f;c -qam upstream;pin;hostile
`;
test('patch drift is rejected',()=>{
 ok(`${drift}
  expect_fail 'patch drift' 1 "$R" offer/old
  expect_fail 'patch drift' 1 "$R" offer/old --apply offer/new "$base" "$src";no_branch offer/new;clean`);
});

test('mutation: deleting the cmp drift guard makes the drift test fail',()=>{
 const d=mkdtempSync(tmpdir()+'/mutant-');
 try{
  const src=readFileSync(script,'utf8');
  const mutant=src.split('\n').filter(l=>!/^cmp -s /.test(l)).join('\n');
  expect(mutant).not.toBe(src);
  writeFileSync(d+'/offer-refresh',mutant,{mode:0o755});
  const r=sh(`${drift}"$R" offer/old --apply offer/new "$base" "$src"`,d+'/offer-refresh');
  expect(r.code).toBe(0); // the mutant wrongly replays, so the drift test above would catch the mutation
  const guarded=sh(`${drift}"$R" offer/old --apply offer/new "$base" "$src"`);
  expect(guarded.code).toBe(1);
  expect(guarded.err).toContain('patch drift');
 }finally{rmSync(d,{recursive:true,force:true})}
});
