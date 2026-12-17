# Worktree mount re-exposure fixture inputs

These synthetic inputs expand the [mount re-exposure matrix](worktree-lifecycle-cases.md#wl-mount-reexposure-fixtures). For `lines` or `inspector`, concatenate `base` entries selected by `base_indices` in order with `append`. Other tables are complete. In `foreign_fixtures`, compare each foreign table against the inspector-derived checkout identity; private-path inputs exercise the separate other-UID process rule and never exempt a root from comparison. Stub filesystem state and process references as recorded; `Pass` means only this gate passes. `group` is an organizing label and does not change the verdict. Each fixture has an independent temporary process and mount source.

When `checkout_lexical` and `private_dir_lexical` are present, start with those paths and resolve them using `fs.symlinks`. Check the result against `checkout` and the qualifying `private_dir` before comparing mounts. The mode, owner and ACL describe the candidate directory. Even a mode-0700 candidate fails verification if it lies outside the canonical checkout's ancestor chain. In that case expect `private_dir: null` and `private_verified: false`.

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
      "expected": "Pass",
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
      "expected": "Pass",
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
      "expected": "Pass",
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
      "expected": "Pass",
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
      "expected": "Pass",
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
      "expected": "Pass",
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
      "expected": "Pass",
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
      "desc": "defensive: non-nsfs entry whose root is not a path (synthetic non-path root)",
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
      "expected": "Pass",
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
      "expected": "Pass",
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
      "desc": "relative layers: lowerdir=topic,upperdir=../ov/u",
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
      "expected": "Pass",
      "decision": "Lexical fallback for EACCES.",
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
      "expected": "Pass",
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
      "expected": "Pass",
      "decision": "A non-path FUSE source without allow_other is skipped.",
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
      "expected": "Pass",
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
      "expected": "Pass",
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
      "expected": "Pass",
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
      "expected": "Pass",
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
      "expected": "Pass",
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
      "expected": "Pass",
      "accepted": "unreferenced-mount",
      "inspector": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": []
      }
    },
    {
      "id": "X01",
      "desc": "bindfs WITHOUT allow_other of an ancestor (path source), other user's daemon",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "96 43 0:160 / /srv/pub rw,relatime shared:1 - fuse.bindfs /work rw,user_id=1002,group_id=1002,default_permissions"
        ]
      },
      "note": "decision: path-source stacked filesystems are always checked",
      "group": "coordinator"
    },
    {
      "id": "X02",
      "desc": "bindfs WITHOUT allow_other of an unrelated directory",
      "checkout": "/work/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Pass",
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "96 43 0:160 / /srv/pub rw,relatime shared:1 - fuse.bindfs /srv/other rw,user_id=1002,group_id=1002,default_permissions"
        ]
      },
      "note": "",
      "group": "coordinator"
    },
    {
      "id": "X03",
      "desc": "NFS checkout; parent export of the same server on another major:minor",
      "checkout": "/work/users/u/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "60 43 0:55 / /work/users rw,relatime shared:1 - nfs4 fs1:/export/work/users rw,vers=4.2,hard,proto=tcp,timeo=600,retrans=2,sec=sys,clientaddr=192.0.2.5,local_lock=none,addr=192.0.2.2",
          "61 43 0:57 / /mnt/all rw,relatime shared:1 - nfs4 fs1:/export rw,vers=4.2,hard,proto=tcp,timeo=600,retrans=2,sec=sys,clientaddr=192.0.2.5,local_lock=none,addr=192.0.2.2"
        ]
      },
      "note": "",
      "group": "coordinator"
    },
    {
      "id": "X04",
      "desc": "NFS checkout; child export (contains the checkout) on another major:minor",
      "checkout": "/work/users/u/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "60 43 0:55 / /work/users rw,relatime shared:1 - nfs4 fs1:/export/work/users rw,vers=4.2,hard,proto=tcp,timeo=600,retrans=2,sec=sys,clientaddr=192.0.2.5,local_lock=none,addr=192.0.2.2",
          "61 43 0:57 / /mnt/u rw,relatime shared:1 - nfs4 fs1:/export/work/users/u rw,vers=4.2,hard,proto=tcp,timeo=600,retrans=2,sec=sys,clientaddr=192.0.2.5,local_lock=none,addr=192.0.2.2"
        ]
      },
      "note": "",
      "group": "coordinator"
    },
    {
      "id": "X05",
      "desc": "NFS checkout; same export through a server alias (accepted risk)",
      "checkout": "/work/users/u/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Pass",
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "60 43 0:55 / /work/users rw,relatime shared:1 - nfs4 fs1:/export/work/users rw,vers=4.2,hard,proto=tcp,timeo=600,retrans=2,sec=sys,clientaddr=192.0.2.5,local_lock=none,addr=192.0.2.2",
          "61 43 0:57 / /mnt/h2 rw,relatime shared:1 - nfs4 192.0.2.2:/export/work/users rw,vers=4.2,hard,proto=tcp,timeo=600,retrans=2,sec=sys,clientaddr=192.0.2.5,local_lock=none,addr=192.0.2.2"
        ]
      },
      "note": "accepted risk: unresolved server alias",
      "group": "coordinator"
    },
    {
      "id": "X06",
      "desc": "NFS checkout; IPv6 server, same export, another major:minor",
      "checkout": "/work/users/u/wt",
      "fs": null,
      "st_dev": null,
      "expected": "Keep",
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "60 43 0:55 / /work/users rw,relatime shared:1 - nfs4 [2001:db8::2]:/export/work/users rw,vers=4.2,hard,proto=tcp,timeo=600,retrans=2,sec=sys,clientaddr=192.0.2.5,local_lock=none,addr=192.0.2.2",
          "61 43 0:57 / /mnt/h2 rw,relatime shared:1 - nfs4 [2001:db8::2]:/export/work/users rw,vers=4.2,hard,proto=tcp,timeo=600,retrans=2,sec=sys,clientaddr=192.0.2.5,local_lock=none,addr=192.0.2.2"
        ]
      },
      "note": "",
      "group": "coordinator"
    },
    {
      "id": "R3-nsfs-unrelated",
      "group": "r3-port",
      "desc": "nsfs unrelated",
      "checkout": "/work/wt",
      "lines": {
        "base_indices": [],
        "append": [
          "100 1 8:1 / / rw shared:1 - ext4 /dev/x rw",
          "101 1 0:4 net:[4026531840] /run/netns/a rw shared:1 - nsfs nsfs rw"
        ]
      },
      "expected": "Pass"
    },
    {
      "id": "R3-nsfs-ancestor",
      "group": "r3-port",
      "desc": "nsfs ancestor",
      "checkout": "/work/wt",
      "lines": {
        "base_indices": [],
        "append": [
          "100 1 8:1 / / rw shared:1 - ext4 /dev/x rw",
          "101 1 0:4 net:[4026531840] /work rw shared:1 - nsfs nsfs rw"
        ]
      },
      "expected": "Keep"
    },
    {
      "id": "R3-nsfs-equal",
      "group": "r3-port",
      "desc": "nsfs equal",
      "checkout": "/work/wt",
      "lines": {
        "base_indices": [],
        "append": [
          "100 1 8:1 / / rw shared:1 - ext4 /dev/x rw",
          "101 1 0:4 net:[4026531840] /work/wt rw shared:1 - nsfs nsfs rw"
        ]
      },
      "expected": "Keep"
    },
    {
      "id": "R3-same-dev-unrelated-mp",
      "group": "r3-port",
      "desc": "same dev unrelated mp",
      "checkout": "/work/wt",
      "lines": {
        "base_indices": [],
        "append": [
          "100 1 8:1 /@work /work rw shared:1 - btrfs /dev/x rw",
          "101 1 8:1 /@top /mnt/top rw shared:1 - btrfs /dev/x rw"
        ]
      },
      "expected": "Pass"
    },
    {
      "id": "R3-same-dev-ancestor-mp",
      "group": "r3-port",
      "desc": "same dev ancestor mp",
      "checkout": "/work/wt",
      "lines": {
        "base_indices": [],
        "append": [
          "100 1 8:1 /@top /work rw shared:1 - btrfs /dev/x rw",
          "101 1 8:1 /@work /work/wt rw shared:1 - btrfs /dev/x rw"
        ]
      },
      "expected": "Pass"
    },
    {
      "id": "R3-btrfs-top",
      "group": "r3-port",
      "desc": "btrfs top",
      "checkout": "/work/users/u/wt",
      "lines": {
        "base_indices": [],
        "append": [
          "100 1 0:44 /@home /work/users rw shared:1 - btrfs /dev/x rw",
          "101 1 0:44 / /mnt/top rw shared:1 - btrfs /dev/x rw",
          "102 1 8:1 / / rw shared:1 - ext4 /dev/x rw"
        ]
      },
      "expected": "Keep"
    },
    {
      "id": "R3-two-cands-A",
      "group": "r3-port",
      "desc": "two cands A",
      "checkout": "/work/wt",
      "lines": {
        "base_indices": [],
        "append": [
          "100 1 8:1 / / rw shared:1 - ext4 /dev/x rw",
          "101 1 8:2 / /work rw shared:1 - ext4 /dev/d rw",
          "102 1 8:2 /u /mnt/mirror rw shared:1 - ext4 /dev/d rw",
          "103 1 8:2 /u/wt /srv/view rw shared:1 - ext4 /dev/d rw"
        ]
      },
      "expected": "Pass"
    },
    {
      "id": "R3-two-cands-B",
      "group": "r3-port",
      "desc": "two cands B",
      "checkout": "/work/wt",
      "lines": {
        "base_indices": [],
        "append": [
          "100 1 8:1 / / rw shared:1 - ext4 /dev/x rw",
          "101 1 8:2 /u /mnt/mirror rw shared:1 - ext4 /dev/d rw",
          "102 1 8:2 / /work rw shared:1 - ext4 /dev/d rw",
          "103 1 8:2 /u/wt /srv/view rw shared:1 - ext4 /dev/d rw"
        ]
      },
      "expected": "Pass"
    },
    {
      "id": "R3-two-cands-none",
      "group": "r3-port",
      "desc": "two cands none",
      "checkout": "/work/wt",
      "lines": {
        "base_indices": [],
        "append": [
          "100 1 8:1 / / rw shared:1 - ext4 /dev/x rw",
          "101 1 8:2 / /data rw shared:1 - ext4 /dev/d rw",
          "102 1 8:2 /u /mnt/mirror rw shared:1 - ext4 /dev/d rw",
          "103 1 8:2 /u/x /srv/view rw shared:1 - ext4 /dev/d rw"
        ]
      },
      "expected": "Pass"
    },
    {
      "id": "R3-nested",
      "group": "r3-port",
      "desc": "nested",
      "checkout": "/work/wt",
      "lines": {
        "base_indices": [],
        "append": [
          "100 1 8:1 / / rw shared:1 - ext4 /dev/x rw",
          "101 1 0:50 / /work/wt/data rw shared:1 - tmpfs tmpfs rw"
        ]
      },
      "expected": "Keep"
    },
    {
      "id": "R3-overlay-lower",
      "group": "r3-port",
      "desc": "overlay lower",
      "checkout": "/work/wt",
      "lines": {
        "base_indices": [],
        "append": [
          "100 1 8:1 / / rw shared:1 - ext4 /dev/x rw",
          "101 1 0:60 / /mnt/ov rw shared:1 - overlay overlay rw,lowerdir=/work/wt,upperdir=/tmp/u"
        ]
      },
      "expected": "Keep"
    },
    {
      "id": "R3-overlay-upper",
      "group": "r3-port",
      "desc": "overlay upper",
      "checkout": "/work/wt",
      "lines": {
        "base_indices": [],
        "append": [
          "100 1 8:1 / / rw shared:1 - ext4 /dev/x rw",
          "101 1 0:60 / /mnt/ov rw shared:1 - overlay overlay rw,lowerdir=/tmp/l,upperdir=/work/wt"
        ]
      },
      "expected": "Keep"
    },
    {
      "id": "R3-ordinary-@",
      "group": "r3-port",
      "desc": "ordinary @",
      "checkout": "/work/wt",
      "lines": {
        "base_indices": [],
        "append": ["100 1 0:44 /@ / rw shared:1 - btrfs /dev/x rw"]
      },
      "expected": "Pass"
    },
    {
      "id": "R3-sibling-w",
      "group": "r3-port",
      "desc": "sibling w",
      "checkout": "/work/wt",
      "lines": {
        "base_indices": [],
        "append": [
          "100 1 8:1 / / rw shared:1 - ext4 /dev/x rw",
          "101 1 8:1 /w /work/w rw shared:1 - ext4 /dev/x rw"
        ]
      },
      "expected": "Pass"
    },
    {
      "id": "R3-E1-longest-prefix",
      "group": "r3-port",
      "desc": "E1 longest prefix",
      "checkout": "/work/wt",
      "lines": {
        "base_indices": [],
        "append": [
          "100 1 8:1 / / rw shared:1 - ext4 /dev/x rw",
          "101 1 0:44 /@work /work rw shared:1 - btrfs /dev/x rw",
          "102 1 0:44 / /mnt/top rw shared:1 - btrfs /dev/x rw"
        ]
      },
      "expected": "Keep"
    },
    {
      "id": "R3-E2-component-prefix",
      "group": "r3-port",
      "desc": "E2 component prefix",
      "checkout": "/work/wt",
      "lines": {
        "base_indices": [],
        "append": [
          "100 1 8:1 / / rw shared:1 - ext4 /dev/x rw",
          "101 1 0:44 /@work /work rw shared:1 - btrfs /dev/x rw",
          "102 1 0:70 / /work/w rw shared:1 - ext4 /dev/y rw",
          "103 1 0:44 / /mnt/top rw shared:1 - btrfs /dev/x rw"
        ]
      },
      "expected": "Keep"
    },
    {
      "id": "R3-E3-stacked",
      "group": "r3-port",
      "desc": "E3 stacked",
      "checkout": "/work/wt",
      "lines": {
        "base_indices": [],
        "append": [
          "100 1 8:1 / / rw shared:1 - ext4 /dev/x rw",
          "101 1 0:44 /@a /work rw shared:1 - btrfs /dev/x rw",
          "102 101 0:45 /@b /work rw shared:1 - btrfs /dev/z rw",
          "103 1 0:45 / /mnt/top rw shared:1 - btrfs /dev/z rw"
        ]
      },
      "expected": "Keep"
    },
    {
      "id": "R3-E4-no-checkout-mount",
      "group": "r3-port",
      "desc": "E4 no checkout mount",
      "checkout": "/work/wt",
      "lines": {
        "base_indices": [],
        "append": ["100 1 0:44 / /mnt/top rw shared:1 - btrfs /dev/x rw"]
      },
      "expected": "Keep"
    },
    {
      "id": "R3-unparseable",
      "group": "r3-port",
      "desc": "unparseable",
      "checkout": "/work/wt",
      "lines": {
        "base_indices": [],
        "append": [
          "100 1 8:1 / / rw shared:1 - ext4 /dev/x rw",
          "99 1 x:1 / /x rw - tmpfs tmpfs rw"
        ]
      },
      "expected": "Keep"
    },
    {
      "id": "X09",
      "desc": "overlay layer /srv/alias/wt/pg/l: /srv/alias -> /work, /work/wt/pg unsearchable (EACCES)",
      "checkout": "/work/wt",
      "fs": {
        "symlinks": {
          "/srv/alias": "/work"
        },
        "missing": [],
        "eacces": ["/work/wt/pg"]
      },
      "st_dev": null,
      "expected": "Keep",
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "95 43 0:150 / /mnt/ov rw,relatime shared:1 - overlay overlay rw,lowerdir=/srv/alias/wt/pg/l,upperdir=/srv/up,workdir=/srv/wk"
        ]
      },
      "note": "symlink is traversable; only the tail is unsearchable",
      "group": "coordinator"
    },
    {
      "id": "X10",
      "desc": "passthrough FUSE with allow_other, source /dev/fuse",
      "checkout": "/work/wt",
      "fs": {
        "symlinks": {},
        "missing": [],
        "eacces": [],
        "nondir": ["/dev/fuse"]
      },
      "st_dev": null,
      "expected": "Keep",
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "96 43 0:164 / /srv/mirror rw,relatime shared:1 - fuse /dev/fuse rw,user_id=1000,group_id=1000,allow_other"
        ]
      },
      "note": "",
      "group": "coordinator"
    },
    {
      "id": "X10b",
      "desc": "same FUSE /dev/fuse source WITHOUT allow_other (decided: non-path, skipped)",
      "checkout": "/work/wt",
      "fs": {
        "symlinks": {},
        "missing": [],
        "eacces": [],
        "nondir": ["/dev/fuse"]
      },
      "st_dev": null,
      "expected": "Pass",
      "lines": {
        "base_indices": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        "append": [
          "96 43 0:164 / /srv/mirror rw,relatime shared:1 - fuse /dev/fuse rw,user_id=1000,group_id=1000"
        ]
      },
      "note": "",
      "group": "coordinator"
    }
  ],
  "process_fixtures": [
    {
      "id": "PI01",
      "fd": "/proc/123/stat",
      "target_process": "exited",
      "magic_link_device": "0:25",
      "magic_link_mount_id": 52,
      "mountinfo": ["52 43 0:25 / /proc rw - proc proc rw"],
      "expected": "Pass"
    },
    {
      "id": "PI02",
      "fd": "/mnt/mock/123/stat",
      "magic_link_device": "0:81",
      "magic_link_mount_id": 83,
      "mountinfo": ["83 43 0:81 / /mnt/mock rw - fuse.proc /srv/mock rw"],
      "expected": "Keep"
    },
    {
      "id": "PI03",
      "fd": "/proc/123/stat",
      "target_process": "exited",
      "magic_link_device": "0:25",
      "magic_link_mount_id": 52,
      "mountinfo": "unreadable",
      "expected": "Keep"
    },
    {
      "id": "PI04",
      "fd": "/fs",
      "kind": "directory",
      "target_process": "exited",
      "magic_link_device": "0:25",
      "magic_link_mount_id": 71,
      "mountinfo": ["52 43 0:25 / /proc rw - proc proc rw"],
      "expected": "Keep",
      "note": "The directory is on a detached proc mount whose subtree still holds a bind of the checkout."
    }
  ],
  "foreign_fixtures": [
    {
      "id": "Y01",
      "description": "LXD container, rootfs on a ZFS dataset, host disk device = checkout at /app",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/wt",
      "foreign_table": [
        "600 599 0:77 / / rw,relatime - zfs default/containers/c1 rw,xattr,posixacl",
        "601 600 259:2 /work/wt /app rw,relatime - ext4 /dev/nvme0n1p2 rw",
        "602 600 0:78 / /proc rw - proc proc rw"
      ],
      "fs": null,
      "expected": "Keep",
      "private_dir": "/work",
      "private_verified": true,
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none"
    },
    {
      "id": "Y02",
      "description": "systemd-nspawn directory container on the same ext4, --bind=<checkout>:/app",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/wt",
      "foreign_table": [
        "700 699 259:2 /var/lib/machines/c / rw - ext4 /dev/nvme0n1p2 rw",
        "701 700 259:2 /work/wt /app rw - ext4 /dev/nvme0n1p2 rw"
      ],
      "fs": null,
      "expected": "Keep",
      "private_dir": "/work",
      "private_verified": true,
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none"
    },
    {
      "id": "Y04",
      "description": "rootful Docker container (overlay root), no checkout bind",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/wt",
      "foreign_table": [
        "500 499 0:300 / / rw,relatime - overlay overlay rw,lowerdir=/var/lib/docker/overlay2/l/AAA:/var/lib/docker/overlay2/l/BBB,upperdir=/var/lib/docker/overlay2/ccc/diff,workdir=/var/lib/docker/overlay2/ccc/work",
        "510 500 259:2 /var/lib/docker/containers/ddd/resolv.conf /etc/resolv.conf rw - ext4 /dev/nvme0n1p2 rw",
        "511 500 259:2 /var/lib/docker/containers/ddd/hosts /etc/hosts rw - ext4 /dev/nvme0n1p2 rw",
        "502 500 0:301 / /proc rw - proc proc rw"
      ],
      "fs": {
        "symlinks": {},
        "missing": [],
        "eacces": ["/var/lib/docker"]
      },
      "expected": "Pass",
      "private_dir": "/work",
      "private_verified": true,
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none"
    },
    {
      "id": "Y05",
      "description": "Service namespace copies / with a different mount ID despite PrivateTmp and ProtectHome",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/wt",
      "foreign_table": [
        "800 799 259:2 / / ro,noatime - ext4 /dev/nvme0n1p2 rw",
        "801 800 259:2 /tmp/systemd-private-x-svc/tmp /tmp rw - ext4 /dev/nvme0n1p2 rw",
        "802 800 0:29 /systemd/inaccessible/dir /work rw - tmpfs tmpfs rw"
      ],
      "fs": null,
      "expected": "Keep",
      "private_dir": "/work",
      "private_verified": true,
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none"
    },
    {
      "id": "Y06",
      "description": "NFS checkout; LXD container (ZFS root) mounts the same export (own superblock) at /data",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw",
        "60 43 0:55 / /work/users rw,relatime shared:1 - nfs4 fs1:/export/work/users rw,vers=4.2,hard,proto=tcp,timeo=600,retrans=2,sec=sys,clientaddr=192.0.2.5,local_lock=none,addr=192.0.2.2"
      ],
      "checkout": "/work/users/u/wt",
      "foreign_table": [
        "600 599 0:77 / / rw - zfs default/containers/c1 rw",
        "603 600 0:90 / /data rw - nfs4 fs1:/export/work/users rw,vers=4.2,hard,proto=tcp,timeo=600,retrans=2,sec=sys,clientaddr=192.0.2.5,local_lock=none,addr=192.0.2.2"
      ],
      "fs": null,
      "expected": "Keep",
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none"
    },
    {
      "id": "Y07",
      "description": "btrfs: nspawn container on subvolume @machines/c, --bind=<checkout>:/app",
      "inspector": [
        "43 1 259:2 / / rw shared:1 - ext4 /dev/nvme0n1p2 rw",
        "60 43 0:44 /@home /work/users rw shared:1 - btrfs /dev/nvme1n1p2 rw,subvol=/@home"
      ],
      "checkout": "/work/users/u/wt",
      "foreign_table": [
        "900 899 0:44 /@machines/c / rw - btrfs /dev/nvme1n1p2 rw,subvol=/@machines/c",
        "901 900 0:44 /@home/u/wt /app rw - btrfs /dev/nvme1n1p2 rw,subvol=/@home"
      ],
      "fs": null,
      "expected": "Keep",
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none"
    },
    {
      "id": "Y12",
      "description": "checkout bind at its own path on a tmpfs root",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/wt",
      "foreign_table": [
        "900 899 0:70 / / rw - tmpfs tmpfs rw",
        "901 900 259:2 /work/wt /work/wt rw - ext4 /dev/nvme0n1p2 rw"
      ],
      "fs": null,
      "private_dir": "/work",
      "private_verified": true,
      "expected": "Keep",
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none"
    },
    {
      "id": "Y13",
      "description": "subdirectory bind under the private directory",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/wt",
      "foreign_table": [
        "900 899 0:70 / / rw - tmpfs tmpfs rw",
        "902 900 259:2 /work/wt/src /app rw - ext4 /dev/nvme0n1p2 rw"
      ],
      "fs": null,
      "private_dir": "/work",
      "private_verified": true,
      "expected": "Keep",
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none"
    },
    {
      "id": "Y14",
      "description": "bind of the private directory itself",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/wt",
      "foreign_table": [
        "900 899 0:70 / / rw - tmpfs tmpfs rw",
        "903 900 259:2 /work /srv/private rw - ext4 /dev/nvme0n1p2 rw"
      ],
      "fs": null,
      "private_dir": "/work",
      "private_verified": true,
      "expected": "Keep",
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none"
    },
    {
      "id": "Y15",
      "description": "Same-device root copy overlaps the checkout without a verified private path",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/wt",
      "foreign_table": [
        "800 799 259:2 / / ro,noatime - ext4 /dev/nvme0n1p2 rw",
        "801 800 259:2 /tmp/systemd-private-x-svc/tmp /tmp rw - ext4 /dev/nvme0n1p2 rw",
        "802 800 0:29 /systemd/inaccessible/dir /work rw - tmpfs tmpfs rw"
      ],
      "fs": null,
      "private_dir": "/work",
      "private_verified": false,
      "expected": "Keep",
      "private_mode": "0710",
      "private_owner_matches": true,
      "private_acl": "none"
    },
    {
      "id": "Y16",
      "description": "same-device root below the private directory but outside the checkout",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/wt",
      "foreign_table": [
        "900 899 0:70 / / rw - tmpfs tmpfs rw",
        "904 900 259:2 /work/other /srv/other rw - ext4 /dev/nvme0n1p2 rw"
      ],
      "fs": null,
      "private_dir": "/work",
      "private_verified": true,
      "expected": "Pass",
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none"
    },
    {
      "id": "Y17",
      "description": "Root copy overlaps the checkout regardless of an extended ACL",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/wt",
      "foreign_table": [
        "800 799 259:2 / / ro,noatime - ext4 /dev/nvme0n1p2 rw",
        "801 800 259:2 /tmp/systemd-private-x-svc/tmp /tmp rw - ext4 /dev/nvme0n1p2 rw",
        "802 800 0:29 /systemd/inaccessible/dir /work rw - tmpfs tmpfs rw"
      ],
      "fs": null,
      "private_dir": "/work",
      "private_verified": false,
      "expected": "Keep",
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "extended"
    },
    {
      "id": "Y18",
      "description": "Root copy overlaps the checkout regardless of directory ownership",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/wt",
      "foreign_table": [
        "800 799 259:2 / / ro,noatime - ext4 /dev/nvme0n1p2 rw",
        "801 800 259:2 /tmp/systemd-private-x-svc/tmp /tmp rw - ext4 /dev/nvme0n1p2 rw",
        "802 800 0:29 /systemd/inaccessible/dir /work rw - tmpfs tmpfs rw"
      ],
      "fs": null,
      "private_dir": "/work",
      "private_verified": false,
      "expected": "Keep",
      "private_mode": "0700",
      "private_owner_matches": false,
      "private_acl": "none"
    },
    {
      "id": "Y19",
      "description": "Root copy overlaps the checkout regardless of ACL readability",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/wt",
      "foreign_table": [
        "800 799 259:2 / / ro,noatime - ext4 /dev/nvme0n1p2 rw",
        "801 800 259:2 /tmp/systemd-private-x-svc/tmp /tmp rw - ext4 /dev/nvme0n1p2 rw",
        "802 800 0:29 /systemd/inaccessible/dir /work rw - tmpfs tmpfs rw"
      ],
      "fs": null,
      "private_dir": "/work",
      "private_verified": false,
      "expected": "Keep",
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "unknown"
    },
    {
      "id": "Y20",
      "description": "Incus/LXD shifted home",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": [
        "600 599 0:77 / / rw,relatime - zfs default/containers/c1 rw,xattr,posixacl",
        "911 600 259:2 /work/users /work/users rw,relatime,idmapped - ext4 /dev/nvme0n1p2 rw"
      ],
      "expected": "Keep",
      "fs": null
    },
    {
      "id": "Y21",
      "description": "Root copy plus checkout bind",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/wt",
      "private_dir": "/work",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": [
        "800 799 259:2 / / ro,noatime - ext4 /dev/nvme0n1p2 rw",
        "804 800 259:2 /work/wt /srv/app rw - ext4 /dev/nvme0n1p2 rw"
      ],
      "expected": "Keep",
      "fs": null
    },
    {
      "id": "Y22",
      "description": "Overlay on private directory",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/wt",
      "private_dir": "/work",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": [
        "800 799 259:2 / / ro,noatime - ext4 /dev/nvme0n1p2 rw",
        "805 800 0:140 / /work rw - overlay overlay rw,lowerdir=/work,upperdir=/run/u/up,workdir=/run/u/wk"
      ],
      "expected": "Keep",
      "fs": null
    },
    {
      "id": "Y23",
      "description": "Foreign root inside checkout",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/wt",
      "private_dir": "/work",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": ["808 807 259:2 /work/wt/rootfs / rw - ext4 /dev/nvme0n1p2 rw"],
      "expected": "Keep",
      "fs": null
    },
    {
      "id": "Y24",
      "description": "Malformed line after root copy",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/wt",
      "private_dir": "/work",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": [
        "800 799 259:2 / / ro,noatime - ext4 /dev/nvme0n1p2 rw",
        "812 800 259:2 /work/wt"
      ],
      "expected": "Keep",
      "fs": null
    },
    {
      "id": "Y25",
      "description": "Top-level btrfs root overlaps the checkout subvolume",
      "inspector": [
        "43 1 259:2 / / rw shared:1 - ext4 /dev/nvme0n1p2 rw",
        "60 43 0:44 /@home /work/users rw shared:1 - btrfs /dev/nvme1n1p2 rw,subvol=/@home",
        "61 60 0:44 /@work/wt /work/users/u/wt rw shared:1 - btrfs /dev/nvme1n1p2 rw,subvol=/@work"
      ],
      "checkout": "/work/users/u/wt",
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": ["910 909 0:44 / /mnt/pool rw - btrfs /dev/nvme1n1p2 rw,subvolid=5"],
      "expected": "Keep",
      "fs": null
    },
    {
      "id": "Y26",
      "description": "Identical table adds no distinct checkout mount ID without a private path",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/wt",
      "private_dir": null,
      "private_verified": false,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0755",
      "foreign_table": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "expected": "Pass",
      "fs": null
    },
    {
      "id": "Y27",
      "description": "Identical table adds no distinct checkout mount ID with a private path",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/wt",
      "private_dir": "/work",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "expected": "Pass",
      "fs": null
    },
    {
      "id": "Y28",
      "description": "Podman idmapped root",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/wt",
      "private_dir": "/work",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": [
        "500 499 0:300 / / rw,relatime - overlay overlay rw,lowerdir=/var/lib/docker/overlay2/l/AAA:/var/lib/docker/overlay2/l/BBB,upperdir=/var/lib/docker/overlay2/ccc/diff,workdir=/var/lib/docker/overlay2/ccc/work",
        "513 500 259:2 / /host rw,relatime,idmapped - ext4 /dev/nvme0n1p2 rw"
      ],
      "expected": "Keep",
      "fs": {
        "symlinks": {},
        "missing": [],
        "eacces": ["/var/lib/docker"]
      }
    },
    {
      "id": "Y29",
      "description": "NFS copy",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw",
        "60 43 0:55 / /work/users rw,relatime shared:1 - nfs4 fs1:/export/work/users rw,vers=4.2,hard,proto=tcp,timeo=600,retrans=2,sec=sys,clientaddr=192.0.2.5,local_lock=none,addr=192.0.2.2"
      ],
      "checkout": "/work/users/u/wt",
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": [
        "800 799 259:2 / / ro,noatime - ext4 /dev/nvme0n1p2 rw",
        "810 800 0:55 / /work/users rw - nfs4 fs1:/export/work/users rw,vers=4.2,hard,proto=tcp,timeo=600,retrans=2,sec=sys,clientaddr=192.0.2.5,local_lock=none,addr=192.0.2.2"
      ],
      "expected": "Keep",
      "fs": null
    },
    {
      "id": "Y30",
      "description": "Ancestor below private directory",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": [
        "800 799 259:2 / / ro,noatime - ext4 /dev/nvme0n1p2 rw",
        "911 800 259:2 /work/users/u/repos /app rw - ext4 /dev/nvme0n1p2 rw"
      ],
      "expected": "Keep",
      "fs": null
    },
    {
      "id": "Y31",
      "description": "Idmapped /work/users/u/repos/wt",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": [
        "800 799 259:2 / / ro,noatime - ext4 /dev/nvme0n1p2 rw",
        "911 800 259:2 /work/users/u/repos/wt /app ro,idmapped,nosuid - ext4 /dev/nvme0n1p2 rw"
      ],
      "expected": "Keep",
      "fs": null
    },
    {
      "id": "Y32",
      "description": "Idmapped /work/users/u/repos",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": [
        "800 799 259:2 / / ro,noatime - ext4 /dev/nvme0n1p2 rw",
        "911 800 259:2 /work/users/u/repos /app ro,idmapped,nosuid - ext4 /dev/nvme0n1p2 rw"
      ],
      "expected": "Keep",
      "fs": null
    },
    {
      "id": "Y33",
      "description": "Idmapped /work/users/u",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": [
        "800 799 259:2 / / ro,noatime - ext4 /dev/nvme0n1p2 rw",
        "911 800 259:2 /work/users/u /app ro,idmapped,nosuid - ext4 /dev/nvme0n1p2 rw"
      ],
      "expected": "Keep",
      "fs": null
    },
    {
      "id": "Y34",
      "description": "Idmapped /work",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": [
        "800 799 259:2 / / ro,noatime - ext4 /dev/nvme0n1p2 rw",
        "911 800 259:2 /work /app ro,idmapped,nosuid - ext4 /dev/nvme0n1p2 rw"
      ],
      "expected": "Keep",
      "fs": null
    },
    {
      "id": "Y35",
      "description": "Idmapped ancestor with nested tmpfs",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": [
        "800 799 259:2 / / ro,noatime - ext4 /dev/nvme0n1p2 rw",
        "911 800 259:2 /work /app rw,idmapped - ext4 /dev/nvme0n1p2 rw",
        "912 911 0:130 / /app/users/u/repos/wt/cache rw - tmpfs tmpfs rw"
      ],
      "expected": "Keep",
      "fs": null
    },
    {
      "id": "Y36",
      "description": "Overlay lower layer above private directory",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": [
        "800 799 259:2 / / ro,noatime - ext4 /dev/nvme0n1p2 rw",
        "805 800 0:140 / /merged rw - overlay overlay rw,lowerdir=/work"
      ],
      "expected": "Keep",
      "fs": null
    },
    {
      "id": "Y37",
      "description": "Bindfs source above private directory without default_permissions",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": [
        "800 799 259:2 / / ro,noatime - ext4 /dev/nvme0n1p2 rw",
        "806 800 0:141 / /srv/b rw - fuse.bindfs /work rw,user_id=0,group_id=0,allow_other"
      ],
      "expected": "Keep",
      "fs": null
    },
    {
      "id": "Y38",
      "description": "Root copy overlaps the canonical checkout reached through /alias",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": ["800 799 259:2 / / ro,noatime - ext4 /dev/nvme0n1p2 rw"],
      "expected": "Keep",
      "fs": {
        "symlinks": {
          "/alias": "/work/users/u",
          "/private/wt": "/srv/wt"
        }
      },
      "checkout_lexical": "/alias/repos/wt",
      "private_dir_lexical": "/alias"
    },
    {
      "id": "Y39",
      "description": "Canonical checkout outside lexical private directory",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/srv/wt",
      "private_dir": null,
      "private_verified": false,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": ["800 799 259:2 / / ro,noatime - ext4 /dev/nvme0n1p2 rw"],
      "expected": "Keep",
      "fs": {
        "symlinks": {
          "/alias": "/work/users/u",
          "/private/wt": "/srv/wt"
        }
      },
      "checkout_lexical": "/private/wt",
      "private_dir_lexical": "/private"
    },
    {
      "id": "Y40",
      "description": "Root copy overlaps the checkout regardless of other execute permission",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "private_dir": "/work/users/u",
      "private_verified": false,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0701",
      "foreign_table": ["800 799 259:2 / / ro,noatime - ext4 /dev/nvme0n1p2 rw"],
      "expected": "Keep",
      "fs": null
    },
    {
      "id": "Y41",
      "description": "Same NFS device with different server spelling (synthetic)",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw",
        "60 43 0:55 / /work/users rw,relatime shared:1 - nfs4 fs1:/export/work/users rw,vers=4.2,hard,proto=tcp,timeo=600,retrans=2,sec=sys,clientaddr=192.0.2.5,local_lock=none,addr=192.0.2.2"
      ],
      "checkout": "/work/users/u/repos/wt",
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": [
        "800 799 259:2 / / ro,noatime - ext4 /dev/nvme0n1p2 rw",
        "810 800 0:55 / /work/users rw - nfs4 alias:/export/work/users rw,vers=4.2,hard,proto=tcp,timeo=600,retrans=2,sec=sys,clientaddr=192.0.2.5,local_lock=none,addr=192.0.2.2"
      ],
      "expected": "Keep",
      "fs": null
    },
    {
      "id": "Y42",
      "description": "Shiftfs path source above private directory",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": [
        "800 799 259:2 / / ro,noatime - ext4 /dev/nvme0n1p2 rw",
        "806 800 0:141 / /srv/b rw - shiftfs /work rw"
      ],
      "expected": "Keep",
      "fs": null
    },
    {
      "id": "Y43",
      "description": "The root copy overlaps the checkout even though the idmapped sibling is disjoint",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": [
        "800 799 259:2 / / ro,noatime - ext4 /dev/nvme0n1p2 rw",
        "911 800 259:2 /work/users/u/other /app rw,idmapped - ext4 /dev/nvme0n1p2 rw"
      ],
      "expected": "Keep",
      "fs": null
    },
    {
      "id": "Y44",
      "description": "The root copy and the idmapped ancestor both overlap the canonical checkout",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": [
        "800 799 259:2 / / ro,noatime - ext4 /dev/nvme0n1p2 rw",
        "911 800 259:2 /work /app rw,idmapped - ext4 /dev/nvme0n1p2 rw"
      ],
      "expected": "Keep",
      "fs": {
        "symlinks": {
          "/alias": "/work/users/u",
          "/private/wt": "/srv/wt"
        }
      }
    },
    {
      "id": "Y45",
      "description": "Identical tables with independent checkout alias",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw",
        "911 43 259:2 /work/users/u/repos/wt /app rw - ext4 /dev/nvme0n1p2 rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw",
        "911 43 259:2 /work/users/u/repos/wt /app rw - ext4 /dev/nvme0n1p2 rw"
      ],
      "expected": "Keep",
      "fs": null
    },
    {
      "id": "Y46",
      "description": "Both the plain ancestor bind and the root copy overlap the checkout",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": [
        "800 799 259:2 / / ro,noatime - ext4 /dev/nvme0n1p2 rw",
        "911 800 259:2 /work /app rw - ext4 /dev/nvme0n1p2 rw"
      ],
      "expected": "Keep",
      "fs": null
    },
    {
      "id": "Y47",
      "description": "A plain foreign root copy overlaps the checkout on the same device as the idmapped inspector mount",
      "inspector": ["43 1 259:2 / / rw,idmapped,noatime shared:1 - ext4 /dev/nvme0n1p2 rw"],
      "checkout": "/work/users/u/repos/wt",
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": ["800 799 259:2 / / ro,noatime - ext4 /dev/nvme0n1p2 rw"],
      "expected": "Keep",
      "fs": null
    },
    {
      "id": "Y48",
      "description": "A plain bind of /work on a tmpfs container root includes the checkout",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "foreign_table": [
        "800 799 0:70 / / rw - tmpfs tmpfs rw",
        "811 800 259:2 /work /app rw - ext4 /dev/nvme0n1p2 rw"
      ],
      "fs": null,
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none",
      "expected": "Keep"
    },
    {
      "id": "Y49",
      "description": "A bind of /work/users includes the checkout even at a different mountpoint",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "foreign_table": [
        "800 799 0:70 / / rw - tmpfs tmpfs rw",
        "811 800 259:2 /work/users /shared rw - ext4 /dev/nvme0n1p2 rw"
      ],
      "fs": null,
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none",
      "expected": "Keep"
    },
    {
      "id": "Y50",
      "description": "FUSE allow_other path source under EACCES, no lexical overlap (type undetermined)",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "foreign_table": [
        "900 899 0:70 / / rw - tmpfs tmpfs rw",
        "913 900 0:151 / /pub rw - fuse.sshfs /var/lib/private/x rw,user_id=0,group_id=0,allow_other"
      ],
      "fs": {
        "symlinks": {},
        "missing": [],
        "eacces": ["/var/lib/private"]
      },
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none",
      "expected": "Keep"
    },
    {
      "id": "Y51",
      "description": "overlay lower in foreign coordinates under an EACCES inspector path (/root)",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "foreign_table": [
        "800 799 0:70 / / rw - tmpfs tmpfs rw",
        "811 800 259:2 /work /root/work rw - ext4 /dev/nvme0n1p2 rw",
        "812 800 0:150 / /merged rw - overlay overlay rw,lowerdir=/root/work/users/u/repos,upperdir=/tmp/up,workdir=/tmp/wk"
      ],
      "fs": {
        "symlinks": {},
        "missing": [],
        "eacces": ["/root"]
      },
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none",
      "expected": "Keep"
    },
    {
      "id": "Y52",
      "description": "overlay lower in foreign coordinates colliding with an existing unrelated inspector path",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "foreign_table": [
        "800 799 0:70 / / rw - tmpfs tmpfs rw",
        "811 800 259:2 /work /srv/data rw - ext4 /dev/nvme0n1p2 rw",
        "812 800 0:150 / /merged rw - overlay overlay rw,lowerdir=/srv/data/users/u/repos,upperdir=/tmp/up,workdir=/tmp/wk"
      ],
      "fs": null,
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none",
      "expected": "Keep"
    },
    {
      "id": "Y53",
      "description": "control: overlay lower in foreign coordinates missing in the inspector namespace",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "foreign_table": [
        "800 799 0:70 / / rw - tmpfs tmpfs rw",
        "811 800 259:2 /work /root/work rw - ext4 /dev/nvme0n1p2 rw",
        "812 800 0:150 / /merged rw - overlay overlay rw,lowerdir=/root/work/users/u/repos,upperdir=/tmp/up,workdir=/tmp/wk"
      ],
      "fs": {
        "symlinks": {},
        "missing": ["/root/work"],
        "eacces": []
      },
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none",
      "expected": "Keep"
    },
    {
      "id": "Y54",
      "description": "overlay lowerdir+ in foreign coordinates under EACCES",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "foreign_table": [
        "800 799 0:70 / / rw - tmpfs tmpfs rw",
        "811 800 259:2 /work /root/work rw - ext4 /dev/nvme0n1p2 rw",
        "812 800 0:150 / /merged rw - overlay overlay rw,lowerdir+=/root/work/users/u/repos,upperdir=/tmp/up,workdir=/tmp/wk"
      ],
      "fs": {
        "symlinks": {},
        "missing": [],
        "eacces": ["/root"]
      },
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none",
      "expected": "Keep"
    },
    {
      "id": "Y55",
      "description": "bindfs allow_other, source in foreign coordinates under EACCES",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "foreign_table": [
        "800 799 0:70 / / rw - tmpfs tmpfs rw",
        "811 800 259:2 /work /root/work rw - ext4 /dev/nvme0n1p2 rw",
        "813 800 0:151 / /pub rw - fuse.bindfs /root/work/users/u/repos rw,user_id=0,group_id=0,allow_other"
      ],
      "fs": {
        "symlinks": {},
        "missing": [],
        "eacces": ["/root"]
      },
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none",
      "expected": "Keep"
    },
    {
      "id": "Y56",
      "description": "bindfs allow_other, source in foreign coordinates colliding with an existing path",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "foreign_table": [
        "800 799 0:70 / / rw - tmpfs tmpfs rw",
        "811 800 259:2 /work /srv/data rw - ext4 /dev/nvme0n1p2 rw",
        "813 800 0:151 / /pub rw - fuse.bindfs /srv/data/users/u/repos rw,user_id=0,group_id=0,allow_other"
      ],
      "fs": null,
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none",
      "expected": "Keep"
    },
    {
      "id": "Y57",
      "description": "bindfs without allow_other, foreign coordinates, existing path",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "foreign_table": [
        "800 799 0:70 / / rw - tmpfs tmpfs rw",
        "811 800 259:2 /work /srv/data rw - ext4 /dev/nvme0n1p2 rw",
        "813 800 0:151 / /pub rw - fuse.bindfs /srv/data/users/u/repos rw,user_id=0,group_id=0"
      ],
      "fs": null,
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none",
      "expected": "Keep"
    },
    {
      "id": "Y58",
      "description": "shiftfs source in foreign coordinates, existing path",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "foreign_table": [
        "800 799 0:70 / / rw - tmpfs tmpfs rw",
        "811 800 259:2 /work /srv/data rw - ext4 /dev/nvme0n1p2 rw",
        "814 800 0:152 / /sh rw - shiftfs /srv/data/users/u rw"
      ],
      "fs": null,
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none",
      "expected": "Keep"
    },
    {
      "id": "Y59",
      "description": "The /work bind contains the checkout even though the overlay layer is disjoint",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "foreign_table": [
        "800 799 0:70 / / rw - tmpfs tmpfs rw",
        "811 800 259:2 /work /root/work rw - ext4 /dev/nvme0n1p2 rw",
        "812 800 0:150 / /merged rw - overlay overlay rw,lowerdir=/root/work/other,upperdir=/tmp/up,workdir=/tmp/wk"
      ],
      "fs": {
        "symlinks": {},
        "missing": [],
        "eacces": ["/root"]
      },
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none",
      "expected": "Keep"
    },
    {
      "id": "Y60",
      "description": "The /work bind contains the checkout despite Docker layers on another device",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "foreign_table": [
        "500 499 0:300 / / rw,relatime - overlay overlay rw,lowerdir=/var/lib/docker/overlay2/l/AAA,upperdir=/var/lib/docker/overlay2/ccc/diff,workdir=/var/lib/docker/overlay2/ccc/work",
        "513 500 259:2 /work /host rw - ext4 /dev/nvme0n1p2 rw"
      ],
      "fs": {
        "symlinks": {},
        "missing": [],
        "eacces": ["/var/lib/docker"]
      },
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none",
      "expected": "Keep"
    },
    {
      "inspector": [
        "7058 1 259:2 / / rw,relatime - ext4 /dev/sdz1 rw",
        "1349 7058 0:103 / /t rw,relatime - tmpfs tmpfs rw,mode=755,inode64"
      ],
      "checkout": "/t/work/users/u/repos/wt",
      "foreign_table": [
        "2941 2940 259:2 / / rw,relatime - ext4 /dev/sdz1 rw",
        "6986 2941 0:103 / /t rw,relatime - tmpfs tmpfs rw,mode=755,inode64",
        "6990 2941 0:103 /work /root/work rw,relatime - tmpfs tmpfs rw,mode=755,inode64",
        "6996 2941 0:105 / /merged rw,relatime - overlay overlay rw,lowerdir=/root/work/users/u/repos,upperdir=/s/up,workdir=/s/wk,uuid=on,xino=off,nouserxattr"
      ],
      "fs": {
        "symlinks": {},
        "missing": [],
        "eacces": ["/root"]
      },
      "private_dir": "/t/work/users/u",
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none",
      "id": "Y61",
      "description": "Kernel replay with a private checkout under /t and a foreign lower layer under /root/work",
      "private_verified": true,
      "expected": "Keep"
    },
    {
      "id": "Y62",
      "description": "Only datadir+ translates to a checkout ancestor",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "foreign_table": [
        "800 799 0:70 / / rw - tmpfs tmpfs rw",
        "811 800 259:2 /work /srv/data rw - ext4 /dev/nvme0n1p2 rw",
        "812 800 0:150 / /merged rw - overlay overlay rw,lowerdir+=/elsewhere,datadir+=/srv/data/users/u/repos"
      ],
      "fs": null,
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none",
      "expected": "Keep"
    },
    {
      "id": "Y63",
      "description": "Only upperdir translates to a checkout ancestor",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "foreign_table": [
        "800 799 0:70 / / rw - tmpfs tmpfs rw",
        "811 800 259:2 /work /srv/data rw - ext4 /dev/nvme0n1p2 rw",
        "812 800 0:150 / /merged rw - overlay overlay rw,lowerdir=/elsewhere,upperdir=/srv/data/users/u/repos,workdir=/tmp/wk"
      ],
      "fs": null,
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none",
      "expected": "Keep"
    },
    {
      "id": "Y64",
      "description": "Only workdir translates to a checkout ancestor",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "foreign_table": [
        "800 799 0:70 / / rw - tmpfs tmpfs rw",
        "811 800 259:2 /work /srv/data rw - ext4 /dev/nvme0n1p2 rw",
        "812 800 0:150 / /merged rw - overlay overlay rw,lowerdir=/elsewhere,upperdir=/tmp/up,workdir=/srv/data/users/u/repos"
      ],
      "fs": null,
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none",
      "expected": "Keep"
    },
    {
      "id": "Y65",
      "description": "Synthetic filesystem with a path-valued option on a non-stacking entry",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "foreign_table": [
        "800 799 0:70 / / rw - tmpfs tmpfs rw",
        "811 800 259:2 /work /srv/data rw - ext4 /dev/nvme0n1p2 rw",
        "812 800 0:150 / /view rw - fixturefs none rw,path=/srv/data/users/u/repos"
      ],
      "fs": null,
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none",
      "expected": "Keep"
    },
    {
      "id": "Y66",
      "description": "No foreign mount covers the lower layer",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "foreign_table": ["812 800 0:150 / /merged rw - overlay overlay rw,lowerdir=/elsewhere"],
      "fs": null,
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none",
      "expected": "Keep"
    },
    {
      "id": "Y67",
      "description": "Two unrelated top mounts cover the layer",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "foreign_table": [
        "800 799 0:70 / / rw - tmpfs tmpfs rw",
        "821 800 0:151 / /srv/data rw - tmpfs tmpfs rw",
        "822 800 0:152 / /srv/data rw - tmpfs tmpfs rw",
        "812 800 0:150 / /merged rw - overlay overlay rw,lowerdir=/srv/data/users/u/repos,upperdir=/tmp/up,workdir=/tmp/wk"
      ],
      "fs": null,
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none",
      "expected": "Keep"
    },
    {
      "id": "Y68",
      "description": "S1b: mount the overlay before covering /srv/data with tmpfs. The covered /work bind overlaps the checkout",
      "inspector": [
        "43 1 259:2 / / rw,noatime shared:1 - ext4 /dev/nvme0n1p2 rw",
        "34 43 0:29 / /run rw,nosuid,nodev shared:13 - tmpfs tmpfs rw",
        "52 43 0:25 / /proc rw - proc proc rw"
      ],
      "checkout": "/work/users/u/repos/wt",
      "foreign_table": [
        "800 799 0:70 / / rw - tmpfs tmpfs rw",
        "821 811 0:151 / /srv/data rw - tmpfs tmpfs rw",
        "811 800 259:2 /work /srv/data rw - ext4 /dev/nvme0n1p2 rw",
        "812 800 0:150 / /merged rw - overlay overlay rw,lowerdir=/srv/data/users/u/repos,upperdir=/tmp/up,workdir=/tmp/wk"
      ],
      "fs": null,
      "private_dir": "/work/users/u",
      "private_verified": true,
      "private_mode": "0700",
      "private_owner_matches": true,
      "private_acl": "none",
      "expected": "Keep"
    },
    {
      "id": "Y69",
      "description": "S1: overmount at the bind's mountpoint after the overlay (Y68 shape, EACCES path)",
      "inspector": [
        "9802 1 259:2 / / rw,relatime - ext4 /dev/sdz1 rw",
        "9590 9802 0:298 / /t rw,relatime - tmpfs tmpfs rw,mode=755,inode64"
      ],
      "checkout": "/t/work/users/u/repos/wt",
      "private_dir": "/t/work/users/u",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": [
        "2941 2940 259:2 / / rw,relatime - ext4 /dev/sdz1 rw",
        "9737 2941 0:298 / /t rw,relatime - tmpfs tmpfs rw,mode=755,inode64",
        "9739 2941 0:298 /work /root/work rw,relatime - tmpfs tmpfs rw,mode=755,inode64",
        "9742 2941 0:307 / /m_S1 rw,relatime - overlay overlay rw,lowerdir=/root/work/users/u/repos,upperdir=/s/S1/up,workdir=/s/S1/wk,uuid=on,xino=off,nouserxattr",
        "9747 9739 0:373 / /root/work rw,relatime - tmpfs tmpfs rw,inode64"
      ],
      "expected": "Keep",
      "fs": {
        "symlinks": {},
        "missing": [],
        "eacces": ["/root"]
      }
    },
    {
      "id": "Y70",
      "description": "S2: deeper overmount (/root/work/users) after the overlay",
      "inspector": [
        "9802 1 259:2 / / rw,relatime - ext4 /dev/sdz1 rw",
        "9590 9802 0:298 / /t rw,relatime - tmpfs tmpfs rw,mode=755,inode64"
      ],
      "checkout": "/t/work/users/u/repos/wt",
      "private_dir": "/t/work/users/u",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": [
        "2941 2940 259:2 / / rw,relatime - ext4 /dev/sdz1 rw",
        "9737 2941 0:298 / /t rw,relatime - tmpfs tmpfs rw,mode=755,inode64",
        "9739 2941 0:298 /work /root/work rw,relatime - tmpfs tmpfs rw,mode=755,inode64",
        "9742 2941 0:307 / /m_S2 rw,relatime - overlay overlay rw,lowerdir=/root/work/users/u/repos,upperdir=/s/S2/up,workdir=/s/S2/wk,uuid=on,xino=off,nouserxattr",
        "9747 9739 0:373 / /root/work/users rw,relatime - tmpfs tmpfs rw,inode64"
      ],
      "expected": "Keep",
      "fs": {
        "symlinks": {},
        "missing": [],
        "eacces": ["/root"]
      }
    },
    {
      "id": "Y71",
      "description": "S3: bind moved to /root/w2 after the overlay",
      "inspector": [
        "9802 1 259:2 / / rw,relatime - ext4 /dev/sdz1 rw",
        "9590 9802 0:298 / /t rw,relatime - tmpfs tmpfs rw,mode=755,inode64"
      ],
      "checkout": "/t/work/users/u/repos/wt",
      "private_dir": "/t/work/users/u",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": [
        "2941 2940 259:2 / / rw,relatime - ext4 /dev/sdz1 rw",
        "9737 2941 0:298 / /t rw,relatime - tmpfs tmpfs rw,mode=755,inode64",
        "9739 2941 0:298 /work /root/w2 rw,relatime - tmpfs tmpfs rw,mode=755,inode64",
        "9742 2941 0:307 / /m_S3 rw,relatime - overlay overlay rw,lowerdir=/root/work/users/u/repos,upperdir=/s/S3/up,workdir=/s/S3/wk,uuid=on,xino=off,nouserxattr"
      ],
      "expected": "Keep",
      "fs": {
        "symlinks": {},
        "missing": [],
        "eacces": ["/root"]
      }
    },
    {
      "id": "Y72",
      "description": "S4: layer string /root/lnk4 is an absolute symlink to /root/work/users/u/repos (untraversable for the inspector)",
      "inspector": [
        "9802 1 259:2 / / rw,relatime - ext4 /dev/sdz1 rw",
        "9590 9802 0:298 / /t rw,relatime - tmpfs tmpfs rw,mode=755,inode64"
      ],
      "checkout": "/t/work/users/u/repos/wt",
      "private_dir": "/t/work/users/u",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": [
        "2941 2940 259:2 / / rw,relatime - ext4 /dev/sdz1 rw",
        "9737 2941 0:298 / /t rw,relatime - tmpfs tmpfs rw,mode=755,inode64",
        "9739 2941 0:298 /work /root/work rw,relatime - tmpfs tmpfs rw,mode=755,inode64",
        "9742 2941 0:307 / /m_S4 rw,relatime - overlay overlay rw,lowerdir=/root/lnk4,upperdir=/s/S4/up,workdir=/s/S4/wk,uuid=on,xino=off,nouserxattr"
      ],
      "expected": "Keep",
      "fs": {
        "symlinks": {},
        "missing": [],
        "eacces": ["/root"]
      }
    },
    {
      "id": "Y73",
      "description": "S5: layer string /t/lnk5 on the checkout device is a symlink to the foreign-only /root/work/users/u/repos",
      "inspector": [
        "9802 1 259:2 / / rw,relatime - ext4 /dev/sdz1 rw",
        "9590 9802 0:298 / /t rw,relatime - tmpfs tmpfs rw,mode=755,inode64"
      ],
      "checkout": "/t/work/users/u/repos/wt",
      "private_dir": "/t/work/users/u",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": [
        "2941 2940 259:2 / / rw,relatime - ext4 /dev/sdz1 rw",
        "9737 2941 0:298 / /t rw,relatime - tmpfs tmpfs rw,mode=755,inode64",
        "9739 2941 0:298 /work /root/work rw,relatime - tmpfs tmpfs rw,mode=755,inode64",
        "9742 2941 0:307 / /m_S5 rw,relatime - overlay overlay rw,lowerdir=/t/lnk5,upperdir=/s/S5/up,workdir=/s/S5/wk,uuid=on,xino=off,nouserxattr"
      ],
      "expected": "Keep",
      "fs": {
        "symlinks": {
          "/t/lnk5": "/root/work/users/u/repos"
        },
        "missing": [],
        "eacces": ["/root"]
      }
    },
    {
      "id": "Y74",
      "description": "S7: bind lazily unmounted after the overlay",
      "inspector": [
        "9802 1 259:2 / / rw,relatime - ext4 /dev/sdz1 rw",
        "9590 9802 0:298 / /t rw,relatime - tmpfs tmpfs rw,mode=755,inode64"
      ],
      "checkout": "/t/work/users/u/repos/wt",
      "private_dir": "/t/work/users/u",
      "private_verified": true,
      "private_owner_matches": true,
      "private_acl": "none",
      "private_mode": "0700",
      "foreign_table": [
        "2941 2940 259:2 / / rw,relatime - ext4 /dev/sdz1 rw",
        "6866 2941 0:298 / /t rw,relatime - tmpfs tmpfs rw,mode=755,inode64",
        "9672 2941 0:307 / /m_S7 rw,relatime - overlay overlay rw,lowerdir=/root/work/users/u/repos,upperdir=/s/S7/up,workdir=/s/S7/wk,uuid=on,xino=off,nouserxattr"
      ],
      "expected": "Keep",
      "fs": {
        "symlinks": {},
        "missing": [],
        "eacces": ["/root"]
      }
    }
  ]
}
```
