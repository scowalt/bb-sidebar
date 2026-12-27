import { expect } from "@playwright/test";
import { test, cli, fixture, rpc, reset, open, expectSidebarWidth, link } from "./helpers.mjs";

test("Inbox hides queued threads, finds them in search and resets Queued when Background closes", async ({
  page,
  request,
}, testInfo) => {
  test.setTimeout(120_000);
  await reset(request);
  const [pin, current, recent, later] = fixture.threads;
  await cli(["thread", "pin", pin.id]);
  await rpc(request, "settle", { threadId: later.id });
  const title = "Review tomorrow's draft";
  const queued = await cli([
    "thread",
    "spawn",
    "--project",
    fixture.projectId,
    "--title",
    title,
    "--prompt",
    "Review the draft",
    "--provider",
    "codex",
    "--model",
    "gpt-5",
    "--send-at",
    "7d",
  ]);
  const id = queued.id ?? queued.thread.id;
  try {
    await open(page, { width: 280, theme: "dark" });
    await link(page, current.title).click();
    await page.getByRole("button", { name: /^Settings \(/ }).click();
    await page.getByRole("link", { name: "BB Sidebar", exact: true }).click();
    await page.getByRole("combobox", { name: "Thread display" }).click();
    const inbox = page.getByRole("option", { name: "Inbox", exact: true });
    await expect(inbox).toBeVisible();
    await inbox.click();
    await expect.poll(async () => (await rpc(request, "getSidebarSettings")).threadDisplay).toBe("inbox");
    await page.getByRole("button", { name: "Home", exact: true }).click();
    await page.reload();
    const sidebar = page.locator("[data-bb-sidebar-root]");
    const background = sidebar.getByRole("button", { name: /^Background/ });
    const queue = sidebar.getByRole("button", { name: /^Queued/ });
    const scheduled = sidebar.getByRole("link", { name: new RegExp(title) });
    await expect(background).toHaveAttribute("aria-expanded", "false");
    await expectSidebarWidth(page, 280);
    await expect(sidebar.getByRole("link", { name: pin.title })).toBeVisible();
    await expect(scheduled).toHaveCount(0);
    await expect(queue).toHaveCount(0);
    await expect(sidebar.getByRole("button", { name: /^Recent/ })).toHaveAttribute("aria-expanded", "true");
    await expect(sidebar.getByRole("link", { name: recent.title })).toBeVisible();
    await expect(sidebar.getByRole("link", { name: new RegExp(later.title) })).toHaveCount(0);
    await sidebar.screenshot({ path: testInfo.outputPath("inbox.png") });
    await background.click();
    await expect(queue).toHaveAttribute("aria-expanded", "false");
    await expect(scheduled).toHaveCount(0);
    await queue.click();
    await expect(scheduled).toBeVisible();
    await expect(scheduled).toHaveAttribute("href", new RegExp(`/threads/${id}$`));
    await background.click();
    await background.click();
    await expect(queue).toHaveAttribute("aria-expanded", "false");
    await expect(scheduled).toHaveCount(0);
    await background.click();
    await sidebar.getByRole("button", { name: /Search threads/i }).click();
    await page.keyboard.type("tomorrow");
    await expect(scheduled).toBeVisible();
    const resultTitle = sidebar.getByText(title, { exact: true });
    await expect(resultTitle).toBeVisible();
    expect(await resultTitle.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(sidebar.getByRole("link", { name: pin.title })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(background).toHaveAttribute("aria-expanded", "false");
    await expect(scheduled).toHaveCount(0);
    await expect(sidebar.getByRole("link", { name: pin.title })).toBeVisible();
    expect((await cli(["thread", "get", id])).thread.queuedMessageCount).toBe(1);
  } finally {
    await cli(["thread", "delete", id, "--yes"]);
    await rpc(request, "updateSidebarSettings", fixture.defaultSettings);
  }
});
