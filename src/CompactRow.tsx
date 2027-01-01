import type { ComponentProps, CSSProperties, ReactNode } from "react";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { InlineThreadTitle } from "./InlineThreadTitle";
import { ProjectFavicon, ProjectMonogram, ProjectStripe } from "./ProjectFavicon";
import { ThreadDetailsTooltip } from "./ThreadDetailsTooltip";
import { cn } from "./lib/utils";
import { DRAG_LIFT_CLASS } from "./drag-preview";
import { useSwipeActions } from "./useSwipeActions";
import { SnoozeSelect } from "./SnoozeSelect";
import type { useThreadWorkflow } from "./WorkflowBadge";

export function CompactRow({
  thread,
  tone,
  showProject = true,
  projectIconOnly = false,
  inboxView,
  swipeActions,
  projectName,
  projectIconUrl,
  projectColor,
  label,
  workflowCard,
  isActive,
  isSplitOpen = false,
  isDragging = false,
  nestProps,
  isDraggingSource = false,
  isRenaming,
  onRenamingChange,
  onOpen,
  linkProps,
  detail,
  rail,
  trailing,
}: {
  thread: PluginSidebarThread;
  tone: "normal" | "muted";
  showProject?: boolean;
  projectIconOnly?: boolean;
  inboxView?: "list" | "working" | "search";
  swipeActions: Pick<ComponentProps<typeof SnoozeSelect>, "snoozePresets"> & {
    onSnooze?: (until: number) => void;
    onSettle?: () => void;
  };
  projectName: string | null;
  projectIconUrl: string;
  projectColor?: CSSProperties;
  label: string;
  /** The thread's active workflow, for the hover card. The caller draws its icon in `trailing`. */
  workflowCard?: ReturnType<typeof useThreadWorkflow>["card"];
  isActive: boolean;
  isSplitOpen?: boolean;
  isDragging?: boolean;
  nestProps?: { "data-nest-drop-target"?: string };
  isDraggingSource?: boolean;
  isRenaming: boolean;
  onRenamingChange: (editing: boolean) => void;
  /** Runs on a click that bb's link routing opens; it does not navigate. */
  onOpen: () => void;
  linkProps?: Pick<
    ComponentProps<"a">,
    "draggable" | "aria-keyshortcuts" | "onPointerDown" | "onKeyDown" | "className"
  >;
  detail?: ReactNode;
  rail?: ReactNode;
  trailing: ReactNode;
}) {
  const { onSettle, snoozePresets } = swipeActions;
  const onSnooze = snoozePresets.length > 0 ? swipeActions.onSnooze : undefined;
  const swipe = useSwipeActions(
    !!inboxView && !isRenaming && !isDragging && !isDraggingSource && !!(onSnooze || onSettle),
  );
  const muted = tone === "muted";
  const showDetail = detail !== undefined || (inboxView === "search" && projectName !== null);
  const titleClass = cn("min-w-0 flex-1", inboxView ? "line-clamp-2 break-words" : "truncate");
  const title = (
    <InlineThreadTitle
      thread={thread}
      editing={isRenaming}
      onEditingChange={onRenamingChange}
      className={
        muted
          ? cn(titleClass, isActive ? "text-foreground" : "text-foreground/80 group-hover/slim:text-foreground")
          : cn(titleClass, "text-foreground", thread.isUnread && "font-medium")
      }
    />
  );
  const titleLine = (
    <span
      data-settle-fade=""
      className={cn(
        "pointer-events-none relative flex min-w-0 flex-1 items-center gap-1",
        workflowCard?.workflow && "bb-sidebar-compact-workflow-title",
        isRenaming && "pointer-events-auto",
        muted && (isActive ? "text-foreground" : "text-muted-foreground/70"),
        muted && "group-hover/slim:text-foreground",
      )}
    >
      {!inboxView && showProject && projectName && !isRenaming ? (
        <>
          <ProjectFavicon projectId={thread.projectId} src={projectIconUrl} name={projectName} className="size-3" />
          <span
            style={projectColor}
            className={
              projectIconOnly
                ? "sr-only"
                : cn(
                    "bb-sidebar-compact-project-label max-w-[40%] shrink truncate",
                    projectColor
                      ? "bb-sidebar-project-name"
                      : !muted || isActive
                        ? "text-muted-foreground/70"
                        : "text-muted-foreground/50 group-hover/slim:text-muted-foreground/70",
                  )
            }
          >
            {projectName}
          </span>
          {!projectIconOnly ? (
            <span
              aria-hidden="true"
              className={cn(
                "bb-sidebar-compact-project-label shrink-0 text-sm leading-none",
                !muted || isActive
                  ? "text-muted-foreground/60"
                  : "text-muted-foreground/45 group-hover/slim:text-muted-foreground/60",
              )}
            >
              ·
            </span>
          ) : null}
        </>
      ) : null}
      {title}
    </span>
  );
  return (
    <div
      data-parent-card=""
      data-active={isActive ? "true" : undefined}
      {...nestProps}
      className={cn(
        muted
          ? "group/slim relative flex h-8 items-center gap-2 rounded-md px-2.5 text-xs transition-colors duration-150 ease-out motion-reduce:transition-none"
          : "group/card relative rounded-md px-2.5 transition-colors duration-150 ease-out motion-reduce:transition-none",
        !muted && "flex h-8 items-center gap-2 text-xs",
        inboxView && "h-auto py-2 text-sm leading-[18px]",
        inboxView === "working" && "py-1 [@media(pointer:coarse)]:min-h-[44px]",
        isActive ? "bg-sidebar-accent" : "hover:bg-sidebar-accent/60",
        !isActive && isSplitOpen && "bg-sidebar-accent/30",
        (isDragging || isDraggingSource) && ["relative z-20", DRAG_LIFT_CLASS],
      )}
    >
      {showProject && projectName ? <ProjectStripe projectId={thread.projectId} view="collapsed" /> : null}
      <ThreadDetailsTooltip thread={thread} disabled={isRenaming || isDragging} isOpen={isActive} {...workflowCard}>
        <a
          // Both attributes, or bb's nine thread shortcuts stop finding rows.
          data-sidebar-thread-shortcut-target=""
          data-sidebar-thread-id={thread.id}
          // bb routes a plain click in place and a Cmd/Ctrl-click to a split.
          href={thread.href}
          aria-label={label}
          aria-current={isActive ? "page" : undefined}
          {...linkProps}
          {...swipe.linkProps}
          onClick={(event) => {
            if (isRenaming || event.detail > 1) {
              event.preventDefault();
              return;
            }
            onOpen();
          }}
          onDoubleClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onRenamingChange(true);
          }}
          className={cn(
            linkProps?.className ?? "absolute inset-0 cursor-pointer rounded-md",
            swipe.enabled && "touch-pan-y",
          )}
        />
      </ThreadDetailsTooltip>
      {inboxView ? (
        <span className="pointer-events-none relative flex size-7 shrink-0 items-center justify-center">
          <ProjectFavicon
            src={projectIconUrl}
            className="size-7 rounded-md"
            fallback={
              <ProjectMonogram
                name={projectName ?? ""}
                projectId={thread.projectId}
                letters={2}
                className="size-7 rounded-md text-xs"
              />
            }
          />
        </span>
      ) : null}
      {showDetail ? (
        <span className="pointer-events-none relative flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-start gap-2">
            {titleLine}
            {trailing}
          </span>
          <span data-settle-fade="" className="flex min-w-0 text-xs font-normal text-muted-foreground">
            {projectName ? <span className="min-w-0 max-w-max grow basis-0 truncate">{projectName}</span> : null}
            {projectName && detail ? <span className="shrink-0 whitespace-pre"> · </span> : null}
            {detail ? <span className="min-w-0 truncate">{detail}</span> : null}
          </span>
        </span>
      ) : (
        <>
          {titleLine}
          {trailing}
        </>
      )}
      {rail}
      {swipe.visible ? (
        <div
          {...swipe.trayProps}
          className="absolute inset-y-0 right-0 z-10 flex touch-pan-y justify-end overflow-hidden rounded-md text-xs font-semibold"
        >
          {onSnooze ? (
            <SnoozeSelect
              label="Snooze"
              showLabel
              triggerClassName="bb-sidebar-swipe-snooze h-full w-[72px] shrink-0 justify-center rounded-none border-0 p-0 text-xs font-semibold"
              snoozePresets={snoozePresets}
              onOpenChange={swipe.onOpenChange}
              onSnooze={(until) => {
                swipe.close();
                onSnooze(until);
              }}
            />
          ) : null}
          {onSettle ? (
            <button
              type="button"
              className="bb-sidebar-swipe-settle w-[72px] shrink-0"
              onClick={() => {
                swipe.close();
                onSettle();
              }}
            >
              Settle
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
