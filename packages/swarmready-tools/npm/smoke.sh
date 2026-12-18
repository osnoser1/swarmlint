#!/bin/sh
# Run from the directory containing assets/. Use only the local tarballs.
set -eu
manager=$1
target=$2
runtime=$3
assets=$PWD/assets
prefix=$(mktemp -d)
trap 'rm -rf "$prefix"' EXIT
mode=start
failed=0
# DIAGNOSTIC: every assertion prints what it expected and what it got.
diag() { echo "smoke-diag[$manager/$mode/$runtime]: $*" >&2; }
dump() {
  for f in "$@"; do
    echo "----- $f ($(wc -c <"$f" 2>/dev/null || echo missing) bytes)" >&2
    cat "$f" >&2 2>/dev/null || :
    echo "----- end $f" >&2
  done
}
for mode in native fallback; do
  mkdir "$prefix/$mode"
  cd "$prefix/$mode"
  echo '{"name":"tools-smoke","private":true}' > package.json
  set -- "$assets"/swarm-ax-swarmready-tools-[0-9]*.tgz
  if [ "$mode" = native ]; then
    set -- "$@" "$assets"/swarm-ax-swarmready-tools-"$target"-*.tgz
  fi
  if [ "$manager" = npm ]; then
    npm install --offline --ignore-scripts --no-audit --no-fund --omit=optional "$@"
  else
    if [ "$mode" = native ]; then
      printf "overrides:\n  '@swarm-ax/swarmready-tools-%s': 'file:%s'\n" "$target" "$2" > pnpm-workspace.yaml
      pnpm add --offline --ignore-scripts "$1"
    else
      pnpm add --offline --ignore-scripts --no-optional "$@"
    fi
  fi
  # Expose only the selected runtime to the launcher.
  mkdir runtime
  if [ "$mode" = fallback ]; then
    ln -s "$(command -v "$runtime")" "runtime/$runtime"
    "$runtime" -e 'import("@swarm-ax/swarmready-tools/evidence").then(m => { if (!m.createEvidenceStore) process.exit(1) })'
  fi
  for bin in swarmready swarmready-evidence; do
    set -- schema
    if [ "$bin" = swarmready ]; then set -- evidence schema; fi
    path=$PWD/runtime
    # pnpm generates shell shims that call dirname and sed.
    if [ "$manager" = pnpm ]; then path=$path:/usr/bin:/bin; fi
    PATH=$path "node_modules/.bin/$bin" "$@" >schema.json 2>messages || { diag "FAIL $bin schema rc!=0"; dump schema.json messages; exit 1; }
    node -e 'if (require("./schema.json").name !== "evidence") process.exit(1)' || { diag "FAIL $bin schema name"; dump schema.json; exit 1; }
    if [ "$mode" = fallback ]; then
      grep -q "using $runtime dist/cli.js" messages || { diag "FAIL $bin expected 'using $runtime dist/cli.js'"; dump messages; exit 1; }
    else
      test ! -s messages || { diag "FAIL $bin expected empty messages"; dump messages; exit 1; }
    fi
    diag "$bin schema PASS"
  done
  diag "pwd=$PWD uname=$(uname -sm) git=$(command -v git) runtime-dir=$(ls -A runtime | tr '\n' ' ')"
  # Inventory stays read-only on every platform and runtime.
  git init -q repo || { diag "FAIL git init: expected rc 0"; exit 1; }
  ms() { node -p 'Date.now()'; }
  irc=0
  t0=$(ms)
  PATH=$PWD/runtime:/usr/bin:/bin node_modules/.bin/swarmready worktree inventory --repo-dir repo --json >inventory.json 2>messages || irc=$?
  diag "inventory rc=$irc (expected 0) elapsed=$(($(ms) - t0))ms"
  if [ "$irc" != 0 ]; then
    for step in 1 2; do
      t0=$(ms); /usr/bin/git -C repo worktree list --porcelain >/dev/null 2>&1; g=$?
      diag "timing /usr/bin/git worktree list #$step rc=$g elapsed=$(($(ms) - t0))ms"
      t0=$(ms); /usr/bin/git -C repo rev-parse --git-common-dir >/dev/null 2>&1; g=$?
      diag "timing /usr/bin/git rev-parse --git-common-dir #$step rc=$g elapsed=$(($(ms) - t0))ms"
    done
    t0=$(ms); r2=0
    PATH=$PWD/runtime:/usr/bin:/bin node_modules/.bin/swarmready worktree inventory --repo-dir repo --json >inventory2.json 2>/dev/null || r2=$?
    diag "inventory retry after warm git rc=$r2 elapsed=$(($(ms) - t0))ms error=$(node -p 'JSON.stringify(require("./inventory2.json").error)' 2>/dev/null)"
  fi
  if [ "$irc" != 0 ]; then dump inventory.json messages; failed=1; else node -e '
    const r = require("./inventory.json");
    const got = { ok: r.ok, rows: Array.isArray(r.data) ? r.data.length : r.data, verdicts: (r.data || []).map((x) => x.verdict), reasons: (r.data || []).map((x) => x.reason), error: r.error };
    const pass = r.ok && r.data.length === 1 && r.data[0].verdict === "keep";
    console.error("smoke-diag inventory check expected={ok:true,rows:1,verdict:keep} got=" + JSON.stringify(got) + " -> " + (pass ? "PASS" : "FAIL"));
    if (!pass) process.exit(1)' || { dump inventory.json messages; failed=1; }; fi
  # npm bins are links, so PATH holds only the selected runtime. Retire keeps
  # and exits 1: platform-unsupported on macOS, runtime-unsupported for the
  # native build and retire-unavailable for Node.js. Without Node.js or the
  # native build it exits 127 and never runs Bun.
  if [ "$manager" = npm ]; then
    rc=0
    PATH=$PWD/runtime node_modules/.bin/swarmready worktree retire --repo-dir repo --json >retire.json 2>messages || rc=$?
    if [ "$mode" = fallback ] && [ "$runtime" = bun ]; then
      diag "retire rc=$rc (expected 127)"
      if [ "$rc" != 127 ]; then dump retire.json messages; failed=1; fi
      if ! grep -q 'worktree retire needs Node.js' messages; then
        diag "FAIL messages: expected 'worktree retire needs Node.js'"
        dump messages
        failed=1
      else diag "messages PASS"; fi
    else
      diag "retire rc=$rc (expected 1)"
      if [ "$rc" != 1 ]; then dump retire.json messages; failed=1; fi
      expected=retire-unavailable
      if [ "$mode" = native ]; then expected=runtime-unsupported; fi
      MODE=$mode EXPECTED=$expected node -e '
        const r = require("./retire.json"), row = (r.data || [])[0] || {};
        const reason = process.platform === "darwin" ? "platform-unsupported" : process.env.EXPECTED;
        const script = "/node_modules/@swarm-ax/swarmready-tools/dist/cli.js";
        let fail = false;
        const check = (name, ok, expected, got) => {
          console.error("smoke-diag retire " + name + " expected=" + JSON.stringify(expected) + " got=" + JSON.stringify(got) + " -> " + (ok ? "PASS" : "FAIL"));
          if (!ok) fail = true;
        };
        check("error.code", r.error?.code === "WORKTREE_ACTION_REQUIRED", "WORKTREE_ACTION_REQUIRED", r.error?.code);
        check("reason", row.reason === reason, reason, row.reason);
        if (reason === "runtime-unsupported")
          check("next", typeof row.next === "string" && row.next.includes(script), "includes " + script, row.next);
        else console.error("smoke-diag retire next (not checked) got=" + JSON.stringify(row.next));
        if (fail) process.exit(1)' || { dump retire.json messages; failed=1; }
      diag "messages after retire: $(wc -c <messages) bytes"
    fi
  fi
done
diag "end failed=$failed"
exit "$failed"
