# Sync Dida note titles and filenames

Turn on **Sync note titles and filenames** under **Settings → Sync → Dida note sync**. The setting is off by default. In either mode, the plugin uses the Markdown property `didaNoteId` to identify a note and updates its stored path on the next sync after a move or rename.

## What changes when it is on

- The next sync names each file after its Dida title and removes the ID suffix and the title heading previously inserted by the plugin. An unchanged local body will not overwrite a remote edit.
- Changing the title in Dida renames the file on the next sync. Obsidian updates internal links according to its link settings.
- Renaming a file in Obsidian schedules a note sync after about 1.5 seconds. The request queues if a sync is already running. A rename outside Obsidian that does not generate an event is picked up on the next sync.
- Duplicate names get suffixes such as `Title (1).md` and `Title (2).md`. These generated suffixes stay local. An empty title uses `未命名.md`.
- Turning the setting off restores the ID suffix and the generated heading on the next sync for migrated files. Switching layouts keeps your headings and YAML property values. YAML formatting may change.

## Concurrent changes and deletion

A title change in Dida and a body edit in Obsidian can be synced together. If the titles change to different values on both sides, choose **Overwrite local with the remote version** or **Update remote with the local version** from the note record menu. This replaces both the title and body on the other side. If both sides edit the body, the existing modification-time conflict policy applies.

If multiple files carry the same `didaNoteId`, check the copies and keep the correct synced file. Deleting a local note still requires confirmation. The plugin checks again for a moved or restored note before deleting it remotely.
