import { useCallback, useRef, useState, type KeyboardEvent, type Ref } from "react";
import type { PluginSidebarThread, PluginSidebarThreadRowStatus } from "@get-bb/plugin-sdk/app";
import { childSubtree, withChildFailure } from "./child-status";
import { Icon } from "./components/Icon";
import { threadDisplayTitle } from "./inbox";
import { INBOX_GROUP_LABELS, inboxAlertLabel, type InboxGroup, type InboxRow } from "./inbox-groups";
import { threadShortStatus } from "./StatusSlot";

export function useInboxSearch(enabled: boolean) {
  const [query, setQuery] = useState<string | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => {
    setQuery(null);
    buttonRef.current?.focus();
  }, []);
  const onKeyDown = (event: KeyboardEvent) => {
    if (!enabled || query === null || event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  };
  return {
    query: enabled ? query : null,
    setQuery,
    buttonRef,
    toggle: () => (query === null ? setQuery("") : close()),
    close,
    onKeyDown,
  };
}

const SECTION_OF: Partial<Record<InboxGroup, string>> = {
  working: "Background",
  queued: "Background",
  inactive: "Later",
  snoozed: "Later",
  parked: "Later",
  settled: "Later",
};

export function matchesInboxSearch(
  row: InboxRow,
  query: string,
  {
    childrenByParent,
    projectNameById,
    rowStatuses,
    woke,
  }: {
    childrenByParent: ReadonlyMap<string, readonly PluginSidebarThread[]>;
    projectNameById: ReadonlyMap<string, string>;
    rowStatuses: ReadonlyMap<string, PluginSidebarThreadRowStatus>;
    woke: boolean;
  },
): boolean {
  const needle = query.trim().toLowerCase();
  const members = [row.thread, ...childSubtree(childrenByParent.get(row.thread.id) ?? [], childrenByParent)];
  const words = [
    SECTION_OF[row.group],
    INBOX_GROUP_LABELS[row.group],
    row.shelf === "inbox" || row.shelf === "working" ? undefined : INBOX_GROUP_LABELS[row.shelf],
    row.problem ? inboxAlertLabel(row.problem) : undefined,
    row.thread.status === "error" ? inboxAlertLabel({ kind: "failed", fromSubagent: false }) : undefined,
    row.busy ? "Working" : undefined,
    woke ? "Woke" : undefined,
    ...members.flatMap((thread) => [
      threadDisplayTitle(thread),
      projectNameById.get(thread.projectId),
      threadShortStatus(withChildFailure(thread))?.label,
      thread.queuedWork === "waiting" ? INBOX_GROUP_LABELS.queued : undefined,
      thread.isUnread ? "Unread" : undefined,
      rowStatuses.get(thread.id)?.label,
    ]),
  ];
  return words.some((word) => word?.toLowerCase().includes(needle));
}

export function InboxSearchButton({
  open,
  onClick,
  buttonRef,
}: {
  open: boolean;
  onClick: () => void;
  buttonRef: Ref<HTMLButtonElement>;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-label="Search threads"
      title="Search threads"
      aria-expanded={open}
      onClick={onClick}
      className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring aria-expanded:bg-sidebar-accent aria-expanded:text-foreground"
    >
      <Icon name="Search" className="size-3.5" aria-hidden />
    </button>
  );
}

export function InboxSearchField({
  query,
  onChange,
  onClose,
}: {
  query: string;
  onChange: (query: string) => void;
  onClose: () => void;
}) {
  return (
    <div className="mx-2 mb-1 flex shrink-0 items-center gap-1.5 rounded-md border border-border px-2 focus-within:ring-1 focus-within:ring-ring">
      <Icon name="Search" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <input
        autoFocus
        aria-label="Find threads or projects"
        placeholder="Find threads or projects"
        autoComplete="off"
        value={query}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing || !query.trim()) return;
          event.preventDefault();
          event.currentTarget
            .closest("[data-bb-sidebar-root]")
            ?.querySelector<HTMLAnchorElement>("a[data-sidebar-thread-id]")
            ?.click();
        }}
        className="h-8 min-w-0 flex-1 appearance-none border-0 bg-transparent text-sm text-foreground shadow-none outline-none placeholder:text-muted-foreground"
      />
      <button
        type="button"
        aria-label="Close search"
        onClick={onClose}
        className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
      >
        <Icon name="Close" className="size-3.5" aria-hidden />
      </button>
    </div>
  );
}
