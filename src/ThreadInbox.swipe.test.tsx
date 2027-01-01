import { describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import {
  defaultSidebarSettings,
  loadInboxApp,
  renderReadyInbox,
  SETTLED_NOTHING,
  thread,
  toastMocks,
} from "./test-inbox";

await loadInboxApp();

const touch = { pointerType: "touch", pointerId: 1, isPrimary: true, button: 0, clientX: 200, clientY: 40 };
const end = { ...touch, clientX: 70 };
const snoozeButton = () => screen.queryByRole("combobox", { name: "Snooze" });
const settleButton = () => screen.queryByRole("button", { name: "Settle" });
const toggle = (name: string) =>
  fireEvent.click(within(screen.getByRole("region", { name })).getAllByRole("button")[0]!);

async function renderInbox({
  threads = [thread({ id: "notes", title: "Notes" })],
  rpc,
}: Partial<Parameters<typeof renderReadyInbox>[0]> = {}) {
  const rendered = renderReadyInbox({
    threads,
    rpc: {
      getSidebarSettings: () => ({ ...defaultSidebarSettings, threadDisplay: "inbox", inactiveThreadsEnabled: false }),
      getScheduledSends: () => ({}),
      getThreadLimits: () => ({}),
      ...rpc,
    },
  });
  await screen.findByRole("button", { name: "Search threads" });
  return rendered;
}

function swipe(name = "Notes") {
  const link = screen.getByRole("link", { name });
  fireEvent.pointerDown(link, touch);
  fireEvent.pointerMove(link, end);
  fireEvent.pointerUp(link, end);
  fireEvent.lostPointerCapture(link, end);
  fireEvent.click(link, { detail: 1 });
}

function tap(target: HTMLElement) {
  fireEvent.pointerDown(target, touch);
  fireEvent.pointerUp(target, touch);
  fireEvent.click(target, { detail: 1 });
}

describe("Inbox swipe actions", () => {
  it("settles only after a tap and uses the same Undo as the menu", async () => {
    const undoToken = "cfb8bb71-7a2a-4d81-a3ab-c497bbd3a154";
    const settle = vi.fn(() => ({ ok: true, reclaim: SETTLED_NOTHING, undoToken }));
    const unsettle = vi.fn(() => ({ ok: true }));
    const rendered = await renderInbox({ rpc: { settle, unsettle } });
    swipe();
    expect(settle).not.toHaveBeenCalled();
    expect(snoozeButton()?.textContent).toBe("Snooze");
    tap(settleButton()!);
    await waitFor(() => expect(toastMocks.success).toHaveBeenCalledWith("Thread settled", expect.anything()));
    expect(settle.mock.calls).toEqual([[{ threadId: "notes", replyWhenSaved: true }]]);
    expect(rendered.linkCalls).toEqual([]);
    toastMocks.success.mock.calls.at(-1)![1].action.onClick();
    await waitFor(() => expect(unsettle).toHaveBeenCalledWith({ threadId: "notes", undoToken }));
  });

  it.each(["1 hour", "Pick date & time…"])("snoozes through the %s option without offering Park", async (choice) => {
    const snooze = vi.fn(() => ({ ok: true }));
    const rendered = await renderInbox({ rpc: { snooze } });
    swipe();
    const trigger = snoozeButton()!;
    trigger.hasPointerCapture = () => false;
    tap(trigger);
    const option = await screen.findByRole("option", { name: choice });
    expect(screen.queryByRole("option", { name: "Park thread" })).toBeNull();
    tap(option);
    if (choice === "Pick date & time…") {
      const dialog = await screen.findByRole("dialog", { name: "Snooze until" });
      tap(within(dialog).getByLabelText("Time"));
      expect(snooze).not.toHaveBeenCalled();
      tap(within(dialog).getByRole("button", { name: "Snooze" }));
    }
    await waitFor(() =>
      expect(snooze.mock.calls).toEqual([
        [{ threadId: "notes", snoozedUntil: expect.any(Number), replyWhenSaved: true }],
      ]),
    );
    expect(rendered.linkCalls).toEqual([]);
    expect(settleButton()).toBeNull();
  });

  it("dismisses with Escape, an outside tap or a slide back without opening the thread", async () => {
    const rendered = await renderInbox();
    swipe();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(settleButton()).toBeNull();
    swipe();
    tap(document.body);
    expect(settleButton()).toBeNull();
    swipe();
    const link = screen.getByRole("link", { name: "Notes" });
    tap(link);
    expect(settleButton()).toBeNull();
    swipe();
    fireEvent.pointerDown(link, end);
    fireEvent.pointerMove(link, touch);
    fireEvent.pointerUp(link, touch);
    fireEvent.click(link);
    expect(settleButton()).toBeNull();
    expect(rendered.linkCalls).toEqual([]);
    tap(link);
    expect(rendered.linkCalls).toHaveLength(1);
  });

  it("slides back across the action buttons without settling", async () => {
    const settle = vi.fn();
    const rendered = await renderInbox({ rpc: { settle } });
    swipe();
    const action = settleButton()!;
    fireEvent.pointerDown(action, end);
    fireEvent.pointerMove(action, touch);
    fireEvent.pointerUp(action, touch);
    fireEvent.click(action);
    expect(settleButton()).toBeNull();
    expect(settle).not.toHaveBeenCalled();
    expect(rendered.linkCalls).toEqual([]);
  });

  it("ignores short, reversed, vertical, cancelled and mouse drags and keeps taps working", async () => {
    const settle = vi.fn();
    const rendered = await renderInbox({ rpc: { settle } });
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
      expect(settleButton()).toBeNull();
    }
    fireEvent.pointerDown(link, touch);
    fireEvent.pointerMove(link, end);
    fireEvent.pointerDown(document.body, { ...touch, pointerId: 2, isPrimary: false });
    fireEvent.pointerUp(link, end);
    expect(settleButton()).toBeNull();
    tap(link);
    expect(rendered.linkCalls).toHaveLength(1);
    expect(settle).not.toHaveBeenCalled();
  });

  it("offers only Snooze on a question and neither action on working or queued threads", async () => {
    const settle = vi.fn();
    const threads = [
      thread({ id: "busy", title: "Busy", status: "active", runtimeStatus: "active", indicator: "runtime" }),
      thread({ id: "wait", title: "Waiting", queuedWork: "waiting" }),
      thread({ id: "ask", title: "Question", hasPendingInteraction: true }),
    ];
    await renderInbox({ threads, rpc: { settle } });
    toggle("Background");
    toggle("Queued");
    for (const name of ["Busy", "Waiting", "Question"]) {
      swipe(name);
      expect(settleButton()).toBeNull();
      expect(!!snoozeButton()).toBe(name === "Question");
    }
    expect(settle).not.toHaveBeenCalled();
  });

  it("offers only Settle on snoozed rows and only Snooze on settled rows", async () => {
    const rows = [
      { threadId: "later", snoozedAt: Date.now(), snoozedUntil: Date.now() + 3600000, settledAt: null, parkedAt: null },
      { threadId: "done", snoozedAt: null, snoozedUntil: null, settledAt: Date.now(), parkedAt: null },
    ];
    await renderInbox({
      threads: [thread({ id: "later", title: "Later" }), thread({ id: "done", title: "Done" })],
      rpc: { listLifecycle: () => ({ rows }) },
    });
    await screen.findByRole("region", { name: "Later & settled" });
    toggle("Later & settled");
    toggle("Snoozed");
    toggle("Settled");
    swipe("bb · Later");
    expect(snoozeButton()).toBeNull();
    expect(settleButton()).not.toBeNull();
    swipe("bb · Done");
    expect(snoozeButton()).not.toBeNull();
    expect(settleButton()).toBeNull();
  });
});
