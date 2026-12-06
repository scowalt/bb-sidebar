// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { renderSlot } from "./test-slot";
import {
  defaultSidebarSettings,
  inbox,
  listProps,
  loadInboxApp,
  SETTLED_NOTHING,
  thread,
  toastMocks,
} from "./test-inbox";

await loadInboxApp();

const projects = [{ id: "proj_1", name: "bb", isPersonal: false, href: "", settingsHref: "" }];
const parkedPermanently = { threadId: "sms", parkedAt: 1, parkMode: "permanent" };
const parkRevision = "00000000-0000-4000-8000-000000000001";
const resumeRevision = "00000000-0000-4000-8000-000000000002";

function renderInbox(sms: Partial<PluginSidebarThread>, rows: unknown[] = [], others: PluginSidebarThread[] = []) {
  const park = vi.fn((_input: unknown) => ({ ok: true, revision: parkRevision, reclaim: SETTLED_NOTHING }));
  const resume = vi.fn((_input: unknown) => ({ ok: true, revision: resumeRevision }));
  const rendered = renderSlot(inbox, listProps, {
    sidebarThreads: { status: "ready", threads: [thread({ id: "sms", title: "Texts", ...sms }), ...others], projects },
    rpc: {
      getSidebarSettings: () => ({ ...defaultSidebarSettings, inactiveThreadsEnabled: false }),
      listLifecycle: () => ({ rows }),
      park,
      resume,
    },
  });
  return { rendered, park, resume };
}

async function menuItems(element: HTMLElement) {
  fireEvent.contextMenu(element);
  const menu = await screen.findByRole("menu", { name: "Thread actions" });
  return within(menu)
    .getAllByRole("menuitem")
    .map((item) => item.textContent);
}

const shelfTitles = async (name: string) =>
  within(await screen.findByRole("region", { name }))
    .queryAllByRole("link")
    .map((link) => link.getAttribute("aria-label"));

describe("Park permanently", () => {
  it("is offered for a working thread that cannot be parked until activity, and Undo resumes it", async () => {
    const { park, resume } = renderInbox({ status: "active", indicator: "runtime" });
    const items = await menuItems(await screen.findByText("Texts"));
    expect(items).toContain("Park permanently");
    expect(items).not.toContain("Park thread");

    fireEvent.click(screen.getByRole("menuitem", { name: "Park permanently" }));
    await waitFor(() =>
      expect(park).toHaveBeenCalledWith({ threadId: "sms", replyWhenSaved: true, mode: "permanent" }),
    );
    const toast = toastMocks.success.mock.calls.find(([message]) => message === "Thread parked permanently");
    act(() => toast![1].action.onClick());
    await waitFor(() =>
      expect(resume).toHaveBeenCalledWith({ threadId: "sms", expectedRevision: parkRevision, undo: true }),
    );
  });

  it("keeps a working, unread thread on Parked, labelled Permanent", async () => {
    renderInbox({ status: "active", indicator: "runtime", isUnread: true, latestAttentionAt: Date.now() }, [
      parkedPermanently,
    ]);
    const shelf = await screen.findByRole("region", { name: "Parked" });
    fireEvent.click(within(shelf).getByRole("button"));
    expect(await shelfTitles("Parked")).toEqual(["bb · Texts"]);
    expect(within(shelf).getByText("Permanent")).toBeDefined();
    const items = await menuItems(within(shelf).getByText("Texts"));
    expect(items).toContain("Resume");
    expect(items).not.toContain("Park permanently");
  });

  it("shows a failed thread in Active with Resume, which parks it permanently again on Undo", async () => {
    const { park, resume } = renderInbox({ status: "error", indicator: "unread-error", isUnread: true }, [
      parkedPermanently,
    ]);
    expect(await shelfTitles("Active")).toEqual(["Texts"]);
    const items = await menuItems(screen.getByText("Texts"));
    expect(items).toContain("Resume");
    // Neither park would say what it changes: one is already in place, the other would end it.
    expect(items).not.toContain("Park permanently");
    expect(items).not.toContain("Park thread");

    fireEvent.click(screen.getByRole("menuitem", { name: "Resume" }));
    await waitFor(() => expect(resume).toHaveBeenCalledWith({ threadId: "sms" }));
    const toast = toastMocks.success.mock.calls.find(([message]) => message === "Thread returned to the inbox");
    act(() => toast![1].action.onClick());
    await waitFor(() =>
      expect(park).toHaveBeenCalledWith({
        threadId: "sms",
        expectedRevision: resumeRevision,
        replyWhenSaved: true,
        mode: "permanent",
      }),
    );
  });

  it.each<[string, string, Partial<PluginSidebarThread>]>([
    ["failed turn", "Active", { status: "error", indicator: "unread-error", isUnread: true }],
    ["failed queued send", "Active", { queuedWork: "failed", indicator: "queued-failed" }],
    [
      "running, unread turn",
      "Parked",
      { status: "active", indicator: "runtime", isUnread: true, latestAttentionAt: Date.now() },
    ],
  ])("follows a grandchild's %s: its tree goes to %s", async (_, shelf, grandchild) => {
    renderInbox(
      {},
      [parkedPermanently],
      [
        thread({ id: "kid", title: "Subagent", parentThreadId: "sms" }),
        thread({ id: "grandkid", title: "Sub-subagent", parentThreadId: "kid", ...grandchild }),
      ],
    );
    const region = await screen.findByRole("region", { name: shelf });
    if (shelf === "Parked") fireEvent.click(within(region).getByRole("button"));
    expect(await shelfTitles(shelf)).toContain(shelf === "Parked" ? "bb · Texts" : "Texts");
    expect(screen.queryByRole("region", { name: shelf === "Parked" ? "Active" : "Parked" })).toBeNull();
  });
});
