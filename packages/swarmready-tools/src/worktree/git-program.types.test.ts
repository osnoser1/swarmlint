import type { ResolvedProgram } from "./git-program.ts";
import {
  inspectGit,
  inspectGitInput,
  inspectGithub,
  discoverGit,
  observe,
  launchObserver,
  inspectRemote,
  superviseIdentity,
  superviseNode,
  transportConfig,
} from "./git.ts";
import { superviseProcess } from "./supervise-process.ts";

// Compile these calls to enforce the resolver boundary. They are never invoked.
export function rejectsProgramNames(node: ResolvedProgram): void {
  // @ts-expect-error -- A process scan takes a resolver-issued runtime.
  launchObserver("node", [], "pipe");
  // @ts-expect-error -- Supervision must preserve the launch boundary.
  void superviseProcess("node", []);
  // @ts-expect-error -- An inspection tool takes a resolver-issued program.
  observe("getfacl", [], 2000);
  // @ts-expect-error -- A Git inspection takes a resolver-issued program.
  void inspectGit("git", "/", []);
  // @ts-expect-error -- Input and discovery must use the same resolver.
  void inspectGitInput("git", "/", [], "");
  // @ts-expect-error -- Only undefined requests unconfirmed discovery.
  void discoverGit("git", "/", "/", "registrations");
  // @ts-expect-error -- A forge inspection takes a resolver-issued program.
  void inspectGithub("gh", [], 2000);
  // @ts-expect-error -- A remote inspection takes a resolver-issued program.
  void inspectRemote("git", "/", [], 2000);
  // @ts-expect-error -- A transport config inspection takes a resolver-issued program.
  void transportConfig("git", "/", []);
  // @ts-expect-error -- A supervised child takes a resolver-issued program.
  void superviseNode("git", "", []);
  // @ts-expect-error -- A supervised identity check takes resolver-issued programs.
  void superviseIdentity(node, "git", "", []);
  // @ts-expect-error -- The identity worker runtime also needs a handle.
  void superviseIdentity("node", node, "", []);
}
