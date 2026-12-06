import type { ServerContext } from "./server-context";
import type { SettledOverride } from "./auto-settle";
import type { ParkMode } from "./lifecycle";

export interface StoredLifecycleRow {
  threadId: string;
  parkedAt?: number | null;
  parkMode?: ParkMode | null;
  settledAt: number | null;
  settledOverride: SettledOverride | null;
  snoozedUntil: number | null;
  snoozedAt: number | null;
  continueMessageId?: string;
  returnToken?: string;
  snoozePending?: boolean;
  snoozedQuestionThreadIds?: string[];
}
export interface LifecycleDbRow {
  thread_id: string;
  parked_at: number | null;
  park_mode: ParkMode | null;
  settled_at: number | null;
  settled_override: SettledOverride | null;
  snoozed_until: number | null;
  snoozed_at: number | null;
  continue_message_id: string | null;
  return_token: string | null;
  snooze_pending: number;
  snoozed_question_thread_ids: string | null;
}

/** RPC results cannot carry undefined, so a row without questions omits the key. */
function snoozedQuestions(stored: string | null): Pick<StoredLifecycleRow, "snoozedQuestionThreadIds"> {
  return stored === null ? {} : { snoozedQuestionThreadIds: JSON.parse(stored) as string[] };
}

export const SELECT_LIFECYCLE = `SELECT thread_id, settled_at, settled_override, snoozed_until, snoozed_at,
                                 snooze_pending, parked_at, park_mode, continue_message_id, return_token,
                                 snoozed_question_thread_ids
                            FROM thread_lifecycle`;

export function lifecycleRow(row: LifecycleDbRow): StoredLifecycleRow {
  return {
    threadId: row.thread_id,
    parkedAt: row.parked_at,
    ...(row.park_mode === null ? {} : { parkMode: row.park_mode }),
    settledAt: row.settled_at,
    settledOverride: row.settled_override,
    snoozedUntil: row.snoozed_until,
    snoozedAt: row.snoozed_at,
    snoozePending: row.snooze_pending === 1,
    ...(row.return_token !== null && { returnToken: row.return_token }),
    ...(row.continue_message_id !== null && { continueMessageId: row.continue_message_id }),
    ...snoozedQuestions(row.snoozed_question_thread_ids),
  };
}

/** Insert or replace a thread's lifecycle row. */
export function writeLifecycleRow(db: ServerContext["db"], row: StoredLifecycleRow): void {
  db.prepare(
    `INSERT INTO thread_lifecycle
       (thread_id, settled_at, settled_override, snoozed_until, snoozed_at, snooze_pending, parked_at,
        park_mode, continue_message_id, return_token, snoozed_question_thread_ids)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(thread_id) DO UPDATE SET
       settled_at = excluded.settled_at,
       settled_override = excluded.settled_override,
       snoozed_until = excluded.snoozed_until,
       snoozed_at = excluded.snoozed_at,
       snooze_pending = excluded.snooze_pending,
       parked_at = excluded.parked_at,
       park_mode = excluded.park_mode,
       continue_message_id = excluded.continue_message_id,
       return_token = excluded.return_token,
       snoozed_question_thread_ids = excluded.snoozed_question_thread_ids`,
  ).run(
    row.threadId,
    row.settledAt,
    row.settledOverride,
    row.snoozedUntil,
    row.snoozedAt,
    row.snoozePending ? 1 : 0,
    row.parkedAt ?? null,
    row.parkedAt == null ? null : (row.parkMode ?? "until-activity"),
    row.continueMessageId ?? null,
    row.returnToken ?? null,
    row.snoozedQuestionThreadIds?.length ? JSON.stringify(row.snoozedQuestionThreadIds) : null,
  );
}
