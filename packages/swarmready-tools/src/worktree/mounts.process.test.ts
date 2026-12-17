import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { childProcess } from "../test/worktree-process.ts";

// Build the #481 review shapes on the real kernel inside a private mount
// namespace. Run with: sudo -n node --test src/worktree/mounts.process.test.ts
const shapes = String.raw`set -eu
K=$1; SRC=$2; NODE=$3; PY=$4; HERE=$5
mount -t tmpfs base "$K"; cd "$K"
pids=""
trap 'kill $pids 2>/dev/null || true' EXIT
park() { (cd "$1" && exec sleep 600) & pids="$pids $!"; }
mkdir -p idle/wt ck/wt/sub app0 && mount --bind ck/wt/sub app0 && park "$K/app0"
mkdir -p stage mv app1 && mount -t tmpfs movedTop stage && mkdir -p stage/wt/sub
mount -t tmpfs coveredBelow mv && mount --move stage mv && mount --bind mv/wt/sub app1 && park "$K/app1"
mkdir -p st app1c && mount -t tmpfs lower st && mount -t tmpfs upper st && mkdir -p st/wt/sub
mount --bind st/wt/sub app1c && park "$K/app1c"
if [ -n "$PY" ]; then
  mkdir -p bn bnsrc app2 && mount -t tmpfs topX bn && mkdir -p bn/wt/sub && mount -t tmpfs beneathY bnsrc
  "$PY" -I "$HERE/beneath.py" "$K/bnsrc" "$K/bn" && umount bnsrc && mount --bind bn/wt/sub app2 && park "$K/app2"
fi
mkdir -p ck3/wt/sub ovu/u ovu/w ovm && ln -s "$K/ck3/wt" lnk
mount -t overlay ov3 -o "lowerdir=$K/lnk,upperdir=$K/ovu/u,workdir=$K/ovu/w" ovm && park "$K/ovm/sub"
mkdir -p olow/wt/sub oup/u oup/w ow
mount -t overlay ov4 -o "lowerdir=$K/olow,upperdir=$K/oup/u,workdir=$K/oup/w" ow
mkdir -p ow/wt/sub/new && park "$K/oup/u/wt/sub/new"
mkdir -p ck5/wt/cache alias5 && mount -t tmpfs nested ck5/wt/cache && mkdir -p ck5/wt/cache/x
mount --bind ck5/wt/cache alias5 && park "$K/alias5/x"
mkdir -p h app6 && mount -t tmpfs T1 h && mkdir -p h/b && mount -t tmpfs T2 h/b && mount -t tmpfs T3 h
mkdir -p h/b/wt/sub && mount --bind h/b/wt/sub app6 && park "$K/app6"
mkdir -p chain/wt/sub merged alias cu cw
mount -t overlay chain -o "lowerdir=$K/chain,upperdir=$K/cu,workdir=$K/cw" merged
mount --bind merged/wt alias && park "$K/alias/sub"
mkdir -p detached/wt/sub original bound upper work
mount -t overlay detached -o "lowerdir=$K/detached,upperdir=$K/upper,workdir=$K/work" original
mount --bind original/wt bound
umount original
park "$K/bound/sub"
mkdir -p ad/wt ad_admin ad_backed && ln -s "$K/ad_admin" ad_link
mount --bind ad_backed ad_link
sleep 0.3
"$NODE" "$HERE/view.mts" "$SRC" "$K"
`;
const view = String.raw`const [src, base] = process.argv.slice(2);
const { linuxPaths } = await import(src + "/linux-process.ts");
const view = linuxPaths();
const out = { complete: view.complete, verdicts: {} };
for (const name of ["idle", "ck", "chain", "detached", "mv", "st", "bn", "ck3", "ow", "ck5", "h/b"])
  out.verdicts[name] = view.match(base + "/" + name + "/wt");
out.verdicts.adDirect = view.match(base + "/ad/wt", undefined, base + "/ad_admin");
out.verdicts.adSymlink = view.match(base + "/ad/wt", undefined, base + "/ad_link");
console.log(JSON.stringify(out));
`;
const beneath = String.raw`import ctypes, os, sys
libc = ctypes.CDLL(None, use_errno=True)
fd = libc.syscall(428, -100, sys.argv[1].encode(), 1 | os.O_CLOEXEC)
if fd < 0: sys.exit("open_tree " + os.strerror(ctypes.get_errno()))
if libc.syscall(429, fd, b"", -100, sys.argv[2].encode(), 0x4 | 0x200) != 0:
    sys.exit("move_mount " + os.strerror(ctypes.get_errno()))
`;
void test(
  "WL-checkout-process real moved, stacked and nested mounts",
  { skip: process.platform !== "linux" || process.getuid?.() !== 0 },
  (t) => {
    // capability: The Linux kernel must permit a private mount namespace with tmpfs and overlay.
    if (
      childProcess.spawnSync("unshare", ["-m", "--propagation", "private", "true"]).status !== 0
    ) {
      t.skip("Private mount namespace unavailable");
      return;
    }
    const here = realpathSync(mkdtempSync(join(tmpdir(), "mount-shapes-")));
    t.after(() => rmSync(here, { recursive: true, force: true }));
    const base = join(here, "k");
    mkdirSync(base);
    for (const [name, text] of [
      ["shapes.sh", shapes],
      ["view.mts", view],
      ["beneath.py", beneath],
    ] as const)
      writeFileSync(join(here, name), text);
    const python =
      childProcess.spawnSync("python3", ["-c", "import ctypes"]).status === 0 ? "python3" : "";
    const run = childProcess.spawnSync(
      "unshare",
      [
        "-m",
        "--propagation",
        "private",
        "bash",
        join(here, "shapes.sh"),
        base,
        import.meta.dirname,
        process.execPath,
        python,
        here,
      ],
      { encoding: "utf8", timeout: 60000 },
    );
    assert.equal(run.status, 0, run.stderr);
    const { complete, verdicts } = JSON.parse(run.stdout) as {
      complete: boolean;
      verdicts: Partial<Record<string, { active: boolean; nested?: string; uncertain?: string }>>;
    };
    const names = [
      "ck",
      "chain",
      "detached",
      "mv",
      "st",
      "ck3",
      "ow",
      "h/b",
      ...(python ? ["bn"] : []),
    ];
    for (const name of names) assert.equal(verdicts[name]?.active, true, name);
    assert.equal(verdicts.ck5?.uncertain, base + "/ck5/wt/cache");
    assert.equal(verdicts.adDirect?.nested, base + "/ad_admin");
    assert.equal(verdicts.adDirect.uncertain, base + "/ad_admin");
    assert.equal(verdicts.adSymlink?.nested, base + "/ad_admin");
    assert.equal(verdicts.adSymlink.uncertain, base + "/ad_admin");
    const idle = verdicts.idle;
    assert.ok(idle);
    assert.equal(idle.active, false);
    if (complete) assert.equal(idle.uncertain, undefined);
  },
);
