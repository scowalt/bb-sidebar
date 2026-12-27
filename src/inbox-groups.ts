import type { PluginSidebarThread } from "@get-bb/plugin-sdk";
import { childSubtree, threadAsksForInput, threadNeedsAttention } from "./child-status";

export type InboxShelvedShelf = "snoozed" | "parked" | "settled";

export type InboxShelf = "pinned" | "inbox" | "working" | "inactive" | InboxShelvedShelf;

export type InboxGroup =
  | "attention"
  | "current"
  | "pinned"
  | "working"
  | "queued"
  | "recent"
  | "inactive"
  | InboxShelvedShelf;

export interface InboxAlert {
  kind: "question" | "send-failed" | "failed";
  fromSubagent: boolean;
}

export interface InboxEntry {
  shelf: InboxShelf;
  thread: PluginSidebarThread;
}

export interface InboxRow extends InboxEntry {
  group: InboxGroup;
  problem: InboxAlert | null;
  busy: boolean;
}

type InboxGroups = Record<InboxGroup, InboxRow[]>;

export const INBOX_GROUP_LABELS: Record<InboxGroup, string> = {
  attention: "Needs you",
  current: "Open thread",
  pinned: "Pinned",
  working: "Working",
  queued: "Queued",
  recent: "Recent",
  inactive: "Inactive",
  snoozed: "Snoozed",
  parked: "Parked",
  settled: "Settled",
};

export function isShelvedShelf(shelf: InboxShelf): shelf is InboxShelvedShelf {
  return shelf === "snoozed" || shelf === "parked" || shelf === "settled";
}

export function inboxAlertLabel({ kind, fromSubagent }: InboxAlert): string {
  switch (kind) {
    case "question":
      return fromSubagent ? "Subagent has a question" : "Waiting for your answer";
    case "send-failed":
      return fromSubagent ? "Subagent send failed" : "Send failed";
    case "failed":
      return fromSubagent ? "Subagent failed" : "Thread failed";
  }
}

function ownAlert(thread: PluginSidebarThread): InboxAlert["kind"] | null {
  if (threadAsksForInput(thread)) return "question";
  if (thread.queuedWork === "failed") return "send-failed";
  return threadNeedsAttention(thread) ? "failed" : null;
}

function treeAlert(thread: PluginSidebarThread, descendants: readonly PluginSidebarThread[]): InboxAlert | null {
  const own = ownAlert(thread);
  if (own) return { kind: own, fromSubagent: false };
  const below = descendants.flatMap((child) => ownAlert(child) ?? []);
  const kind = below.find((alert) => alert !== "question") ?? below[0];
  return kind ? { kind, fromSubagent: true } : null;
}

export function layoutInbox(
  entries: readonly InboxEntry[],
  {
    selectedId,
    held,
    childrenByParent,
    isBusy,
  }: {
    selectedId: string | null;
    held: { threadId: string; group: InboxGroup } | null;
    childrenByParent: ReadonlyMap<string, readonly PluginSidebarThread[]>;
    isBusy: (thread: PluginSidebarThread) => boolean;
  },
): InboxGroups {
  const groups: InboxGroups = {
    attention: [],
    current: [],
    pinned: [],
    working: [],
    queued: [],
    recent: [],
    inactive: [],
    snoozed: [],
    parked: [],
    settled: [],
  };
  for (const { shelf, thread } of entries) {
    const live = !isShelvedShelf(shelf);
    const descendants = childSubtree(childrenByParent.get(thread.id) ?? [], childrenByParent);
    const alert = live ? treeAlert(thread, descendants) : null;
    const busy = live && !alert && isBusy(thread);
    const readFailure = thread.status === "error" && !busy && thread.queuedWork !== "waiting";
    const problem = alert ?? (readFailure ? { kind: "failed", fromSubagent: false } : null);
    let group: InboxGroup;
    if (alert) group = "attention";
    else if (held?.threadId === thread.id) group = held.group;
    else if (shelf === "pinned") group = "pinned";
    else if (thread.id === selectedId) group = "current";
    else if (isShelvedShelf(shelf)) group = shelf;
    else if (thread.queuedWork === "waiting") group = "queued";
    else if (busy) group = "working";
    else if (descendants.some((child) => child.queuedWork === "waiting")) group = "queued";
    else group = shelf === "inactive" ? "inactive" : "recent";
    groups[group].push({ shelf, thread, group, problem, busy });
  }
  return groups;
}
