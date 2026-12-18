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
  want="ok, exit 0"
  # Native inventory on macOS fails closed until its supervisor stops reading
  # Linux-only paths (#614). Accept exactly that failure, and only there.
  case $mode:$target:$1 in
    native:darwin-*:inventory)
      want="$want, or WORKTREE_DISCOVERY, exit 1 (#614),"
      if [ "$got" = WORKTREE_DISCOVERY ] && [ "$status" = 1 ] && [ ! -s messages ]; then return; fi
      ;;
  esac
  echo "$mode worktree $1: expected $want and stderr \"$notice\"; got $got, exit $status. Output:" >&2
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
  # Warm Git with the same PATH that inventory uses: a cold macOS /usr/bin/git
  # shim can exceed the 2 s inspection timeout.
  path=$PWD/runtime:/usr/bin:/bin
  PATH=$path GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 \
    git -C repo -c user.name=T -c user.email=test@localhost commit -qm init --allow-empty
  check_worktree inventory --default-branch main --ownership none
  # npm bins are links, so PATH holds only the selected runtime. Retire keeps
  # and exits 1: platform-unsupported on macOS, runtime-unsupported for the
  # native build and retire-unavailable for Node.js. Without Node.js or the
  # native build it exits 127 and never runs Bun.
  if [ "$manager" = npm ]; then
    rc=0
    PATH=$PWD/runtime node_modules/.bin/swarmready worktree retire --repo-dir repo --json >retire.json 2>messages || rc=$?
    if [ "$mode" = fallback ] && [ "$runtime" = bun ]; then
      test "$rc" = 127
      grep -q 'worktree retire needs Node.js' messages
    else
      test "$rc" = 1 || { cat messages >&2; exit 1; }
      expected=retire-unavailable
      if [ "$mode" = native ]; then expected=runtime-unsupported; fi
      MODE=$mode EXPECTED=$expected node -e '
        const r = require("./retire.json"), row = r.data[0];
        const reason = process.platform === "darwin" ? "platform-unsupported" : process.env.EXPECTED;
        const script = "/node_modules/@swarm-ax/swarmready-tools/dist/cli.js";
        if (r.error.code !== "WORKTREE_ACTION_REQUIRED" || row.reason !== reason) process.exit(1);
        if (reason === "runtime-unsupported" && !row.next.includes(script)) process.exit(1);'
    fi
  fi
done
