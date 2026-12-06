import { expect } from "@playwright/test";
import { seed, seededTest as test } from "./seeds.mjs";
import { join } from "node:path";
import { cli, expand, fixture, link, menu, open, reset, rpc, shelf } from "./helpers.mjs";

const parkMode = async (request, threadId) =>
  (await rpc(request, "listLifecycle")).rows.find((row) => row.threadId === threadId)?.parkMode;

test("a thread parked permanently while it works stays on Parked through its next turn", async ({
  page,
  request,
}, testInfo) => {
  // Two real turns: the seed's first one and the one a new message starts.
  test.setTimeout(120_000);
  await reset(request);
  await open(page);
  const title = "Texts from a bridge";
  // Parked from its own Active row while its first turn runs, which an ordinary park refuses.
  const thread = await seed(title, {
    whileRunning: async () => {
      const actions = await menu(page, title);
      await expect(actions.getByRole("menuitem", { name: "Park thread", exact: true })).toHaveCount(0);
      const item = actions.getByRole("menuitem", { name: "Park permanently", exact: true });
      await expect(item).toBeVisible();
      await item.hover();
      await actions.screenshot({ path: testInfo.outputPath("menu.png") });
      await item.click();
      await expand(page, "Parked");
      await expect(link(page, title, "Parked")).toBeVisible();
    },
  });
  try {
    expect(await parkMode(request, thread.id)).toBe("permanent");
    // A new message runs a turn, as the bridge's next text does.
    await cli(["thread", "tell", thread.id, "Another text"]);
    await cli(["thread", "wait", thread.id, "--status", "active", "--timeout", "30s"]);
    await expect(link(page, title, "Parked")).toBeVisible();
    await expect(link(page, title)).toHaveCount(0);
    expect(await parkMode(request, thread.id)).toBe("permanent");
    await page.screenshot({ path: testInfo.outputPath("parked-while-working.png") });
    await cli(["thread", "stop", thread.id]);
    await cli(["thread", "wait", thread.id, "--status", "idle", "--timeout", "30s"]);
    await expect(link(page, title, "Parked")).toBeVisible();
    await expect(link(page, title)).toHaveCount(0);

    await (await menu(page, title, "Parked")).getByRole("menuitem", { name: "Resume", exact: true }).click();
    await expect(link(page, title)).toBeVisible();
    expect(await parkMode(request, thread.id)).toBeUndefined();
  } finally {
    await cli(["thread", "delete", thread.id, "--yes"]);
  }
});

test("a child's failed turn shows a permanently parked parent in Active until the child runs again", async ({
  page,
  request,
}, testInfo) => {
  test.setTimeout(120_000);
  await reset(request);
  await open(page);
  const title = "Bridge with a subagent";
  const parent = await seed(title);
  let childId;
  try {
    await rpc(request, "park", { threadId: parent.id, mode: "permanent" });
    await expand(page, "Parked");
    await expect(link(page, title, "Parked")).toBeVisible();

    // The scratch model endpoint rejects this prompt, so the child's turn fails.
    const child = await cli([
      "thread",
      "spawn",
      "--project",
      fixture.projectId,
      "--title",
      "Failing subagent",
      "--prompt",
      "FAIL_FIXTURE_TURN",
      "--provider",
      "codex",
      "--model",
      "gpt-5",
      "--environment",
      join(fixture.env.BB_DATA_DIR, "repo"),
      "--parent-thread",
      parent.id,
    ]);
    childId = child.id ?? child.thread?.id;
    await cli(["thread", "wait", childId, "--status", "error", "--timeout", "60s"]);
    await expect(link(page, title)).toBeVisible();
    await expect(link(page, title, "Parked")).toHaveCount(0);
    expect(await parkMode(request, parent.id)).toBe("permanent");
    // bb gives a child no unread indicator; the parent's badge still marks the failure.
    const badge = shelf(page, "Active")
      .getByRole("listitem")
      .filter({ has: page.getByRole("link", { name: title, exact: true }) })
      .getByRole("button", { name: "1 child thread, 1 failed", exact: true });
    await expect(badge).toHaveAttribute("data-child-status", "failed");
    await page.screenshot({ path: testInfo.outputPath("failed-child-badge.png") });

    // Its next turn clears the failure, and the tree goes back to Parked while it runs.
    await cli(["thread", "tell", childId, "RECOVER_FIXTURE_TURN"]);
    await cli(["thread", "wait", childId, "--status", "active", "--timeout", "30s"]);
    await expect(link(page, title, "Parked")).toBeVisible();
    await expect(link(page, title)).toHaveCount(0);
    await cli(["thread", "stop", childId]);
    await cli(["thread", "wait", childId, "--status", "idle", "--timeout", "30s"]);
    await expect(link(page, title, "Parked")).toBeVisible();
  } finally {
    if (childId) await cli(["thread", "delete", childId, "--yes"]);
    await cli(["thread", "delete", parent.id, "--yes"]);
  }
});
