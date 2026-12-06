import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { ServerContext } from "./server-context";
import type { SettledOverride } from "./auto-settle";
import { LIFECYCLE_TAG } from "./rpc-tags";
import { canPark, parkModeOf, type ParkMode, resolveRowShelf, rowParkSignals } from "./lifecycle";
import { threadTreeIds } from "./thread-tree";
import { shelfRowIds } from "./inbox";

/** One-time data repairs that need bb's thread tree, which SQL cannot see. */
export const LIFECYCLE_BACKFILLS_MIGRATION = `CREATE TABLE IF NOT EXISTS lifecycle_backfills (
  name TEXT PRIMARY KEY
)`;
// The first repair ("settled-child-rows") reached only children with no row.
// This one also reaches children whose own row leaves them Active, so it runs
// once more on installs that already ran the first.
const SETTLED_CHILD_ROWS_BACKFILL = "settled-child-rows-v2";

export interface StoredLifecycleRow {
  threadId: string;
  parkedAt?: number | null;
  parkMode?: ParkMode | null;
  settledAt: number | null;
  settledOverride: SettledOverride | null;
  snoozedUntil: number | null;
  snoozedAt: number | null;
  snoozePending?: boolean;
  snoozedQuestionThreadIds?: string[];
}
interface LifecycleDbRow {
  thread_id: string;
  parked_at: number | null;
  park_mode: ParkMode | null;
  settled_at: number | null;
  settled_override: SettledOverride | null;
  snoozed_until: number | null;
  snoozed_at: number | null;
  snooze_pending: number;
  snoozed_question_thread_ids: string | null;
}

/** RPC results cannot carry undefined, so a row without questions omits the key. */
function snoozedQuestions(stored: string | null): Pick<StoredLifecycleRow, "snoozedQuestionThreadIds"> {
  return stored === null ? {} : { snoozedQuestionThreadIds: JSON.parse(stored) as string[] };
}

const SELECT_LIFECYCLE = `SELECT thread_id, settled_at, settled_override, snoozed_until, snoozed_at,
                                 snooze_pending, parked_at, park_mode, snoozed_question_thread_ids
                            FROM thread_lifecycle`;

function fromDb(row: LifecycleDbRow): StoredLifecycleRow {
  return {
    threadId: row.thread_id,
    parkedAt: row.parked_at,
    ...(row.park_mode === null ? {} : { parkMode: row.park_mode }),
    settledAt: row.settled_at,
    settledOverride: row.settled_override,
    snoozedUntil: row.snoozed_until,
    snoozedAt: row.snoozed_at,
    snoozePending: row.snooze_pending === 1,
    ...snoozedQuestions(row.snoozed_question_thread_ids),
  };
}

export function createServerLifecycle(ctx: ServerContext) {
  const readAll = (): StoredLifecycleRow[] => (ctx.db.prepare(SELECT_LIFECYCLE).all() as LifecycleDbRow[]).map(fromDb);

  const readOne = (threadId: string): StoredLifecycleRow | null => {
    const row = ctx.db.prepare(`${SELECT_LIFECYCLE} WHERE thread_id = ?`).get(threadId) as LifecycleDbRow | undefined;
    return row ? fromDb(row) : null;
  };

  const write = (row: StoredLifecycleRow, publish = true): void => {
    ctx.db
      .prepare(
        `INSERT INTO thread_lifecycle
         (thread_id, settled_at, settled_override, snoozed_until, snoozed_at, snooze_pending, parked_at,
          park_mode, snoozed_question_thread_ids)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(thread_id) DO UPDATE SET
         settled_at = excluded.settled_at,
         settled_override = excluded.settled_override,
         snoozed_until = excluded.snoozed_until,
         snoozed_at = excluded.snoozed_at,
         snooze_pending = excluded.snooze_pending,
         parked_at = excluded.parked_at,
         park_mode = excluded.park_mode,
         snoozed_question_thread_ids = excluded.snoozed_question_thread_ids`,
      )
      .run(
        row.threadId,
        row.settledAt,
        row.settledOverride,
        row.snoozedUntil,
        row.snoozedAt,
        row.snoozePending ? 1 : 0,
        row.parkedAt ?? null,
        row.parkedAt == null ? null : (row.parkMode ?? "until-activity"),
        row.snoozedQuestionThreadIds?.length ? JSON.stringify(row.snoozedQuestionThreadIds) : null,
      );
    if (publish) {
      ctx.bb.rpc.experimental_invalidate([LIFECYCLE_TAG]);
    }
  };

  const writeMany = ctx.db.transaction((rows: readonly StoredLifecycleRow[]) => {
    for (const row of rows) write(row, false);
  });

  const publishLifecycleChanges = (threadIds: readonly string[]): void => {
    if (threadIds.length === 0) return;
    ctx.bb.rpc.experimental_invalidate([LIFECYCLE_TAG]);
  };

  const clear = (threadId: string): void => {
    ctx.db.prepare(`DELETE FROM thread_lifecycle WHERE thread_id = ?`).run(threadId);
    ctx.bb.rpc.experimental_invalidate([LIFECYCLE_TAG]);
  };

  const clearSettlingState = (threadId: string): boolean => {
    const row = readOne(threadId);
    // A permanent park outlasts the thread's own turns.
    if (parkModeOf(row) === "permanent") return false;
    if (row === null || (row.settledAt === null && row.settledOverride === null && row.parkedAt == null)) {
      return false;
    }
    if (row.snoozedUntil === null) {
      ctx.db.prepare(`DELETE FROM thread_lifecycle WHERE thread_id = ?`).run(threadId);
    } else {
      write(
        {
          ...row,
          settledAt: null,
          settledOverride: null,
        },
        false,
      );
    }
    ctx.bb.rpc.experimental_invalidate([LIFECYCLE_TAG]);
    return true;
  };

  /**
   * Start a snooze set during the thread's own turn, now that the turn has
   * ended. Its final reply came before this moment, so only later attention
   * wakes it.
   */
  const startPendingSnooze = (thread: { id: string; latestAttentionAt: number }): boolean => {
    const row = readOne(thread.id);
    if (!row?.snoozePending) return false;
    write({ ...row, snoozePending: false, snoozedAt: Math.max(Date.now(), thread.latestAttentionAt) });
    return true;
  };

  /** A failed turn is news the user has not seen, so its snooze never starts. */
  const dropPendingSnooze = (threadId: string): void => {
    if (readOne(threadId)?.snoozePending) clear(threadId);
  };

  /**
   * A pending snooze outlived the server that would have seen its turn end.
   * Start each one from when it was requested: the thread may then wake on
   * its own last reply, but nothing newer can stay hidden.
   */
  const startOrphanedPendingSnoozes = (): void => {
    const ids = (
      ctx.db.prepare(`SELECT thread_id FROM thread_lifecycle WHERE snooze_pending = 1`).all() as Array<{
        thread_id: string;
      }>
    ).map((row) => row.thread_id);
    ctx.db.prepare(`UPDATE thread_lifecycle SET snooze_pending = 0 WHERE snooze_pending = 1`).run();
    publishLifecycleChanges(ids);
  };

  const sameLifecycle = (left: StoredLifecycleRow | null, right: StoredLifecycleRow | null) =>
    JSON.stringify(left) === JSON.stringify(right);

  type AncestorThread = Pick<
    Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["get"]>>,
    "id" | "parentThreadId" | "archivedAt" | "deletedAt"
  >;

  const wakeAncestors = async (
    thread: { id: string; parentThreadId: string | null },
    {
      automaticOnly = false,
      threadsById,
    }: {
      automaticOnly?: boolean;
      threadsById?: ReadonlyMap<string, AncestorThread>;
    } = {},
  ) => {
    if (thread.parentThreadId === null) return [];
    // Capture all shelves before the first lookup, including ancestors whose
    // IDs we will only learn after an earlier request finishes.
    const previousRows = new Map(readAll().map((row) => [row.threadId, row]));
    const visited = new Set([thread.id]);
    const ancestors: string[] = [];
    let parentId: string | null = thread.parentThreadId;
    while (parentId !== null && !visited.has(parentId)) {
      visited.add(parentId);
      let parent: AncestorThread | undefined;
      try {
        // RPCs and policy passes already loaded the complete tree. Do not
        // introduce another network failure after their shelf writes succeed.
        parent = threadsById ? threadsById.get(parentId) : await ctx.bb.sdk.threads.get({ threadId: parentId });
      } catch (error) {
        ctx.bb.log.warn(
          `Could not load ancestor ${parentId}: ${error instanceof Error ? error.message : String(error)}`,
        );
        break;
      }
      if (!parent || parent.archivedAt !== null || parent.deletedAt !== null) break;
      ancestors.push(parent.id);
      parentId = parent.parentThreadId;
    }
    // A Settle completed while the ancestors were loading. Keep that newer
    // decision rather than reopening a tree that is already quiet again.
    if (readOne(thread.id)?.settledAt != null) return [];
    const changed = ctx.db.transaction(() => {
      const ids: string[] = [];
      for (const id of ancestors) {
        const row = readOne(id);
        if (!row || (row.settledAt === null && row.parkedAt == null && row.snoozedUntil === null)) continue;
        // A newer manual shelf choice wins over this older child event and
        // protects the ancestors above it as well.
        if (!sameLifecycle(row, previousRows.get(id) ?? null)) break;
        // Reversing an automatic rule is not new child activity. Keep the
        // user's manual shelf choice, including older parent-only settles.
        if (automaticOnly && (row.settledOverride != null || row.parkedAt != null || row.snoozedUntil != null)) break;
        // Child work does not end a permanent park; the ancestors above it still wake.
        if (parkModeOf(row) === "permanent") continue;
        ctx.db.prepare(`DELETE FROM thread_lifecycle WHERE thread_id = ?`).run(id);
        ids.push(id);
      }
      return ids;
    })();
    publishLifecycleChanges(changed);
    return changed;
  };

  // Pin, reparent and tree Settle must not validate the same old state.
  const pinParentChanges = new Set<string>();

  const withThreadChanges = async <T>(threadIds: string[], change: () => Promise<T>): Promise<T> => {
    if (threadIds.some((id) => pinParentChanges.has(id))) {
      throw new Error("Thread update already in progress. Try again.");
    }
    threadIds.forEach((id) => pinParentChanges.add(id));
    try {
      return await change();
    } finally {
      threadIds.forEach((id) => pinParentChanges.delete(id));
    }
  };

  const withPinParentChange = <T>(threadId: string, change: () => Promise<T>) => withThreadChanges([threadId], change);

  const readInboxOrder = (): string[] =>
    (
      ctx.db
        .prepare(
          `SELECT thread_id
             FROM inbox_order
            ORDER BY sort_index ASC, thread_id ASC`,
        )
        .all() as Array<{ thread_id: string }>
    ).map((row) => row.thread_id);

  const replaceInboxOrder = ctx.db.transaction((inboxThreadIds: string[]) => {
    ctx.db.prepare(`DELETE FROM inbox_order`).run();
    const insert = ctx.db.prepare(`INSERT INTO inbox_order (thread_id, sort_index) VALUES (?, ?)`);
    inboxThreadIds.forEach((threadId, index) => insert.run(threadId, index));
  });

  // Both endpoints supply complete activity summaries. Project groups provide
  // visible rows in one call; only the paged thread endpoint includes helpers.
  // Use one source per read so an older project row cannot resurrect an archived
  // or deleted thread omitted from the newer thread list.
  const loadPolicyThreads = async (includeHidden = false) => {
    if (!includeHidden) {
      const projects = await ctx.bb.sdk.projects.list({ include: "threads", includePersonal: true });
      return projects.flatMap((project) =>
        "threads" in project
          ? project.threads.filter(
              (thread) => thread.archivedAt === null && thread.deletedAt === null && thread.visibility === "visible",
            )
          : [],
      );
    }
    const byId = new Map<string, Awaited<ReturnType<typeof ctx.bb.sdk.threads.list>>[number]>();
    // Same page size as port discovery; bb sets no upper bound on this list.
    const limit = 500;
    for (let offset = 0; ; offset += limit) {
      const page = await ctx.bb.sdk.threads.list({ archived: false, includeHidden: true, limit, offset });
      for (const thread of page) {
        if (thread.archivedAt === null && thread.deletedAt === null) byId.set(thread.id, { ...thread });
        else byId.delete(thread.id);
      }
      if (page.length < limit) break;
    }
    return [...byId.values()];
  };

  /** One thread under loadPolicyThreads' rules, without listing every thread. */
  const loadPolicyThread = async (threadId: string, includeHidden = false) => {
    const [thread] = await ctx.bb.sdk.threads.list({ threadIds: [threadId], archived: false, includeHidden, limit: 1 });
    if (!thread || thread.id !== threadId || thread.archivedAt !== null || thread.deletedAt !== null) return undefined;
    return includeHidden || thread.visibility === "visible" ? thread : undefined;
  };

  type CleanupThread = Awaited<ReturnType<typeof loadPolicyThreads>>[number];

  const threadSignals = (thread: CleanupThread) => ({
    ...rowParkSignals(thread),
    isUnread: thread.lastReadAt === null || thread.latestAttentionAt > thread.lastReadAt,
    latestAttentionAt: thread.latestAttentionAt,
  });

  const settleTree = (threads: readonly CleanupThread[], threadId: string) => {
    const ids = new Set(threadTreeIds(threads, threadId));
    const tree = threads.filter((thread) => ids.has(thread.id));
    if (!tree.some((thread) => thread.id === threadId)) {
      throw new Error("Thread is no longer available");
    }
    return tree;
  };

  const loadSettleTree = async (threadId: string) => settleTree(await loadPolicyThreads(true), threadId);

  // A child's own row that does not shelve it: none, an explicit Active, or a
  // snooze that has run out. A live snooze or a park is the user's choice.
  const leavesChildActive = (row: StoredLifecycleRow | null, now: number) =>
    row === null ||
    (row.settledAt === null && row.parkedAt == null && (row.snoozedUntil === null || row.snoozedUntil <= now));

  /**
   * Rows that file quiet children inside a settled tree with that tree, as a
   * tree Settle does. The sidebar already draws such a child inside its
   * settled parent; without the row the server counts it as Active, where it
   * protects a shared workspace from cleanup forever. The tree's row is the
   * one the sidebar places it by: its top thread's. A child with something
   * newer to say than that settle keeps its own row.
   */
  const settledTreeRows = (
    threads: readonly CleanupThread[],
    candidates: readonly CleanupThread[],
    now: number,
  ): StoredLifecycleRow[] => {
    const byId = new Map(threads.map((thread) => [thread.id, thread] as const));
    const rowIds = shelfRowIds(threads);
    return candidates.flatMap((thread) => {
      const topId = rowIds.get(thread.id);
      if (thread.pinnedAt !== null || !topId || topId === thread.id) return [];
      const top = byId.get(topId)!;
      const topRow = readOne(topId);
      if (!topRow || resolveRowShelf(topRow, threadSignals(top), now, top.pinnedAt !== null) !== "settled") return [];
      if (!leavesChildActive(readOne(thread.id), now) || !canPark(threadSignals(thread))) return [];
      if (thread.latestAttentionAt > topRow.settledAt!) return [];
      return [
        {
          threadId: thread.id,
          settledAt: topRow.settledAt,
          settledOverride: topRow.settledOverride,
          snoozedUntil: null,
          snoozedAt: null,
          parkedAt: null,
        },
      ];
    });
  };

  const loadThreadsWithAncestors = async (threadIds: readonly string[]) => {
    const byId = new Map<string, CleanupThread>();
    const asked = new Set<string>();
    let wanted = [...new Set(threadIds)];
    while (wanted.length) {
      for (const id of wanted) asked.add(id);
      // bb takes at most 200 ids per call.
      for (let start = 0; start < wanted.length; start += 200) {
        const page = await ctx.bb.sdk.threads.list({
          threadIds: wanted.slice(start, start + 200),
          archived: false,
          includeHidden: true,
          limit: 200,
        });
        for (const thread of page) {
          if (thread.archivedAt === null && thread.deletedAt === null) byId.set(thread.id, thread);
        }
      }
      wanted = [...byId.values()].flatMap((thread) =>
        thread.parentThreadId !== null && !asked.has(thread.parentThreadId) ? [thread.parentThreadId] : [],
      );
    }
    return [...byId.values()];
  };

  const describeThreads = async (threadIds: readonly string[], now = Date.now()) => {
    const threads = await loadThreadsWithAncestors(threadIds);
    const byId = new Map(threads.map((thread) => [thread.id, thread] as const));
    const rowIds = shelfRowIds(threads);
    const facts = new Map<
      string,
      { settled: boolean; environmentId: string | null; hostId: string | null; isWorktree: boolean }
    >();
    for (const threadId of threadIds) {
      const thread = byId.get(threadId);
      if (!thread) continue;
      const top = byId.get(rowIds.get(threadId) ?? threadId) ?? thread;
      const shelf = resolveRowShelf(readOne(top.id) ?? undefined, threadSignals(top), now, top.pinnedAt !== null);
      facts.set(threadId, {
        settled: shelf === "settled",
        environmentId: thread.environmentId,
        hostId: thread.environmentHostId,
        isWorktree: thread.environmentIsWorktree === true,
      });
    }
    return facts;
  };

  // Settle wrote only the root's row before it covered whole trees, and a
  // child archived when its tree settled came back from the archive without
  // one. Repair those trees once.
  const backfillSettledChildRows = (threads: readonly CleanupThread[], now = Date.now()): string[] => {
    const done = ctx.db.prepare(`SELECT 1 FROM lifecycle_backfills WHERE name = ?`);
    if (done.get(SETTLED_CHILD_ROWS_BACKFILL)) return [];
    const written = ctx.db.transaction(() => {
      const rows = settledTreeRows(threads, threads, now);
      for (const row of rows) write(row, false);
      ctx.db.prepare(`INSERT OR IGNORE INTO lifecycle_backfills (name) VALUES (?)`).run(SETTLED_CHILD_ROWS_BACKFILL);
      return rows.map((row) => row.threadId);
    })();
    publishLifecycleChanges(written);
    return written;
  };

  /** A thread back from the archive inside a settled tree is settled with it, with its subtree. */
  const settleUnarchivedTree = async (threadId: string, now = Date.now()): Promise<string[]> => {
    const threads = await loadPolicyThreads(true);
    const ids = new Set(threadTreeIds(threads, threadId));
    const written = ctx.db.transaction(() => {
      const rows = settledTreeRows(
        threads,
        threads.filter((thread) => ids.has(thread.id)),
        now,
      );
      for (const row of rows) write(row, false);
      return rows.map((row) => row.threadId);
    })();
    publishLifecycleChanges(written);
    return written;
  };

  return {
    readAll,
    readOne,
    write,
    writeMany,
    publishLifecycleChanges,
    clear,
    clearSettlingState,
    startPendingSnooze,
    dropPendingSnooze,
    startOrphanedPendingSnoozes,
    sameLifecycle,
    wakeAncestors,
    withThreadChanges,
    withPinParentChange,
    readInboxOrder,
    replaceInboxOrder,
    loadPolicyThreads,
    loadPolicyThread,
    threadSignals,
    settleTree,
    loadSettleTree,
    backfillSettledChildRows,
    settleUnarchivedTree,
    describeThreads,
  };
}

export type CleanupThread = Awaited<ReturnType<ReturnType<typeof createServerLifecycle>["loadPolicyThreads"]>>[number];
