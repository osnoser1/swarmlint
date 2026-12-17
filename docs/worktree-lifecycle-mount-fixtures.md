# Worktree mount re-exposure fixture inputs

These synthetic inputs expand the [mount re-exposure matrix](worktree-lifecycle-cases.md#wl-mount-reexposure-fixtures). For `lines` or `inspector`, concatenate `base` entries selected by `base_indices` in order with `append`. Other tables are complete. Stub filesystem state and process references as recorded; `Retire` means only this gate passes. Each fixture has an independent temporary process and mount source.

```json
{
  "base": [
    "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw,size=25758236k,nr_inodes=819200,mode=755,inode64",
    "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw,commit=60",
    "27 43 0:7 / /dev rw,nosuid shared:2 - devtmpfs devtmpfs rw,size=4096k,nr_inodes=16059553,mode=755,inode64",
    "44 27 0:28 / /dev/pts rw,nosuid,noexec,relatime shared:4 - devpts devpts rw,gid=5,mode=600,ptmxmode=000",
    "45 43 0:26 / /sys rw,nosuid,nodev,noexec,relatime shared:5 - sysfs sysfs rw",
    "47 45 0:30 / /sys/fs/cgroup rw,nosuid,nodev,noexec,relatime shared:7 - cgroup2 cgroup2 rw,nsdelegate,memory_recursiveprot,memory_hugetlb_accounting",
    "52 43 0:25 / /proc rw,nosuid,nodev,noexec,relatime shared:12 - proc proc rw",
    "28 52 0:24 / /proc/sys/fs/binfmt_misc rw,relatime shared:14 - autofs systemd-1 rw,fd=41,pgrp=1,timeout=0,minproto=5,maxproto=5,direct,pipe_ino=28050",
    "37 45 0:36 / /sys/fs/fuse/connections rw,nosuid,nodev,noexec,relatime shared:20 - fusectl fusectl rw",
    "54 43 259:1 / /boot/efi rw,relatime shared:123 - vfat /dev/nvme0n1p1 rw,fmask=0022,dmask=0022,codepage=437,iocharset=iso8859-1,shortname=mixed,errors=remount-ro",
    "58 43 7:0 / /snap/bare/5 ro,nodev,relatime shared:127 - squashfs /dev/loop0 ro,errors=continue,threads=single",
    "383 34 0:29 /snapd/ns /run/snapd/ns rw,nosuid,nodev - tmpfs tmpfs rw,size=25758236k,nr_inodes=819200,mode=755,inode64",
    "8114 34 0:5 net:[4026531833] /run/docker/netns/default rw shared:2464 - nsfs nsfs rw"
  ],
  "fixtures": [
    {
      "id": "A01",
      "group": "c",
      "desc": "no entry's mountpoint is a prefix of the checkout (no '/' entry: chroot or partial mountinfo)",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": []
      }
    },
    {
      "id": "A02",
      "group": "c",
      "desc": "component prefix: /work/w on another device beside /work/wt; subdir alias of /work's device",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "70 43 0:44 /@work /work rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2",
          "71 70 8:33 / /work/w rw,relatime shared:1 - ext4 /dev/sdb1 rw",
          "90 43 0:44 /@work/wt/packages /srv/view rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2"
        ]
      }
    },
    {
      "id": "A03",
      "group": "c",
      "desc": "ordinary stack at /work: ext4 covered, btrfs on top (later, parent = covered)",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "70 43 8:33 / /work rw,relatime shared:1 - ext4 /dev/sdb1 rw",
          "74 70 0:44 /@work /work rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2",
          "90 43 0:44 /@work/wt/packages /srv/view rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2"
        ]
      }
    },
    {
      "id": "A04",
      "group": "c",
      "desc": "stack built by mount --move or MOVE_MOUNT_BENEATH: top listed BEFORE the covered entry (verified on 7.0)",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "69 70 0:44 /@work /work rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2",
          "70 43 8:33 / /work rw,relatime shared:1 - ext4 /dev/sdb1 rw",
          "90 43 0:44 /@work/wt/packages /srv/view rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2"
        ]
      }
    },
    {
      "id": "A05",
      "group": "c",
      "desc": "two entries at /work with the same parent: top of stack cannot be identified",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "69 43 0:44 /@work /work rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2",
          "70 43 8:33 / /work rw,relatime shared:1 - ext4 /dev/sdb1 rw"
        ]
      }
    },
    {
      "id": "A06",
      "group": "c",
      "desc": "octal-escaped mountpoint of the checkout mount (checkout /work/my data/wt)",
      "checkout": "/work/my data/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "70 43 0:44 /@data /work/my\\040data rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2",
          "90 43 0:44 /@data/wt/packages /srv/view rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2"
        ]
      }
    },
    {
      "id": "A07",
      "group": "c",
      "desc": "checkout mount root is not '/': in-device path /@home/u/wt; alias of a subdirectory",
      "checkout": "/work/users/u/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "60 43 0:44 /@home /work/users rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2",
          "90 43 0:44 /@home/u/wt/src /srv/u rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2"
        ]
      }
    },
    {
      "id": "A08",
      "group": "c",
      "desc": "checkout mountpoint equals the checkout (bind from a data disk); alias of a subdirectory of the source",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "70 43 8:17 /wt-src /work/wt rw,relatime shared:1 - ext4 /dev/sdc1 rw",
          "71 43 8:17 /wt-src/packages /srv/pk rw,relatime shared:1 - ext4 /dev/sdc1 rw"
        ]
      }
    },
    {
      "id": "A09",
      "group": "c",
      "desc": "inconsistent input: nsfs entry at an ancestor directory (impossible: nsfs binds only onto files)",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": ["9001 43 0:5 net:[4026532282] /work rw shared:3 - nsfs nsfs rw"]
      }
    },
    {
      "id": "B01",
      "group": "b",
      "desc": "bind of the checkout itself",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": ["90 43 259:2 /work/wt /srv/view rw,relatime shared:1 - ext4 /dev/nvme0n1p2 rw"]
      }
    },
    {
      "id": "B02",
      "group": "b",
      "desc": "bind of an ancestor",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": ["90 43 259:2 /work /srv/view rw,relatime shared:1 - ext4 /dev/nvme0n1p2 rw"]
      }
    },
    {
      "id": "B03",
      "group": "b",
      "desc": "same-namespace subdirectory bind (analogue of -v $PWD/packages/web:/app)",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "90 43 259:2 /work/wt/packages/web /app rw,relatime shared:1 - ext4 /dev/nvme0n1p2 rw"
        ]
      }
    },
    {
      "id": "B04",
      "group": "b",
      "desc": "sibling binds /work/wt2 and /work/w (string prefixes)",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Retire",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "90 43 259:2 /work/wt2 /srv/a rw,relatime shared:1 - ext4 /dev/nvme0n1p2 rw",
          "91 43 259:2 /work/w /srv/b rw,relatime shared:1 - ext4 /dev/nvme0n1p2 rw"
        ]
      }
    },
    {
      "id": "B05",
      "group": "b",
      "desc": "btrfs top-level (root '/') at /mnt/top; st_dev of the checkout is 0:97",
      "checkout": "/work/users/u/wt",
      "fs": null,
      "st_dev": "0:97",
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "43 1 0:44 /@ / rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2",
          "60 43 0:44 /@home /work/users rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2",
          "61 43 0:44 / /mnt/top rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2"
        ]
      }
    },
    {
      "id": "B06",
      "group": "b",
      "desc": "second mount of the subvolume that contains the checkout (root /@home at /mnt/h)",
      "checkout": "/work/users/u/wt",
      "fs": null,
      "st_dev": "0:97",
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "43 1 0:44 /@ / rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2",
          "60 43 0:44 /@home /work/users rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2",
          "61 43 0:44 /@home /mnt/h rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2"
        ]
      }
    },
    {
      "id": "B07",
      "group": "b",
      "desc": "Ubuntu layout (/@, /@home) plus a sibling snapshot subvolume mounted",
      "checkout": "/work/users/u/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Retire",
      "decision": null,
      "lines": {
        "base_indices": [0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "43 1 0:44 /@ / rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2",
          "60 43 0:44 /@home /work/users rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2",
          "61 43 0:44 /@snapshots/1 /mnt/snap rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2"
        ]
      }
    },
    {
      "id": "B08",
      "group": "b",
      "desc": "Fedora layout: / root /root, /work/users root /work/users (in-device path equals canonical path)",
      "checkout": "/work/users/u/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Retire",
      "decision": null,
      "lines": {
        "base_indices": [0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "43 1 0:44 /root / rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2",
          "60 43 0:44 /work/users /work/users rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2"
        ]
      }
    },
    {
      "id": "B09",
      "group": "b",
      "desc": "checkout mount is a bind whose origin is mounted (/data root / and /work root /work on 8:17)",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "60 43 8:17 / /data rw,relatime shared:1 - ext4 /dev/sdc1 rw",
          "70 43 8:17 /work /work rw,relatime shared:1 - ext4 /dev/sdc1 rw"
        ]
      }
    },
    {
      "id": "B10a",
      "group": "b",
      "desc": "two same-device entries, overlapping one second",
      "checkout": "/work/users/u/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "43 1 0:44 /@ / rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2",
          "60 43 0:44 /@home /work/users rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2",
          "61 43 0:44 /@other /mnt/a rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2",
          "62 43 0:44 /@home/u /mnt/b rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2"
        ]
      }
    },
    {
      "id": "B10b",
      "group": "b",
      "desc": "two same-device entries, overlapping one first",
      "checkout": "/work/users/u/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "43 1 0:44 /@ / rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2",
          "60 43 0:44 /@home /work/users rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2",
          "62 43 0:44 /@home/u /mnt/b rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2",
          "61 43 0:44 /@other /mnt/a rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2"
        ]
      }
    },
    {
      "id": "B11",
      "group": "b",
      "desc": "covered same-device entry at the checkout mountpoint (top-level '/' under /@home at /work/users)",
      "checkout": "/work/users/u/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "43 1 0:44 /@ / rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2",
          "59 43 0:44 / /work/users rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2",
          "60 59 0:44 /@home /work/users rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2"
        ]
      }
    },
    {
      "id": "B12",
      "group": "b",
      "desc": "idmapped bind of the checkout (field 6 carries idmapped; verified on 7.0)",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "90 43 259:2 /work/wt /srv/idm rw,relatime,idmapped shared:1 - ext4 /dev/nvme0n1p2 rw"
        ]
      }
    },
    {
      "id": "B13a",
      "group": "b",
      "desc": "same-device root /work/old//deleted (bind of a removed directory; verified on 7.0)",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Retire",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "6806 43 259:2 /work/old//deleted /srv/old rw,relatime shared:1 - ext4 /dev/nvme0n1p2 rw"
        ]
      }
    },
    {
      "id": "B13b",
      "group": "b",
      "desc": "same-device root inside the checkout with //deleted suffix",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "6806 43 259:2 /work/wt/tmp//deleted /srv/old rw,relatime shared:1 - ext4 /dev/nvme0n1p2 rw"
        ]
      }
    },
    {
      "id": "C01",
      "group": "a",
      "desc": "plain /work/users on its own disk, realistic noise (tmpfs, proc, sysfs, cgroup2, autofs, squashfs, nsfs, vfat)",
      "checkout": "/work/users/u/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Retire",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": ["60 43 8:17 / /work/users rw,relatime shared:1 - ext4 /dev/sdc1 rw"]
      }
    },
    {
      "id": "C02",
      "group": "a",
      "desc": "btrfs / (root /@) over an ancestor; checkout on its own ext4 /work",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Retire",
      "decision": null,
      "lines": {
        "base_indices": [0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "43 1 0:44 /@ / rw,relatime shared:1 - btrfs /dev/nvme1n1p2 rw,ssd,space_cache=v2",
          "70 43 8:17 / /work rw,relatime shared:1 - ext4 /dev/sdc1 rw"
        ]
      }
    },
    {
      "id": "C03",
      "group": "a",
      "desc": "baseline: checkout on / with unrelated nsfs, same-device tmpfs bind elsewhere",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Retire",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": []
      }
    },
    {
      "id": "C04",
      "group": "nested",
      "desc": "tmpfs mounted inside the checkout",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": ["90 43 0:90 / /work/wt/node_modules rw,relatime shared:1 - tmpfs tmpfs rw"]
      }
    },
    {
      "id": "C05",
      "group": "nested",
      "desc": "bind of an outside directory into the checkout (same device, root does not overlap)",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "90 43 259:2 /data/cache /work/wt/cache rw,relatime shared:1 - ext4 /dev/nvme0n1p2 rw"
        ]
      }
    },
    {
      "id": "C06",
      "group": "nested",
      "desc": "nsfs bound onto a file inside the checkout",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": ["9001 43 0:5 net:[4026532282] /work/wt/netns rw shared:3 - nsfs nsfs rw"]
      }
    },
    {
      "id": "C07a",
      "group": "parse",
      "desc": "unrelated line without the '-' separator",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": ["99 43 0:91 / /srv/x rw,relatime shared:1 tmpfs tmpfs rw"]
      }
    },
    {
      "id": "C07b",
      "group": "parse",
      "desc": "unrelated line with fewer than 10 fields",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": ["99 43 0:91 / /srv/x rw - tmpfs"]
      }
    },
    {
      "id": "C07c",
      "group": "parse",
      "desc": "unrelated line with non-numeric major:minor",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": ["99 43 x:91 / /srv/x rw shared:1 - tmpfs tmpfs rw"]
      }
    },
    {
      "id": "C07d",
      "group": "parse",
      "desc": "unrelated line with an invalid escape",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": ["99 43 0:91 / /srv/x\\9 rw shared:1 - tmpfs tmpfs rw"]
      }
    },
    {
      "id": "C08",
      "group": "a",
      "desc": "defensive: non-nsfs entry whose root is not a path (synthetic; memfd/pipe/socket binds are refused, kernel_probe2.out)",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": ["9002 43 0:99 anon:[7] /srv/anon rw shared:1 - anonfs none rw"]
      }
    },
    {
      "id": "D01",
      "group": "d",
      "desc": "overlay lowerdir = checkout",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "95 43 0:150 / /mnt/ov rw,relatime shared:1 - overlay overlay rw,lowerdir=/work/wt,upperdir=/srv/up,workdir=/srv/wk,uuid=on,nouserxattr"
        ]
      }
    },
    {
      "id": "D02",
      "group": "d",
      "desc": "overlay lowerdir = ancestor",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "95 43 0:150 / /mnt/ov rw,relatime shared:1 - overlay overlay rw,lowerdir=/work,upperdir=/srv/up,workdir=/srv/wk,uuid=on,nouserxattr"
        ]
      }
    },
    {
      "id": "D03",
      "group": "d",
      "desc": "overlay lowerdir = descendant",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "95 43 0:150 / /mnt/ov rw,relatime shared:1 - overlay overlay rw,lowerdir=/work/wt/packages,upperdir=/srv/up,workdir=/srv/wk,uuid=on,nouserxattr"
        ]
      }
    },
    {
      "id": "D04",
      "group": "d",
      "desc": "overlay, second of three layers overlaps",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "95 43 0:150 / /mnt/ov rw,relatime shared:1 - overlay overlay rw,lowerdir=/srv/l1:/work/wt:/srv/l3,upperdir=/srv/up,workdir=/srv/wk,uuid=on,nouserxattr"
        ]
      }
    },
    {
      "id": "D05a",
      "group": "d",
      "desc": "overlay legacy layers with escaped ':' ',' and space, none overlapping (verified display)",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Retire",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "95 43 0:150 / /mnt/ov rw,relatime shared:1 - overlay overlay rw,lowerdir=/srv/l\\134:1:/srv/l\\134\\0542:/srv/l\\0403,upperdir=/srv/up,workdir=/srv/wk,uuid=on,nouserxattr"
        ]
      }
    },
    {
      "id": "D05b",
      "group": "d",
      "desc": "checkout path contains ':'; legacy lowerdir escapes it",
      "checkout": "/work/a:b/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "95 43 0:150 / /mnt/ov rw,relatime shared:1 - overlay overlay rw,lowerdir=/work/a\\134:b/wt,upperdir=/srv/up,workdir=/srv/wk,uuid=on,nouserxattr"
        ]
      }
    },
    {
      "id": "D05c",
      "group": "d",
      "desc": "checkout path contains ','; legacy lowerdir escapes it",
      "checkout": "/work/a,b/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "95 43 0:150 / /mnt/ov rw,relatime shared:1 - overlay overlay rw,lowerdir=/work/a\\134\\054b/wt,upperdir=/srv/up,workdir=/srv/wk,uuid=on,nouserxattr"
        ]
      }
    },
    {
      "id": "D05d",
      "group": "d",
      "desc": "checkout path contains ':'; lowerdir+ does not escape it (verified)",
      "checkout": "/work/a:b/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "95 43 0:150 / /mnt/ov rw,relatime - overlay none rw,lowerdir+=/work/a:b/wt,upperdir=/srv/up,workdir=/srv/wk,uuid=on,nouserxattr"
        ]
      }
    },
    {
      "id": "D06a",
      "group": "d",
      "desc": "overlay upperdir inside the checkout",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "95 43 0:150 / /mnt/ov rw,relatime shared:1 - overlay overlay rw,lowerdir=/srv/l1,upperdir=/work/wt/.ov/up,workdir=/srv/wk"
        ]
      }
    },
    {
      "id": "D06b",
      "group": "d",
      "desc": "overlay workdir inside the checkout",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "95 43 0:150 / /mnt/ov rw,relatime shared:1 - overlay overlay rw,lowerdir=/srv/l1,upperdir=/srv/up,workdir=/work/wt/.ov/wk"
        ]
      }
    },
    {
      "id": "D07a",
      "group": "d",
      "desc": "new mount API: second lowerdir+ overlaps (no optional fields, source none)",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "95 43 0:150 / /mnt/ov rw,relatime - overlay none rw,lowerdir+=/srv/l1,lowerdir+=/work/wt,datadir+=/srv/d,upperdir=/srv/up,workdir=/srv/wk,uuid=on,nouserxattr"
        ]
      }
    },
    {
      "id": "D07b",
      "group": "d",
      "desc": "new mount API: datadir+ overlaps",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "95 43 0:150 / /mnt/ov rw,relatime - overlay none rw,lowerdir+=/srv/l1,datadir+=/work/wt,upperdir=/srv/up,workdir=/srv/wk,uuid=on,nouserxattr"
        ]
      }
    },
    {
      "id": "D07c",
      "group": "d",
      "desc": "new mount API: nothing overlaps",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Retire",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "95 43 0:150 / /mnt/ov rw,relatime - overlay none rw,lowerdir+=/srv/l1,datadir+=/srv/d,upperdir=/srv/up,workdir=/srv/wk,uuid=on,nouserxattr"
        ]
      }
    },
    {
      "id": "D08",
      "group": "d",
      "desc": "legacy data-only layer after '::' overlaps (verified display)",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "95 43 0:150 / /mnt/ov rw,relatime shared:1 - overlay overlay ro,lowerdir=/srv/l1::/work/wt,redirect_dir=on,metacopy=on,nouserxattr"
        ]
      }
    },
    {
      "id": "D09",
      "group": "d",
      "desc": "layer is a symlink to the checkout (kernel shows the symlink path verbatim)",
      "checkout": "/work/wt",
      "fs": {
        "symlinks": {
          "/srv/lnk": "/work/wt"
        },
        "missing": [],
        "eacces": []
      },
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "95 43 0:150 / /mnt/ov rw,relatime shared:1 - overlay overlay rw,lowerdir=/srv/lnk,upperdir=/srv/up,workdir=/srv/wk,uuid=on,nouserxattr"
        ]
      }
    },
    {
      "id": "D10",
      "group": "d",
      "desc": "relative layers (docker overlay2 long-option fallback; verified verbatim)",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "95 43 0:150 / /var/lib/docker/overlay2/7f3/merged rw,relatime shared:1 - overlay overlay rw,lowerdir=l/ABC:l/DEF,upperdir=7f3/diff,workdir=7f3/work,nouserxattr"
        ]
      }
    },
    {
      "id": "D10b",
      "group": "d",
      "desc": "relative layers in the form design-423 reproduced: lowerdir=topic,upperdir=../ov/u",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "95 43 0:150 / /mnt/ov rw,relatime shared:1 - overlay overlay rw,lowerdir=topic,upperdir=../ov/u,workdir=../ov/w,uuid=on,nouserxattr"
        ]
      }
    },
    {
      "id": "D11",
      "group": "d",
      "desc": "stale layer string: the layer directory was moved (git worktree move) after mounting",
      "checkout": "/work/wt",
      "fs": {
        "symlinks": {},
        "missing": ["/work/old-wt"],
        "eacces": []
      },
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "95 43 0:150 / /mnt/ov rw,relatime shared:1 - overlay overlay rw,lowerdir=/work/old-wt,upperdir=/srv/up,workdir=/srv/wk,uuid=on,nouserxattr"
        ]
      }
    },
    {
      "id": "D12a",
      "group": "d",
      "desc": "real containerd overlay from the host, layers under a 0700 root directory (EACCES)",
      "checkout": "/work/wt",
      "fs": {
        "symlinks": {},
        "missing": [],
        "eacces": ["/var/lib/containerd"]
      },
      "st_dev": null,
      "expected": "Retire",
      "decision": "F-2: Retire with lexical fallback, Keep with strict policy",
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "6435 43 0:116 / /var/lib/docker/rootfs/overlayfs/5e60495f rw,relatime shared:1760 - overlay overlay rw,lowerdir=/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/snapshots/26845/fs:/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/snapshots/24097/fs,upperdir=/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/snapshots/26846/fs,workdir=/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/snapshots/26846/work,nouserxattr"
        ]
      }
    },
    {
      "id": "D12b",
      "group": "d",
      "desc": "layer under an unsearchable directory that lexically lies inside the checkout",
      "checkout": "/work/wt",
      "fs": {
        "symlinks": {},
        "missing": [],
        "eacces": ["/work/wt/.private"]
      },
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "95 43 0:150 / /mnt/ov rw,relatime shared:1 - overlay overlay rw,lowerdir=/work/wt/.private/l,upperdir=/srv/up,workdir=/srv/wk,uuid=on,nouserxattr"
        ]
      }
    },
    {
      "id": "D13",
      "group": "d",
      "desc": "overlay mounted at the checkout path (checkout mount is overlay; verified display)",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "6804 43 0:153 / /work/wt rw,relatime shared:1 - overlay overlay rw,lowerdir=/srv/base,upperdir=/srv/up,workdir=/srv/wk,uuid=on,nouserxattr"
        ]
      }
    },
    {
      "id": "D14a",
      "group": "d",
      "desc": "bindfs (allow_other) of an ancestor",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "96 43 0:160 / /srv/pub rw,relatime shared:1 - fuse.bindfs /work rw,user_id=0,group_id=0,default_permissions,allow_other"
        ]
      }
    },
    {
      "id": "D14b",
      "group": "d",
      "desc": "bindfs (allow_other) of an unrelated directory",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Retire",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "96 43 0:160 / /srv/pub rw,relatime shared:1 - fuse.bindfs /srv/other rw,user_id=0,group_id=0,default_permissions,allow_other"
        ]
      }
    },
    {
      "id": "D14c",
      "group": "d",
      "desc": "bindfs (allow_other) whose source is a symlink to the checkout",
      "checkout": "/work/wt",
      "fs": {
        "symlinks": {
          "/srv/lnk": "/work/wt"
        },
        "missing": [],
        "eacces": []
      },
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "96 43 0:160 / /srv/pub rw,relatime shared:1 - fuse.bindfs /srv/lnk rw,user_id=0,group_id=0,default_permissions,allow_other"
        ]
      }
    },
    {
      "id": "D15",
      "group": "d",
      "desc": "rootful fuse-overlayfs: source is the literal 'fuse-overlayfs', layers not in mountinfo",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "96 43 0:161 / /var/lib/containers/storage/overlay/9a/merged rw,relatime shared:1 - fuse.fuse-overlayfs fuse-overlayfs rw,user_id=0,group_id=0,default_permissions,allow_other"
        ]
      }
    },
    {
      "id": "D16",
      "group": "d",
      "desc": "sshfs to localhost with allow_other (non-path source)",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "96 43 0:162 / /mnt/s rw,relatime shared:1 - fuse.sshfs root@localhost:/work rw,user_id=0,group_id=0,default_permissions,allow_other"
        ]
      }
    },
    {
      "id": "D17",
      "group": "d",
      "desc": "real desktop FUSE mounts without allow_other (portal, gvfsd-fuse; owner's and another user's)",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Retire",
      "decision": "F-5: proceed for FUSE without allow_other",
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "773 33 0:80 / /run/user/1000/doc rw,nosuid,nodev,relatime shared:1403 - fuse.portal portal rw,user_id=1000,group_id=1000",
          "4208 33 0:89 / /run/user/1000/gvfs rw,nosuid,nodev,relatime shared:1423 - fuse.gvfsd-fuse gvfsd-fuse rw,user_id=1000,group_id=1000",
          "366 340 0:69 / /run/user/1001/doc rw,nosuid,nodev,relatime shared:1369 - fuse.portal portal rw,user_id=1001,group_id=1001"
        ]
      }
    },
    {
      "id": "D18",
      "group": "d",
      "desc": "checkout mount is a bindfs view (owner's, no allow_other) of /srv/real/wt",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "70 43 0:163 / /work/wt rw,relatime shared:1 - fuse.bindfs /srv/real/wt rw,user_id=1001,group_id=1001,default_permissions"
        ]
      }
    },
    {
      "id": "D19",
      "group": "d",
      "desc": "overlay without any lower layer option",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "95 43 0:150 / /mnt/ov rw,relatime shared:1 - overlay overlay rw,upperdir=/srv/up,workdir=/srv/wk"
        ]
      }
    },
    {
      "id": "D20",
      "group": "d",
      "desc": "overlay exposing the checkout with two optional fields (fixed-index parsers misread field 9)",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "95 43 0:150 / /mnt/ov rw,relatime shared:7 master:1 - overlay overlay rw,lowerdir=/work/wt,upperdir=/srv/up,workdir=/srv/wk,uuid=on,nouserxattr"
        ]
      }
    },
    {
      "id": "N01",
      "group": "nfs",
      "desc": "checkout on nfs4 /work/users; same superblock (major:minor) at /app (a subdirectory bind prints root '/')",
      "checkout": "/work/users/u/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "60 43 0:55 / /work/users rw,relatime shared:1 - nfs4 fs1:/export/work/users rw,vers=4.2,rsize=1048576,wsize=1048576,namlen=255,hard,proto=tcp,timeo=600,retrans=2,sec=sys,clientaddr=192.0.2.5,local_lock=none,addr=192.0.2.2",
          "61 43 0:55 / /app rw,relatime shared:1 - nfs4 fs1:/export/work/users rw,vers=4.2,rsize=1048576,wsize=1048576,namlen=255,hard,proto=tcp,timeo=600,retrans=2,sec=sys,clientaddr=192.0.2.5,local_lock=none,addr=192.0.2.2"
        ]
      }
    },
    {
      "id": "N02",
      "group": "nfs",
      "desc": "same server:export with another major:minor (separate superblock, e.g. nosharecache)",
      "checkout": "/work/users/u/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "60 43 0:55 / /work/users rw,relatime shared:1 - nfs4 fs1:/export/work/users rw,vers=4.2,rsize=1048576,wsize=1048576,namlen=255,hard,proto=tcp,timeo=600,retrans=2,sec=sys,clientaddr=192.0.2.5,local_lock=none,addr=192.0.2.2",
          "61 43 0:56 / /mnt/h2 rw,relatime shared:1 - nfs4 fs1:/export/work/users rw,vers=4.2,rsize=1048576,wsize=1048576,namlen=255,hard,proto=tcp,timeo=600,retrans=2,sec=sys,clientaddr=192.0.2.5,local_lock=none,addr=192.0.2.2"
        ]
      }
    },
    {
      "id": "N03",
      "group": "nfs",
      "desc": "no mountpoint exception: shared superblock at a mountpoint unrelated to the checkout path",
      "checkout": "/work/users/u/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "60 43 0:55 / /work/users rw,relatime shared:1 - nfs4 fs1:/export/work/users rw,vers=4.2,rsize=1048576,wsize=1048576,namlen=255,hard,proto=tcp,timeo=600,retrans=2,sec=sys,clientaddr=192.0.2.5,local_lock=none,addr=192.0.2.2",
          "61 43 0:55 / /srv/other rw,relatime shared:1 - nfs4 fs1:/export/work/users rw,vers=4.2,rsize=1048576,wsize=1048576,namlen=255,hard,proto=tcp,timeo=600,retrans=2,sec=sys,clientaddr=192.0.2.5,local_lock=none,addr=192.0.2.2"
        ]
      }
    },
    {
      "id": "N04",
      "group": "nfs",
      "desc": "another export of the same server on another major:minor",
      "checkout": "/work/users/u/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Retire",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "60 43 0:55 / /work/users rw,relatime shared:1 - nfs4 fs1:/export/work/users rw,vers=4.2,rsize=1048576,wsize=1048576,namlen=255,hard,proto=tcp,timeo=600,retrans=2,sec=sys,clientaddr=192.0.2.5,local_lock=none,addr=192.0.2.2",
          "61 43 0:57 / /scratch rw,relatime shared:1 - nfs4 fs1:/export/scratch rw,vers=4.2,rsize=1048576,wsize=1048576,namlen=255,hard,proto=tcp,timeo=600,retrans=2,sec=sys,clientaddr=192.0.2.5,local_lock=none,addr=192.0.2.2"
        ]
      }
    },
    {
      "id": "N05",
      "group": "nfs",
      "desc": "checkout on nfs4 with no other mount of that superblock or export",
      "checkout": "/work/users/u/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Retire",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "60 43 0:55 / /work/users rw,relatime shared:1 - nfs4 fs1:/export/work/users rw,vers=4.2,rsize=1048576,wsize=1048576,namlen=255,hard,proto=tcp,timeo=600,retrans=2,sec=sys,clientaddr=192.0.2.5,local_lock=none,addr=192.0.2.2"
        ]
      }
    },
    {
      "id": "N06",
      "group": "nfs",
      "desc": "covered mount of the same export (another major:minor) stacked under the checkout mount at /work/users",
      "checkout": "/work/users/u/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "decision": null,
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "59 43 0:56 / /work/users rw,relatime shared:1 - nfs4 fs1:/export/work/users rw,vers=4.2,rsize=1048576,wsize=1048576,namlen=255,hard,proto=tcp,timeo=600,retrans=2,sec=sys,clientaddr=192.0.2.5,local_lock=none,addr=192.0.2.2",
          "60 59 0:55 / /work/users rw,relatime shared:1 - nfs4 fs1:/export/work/users rw,vers=4.2,rsize=1048576,wsize=1048576,namlen=255,hard,proto=tcp,timeo=600,retrans=2,sec=sys,clientaddr=192.0.2.5,local_lock=none,addr=192.0.2.2"
        ]
      }
    },
    {
      "id": "P01",
      "group": "scan",
      "desc": "bwrap sandbox, readable, no runtime: --bind <checkout> /w, cwd /w/src",
      "checkout": "/work/wt",
      "tables": {
        "bwrap": [
          "1 0 259:2 / / ro,relatime - ext4 /dev/nvme0n1p2 rw",
          "2 1 0:70 / /tmp rw - tmpfs tmpfs rw",
          "3 1 259:2 /work/wt /w rw - ext4 /dev/nvme0n1p2 rw"
        ]
      },
      "procs": [
        {
          "ns": "bwrap",
          "cwd": "/w/src"
        }
      ],
      "expected": "Keep",
      "accepted": null,
      "inspector": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": []
      }
    },
    {
      "id": "P02",
      "group": "scan",
      "desc": "same sandbox, cwd in a sibling bind /w2 (root /work/wt2)",
      "checkout": "/work/wt",
      "tables": {
        "bwrap": [
          "1 0 259:2 / / ro,relatime - ext4 /dev/nvme0n1p2 rw",
          "2 1 0:70 / /tmp rw - tmpfs tmpfs rw",
          "3 1 259:2 /work/wt2 /w2 rw - ext4 /dev/nvme0n1p2 rw"
        ]
      },
      "procs": [
        {
          "ns": "bwrap",
          "cwd": "/w2"
        }
      ],
      "expected": "Retire",
      "accepted": null,
      "inspector": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": []
      }
    },
    {
      "id": "P03",
      "group": "scan",
      "desc": "unshare/nspawn namespace, subdirectory bind (-v $PWD/packages/web:/app analogue), cwd /app",
      "checkout": "/work/wt",
      "tables": {
        "nspawn": [
          "1 0 259:2 / / ro,relatime - ext4 /dev/nvme0n1p2 rw",
          "2 1 0:70 / /tmp rw - tmpfs tmpfs rw",
          "3 1 259:2 /work/wt/packages/web /app rw - ext4 /dev/nvme0n1p2 rw"
        ]
      },
      "procs": [
        {
          "ns": "nspawn",
          "cwd": "/app"
        }
      ],
      "expected": "Keep",
      "accepted": null,
      "inspector": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": []
      }
    },
    {
      "id": "P04",
      "group": "scan",
      "desc": "toolbox-style rootless container without a podman socket: $HOME bound at the same path",
      "checkout": "/work/users/u/wt",
      "tables": {
        "toolbox": [
          "1 0 259:2 / / ro,relatime - ext4 /dev/nvme0n1p2 rw",
          "2 1 0:70 / /tmp rw - tmpfs tmpfs rw",
          "3 1 259:2 /work/users/u /work/users/u rw - ext4 /dev/nvme0n1p2 rw"
        ]
      },
      "procs": [
        {
          "ns": "toolbox",
          "cwd": "/work/users/u/wt/src"
        }
      ],
      "expected": "Keep",
      "accepted": null,
      "inspector": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": []
      }
    },
    {
      "id": "P05",
      "group": "scan",
      "desc": "readable process in the inspector's namespace, cwd through a bind alias /srv/view of the checkout",
      "checkout": "/work/wt",
      "tables": {},
      "procs": [
        {
          "ns": "inspector",
          "cwd": "/srv/view/src"
        }
      ],
      "expected": "Keep",
      "accepted": null,
      "inspector": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": ["90 43 259:2 /work/wt /srv/view rw,relatime shared:1 - ext4 /dev/nvme0n1p2 rw"]
      }
    },
    {
      "id": "P06",
      "group": "scan",
      "desc": "checkout on NFS; sandbox binds checkout/packages/web at /app (root prints '/'), cwd /app",
      "checkout": "/work/users/u/wt",
      "tables": {
        "sbx": [
          "1 0 259:2 / / ro,relatime - ext4 /dev/nvme0n1p2 rw",
          "2 1 0:70 / /tmp rw - tmpfs tmpfs rw",
          "3 1 0:55 / /app rw - nfs4 fs1:/export/work/users rw,vers=4.2,rsize=1048576,wsize=1048576,namlen=255,hard,proto=tcp,timeo=600,retrans=2,sec=sys,clientaddr=192.0.2.5,local_lock=none,addr=192.0.2.2"
        ]
      },
      "procs": [
        {
          "ns": "sbx",
          "cwd": "/app"
        }
      ],
      "expected": "Keep",
      "accepted": null,
      "inspector": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "60 43 0:55 / /work/users rw,relatime shared:1 - nfs4 fs1:/export/work/users rw,vers=4.2,rsize=1048576,wsize=1048576,namlen=255,hard,proto=tcp,timeo=600,retrans=2,sec=sys,clientaddr=192.0.2.5,local_lock=none,addr=192.0.2.2"
        ]
      }
    },
    {
      "id": "P07",
      "group": "scan",
      "desc": "sandbox overlay whose lowerdir+ is the checkout, cwd in the merged dir",
      "checkout": "/work/wt",
      "tables": {
        "sbx": [
          "1 0 259:2 / / ro,relatime - ext4 /dev/nvme0n1p2 rw",
          "2 1 0:70 / /tmp rw - tmpfs tmpfs rw",
          "3 1 0:150 / /m rw - overlay none rw,lowerdir+=/work/wt,upperdir=/tmp/u,workdir=/tmp/w"
        ]
      },
      "procs": [
        {
          "ns": "sbx",
          "cwd": "/m/src"
        }
      ],
      "expected": "Keep",
      "accepted": null,
      "inspector": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": []
      }
    },
    {
      "id": "AR1",
      "group": "scan",
      "desc": "inotify watch on the checkout; watcher cwd '/', only an anon_inode:inotify fd",
      "checkout": "/work/wt",
      "tables": {},
      "procs": [
        {
          "ns": "inspector",
          "cwd": "/"
        }
      ],
      "expected": "Retire",
      "accepted": "inotify",
      "inspector": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": []
      }
    },
    {
      "id": "AR2",
      "group": "scan",
      "desc": "python3 /work/wt/script.py with cwd '/': the script fd is closed after compiling",
      "checkout": "/work/wt",
      "tables": {},
      "procs": [
        {
          "ns": "inspector",
          "cwd": "/"
        }
      ],
      "expected": "Retire",
      "accepted": "interpreted-script",
      "inspector": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": []
      }
    },
    {
      "id": "AR3",
      "group": "scan",
      "desc": "idle sandbox namespace with --bind <checkout> /w and no task referencing a path under /w",
      "checkout": "/work/wt",
      "tables": {
        "bwrap": [
          "1 0 259:2 / / ro,relatime - ext4 /dev/nvme0n1p2 rw",
          "2 1 0:70 / /tmp rw - tmpfs tmpfs rw",
          "3 1 259:2 /work/wt /w rw - ext4 /dev/nvme0n1p2 rw"
        ]
      },
      "procs": [
        {
          "ns": "bwrap",
          "cwd": "/"
        }
      ],
      "expected": "Retire",
      "accepted": "unreferenced-mount",
      "inspector": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": []
      }
    }
  ]
}
```
