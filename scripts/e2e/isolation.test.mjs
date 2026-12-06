import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createIsolationGuard, outsideConnections, protectedFiles, scratchHome } from "./isolation.mjs";

const realLsof = execFileSync("sh", ["-c", "command -v lsof"], { encoding: "utf8" }).trim();

// Real lsof, plus the warnings lsof prints on hosts with snapd unless -w is passed.
const lsofShim = `#!/bin/sh
if [ -n "$LSOF_FAIL" ]; then echo "lsof: illegal process ID: x" >&2; exit 1; fi
case " $* " in *" -w "*) ;; *)
  echo "lsof: WARNING: can't stat() tmpfs file system /run/snapd/ns" >&2
  echo "      Output information may be incomplete." >&2 ;;
esac
exec ${realLsof} "$@"
`;

async function guardSleepingChild(extraEnv) {
  const root = mkdtempSync("/tmp/bb-sidebar-guard-test-");
  const scratch = join(root, "scratch");
  const bin = join(root, "bin");
  mkdirSync(join(scratch, "home"), { recursive: true });
  mkdirSync(join(root, "real-home"));
  mkdirSync(bin);
  writeFileSync(join(bin, "lsof"), lsofShim);
  chmodSync(join(bin, "lsof"), 0o755);
  const child = spawn("sleep", ["30"], { env: { PATH: process.env.PATH, HOME: join(scratch, "home") } });
  try {
    const env = { PATH: `${bin}:${process.env.PATH}`, ...extraEnv };
    const guard = createIsolationGuard(child.pid, scratch, env, join(root, "log.jsonl"), join(root, "real-home"));
    await guard("monitor");
  } finally {
    child.kill();
    rmSync(root, { recursive: true, force: true });
  }
}

test("lsof warnings on an empty scan do not fail the guard", async () => {
  await guardSleepingChild({});
});

test("a real lsof error still fails the guard", async () => {
  await assert.rejects(guardSleepingChild({ LSOF_FAIL: "1" }), /Isolation inspection failed: lsof: 1/);
});

test("established TCP peers must be loopback, for IPv4 and IPv6", () => {
  assert.deepEqual(outsideConnections("p42\nn127.0.0.1:5000->127.0.0.2:5001\nn[::1]:5000->[::1]:5001\n"), []);
  assert.deepEqual(outsideConnections("p42\nn127.0.0.1:5000->203.0.113.2:443\np43\nn[::1]:5000->[2001:db8::1]:443\n"), [
    { pid: 42, remote: "203.0.113.2:443" },
    { pid: 43, remote: "[2001:db8::1]:443" },
  ]);
  assert.throws(() => outsideConnections("p42\nnsocket peer unavailable\n"), /Cannot inspect/);
});

test("HOME must resolve inside scratch, including symlinks and prefix collisions", () => {
  const root = mkdtempSync("/tmp/bb-sidebar-guard-test-");
  const scratch = join(root, "scratch");
  const home = join(scratch, "home");
  const outside = join(root, "scratch-other");
  mkdirSync(home, { recursive: true });
  mkdirSync(outside);
  symlinkSync(outside, join(scratch, "escaped"));
  try {
    assert.doesNotThrow(() => scratchHome(home, scratch));
    assert.throws(() => scratchHome(outside, scratch), /outside scratch/);
    assert.throws(() => scratchHome(join(scratch, "escaped"), scratch), /outside scratch/);
    assert.throws(() => scratchHome(undefined, scratch), /missing HOME/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("open files reject protected roots but not similarly named directories", () => {
  assert.deepEqual(
    protectedFiles("p42\nf1\nn/real/.codex/state.sqlite\nn/real/.bb/db (deleted)\nn/real/.bb-other/cache\n", [
      "/real/.codex",
      "/real/.bb",
    ]),
    [
      { pid: 42, path: "/real/.codex/state.sqlite" },
      { pid: 42, path: "/real/.bb/db" },
    ],
  );
});
