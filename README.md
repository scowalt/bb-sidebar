# BB Sidebar

A stable thread list for [bb](https://github.com/get-bb/bb). Keep threads in your own order, snooze them until later, or settle them when the work is done.

![A short session in BB Sidebar: approving a command, reading a reply, moving a thread, grouping by project, opening child threads, and settling a finished thread](docs/screenshots/session.gif)

![BB Sidebar in light mode](docs/screenshots/overview-light.jpeg)

![BB Sidebar in dark mode](docs/screenshots/overview-dark.jpeg)

![Active threads grouped by project and worktree, with a color stripe for each project](docs/screenshots/grouped-light.jpeg)

![Three views of the thread list: grouped by project, compact cards, and shelves](docs/screenshots/three-views.jpeg)

![BB Sidebar with no threads yet](docs/screenshots/empty.jpeg)

## Features

- Keep Active in **Manual order** or sort by **Recent activity**, **Last status change**, **Waiting longest**, or **Date created**.
- Group threads by project and optionally by worktree. Hover or focus a project heading to filter by that project or pin its shortcut. The project picker remembers each window’s selection.
- In **Settings → BB Sidebar → Appearance**, set **Thread display** to **Inbox** to put questions and failures first. **Recent** opens by default. Open **Background** for working threads, then **Queued** for waiting messages. Closing **Background** folds **Queued** again. Search finds threads even in closed groups.
- Choose full or compact cards, set project colors, and override automatically detected project icons.
- Click the arrow beside a parent in **Inbox**, or the child badge in other displays, to see which threads are working or need an answer. Hover over a thread for its branch, pull requests, provider, and workspace ports.
- On a touchscreen in **Inbox**, swipe left on a thread to show **Snooze** and **Settle** when available. Tap **Snooze** to choose a wake time or **Settle** to settle the thread. Slide back, tap outside the actions, or press Escape to close them.
- Snooze, settle, park, or bring back the current thread from the command palette, and bind keys to those commands. After a provider limit, schedule **Continue** for the reset time or choose a time if the provider gives none.
- Set rules for inactive threads and automatic settling. Use **Clean** on the Settled shelf to preview which terminals and listening ports it can close.
- Rename, split, archive, or delete threads from their menus. **Regenerate title** uses bb’s configured title service, which the sidebar also uses for threads left untitled.
- Agents can list threads and manage their shelves, pins, and parents with `bb sidebar`.

Turn on **Group by project** in the Active sort menu to apply the same order within each project. You can always move whole projects. A worktree takes the position of its first thread in the chosen order. Choose **Manual order** to restore your saved arrangement and move individual threads or worktrees again.

**Last status change** puts recent runs first. Reading or renaming a thread leaves it in place. On bb versions before 0.51 and for threads without a status timestamp, the sidebar uses the later of the thread’s creation time and its last attention time.

Use **Park thread** when you’re waiting on someone else. Opening a parked thread leaves it parked. Choose **Resume** to bring it back to Active, or let new thread activity bring it back automatically. A pinned thread keeps its pin while it’s parked or snoozed, then returns to its old place in Pinned. Settling unpins it.

Use **Park permanently** for a thread you only want to see when something goes wrong, such as one a bridge or schedule keeps sending messages to. It stays in Parked through new messages, unread replies, and running turns, and you can park it while it works. It shows in Active only while its last turn failed, a queued message failed to send, or it waits on your answer or approval, or while one of its child threads at any depth does, and goes back to Parked once that clears. Work and unread replies in its children leave it parked. **Resume** ends it, from Parked or from Active. From the command line, run `bb sidebar park --permanent`.

Use **Parent** in a thread’s context menu to find a parent across projects. Choose **None** to remove the parent.

## Install

```sh
bb plugin install git:https://github.com/yusuf8834/bb-sidebar.git
```

Requires bb 0.49.0 or later. After installing, choose **BB Sidebar** under **Settings > Appearance > Sidebar**.

The thread hover card lists the pull requests the thread created, on GitHub through `gh` and on Gitea through `tea`. Both run on the thread’s own machine. A machine without those tools, or signed out of them, shows its pull requests as status unavailable.

Keep bb’s bundled GitHub PR Status plugin enabled for automatic settling of threads with a workspace.

## Development

```sh
npm install
npm run build
bb plugin install path:. --yes
```

## Credits

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for details.
