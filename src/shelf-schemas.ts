import { z } from "zod";
import type { ParkMode } from "./lifecycle";

export const parkModeSchema = z.enum(["until-activity", "permanent"]) satisfies z.ZodType<ParkMode>;

/** The lifecycle row fields for permanent parks and for snoozes that wait on a turn or a question. */
export const shelfRowFields = {
  parkMode: parkModeSchema.nullable().optional(),
  snoozePending: z.boolean().optional(),
  snoozedQuestionThreadIds: z.array(z.string()).optional(),
};

/**
 * Per thread, the earliest send of a queue that holds only messages scheduled
 * for later, or null when anything else is queued.
 */
export const scheduledSendsSchema = z.record(z.string(), z.number().nullable());
export type ScheduledSends = z.infer<typeof scheduledSendsSchema>;
