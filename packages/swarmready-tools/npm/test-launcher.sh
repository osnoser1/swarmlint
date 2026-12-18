#!/bin/bash
# Linux x64. No utilities on the launcher PATH, even with a static shell.
set -eu
launcher=$(dirname "$0")/bin/swarmready
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
trap 'echo "Launcher test failed at line $LINENO in ${shell[*]}. Run bash $0 on Linux x64 with busybox-static." >&2' ERR
file -L /usr/bin/busybox | grep -Eq 'statically linked|static-pie linked'
# Without a readable /proc/self/maps the launcher takes the macOS targets.
darwin_launcher=$tmp/darwin-launcher
sed 's#/proc/self/maps#/nonexistent/maps#g' "$launcher" > "$darwin_launcher"
package() {
  mkdir -p "$1/bin" "$1/dist"
  cp "${2:-$launcher}" "$1/bin/swarmready"
  cp "${2:-$launcher}" "$1/bin/swarmready-evidence"
  touch "$1/dist/cli.js"
}
fake() {
  mkdir -p "${1%/*}"
  cat > "$1" <<'SH'
#!/bin/sh
printf '%s\0' "${0##*/}" "$@"
echo "$$" > "$PID_FILE"
exit "${FAKE_EXIT:-0}"
SH
  chmod +x "$1"
}
export PID_FILE=$tmp/pid
fake "$tmp/node/node"
fake "$tmp/bun/bun"
args=(evidence 'a b' $'a\nb' -- '' '*' 'back\slash')
for runner in dash busybox bash; do
  shell=("$(command -v "$runner")")
  if [[ $runner == busybox ]]; then shell+=(sh); fi
  base=$tmp/$runner
  modules=$base/node_modules
  root=$modules/@swarm-ax/swarmready-tools
  native=$root-linux-x64-gnu/bin/swarmready
  package "$root"
  fake "$native"
  mkdir -p "$modules/.bin"
  for name in swarmready swarmready-evidence; do
    ln -s "../@swarm-ax/swarmready-tools/bin/$name" "$modules/.bin/$name"
  done
  bin=$modules/.bin/swarmready
  PATH=$tmp/empty "${shell[@]}" "$bin" "${args[@]}" > "$tmp/out" 2>"$tmp/err" &
  pid=$!
  wait "$pid"
  test "$(cat "$PID_FILE")" = "$pid"
  test ! -s "$tmp/err"
  printf '%s\0' swarmready "${args[@]}" | cmp - "$tmp/out"
  PATH=$tmp/empty "${shell[@]}" "$bin-evidence" schema --json > "$tmp/out"
  printf '%s\0' swarmready evidence schema --json | cmp - "$tmp/out"
  rc=0
  FAKE_EXIT=42 PATH=$tmp/empty "${shell[@]}" "$bin" x >/dev/null || rc=$?
  test "$rc" = 42
  # On Linux the native binary runs worktree even when Node is on PATH.
  PATH=$tmp/node "${shell[@]}" "$bin" worktree inventory > "$tmp/out" 2>"$tmp/err"
  test ! -s "$tmp/err"
  printf '%s\0' swarmready worktree inventory | cmp - "$tmp/out"

  # On macOS worktree runs dist/cli.js without a notice (#614), and every
  # other command runs the native binary.
  droot=$base/darwin/node_modules/@swarm-ax/swarmready-tools
  dnative=$droot-darwin-arm64/bin/swarmready
  package "$droot" "$darwin_launcher"
  fake "$dnative"
  dbin=$droot/bin/swarmready
  for rt in node bun; do
    PATH=$tmp/$rt "${shell[@]}" "$dbin" worktree inventory --json > "$tmp/out" 2>"$tmp/err"
    test ! -s "$tmp/err"
    printf '%s\0' "$rt" "$droot/dist/cli.js" worktree inventory --json | cmp - "$tmp/out"
  done
  PATH=$tmp/node "${shell[@]}" "$dbin" evidence schema > "$tmp/out" 2>"$tmp/err"
  test ! -s "$tmp/err"
  printf '%s\0' swarmready evidence schema | cmp - "$tmp/out"
  rc=0
  PATH=$tmp/empty "${shell[@]}" "$dbin" worktree contract > "$tmp/out" 2>"$tmp/err" || rc=$?
  test "$rc" = 127
  test ! -s "$tmp/out"
  grep -q 'worktree on macOS runs on Node' "$tmp/err"
  rm "$dnative"
  PATH=$tmp/node "${shell[@]}" "$dbin" worktree contract > "$tmp/out" 2>"$tmp/err"
  printf '%s\0' node "$droot/dist/cli.js" worktree contract | cmp - "$tmp/out"
  grep -q 'using node dist/cli.js' "$tmp/err"

  for layout in lib install/global; do
    prefix=$base/${layout##*/}
    global=$prefix/$layout/node_modules/@swarm-ax/swarmready-tools
    package "$global"
    fake "$global-linux-x64-gnu/bin/swarmready"
    mkdir -p "$prefix/bin"
    link=$prefix/bin/swarmready
    ln -s "../$layout/node_modules/@swarm-ax/swarmready-tools/bin/swarmready" "$link"
    PATH=$tmp/empty "${shell[@]}" "$link" evidence schema > "$tmp/out"
    printf '%s\0' swarmready evidence schema | cmp - "$tmp/out"
    ln -sfn "$root/bin/swarmready" "$link"
    rc=0
    PATH=$tmp/empty "${shell[@]}" "$link" x > "$tmp/out" 2>"$tmp/err" || rc=$?
    test "$rc" = 127
    test ! -s "$tmp/out"
    grep -q 'cannot find the package' "$tmp/err"
  done

  printf '#!/bin/sh\nkill -TERM $$\n' > "$native"
  rc=0
  { PATH=$tmp/empty "${shell[@]}" "$bin" x || rc=$?; } 2> "$tmp/err"
  test "$rc" = 143
  rm "$native"
  for rt in node bun; do
    PATH=$tmp/$rt "${shell[@]}" "$bin-evidence" put -- 'x y' > "$tmp/out" 2>"$tmp/err"
    printf '%s\0' "$rt" "$root/dist/cli.js" evidence put -- 'x y' | cmp - "$tmp/out"
    grep -q "using $rt dist/cli.js" "$tmp/err"
  done
  rc=0
  PATH=$tmp/empty "${shell[@]}" "$bin" x 2>"$tmp/err" || rc=$?
  test "$rc" = 127
  grep -q 'install optional dependencies' "$tmp/err"
done
