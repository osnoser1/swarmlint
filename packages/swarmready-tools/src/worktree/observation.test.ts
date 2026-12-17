import assert from "node:assert/strict";
import { test } from "node:test";

import * as observation from "./observation.ts";

const busy = "WL-checkout-process ";
const self = String(process.pid);
const other = self === "2149" ? "2148" : "2149";
function fixture({
  status = "NSpid:\t" + self,
  options = "rw",
  init = true,
  denied = "",
  namespace = "pid:[4026531836]",
} = {}) {
  function check(path: string) {
    if (path === denied) throw Object.assign(new Error(), { code: "EACCES" });
  }
  return {
    stat: () => ({ dev: 1n, ino: 2n }),
    read: (path: string) =>
      path.endsWith("status")
        ? status
        : path.endsWith("/stat")
          ? "1 (w) S 1 1 1 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 100 0 0\n"
          : "10 1 8:1 / / rw - ext4 disk rw\n52 43 0:25 / /proc rw,nosuid - proc proc " +
            options +
            "\n",
    list: (path: string) => {
      check(path);
      if (path.endsWith("/task")) return [path.split("/")[2] ?? ""];
      return path === "/proc" ? [self, other, ...(init ? ["1"] : [])] : ["5"];
    },
    link: (path: string) => {
      check(path);
      if (path.endsWith("/root")) return "/";
      return path.endsWith("ns/pid") ? namespace : path.endsWith("cwd") ? "/tmp" : "/checkout/open";
    },
  };
}
for (const [name, settings] of Object.entries({
  "nested NSpid": { status: "NSpid:\t2000\t" + self },
  "remounted PID namespace": { namespace: "pid:[4026533000]" },
  "init absent": { init: false },
  "status missing NSpid": { status: "" },
  "hidepid numeric": { options: "rw,hidepid=2" },
  "hidepid invisible": { options: "rw,hidepid=invisible" },
  "subset pid": { options: "rw,subset=pid" },
  "same user cwd EACCES": { denied: "/proc/" + other + "/task/" + other + "/cwd" },
  "same user fd EACCES": { denied: "/proc/" + other + "/task/" + other + "/fd" },
  "same user fd link EACCES": { denied: "/proc/" + other + "/task/" + other + "/fd/5" },
}))
  void test(busy + name, () =>
    assert.equal(observation.linuxPaths(fixture(settings)).complete, false),
  );
void test(busy + "Linux complete view includes descriptors", () => {
  const result = observation.linuxPaths(fixture({ options: "rw,hidepid=off" }));
  assert.ok(result.complete);
  assert.ok(result.paths.includes("/checkout/open"));
});
// Recorded lsof -F0pn field boundaries, with fixture paths.
const lsof = "p2149\0\nn/\0\nn/checkout/sub\0\nn/checkout/open\0\n";
for (const missing of [true, false])
  void test(busy + "macOS " + (missing ? "silently omitted PID" : "recorded lsof fields"), () => {
    const result = observation.macPaths((argv) =>
      argv[0] === "/bin/ps"
        ? {
            pid: 2999,
            output:
              "  2149\n " +
              self +
              "\n2999\n" +
              (missing ? (self === "3000" ? "3002\n" : "3000\n") : ""),
          }
        : { pid: 3001, output: lsof },
    );
    assert.deepEqual(result.paths, ["/", "/checkout/sub", "/checkout/open"]);
    assert.equal(result.complete, !missing);
  });

for (const [name, info] of [
  ["stacked procfs", "52 43 0:25 / /proc rw - proc proc rw\n53 43 0:25 / /proc rw - proc proc rw"],
  ["wrong mount type", "52 43 0:25 / /proc rw - tmpfs tmpfs rw"],
] as const)
  void test(busy + name, () => {
    const fs = fixture();
    assert.equal(
      observation.linuxPaths({
        ...fs,
        read: (path) => (path.endsWith("mountinfo") ? info : fs.read(path)),
      }).complete,
      false,
    );
  });
void test(busy + "macOS reports permission denied", () => {
  assert.equal(
    observation.macPaths((argv) => ({
      pid: 2999,
      output: argv[0] === "/bin/ps" ? "2149\n" : lsof + "n/hidden (Permission denied)\0\n",
    })).complete,
    false,
  );
});

void test(busy + "re-entry closes inherited descriptors before parsing the scan", () => {
  const closed: number[] = [];
  assert.throws(
    () =>
      observation.writeProcessScan(["{"], {
        list: () => ["2", "3"],
        flags: () => "flags:\t01\n",
        close: (fd: number) => closed.push(fd),
      }),
    SyntaxError,
  );
  assert.deepEqual(closed, [3]);
});

void test(busy + "writeProcessScan rejects mismatched --mounts admin count (F4)", () => {
  assert.throws(
    () =>
      observation.writeProcessScan([
        "null",
        "--mounts",
        JSON.stringify([["/admin-only-one"], []]),
        "/target-one",
        "/target-two",
      ]),
    SyntaxError,
  );
});
