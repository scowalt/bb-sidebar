import { describe, expect, it } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { inbox, listProps, loadInboxApp, rowLinks, thread, defaultSidebarSettings } from "./test-inbox";
import { renderSlot } from "./test-slot";

await loadInboxApp();

const projects = [
  { id: "proj_1", name: "Atlas", isPersonal: false, href: "", settingsHref: "" },
  { id: "proj_2", name: "Beacon", isPersonal: false, href: "", settingsHref: "" },
];

function recent(overrides: Partial<PluginSidebarThread> & { id: string; title: string }) {
  const now = Date.now();
  return thread({ createdAt: now, updatedAt: now, latestAttentionAt: now, lastReadAt: now, ...overrides });
}

const working = { status: "active", runtimeStatus: "active", indicator: "runtime" } as const;
const unreadFailure = { status: "error", indicator: "unread-error", isUnread: true } as const;

async function renderInbox(
  threads: PluginSidebarThread[],
  {
    rows = [],
    settings = {},
    activeThreadId = null,
    scheduledSends = {},
  }: {
    rows?: unknown[];
    settings?: Record<string, unknown>;
    activeThreadId?: string | null;
    scheduledSends?: Record<string, number>;
  } = {},
) {
  const rendered = renderSlot(
    inbox,
    { ...listProps, activeThreadId },
    {
      sidebarThreads: { status: "ready", threads, projects },
      rpc: {
        getSidebarSettings: () => ({
          ...defaultSidebarSettings,
          threadDisplay: "inbox",
          compactWorkingThreads: true,
          inactiveThreadsEnabled: false,
          ...settings,
        }),
        listLifecycle: () => ({ rows }),
        getThreadLimits: () => ({}),
        getScheduledSends: () => scheduledSends,
      },
    },
  );
  await screen.findByRole("button", { name: "Search threads" });
  return rendered;
}

const AFTER_ACTIVITY = () => Date.now() + 1_000;

function shelfRow(threadId: string, state: Record<string, number>) {
  return { threadId, settledAt: null, snoozedUntil: null, snoozedAt: null, parkedAt: null, ...state };
}

const region = (name: string) => screen.getByRole("region", { name });
const heading = (name: string) => within(region(name)).getAllByRole("button")[0]!;
const expanded = (name: string) => heading(name).getAttribute("aria-expanded") === "true";
const toggle = (name: string) => fireEvent.click(heading(name));
const titles = (name: string) => rowLinks(region(name)).map((link) => link.getAttribute("aria-label"));
const row = (title: string) => screen.getByRole("link", { name: title }).closest("li")!;
const childList = (title: string) => within(row(title)).queryByRole("list", { name: "Child threads" });
const search = (query: string) => {
  if (!screen.queryByRole("textbox", { name: "Find threads or projects" }))
    fireEvent.click(screen.getByRole("button", { name: "Search threads" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Find threads or projects" }), { target: { value: query } });
};
const results = () =>
  screen.queryByRole("region", { name: "Search results" })
    ? rowLinks(region("Search results")).map((link) => link.getAttribute("aria-label"))
    : [];

describe("Inbox groups", () => {
  it("puts questions and failures on a root or its subagents under Needs you, once each", async () => {
    await renderInbox([
      recent({ id: "asks", title: "Own question", hasPendingInteraction: true, ...working }),
      recent({ id: "asks-below", title: "Child question", ...working }),
      recent({ id: "c1", title: "Asking child", parentThreadId: "asks-below", hasPendingInteraction: true }),
      recent({ id: "pinned-failed", title: "Pinned with failed child", isPinned: true }),
      recent({ id: "c2", title: "Failed child", parentThreadId: "pinned-failed", status: "error" }),
      recent({ id: "send", title: "Own send", queuedWork: "failed" }),
      recent({ id: "send-below", title: "Child send" }),
      recent({ id: "c3", title: "Unsent child", parentThreadId: "send-below", queuedWork: "failed" }),
      recent({ id: "failed", title: "Own failure", ...unreadFailure }),
      recent({ id: "quiet", title: "Quiet pin", isPinned: true }),
    ]);

    expect(titles("Needs you").sort()).toEqual([
      "Child question",
      "Child send",
      "Own failure",
      "Own question",
      "Own send",
      "Pinned with failed child",
    ]);
    expect(titles("Pinned")).toEqual(["Quiet pin"]);
    expect(screen.queryByRole("region", { name: "Background" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Recent" })).toBeNull();
    for (const [title, reason] of [
      ["Own question", "Atlas · Waiting for your answer"],
      ["Child question", "Atlas · Subagent has a question"],
      ["Pinned with failed child", "Atlas · Subagent failed"],
      ["Own send", "Atlas · Send failed"],
      ["Child send", "Atlas · Subagent send failed"],
      ["Own failure", "Atlas · Thread failed"],
    ] as const) {
      expect(row(title).textContent).toContain(reason);
      expect(childList(title)).toBeNull();
    }
  });

  it("splits the rest into Open thread, Pinned, Working, Queued, Recent and Later, hiding the lower ones", async () => {
    const tomorrow = Date.now() + 86_400_000;
    await renderInbox(
      [
        recent({ id: "open", title: "Open one", ...working }),
        recent({ id: "pin", title: "Pinned one", isPinned: true, ...working }),
        recent({ id: "busy", title: "Busy one", ...working }),
        recent({ id: "waits", title: "Waiting one", queuedWork: "waiting", ...working }),
        recent({ id: "news", title: "Unread one", indicator: "unread-success", isUnread: true }),
        recent({ id: "old", title: "Old one", createdAt: 100, updatedAt: 100, latestAttentionAt: 100 }),
        recent({ id: "later", title: "Snoozed one" }),
        recent({ id: "parked", title: "Parked one" }),
        recent({ id: "done", title: "Settled one" }),
      ],
      {
        activeThreadId: "open",
        settings: { inactiveThreadsEnabled: true, inactiveAfterHours: 6 },
        rows: [
          shelfRow("later", { snoozedUntil: tomorrow, snoozedAt: AFTER_ACTIVITY() }),
          shelfRow("parked", { parkedAt: AFTER_ACTIVITY() }),
          shelfRow("done", { settledAt: AFTER_ACTIVITY() }),
        ],
      },
    );
    await waitFor(() => expect(heading("Later & settled").textContent).toBe("Later & settled4"));

    expect(titles("Open thread")).toEqual(["Open one"]);
    expect(row("Open one").textContent).toContain("Atlas · Working");
    expect(titles("Pinned")).toEqual(["Pinned one"]);
    expect([expanded("Open thread"), expanded("Pinned")]).toEqual([true, true]);
    expect([expanded("Background"), expanded("Recent"), expanded("Later & settled")]).toEqual([false, false, false]);
    expect(rowLinks()).toHaveLength(2);
    expect(within(region("Recent")).getByRole("img", { name: "Unread" })).toBeDefined();

    toggle("Background");
    expect([expanded("Working"), expanded("Queued")]).toEqual([true, false]);
    expect(titles("Working")).toEqual(["Busy one"]);
    toggle("Queued");
    expect(titles("Queued")).toEqual(["Waiting one"]);
    toggle("Recent");
    expect(titles("Recent")).toEqual(["Unread one"]);
    toggle("Later & settled");
    for (const name of ["Inactive", "Snoozed", "Parked", "Settled"]) toggle(name);
    expect(titles("Inactive")).toEqual(["Old one"]);
    expect(titles("Snoozed")).toEqual(["Atlas · Snoozed one"]);
    expect(titles("Parked")).toEqual(["Atlas · Parked one"]);
    expect(titles("Settled")).toEqual(["Atlas · Settled one"]);
    expect(rowLinks()).toHaveLength(9);
    expect(within(region("Settled")).getByRole("button", { name: "Un-settle thread" })).toBeDefined();
    expect(
      within(region("Settled")).getByRole("button", { name: "Close terminals and ports of settled threads" }),
    ).toBeDefined();

    toggle("Background");
    toggle("Background");
    expect([expanded("Working"), expanded("Queued")]).toEqual([true, false]);
  });

  it("leaves a settled tree's old failure settled", async () => {
    await renderInbox(
      [
        recent({ id: "done", title: "Finished parent" }),
        recent({ id: "c1", title: "Old failed child", parentThreadId: "done", status: "error" }),
      ],
      { rows: [shelfRow("done", { settledAt: AFTER_ACTIVITY() })] },
    );
    await screen.findByRole("region", { name: "Later & settled" });

    expect(screen.queryByRole("region", { name: "Needs you" })).toBeNull();
    toggle("Later & settled");
    toggle("Settled");
    expect(titles("Settled")).toEqual(["Atlas · Finished parent"]);
  });

  it("shows an open settled thread as the open thread, with its way back", async () => {
    await renderInbox([recent({ id: "done", title: "Settled and open" })], {
      activeThreadId: "done",
      rows: [shelfRow("done", { settledAt: AFTER_ACTIVITY() })],
    });

    const open = await screen.findByRole("region", { name: "Open thread" });
    await waitFor(() => expect(open.textContent).toContain("Atlas · Settled"));
    expect(within(open).getByRole("button", { name: "Un-settle thread" })).toBeDefined();
    expect(screen.queryByRole("region", { name: "Later & settled" })).toBeNull();
  });

  it("pages the settled group like the classic shelf", async () => {
    const threads = Array.from({ length: 12 }, (_, index) =>
      recent({ id: `done-${index}`, title: `Finished ${index}` }),
    );
    await renderInbox(threads, {
      rows: threads.map(({ id }) => shelfRow(id, { settledAt: AFTER_ACTIVITY() })),
    });
    await screen.findByRole("region", { name: "Later & settled" });

    toggle("Later & settled");
    toggle("Settled");
    expect(titles("Settled")).toHaveLength(10);
    fireEvent.click(within(region("Settled")).getByRole("button", { name: "Load 2 more" }));
    expect(titles("Settled")).toHaveLength(12);
  });

  it("marks Recent for a woken thread and keeps its Woke marker", async () => {
    await renderInbox([recent({ id: "woke", title: "Back from a snooze" })], {
      rows: [shelfRow("woke", { snoozedUntil: Date.now() - 1_000, snoozedAt: AFTER_ACTIVITY() })],
    });

    await within(region("Recent")).findByRole("img", { name: "Unread" });
    toggle("Recent");
    expect(within(row("Back from a snooze")).getByRole("button", { name: "Dismiss Woke marker" })).toBeDefined();
  });

  it("keeps the path to an open child in view, under its parent", async () => {
    await renderInbox(
      [
        recent({ id: "parent", title: "Parent of open" }),
        recent({ id: "c1", title: "Open child", parentThreadId: "parent" }),
        recent({ id: "c2", title: "Other child", parentThreadId: "parent" }),
      ],
      { activeThreadId: "c1" },
    );

    expect(titles("Open thread")).toEqual(["Parent of open"]);
    const children = within(childList("Parent of open")!).getAllByRole("link");
    expect(children.map((link) => link.getAttribute("aria-current"))).toEqual(["page"]);
    expect(children[0]!.getAttribute("aria-label")).toContain("Open child");
  });

  it("leaves an open pinned thread in Pinned", async () => {
    await renderInbox([recent({ id: "pin", title: "Open pin", isPinned: true })], { activeThreadId: "pin" });

    expect(titles("Pinned")).toEqual(["Open pin"]);
    expect(screen.queryByRole("region", { name: "Open thread" })).toBeNull();
    expect(screen.getByRole("link", { name: "Open pin" }).getAttribute("aria-current")).toBe("page");
  });

  it("queues a parent whose child waits to send, and shows the child only on request", async () => {
    window.localStorage.setItem("bb-sidebar:child-expansion:v1", JSON.stringify(["parent"]));
    await renderInbox([
      recent({ id: "parent", title: "Quiet parent" }),
      recent({ id: "c1", title: "Waiting child", parentThreadId: "parent", queuedWork: "waiting" }),
    ]);

    toggle("Background");
    toggle("Queued");
    expect(titles("Queued")).toEqual(["Quiet parent"]);
    expect(childList("Quiet parent")).toBeNull();
    fireEvent.click(within(row("Quiet parent")).getByRole("button", { name: /^1 child thread/ }));
    expect(within(childList("Quiet parent")!).getByText("Waiting child")).toBeDefined();
  });

  it("keeps a waiting send in Queued after the inactivity cutoff, but respects a snooze", async () => {
    const old = { createdAt: 100, updatedAt: 100, latestAttentionAt: 100, queuedWork: "waiting" } as const;
    const tomorrow = Date.now() + 86_400_000;
    await renderInbox(
      [recent({ id: "draft", title: "Draft", ...old }), recent({ id: "later", title: "Later", ...old })],
      {
        settings: { inactiveThreadsEnabled: true, inactiveAfterHours: 6 },
        rows: [shelfRow("later", { snoozedAt: 200, snoozedUntil: tomorrow })],
        scheduledSends: { later: tomorrow },
      },
    );

    await screen.findByRole("region", { name: "Later & settled" });
    toggle("Background");
    toggle("Queued");
    expect(titles("Queued")).toEqual(["Draft"]);
    toggle("Later & settled");
    toggle("Snoozed");
    expect(titles("Snoozed")).toEqual(["Atlas · Later"]);
  });

  it("keeps a working tree in Working, not Later, when its root is old and the Working shelf is off", async () => {
    await renderInbox(
      [
        recent({ id: "parent", title: "Old root", createdAt: 100, updatedAt: 100, latestAttentionAt: 100 }),
        recent({ id: "c1", title: "Busy child", parentThreadId: "parent", ...working }),
      ],
      { settings: { inactiveThreadsEnabled: true, inactiveAfterHours: 6, workingShelf: false } },
    );

    toggle("Background");
    expect(titles("Working")).toEqual(["Old root"]);
    expect(childList("Old root")).toBeNull();
    expect(screen.queryByRole("region", { name: "Later & settled" })).toBeNull();
  });

  it("opens a row's menu with the classic list's actions", async () => {
    await renderInbox([recent({ id: "open", title: "Menu row" })], { activeThreadId: "open" });

    fireEvent.contextMenu(screen.getByRole("link", { name: "Menu row" }));
    const menu = await screen.findByRole("menu", { name: "Thread actions" });
    for (const item of ["Park thread", "Settle", "Archive", "Rename"])
      expect(within(menu).getByText(item)).toBeDefined();
  });

  it("keeps a row in its group while it is being renamed", async () => {
    const threads = [recent({ id: "recent", title: "Renaming me" })];
    const rendered = await renderInbox(threads);
    toggle("Recent");
    fireEvent.doubleClick(screen.getByRole("link", { name: "Renaming me" }));
    const input = screen.getByRole("textbox", { name: "Rename Renaming me" });
    fireEvent.change(input, { target: { value: "Half typed" } });

    const List = inbox.component;
    rendered.rerender(<List {...listProps} activeThreadId="recent" />);

    expect(within(region("Recent")).getByRole("textbox", { name: "Rename Renaming me" })).toHaveProperty(
      "value",
      "Half typed",
    );
    fireEvent.keyDown(input, { key: "Escape" });
    expect(titles("Open thread")).toEqual(["Renaming me"]);
  });
});

describe("Inbox search", () => {
  const threads = () => [
    recent({ id: "pin", title: "Release notes", isPinned: true }),
    recent({ id: "parent", title: "Importer", ...working }),
    recent({ id: "c1", title: "Trace archive layout", parentThreadId: "parent" }),
    recent({ id: "other", title: "Pricing page", projectId: "proj_2" }),
    recent({ id: "done", title: "Old cleanup" }),
  ];
  const rows = () => [shelfRow("done", { settledAt: AFTER_ACTIVITY() })];

  it("finds folded rows by title, child title, project and status", async () => {
    await renderInbox(threads(), { rows: rows() });
    await screen.findByRole("region", { name: "Later & settled" });

    search("cleanup");
    expect(results()).toEqual(["Atlas · Old cleanup"]);
    search("archive layout");
    expect(results()).toEqual(["Importer"]);
    search("beacon");
    expect(results()).toEqual(["Pricing page"]);
    search("working");
    expect(results()).toEqual(["Importer"]);
    search("settled");
    expect(results()).toEqual(["Atlas · Old cleanup"]);
    search("nothing like this");
    expect(results()).toEqual([]);
    expect(screen.getByText("No matches. Try another thread or project.")).toBeDefined();
  });

  it("shows a result's title before its project, for live and shelved threads", async () => {
    await renderInbox(threads(), { rows: rows() });
    await screen.findByRole("region", { name: "Later & settled" });

    for (const [query, link, title, project] of [
      ["pricing", "Pricing page", "Pricing page", "Beacon"],
      ["cleanup", "Atlas · Old cleanup", "Old cleanup", "Atlas"],
    ] as const) {
      search(query);
      expect(row(link).textContent).toMatch(new RegExp(`${title}.*${project}`));
    }
  });

  it("finds waiting sends by status even when a pinned or open row shows something else", async () => {
    await renderInbox(
      [
        recent({ id: "pin", title: "Release", isPinned: true, indicator: "unread-success", queuedWork: "waiting" }),
        recent({ id: "open", title: "Importer", ...working, queuedWork: "waiting" }),
        recent({ id: "other", title: "Upload", ...working }),
      ],
      { activeThreadId: "open" },
    );

    search("queued");
    expect(results().sort()).toEqual(["Importer", "Release"]);
  });

  it("searches only the chosen project", async () => {
    await renderInbox(threads(), { rows: rows() });
    fireEvent.keyDown(screen.getByLabelText(/Project scope/), { key: "Enter" });
    fireEvent.click(screen.getByRole("row", { name: "Beacon" }));

    search("e");
    expect(results()).toEqual(["Pricing page"]);
  });

  it("opens the first result on Enter and closes on Escape, back to the search button", async () => {
    const rendered = await renderInbox(threads(), { rows: rows() });

    search("release");
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Find threads or projects" }), { key: "Enter" });
    expect(rendered.linkCalls).toEqual([{ href: "/projects/proj_1/threads/pin", split: false }]);
    fireEvent.keyDown(screen.getByRole("link", { name: "Release notes" }), { key: "Escape" });

    expect(screen.queryByRole("textbox", { name: "Find threads or projects" })).toBeNull();
    expect(titles("Pinned")).toEqual(["Release notes"]);
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Search threads"));
  });
});
