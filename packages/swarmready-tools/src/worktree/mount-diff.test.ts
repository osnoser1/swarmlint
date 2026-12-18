import assert from "node:assert/strict";
import { test } from "node:test";

import { diffMounts, mountReadOnly, parseMounts, resolveMountForPath } from "./mounts.ts";
import { missingSeam, platformSeams } from "./platform.ts";
import { createLinuxProcessMountProvider } from "./process-mount.ts";

const base = [
  "10 1 8:1 / / rw,relatime - ext4 /dev/sda1 rw,errors=remount-ro",
  "20 10 0:25 / /proc rw,nosuid,nodev,noexec - proc proc rw",
  "30 10 8:2 / /srv rw,relatime - ext4 /dev/sdb1 rw",
  "",
].join("\n");

const target = "/srv/work/wt";
const admin = "/srv/work/repo/.git/worktrees/wt";

void test("shared pre-git diff: unchanged baseline and unrelated non-stacking mount pass", () => {
  const before = parseMounts(base);
  const withNsfs = parseMounts(base + "91 10 0:4 / /run/docker/netns/abc rw - nsfs nsfs rw\n");
  const withTmpfs = parseMounts(base + "92 10 0:90 / /run/other-tmpfs rw - tmpfs tmpfs rw\n");
  assert.deepEqual(diffMounts(before, before, { target, admin }, "pre-git"), {
    status: "unchanged",
  });
  assert.deepEqual(diffMounts(before, withNsfs, { target, admin }, "pre-git"), {
    status: "unchanged",
  });
  assert.deepEqual(diffMounts(before, withTmpfs, { target, admin }, "pre-git"), {
    status: "unchanged",
  });
});

void test("shared pre-git diff: nested mount under target or admin returns nested-mount with escaped next (#581)", () => {
  const before = parseMounts(base);
  const nestedTarget = parseMounts(
    base + "95 30 0:99 / /srv/work/wt/sub\\012bad\\377 rw - tmpfs tmpfs rw\n",
  );
  const res1 = diffMounts(before, nestedTarget, { target, admin }, "pre-git");
  assert.equal(res1.status, "nested-mount");
  assert.ok(!res1.next.includes("\n"));
  assert.ok(!res1.next.includes("\uFFFD"));
  assert.ok(res1.next.includes("\\n") && res1.next.includes("\\377"));

  const nestedAdmin = parseMounts(
    base + "96 30 0:99 / /srv/work/repo/.git/worktrees/wt/sub rw - tmpfs tmpfs rw\n",
  );
  const res2 = diffMounts(before, nestedAdmin, { target, admin }, "pre-git");
  assert.equal(res2.status, "nested-mount");
  assert.ok(res2.next.includes(admin + "/sub"));
});

void test("F28: pre-git diff catches a bind mount placed directly onto target itself", () => {
  const before = parseMounts(base);
  const boundOnTarget = parseMounts(
    base + "97 30 8:2 /other /srv/work/wt rw,relatime - ext4 /dev/sdb1 rw\n",
  );
  const res = diffMounts(before, boundOnTarget, { target, admin }, "pre-git");
  assert.equal(res.status, "mount-changed");
});

void test("F30: pre-git diff ignores unrelated container overlay with disjoint layers, flags overlapping or opaque overlay and FUSE/NFS", () => {
  const before = parseMounts(base);
  // Unrelated container overlay on /var/lib/docker (device 8:1, disjoint from /srv on 8:2)
  const unrelatedOverlay = parseMounts(
    base +
      "100 10 0:110 / /var/lib/docker/overlay2/abc/merged rw - overlay overlay rw,lowerdir=/var/lib/docker/overlay2/l/A:/var/lib/docker/overlay2/l/B,upperdir=/var/lib/docker/overlay2/abc/diff,workdir=/var/lib/docker/overlay2/abc/work\n",
  );
  assert.deepEqual(diffMounts(before, unrelatedOverlay, { target, admin }, "pre-git"), {
    status: "unchanged",
  });

  // Overlay whose lowerdir overlaps target's ancestor (/srv/work)
  const overlappingOverlay = parseMounts(
    base +
      "101 10 0:111 / /mnt/ov rw - overlay overlay rw,lowerdir=/srv/work,upperdir=/var/tmp/u,workdir=/var/tmp/w\n",
  );
  assert.equal(
    diffMounts(before, overlappingOverlay, { target, admin }, "pre-git").status,
    "mount-changed",
  );

  // Opaque overlay with unresolvable/missing layer options fails closed (M3a)
  const opaqueOverlay = parseMounts(
    base + "102 10 0:112 / /mnt/ov2 rw - overlay overlay rw,index=off\n",
  );
  assert.equal(
    diffMounts(before, opaqueOverlay, { target, admin }, "pre-git").status,
    "mount-changed",
  );

  // Overlay with a non-absolute relative layer path fails closed (M3a)
  const relativeLayerOverlay = parseMounts(
    base + "102 10 0:112 / /mnt/ov-rel rw - overlay overlay rw,lowerdir=rel/layer\n",
  );
  assert.equal(
    diffMounts(before, relativeLayerOverlay, { target, admin }, "pre-git").status,
    "mount-changed",
  );

  // Different-device parent overlay: layer "/" sits on device 8:1 while target "/srv/work/wt"
  // is on device 8:2, so device-equality alone cannot catch it; lexical `under` must (M3b).
  const differentDeviceParentOverlay = parseMounts(
    base +
      "107 10 0:117 / /mnt/ov-parent rw - overlay overlay rw,lowerdir=/,upperdir=/var/tmp/u,workdir=/var/tmp/w\n",
  );
  assert.equal(
    diffMounts(before, differentDeviceParentOverlay, { target, admin }, "pre-git").status,
    "mount-changed",
  );

  // Bind-mounted same-device layer outside watched lexical path: `/mnt/bind-view` exposes
  // device 8:2 root `/work`, lexically disjoint from `/srv/work/wt`; only same-device `fsRoot`
  // overlap catches it (M3c).
  const withBindBase = parseMounts(
    base + "40 10 8:2 /work /mnt/bind-view rw,relatime - ext4 /dev/sdb1 rw\n",
  );
  const bindLayerOverlay = parseMounts(
    base +
      "40 10 8:2 /work /mnt/bind-view rw,relatime - ext4 /dev/sdb1 rw\n" +
      "108 10 0:118 / /mnt/ov-bind rw - overlay overlay rw,lowerdir=/mnt/bind-view,upperdir=/var/tmp/u,workdir=/var/tmp/w\n",
  );
  assert.equal(
    diffMounts(withBindBase, bindLayerOverlay, { target, admin }, "pre-git").status,
    "mount-changed",
  );

  // Non-overlay stacking/network/FUSE mounts still flag mount-changed
  for (const line of [
    "103 10 0:113 / /mnt/f rw - fuse.sshfs host:/ rw\n",
    "104 10 0:114 / /mnt/n rw - nfs4 server:/share rw\n",
    "105 10 0:115 / /mnt/c rw - cifs //srv/share rw\n",
    "106 10 0:116 / /mnt/e rw - ecryptfs /src rw\n",
  ]) {
    assert.equal(
      diffMounts(before, parseMounts(base + line), { target, admin }, "pre-git").status,
      "mount-changed",
      line,
    );
  }
});

void test("B14 post-git diff: drops global stacking/network/FUSE clause while catching target/admin, parent, and same-device overlap", () => {
  const before = parseMounts(base);
  // Foreign overlay, nsfs, or FUSE elsewhere during Step 7 -> unchanged (B14)
  const withForeign = parseMounts(
    base +
      "200 10 0:120 / /var/lib/docker/overlay2/x/merged rw - overlay overlay rw,index=off\n" +
      "201 10 0:4 / /run/docker/netns/x rw - nsfs nsfs rw\n" +
      "202 10 0:121 / /mnt/other-fuse rw - fuse.sshfs host:/ rw\n",
  );
  assert.deepEqual(diffMounts(before, withForeign, { target, admin }, "post-git"), {
    status: "unchanged",
  });

  // New mount AT target or UNDER target or UNDER admin -> flagged
  const atTarget = parseMounts(base + "203 30 0:99 / /srv/work/wt rw - tmpfs tmpfs rw\n");
  assert.equal(diffMounts(before, atTarget, { target, admin }, "post-git").status, "mount-changed");

  const underTarget = parseMounts(base + "204 30 0:99 / /srv/work/wt/sub rw - tmpfs tmpfs rw\n");
  assert.equal(
    diffMounts(before, underTarget, { target, admin }, "post-git").status,
    "nested-mount",
  );

  // Parent directory mount changed (e.g. /srv remounted ro or new mount id)
  const parentChanged = parseMounts(
    [
      "10 1 8:1 / / rw,relatime - ext4 /dev/sda1 rw,errors=remount-ro",
      "20 10 0:25 / /proc rw,nosuid,nodev,noexec - proc proc rw",
      "30 10 8:2 / /srv ro,relatime - ext4 /dev/sdb1 rw",
      "",
    ].join("\n"),
  );
  assert.equal(
    diffMounts(before, parentChanged, { target, admin }, "post-git").status,
    "mount-changed",
  );

  // Same-device overlapping mount
  const sameDevOverlap = parseMounts(
    base + "205 10 8:2 /work/wt /mnt/alias rw - ext4 /dev/sdb1 rw\n",
  );
  assert.equal(
    diffMounts(before, sameDevOverlap, { target, admin }, "post-git").status,
    "mount-changed",
  );
});

void test("F15: mountReadOnly detects ro in either per-mount flags or superblock options", () => {
  const rwTable = parseMounts(base);
  assert.equal(mountReadOnly(rwTable, target), false);
  assert.equal(resolveMountForPath(rwTable, target)?.point, "/srv");

  const roPerMount = parseMounts(
    [
      "10 1 8:1 / / rw,relatime - ext4 /dev/sda1 rw",
      "30 10 8:2 / /srv ro,relatime - ext4 /dev/sdb1 rw",
      "",
    ].join("\n"),
  );
  assert.equal(mountReadOnly(roPerMount, target), true);

  const roSuperblock = parseMounts(
    [
      "10 1 8:1 / / rw,relatime - ext4 /dev/sda1 rw",
      "30 10 8:2 / /srv rw,relatime - ext4 /dev/sdb1 ro,errors=remount-ro",
      "",
    ].join("\n"),
  );
  assert.equal(mountReadOnly(roSuperblock, target), true);
});

void test("LinuxProcessMountProvider wires into platformSeams('linux') while keeping deletion unreachable", () => {
  const seams = platformSeams("linux");
  assert.equal(seams.processMount.supported, true);
  assert.equal(missingSeam(seams), undefined);

  const provider = createLinuxProcessMountProvider({
    readMountinfo: () => base,
  });
  const snap = provider.readMountSnapshot();
  assert.equal(snap.length, 3);
  assert.equal(provider.checkNestedMounts(snap, target, admin), undefined);
  assert.equal(provider.diffMountSnapshot(snap, snap, [target, admin]), "unchanged");
});

void test("r1 #640 item 5: kills surviving F30 and F28 diffMounts mutants", () => {
  const before = parseMounts(base);

  // 1. F30 m.opaque independently (opaque: true with non-empty unrelated layers)
  const syntheticOpaque = [
    ...before,
    {
      id: "301",
      parent: "10",
      device: "0:130",
      root: "/",
      point: "/mnt/ov-opaque",
      type: "overlay",
      source: "overlay",
      flags: "rw",
      sbOptions: "rw",
      readOnly: false,
      stacked: true,
      layers: [{ key: "lowerdir", path: "/var/unrelated" }],
      opaque: true,
    },
  ];
  assert.equal(
    diffMounts(before, syntheticOpaque, { target, admin }, "pre-git").status,
    "mount-changed",
  );

  // 2. F30 m.layers.length === 0 independently (opaque: false with empty layers)
  const syntheticEmptyLayers = [
    ...before,
    {
      id: "302",
      parent: "10",
      device: "0:131",
      root: "/",
      point: "/mnt/ov-empty",
      type: "overlay",
      source: "overlay",
      flags: "rw",
      sbOptions: "rw",
      readOnly: false,
      stacked: true,
      layers: [],
      opaque: false,
    },
  ];
  assert.equal(
    diffMounts(before, syntheticEmptyLayers, { target, admin }, "pre-git").status,
    "mount-changed",
  );

  // 3. F30 lexical null (absolute layer path containing `..` or `.`)
  const dotDotLayer = parseMounts(
    base +
      "303 10 0:132 / /mnt/ov-dotdot rw - overlay overlay rw,lowerdir=/var/tmp/../other,upperdir=/var/tmp/u,workdir=/var/tmp/w\n",
  );
  assert.equal(
    diffMounts(before, dotDotLayer, { target, admin }, "pre-git").status,
    "mount-changed",
  );

  // 4a. F30 unresolvable layer mount (layerMount === undefined when table has no `/`)
  const noRootBase = parseMounts("30 1 8:2 / /srv rw,relatime - ext4 /dev/sdb1 rw\n");
  const outsideTableOverlay = parseMounts(
    "30 1 8:2 / /srv rw,relatime - ext4 /dev/sdb1 rw\n" +
      "304 30 0:133 / /mnt/ov-out rw - overlay overlay rw,lowerdir=/var/other\n",
  );
  assert.equal(
    diffMounts(noRootBase, outsideTableOverlay, { target, admin }, "pre-git").status,
    "mount-changed",
  );

  // 4b. F30 layerMount with non-absolute root (!layerMount.root.startsWith("/"))
  const relRootBase = parseMounts(
    base + "41 10 8:9 relative /var rw,relatime - ext4 /dev/sdc1 rw\n",
  );
  const relRootOverlay = parseMounts(
    base +
      "41 10 8:9 relative /var rw,relatime - ext4 /dev/sdc1 rw\n" +
      "305 10 0:134 / /mnt/ov-relroot rw - overlay overlay rw,lowerdir=/var/other\n",
  );
  assert.equal(
    diffMounts(relRootBase, relRootOverlay, { target, admin }, "pre-git").status,
    "mount-changed",
  );

  // 5. F30 fsRoot-2: under(layerFsRoot, watched.fsRoot) where bind mount exposes a subtree of target
  const bindSubBase = parseMounts(
    base + "42 10 8:2 /work/wt/sub /mnt/bind-sub rw,relatime - ext4 /dev/sdb1 rw\n",
  );
  const bindSubOverlay = parseMounts(
    base +
      "42 10 8:2 /work/wt/sub /mnt/bind-sub rw,relatime - ext4 /dev/sdb1 rw\n" +
      "306 10 0:135 / /mnt/ov-sub rw - overlay overlay rw,lowerdir=/mnt/bind-sub,upperdir=/var/tmp/u,workdir=/var/tmp/w\n",
  );
  assert.equal(
    diffMounts(bindSubBase, bindSubOverlay, { target, admin }, "pre-git").status,
    "mount-changed",
  );

  // 6. F30 device equality (dev-eq): different-device mount with matching fsRoot `/work` stays unchanged
  const otherDiskBase = parseMounts(
    base + "43 10 8:9 /work /mnt/other-disk rw,relatime - ext4 /dev/sdc1 rw\n",
  );
  const otherDiskOverlay = parseMounts(
    base +
      "43 10 8:9 /work /mnt/other-disk rw,relatime - ext4 /dev/sdc1 rw\n" +
      "307 10 0:136 / /mnt/ov-other rw - overlay overlay rw,lowerdir=/mnt/other-disk,upperdir=/var/tmp/u,workdir=/var/tmp/w\n",
  );
  assert.deepEqual(diffMounts(otherDiskBase, otherDiskOverlay, { target, admin }, "pre-git"), {
    status: "unchanged",
  });

  // 7. F28 direct target mount source change (same mountIdentity, different fullMountSignature)
  const directTargetBefore = parseMounts(
    base + "97 30 8:2 /other /srv/work/wt rw,relatime - ext4 /dev/sdb1 rw\n",
  );
  const directTargetSourceChanged = parseMounts(
    base + "97 30 8:2 /other /srv/work/wt rw,relatime - ext4 /dev/sdb2 rw\n",
  );
  assert.equal(
    diffMounts(directTargetBefore, directTargetSourceChanged, { target, admin }, "pre-git").status,
    "mount-changed",
  );

  // 8. F28 ancestor identity: ancestor `/` above `/srv` (different device 8:1) remounted ro
  const rootRemounted = parseMounts(
    [
      "10 1 8:1 / / ro,relatime - ext4 /dev/sda1 rw,errors=remount-ro",
      "20 10 0:25 / /proc rw,nosuid,nodev,noexec - proc proc rw",
      "30 10 8:2 / /srv rw,relatime - ext4 /dev/sdb1 rw",
      "",
    ].join("\n"),
  );
  assert.equal(
    diffMounts(before, rootRemounted, { target, admin }, "pre-git").status,
    "mount-changed",
  );
  assert.equal(
    diffMounts(before, rootRemounted, { target, admin }, "post-git").status,
    "mount-changed",
  );
});
