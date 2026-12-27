import { useEffect, useMemo, useRef, useState } from "react";
import {
  useRpc,
  useSidebarThreadRowStatus,
  useSidebarThreadRowStatuses,
  type PluginSidebarThreadRowStatus,
} from "@get-bb/plugin-sdk/app";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk";
import { errorDetail, toast } from "./lib/toast";
import { readStoredValue, writeStoredValue } from "./lib/storage-codec";
import { STORAGE_KEYS } from "./lib/storage-keys";
import type { bbSidebarRpcContract } from "./contract";
import { EMPTY_RECLAIM, type ReclaimSummary } from "./reclaim";
import { confirmShelved } from "./shelved-toast";
import { promptToCloseSettledPorts } from "./settled-port-prompt";
import { announcePortsClosed } from "./OpenPorts";
import {
  canPark,
  canSnooze,
  parkBlocker,
  type ParkBlocker,
  formatSnoozeWakeTime,
  hasFailed,
  type ParkMode,
  parkModeOf,
  resolveRowShelf,
  resolveWakeReason,
  placementSignals,
  sidebarThreadSignals,
  snoozeBlocker,
  type ThreadShelf,
  waitsOnlyOnScheduledSends,
} from "./lifecycle";
import { nextWakeDelayMs } from "./snooze-time";
import { askingThreadsByThread, threadsWithAskingDescendants } from "./child-status";
import { resolveThreadTitlesIn, threadDisplayTitle } from "./inbox";
import { threadTreeIds } from "./thread-tree";
import { useLimitActions } from "./RateLimits";
import { limitOf } from "./rate-limit-labels";
import type { LifecycleRows } from "./useLifecycleRows";
import type { RowContextMenuProps } from "./RowContextMenu";

export interface SettleAnimation {
  cancel(): void;
  random: boolean;
}

const noticeSeen = { decode: (stored: string | null) => stored === "true", encode: String };
const randomNotice = "Settle animations are random by default. Choose one in Settings → BB Sidebar → Appearance.";

export interface LifecycleApi {
  shelfFor(thread: PluginSidebarThread): ThreadShelf;
  canPark(thread: PluginSidebarThread): boolean;
  canSnooze(thread: PluginSidebarThread): boolean;
  parkBlocker(thread: PluginSidebarThread): ParkBlocker | null;
  snoozeBlocker(thread: PluginSidebarThread): ParkBlocker | null;
  wakeAtFor(thread: PluginSidebarThread): number | null;
  settledAtFor(thread: PluginSidebarThread): number | null;
  returnedFor(thread: PluginSidebarThread): boolean;
  wokeFor(thread: PluginSidebarThread): boolean;
  acknowledgeWake(threadId: string): Promise<boolean>;
  parkedAtFor(thread: PluginSidebarThread): number | null;
  /** How the thread is parked, even while a permanent park shows it in Active; null when not parked. */
  parkModeFor(thread: PluginSidebarThread): ParkMode | null;
  park(threadId: string, mode?: ParkMode): Promise<boolean>;
  resume(threadId: string): Promise<boolean>;
  settle(threadId: string, animation?: SettleAnimation): Promise<boolean>;
  unsettle(threadId: string): Promise<boolean>;
  snooze(threadId: string, snoozedUntil: number): Promise<boolean>;
  unsnooze(threadId: string): Promise<boolean>;
}

type LifecycleMutation = "park" | "resume" | "settle" | "unsettle" | "snooze" | "unsnooze" | "acknowledgeWake";
type LifecycleMutationRequest = { expectedRevision?: string } & (
  | { method: "snooze"; threadId: string; snoozedUntil: number }
  | { method: "settle"; threadId: string; animation?: SettleAnimation }
  | { method: "park"; threadId: string; mode: ParkMode }
  | { method: "unsettle"; threadId: string; undoToken?: string }
  | {
      method: Exclude<LifecycleMutation, "snooze" | "unsettle" | "settle" | "park">;
      threadId: string;
    }
);

const SUCCESS_MESSAGE: Record<Exclude<LifecycleMutation, "snooze" | "acknowledgeWake">, string> = {
  park: "Thread parked",
  resume: "Thread returned to the inbox",
  settle: "Thread settled",
  unsettle: "Thread returned to the inbox",
  unsnooze: "Thread woke up",
};

const ERROR_MESSAGE: Record<LifecycleMutation, string> = {
  park: "Could not park thread",
  resume: "Could not resume thread",
  settle: "Could not settle thread",
  unsettle: "Could not un-settle thread",
  snooze: "Could not snooze thread",
  unsnooze: "Could not wake thread",
  acknowledgeWake: "Could not dismiss Woke marker",
};

/**
 * Whether another plugin's status on the thread's row runs, such as "Waiting
 * for CI". Rows then offer no Park, Snooze or Settle for it, as for a thread
 * that is working. This guard is the UI's alone: the server, automatic settle
 * and `bb sidebar` never see row statuses, and shelves do not move for it.
 */
export function useRowStatusRuns(threadId: string): boolean {
  return useSidebarThreadRowStatus(threadId)?.tone === "running";
}

/**
 * What an Active card offers to file its thread away. A permanent park needs
 * no idle thread, so the card offers it while the thread works, and offers
 * Resume instead while a failure or a question shows a permanent park here.
 */
export function useCardShelving(
  lifecycle: LifecycleApi,
  thread: PluginSidebarThread,
  parkThread: (thread: PluginSidebarThread, mode?: ParkMode) => void,
) {
  const runs = useRowStatusRuns(thread.id);
  const canArchive = lifecycle.canPark(thread);
  const canShelve = !runs && canArchive;
  const parkedPermanently = lifecycle.parkModeFor(thread) === "permanent";
  const parkMenu: Pick<RowContextMenuProps, "onPark" | "onParkPermanently" | "onResume"> = {
    onPark: canShelve && !parkedPermanently ? () => parkThread(thread) : undefined,
    onParkPermanently: parkedPermanently ? undefined : () => parkThread(thread, "permanent"),
    onResume: parkedPermanently ? () => void lifecycle.resume(thread.id) : undefined,
  };
  return { canArchive, canShelve, canSnooze: !runs && lifecycle.canSnooze(thread), parkMenu };
}

/**
 * The thread whose running row status stops a park, snooze or settle, if any.
 * A park or a snooze files one thread, so only its own status counts, as the
 * working guard reads only the thread. A settle files the whole tree, which
 * the server refuses while any thread in it is working.
 */
function runningRowStatusThread(
  threadId: string,
  wholeTree: boolean,
  threads: readonly PluginSidebarThread[],
  rowStatuses: ReadonlyMap<string, PluginSidebarThreadRowStatus>,
): PluginSidebarThread | undefined {
  const live = threads.filter((thread) => !thread.isArchived);
  const ids = new Set(wholeTree ? threadTreeIds(live, threadId) : [threadId]);
  return live.find((thread) => ids.has(thread.id) && rowStatuses.get(thread.id)?.tone === "running");
}

/**
 * Classifies threads onto shelves from the plugin's own lifecycle rows.
 *
 * `now` is state, not a render-time clock read: a snooze that elapses must
 * move its row without waiting for an unrelated re-render, and re-reading the
 * clock during render would make the classification unstable.
 */
export function useLifecycle(
  threads: readonly PluginSidebarThread[],
  lifecycleRows: LifecycleRows,
  activeThreadId: string | null,
): LifecycleApi {
  const recovery = useLimitActions();
  const rpc = useRpc<typeof bbSidebarRpcContract>();
  const { rows } = lifecycleRows;
  const randomNoticeShown = useRef(false);
  // Use the open thread, including navigation from search and other panes.
  // A stale cached token cannot dismiss a later return on another device.
  const activeRow = activeThreadId ? rows.get(activeThreadId) : undefined;
  const returnToken = activeRow?.returnToken;
  useEffect(() => {
    if (!activeThreadId || !returnToken) return;
    void rpc.call("acknowledgeReturn", { threadId: activeThreadId, returnToken }).catch(() => {
      // Keep the thread visible if the host is offline. Opening it again retries.
    });
  }, [activeThreadId, returnToken, rpc]);
  const [now, setNow] = useState(() => Date.now());
  // Keyed by membership, so the API below keeps its identity across the
  // thread updates that do not change who is waiting on a child.
  const askingParentKey = [...threadsWithAskingDescendants(threads)].sort().join("\n");
  const askingParentIds = useMemo(
    () => new Set(askingParentKey === "" ? [] : askingParentKey.split("\n")),
    [askingParentKey],
  );
  // Who asks, by bb's own flag, as the server records it when a snooze puts
  // questions off.
  const askersKey = JSON.stringify(
    [...askingThreadsByThread(threads, (thread) => thread.hasPendingInteraction)].sort(([left], [right]) =>
      left.localeCompare(right),
    ),
  );
  const askers = useMemo(() => new Map<string, readonly string[]>(JSON.parse(askersKey)), [askersKey]);
  // Threads that failed, or have a descendant that did.
  const failingKey = [...askingThreadsByThread(threads, hasFailed).keys()].sort().join("\n");
  const failingIds = useMemo(() => new Set(failingKey === "" ? [] : failingKey.split("\n")), [failingKey]);

  const inFlight = useRef(new Map<string, LifecycleMutation>());
  // Read at error time, so the API below keeps its identity across thread updates.
  const latestThreads = useRef(threads);
  latestThreads.current = threads;
  const rowStatuses = useSidebarThreadRowStatuses();
  const latestRowStatuses = useRef(rowStatuses);
  latestRowStatuses.current = rowStatuses;
  const moveVersions = useRef(new Map<string, number>());

  // Arm one timer for the soonest wake instead of polling: the shelf empties
  // the moment a snooze expires, and nothing ticks while nothing is snoozed.
  useEffect(() => {
    // Read a fresh clock here rather than trusting `now`: `now` is only
    // updated when a timer fires, so arming from it after a long idle period
    // would schedule a new snooze far too late.
    const armedAt = Date.now();
    const delay = nextWakeDelayMs(
      [...rows.values()].flatMap((row) => (row.snoozedUntil === null ? [] : [row.snoozedUntil])),
      armedAt,
    );
    if (delay === null) return;
    const timer = setTimeout(() => setNow(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [now, rows]);

  const lifecycle = useMemo<LifecycleApi>(() => {
    const scheduledSendAt = (thread: PluginSidebarThread) => recovery?.scheduledSends[thread.id];
    const waitsOnlyOnScheduled = (thread: PluginSidebarThread) =>
      waitsOnlyOnScheduledSends(thread.queuedWork, scheduledSendAt(thread), now);
    // A descendant's question counts as the parent's own: it brings the tree
    // back from any shelf, ends a snooze, and blocks parking it again. A
    // descendant's failure brings back a permanent park the same way.
    const signalsFor = (thread: PluginSidebarThread) => {
      const signals = sidebarThreadSignals(thread);
      return {
        ...signals,
        hasPendingInteraction: signals.hasPendingInteraction || askingParentIds.has(thread.id),
        hasFailed: failingIds.has(thread.id),
        askingThreadIds: askers.get(thread.id) ?? [],
      };
    };
    // One mutation per thread at a time. The write publishes on the realtime
    // channel, and that subscription refreshes every client after success.
    const mutate = async (request: LifecycleMutationRequest): Promise<boolean> => {
      const { method, threadId } = request;
      // Every way to shelve a thread ends here, Undo included. A permanent
      // park waits on nothing a running row status reports, so it goes ahead.
      const running =
        (method === "park" && request.mode !== "permanent") || method === "snooze" || method === "settle"
          ? runningRowStatusThread(threadId, method === "settle", latestThreads.current, latestRowStatuses.current)
          : undefined;
      if (running) {
        const status = latestRowStatuses.current.get(running.id)?.label;
        toast.error(ERROR_MESSAGE[method], {
          description: `${threadDisplayTitle(running)} is still running: ${status}`,
        });
        return false;
      }
      if (inFlight.current.has(threadId)) return false;
      inFlight.current.set(threadId, method);
      const moveVersion = (moveVersions.current.get(threadId) ?? 0) + 1;
      moveVersions.current.set(threadId, moveVersion);
      const isCurrent = () => moveVersions.current.get(threadId) === moveVersion;
      toast.dismiss(`settled-ports:${threadId}`);
      let reclaim: ReclaimSummary | Promise<ReclaimSummary> = EMPTY_RECLAIM;
      let settleUndoToken: string | undefined;
      let revision: string | undefined;
      const row = rows.get(threadId);
      const unsnoozeWakeAt = method === "unsnooze" ? (row?.snoozedUntil ?? null) : null;
      const expectedRevision = request.expectedRevision ?? (method === "unsnooze" ? row?.revision : undefined);
      const input = { threadId, ...(expectedRevision && { expectedRevision }) };
      // Undo of a Resume parks the thread again the way it was parked.
      const resumedMode = method === "resume" ? parkModeOf(row) : null;
      // Moving on must not wait for the thread's machine to stop its agent.
      const fileAway = { ...input, replyWhenSaved: true as const };
      const released = (result: { reclaim?: ReclaimSummary; reclaimToken?: string }) =>
        result.reclaimToken === undefined
          ? (result.reclaim ?? EMPTY_RECLAIM)
          : rpc.call("getReclaimResult", { reclaimToken: result.reclaimToken }).then(
              (answer) => answer.reclaim,
              // The thread is filed either way. Only the reminder is lost.
              () => EMPTY_RECLAIM,
            );
      try {
        if (method === "snooze" || method === "park") {
          const result =
            method === "snooze"
              ? await rpc.call("snooze", { ...fileAway, snoozedUntil: request.snoozedUntil })
              : // An ordinary park sends no mode, as before park modes.
                await rpc.call("park", { ...fileAway, ...(request.mode === "permanent" && { mode: request.mode }) });
          revision = result.revision;
          reclaim = released(result);
        } else if (method === "settle") {
          const result = await rpc.call("settle", fileAway);
          settleUndoToken = result.undoToken;
          reclaim = released(result);
        } else if (method === "unsettle") {
          revision = (
            await rpc.call("unsettle", { threadId, ...(request.undoToken ? { undoToken: request.undoToken } : {}) })
          ).revision;
        } else if (method === "acknowledgeWake") {
          if (!row?.revision) throw new Error("Refresh the sidebar to dismiss this marker.");
          await rpc.call(method, { threadId, expectedRevision: row.revision });
        } else {
          // Only a toast supplies a revision on the request itself. The row's
          // revision above also guards ordinary Wake now.
          revision = (await rpc.call(method, request.expectedRevision ? { ...input, undo: true } : input)).revision;
        }
      } catch (error) {
        const description = errorDetail(error);
        toast.error(ERROR_MESSAGE[method], {
          // The server names threads by their stored titles.
          description: description && resolveThreadTitlesIn(description, latestThreads.current),
        });
        return false;
      } finally {
        inFlight.current.delete(threadId);
      }

      // Capture the server's revision before the next list refresh. Never
      // offer an unguarded Undo during an app/server version mismatch.
      const undo = (action: LifecycleMutationRequest) =>
        revision
          ? {
              label: "Undo",
              onClick: () => void mutate({ ...action, expectedRevision: revision }),
            }
          : undefined;

      if (method === "resume") {
        toast.success(SUCCESS_MESSAGE.resume, {
          action: undo({ method: "park", threadId, mode: resumedMode ?? "until-activity" }),
        });
      } else if (method === "park") {
        void confirmShelved(
          request.mode === "permanent" ? "Thread parked permanently" : SUCCESS_MESSAGE.park,
          { describe: (reminder) => reminder, action: undo({ method: "resume", threadId }), isCurrent },
          reclaim,
        );
      } else if (method === "snooze") {
        // The wake time is the headline; the reminder follows it, because a
        // snooze releases the same resources a settle does.
        const wakes = `Wakes ${formatSnoozeWakeTime(request.snoozedUntil)}`;
        void confirmShelved(
          "Thread snoozed",
          {
            describe: (reminder) => (reminder === undefined ? wakes : `${wakes} · ${reminder}`),
            action: undo({ method: "unsnooze", threadId }),
            isCurrent,
          },
          reclaim,
        );
      } else if (method === "settle") {
        void promptToCloseSettledPorts(
          threadId,
          // Stopping the agent ends what it left running. Asking sooner would
          // offer to close ports that are about to close on their own.
          async () => {
            await reclaim;
            return rpc.call("getThreadPorts", { threadId });
          },
          // Whatever the answer, the row's plug may now be stale.
          (ports) =>
            rpc.call("closeThreadPorts", { threadId, ports }).finally(() => {
              const environmentId = latestThreads.current.find((thread) => thread.id === threadId)?.environment?.id;
              if (environmentId) announcePortsClosed([environmentId]);
            }),
          isCurrent,
        );
        // Share the existing confirmation. Check storage at settle time so a
        // second window sees the acknowledgement. The ref covers blocked storage.
        const key = STORAGE_KEYS.randomSettleNotice.key;
        const showNotice = request.animation?.random && !randomNoticeShown.current && !readStoredValue(key, noticeSeen);
        if (showNotice) {
          randomNoticeShown.current = true;
          writeStoredValue(key, noticeSeen, true);
        }
        // Undo restores lifecycle rows captured by this action, including the
        // children's previous shelves. Released resources and pins stay released.
        void confirmShelved(
          SUCCESS_MESSAGE.settle,
          {
            describe: (reminder) => (showNotice ? [reminder, randomNotice].filter(Boolean).join(". ") : reminder),
            notice: showNotice,
            isCurrent,
            action: settleUndoToken
              ? {
                  label: "Undo",
                  onClick: () => {
                    request.animation?.cancel();
                    void mutate({ method: "unsettle", threadId, undoToken: settleUndoToken });
                  },
                }
              : undefined,
          },
          reclaim,
        );
      } else if (method === "unsettle") {
        // A snapshot Undo is final: a generic redo would overwrite children
        // deliberately preserved by the selective restore.
        toast.success(request.undoToken ? "Settling undone" : SUCCESS_MESSAGE.unsettle, {
          action: request.undoToken ? undefined : undo({ method: "settle", threadId }),
        });
      } else if (method === "unsnooze") {
        // Undo is only offered while the captured wake time is still ahead;
        // a row whose snooze already elapsed has no schedule left to restore.
        const undoWakeAt = unsnoozeWakeAt !== null && unsnoozeWakeAt > Date.now() ? unsnoozeWakeAt : null;
        const scheduled = limitOf(recovery?.rows[threadId])?.scheduled;
        if (
          scheduled &&
          !scheduled.failed &&
          scheduled.sendAt === undoWakeAt &&
          rows.get(threadId)?.continueMessageId === scheduled.id
        ) {
          // Wake leaves the send queued. Undo could recreate a wait after cancellation.
          toast.success(SUCCESS_MESSAGE.unsnooze, {
            description: "Wake now doesn’t cancel Continue.",
          });
          return true;
        }
        toast.success(SUCCESS_MESSAGE.unsnooze, {
          action: undoWakeAt === null ? undefined : undo({ method: "snooze", threadId, snoozedUntil: undoWakeAt }),
        });
      }
      return true;
    };
    return {
      shelfFor: (thread) => {
        const row = rows.get(thread.id);
        const signals = placementSignals(signalsFor(thread), {
          row,
          queuedWork: thread.queuedWork,
          scheduledSendAt: scheduledSendAt(thread),
          now,
        });
        return resolveRowShelf(row, signals, now, thread.isPinned);
      },
      canPark: (thread) => canPark(signalsFor(thread)),
      canSnooze: (thread) => canSnooze(signalsFor(thread), waitsOnlyOnScheduled(thread)),
      parkBlocker: (thread) => parkBlocker(signalsFor(thread)),
      snoozeBlocker: (thread) => snoozeBlocker(signalsFor(thread), waitsOnlyOnScheduled(thread)),
      wakeAtFor: (thread) => rows.get(thread.id)?.snoozedUntil ?? null,
      parkedAtFor: (thread) => rows.get(thread.id)?.parkedAt ?? null,
      parkModeFor: (thread) => parkModeOf(rows.get(thread.id)),
      park: (threadId, mode = "until-activity") => mutate({ method: "park", threadId, mode }),
      resume: (threadId) => mutate({ method: "resume", threadId }),
      settledAtFor: (thread) => rows.get(thread.id)?.settledAt ?? null,
      returnedFor: (thread) => rows.get(thread.id)?.returnToken != null,
      wokeFor: (thread) => resolveWakeReason(rows.get(thread.id), signalsFor(thread), now) !== null,
      acknowledgeWake: (threadId) => mutate({ method: "acknowledgeWake", threadId }),
      settle: (threadId, animation) => mutate({ method: "settle", threadId, animation }),
      unsettle: (threadId) => mutate({ method: "unsettle", threadId }),
      unsnooze: (threadId) => mutate({ method: "unsnooze", threadId }),
      snooze: (threadId, snoozedUntil) => mutate({ method: "snooze", threadId, snoozedUntil }),
    };
  }, [askingParentIds, askers, failingIds, now, rows, rpc, recovery]);

  const snoozed = activeRow?.revision ? threads.find((thread) => thread.id === activeThreadId) : undefined;
  const wakeRevision = snoozed && lifecycle.wokeFor(snoozed) ? activeRow?.revision : undefined;
  useEffect(() => {
    if (!activeThreadId || !wakeRevision || inFlight.current.get(activeThreadId) === "acknowledgeWake") return;
    void rpc.call("acknowledgeWake", { threadId: activeThreadId, expectedRevision: wakeRevision }).catch(() => {
      // A click or another window may already have dismissed this revision.
    });
  }, [activeThreadId, wakeRevision, rpc]);
  return lifecycle;
}
