import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSidebarThreadRowStatuses, type PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { CleanSettledDialog } from "./CleanSettledDialog";
import { Icon, type IconName } from "./components/Icon";
import { InboxEnvironmentProvider, useInboxActions, useInboxActivity, useInboxEnvironment } from "./InboxContext";
import {
  INBOX_GROUP_LABELS,
  isShelvedShelf,
  layoutInbox,
  type InboxEntry,
  type InboxGroup,
  type InboxRow,
} from "./inbox-groups";
import { sortActiveThreads, type ActiveSortMode } from "./inbox-layout";
import { matchesInboxSearch } from "./InboxSearch";
import { useDragReparent } from "./DragReparentContext";
import type { createInboxThreadRenderer } from "./InboxThreadRenderer";
import { cn } from "./lib/utils";
import { TRAILING_GLYPH_BOX_CLASS, useWorkingForDisplay } from "./StatusSlot";
import { ActiveEmptyState } from "./ThreadInboxEmptyStates";
import { LoadMoreButton, SETTLED_PAGE_SIZE, Shelf, ShelvedRow } from "./ThreadInboxShelves";
import { isWorkingTree } from "./working-tree";

type InboxSection = InboxGroup | "background" | "later";

const INITIALLY_OPEN: readonly InboxSection[] = ["attention", "current", "pinned", "working"];
const RESULT_PAGE_SIZE = 50;
const BACKGROUND_GROUPS = ["working", "queued"] as const;
const LATER_GROUPS = [
  ["inactive", "PauseCircle"],
  ["snoozed", "Clock"],
  ["parked", "Car"],
] as const;

const HEADING_CLASS = {
  top: "mt-3 h-7 text-xs font-semibold",
  lower: "h-8 text-sm",
  nested: "h-7 text-xs",
};

type ShelfRows = { threads: readonly PluginSidebarThread[] };

export function InboxList({
  shelves,
  selectedId,
  activeSortMode,
  renderActiveThread,
  query,
  settledLimit,
  expandedChildParentIds,
  attentionParentIds,
}: {
  shelves: Record<"pinned" | "inbox" | "working" | "inactive" | "snoozed" | "parked" | "settled", ShelfRows>;
  selectedId: string | null;
  activeSortMode: ActiveSortMode;
  renderActiveThread: ReturnType<typeof createInboxThreadRenderer>;
  query: string | null;
  settledLimit: number;
  expandedChildParentIds: ReadonlySet<string>;
  attentionParentIds: ReadonlySet<string>;
}) {
  const environment = useInboxEnvironment();
  const { childrenByParentId, projectNameById, lifecycle } = environment;
  const { now: clockNow } = useInboxActivity();
  const { setSettledLimit, onNavigate } = useInboxActions();
  const searched = query?.trim() ? query : null;
  const draggingSubagent = useDragReparent()?.reparentDrag?.hasParent && searched === null;
  const isWorking = useWorkingForDisplay();
  const rowStatuses = useSidebarThreadRowStatuses();
  const [openSections, setOpenSections] = useState(() => new Set(INITIALLY_OPEN));
  const [held, setHeld] = useState<{ threadId: string; group: InboxGroup } | null>(null);
  const onRenamingChange = useCallback(
    (row: InboxRow, editing: boolean) => setHeld(editing ? { threadId: row.thread.id, group: row.group } : null),
    [],
  );

  const { pinned, inbox, working, inactive, snoozed, parked, settled } = shelves;
  const entries = useMemo(() => {
    const on = (shelf: InboxEntry["shelf"], rows: readonly PluginSidebarThread[]): InboxEntry[] =>
      rows.map((thread) => ({ shelf, thread }));
    const workingIds = new Set(working.threads.map((thread) => thread.id));
    const live = sortActiveThreads([...inbox.threads, ...working.threads], activeSortMode);
    return [
      ...on("pinned", pinned.threads),
      ...live.map((thread): InboxEntry => ({ shelf: workingIds.has(thread.id) ? "working" : "inbox", thread })),
      ...on("inactive", inactive.threads),
      ...on("snoozed", snoozed.threads),
      ...on("parked", parked.threads),
      ...on("settled", settled.threads),
    ];
  }, [
    activeSortMode,
    pinned.threads,
    inbox.threads,
    working.threads,
    inactive.threads,
    snoozed.threads,
    parked.threads,
    settled.threads,
  ]);
  const liveGroups = useMemo(
    () =>
      layoutInbox(entries, {
        selectedId,
        held,
        childrenByParent: childrenByParentId,
        isBusy: (thread) =>
          isWorkingTree(thread, childrenByParentId.get(thread.id) ?? [], childrenByParentId, isWorking),
      }),
    [entries, selectedId, held, childrenByParentId, isWorking],
  );
  const [dragStart, setDragStart] = useState<{
    groups: typeof liveGroups;
    childrenByParentId: typeof childrenByParentId;
  } | null>(null);
  if (draggingSubagent && !dragStart) setDragStart({ groups: liveGroups, childrenByParentId });
  if (!draggingSubagent && dragStart) setDragStart(null);
  const { groups, rowEnvironment } = useMemo(() => {
    if (!draggingSubagent || !dragStart) return { groups: liveGroups, rowEnvironment: environment };
    const listed = new Set(entries.map(({ thread }) => thread.id));
    const groups = Object.fromEntries(
      Object.entries(dragStart.groups).map(([group, rows]) => [
        group,
        rows.filter(({ thread }) => listed.has(thread.id)),
      ]),
    );
    const children = new Map<string, readonly PluginSidebarThread[]>();
    for (const [parentId, siblings] of dragStart.childrenByParentId) {
      const live = environment.childrenByParentId.get(parentId);
      if (!live) continue;
      const ids = new Set(live.map((child) => child.id));
      children.set(
        parentId,
        siblings.filter((child) => ids.has(child.id)),
      );
    }
    return { groups, rowEnvironment: { ...environment, childrenByParentId: children } };
  }, [draggingSubagent, dragStart, liveGroups, entries, environment]);
  const now = useMemo(() => Date.now(), [clockNow, liveGroups]);

  const [resultPage, setResultPage] = useState({ query: searched, limit: RESULT_PAGE_SIZE });
  const resultLimit = resultPage.query === searched ? resultPage.limit : RESULT_PAGE_SIZE;
  const rootRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const scroller = rootRef.current?.closest("[data-list-motion-scroller]");
    if (scroller) scroller.scrollTop = 0;
  }, [searched]);

  const renderRow = (row: InboxRow, showProject = false) => {
    const { thread, shelf } = row;
    if (isShelvedShelf(shelf)) {
      return (
        <ShelvedRow
          key={thread.id}
          thread={thread}
          shelf={shelf}
          now={now}
          childrenExpanded={expandedChildParentIds.has(thread.id)}
          detail={!showProject && row.group === "current" ? INBOX_GROUP_LABELS[shelf] : undefined}
          inboxView={showProject ? "search" : "list"}
        />
      );
    }
    return renderActiveThread(thread, shelf === "pinned" ? "pinned" : "inbox", {
      reorderable: false,
      renameShelf: shelf === "working" || shelf === "inactive" ? shelf : "active",
      showProject,
      inbox: row,
      onInboxRenamingChange: onRenamingChange,
    });
  };
  const rowList = (rows: readonly InboxRow[], showProject = false) => (
    <Shelf label={null}>{rows.map((row) => renderRow(row, showProject))}</Shelf>
  );

  if (searched !== null) {
    const results = Object.values(liveGroups)
      .flat()
      .filter((row) =>
        matchesInboxSearch(row, searched, {
          childrenByParent: childrenByParentId,
          projectNameById,
          rowStatuses,
          woke: lifecycle.wokeFor(row.thread),
        }),
      );
    return (
      <div ref={rootRef} className="pt-1">
        {results.length === 0 ? (
          <p role="status" className="px-2.5 py-4 text-xs text-muted-foreground">
            No matches. Try another thread or project.
          </p>
        ) : (
          <section aria-label="Search results">{rowList(results.slice(0, resultLimit), true)}</section>
        )}
        {results.length > resultLimit ? (
          <LoadMoreButton
            hidden={results.length - resultLimit}
            onClick={() => setResultPage({ query: searched, limit: resultLimit + SETTLED_PAGE_SIZE })}
          />
        ) : null}
      </div>
    );
  }

  if (entries.length === 0) return <ActiveEmptyState />;

  const disclosure = (section: InboxSection) => ({
    open: openSections.has(section),
    onToggle: () =>
      setOpenSections((current) => {
        const next = new Set(current);
        if (!next.delete(section)) next.add(section);
        else if (section === "background") next.delete("queued");
        return next;
      }),
  });
  const hasNews = (rows: readonly InboxRow[]) =>
    rows.some(({ thread }) => thread.isUnread || lifecycle.wokeFor(thread) || attentionParentIds.has(thread.id));
  const backgroundCount = groups.working.length + groups.queued.length;
  const laterCount = groups.inactive.length + groups.snoozed.length + groups.parked.length + groups.settled.length;

  const list = (
    <div ref={rootRef} className="border-t border-sidebar-border">
      <InboxGroupSection
        label={INBOX_GROUP_LABELS.attention}
        level="top"
        count={groups.attention.length}
        showCount
        className="text-[color:var(--bb-sidebar-badge-needs-you-fg)]"
        {...disclosure("attention")}
      >
        {rowList(groups.attention)}
      </InboxGroupSection>
      <InboxGroupSection
        label={INBOX_GROUP_LABELS.current}
        level="top"
        count={groups.current.length}
        {...disclosure("current")}
      >
        {rowList(groups.current)}
      </InboxGroupSection>
      <InboxGroupSection
        label={INBOX_GROUP_LABELS.pinned}
        icon="Pin"
        level="top"
        count={groups.pinned.length}
        hasNews={hasNews(groups.pinned)}
        {...disclosure("pinned")}
      >
        {rowList(groups.pinned)}
      </InboxGroupSection>
      {backgroundCount + groups.recent.length + laterCount > 0 || draggingSubagent ? (
        <div className="mt-3 border-t border-sidebar-border pt-1">
          <InboxGroupSection
            label="Background"
            icon="Pulse"
            level="lower"
            count={backgroundCount}
            {...disclosure("background")}
          >
            <div className="ml-3">
              {BACKGROUND_GROUPS.map((group) => (
                <InboxGroupSection
                  key={group}
                  label={INBOX_GROUP_LABELS[group]}
                  level="nested"
                  count={groups[group].length}
                  {...disclosure(group)}
                >
                  <div className="ml-2">{rowList(groups[group])}</div>
                </InboxGroupSection>
              ))}
            </div>
          </InboxGroupSection>
          <InboxGroupSection
            label={INBOX_GROUP_LABELS.recent}
            icon="History"
            level="lower"
            count={groups.recent.length}
            detachesSubagents
            hasNews={hasNews(groups.recent)}
            {...disclosure("recent")}
          >
            {rowList(groups.recent)}
          </InboxGroupSection>
          <InboxGroupSection
            label="Later & settled"
            icon="Archive"
            level="lower"
            count={laterCount}
            {...disclosure("later")}
          >
            <div className="ml-3">
              {LATER_GROUPS.map(([group, icon]) => (
                <InboxGroupSection
                  key={group}
                  label={INBOX_GROUP_LABELS[group]}
                  icon={icon}
                  level="nested"
                  count={groups[group].length}
                  {...disclosure(group)}
                >
                  {rowList(groups[group])}
                </InboxGroupSection>
              ))}
              <InboxGroupSection
                label={INBOX_GROUP_LABELS.settled}
                icon="Meditation"
                level="nested"
                count={groups.settled.length}
                action={
                  <CleanSettledDialog threadIds={settled.threads.map((thread) => thread.id)} onNavigate={onNavigate} />
                }
                {...disclosure("settled")}
              >
                {rowList(groups.settled.slice(0, settledLimit))}
                {groups.settled.length > settledLimit ? (
                  <LoadMoreButton
                    hidden={groups.settled.length - settledLimit}
                    onClick={() => setSettledLimit((limit) => limit + SETTLED_PAGE_SIZE)}
                  />
                ) : null}
              </InboxGroupSection>
            </div>
          </InboxGroupSection>
        </div>
      ) : null}
    </div>
  );
  return <InboxEnvironmentProvider value={rowEnvironment}>{list}</InboxEnvironmentProvider>;
}

function InboxGroupSection({
  label,
  icon,
  level,
  count,
  open,
  onToggle,
  hasNews = false,
  className,
  action,
  showCount = level !== "top",
  detachesSubagents = false,
  children,
}: {
  label: string;
  icon?: IconName;
  level: keyof typeof HEADING_CLASS;
  count: number;
  open: boolean;
  onToggle: () => void;
  hasNews?: boolean;
  className?: string;
  action?: ReactNode;
  showCount?: boolean;
  detachesSubagents?: boolean;
  children: ReactNode;
}) {
  const drag = useDragReparent()?.reparentDrag;
  if (count === 0 && !(detachesSubagents && drag?.hasParent)) return null;
  const counted = showCount || !open;
  return (
    <section aria-label={label}>
      <div className="relative">
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          data-unparent-shelf={detachesSubagents ? "active" : undefined}
          data-nest-drop-target={detachesSubagents && drag?.unparentShelf === "active" ? "true" : undefined}
          className={cn(
            "flex w-full items-center gap-2 rounded-md px-2.5 text-left text-muted-foreground outline-none hover:bg-sidebar-accent/60 focus-visible:ring-1 focus-visible:ring-ring",
            HEADING_CLASS[level],
            className,
          )}
        >
          {icon ? <Icon name={icon} className="size-3.5 shrink-0" aria-hidden /> : null}
          <span className="min-w-0 truncate">{label}</span>
          {hasNews && !open ? (
            <span
              role="img"
              aria-label="Unread"
              className="size-1.5 shrink-0 rounded-full bg-[color:var(--bb-sidebar-tone-success)]"
            />
          ) : null}
          {counted ? (
            <span className={cn("text-2xs font-normal tabular-nums", level !== "top" && "ml-auto")}>{count}</span>
          ) : null}
          {action ? <span aria-hidden="true" className="size-4 shrink-0" /> : null}
          <span className={cn(TRAILING_GLYPH_BOX_CLASS, (level === "top" || !counted) && "ml-auto")}>
            <Icon
              name="ChevronDown"
              aria-hidden
              className={cn(
                "size-3 text-muted-foreground transition-transform duration-150 ease-out motion-reduce:transition-none",
                !open && "-rotate-90",
              )}
            />
          </span>
        </button>
        {action}
      </div>
      {open ? children : null}
    </section>
  );
}
