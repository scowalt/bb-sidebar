import { expect } from "@playwright/test";
import { join } from "node:path";
import { seed, seededTest as test } from "./seeds.mjs";
import { cli, fixture, open, reset, rpc, shelf } from "./helpers.mjs";

test.use({ reducedMotion: "no-preference" });

test("a collapsed project pulses a blue dot until its hidden turn stops", async ({ page, request }) => {
  await reset(request);
  await open(page);
  await page.getByRole("button", { name: "Sort active threads: Manual order" }).click();
  await page.getByRole("dialog").getByRole("checkbox", { name: "Group by project", exact: true }).click();
  await page.keyboard.press("Escape");
  const group = shelf(page, "Active").getByRole("region", { name: "Sidebar smoke project" });
  const heading = group.getByRole("button", { name: /^Sidebar smoke \(/ });
  const dot = heading.locator('[data-group-alert="working"]');
  const thread = await seed("Hidden running turn", {
    whileRunning: async () => {
      const working = group.getByText("Working", { exact: true });
      await expect(working).toBeVisible();
      const blue = await working.evaluate((el) => getComputedStyle(el).color);
      await heading.click();
      await expect(heading).toHaveAccessibleName(/, 1 working$/);
      await expect(dot).toBeVisible();
      await expect(dot).toHaveCSS("background-color", blue);
      await expect(dot).toHaveCSS("opacity", "0.5");
      await expect(dot).toHaveCSS("opacity", "1");
      await page.emulateMedia({ reducedMotion: "reduce" });
      await expect(dot).toHaveCSS("animation-name", "none");
      await expect(dot).toBeVisible();
    },
  });
  try {
    await expect(heading).toHaveAttribute("aria-expanded", "false");
    await expect(dot).toHaveCount(0);
  } finally {
    await cli(["thread", "delete", thread.id, "--yes"]);
  }
});

test("folding a project keeps its heading still and the next project clear of its rows", async ({
  page,
  request,
  secondProject,
}) => {
  await reset(request);
  await rpc(request, "reorderInbox", {
    inboxThreadIds: [...fixture.threads, secondProject.thread].map(({ id }) => id),
  });
  await open(page);
  await page.getByRole("button", { name: "Sort active threads: Manual order" }).click();
  await page.getByRole("dialog").getByRole("checkbox", { name: "Group by project", exact: true }).click();
  await page.keyboard.press("Escape");
  const groups = shelf(page, "Active").getByRole("region", { name: / project$/ });
  await expect(groups).toHaveCount(2);
  const heading = groups.first().getByRole("button", { expanded: true });
  await heading.hover();
  // Measure the rendered positions after each commit, including the intervening animation frames.
  for (const expanded of [false, true, false, true]) {
    const sample = await groups.first().evaluate(async (group, expanded) => {
      const next = group.closest("li").nextElementSibling;
      const button = group.querySelector("button[aria-expanded]");
      const label = button.querySelector(".truncate");
      const before = label.getBoundingClientRect().top;
      let drift = 0;
      let overlap = 0;
      button.click();
      const start = performance.now();
      while (performance.now() - start < 300) {
        await new Promise(requestAnimationFrame);
        if (button.getAttribute("aria-expanded") !== String(expanded)) continue;
        drift = Math.max(drift, Math.abs(label.getBoundingClientRect().top - before));
        overlap = Math.max(overlap, group.getBoundingClientRect().bottom - next.getBoundingClientRect().top);
      }
      return { drift, overlap, expanded: button.getAttribute("aria-expanded") };
    }, expanded);
    expect(sample).toEqual({ drift: 0, overlap: 0, expanded: String(expanded) });
  }
});

test("a collapsed project counts a failed turn with a leftover command as failed, not working", async ({
  page,
  request,
}, testInfo) => {
  test.setTimeout(120_000);
  await reset(request);
  await open(page);
  await page.getByRole("button", { name: "Sort active threads: Manual order" }).click();
  await page.getByRole("dialog").getByRole("checkbox", { name: "Group by project", exact: true }).click();
  await page.keyboard.press("Escape");
  const group = shelf(page, "Active").getByRole("region", { name: "Sidebar smoke project" });
  const heading = group.getByRole("button", { name: /^Sidebar smoke \(/ });
  const parent = await seed("Parent of a subagent that left a command");
  const spawned = [];
  const tasks = async (id) => (await cli(["thread", "background-tasks", "list", id])).backgroundTasks;
  // The scratch model starts a long command, then fails the turn around it.
  const spawnLeavingCommand = async (title, parentId) => {
    const args = ["--project", fixture.projectId, "--title", title, "--prompt", "LEAVE_COMMAND_FIXTURE_TURN"];
    const thread = await cli([
      "thread",
      "spawn",
      ...args,
      "--provider",
      "codex",
      "--model",
      "gpt-5",
      "--environment",
      join(fixture.env.BB_DATA_DIR, "repo"),
      // Keep the parent idle: a turn of its own would count as working.
      ...(parentId ? ["--parent-thread", parentId, "--parent-notifications", "off"] : []),
    ]);
    const id = thread.id ?? thread.thread?.id;
    spawned.push(id);
    return id;
  };
  try {
    const ids = [
      await spawnLeavingCommand("Top-level turn that left a command"),
      await spawnLeavingCommand("Subagent with a leftover command", parent.id),
    ];
    for (const id of ids) {
      await cli(["thread", "wait", id, "--status", "error", "--timeout", "25s"]);
      await expect.poll(async () => (await tasks(id)).length).toBe(1);
    }
    await heading.click();
    await expect(heading).toHaveAttribute("aria-expanded", "false");
    // The last count each build settles on: before, the top-level failure
    // counted twice and the failed child as working.
    await expect(heading).toHaveAccessibleName(/, (2 failed|1 failed, 2 working)$/);
    await heading.hover();
    await page
      .locator("[data-bb-sidebar-root]")
      .screenshot({ path: testInfo.outputPath("collapsed-failed-command.png") });

    await expect(heading).toHaveAccessibleName(/, 2 failed$/);
    await expect(heading.locator('[data-group-alert="working"]')).toHaveCount(0);
  } finally {
    try {
      for (const id of spawned) {
        // Stopping the thread leaves the command running; stop it first.
        for (const task of await tasks(id)) await cli(["thread", "background-tasks", "stop", task.itemId, id]);
        await expect.poll(async () => (await tasks(id)).length).toBe(0);
      }
    } finally {
      for (const id of spawned) {
        await cli(["thread", "stop", id]);
        await cli(["thread", "delete", id, "--yes"]);
      }
      await cli(["thread", "delete", parent.id, "--yes"]);
    }
  }
});
