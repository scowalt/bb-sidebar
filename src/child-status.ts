import type { PluginSidebarThread, PluginSidebarThreadIndicator } from "@get-bb/plugin-sdk/app";
import { hasFailed } from "./lifecycle";

/**
 * What a thread has to tell you, most urgent first: a failure, a raised hand,
 * finished work you have not read, or live work. Project and environment
 * groups count their hidden threads by it.
 */
export type StatusKind = "failed" | "needs-you" | "done" | "working";

/**
 * What a parent card says about its subtree when the list is collapsed.
 *
 * One kind per thread, most urgent first: a failure beats a raised hand,
 * which beats live work. The same order picks the glyph the badge draws when
 * children disagree. A child is never "done": bb marks a finished turn as
 * news for top-level threads only, since a child's result goes to its parent.
 */
export type ChildStatusKind = Exclude<StatusKind, "done">;

const CHILD_STATUS_KINDS: readonly ChildStatusKind[] = ["failed", "needs-you", "working"];

interface ChildStatusSummary {
  failed: number;
  needsYou: number;
  working: number;
  /** The most urgent kind present, or null when every child is idle and read. */
  dominant: ChildStatusKind | null;
}

/**
 * Every indicator this sidebar draws itself. bb adds kinds faster than the
 * plugin ships: a kind missing here is drawn with bb's own glyph and label
 * (see StatusGlyph and StatusOrTime), so users never lose a status bb shows.
 * A test fails the build when the pinned SDK names a kind this list lacks.
 */
export const KNOWN_INDICATORS = [
  "background-agent",
  "background-command",
  "draft",
  "none",
  "plan-mode",
  "queued-failed",
  "queued-waiting",
  "runtime",
  "unread-error",
  "unread-success",
  "waiting-for-input",
  "workflow",
  "working-draft",
] as const satisfies readonly PluginSidebarThreadIndicator[];

const knownIndicators: ReadonlySet<string> = new Set(KNOWN_INDICATORS);

/** Whether this sidebar has its own glyph and wording for the indicator. */
export function isKnownIndicator(indicator: PluginSidebarThreadIndicator): boolean {
  return knownIndicators.has(indicator);
}

/**
 * The `default` branch of a switch over every indicator. Its `never`
 * parameter fails typecheck when a new SDK kind has no case; at runtime it
 * hands back the unknown kind, which callers pass to bb to draw.
 */
export function unhandledIndicator(indicator: never): PluginSidebarThreadIndicator {
  return indicator;
}

/**
 * Whether a thread is working, for display. App code passes
 * isThreadWorkingForDisplay from working-tree.ts with each thread's own row
 * status; this shared module cannot call bb's status resolver itself.
 */
export type ThreadWorking = (thread: PluginSidebarThread) => boolean;

export function threadNewsKind(thread: PluginSidebarThread): Exclude<StatusKind, "working"> | null {
  if (threadFailed(thread)) return "failed";
  if (threadAsksForInput(thread)) return "needs-you";
  if (thread.indicator === "unread-success") return "done";
  return null;
}

/**
 * bb keeps unread state for top-level threads only, so a child's failed turn
 * never reads "unread-error": its status says it failed, as for a permanent
 * park.
 */
export function childStatusKind(thread: PluginSidebarThread, isWorking: ThreadWorking): ChildStatusKind | null {
  if (hasFailed(thread)) return "failed";
  const news = threadNewsKind(thread);
  if (news !== null && news !== "done") return news;
  return isWorking(thread) ? "working" : null;
}

export function childStatusSummary(
  threads: readonly PluginSidebarThread[],
  isWorking: ThreadWorking,
): ChildStatusSummary {
  const summary: ChildStatusSummary = {
    failed: 0,
    needsYou: 0,
    working: 0,
    dominant: null,
  };
  for (const thread of threads) {
    if (thread.isArchived) continue;
    switch (childStatusKind(thread, isWorking)) {
      case "failed":
        summary.failed += 1;
        break;
      case "needs-you":
        summary.needsYou += 1;
        break;
      case "working":
        summary.working += 1;
        break;
      default:
        break;
    }
  }
  summary.dominant = CHILD_STATUS_KINDS.find((kind) => childStatusCount(summary, kind) > 0) ?? null;
  return summary;
}

function childStatusCount(summary: ChildStatusSummary, kind: ChildStatusKind): number {
  switch (kind) {
    case "failed":
      return summary.failed;
    case "needs-you":
      return summary.needsYou;
    case "working":
      return summary.working;
  }
}

/**
 * The counts as tooltip text, e.g. ", 1 failed, 2 need you". Empty when
 * nothing in the subtree needs a word.
 */
export function childStatusPhrase(summary: ChildStatusSummary): string {
  const parts: string[] = [];
  if (summary.failed > 0) parts.push(`${summary.failed} failed`);
  if (summary.needsYou > 0) parts.push(`${summary.needsYou} need you`);
  if (summary.working > 0) parts.push(`${summary.working} working`);
  return parts.length > 0 ? `, ${parts.join(", ")}` : "";
}

/** The indicator whose glyph and tone stand for a kind. */
export function childStatusIndicator(kind: StatusKind): PluginSidebarThreadIndicator {
  switch (kind) {
    case "failed":
      return "unread-error";
    case "needs-you":
      return "waiting-for-input";
    case "done":
      return "unread-success";
    case "working":
      return "runtime";
  }
}

/** Whether a child thread's last turn failed. bb's resolver gives it no indicator for that. */
export function isFailedChild(thread: Pick<PluginSidebarThread, "parentThreadId" | "status">): boolean {
  return thread.parentThreadId !== null && thread.status === "error";
}

/**
 * A failed child as its row draws it: "unread-error", which in bb's resolver
 * outranks every other indicator and another plugin's row status. bb keeps
 * that indicator for unread top-level threads; a child gets it until its next
 * turn whether read or not, as on the parent's badge, so the label leaves out
 * bb's "Unread".
 */
export function withChildFailure(thread: PluginSidebarThread): PluginSidebarThread {
  if (!isFailedChild(thread)) return thread;
  return { ...thread, indicator: "unread-error", indicatorLabel: "Thread failed" };
}

/** Whether a thread is blocked on the user: a question, an approval, or a prompt. */
export function threadAsksForInput(thread: PluginSidebarThread): boolean {
  return thread.hasPendingInteraction || thread.indicator === "waiting-for-input";
}

/**
 * Whether a thread's row reads Failed: its last turn or its queued work
 * failed. bb marks a failure unread only on a top-level thread, so a child,
 * including an orphan shown as its own row, counts by its status until its
 * next turn. A read top-level failure counts no longer, as in bb.
 */
function threadFailed(thread: PluginSidebarThread): boolean {
  return thread.indicator === "unread-error" || thread.queuedWork === "failed" || isFailedChild(thread);
}

/** Whether a thread asks for the user or failed: the user's cue, never "working". */
export function threadNeedsAttention(thread: PluginSidebarThread): boolean {
  return threadAsksForInput(thread) || threadFailed(thread);
}

/**
 * Every thread with a descendant that waits on the user. A child's question
 * is shown under its parent rather than in its own row, so the parent's
 * placement has to answer for it: such a tree belongs in Active, and wakes
 * from a snooze, just as it would if the parent itself had asked.
 *
 * Walks up from each asking thread; archived ancestors and cycles stop it.
 */
export function threadsWithAskingDescendants(threads: readonly PluginSidebarThread[]): ReadonlySet<string> {
  const askers = askingThreadsByThread(threads, threadAsksForInput);
  return new Set([...askers].filter(([id, ids]) => ids.some((asker) => asker !== id)).map(([id]) => id));
}

/**
 * For each thread, the asking threads among itself and its descendants, over
 * any thread shape, given what counts as asking. The server's thread lists
 * have no row indicator, so the server asks with `hasPendingInteraction`
 * alone, and so does the app where it compares with the server's record.
 * Failures (`hasFailed`) roll up to ancestors through it the same way.
 */
export function askingThreadsByThread<
  T extends { readonly id: string; readonly parentThreadId: string | null; readonly isArchived?: boolean },
>(threads: readonly T[], asks: (thread: T) => boolean): ReadonlyMap<string, readonly string[]> {
  const result = new Map<string, string[]>();
  const add = (id: string, asker: string) => {
    const askers = result.get(id);
    if (askers) askers.push(asker);
    else result.set(id, [asker]);
  };
  let byId: ReadonlyMap<string, T> | undefined;
  for (const thread of threads) {
    if (thread.isArchived || !asks(thread)) continue;
    add(thread.id, thread.id);
    if (thread.parentThreadId === null) continue;
    byId ??= new Map(threads.map((candidate) => [candidate.id, candidate]));
    const visited = new Set([thread.id]);
    let parent = byId.get(thread.parentThreadId);
    while (parent && !parent.isArchived && !visited.has(parent.id)) {
      visited.add(parent.id);
      add(parent.id, thread.id);
      parent = parent.parentThreadId === null ? undefined : byId.get(parent.parentThreadId);
    }
  }
  return result;
}

/** Visible descendants in sibling order; archived branches and cycles stop. */
export function childSubtree(
  children: readonly PluginSidebarThread[],
  childrenByParent: ReadonlyMap<string, readonly PluginSidebarThread[]>,
): PluginSidebarThread[] {
  const result: PluginSidebarThread[] = [];
  const visited = new Set<string>();
  const visit = (siblings: readonly PluginSidebarThread[]) => {
    for (const child of siblings) {
      if (child.isArchived || visited.has(child.id)) continue;
      visited.add(child.id);
      result.push(child);
      visit(childrenByParent.get(child.id) ?? []);
    }
  };
  visit(children);
  return result;
}
