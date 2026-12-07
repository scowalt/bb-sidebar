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

test("a child stays settled on a blank drop, returns to Active on its header and supports Undo", async ({
  page,
  request,
  family,
}) => {
  await reset(request);
  const {
    parent,
    children: [child],
  } = family;
  await rpc(request, "setThreadParent", { threadId: child.id, parentThreadId: parent.id });
  await rpc(request, "settle", { threadId: parent.id });
  await page.setViewportSize({ width: 1280, height: 1600 });
  await open(page);
  const settled = shelf(page, "Settled");
  const header = settled.getByRole("button", { name: /^Settled/ });
  if ((await header.getAttribute("aria-expanded")) === "false") await header.click();
  const chip = settled.getByRole("button", { name: /^1 child thread/ });
  await expect(chip).toBeVisible();
  if ((await chip.getAttribute("aria-expanded")) === "false") await chip.click();
  const source = settled.locator(`[data-child-thread-id="${child.id}"]`);
  const active = shelf(page, "Active");
  const top = active.locator('[data-unparent-shelf="active"]');
  const moving = active.locator(`[data-sidebar-thread-id="${child.id}"]`);
  const row = async () => (await rpc(request, "listLifecycle")).rows.find((t) => t.threadId === child.id);
  const before = await row();
  expect(before.settledAt).not.toBeNull();
  await source.hover();
  const box = await source.boundingBox();
  const scroller = await page.locator("[data-list-motion-scroller]").boundingBox();
  const bottom = scroller.y + scroller.height - 2;
  const lower = await settled.boundingBox();
  expect(bottom).toBeGreaterThan(lower.y + lower.height);
  const x = box.x + box.width / 2;
  await page.mouse.down();
  await page.mouse.move(x, bottom);
  await expect(page.locator("[data-live-placement]")).toHaveCount(0);
  await page.mouse.up();
  await expect(source).toBeVisible();
  expect((await cli(["thread", "get", child.id])).thread.parentThreadId).toBe(parent.id);
  await source.hover();
  await page.mouse.down();
  const dest = await top.boundingBox();
  await page.mouse.move(x, dest.y + dest.height / 2);
  await expect(moving).toBeVisible();
  await page.mouse.up();
  await expect.poll(async () => (await row())?.settledAt).toBeNull();
  await expect(moving).toBeVisible();
  await expect(link(page, parent.title, "Settled")).toBeVisible();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(source).toBeVisible();
  await expect.poll(row).toEqual(before);
  await expect(moving).toHaveCount(0);
});

for (const section of ["Active", "Pinned"]) {
  test(`pulling a child out keeps the card centered and places it at the crossed row in ${section}`, async ({
    page,
    request,
    family,
  }) => {
    await reset(request);
    const {
      parent,
      children: [child, target],
    } = family;
    await rpc(request, "setThreadParent", { threadId: child.id, parentThreadId: parent.id });
    if (section === "Pinned") {
      for (const t of [target, parent]) await cli(["thread", "pin", t.id]);
    }
    await open(page);
    const list = shelf(page, section);
    const root = link(page, parent.title, section);
    const row = root.locator("xpath=ancestor::li[1]");
    const chip = row.getByRole("button", { name: /^1 child thread/ });
    await expect(chip).toBeVisible();
    if ((await chip.getAttribute("aria-expanded")) === "false") await chip.click();
    const source = row.locator("[data-child-thread-id]");
    const destination = link(page, target.title, section);
    await source.hover();
    const from = await source.boundingBox();
    const to = await destination.boundingBox();
    const down = from.y < to.y;
    const x = Math.round(from.x + from.width / 2);
    const preview = page.locator("[data-drag-card]");
    await page.mouse.down();
    for (const [progress, mode] of [
      [0.25, "child"],
      [0.75, "thread"],
    ]) {
      const y = Math.round(to.y + to.height * (down ? progress : 1 - progress));
      await page.mouse.move(x, y, { steps: 6 });
      const held =
        mode === "child" ? preview : list.locator(`[data-live-placement] [data-sidebar-thread-id="${child.id}"]`);
      await expect(held).toBeVisible();
      if (mode === "thread") {
        await expect(preview).toHaveCount(0);
        await expect(source).toHaveCount(0);
        const ids = await list
          .locator("[data-sidebar-thread-id]")
          .evaluateAll((links) => links.map((link) => link.dataset.sidebarThreadId));
        expect(ids.indexOf(child.id) - ids.indexOf(target.id)).toBe(down ? 1 : -1);
        expect((await cli(["thread", "get", child.id])).thread.parentThreadId).toBe(parent.id);
      }
      const card = await held.boundingBox();
      expect(Math.abs(card.y + card.height / 2 - y)).toBeLessThan(1);
    }
    await page.mouse.up();
    await expect.poll(async () => (await cli(["thread", "get", child.id])).thread.parentThreadId).toBeNull();
    const offset = down ? 1 : -1;
    const order = () =>
      list
        .locator("[data-sidebar-thread-id]")
        .evaluateAll((links) => links.map((link) => link.dataset.sidebarThreadId));
    if (section === "Pinned") {
      await expect.poll(async () => (await cli(["thread", "get", child.id])).thread.pinnedAt).not.toBeNull();
      await expect.poll(order).toEqual([parent.id, target.id, child.id]);
    } else
      await expect
        .poll(async () => {
          const ids = (await rpc(request, "listInboxOrder")).inboxThreadIds;
          return ids[ids.indexOf(target.id) + offset];
        })
        .toBe(child.id);
    await page.reload();
    await expect(list.locator(`[data-sidebar-thread-id="${child.id}"]`)).toBeVisible();
    if (section === "Pinned") await expect.poll(order).toEqual([parent.id, target.id, child.id]);
  });
}

test("pulling a child below the only pinned parent supports Undo", async ({ page, request, family }) => {
  await reset(request);
  const {
    parent,
    children: [child],
  } = family;
  await cli(["thread", "pin", parent.id]);
  await rpc(request, "setThreadParent", { threadId: child.id, parentThreadId: parent.id });
  await open(page);
  const list = shelf(page, "Pinned");
  const chip = list.getByRole("button", { name: /^1 child thread/ });
  await expect(chip).toBeVisible();
  if ((await chip.getAttribute("aria-expanded")) === "false") await chip.click();
  const source = list.locator("[data-child-thread-id]");
  await source.hover();
  const bounds = await list.boundingBox();
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height + 3);
  await expect(list.locator("[data-live-placement]")).toBeVisible();
  await page.mouse.up();
  await expect(list.locator("[data-sidebar-thread-id]")).toHaveCount(2);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(source).toBeVisible();
  await expect(list.locator("[data-sidebar-thread-id]")).toHaveCount(1);
  const restored = (await cli(["thread", "get", child.id])).thread;
  expect(restored.parentThreadId).toBe(parent.id);
  expect(restored.pinnedAt).toBeNull();
});

test("Undo after nesting restores the pin slot and the parent's snooze", async ({ page, request, family }) => {
  await reset(request);
  const {
    parent,
    children: [first, second],
  } = family;
  for (const t of [first, second]) await cli(["thread", "pin", t.id]);
  const snoozedUntil = Date.now() + 3600000;
  await rpc(request, "snooze", { threadId: parent.id, snoozedUntil });
  await open(page);
  const pinned = shelf(page, "Pinned").locator("[data-sidebar-thread-id]");
  const order = () => pinned.evaluateAll((rows) => rows.map((row) => row.dataset.sidebarThreadId));
  await expect(pinned).toHaveCount(2);
  const original = await order();
  const source = pinned.last();
  const header = shelf(page, "Snoozed").getByRole("button", { name: /^Snoozed/ });
  if ((await header.getAttribute("aria-expanded")) === "false") await header.click();
  const target = link(page, parent.title, "Snoozed");
  await expect(target).toBeVisible();
  await source.hover();
  const box = await target.boundingBox();
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 4);
  await expect(page.locator('[data-drag-card="child"]')).toBeVisible();
  await page.mouse.up();
  await expect(page.locator(`[data-child-thread-id="${original[1]}"]`)).toBeVisible();
  await expect(link(page, parent.title)).toBeVisible();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(order).toEqual(original);
  await expect
    .poll(
      async () => (await rpc(request, "listLifecycle")).rows.find((row) => row.threadId === parent.id)?.snoozedUntil,
    )
    .toBe(snoozedUntil);
  await page.reload();
  await expect.poll(order).toEqual(original);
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
