<h1 align="center">DidaSync</h1>

<p align="center"><b>Sync tasks between Obsidian and Dida365 or TickTick.</b></p>

<p align="center">Capture a task on your phone, schedule it in Obsidian, and check it off in your daily note or on a Canvas board.</p>

<p align="center"><a href="https://github.com/CYZice/Obsidian-DidaSync/stargazers">
<img src="https://img.shields.io/github/stars/CYZice/Obsidian-DidaSync?style=flat-square&color=6c5ce7" alt="GitHub Stars">
</a>
<a href="https://github.com/CYZice/Obsidian-DidaSync/releases/latest">
<img src="https://img.shields.io/github/v/release/CYZice/Obsidian-DidaSync?style=flat-square&color=00b894" alt="Latest Release">
</a>
<a href="https://github.com/CYZice/Obsidian-DidaSync/releases">
<img src="https://img.shields.io/github/downloads/CYZice/Obsidian-DidaSync/total?style=flat-square&color=0984e3" alt="Downloads">
</a>
<a href="https://github.com/CYZice/Obsidian-DidaSync/blob/main/LICENSE">
<img src="https://img.shields.io/github/license/CYZice/Obsidian-DidaSync?style=flat-square&color=636e72" alt="License">
</a>
</p>

<p align="center">

<b>English</b> | <a href="./README_ZH.md">简体中文</a>

</p>

## Why DidaSync

- Link the same task in your daily note and project plan. Check it off once to update both.
- Plan your day in the sidebar or open the calendar alongside a note in the main workspace.
- Drag individual tasks into a note or insert a filtered list that refreshes as you work.

## Product Overview

| Task List | Day Timeline |
|:--:|:--:|
| ![Task list filtered to Today with an expanded subtask](./assets/readme/en/task-sidebar.png) | ![Day timeline with an all-day task above overlapping time blocks](./assets/readme/en/time-block.png) |
| Filter by date and expand subtasks. | See all-day tasks and scheduled time blocks together. |

## Core Capabilities

| Capability | Description |
|---------|-------------|
| 🔄 **Two-way task sync** | Create or link a checkbox in Markdown or a Canvas text card. Completing or reopening the task updates its other references. |
| 🗓️ **Multi-view Task Management** | Use the sidebar or run **DidaSync: Open task view in main workspace** for a wider view of your tasks, time blocks, calendar, and Pomodoro timer. |
| 🌲 **Task Structure Management** | Organize tasks with nested subtasks, drag reordering, drag-to-parent nesting, and cross-project moves. |
| ✅ **Completed Task Review** | View completed tasks by time range to support reviews, reporting, and summaries. |
| 📝 **Note integration** | [Write tasks to notes](./docs/USER_GUIDE_EN.md#write-tasks-to-notes) or sync each Dida note as a Markdown file. Enable **Sync note titles and filenames** to keep renames in sync. |
| 🤖 **MCP / AI Integration** | Optionally expose a local MCP service so AI tools can read, create, update, and schedule tasks. |

## Quick Start

For the full English walkthrough, see the [User Guide](./docs/USER_GUIDE_EN.md).

1. [Install and enable the plugin](#installation).
2. Open plugin settings and click **Authorize** to connect your Dida365 or TickTick account through official OAuth 2.0.
3. Open the sidebar or use the ribbon icon to start syncing tasks.
4. On mobile, if the browser cannot return to the local callback page automatically, finish authorization by copying the returned `code` back into the plugin.

## Common Workflows

### Link tasks in notes and Canvas

1. Turn on **Settings → DidaSync → Sync → Enable native task sync**.
2. Type `- [ ] ` in a note to open the action menu. In a Canvas text card, click the plus at the end of the task line.
3. Create a task or link an existing one. Check or reopen it in either place. Canvas changes sync when the board saves.
4. To create a subtask in Markdown, enable **Create subtasks from indentation**, link the parent, then indent a checkbox below it and choose **Insert/create Dida task**.

### Organize subtasks and move tasks between lists

1. Expand a parent task in the sidebar task list.
2. Drag a task above or below another task to reorder it.
3. Drag a task under a parent task to turn it into a nested subtask.
4. Drag a task onto another project header or container to move it across projects.

### Insert a to-do block

Right-click in a Markdown note and choose **Insert to-do block**, or run the command from the command palette. For a daily note, select **Follow note date**. Use **Today** for a rolling dashboard. The block header shows progress and lets you create a task with its date and list preselected when available. With automatic sync enabled, opening the note refreshes the block at the configured sync interval. For a project, choose **All open tasks (any date)** and a list. Expand **Tags and keywords** to narrow the results. Use the gear on the block to edit the filter, or drag a task into the block to keep it there even when the filter changes.

For a separate daily, weekly, monthly, yearly, or custom summary, choose **DidaSync: Create summary note** from the command palette. Configure the destination folder and path patterns in **Settings → DidaSync → Sync**.

![Settings for writing tasks to notes](./assets/readme/en/note-settings.png)

Legacy inline configurations still support manual refresh. Editing and saving one moves the filter into a hidden comment.

### Browse The Monthly And Yearly Calendars

Week, Month, and Year show top-level tasks. Select a task in Week or Month, then use its subtask count to expand its children. In Month, select **+N** to see the day's full list of top-level tasks when they don't fit in the cell. In Year, turn on **Show completed** to include finished tasks, then hover over a highlighted date to see the counts.

![December calendar with scheduled and completed tasks](./assets/readme/en/month.png)

Open a task from the month grid to edit it or jump to its linked note. Note links stay in the task details, leaving room for titles in the grid.

![Task details opened from the month calendar, showing checklist items, the due time, and the linked note](./assets/readme/en/month-task-detail.png)

![Year calendar highlighting days with tasks](./assets/readme/en/year.png)

### Drag Tasks Into Markdown Documents

You can drag tasks from the sidebar task list directly into any Obsidian editor:

1. Find the target task in the sidebar.
2. Drag it into a Markdown document.
3. DidaSync inserts a native Obsidian task line with a Dida link, for example:

```md
- [ ] Digital logic notes [🔗Dida](obsidian://dida-task?didaId=xxxx) 📅 2026-05-25
```

Click the link icon to edit the title, description, dates, priority, or list. Ctrl-click (Cmd-click on macOS) to show the task in the sidebar. With native task sync enabled, editing the title, dates, or priority in one note updates other notes linked to the same task.

### Search and filter tasks

Use the calendar inside the search field to choose a date filter, then type a keyword. Filtered open tasks are grouped by date. Select the date chip to change it or its × to remove the date without clearing your search.

The circle beside the search field switches to completed tasks. Select the date chip to review the last 7, 30, or 90 days.

## OAuth Troubleshooting

OAuth authorization is supported out of the box. If authorization fails, check these items first:

1. Make sure your network connection is working, and try switching proxy or VPN state if the Dida authorization page is unstable.
2. On mobile, if the browser cannot return to the callback page automatically, use the manual `code` flow instead.
3. Check whether local port `8080` is already in use.
4. If you changed the OAuth callback port in plugin settings, update the redirect URL in the Dida developer console as well.
5. By default, keep using `http://localhost:<port>/callback` so existing app registrations continue to work.
6. If Windows redirects back to a blank or unresponsive callback page, switch the plugin's callback mode to `127.0.0.1`, then update the Dida developer console to `http://127.0.0.1:<port>/callback`.

If port `8080` is occupied, the local OAuth callback server usually cannot start. In that case, change **Settings -> DidaSync -> OAuth Settings -> Server Port** to another available port, keep the redirect URL in sync with the mode shown in plugin settings, and retry authorization.

## MCP / AI Plugin Usage

On desktop, enable the service under **Settings → DidaSync → MCP**, then add this configuration to an MCP-compatible AI plugin:

```json
{
  "transport": "http",
  "url": "http://127.0.0.1:35829/mcp",
  "headers": {
    "Authorization": "Bearer <DIDASYNC_MCP_TOKEN>"
  }
}
```

The MCP service mainly covers three groups of operations:

- Read: list tasks, get tasks, search tasks, list projects, list completed tasks
- Write: create, update, schedule, complete, delete, and move tasks
- Sync: trigger a manual sync

If you use DidaSync mainly as a personal plugin, you can ignore MCP at first and only enable it when you want AI tools to operate on your tasks directly.

## Installation

### Official Community Plugins Installation

1. Open `Settings -> Community plugins` in Obsidian.
2. Turn off `Restricted mode` if needed, then click `Browse`.
3. Search for `DidaSync`.
4. Click `Install`, then enable the plugin.

![DidaSync listing in Obsidian Community plugins](./assets/readme/en/market.png)

### Manual Installation

1. Download the latest `main.js`, `manifest.json`, and `styles.css` from [Releases](https://github.com/CYZice/Obsidian-DidaSync/releases).
2. Create the folder `<vault>/.obsidian/plugins/didasync/`.
3. Copy the files into that folder and enable the plugin in Obsidian settings.

## Release And Privacy Notes

- DidaSync connects via **official OAuth 2.0** — no username or password is ever required or stored by the plugin.
- The plugin makes network requests to official Dida365 or TickTick APIs to read, create, update, complete, delete, move, and sync tasks.
- The plugin does not upload telemetry or include ads.
- When MCP service is enabled, the plugin starts a local HTTP server bound to `127.0.0.1` and protects it with your configured token.
- OAuth tokens, MCP tokens, and plugin settings are stored locally using Obsidian's plugin data storage.

### Do not sync `data.json` between devices

Exclude `.obsidian/plugins/didasync/data.json` from vault sync (for example, in Syncthing’s `.stignore`). It contains OAuth and MCP tokens, a local task cache and pending operations. Sharing it can overwrite edits or replay queued tasks. Authorize each device separately and finish syncing local changes before switching devices.

## Support

If DidaSync is helpful, consider [starring the repository](https://github.com/CYZice/Obsidian-DidaSync). Use GitHub Issues to report a bug or suggest a feature.

<p align="center">

<a href="https://github.com/CYZice/Obsidian-DidaSync/issues" target="_blank">
<img src="https://img.shields.io/badge/Report-Issues-red?style=for-the-badge" alt="Issues">
</a>

</p>

## License

[MIT License](LICENSE)
