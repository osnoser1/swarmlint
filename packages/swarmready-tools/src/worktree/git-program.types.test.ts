import type { ResolvedProgram } from "./git-program.ts";
import {
  inspectGit,
  observe,
  launchObserver,
  inspectRemote,
  superviseIdentity,
  superviseNode,
  transportConfig,
} from "./git.ts";

// Compile these calls to enforce the resolver boundary. They are never invoked.
export function rejectsProgramNames(node: ResolvedProgram): void {
  // @ts-expect-error -- A process scan takes a resolver-issued runtime.
  launchObserver("node", [], "pipe");
  // @ts-expect-error -- An inspection tool takes a resolver-issued program.
  observe("getfacl", [], 2000);
  // @ts-expect-error -- A Git inspection takes a resolver-issued program.
  inspectGit("git", "/", []);
  // @ts-expect-error -- A remote inspection takes a resolver-issued program.
  void inspectRemote("git", "/", [], 2000);
  // @ts-expect-error -- A transport config inspection takes a resolver-issued program.
  transportConfig("git", "/", []);
  // @ts-expect-error -- A supervised child takes a resolver-issued program.
  superviseNode("git", "", []);
  // @ts-expect-error -- A supervised identity check takes resolver-issued programs.
  superviseIdentity(node, "git", "", []);
}
