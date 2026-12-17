# Recovery

Read `error.nextAction` for the affected path or command. The table omits the `EVIDENCE_` prefix.

| Code                                                                 | Recovery                                                                                                     |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| USAGE, CONFIG                                                        | Correct the indicated argument or setting before retrying.                                                   |
| UNSUPPORTED_OS, UNSUPPORTED_FILESYSTEM, UNSAFE_ROOT, DEVICE_MISMATCH | Use Linux or macOS and a private local root outside Git, with all store directories on one device.           |
| RESTRICTED                                                           | Follow the rule's guidance in `nextAction`. If none is available, submit a sanitized copy or omit the file.  |
| INVALID_INPUT, RUN_TOO_LARGE                                         | Stage stable regular files under one base and split large inputs. For extraction choose a fresh destination. |
| RUN_NOT_FOUND, PIN_NOT_FOUND                                         | Check the host, repo and ID against the original response. Regenerate expired evidence.                      |
| INVALID_RUN                                                          | Read `data.issues` when available. Restore trusted bytes or regenerate and cite a new ref.                   |
| IDEMPOTENCY_MISMATCH                                                 | Replay the original arguments or use a fresh key for a new request.                                          |
| IN_PROGRESS, LOCK_TIMEOUT                                            | Let the active operation finish and retry with the same key.                                                 |
| RECOVERY_REQUIRED, IO                                                | Check permissions and preview reconciliation as described in [maintenance](maintenance.md).                  |
| DISK_HEADROOM                                                        | Inspect capacity and review a prune report before freeing space.                                             |
| CANCELLED, PRODUCER_FAILED                                           | Resolve the cancellation or producer failure and check for a committed run before retrying.                  |
| RESOLVER_FAILED                                                      | Inspect maintenance issues even on exit 0. Repair the resolver and repeat the pass.                          |

For a manual single-file override, obtain the owner's explicit approval for
that specific file and cite it in the reason.
