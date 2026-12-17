# Linux checkout process inspection

This is the public summary of the [design review for #423](https://github.com/swarm-ax/swarmready/issues/423#issuecomment-7792725450). A process can use a checkout without ever seeing its original path. For example, binding only the checkout’s `src` directory at `/app` hides the checkout root from an ancestor walk.

## Findings and decisions

- **B1. Overlay layers.** Resolve absolute lower, data, upper and work directories against the inspector and mounting namespace. A reference under an overlay with a relative or unknown layer keeps the checkout.
- **B2. Detached mounts.** Compare each live procfs link’s device and inode with the path under the inspector or task root. Retry once. An unresolved identity on the checkout device keeps it.
- **B3. Inherited files.** Match references against translations from every observed namespace. A process can retain a descriptor across a root change.
- **B4. Chroot.** Read one table per namespace from a task at its root when possible. Shift mountpoints by the reader’s root when only a partial chroot view exists. Verify identities in both coordinate systems. Retry a changing table once.
- **B5. Process roots.** Inspect each task’s root and working directory. Inspect descriptors, the executable and file mappings on the leader or on surviving tasks when the leader has exited.
- **B6. Mappings.** A library loaded from the checkout can remain mapped after its descriptor closes. Apply the unreadable-process policy to mapping failures too.
- **B7. NFS.** A second mount with the same device or server and export keeps the checkout even without a reference. Include the mountpoint in the diagnostic.
- **B8. Namespace visibility.** Inspect readable tasks across namespaces independently of container checks.

## Verification and limits

The numbered cases in [the process fixtures](ownership.process.test.ts) supply procfs data without privileges. The kernel test runs only on Linux as root with private bind mounts available. The idle control reaches the next gate. An inventory result of `inspection-incomplete` still keeps the checkout.

An inotify watch, an interpreted script without a retained file reference, and an unreferenced mount can escape this check. A worker with its own descriptor table can also hold a file invisible to its live leader. Inspection cannot prevent a new process or mount appearing after the scan.
