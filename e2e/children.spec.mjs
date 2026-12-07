import { expect } from "@playwright/test";
import { join } from "node:path";
import { seed, seededTest as test } from "./seeds.mjs";
import { cli, fixture, rpc, shelf, link, menu, reset, open } from "./helpers.mjs";

test("parent child-thread chip expands and collapses its children", async ({ page, request, family }) => {
  await reset(request);
  await open(page);
  const { parent, children } = family;
  expect((await cli(["thread", "get", parent.id])).thread.status).toBe("idle");
  for (const child of children) {
    // Ownership notifications can start a parent turn asynchronously. This
    // family's parent is disposable so those turns cannot affect later tests.
    await (await menu(page, child.title)).getByRole("menuitem", { name: "Parent", exact: true }).hover();
    await page.getByRole("menuitemradio", { name: parent.title, exact: true }).click();
    await expect.poll(async () => (await cli(["thread", "get", child.id])).thread.parentThreadId).toBe(parent.id);
    await expect(link(page, child.title)).toHaveCount(0);
  }
  const row = shelf(page, "Active")
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { name: parent.title, exact: true }) });
  const chip = row.getByRole("button", { name: /^2 child threads/ });
  await expect(chip).toBeVisible();
  await expect(chip).toHaveAttribute("aria-expanded", "false");
  await chip.click();
  await expect(chip).toHaveAttribute("aria-expanded", "true");
  const childList = row.getByRole("list", { name: "Child threads", exact: true });
  await expect(childList).toBeVisible();
  await expect(childList.getByRole("link")).toHaveCount(2);
  for (const { title } of children)
    await expect(childList.getByRole("link", { name: new RegExp(title) })).toBeVisible();
  await chip.click();
  await expect(chip).toHaveAttribute("aria-expanded", "false");
  await expect(childList).toBeHidden();

  // Settling folds the children; the chip on the Settled row expands them
  // again with a real click, above the row's full-bleed link.
  await chip.click();
  await expect(chip).toHaveAttribute("aria-expanded", "true");
  await rpc(request, "settle", { threadId: parent.id });
  const settled = shelf(page, "Settled");
  const header = settled.getByRole("button", { name: /^Settled/ });
  if ((await header.getAttribute("aria-expanded")) === "false") await header.click();
  const settledRow = settled
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { name: new RegExp(parent.title), exact: false }) })
    .first();
  const settledChip = settledRow.getByRole("button", { name: /^2 child threads/ });
  await expect(settledChip).toHaveAttribute("aria-expanded", "false");
  await settledChip.click();
  await expect(settledChip).toHaveAttribute("aria-expanded", "true");
  const settledChildren = settledRow.getByRole("list", { name: "Child threads", exact: true });
  for (const { title } of children)
    await expect(settledChildren.getByRole("link", { name: new RegExp(title) })).toBeVisible();
});

test("a child's failed turn reads Failed in its row until its next turn", async ({ page, request }, testInfo) => {
  test.setTimeout(120_000);
  await reset(request);
  await open(page);
  const parent = await seed("Parent of a failing subagent");
  let childId;
  try {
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
    // Under cli()'s 30 s limit, so bb's own timeout reports a slow turn.
    await cli(["thread", "wait", childId, "--status", "error", "--timeout", "25s"]);
    const row = shelf(page, "Active")
      .getByRole("listitem")
      .filter({ has: page.getByRole("link", { name: parent.title, exact: true }) });
    const chip = row.getByRole("button", { name: /^1 child thread/ });
    if ((await chip.getAttribute("aria-expanded")) === "false") await chip.click();
    const childList = row.getByRole("list", { name: "Child threads", exact: true });
    const childRow = childList.locator("[data-child-thread-row]").filter({ hasText: "Failing subagent" });
    await expect(childRow).toBeVisible();
    await row.screenshot({ path: testInfo.outputPath("failed-child-row.png") });
    // bb gives a child no failure indicator; the row says so the way a top-level row does.
    await expect(childRow.getByRole("link", { name: "Open child thread: Failing subagent, Failed" })).toBeVisible();
    await expect(childRow.getByText("Failed", { exact: true })).toBeVisible();

    // Its next turn clears the failure.
    await cli(["thread", "tell", childId, "RECOVER_FIXTURE_TURN"]);
    await cli(["thread", "wait", childId, "--status", "active", "--timeout", "30s"]);
    await expect(childRow.getByText("Failed", { exact: true })).toHaveCount(0);
    await cli(["thread", "stop", childId]);
    await cli(["thread", "wait", childId, "--status", "idle", "--timeout", "30s"]);
  } finally {
    if (childId) await cli(["thread", "delete", childId, "--yes"]);
    await cli(["thread", "delete", parent.id, "--yes"]);
  }
});

test("an orphan whose turn failed stays off Working while its command runs", async ({ page, request }, testInfo) => {
  test.setTimeout(120_000);
  await reset(request);
  await rpc(request, "updateSidebarSettings", {
    ...fixture.defaultSettings,
    workingShelf: true,
    threadDisplay: "compact-working",
    compactWorkingThreads: true,
  });
  await open(page);
  const parent = await seed("Archived parent of an orphan");
  let orphanId;
  const tasks = async () => (await cli(["thread", "background-tasks", "list", orphanId])).backgroundTasks;
  try {
    // A first failed turn makes it a child; archiving the parent archives the
    // tree, and bringing back only the child leaves it under an archived
    // parent, a row of its own in the sidebar.
    const orphan = await cli([
      "thread",
      "spawn",
      "--project",
      fixture.projectId,
      "--title",
      "Orphan with a leftover command",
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
    orphanId = orphan.id ?? orphan.thread?.id;
    await cli(["thread", "wait", orphanId, "--status", "error", "--timeout", "25s"]);
    await cli(["thread", "archive", parent.id]);
    await cli(["thread", "unarchive", orphanId]);
    // The scratch model starts a long command, then fails the turn around it.
    await cli(["thread", "tell", orphanId, "LEAVE_COMMAND_FIXTURE_TURN"]);
    await expect.poll(async () => (await tasks()).length).toBe(1);
    await cli(["thread", "wait", orphanId, "--status", "error", "--timeout", "25s"]);
    expect((await cli(["thread", "get", orphanId])).thread.parentThreadId).toBe(parent.id);
    expect((await cli(["thread", "get", parent.id])).thread.archivedAt).toBeTruthy();
    const orphanLink = page.getByRole("link", { name: "Orphan with a leftover command", exact: true });
    await expect(orphanLink).toBeVisible();
    await page.locator("[data-bb-sidebar-root]").screenshot({ path: testInfo.outputPath("failed-orphan-command.png") });

    // Its row reads Failed, so it stays in Active at full height.
    const row = shelf(page, "Active").locator("[data-parent-card]").filter({ has: orphanLink });
    await expect(row.getByText("Failed", { exact: true })).toBeVisible();
    await expect(row).not.toHaveClass(/\bh-8\b/);
    await expect(shelf(page, "Working")).toHaveCount(0);
  } finally {
    try {
      if (orphanId) {
        // Stopping the thread leaves the command running; stop it first.
        for (const task of await tasks()) await cli(["thread", "background-tasks", "stop", task.itemId, orphanId]);
        await expect.poll(async () => (await tasks()).length).toBe(0);
      }
    } finally {
      if (orphanId) {
        await cli(["thread", "stop", orphanId]);
        await cli(["thread", "delete", orphanId, "--yes"]);
      }
      await cli(["thread", "delete", parent.id, "--yes"]);
      await rpc(request, "updateSidebarSettings", fixture.defaultSettings);
    }
  }
});

test("a parent whose child failed stays off Working while the child's command runs", async ({
  page,
  request,
}, testInfo) => {
  test.setTimeout(120_000);
  await reset(request);
  await rpc(request, "updateSidebarSettings", {
    ...fixture.defaultSettings,
    workingShelf: true,
    threadDisplay: "compact-working",
    compactWorkingThreads: true,
  });
  await open(page);
  const parent = await seed("Parent of a subagent that left a command");
  let childId;
  const tasks = async () => (await cli(["thread", "background-tasks", "list", childId])).backgroundTasks;
  try {
    // The scratch model starts a long command, then fails the turn around it.
    const child = await cli([
      "thread",
      "spawn",
      "--project",
      fixture.projectId,
      "--title",
      "Subagent with a leftover command",
      "--prompt",
      "LEAVE_COMMAND_FIXTURE_TURN",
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
    await cli(["thread", "wait", childId, "--status", "error", "--timeout", "25s"]);
    await expect.poll(async () => (await tasks()).length).toBe(1);
    const parentLink = page.getByRole("link", { name: parent.title, exact: true });
    // Both builds show the failure on the parent's badge, wherever its card is.
    await expect(page.getByRole("button", { name: /^1 child thread, 1 failed/ })).toBeVisible();
    const sidebar = page.locator("[data-bb-sidebar-root]");
    await sidebar.screenshot({ path: testInfo.outputPath("failed-child-leftover-command.png") });

    // The badge says failed, so the parent's card stays in Active at full height.
    const row = shelf(page, "Active").getByRole("listitem").filter({ has: parentLink });
    await expect(row.getByRole("button", { name: /^1 child thread, 1 failed/ })).toBeVisible();
    await expect(shelf(page, "Working")).toHaveCount(0);
    const childRow = row
      .getByRole("list", { name: "Child threads", exact: true })
      .locator("[data-child-thread-row]")
      .filter({ hasText: "Subagent with a leftover command" });
    await expect(childRow.getByText("Failed", { exact: true })).toBeVisible();
  } finally {
    try {
      if (childId) {
        // Stopping the thread leaves the command running; stop it first.
        for (const task of await tasks()) await cli(["thread", "background-tasks", "stop", task.itemId, childId]);
        await expect.poll(async () => (await tasks()).length).toBe(0);
      }
    } finally {
      if (childId) {
        await cli(["thread", "stop", childId]);
        await cli(["thread", "delete", childId, "--yes"]);
      }
      await cli(["thread", "delete", parent.id, "--yes"]);
      await rpc(request, "updateSidebarSettings", fixture.defaultSettings);
    }
  }
});
