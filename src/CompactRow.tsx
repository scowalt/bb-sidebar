import type { ComponentProps, CSSProperties, ReactNode } from "react";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { InlineThreadTitle } from "./InlineThreadTitle";
import { ProjectFavicon, ProjectStripe } from "./ProjectFavicon";
import { ThreadDetailsTooltip } from "./ThreadDetailsTooltip";
import { cn } from "./lib/utils";
import { DRAG_LIFT_CLASS } from "./drag-preview";
import type { useThreadWorkflow } from "./WorkflowBadge";

/** Shared one-line layout; callers own navigation, menus, and trailing actions. */
export function CompactRow({
  thread,
  tone,
  showProject = true,
  projectIconOnly = false,
  projectAfterTitle = false,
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
  leading,
  detail,
  className,
  rail,
  trailing,
}: {
  thread: PluginSidebarThread;
  tone: "normal" | "muted";
  showProject?: boolean;
  projectIconOnly?: boolean;
  projectAfterTitle?: boolean;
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
  leading?: ReactNode;
  detail?: ReactNode;
  className?: string;
  rail?: ReactNode;
  trailing: ReactNode;
}) {
  const muted = tone === "muted";
  const twoLines = detail !== undefined;
  const titleClass = cn(
    "min-w-0",
    projectAfterTitle && !isRenaming ? "max-w-full" : "flex-1",
    twoLines ? "line-clamp-2 break-words" : "truncate",
  );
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
      {showProject && projectName && !isRenaming && !projectAfterTitle ? (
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
      {projectAfterTitle && projectName ? (
        <>
          {!isRenaming ? (
            <ProjectFavicon projectId={thread.projectId} src={projectIconUrl} name={projectName} className="size-3" />
          ) : null}
          <span className={cn("flex min-w-0 flex-1", !isRenaming && "h-[1lh] flex-wrap gap-x-2 overflow-hidden")}>
            {title}
            {!isRenaming ? (
              <span
                style={projectColor}
                className={cn(
                  "ml-auto whitespace-nowrap",
                  projectColor ? "bb-sidebar-project-name" : "text-muted-foreground",
                )}
              >
                {projectName}
              </span>
            ) : null}
          </span>
        </>
      ) : (
        title
      )}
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
        twoLines && "h-auto items-start py-1.5",
        className,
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
          className={linkProps?.className ?? "absolute inset-0 cursor-pointer rounded-md"}
        />
      </ThreadDetailsTooltip>
      {leading ? (
        <span className="pointer-events-none relative flex h-5 w-4 shrink-0 items-center justify-center">
          {leading}
        </span>
      ) : null}
      {twoLines ? (
        <span className="pointer-events-none relative flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-start gap-2">
            {titleLine}
            {trailing}
          </span>
          <span data-settle-fade="" className="flex min-w-0 text-xs font-normal text-muted-foreground">
            {projectName ? (
              <>
                <span className="min-w-0 max-w-max grow basis-0 truncate">{projectName}</span>
                <span className="shrink-0 whitespace-pre"> · </span>
              </>
            ) : null}
            <span className="min-w-0 truncate">{detail}</span>
          </span>
        </span>
      ) : (
        <>
          {titleLine}
          {trailing}
        </>
      )}
      {rail}
    </div>
  );
}
