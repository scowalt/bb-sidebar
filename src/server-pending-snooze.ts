import type { ServerContext } from "./server-context";
import type { StoredLifecycleRow } from "./server-lifecycle";

/** A snooze set during the thread's own turn waits for that turn to end. */
export function createPendingSnoozes(
  ctx: ServerContext,
  lifecycle: {
    readOne(threadId: string): StoredLifecycleRow | null;
    clear(threadId: string): void;
    publishLifecycleChanges(threadIds: readonly string[]): void;
  },
) {
  const { readOne, clear, publishLifecycleChanges } = lifecycle;

  /**
   * Start a snooze set during the thread's own turn, now that the turn has
   * ended. Its final reply came before this moment, so only later attention
   * wakes it. This is the same shelf choice, so its Undo and Woke revision
   * stay valid.
   */
  const startPendingSnooze = (thread: { id: string; latestAttentionAt: number }): boolean => {
    if (!readOne(thread.id)?.snoozePending) return false;
    ctx.db
      .prepare(`UPDATE thread_lifecycle SET snooze_pending = 0, snoozed_at = ? WHERE thread_id = ?`)
      .run(Math.max(Date.now(), thread.latestAttentionAt), thread.id);
    publishLifecycleChanges([thread.id]);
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

  return { startPendingSnooze, dropPendingSnooze, startOrphanedPendingSnoozes };
}
