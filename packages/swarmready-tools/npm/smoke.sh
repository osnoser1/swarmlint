#!/bin/sh
# Run from the directory containing assets/. Use only the local tarballs.
set -eu
manager=$1
target=$2
runtime=$3
assets=$PWD/assets
prefix=$(mktemp -d)
trap 'rm -rf "$prefix"' EXIT
# Run a worktree command in ./repo. Installed binaries have no build checkout,
# so the command must answer with its own result, never COMMAND_FAILED.
check_worktree() {
  want=$1
  shift
  status=0
  path=$PWD/runtime:/usr/bin:/bin
  (cd repo && PATH=$path ../node_modules/.bin/swarmready worktree "$@" --json) \
    >result.json 2>messages || status=$?
  got=$(node -e 'try { const r = require("./result.json"); console.log(r.ok ? "ok" : r.error.code) } catch { console.log("no JSON envelope") }')
  case $want:$got in
    ok:ok) return ;;
    "a worktree result":COMMAND_FAILED | "a worktree result":"no JSON envelope") ;;
    "a worktree result":*) return ;;
  esac
  echo "$mode worktree $*: expected $want without COMMAND_FAILED, got $got (exit $status)" >&2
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
    PATH=$path "node_modules/.bin/$bin" "$@" >schema.json 2>messages || { cat messages >&2; exit 1; }
    node -e 'if (require("./schema.json").name !== "evidence") process.exit(1)'
    if [ "$mode" = fallback ]; then
      grep -q "using $runtime dist/cli.js" messages
    else
      test ! -s messages
    fi
  done
  if [ "$mode" = native ]; then
    git init -q -b main repo
    git -C repo -c user.name=T -c user.email=test@localhost commit -qm init --allow-empty
    check_worktree ok contract
    check_worktree "a worktree result" inventory --default-branch main --ownership none
  fi
done
