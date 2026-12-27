import { describe, expect, it, onTestFinished, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import {
  inbox,
  listedChild,
  listProps,
  loadInboxApp,
  rowLinks,
  SETTLED_NOTHING,
  startDrag,
  thread,
  toastMocks,
  defaultSidebarSettings,
} from "./test-inbox";
import { RATE_LIMITS_CHANNEL } from "./realtime-channels";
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
    rpc = {},
  }: {
    rows?: unknown[];
    settings?: Record<string, unknown>;
    activeThreadId?: string | null;
    scheduledSends?: Record<string, number>;
    rpc?: NonNullable<Parameters<typeof renderSlot>[2]>["rpc"];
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
        ...rpc,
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
  it("puts questions and failures under Needs you even when child alerts are hidden", async () => {
    const threads = [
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
    ];
    await renderInbox(threads, { settings: { showRunningChildrenWhenCollapsed: false } });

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

  it("keeps a working parent out of Needs you only while bb retries its failed child", async () => {
    const retry = { id: "retry", sendAt: null, failed: false };
    let retrying = true;
    const slot = await renderInbox(
      [
        recent({ id: "parent", title: "Review checkout", ...working }),
        listedChild({ id: "child", title: "Check payments", status: "error", queuedWork: "waiting" }),
      ],
      {
        activeThreadId: "parent",
        settings: { showRunningChildrenWhenCollapsed: false },
        rpc: { getThreadLimits: () => ({ child: retrying ? { retry } : null }) },
      },
    );
    await waitFor(() => expect(screen.getByRole("region").getAttribute("aria-label")).toBe("Background"));
    toggle("Background");
    expect(titles("Working")).toEqual(["Review checkout"]);
    retrying = false;
    await slot.behavior.emitRealtime(RATE_LIMITS_CHANNEL, {});
    await screen.findByRole("region", { name: "Needs you" });
    expect(row("Review checkout").textContent).toContain("Subagent failed");
  });

  it("drops a provider limit's failure once its retry is cancelled, on a thread and on a subagent", async () => {
    let dismissed = false;
    const limit = () => ({
      message: "You've hit your session limit",
      resetsAt: null,
      timeZone: null,
      scheduled: null,
      ...(dismissed && { dismissed: true }),
    });
    const slot = await renderInbox(
      [
        recent({ id: "limited", title: "Limited work", ...unreadFailure }),
        recent({ id: "parent", title: "Review checkout" }),
        listedChild({ id: "child", title: "Check payments", status: "error" }),
      ],
      {
        settings: { showRunningChildrenWhenCollapsed: false },
        rpc: { getThreadLimits: () => ({ limited: limit(), child: limit() }) },
      },
    );
    await screen.findByText("Limit reached");
    expect(titles("Needs you").sort()).toEqual(["Limited work", "Review checkout"]);
    dismissed = true;
    await slot.behavior.emitRealtime(RATE_LIMITS_CHANNEL, {});
    await waitFor(() => expect(screen.queryByRole("region", { name: "Needs you" })).toBeNull());
    expect(titles("Recent").sort()).toEqual(["Limited work", "Review checkout"]);
    expect(screen.queryByText("Limit reached")).toBeNull();
    expect(within(row("Limited work")).queryByLabelText("Thread failed")).toBeNull();
    expect(within(row("Limited work")).getByRole("button", { name: /^Schedule… for/ })).toBeDefined();
  });

  it("puts Recent before Background in the list and in search results", async () => {
    await renderInbox([
      recent({ id: "busy", title: "Build app", ...working }),
      recent({ id: "idle", title: "Build docs" }),
    ]);

    expect(screen.getAllByRole("region").map((section) => section.getAttribute("aria-label"))).toEqual([
      "Recent",
      "Background",
    ]);
    search("build");
    expect(results()).toEqual(["Build docs", "Build app"]);
  });

  it("highlights the selected thread without moving rows or resetting scroll", async () => {
    const rendered = await renderInbox([
      recent({ id: "pin", title: "Pinned one", isPinned: true }),
      recent({ id: "first", title: "First" }),
      recent({ id: "second", title: "Second" }),
      recent({ id: "busy", title: "Building", ...working }),
      recent({ id: "wait", title: "Waiting", queuedWork: "waiting" }),
    ]);
    toggle("Background");
    toggle("Queued");
    const scroller = region("Recent").closest("[data-list-motion-scroller]")!;
    scroller.scrollTop = 120;
    const order = () => rowLinks().map((link) => link.getAttribute("aria-label"));
    const before = order();
    const List = inbox.component;
    for (const [activeThreadId, name] of [
      ["second", "Second"],
      ["busy", "Building"],
      ["wait", "Waiting"],
      ["pin", "Pinned one"],
    ] as const) {
      rendered.rerender(<List {...listProps} activeThreadId={activeThreadId} />);
      expect(screen.getByRole("link", { current: "page" }).getAttribute("aria-label")).toBe(name);
      expect(order()).toEqual(before);
      expect(scroller.scrollTop).toBe(120);
    }
  });

  it("opens Pinned and Recent but folds Background and Later even with a working thread selected", async () => {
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

    expect(titles("Pinned")).toEqual(["Pinned one"]);
    expect(expanded("Pinned")).toBe(true);
    expect([expanded("Recent"), expanded("Background"), expanded("Later & settled")]).toEqual([true, false, false]);
    expect(titles("Recent")).toEqual(["Unread one"]);
    toggle("Recent");
    expect(rowLinks()).toHaveLength(1);
    expect(within(region("Recent")).getByRole("img", { name: "Unread" })).toBeDefined();

    toggle("Background");
    expect([expanded("Working"), expanded("Queued")]).toEqual([true, false]);
    expect(titles("Working").sort()).toEqual(["Busy one", "Open one"]);
    expect(within(region("Working")).getByRole("link", { name: "Open one", current: "page" })).toBeDefined();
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

  it("keeps an open settled thread in Settled with its way back", async () => {
    await renderInbox([recent({ id: "done", title: "Settled and open" })], {
      activeThreadId: "done",
      rows: [shelfRow("done", { settledAt: AFTER_ACTIVITY() })],
    });

    await screen.findByRole("region", { name: "Later & settled" });
    toggle("Later & settled");
    toggle("Settled");
    const settled = within(region("Settled"));
    expect(settled.getByRole("link", { name: "Atlas · Settled and open", current: "page" })).toBeDefined();
    expect(settled.getByRole("button", { name: "Un-settle thread" })).toBeDefined();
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

    toggle("Recent");
    await within(region("Recent")).findByRole("img", { name: "Unread" });
    toggle("Recent");
    expect(within(row("Back from a snooze")).getByRole("button", { name: "Dismiss Woke marker" })).toBeDefined();
  });

  describe("a closed group with a subagent marked unread", () => {
    const unread = { isUnread: true } as const;
    const middle = listedChild({ id: "middle", title: "Middle child" });
    const unreadDot = (name: string) => within(heading(name)).queryByRole("img", { name: "Unread" });

    it.each([
      ["Recent", "child", [listedChild({ id: "news", title: "Unread child", ...unread })]],
      [
        "Recent",
        "grandchild",
        [middle, listedChild({ id: "news", title: "Unread child", parentThreadId: "middle", ...unread })],
      ],
      ["Pinned", "child", [listedChild({ id: "news", title: "Unread child", ...unread })]],
      [
        "Pinned",
        "grandchild",
        [middle, listedChild({ id: "news", title: "Unread child", parentThreadId: "middle", ...unread })],
      ],
    ] as const)("marks %s for an unread %s while it is closed", async (group, _depth, children) => {
      await renderInbox([recent({ id: "parent", title: "Parent", isPinned: group === "Pinned" }), ...children]);
      toggle(group);

      expect(unreadDot(group)).not.toBeNull();
      toggle(group);
      expect(unreadDot(group)).toBeNull();
      expect(within(childList("Parent")!).getByText("Unread child")).toBeDefined();
    });

    it("leaves the heading unmarked when child alerts are off, except for the parent's own news", async () => {
      const child = listedChild({ id: "news", title: "Unread child", ...unread });
      await renderInbox(
        [
          recent({ id: "parent", title: "Parent" }),
          child,
          recent({ id: "pin", title: "Unread pin", isPinned: true, indicator: "unread-success", ...unread }),
        ],
        { settings: { showRunningChildrenWhenCollapsed: false } },
      );
      toggle("Pinned");

      expect(unreadDot("Recent")).toBeNull();
      expect(unreadDot("Pinned")).not.toBeNull();
    });

    it("leaves the heading unmarked for read or working subagents and hidden side chats", async () => {
      await renderInbox([
        recent({ id: "parent", title: "Parent" }),
        listedChild({ id: "read", title: "Read child" }),
        listedChild({ id: "side", title: "Side chat", isHidden: true, ...unread }),
        recent({ id: "pin", title: "Pin", isPinned: true }),
        listedChild({ id: "busy", title: "Busy child", parentThreadId: "pin", ...working, ...unread }),
      ]);
      toggle("Pinned");

      expect(unreadDot("Recent")).toBeNull();
      expect(unreadDot("Pinned")).toBeNull();
    });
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

    expect(titles("Recent")).toEqual(["Parent of open"]);
    const children = within(childList("Parent of open")!).getAllByRole("link");
    expect(children.map((link) => link.getAttribute("aria-current"))).toEqual(["page"]);
    expect(children[0]!.getAttribute("aria-label")).toContain("Open child");
  });

  it.each(["live", "settled"])("hides the open child on %s parent collapse with alerts off", async (state) => {
    await renderInbox([recent({ id: "parent", title: "Parent" }), listedChild({ id: "child", title: "Open child" })], {
      activeThreadId: "child",
      settings: { showRunningChildrenWhenCollapsed: false },
      rows: state === "settled" ? [shelfRow("parent", { settledAt: AFTER_ACTIVITY() })] : [],
    });
    if (state === "settled") {
      await screen.findByRole("region", { name: "Later & settled" });
      toggle("Later & settled");
      toggle("Settled");
    }
    const open = within(region(state === "settled" ? "Settled" : "Recent"));
    expect(open.queryByRole("list", { name: "Child threads" })).toBeNull();
    const arrow = open.getByRole("button", { name: "1 child thread", expanded: false });
    expect(arrow.textContent).toBe("");
    expect(arrow.querySelector('[data-icon="ChevronRight"]')).not.toBeNull();
    fireEvent.click(arrow);
    expect(arrow.querySelector('[data-icon="ChevronDown"]')).not.toBeNull();
    expect(open.getByRole("link", { name: /Open child thread: Open child/, current: "page" })).toBeDefined();
    fireEvent.click(arrow);
    expect(arrow.getAttribute("aria-expanded")).toBe("false");
    expect(open.queryByRole("list", { name: "Child threads" })).toBeNull();
  });

  it("hides the open grandchild when its own disclosure closes with child alerts off", async () => {
    await renderInbox(
      [
        recent({ id: "parent", title: "Parent" }),
        listedChild({ id: "child", title: "Child" }),
        listedChild({ id: "grandchild", title: "Open grandchild", parentThreadId: "child" }),
      ],
      { activeThreadId: "grandchild", settings: { showRunningChildrenWhenCollapsed: false } },
    );
    fireEvent.click(screen.getByRole("button", { name: "1 child thread" }));
    const disclosure = screen.getByRole("button", { name: "Show 1 grandchild thread for Child" });
    fireEvent.click(disclosure);
    expect(screen.getByRole("link", { name: /^Open grandchild thread:/, current: "page" })).toBeDefined();
    fireEvent.click(disclosure);
    expect(screen.queryByText("Open grandchild")).toBeNull();
    expect(screen.getByText("Child")).toBeDefined();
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
    expect(titles("Recent")).toEqual(["Renaming me"]);
  });
});

describe("Inbox swipe to settle", () => {
  const touch = { pointerType: "touch", pointerId: 1, isPrimary: true, button: 0, clientX: 200, clientY: 40 };

  it("settles on release and uses the same Undo as the menu", async () => {
    const undoToken = "cfb8bb71-7a2a-4d81-a3ab-c497bbd3a154";
    const settle = vi.fn(() => ({ ok: true, reclaim: SETTLED_NOTHING, undoToken }));
    const unsettle = vi.fn(() => ({ ok: true }));
    const rendered = await renderInbox([recent({ id: "notes", title: "Notes" })], { rpc: { settle, unsettle } });
    const link = screen.getByRole("link", { name: "Notes" });
    const end = { ...touch, clientX: 70 };
    fireEvent.pointerDown(link, touch);
    fireEvent.pointerMove(link, end);
    expect(settle).not.toHaveBeenCalled();
    fireEvent.pointerUp(link, end);
    fireEvent.click(link, { detail: 1 });
    await waitFor(() => expect(toastMocks.success).toHaveBeenCalledWith("Thread settled", expect.anything()));
    expect(settle.mock.calls).toEqual([[{ threadId: "notes", replyWhenSaved: true }]]);
    expect(rendered.linkCalls).toEqual([]);
    toastMocks.success.mock.calls.at(-1)![1].action.onClick();
    await waitFor(() => expect(unsettle).toHaveBeenCalledWith({ threadId: "notes", undoToken }));
  });

  it("ignores short, reversed, vertical, cancelled and mouse drags and keeps taps working", async () => {
    const settle = vi.fn();
    const rendered = await renderInbox([recent({ id: "notes", title: "Notes" })], { rpc: { settle } });
    const link = screen.getByRole("link", { name: "Notes" });
    for (const [pointerType, clientX, clientY, releaseX] of [
      ["touch", 170, 40, 170],
      ["touch", 70, 40, 198],
      ["touch", 70, 240, 70],
      ["touch", 320, 40, 320],
      ["touch", 70, 40, null],
      ["mouse", 70, 40, 70],
    ] as const) {
      fireEvent.pointerDown(link, { ...touch, pointerType });
      fireEvent.pointerMove(link, { ...touch, pointerType, clientX, clientY });
      if (releaseX === null) fireEvent.pointerCancel(link, touch);
      else fireEvent.pointerUp(link, { ...touch, pointerType, clientX: releaseX, clientY });
    }
    fireEvent.pointerDown(link, touch);
    fireEvent.pointerMove(link, { ...touch, clientX: 70 });
    fireEvent.pointerDown(document.body, { ...touch, pointerId: 2, isPrimary: false });
    fireEvent.pointerUp(link, { ...touch, clientX: 70 });
    fireEvent.pointerDown(link, touch);
    fireEvent.pointerUp(link, touch);
    fireEvent.click(link);
    expect(rendered.linkCalls).toHaveLength(1);
    expect(settle).not.toHaveBeenCalled();
  });

  it("does not settle working, queued or asking threads", async () => {
    const settle = vi.fn();
    await renderInbox(
      [
        recent({ id: "busy", title: "Busy", ...working }),
        recent({ id: "wait", title: "Waiting", queuedWork: "waiting" }),
        recent({ id: "ask", title: "Question", hasPendingInteraction: true }),
      ],
      { rpc: { settle } },
    );
    toggle("Background");
    toggle("Queued");
    for (const name of ["Busy", "Waiting", "Question"]) {
      const link = screen.getByRole("link", { name });
      fireEvent.pointerDown(link, touch);
      fireEvent.pointerMove(link, { ...touch, clientX: 60 });
      fireEvent.pointerUp(link, { ...touch, clientX: 60 });
    }
    expect(settle).not.toHaveBeenCalled();
  });
});

describe("a failure already read", () => {
  const listed = (overrides: Partial<PluginSidebarThread> & { title?: string }) =>
    listedChild(recent({ id: "build", title: "Broken build", ...overrides }));
  const readFailure = { status: "error", isUnread: false } as const;

  it("leaves Needs you once read, but stays marked as failed in Recent and search until recovery", async () => {
    const threads = [listed({ status: "error", isUnread: true }), recent({ id: "other", title: "Other" })];
    const rendered = await renderInbox(threads);
    expect(titles("Needs you")).toEqual(["Broken build"]);

    const List = inbox.component;
    const show = (key: string, next: PluginSidebarThread, activeThreadId: string) => {
      threads[0] = next;
      rendered.rerender(<List key={key} {...listProps} activeThreadId={activeThreadId} />);
    };
    show("open", listed(readFailure), "build");
    await screen.findByRole("region", { name: "Recent" });
    expect(within(region("Recent")).getByRole("link", { name: "Broken build", current: "page" })).toBeDefined();
    expect(within(row("Broken build")).getByLabelText("Thread failed")).toBeDefined();
    expect(screen.queryByRole("region", { name: "Needs you" })).toBeNull();

    show("left", listed(readFailure), "other");
    await screen.findByRole("region", { name: "Recent" });
    expect(screen.queryByRole("region", { name: "Needs you" })).toBeNull();
    toggle("Recent");
    expect(within(region("Recent")).queryByRole("img", { name: "Unread" })).toBeNull();
    toggle("Recent");
    expect(within(row("Broken build")).getByLabelText("Thread failed")).toBeDefined();
    search("failed");
    expect(results()).toEqual(["Broken build"]);
    expect(within(row("Broken build")).getByLabelText("Thread failed")).toBeDefined();

    show("recovered", listed({ status: "idle" }), "build");
    await screen.findByRole("region", { name: "Recent" });
    expect(within(region("Recent")).getByRole("link", { name: "Broken build", current: "page" })).toBeDefined();
    expect(within(row("Broken build")).queryByLabelText("Thread failed")).toBeNull();
    search("failed");
    expect(results()).toEqual([]);
  });

  it("stays in Pinned, marked as failed", async () => {
    await renderInbox([listed({ ...readFailure, isPinned: true })]);

    expect(titles("Pinned")).toEqual(["Broken build"]);
    expect(within(row("Broken build")).getByLabelText("Thread failed")).toBeDefined();
    expect(screen.queryByRole("region", { name: "Needs you" })).toBeNull();
  });

  it("stays settled, where search finds it", async () => {
    await renderInbox([listed(readFailure)], { rows: [shelfRow("build", { settledAt: AFTER_ACTIVITY() })] });
    await screen.findByRole("region", { name: "Later & settled" });

    search("failed");
    expect(results()).toEqual(["Atlas · Broken build"]);
    search("settled");
    expect(results()).toEqual(["Atlas · Broken build"]);
  });

  it.each([
    ["a question", { hasPendingInteraction: true }, "Waiting for your answer", "Needs you"],
    ["a failed send", { queuedWork: "failed" }, "Send failed", "Needs you"],
    ["a queued message", { queuedWork: "waiting" }, "Queued", "Queued"],
    [
      "background work",
      { activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 1, planMode: 0 } },
      "Command",
      "Working",
    ],
  ] as const)("lets %s speak first", async (_name, state, reason, group) => {
    await renderInbox([listed({ ...readFailure, ...state })], { activeThreadId: "build" });

    if (group !== "Needs you") toggle("Background");
    if (group === "Queued") toggle("Queued");
    expect(titles(group)).toEqual(["Broken build"]);
    expect(row("Broken build").textContent).toContain(`Atlas · ${reason}`);
    expect(within(row("Broken build")).queryByLabelText("Thread failed")).toBeNull();
  });

  it("reads Retrying while bb's retry waits, and Working while a subagent works", async () => {
    await renderInbox(
      [
        listed({ ...readFailure, queuedWork: "waiting" }),
        listed({ ...readFailure, id: "parent", title: "Busy parent", isPinned: true }),
        recent({ id: "c1", title: "Busy child", parentThreadId: "parent", ...working }),
      ],
      {
        activeThreadId: "build",
        rpc: {
          getThreadLimits: () => ({ build: { retry: { id: "retry", sendAt: Date.now() + 60_000, failed: false } } }),
        },
      },
    );

    toggle("Background");
    toggle("Queued");
    expect(titles("Queued")).toEqual(["Broken build"]);
    await waitFor(() => expect(row("Broken build").textContent).toContain("Atlas · Retrying"));
    expect(within(row("Busy parent")).queryByLabelText("Thread failed")).toBeNull();
    expect(within(row("Busy parent")).getByLabelText("Working")).toBeDefined();
  });
});

describe("dragging a subagent onto Recent", () => {
  const undoRevision = "8ff71be2-27bb-405e-845d-51df379fc672";
  const family = () => [
    recent({ id: "parent", title: "Parent", isPinned: true }),
    recent({ id: "child", title: "Child", parentThreadId: "parent" }),
  ];
  const openChild = () => {
    fireEvent.click(within(row("Parent")).getByRole("button", { name: /^\d+ child thread/ }));
    return screen.getByRole("link", { name: /Open child thread: Child/ });
  };
  const armed = () => document.querySelectorAll('[data-nest-drop-target="true"]');

  it("detaches it without an order or a pin, and Undo restores the parent", async () => {
    const setThreadParent = vi.fn(() => ({ ok: true as const, undoRevision }));
    const undoThreadMove = vi.fn(() => ({ ok: true as const }));
    const rendered = await renderInbox([...family(), recent({ id: "other", title: "Other" })], {
      rpc: { setThreadParent, undoThreadMove },
    });
    const { drop } = startDrag(openChild(), heading("Recent"));
    expect([...armed()]).toEqual([heading("Recent")]);
    expect(setThreadParent).not.toHaveBeenCalled();
    drop();

    await waitFor(() =>
      expect(setThreadParent.mock.calls).toEqual([
        [{ threadId: "child", parentThreadId: null, expectedParentId: "parent" }],
      ]),
    );
    expect(armed()).toHaveLength(0);
    expect(expanded("Recent")).toBe(true);
    expect(titles("Recent").sort()).toEqual(["Child", "Other"]);
    expect(titles("Pinned")).toEqual(["Parent"]);
    expect(rendered.rpcCalls.filter(({ method }) => /reorder|^pin/i.test(method))).toEqual([]);

    await waitFor(() =>
      expect(toastMocks.success).toHaveBeenCalledWith(
        "Moved to top level",
        expect.objectContaining({ action: expect.objectContaining({ label: "Undo", onClick: expect.any(Function) }) }),
      ),
    );
    const { action } = toastMocks.success.mock.calls.at(-1)?.[1] as { action: { onClick: () => void } };
    action.onClick();
    await waitFor(() => expect(undoThreadMove).toHaveBeenCalledWith({ threadId: "child", revision: undoRevision }));
    await waitFor(() => expect(titles("Recent")).toEqual(["Other"]));
  });

  it("offers an empty Recent only while a subagent is dragged, and Escape changes nothing", async () => {
    const setThreadParent = vi.fn(() => ({ ok: true as const, undoRevision }));
    await renderInbox(family(), { rpc: { setThreadParent } });
    const child = openChild();
    expect(screen.queryByRole("region", { name: "Recent" })).toBeNull();

    startDrag(child, document.body);
    vi.mocked(document.elementFromPoint).mockReturnValue(heading("Recent"));
    fireEvent.pointerMove(window, { buttons: 1, clientX: 20, clientY: 60, pointerId: 1 });
    expect([...armed()]).toEqual([heading("Recent")]);
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.pointerUp(window, { clientX: 20, clientY: 60, pointerId: 1 });
    expect(screen.queryByRole("region", { name: "Recent" })).toBeNull();
    expect(setThreadParent).not.toHaveBeenCalled();

    const again = startDrag(child, document.body);
    vi.mocked(document.elementFromPoint).mockReturnValue(heading("Recent"));
    again.drop();
    await waitFor(() => expect(setThreadParent).toHaveBeenCalledTimes(1));
    expect(titles("Recent")).toEqual(["Child"]);
  });

  it("does nothing on another heading, or for a thread that has no parent", async () => {
    const setThreadParent = vi.fn(() => ({ ok: true as const, undoRevision }));
    await renderInbox([...family(), recent({ id: "busy", title: "Busy", ...working })], { rpc: { setThreadParent } });
    const child = openChild();

    for (const name of ["Pinned", "Background"]) {
      const { drop } = startDrag(child, heading(name));
      expect(armed()).toHaveLength(0);
      drop();
    }
    startDrag(screen.getByRole("link", { name: "Parent" }), document.body);
    expect(screen.queryByRole("region", { name: "Recent" })).toBeNull();
    fireEvent.pointerUp(window, { clientX: 20, clientY: 30, pointerId: 1 });
    expect(setThreadParent).not.toHaveBeenCalled();
  });

  describe("while other threads start, finish or go", () => {
    const setThreadParent = vi.fn(() => ({ ok: true as const, undoRevision }));
    const quietParent = recent({ id: "parent", title: "Parent" });
    const child = recent({ id: "child", title: "Child", parentThreadId: "parent" });
    const other = recent({ id: "other", title: "Other" });
    const pin = recent({ id: "pin", title: "Pin", isPinned: true });

    async function dragToRecent(initial: PluginSidebarThread[]) {
      setThreadParent.mockClear();
      let threads = initial;
      const sdk = await import("./bb-sdk");
      const useSnapshot = sdk.useSidebarThreads;
      const snapshot = vi.spyOn(sdk, "useSidebarThreads").mockImplementation(() => ({ ...useSnapshot(), threads }));
      onTestFinished(() => snapshot.mockRestore());
      const rendered = await renderInbox(initial, { rpc: { setThreadParent } });
      if (!screen.queryByRole("link", { name: "Parent" })) toggle("Background");
      const { drop } = startDrag(openChild(), document.body);
      const lines = () => [...document.querySelectorAll("section > div > button, section li")];
      const pointerLine = lines().indexOf(heading("Recent"));
      vi.mocked(document.elementFromPoint).mockImplementation(() => lines()[pointerLine] ?? null);
      fireEvent.pointerMove(window, { buttons: 1, clientX: 20, clientY: 30, pointerId: 1 });
      expect([...armed()]).toEqual([heading("Recent")]);
      const List = inbox.component;
      return {
        drop,
        update(next: PluginSidebarThread[]) {
          threads = next;
          rendered.rerender(<List {...listProps} />);
        },
      };
    }

    it.each([
      [
        "another thread starts",
        [quietParent, child, other],
        [quietParent, child, { ...other, ...working }],
        "Working1",
      ],
      [
        "its parent starts and leaves Recent empty",
        [quietParent, child],
        [{ ...quietParent, ...working }, child],
        "Working1",
      ],
      [
        "the last working thread finishes",
        [{ ...quietParent, isPinned: true }, child, { ...other, ...working }],
        [{ ...quietParent, isPinned: true }, child, other],
        null,
      ],
      [
        "its working parent finishes into an empty Recent",
        [{ ...quietParent, ...working }, child],
        [quietParent, child],
        null,
      ],
    ] as const)("still detaches under a still pointer when %s", async (_event, before, after, workingHeading) => {
      const { drop, update } = await dragToRecent([...before]);
      update([...after]);
      expect([...armed()]).toEqual([heading("Recent")]);
      drop();

      if (workingHeading) {
        if (!expanded("Background")) toggle("Background");
        expect(heading("Working").textContent).toBe(workingHeading);
      } else expect(screen.queryByRole("region", { name: "Background" })).toBeNull();
      await waitFor(() =>
        expect(setThreadParent.mock.calls).toEqual([
          [{ threadId: "child", parentThreadId: null, expectedParentId: "parent" }],
        ]),
      );
    });

    it("still detaches under a still pointer when a sibling arrives, then shows the sibling", async () => {
      const initial = family();
      const { drop, update } = await dragToRecent(initial);
      update([...initial, recent({ id: "sibling", title: "Sibling", parentThreadId: "parent" })]);
      expect([...armed()]).toEqual([heading("Recent")]);
      drop();

      expect(within(childList("Parent")!).getByText("Sibling")).toBeDefined();
      await waitFor(() =>
        expect(setThreadParent.mock.calls).toEqual([
          [{ threadId: "child", parentThreadId: null, expectedParentId: "parent" }],
        ]),
      );
    });

    it("removes a sibling immediately but waits until Escape to show a new sibling's question", async () => {
      const initial = family();
      const old = recent({ id: "old", title: "Old", parentThreadId: "parent" });
      const next = recent({ id: "new", title: "New", parentThreadId: "parent", hasPendingInteraction: true });
      const { drop, update } = await dragToRecent([...initial, old]);
      expect(within(childList("Parent")!).getByText("Old")).toBeDefined();
      update([...initial, next]);
      expect(within(childList("Parent")!).queryByText("Old")).toBeNull();
      expect(within(childList("Parent")!).queryByText("New")).toBeNull();
      fireEvent.keyDown(window, { key: "Escape" });

      expect(titles("Needs you")).toEqual(["Parent"]);
      expect(within(childList("Parent")!).getByText("New")).toBeDefined();
      drop();
      expect(setThreadParent).not.toHaveBeenCalled();
    });

    it("shows the new work as soon as Escape cancels, and changes nothing", async () => {
      const { drop, update } = await dragToRecent([quietParent, child, other]);
      update([quietParent, child, { ...other, ...working }]);
      expect(screen.queryByRole("region", { name: "Background" })).toBeNull();
      fireEvent.keyDown(window, { key: "Escape" });

      toggle("Background");
      expect(titles("Working")).toEqual(["Other"]);
      expect(titles("Recent")).toEqual(["Parent"]);
      drop();
      expect(setThreadParent).not.toHaveBeenCalled();
    });

    it("drops a removed thread at once, and ends the drag when the subagent itself is removed", async () => {
      const { drop, update } = await dragToRecent([pin, quietParent, child, other]);
      update([pin, quietParent, child]);
      expect(titles("Recent")).toEqual(["Parent"]);
      update([pin, { ...quietParent, ...working }]);

      expect(armed()).toHaveLength(0);
      expect(heading("Background").textContent).toBe("Background1");
      drop();
      expect(setThreadParent).not.toHaveBeenCalled();
    });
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

  it("keeps a parent's child count accessible but off the row in search", async () => {
    await renderInbox(threads());
    search("Atlas");
    const arrow = within(row("Importer")).getByRole("button", { name: /^1 child thread/, expanded: false });
    expect(arrow.textContent).toBe("");
    expect(arrow.querySelector('[data-icon="ChevronRight"]')).not.toBeNull();
    expect(within(row("Release notes")).queryByRole("button", { name: /child thread/ })).toBeNull();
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
