import type { ReactNode } from "react";
import type { useSidebarThreadShortcut, PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { ShortcutHint } from "./bb-sdk";
import { Icon } from "./components/Icon";
import { useInboxEnvironment } from "./InboxContext";
import { inboxAlertLabel, type InboxRow } from "./inbox-groups";
import { cn } from "./lib/utils";
import { RateLimitRecovery } from "./RateLimitRecovery";
import { useThreadRetry } from "./RateLimits";
import { StatusGlyph, StatusWithHoverAction } from "./StatusGlyph";
import {
  retryingStatus,
  threadShortStatus,
  TRAILING_GLYPH_BOX_CLASS,
  useStatusLimit,
  useThreadRowStatus,
  useThreadWithDraft,
} from "./StatusSlot";
import { StillThreadStatusGlyph } from "./StillThreadStatusGlyph";

const REVEAL_ON_ROW_HOVER =
  "sr-only group-hover/card:not-sr-only group-focus-within/card:not-sr-only [@media(hover:none)]:not-sr-only";

export function hasInboxDetail(row: InboxRow, showProject: boolean): boolean {
  return !showProject && (row.group === "attention" || row.group === "current");
}

function useInboxStatusText(row: InboxRow): string {
  const thread = useThreadWithDraft(row.thread);
  const retry = useThreadRetry(row.thread);
  if (row.alert) {
    const retrying = row.alert.kind === "failed" && !row.alert.fromSubagent ? retryingStatus(thread, retry) : null;
    return retrying?.label ?? inboxAlertLabel(row.alert);
  }
  return threadShortStatus(thread, retry)?.label ?? (row.busy ? "Working" : "Idle");
}

export function InboxRowDetail({ row }: { row: InboxRow }) {
  const { projectNameById } = useInboxEnvironment();
  const status = useInboxStatusText(row);
  return <>{[projectNameById.get(row.thread.projectId), status].filter(Boolean).join(" · ")}</>;
}

export function InboxRowIcon({ row, thread }: { row: InboxRow; thread: PluginSidebarThread }) {
  const shown = useThreadWithDraft(thread);
  const rowStatus = useThreadRowStatus(thread);
  const statusText = useInboxStatusText(row);
  if (row.alert) {
    const question = row.alert.kind === "question";
    return (
      <Icon
        name={question ? "CircleQuestion" : "CircleX"}
        aria-label={statusText}
        className={cn(
          "size-3.5 shrink-0",
          question ? "text-[color:var(--bb-sidebar-badge-needs-you-fg)]" : "text-[color:var(--bb-sidebar-tone-error)]",
        )}
      />
    );
  }
  if (rowStatus) return <StillThreadStatusGlyph indicator="none" rowStatus={rowStatus} size="compact" />;
  const indicator =
    shown.indicator !== "none"
      ? shown.indicator
      : shown.queuedWork === "waiting"
        ? "queued-waiting"
        : row.busy
          ? "runtime"
          : "none";
  return <StatusGlyph indicator={indicator} label={shown.indicatorLabel ?? statusText} />;
}

export function InboxRowTrailing({
  row,
  thread,
  showProject,
  childBadge,
  childrenExpanded,
  shortcut,
  wokeMarker,
  unpinButton,
}: {
  row: InboxRow;
  thread: PluginSidebarThread;
  showProject: boolean;
  childBadge: ReactNode;
  childrenExpanded: boolean;
  shortcut: ReturnType<typeof useSidebarThreadShortcut>;
  wokeMarker: ReactNode;
  unpinButton: ReactNode;
}) {
  const limit = useStatusLimit(thread);
  const twoLines = hasInboxDetail(row, showProject);
  const showIcon = !twoLines && (showProject || (row.group !== "working" && row.group !== "queued"));
  const icon = (
    <span className={cn(TRAILING_GLYPH_BOX_CLASS, !unpinButton && "empty:hidden")}>
      <InboxRowIcon row={row} thread={thread} />
    </span>
  );
  return (
    <span className={cn("pointer-events-none relative flex shrink-0 items-center gap-1.5", twoLines && "h-5")}>
      {childBadge ? <span className={cn("flex", !childrenExpanded && REVEAL_ON_ROW_HOVER)}>{childBadge}</span> : null}
      {shortcut ? (
        <ShortcutHint shortcut={shortcut} />
      ) : (
        <>
          {wokeMarker}
          {limit ? (
            <>
              {unpinButton}
              <RateLimitRecovery thread={thread} />
            </>
          ) : !showIcon ? (
            unpinButton
          ) : unpinButton ? (
            <StatusWithHoverAction hoverAction={unpinButton}>{icon}</StatusWithHoverAction>
          ) : (
            icon
          )}
        </>
      )}
    </span>
  );
}
