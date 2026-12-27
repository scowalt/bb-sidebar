import type { PluginSidebarThread } from "@get-bb/plugin-sdk";
import { childSubtree, threadAsksForInput, threadNeedsAttention, type ThreadWorking } from "./child-status";
import { hasFailed } from "./lifecycle";

export type InboxShelvedShelf = "snoozed" | "parked" | "settled";

export type InboxShelf = "pinned" | "inbox" | "working" | "inactive" | InboxShelvedShelf;

export type InboxGroup = "attention" | "pinned" | "recent" | "working" | "queued" | "inactive" | InboxShelvedShelf;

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
  pinned: "Pinned",
  recent: "Recent",
  working: "Working",
  queued: "Queued",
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

function ownAlert(
  thread: PluginSidebarThread,
  isDismissed: (thread: PluginSidebarThread) => boolean,
): InboxAlert["kind"] | null {
  if (threadAsksForInput(thread)) return "question";
  if (thread.queuedWork === "failed") return "send-failed";
  return threadNeedsAttention(thread) && !isDismissed(thread) ? "failed" : null;
}

function treeAlert(
  thread: PluginSidebarThread,
  descendants: readonly PluginSidebarThread[],
  isRetrying: (child: PluginSidebarThread) => boolean,
  isDismissed: (thread: PluginSidebarThread) => boolean,
): InboxAlert | null {
  const own = ownAlert(thread, isDismissed);
  if (own) return { kind: own, fromSubagent: false };
  const below = descendants.flatMap((child) => {
    const alert = ownAlert(child, isDismissed);
    return alert === "failed" && isRetrying(child) ? [] : (alert ?? []);
  });
  const kind = below.find((alert) => alert !== "question") ?? below[0];
  return kind ? { kind, fromSubagent: true } : null;
}

export function layoutInbox(
  entries: readonly InboxEntry[],
  {
    held,
    childrenByParent,
    isWorking,
    isRetrying,
    isDismissed,
  }: {
    held: { threadId: string; group: InboxGroup } | null;
    childrenByParent: ReadonlyMap<string, readonly PluginSidebarThread[]>;
    isWorking: ThreadWorking;
    isRetrying: (child: PluginSidebarThread) => boolean;
    /** Whether the user cancelled the retry or Continue of the thread's provider limit, and so is done with its failure. */
    isDismissed: (thread: PluginSidebarThread) => boolean;
  },
): InboxGroups {
  const groups: InboxGroups = {
    attention: [],
    pinned: [],
    recent: [],
    working: [],
    queued: [],
    inactive: [],
    snoozed: [],
    parked: [],
    settled: [],
  };
  for (const { shelf, thread } of entries) {
    const live = !isShelvedShelf(shelf);
    const descendants = childSubtree(childrenByParent.get(thread.id) ?? [], childrenByParent);
    const alert = live ? treeAlert(thread, descendants, isRetrying, isDismissed) : null;
    const busy =
      live && !alert && (isWorking(thread) || descendants.some((child) => !hasFailed(child) && isWorking(child)));
    const readFailure = thread.status === "error" && !busy && thread.queuedWork !== "waiting" && !isDismissed(thread);
    const problem = alert ?? (readFailure ? { kind: "failed", fromSubagent: false } : null);
    let group: InboxGroup;
    if (alert) group = "attention";
    else if (held?.threadId === thread.id) group = held.group;
    else if (shelf === "pinned") group = "pinned";
    else if (isShelvedShelf(shelf)) group = shelf;
    else if (thread.queuedWork === "waiting") group = "queued";
    else if (busy) group = "working";
    else if (descendants.some((child) => child.queuedWork === "waiting")) group = "queued";
    else group = shelf === "inactive" ? "inactive" : "recent";
    groups[group].push({ shelf, thread, group, problem, busy });
  }
  return groups;
}
