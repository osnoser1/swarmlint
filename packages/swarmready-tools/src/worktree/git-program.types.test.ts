import type { ResolvedProgram } from "./git-program.ts";
import {
  adapter,
  inspectGit,
  inspectGitInput,
  inspectGithub,
  discoverGit,
  flockFd,
  observe,
  launchObserver,
  inspectRemote,
  superviseIdentity,
  superviseMutator,
  superviseNode,
  transportConfig,
} from "./git.ts";
import { superviseProcess } from "./supervise-process.ts";

const forgedSymbol = Symbol("resolved");

// Compile these calls to enforce the resolver boundary. They are never invoked.
export function rejectsProgramNames(node: ResolvedProgram): void {
  // @ts-expect-error -- A process scan takes a resolver-issued runtime.
  launchObserver("node", [], "pipe");
  // @ts-expect-error -- Supervision must preserve the launch boundary.
  void superviseProcess("node", []);
  // @ts-expect-error -- An inspection tool takes a resolver-issued program.
  observe("getfacl", [], 2000);
  // @ts-expect-error -- An ownership adapter takes a resolver-issued program (#591).
  void adapter("node", [], 2000);
  // @ts-expect-error -- An ownership adapter rejects forged handles (#591).
  void adapter({ [forgedSymbol]: true as const }, [], 2000);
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
  // @ts-expect-error -- flock takes a fixed-path resolver-issued program.
  void flockFd("/usr/bin/flock", 3, "exclusive");
  // @ts-expect-error -- superviseMutator takes a resolver-issued program.
  void superviseMutator("git", [], { cwd: "/", env: process.env, timeoutMs: 1000 });
  // @ts-expect-error -- superviseMutator rejects forged handles.
  void superviseMutator({ [forgedSymbol]: true as const }, [], {
    cwd: "/",
    env: process.env,
    timeoutMs: 1000,
  });
}

// Only a Git selection issues a Git program. A shell or a resolved program
// that happens to run Git is not one.
export function rejectsOtherPrograms(program: ResolvedProgram): void {
  // @ts-expect-error -- Git inspection takes the pass's Git selection.
  void inspectGit(program, "/", []);
  // @ts-expect-error -- Input inspection takes the pass's Git selection.
  void inspectGitInput(program, "/", [], "");
  // @ts-expect-error -- Discovery takes the pass's Git selection or undefined.
  void discoverGit(program, "/", "/", "registrations");
  // @ts-expect-error -- Transport configuration takes the pass's Git selection.
  void transportConfig(program, "/", []);
  // @ts-expect-error -- Remote inspection takes the pass's Git selection.
  void inspectRemote(program, "/", [], 2000);
  // @ts-expect-error -- The identity worker's Git is the pass's Git selection.
  void superviseIdentity(program, program, "", []);
}
