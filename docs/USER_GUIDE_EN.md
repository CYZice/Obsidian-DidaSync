# DidaSync User Guide

## Get started

1. Open **Settings → DidaSync → OAuth** and authorize your Dida365 or TickTick account.
2. Open the DidaSync sidebar from the ribbon or run **Open DidaSync**.
3. Run **Sync tasks now** once to load your tasks.

Enable automatic sync under **Settings → DidaSync → Sync** for daily use.

## Manage tasks

Select the calendar inside the search field to filter by date. Type a keyword to narrow the results. Select the date chip to change it or its × to remove it. The × beside your text clears only the keyword. Use the circle outside the search field to view completed tasks from the last 7, 30, or 90 days.

For a wider calendar or schedule, choose **Open task view in main workspace** from the sidebar tab menu or command palette. Running it again focuses the existing tab. The sidebar stays available.

The sidebar lets you create, edit, complete, reorder, and move tasks between projects. Drag a task under another task to make it a subtask. Dates, reminders, priorities, and repeat rules are synchronized in both directions.

## Native Obsidian tasks

Enable **Native task sync** under Sync settings. Use a normal `- [ ]` task in Markdown, then run **Insert/create Dida task** to create or link it. Checking the task later updates the remote task.

With native task sync enabled, check or reopen a task, or edit its title, date or priority in a journal, project note or weekly report. Other references with the same Dida ID update too. Keep the task link intact. Matching titles alone never link tasks. Removing one reference does not prompt you to delete the remote task while other references remain.

In Live Preview or Reading view, click the link icon to edit the task. Click the date, flag, or folder to change the schedule, priority, or list, then choose **Save**. Ctrl-click the link (Cmd-click on macOS) to show the task in the sidebar. The sidebar button in the editor saves your changes before opening the task there.

The icons only change how the task looks. Move the cursor into the fields in Live Preview or switch to Source mode to edit the original Markdown.

When **Create subtasks from indentation** is enabled, indented checkboxes become subtasks of the nearest preceding checkbox with less indentation and inherit the parent's project. Sync or link each parent before creating its children; if the parent has no Dida link yet, or the child explicitly names a different project, DidaSync stops instead of creating an inconsistent task.

## Link tasks in Canvas

With native task sync enabled, edit a Canvas text card, type `- [ ] Draft report` and click the plus to create or link a task. After the board saves, checking or reopening a task updates notes and cards with the same ID. Use task details to change the title, date or priority. References in the task view open the board.

Keep only one view of the board open when editing. If creation succeeds but the link cannot be written, link the existing task instead of creating another.

## Write tasks to notes

Open a note and choose **Insert to-do block** from the editor context menu, the list-plus ribbon button, or the command palette. Choose dates and lists to insert native Markdown checkboxes.

- Use a fixed date or range for journals. When DidaSync recognizes the note’s date, it selects that period by default.
- Use **Today** or **This week** for a rolling dashboard, or **Follow note date** to keep a dated note tied to its own schedule. With automatic sync on, opening a note refreshes its new-format blocks once per configured interval, or sooner if the day changes. Successful task syncs also refresh blocks in the active note. The block header shows progress. Use **+** to create a task with the block’s date and list preselected when available. Offline tasks link back to the original block when sync succeeds. Use the other buttons to refresh and edit filters.
- Choose **Refresh all blocks** from the editor context menu or command palette to update the current note, including legacy blocks. If a query fails, its block stays unchanged while the others refresh.
- For a project, choose **All open tasks (any date)** and pick a list. This includes undated tasks. To review completed work, select a date or range and turn on **Include completed tasks**.
- Expand **Tags and keywords** to search and select tags. Tasks must match any selected tag as well as the date, list and title filters. Type a keyword in **Keyword** to match titles containing that text.
- Drag tasks from the sidebar or select and drag whole Markdown task lines in the editor. Manually added tasks stay when filters change. Moving a local checkbox does not create a remote task.
- Choose **DidaSync: Create summary note** from the command palette to write a separate daily, weekly, monthly, yearly, or custom summary using your configured path patterns.

Legacy inline configurations support manual refresh. Editing and saving a legacy block moves its configuration into a hidden comment. Ordinary unconfigured callouts stay untouched.

Legacy blocks accept `"task_name":".*meeting.*"` as a title regex. Saving converts it to `titleRegex`. Use only one of `task_name`, `titleRegex` and `titleContains`.

## Sync Dida notes

Enable **Dida note sync**, select projects, and choose a destination folder. Run **Sync Dida notes to Obsidian**. Each remote NOTE is stored as a Markdown file that can be edited locally and synchronized again.

Turn on **Sync note titles and filenames** to name each file after the Dida title. On the next sync, the plugin removes the ID suffix and the title heading it previously added to the body. Duplicate names get numbered suffixes. Renames sync in both directions. If both sides choose different titles before a sync, use **Overwrite local with the remote version** or **Update remote with the local version** on the note record. Turning the setting off restores the original file format and naming convention on the next sync. [Title and filename sync](NOTE_SYNC_RENAME_EN.md)

## Calendar, time blocks, and Pomodoro

Use the view controls in the sidebar or main workspace to switch between the task list, time-block schedule, timeline calendar, and Pomodoro focus mode. Calendar views can include completed tasks for review.

In day view, **All-day** shows up to two rows of tasks with a date but no specific time. Expand to see the rest. Select the clock to set a time or drag a task onto the grid on desktop to reserve an hour.

Select an all-day task or a time block to edit it in the current pane. Drag a block to move it or drag its top or bottom edge to resize it. Drop it on the all-day section to clear its time, or on a date in the day strip to move it to that date. On touch screens, long-press a block first. On desktop, press `Esc` to cancel a drag. In Week view, drag a task to another day to keep its start time and duration. Narrow Week views stack dates vertically. Overnight tasks appear in each grid they overlap. Use the Undo notice after rescheduling or changing a priority. Overlapping tasks appear side by side. Select **+N** to see tasks grouped together when space is tight. Tasks with only a deadline appear at their due time. Select **Today** to jump to the current time.

## MCP / AI integration

Desktop users can enable the local MCP server under **Settings → DidaSync → MCP**. Copy the generated token into an MCP-compatible AI client. Start with read-only mode, then enable write operations only when needed.

## Troubleshooting

- Re-authorize if the OAuth token has expired.
- Run a manual sync after restoring network connectivity.
- Use **Settings → DidaSync → Advanced → Reset task data** only when you need to rebuild the local cache from the cloud.
- Set **UI language** under **Settings → DidaSync → Views** to Auto, English, or Simplified Chinese. Changes apply after reloading the plugin.
