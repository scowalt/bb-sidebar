import { expect } from "@playwright/test";
import { seed, seededTest as test } from "./seeds.mjs";
import { cli, expand, link, menu, open, reset, rpc } from "./helpers.mjs";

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
