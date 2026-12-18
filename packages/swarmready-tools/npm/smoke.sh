#!/bin/sh
# Run from the directory containing assets/. Use only the local tarballs.
set -eu
manager=$1
target=$2
runtime=$3
assets=$PWD/assets
prefix=$(mktemp -d)
trap 'rm -rf "$prefix"' EXIT
# Run a worktree command in ./repo through the installed launcher, without the
# build checkout. It must exit 0 with an ok envelope, and stderr may hold only
# the fallback notice.
check_worktree() {
  status=0
  (cd repo && PATH=$path ../node_modules/.bin/swarmready worktree "$@" --json) \
    >result.json 2>messages || status=$?
  got=$(node -e 'let r; try { r = require("./result.json") } catch {}
console.log(r?.ok === true ? "ok" : typeof r?.error?.code === "string" ? r.error.code : "no JSON envelope")')
  notice=
  if [ "$mode" = fallback ]; then notice="swarmready: native package unavailable, using $runtime dist/cli.js"; fi
  if [ "$got" = ok ] && [ "$status" = 0 ] && [ "$(cat messages)" = "$notice" ]; then return; fi
  echo "$mode worktree $1: expected ok, exit 0 and stderr \"$notice\"; got $got, exit $status. Output:" >&2
  cat result.json messages >&2
  exit 1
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
  # In fallback mode expose only the selected runtime to the launcher. In
  # native mode expose only Node, which runs worktree on macOS (#614).
  mkdir runtime
  if [ "$mode" = native ]; then
    ln -s "$(command -v node)" runtime/node
  else
    ln -s "$(command -v "$runtime")" "runtime/$runtime"
    "$runtime" -e 'import("@swarm-ax/swarmready-tools/evidence").then(m => { if (!m.createEvidenceStore) process.exit(1) })'
  fi
  path=$PWD/runtime
  # pnpm generates shell shims that call dirname and sed.
  if [ "$manager" = pnpm ]; then path=$path:/usr/bin:/bin; fi
  for bin in swarmready swarmready-evidence; do
    set -- schema
    if [ "$bin" = swarmready ]; then set -- evidence schema; fi
    PATH=$path "node_modules/.bin/$bin" "$@" >schema.json 2>messages || { cat messages >&2; exit 1; }
    node -e 'if (require("./schema.json").name !== "evidence") process.exit(1)'
    if [ "$mode" = fallback ]; then
      grep -q "using $runtime dist/cli.js" messages
    else
      test ! -s messages
    fi
  done
  # Ignore the host's Git configuration: signing or hooks must not break the smoke.
  GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 git init -q -b main repo
  check_worktree contract
  if [ "$mode" = native ]; then
    # Inventory finds Git on PATH. Warm that Git with the same PATH first: a
    # cold macOS /usr/bin/git shim can exceed the fixed 2 s inspection timeout,
    # also under Node. Temporary until #618 lands.
    path=$PWD/runtime:/usr/bin:/bin
    PATH=$path GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 \
      git -C repo -c user.name=T -c user.email=test@localhost commit -qm init --allow-empty
    check_worktree inventory --default-branch main --ownership none
  fi
done
