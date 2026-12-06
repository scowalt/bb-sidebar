import { describe, expect, it } from "vitest";
import { makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import plugin from "./server";
import { createFakePluginHost, disposers, projectThread, projectsWith, type ProjectThread } from "./test-server";

/** The sidebar's server over a project list the test can change between calls. */
async function loadWith(initial: ProjectThread[]) {
  let threads = initial;
  const { bb, harness } = createFakePluginHost({
    pluginId: "bb-sidebar",
    sdk: {
      projects: { list: async () => projectsWith(threads) },
      threads: {
        get: async ({ threadId }) => makeThreadResponse({ id: threadId }),
        unpin: async ({ threadId }) => makeThreadResponse({ id: threadId }),
        events: { list: async () => [] },
      },
    },
  });
  await plugin(bb);
  disposers.push(() => harness.lifecycle.dispose());
  const cli = async (args: string[]) => (await harness.behavior.runCli(args, { threadId: "sms" })).stdout;
  const listed = async () =>
    (
      JSON.parse(await cli(["list", "--all", "--json"])) as {
        threads: { threadId: string; shelf: string; parkMode: string | null }[];
      }
    ).threads;
  const rows = async () =>
    ((await harness.behavior.callRpc("listLifecycle", {})) as { rows: { threadId: string; parkMode?: unknown }[] })
      .rows;
  return {
    harness,
    cli,
    listed,
    rows,
    set: (next: ProjectThread[]) => {
      threads = next;
    },
  };
}

describe("a permanent park", () => {
  it("stays parked while a new message runs a turn, and survives the turn starting", async () => {
    const server = await loadWith([projectThread({ id: "sms" })]);
    expect(await server.cli(["park", "--permanent"])).toBe("parked sms permanently\n");
    server.set([projectThread({ id: "sms", status: "active", latestAttentionAt: 5_000_000_000_000 })]);
    await server.harness.behavior.emitThreadEvent("thread.active", { thread: makeThreadResponse({ id: "sms" }) });

    expect(await server.rows()).toMatchObject([{ threadId: "sms", parkMode: "permanent" }]);
    expect(await server.listed()).toMatchObject([{ threadId: "sms", shelf: "parked", parkMode: "permanent" }]);
    expect(await server.cli(["list", "--all"])).toMatch(/^sms\tparked permanently\t/);
  });

  it.each<[string, Partial<ProjectThread>]>([
    ["a failed turn", { status: "error" }],
    ["a pending question", { hasPendingInteraction: true }],
    ["a failed queued send", { queuedWork: "failed" }],
  ])("shows in Active during %s, then returns to Parked on its own", async (_, failure) => {
    const server = await loadWith([projectThread({ id: "sms" })]);
    await server.cli(["park", "--permanent"]);
    server.set([projectThread({ id: "sms", ...failure })]);
    expect(await server.listed()).toMatchObject([{ shelf: "active", parkMode: "permanent" }]);
    expect(await server.cli(["list", "--all"])).toMatch(/^sms\tactive \(parked permanently\)\t/);

    server.set([projectThread({ id: "sms", status: "active" })]);
    expect(await server.listed()).toMatchObject([{ shelf: "parked" }]);
  });

  it.each<[string, Partial<ProjectThread>]>([
    ["a failed turn", { status: "error" }],
    ["a failed queued send", { queuedWork: "failed" }],
  ])("shows its tree in Active while a grandchild has %s, then returns to Parked", async (_, failure) => {
    const tree = (leaf: Partial<ProjectThread>) => [
      projectThread({ id: "sms" }),
      projectThread({ id: "kid", parentThreadId: "sms" }),
      projectThread({ id: "grandkid", parentThreadId: "kid", ...leaf }),
    ];
    const server = await loadWith(tree({}));
    await server.cli(["park", "--permanent"]);
    const shelves = async () =>
      Object.fromEntries((await server.listed()).map((thread) => [thread.threadId, thread.shelf]));

    server.set(tree(failure));
    expect(await shelves()).toEqual({ sms: "active", kid: "active", grandkid: "active" });
    expect(await server.cli(["list", "--all"])).toMatch(/^sms\tactive \(parked permanently\)\t/m);

    // Work and unread replies in the tree still leave it parked.
    server.set(tree({ status: "active", latestAttentionAt: 5_000_000_000_000 }));
    expect(await shelves()).toEqual({ sms: "parked", kid: "parked", grandkid: "parked" });
  });

  it("ends with Resume, even while a failure shows it in Active", async () => {
    const server = await loadWith([projectThread({ id: "sms", status: "error" })]);
    await server.cli(["park", "--permanent"]);
    expect(await server.cli(["resume"])).toBe("resumed sms\n");
    expect(await server.rows()).toEqual([expect.not.objectContaining({ parkMode: expect.anything() })]);

    server.set([projectThread({ id: "sms" })]);
    expect(await server.listed()).toMatchObject([{ shelf: "active", parkMode: null }]);
  });

  it("is kept when a child starts work, while an ordinary parked parent wakes", async () => {
    const server = await loadWith([projectThread({ id: "sms" }), projectThread({ id: "waiting" })]);
    await server.harness.behavior.callRpc("park", { threadId: "sms", mode: "permanent" });
    await server.harness.behavior.callRpc("park", { threadId: "waiting" });
    for (const parentThreadId of ["sms", "waiting"]) {
      await server.harness.behavior.emitThreadEvent("thread.active", {
        thread: makeThreadResponse({ id: `child-of-${parentThreadId}`, parentThreadId }),
      });
    }
    expect(await server.rows()).toMatchObject([{ threadId: "sms", parkMode: "permanent" }]);
  });

  it("leaves an ordinary park waiting on activity", async () => {
    const server = await loadWith([projectThread({ id: "sms" })]);
    expect(await server.cli(["park"])).toBe("parked sms\n");
    expect(await server.rows()).toMatchObject([{ threadId: "sms", parkMode: "until-activity" }]);
    expect(await server.cli(["list", "--all"])).toMatch(/^sms\tparked\t/);
    await server.harness.behavior.emitThreadEvent("thread.active", { thread: makeThreadResponse({ id: "sms" }) });
    expect(await server.rows()).toEqual([]);
  });
});
