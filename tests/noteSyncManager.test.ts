import assert from "node:assert/strict";
import Module from "node:module";
import { MessageKey, MessageParams, translate } from "../src/i18n";

const notices: string[] = [];
const originalLoad = (Module as any)._load;

class MockTFile {
    path: string;
    basename: string;
    extension: string;
    stat: { mtime: number };
    constructor(path = "DidaNotes/Test.md") {
        this.path = path;
        this.basename = path.replace(/\.md$/, "").split("/").pop() || path;
        this.extension = "md";
        this.stat = { mtime: Date.now() };
    }
}

const obsidianMock = {
    Notice: class Notice {
        constructor(message?: string) { if (message) notices.push(message); }
    },
    TFile: MockTFile,
    parseYaml: require("js-yaml").load,
    stringifyYaml: require("js-yaml").dump,
    normalizePath: (value: string) => value.replace(/\/+/g, "/")
};

(Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === "obsidian") return obsidianMock;
    if (request === "../main" || request.endsWith("/main")) return class DidaSyncPlugin { };
    return originalLoad.call(this, request, parent, isMain);
};

function makeApp() {
    const vaultData = new Map<string, string>();
    const abstractFiles = new Map<string, any>();
    const app = {
        vault: {
            getAbstractFileByPath: (path: string) => abstractFiles.get(path) || null,
            getAllLoadedFiles: () => Array.from(abstractFiles.values()),
            getFiles: () => Array.from(abstractFiles.values()).filter(file => file instanceof MockTFile),
            getMarkdownFiles: () => Array.from(abstractFiles.values()).filter((file) => file instanceof MockTFile),
            createFolder: async (path: string) => abstractFiles.set(path, { path, children: [] }),
            create: async (path: string, content: string) => {
                const file = new MockTFile(path);
                abstractFiles.set(path, file);
                vaultData.set(path, content);
                return file;
            },
            read: async (file: any) => vaultData.get(file.path) || "",
            cachedRead: async (file: any) => vaultData.get(file.path) || "",
            process: async (file: any, transform: (content: string) => string) => {
                const content = transform(vaultData.get(file.path) || "");
                vaultData.set(file.path, content);
                return content;
            },
            modify: async (file: any, content: string) => {
                file.stat.mtime = Math.max(Date.now(), file.stat.mtime + 1000);
                vaultData.set(file.path, content);
            }
        },
        fileManager: {
            renameFile: async (file: MockTFile, path: string) => {
                assert.equal(abstractFiles.has(path), false);
                const content = vaultData.get(file.path);
                abstractFiles.delete(file.path);
                vaultData.delete(file.path);
                file.path = path;
                file.basename = path.split("/").pop().replace(/\.md$/i, "");
                abstractFiles.set(path, file);
                vaultData.set(path, content);
            }
        },
        metadataCache: {
            getFileCache: () => null
        },
        workspace: { getLeaf: () => ({ openFile: async () => { } }) }
    };
    return { app, vaultData, abstractFiles };
}

function makePlugin(app: any) {
    let remoteBody = "remote body";
    let remoteEtag = "e1";
    let remoteModifiedTime = new Date(Date.now() - 60_000).toISOString();
    let remoteItems: any[] | null = null;
    const updates: any[] = [];
    const filters: any[] = [];
    const plugin = {
        app,
        t(key: MessageKey, params?: MessageParams) { return translate("zh", key, params); },
        settings: {
            enableDidaNoteSync: true,
            didaNoteSyncTitleToFilename: false,
            accessToken: "token",
            didaNoteSyncFolder: "DidaNotes",
            didaNoteSyncProjectIds: ["p1"],
            didaNoteSyncRecords: [],
            didaNoteSyncLastRun: null,
            syncDeletionCandidates: [],
            detachedSyncEntities: [],
            nativeTaskLinkIndex: {},
            remoteInboxProjectId: "",
            tasks: [],
            projectCatalog: [
                { id: "p1", name: "Notes Project", isArchived: false, isLocalOnly: false, kind: "NOTE", viewMode: "note" }
            ]
        },
        apiClient: {
            filterTasks: async (filter: any) => {
                filters.push(filter);
                return remoteItems ?? [{
                    id: "note-1",
                    title: "Test Note",
                    content: remoteBody,
                    desc: "",
                    kind: "NOTE",
                    projectId: "p1",
                    projectName: "Notes Project",
                    status: 0,
                    etag: remoteEtag,
                    modifiedTime: remoteModifiedTime
                }];
            },
            updateNote: async (_id: string, payload: any) => {
                updates.push(payload);
                remoteBody = payload.content;
                remoteEtag = "e2";
                remoteModifiedTime = new Date(Date.now()).toISOString();
                return { etag: remoteEtag, modifiedTime: remoteModifiedTime };
            }
        },
        normalizeRemoteTask(task: any) {
            return {
                ...task,
                didaId: task.id,
                updatedAt: task.modifiedTime,
                items: []
            };
        },
        resolveTaskProjectInfo(task: any) {
            return { id: task.projectId, name: task.projectName || task.projectId };
        },
        normalizeProjectDisplayId(projectId: any) {
            const id = typeof projectId === "string" && projectId.trim() ? projectId.trim() : "inbox";
            return id.toLowerCase().startsWith("inbox") ? "inbox" : id;
        },
        getProjectDisplayInfo(projectId: string, fallbackName?: string) {
            const id = this.normalizeProjectDisplayId(projectId);
            const project = this.settings.projectCatalog.find((entry: any) => entry.id === id);
            return {
                id,
                name: id === "inbox" ? "收集箱" : project?.name || fallbackName || id,
                kind: project?.kind,
                viewMode: project?.viewMode
            };
        },
        getProjectCatalog() {
            return this.settings.projectCatalog;
        },
        getUserTimeZone() { return "Asia/Shanghai"; },
        async saveSettings() { },
        refreshTaskView() { }
    };
    return {
        plugin,
        updates,
        filters,
        setRemote(body: string, etag: string) {
            remoteBody = body;
            remoteEtag = etag;
            remoteModifiedTime = new Date(Date.now() + 120_000).toISOString();
            remoteItems = null;
        },
        setRemoteItems(items: any[]) { remoteItems = items; }
    };
}

function buildLegacyFrontmatter(record: any, body: string) {
    return [
        "---",
        `didaNoteId: "${record.didaId}"`,
        `didaNoteKind: "NOTE"`,
        `didaNoteSyncStatus: "${record.status}"`,
        `didaEtag: "${record.etag || ""}"`,
        `didaModifiedTime: "${record.remoteModifiedTime || ""}"`,
        `didaLastSyncedContentHash: "${record.lastSyncedContentHash}"`,
        `didaLastSyncedAt: "${record.lastSyncedAt}"`,
        "---",
        "",
        body,
        ""
    ].join("\n");
}

async function run() {
    const { NoteSyncManager } = require("../src/managers/NoteSyncManager");
    const { app, vaultData, abstractFiles } = makeApp();
    const { plugin, updates, filters, setRemote, setRemoteItems } = makePlugin(app);
    const manager = new NoteSyncManager(app as any, plugin as any);

    plugin.settings.didaNoteSyncProjectIds = [];
    notices.length = 0;
    await manager.syncNow({ silent: true });
    assert.equal(notices.length, 0, "silent note sync should not show notice when projects are not selected");
    assert.equal(filters.length, 0, "silent note sync without selected projects should not query notes");

    await manager.syncNow();
    assert.equal(filters.length, 0, "without selected projects note sync should not query all notes");
    assert.equal(plugin.settings.didaNoteSyncRecords.length, 0);
    assert.equal(plugin.settings.didaNoteSyncLastRun.summaryText, "请先选择笔记清单");

    plugin.settings.didaNoteSyncProjectIds = ["p1"];

    notices.length = 0;
    const firstSummary = await manager.syncNow({ silent: true, source: "auto" });
    assert.equal(notices.length, 0, "silent note sync should not show completion notice");
    assert.equal(firstSummary.outcome, "success");
    assert.equal(plugin.settings.didaNoteSyncLastRun.source, "auto");
    assert.equal(plugin.settings.didaNoteSyncRecords.length, 1);

    assert.deepEqual(filters.at(-1), { kind: ["NOTE"], status: [0], projectIds: ["p1"] });
    let record = plugin.settings.didaNoteSyncRecords[0];
    assert.equal(record.projectId, "p1");
    assert.equal(record.projectName, "Notes Project");
    assert.match(record.path, /^DidaNotes\/Test Note-/);
    assert.match(vaultData.get(record.path) || "", /didaNoteId: 'note-1'/);
    assert.match(vaultData.get(record.path) || "", /\n---\n## Test Note\n\nremote body\n?$/);
    assert.match(vaultData.get(record.path) || "", /remote body/);
    assert.equal(plugin.settings.tasks.some((task: any) => task.kind === "NOTE"), false, "note sync should not cache pulled notes in task list storage");

    plugin.settings.tasks = [
        { id: "legacy-note-cache", didaId: "note-1", title: "Legacy Note Cache", kind: "NOTE", status: 0, projectId: "p1" },
        { id: "task-kept", didaId: "task-remote", title: "Task Kept", kind: "TEXT", status: 0, projectId: "p1" }
    ];

    const secondSummary = await manager.syncNow({ silent: true });
    assert.equal(secondSummary.conflicts, 0, "freshly pulled note should not be detected as a local/cloud conflict");
    assert.equal(plugin.settings.didaNoteSyncRecords[0].status, "synced");
    assert.equal(updates.length, 0, "freshly pulled note should not be pushed back without local edits");
    assert.deepEqual(plugin.settings.tasks.map((task: any) => task.id), ["task-kept"], "legacy note cache should be removed without touching normal tasks");

    const file = app.vault.getAbstractFileByPath(record.path);
    abstractFiles.delete(record.path);
    await manager.syncNow({ silent: true });
    assert.equal(abstractFiles.has(record.path), false, "automatic sync must not recreate a locally deleted note before confirmation");
    assert.equal(plugin.settings.syncDeletionCandidates[0].id, "note:note-1");
    abstractFiles.set(record.path, file);
    await manager.syncNow({ silent: true });
    assert.equal(plugin.settings.syncDeletionCandidates.length, 0, "restoring the local note should clear the deletion candidate");

    // A body or code block that mentions didaNoteId is not synced frontmatter.
    const decoyPath = "DidaNotes/Decoy.md";
    const decoyFile = new MockTFile(decoyPath);
    const originalPath = record.path;
    const renamedContent = vaultData.get(originalPath) || "";
    abstractFiles.delete(originalPath);
    vaultData.delete(originalPath);
    abstractFiles.set(decoyPath, decoyFile);
    vaultData.set(decoyPath, "# Decoy\n\n```yaml\ndidaNoteId: 'note-1'\n```\n");
    await manager.syncNow({ silent: true });
    assert.equal(plugin.settings.syncDeletionCandidates[0].id, "note:note-1", "body text must not relink a missing note");
    assert.equal(plugin.settings.didaNoteSyncRecords[0].path, originalPath, "body text must not replace the saved note path");
    assert.match(vaultData.get(decoyPath) || "", /didaNoteId: 'note-1'/, "decoy content must remain untouched");
    abstractFiles.delete(decoyPath);
    vaultData.delete(decoyPath);
    abstractFiles.set(originalPath, file);
    vaultData.set(originalPath, renamedContent);
    await manager.syncNow({ silent: true });
    assert.equal(plugin.settings.syncDeletionCandidates.length, 0);

    // A rename keeps the didaNoteId frontmatter, so it must relink the record
    // instead of creating a local deletion candidate or recreating the file.
    const renamedPath = "DidaNotes/Renamed Test Note.md";
    abstractFiles.delete(record.path);
    vaultData.delete(record.path);
    file.path = renamedPath;
    file.basename = "Renamed Test Note";
    abstractFiles.set(renamedPath, file);
    vaultData.set(renamedPath, renamedContent);
    await manager.syncNow({ silent: true });
    assert.equal(plugin.settings.syncDeletionCandidates.length, 0, "renamed note should not be marked as deleted");
    assert.equal(plugin.settings.didaNoteSyncRecords[0].path, renamedPath);
    assert.equal(abstractFiles.has(renamedPath), true);
    record = plugin.settings.didaNoteSyncRecords[0];

    const localChanged = (vaultData.get(record.path) || "").replace("remote body", "local body");
    await app.vault.modify(file, localChanged);
    await manager.syncNow();
    assert.equal(updates.length, 1);
    assert.equal(updates[0].title, "Test Note");
    assert.equal(updates[0].content, "local body");
    assert.equal(plugin.settings.didaNoteSyncRecords[0].status, "synced");

    const conflictBase = vaultData.get(record.path) || "";
    await app.vault.modify(file, conflictBase.replace("local body", "local body again"));
    setRemote("remote body again", "e3");
    await manager.syncNow();
    const conflicted = vaultData.get(record.path) || "";
    assert.doesNotMatch(conflicted, /滴答笔记同步冲突/);
    assert.match(conflicted, /remote body again/);
    assert.equal(plugin.settings.didaNoteSyncRecords[0].status, "synced");
    assert.equal(plugin.settings.didaNoteSyncLastRun.conflicts, 0);

    await app.vault.modify(file, conflicted.replace("remote body again", "merged body"));
    await manager.syncNow();
    assert.equal(plugin.settings.didaNoteSyncRecords[0].status, "synced");
    assert.equal(updates.at(-1).content, "merged body");

    setRemote("forced remote body", "e4");
    await app.vault.modify(file, (vaultData.get(record.path) || "").replace("merged body", "local before force pull"));
    const pulled = await manager.forcePullRecord("note-1");
    assert.equal(pulled, true);
    assert.match(vaultData.get(record.path) || "", /forced remote body/);
    assert.equal(plugin.settings.didaNoteSyncRecords[0].status, "synced");
    assert.equal(plugin.settings.didaNoteSyncLastRun.synced, 1);
    assert.equal(plugin.settings.didaNoteSyncLastRun.pushed, 0);
    assert.equal(plugin.settings.didaNoteSyncLastRun.conflicts, 0);
    assert.match(vaultData.get(record.path) || "", /\n---\n## Test Note\n\nforced remote body\n?$/);

    const beforeForcePushUpdates = updates.length;
    await app.vault.modify(file, (vaultData.get(record.path) || "")
        .replace("## Test Note", "## Renamed Note")
        .replace("forced remote body", "forced local body"));
    const pushed = await manager.forcePushRecord("note-1");
    assert.equal(pushed, true);
    assert.equal(updates.length, beforeForcePushUpdates + 1);
    assert.equal(updates.at(-1).title, "Renamed Note");
    assert.equal(updates.at(-1).content, "forced local body");
    assert.equal(plugin.settings.didaNoteSyncRecords[0].status, "synced");
    assert.equal(plugin.settings.didaNoteSyncLastRun.synced, 0);
    assert.equal(plugin.settings.didaNoteSyncLastRun.pushed, 1);
    assert.equal(plugin.settings.didaNoteSyncLastRun.conflicts, 0);
    assert.match(vaultData.get(record.path) || "", /\n---\n## Renamed Note\n\nforced local body\n?$/);

    setRemoteItems([]);
    const missingPulled = await manager.forcePullRecord("note-1");
    assert.equal(missingPulled, false);
    assert.equal(plugin.settings.didaNoteSyncRecords[0].status, "missing");
    assert.equal(plugin.settings.didaNoteSyncRecords[0].remoteMissing, true);
    assert.equal(plugin.settings.tasks.some((task: any) => task.didaId === "note-1"), false);
    plugin.settings.tasks.push({ id: "legacy-note-cache-2", didaId: "note-1", title: "Legacy Note Cache 2", kind: "NOTE", status: 0, projectId: "p1" });
    assert.equal(plugin.settings.tasks.some((task: any) => task.didaId === "note-1"), true);

    const beforeMissingFilePushUpdates = updates.length;
    abstractFiles.delete(record.path);
    await assert.rejects(() => manager.forcePushRecord("note-1"), /Markdown/);
    assert.equal(updates.length, beforeMissingFilePushUpdates);

    abstractFiles.set(record.path, file);
    vaultData.set(record.path, buildLegacyFrontmatter(plugin.settings.didaNoteSyncRecords[0], "legacy local body"));
    const deleted = await manager.deleteLocalRecord("note-1");
    assert.equal(deleted, true);
    assert.equal(plugin.settings.didaNoteSyncRecords.length, 0);
    assert.equal(plugin.settings.tasks.some((task: any) => task.didaId === "note-1"), false);
    assert.equal(plugin.settings.tasks.some((task: any) => task.id === "task-kept"), true);

    setRemote("legacy local body", "e5");
    await manager.syncNow({ silent: true });
    assert.equal(plugin.settings.didaNoteSyncRecords.length, 1);
    assert.equal(plugin.settings.didaNoteSyncRecords[0].path, record.path, "existing legacy frontmatter file should be re-linked");
    assert.equal(app.vault.getMarkdownFiles().length, 1, "re-link should not create duplicate markdown files");

    const existingDuplicatePath = "DidaNotes/Test Note-existing-duplicate.md";
    abstractFiles.set(existingDuplicatePath, new MockTFile(existingDuplicatePath));
    vaultData.set(existingDuplicatePath, buildLegacyFrontmatter(plugin.settings.didaNoteSyncRecords[0], "duplicate existing body"));
    const duplicateExistingSummary = await manager.syncNow({ silent: true });
    assert.equal(duplicateExistingSummary.errors.length, 1, "duplicate IDs must be reported even when the saved path still exists");
    assert.equal(plugin.settings.didaNoteSyncRecords[0].status, "error");
    assert.match(plugin.settings.didaNoteSyncRecords[0].error || "", /多个本地 Markdown/);
    abstractFiles.delete(existingDuplicatePath);
    vaultData.delete(existingDuplicatePath);

    const duplicatePath = "DidaNotes/Test Note-duplicate.md";
    abstractFiles.set(duplicatePath, new MockTFile(duplicatePath));
    vaultData.set(duplicatePath, buildLegacyFrontmatter(plugin.settings.didaNoteSyncRecords[0], "duplicate local body"));
    await manager.deleteLocalRecord("note-1");
    await manager.syncNow({ silent: true });
    assert.equal(plugin.settings.didaNoteSyncRecords[0].status, "error");
    assert.match(plugin.settings.didaNoteSyncRecords[0].error || "", /多个本地 Markdown/);
    assert.equal(plugin.settings.didaNoteSyncLastRun.errors.length, 1);
    assert.match(plugin.settings.didaNoteSyncLastRun.summaryText, /失败 1 条/);

    const fallbackEnv = makeApp();
    const fallbackRuntime = makePlugin(fallbackEnv.app);
    const fallbackManager = new NoteSyncManager(fallbackEnv.app as any, fallbackRuntime.plugin as any);
    fallbackRuntime.setRemoteItems([
        {
            id: "note-a",
            title: "Note A",
            content: "A body",
            kind: "NOTE",
            status: 0,
            etag: "a1",
            modifiedTime: "a1"
        },
        {
            id: "note-b",
            title: "Note B",
            content: "B body",
            kind: "NOTE",
            status: 0,
            etag: "b1",
            modifiedTime: "b1"
        }
    ]);
    await fallbackManager.syncNow({ silent: true });
    assert.equal(fallbackRuntime.plugin.settings.didaNoteSyncRecords.length, 2, "all pulled notes should stay visible as records");
    assert.deepEqual(
        fallbackRuntime.plugin.settings.didaNoteSyncRecords.map((item: any) => item.projectId),
        ["p1", "p1"],
        "single selected note project should be used when the NOTE payload omits projectId"
    );
    assert.equal(fallbackRuntime.plugin.settings.tasks.length, 0, "note records should not create task-list cache entries");

    const inboxEnv = makeApp();
    const inboxRuntime = makePlugin(inboxEnv.app);
    inboxRuntime.plugin.settings.didaNoteSyncProjectIds = ["inbox124125"];
    inboxRuntime.plugin.settings.remoteInboxProjectId = "inbox124125";
    inboxRuntime.setRemoteItems([
        {
            id: "inbox-note",
            title: "Inbox Note",
            content: "Inbox body",
            kind: "NOTE",
            status: 0,
            etag: "i1",
            modifiedTime: "i1"
        }
    ]);
    const inboxManager = new NoteSyncManager(inboxEnv.app as any, inboxRuntime.plugin as any);
    await inboxManager.syncNow({ silent: true });
    assert.deepEqual(inboxRuntime.filters.at(-1), { kind: ["NOTE"], status: [0], projectIds: ["inbox124125"] });
    assert.equal(inboxRuntime.plugin.settings.didaNoteSyncRecords[0].projectId, "inbox");
    assert.equal(inboxRuntime.plugin.settings.didaNoteSyncRecords[0].projectName, "收集箱");
    assert.equal(inboxRuntime.plugin.settings.tasks.length, 0);

    const trackerEnv = makeApp();
    const trackerRuntime = makePlugin(trackerEnv.app);
    const { LocalDeletionTracker } = require("../src/sync/LocalDeletionTracker");
    const tracker = new LocalDeletionTracker(trackerEnv.app as any, trackerRuntime.plugin as any);
    trackerRuntime.plugin.settings.tasks = [{ id: "local-task", didaId: "remote-task", title: "Linked Task", projectId: "p1", status: 0 }];
    const rolling = await trackerEnv.app.vault.create("Today.md", [
        "> [!todo] Today", '> <!-- didasync:config {"range":"today"} -->',
        "> <!-- didasync:start -->", "> <!-- didasync:generated remote-task -->",
        "> - [ ] Linked Task [Dida](obsidian://dida-task?didaId=remote-task)", "> <!-- didasync:end -->"
    ].join("\n"));
    await tracker.scan();
    assert.equal(trackerRuntime.plugin.settings.nativeTaskLinkIndex["remote-task"], undefined);
    await trackerEnv.app.vault.modify(rolling, "> [!todo] Today\n");
    await tracker.scan();
    assert.equal(tracker.list().length, 0);
    const linkedFile = await trackerEnv.app.vault.create("Tasks.md", "- [ ] Linked Task [🔗Dida](obsidian://dida-task?didaId=remote-task)\n");
    await tracker.scan();
    assert.equal(trackerRuntime.plugin.settings.nativeTaskLinkIndex["remote-task"].path, "Tasks.md");
    Object.assign(trackerRuntime.plugin.settings.tasks[0], { hasLink: true, linkPath: "Tasks.md" });
    const weekly = await trackerEnv.app.vault.create("Weekly.md", await trackerEnv.app.vault.read(linkedFile));
    await trackerEnv.app.vault.modify(linkedFile, "- [ ] another task\n");
    await tracker.scan();
    assert.equal(tracker.list().length, 0);
    await trackerEnv.app.vault.modify(weekly, "# Weekly\n");
    await tracker.scan();
    assert.equal(tracker.list()[0].reason, "local_task_line_missing");
    const draft = "- [ ] Still linked [Dida](obsidian://dida-task?didaId=remote-task)";
    const view = { file: weekly, getMode: () => "source", editor: { getValue: () => draft } };
    const withDraft = new LocalDeletionTracker({ ...trackerEnv.app,
        workspace: { getLeavesOfType: () => [{ view }] }
    }, trackerRuntime.plugin);
    await withDraft.scan();
    assert.equal(withDraft.list().length, 0);
    const board = await trackerEnv.app.vault.create("Plan.canvas", JSON.stringify({
        nodes: [{ id: "card", type: "text", text: draft }], edges: []
    }));
    board.extension = "canvas";
    await tracker.scan();
    assert.equal(tracker.list().length, 0, "the last reference is on a board");
    await trackerEnv.app.vault.modify(board, JSON.stringify({ nodes: [], edges: [] }));
    await tracker.scan();
    assert.equal(tracker.list()[0].path, "Plan.canvas");
    await tracker.detach(tracker.list()[0]);
    assert.equal(tracker.list().length, 0);
    assert.equal(trackerRuntime.plugin.settings.detachedSyncEntities.includes("task:remote-task"), true);

    const trailingEnv = makeApp();
    const trailingRuntime = makePlugin(trailingEnv.app);
    trailingRuntime.plugin.settings.didaNoteSyncFolder = "DidaNotes/";
    trailingRuntime.plugin.settings.didaNoteSyncRecords = [{
        didaId: "trailing-note",
        title: "Trailing Note",
        path: "DidaNotes/Old.md",
        projectId: "p1",
        projectName: "Notes Project",
        etag: "e1",
        remoteModifiedTime: "t1",
        lastSyncedContentHash: "hash",
        lastSyncedAt: new Date().toISOString(),
        status: "synced",
        remoteMissing: false
    }];
    await trailingEnv.app.vault.create(
        "DidaNotes/Renamed.md",
        buildLegacyFrontmatter({ didaId: "trailing-note", status: "synced", lastSyncedContentHash: "hash", lastSyncedAt: new Date().toISOString() }, "body")
    );
    const trailingTracker = new LocalDeletionTracker(trailingEnv.app as any, trailingRuntime.plugin as any);
    await trailingTracker.scan();
    assert.equal(trailingRuntime.plugin.settings.didaNoteSyncRecords[0].path, "DidaNotes/Renamed.md");
    assert.equal(trailingTracker.list().length, 0, "a trailing slash in the sync folder must still match note files");

    await verifyNoteIdentity();
    await verifyNoteTitleSync();
    console.log("NoteSyncManager tests passed");
}

async function verifyNoteIdentity() {
    const { NoteSyncManager } = require("../src/managers/NoteSyncManager");
    const { LocalDeletionTracker } = require("../src/sync/LocalDeletionTracker");
    const { app, vaultData, abstractFiles } = makeApp();
    const runtime = makePlugin(app);
    const manager = new NoteSyncManager(app, runtime.plugin);
    const tracker = new LocalDeletionTracker(app, runtime.plugin);
    await manager.syncNow({ silent: true });
    const original = runtime.plugin.settings.didaNoteSyncRecords[0].path;
    const note = abstractFiles.get(original);
    await app.fileManager.renameFile(note, "Moved/Meeting.md");
    await app.vault.create(original, "An unrelated file\n");

    await manager.syncNow({ silent: true });
    assert.equal(runtime.plugin.settings.didaNoteSyncRecords[0].path, note.path);
    assert.equal(runtime.plugin.settings.syncDeletionCandidates.length, 0);
    assert.equal(runtime.updates.length, 0);
    assert.equal(vaultData.get(original), "An unrelated file\n");

    runtime.plugin.settings.didaNoteSyncRecords[0].path = original;
    runtime.setRemote("forced pull reaches the moved note", "manual-v2");
    await manager.forcePullRecord("note-1");
    assert.match(vaultData.get(note.path), /forced pull reaches the moved note/);
    assert.equal(vaultData.get(original), "An unrelated file\n");

    runtime.plugin.settings.didaNoteSyncRecords[0].path = original;
    await app.vault.modify(note, vaultData.get(note.path).replace("forced pull reaches the moved note", "manual push from moved note"));
    await manager.forcePushRecord("note-1");
    assert.equal(runtime.updates.at(-1).content, "manual push from moved note");

    const duplicate = await app.vault.create("Moved/Copy.md", vaultData.get(note.path));
    const result = await manager.syncNow({ silent: true });
    assert.equal(result.errors.length, 1);
    await assert.rejects(() => manager.forcePullRecord("note-1"), /didaNoteId/);
    await assert.rejects(() => manager.forcePushRecord("note-1"), /didaNoteId/);
    assert.equal(runtime.plugin.settings.syncDeletionCandidates.length, 0);
    abstractFiles.delete(duplicate.path);
    await manager.syncNow({ silent: true });
    assert.equal(runtime.plugin.settings.didaNoteSyncRecords[0].status, "synced");

    abstractFiles.delete(note.path);
    await tracker.scan();
    assert.equal(runtime.plugin.settings.syncDeletionCandidates[0].id, "note:note-1");
    abstractFiles.set(note.path, note);
    await tracker.scan();
    assert.equal(runtime.plugin.settings.syncDeletionCandidates.length, 0, "rechecking before confirmation clears a restored note");

    await app.vault.modify(note, "Damaged or replaced frontmatter\n");
    const occupied = await manager.syncNow({ silent: true });
    assert.equal(occupied.errors.length, 1);
    assert.equal(runtime.plugin.settings.syncDeletionCandidates.length, 0);
    assert.equal(runtime.updates.length, 1);
}

async function verifyNoteTitleSync() {
    const { NoteSyncManager } = require("../src/managers/NoteSyncManager");
    const { parseNoteDocument } = require("../src/noteDocument");
    const { sanitizeNoteFilenameStem } = require("../src/noteFilename");
    const { app, vaultData, abstractFiles } = makeApp();
    const { plugin, setRemoteItems, setRemote, updates } = makePlugin(app);
    const manager = new NoteSyncManager(app, plugin);
    const remote = (title: string, content: string, etag = "remote-v2", modifiedTime = new Date(1000).toISOString()) => [{
        id: "note-1", title, content, projectId: "p1", kind: "NOTE", etag, modifiedTime
    }];

    await manager.syncNow({ silent: true });
    const file = abstractFiles.get(plugin.settings.didaNoteSyncRecords[0].path);
    await app.vault.modify(file, vaultData.get(file.path).replace(
        "\n---\n## Test Note", "\n\"user:label\": keep\ncustom:\n  nested: [1, 2]\ndidaCustom: untouched\n---\n## Test Note"
    ));
    await app.vault.create("DidaNotes/Test Note.md", "Existing note");
    plugin.settings.didaNoteSyncTitleToFilename = true;
    setRemoteItems(remote("Test Note", "updated remotely"));
    assert.ok(file.stat.mtime > 1000);
    await manager.syncNow({ silent: true });
    assert.equal(file.path, "DidaNotes/Test Note (1).md");
    assert.equal(vaultData.get("DidaNotes/Test Note.md"), "Existing note");
    assert.equal(updates.length, 0, "newer local mtime without body edits must not overwrite the cloud");
    const migrated = parseNoteDocument(vaultData.get(file.path));
    assert.equal(migrated.body.trim(), "updated remotely");
    assert.equal(migrated.frontmatter["user:label"], "keep");
    assert.deepEqual(migrated.frontmatter.custom, { nested: [1, 2] });
    assert.equal(migrated.frontmatter.didaCustom, "untouched");
    assert.equal((await manager.syncNow({ silent: true })).skipped, 1);

    // Independent edits on both sides are kept.
    await app.vault.modify(file, vaultData.get(file.path).replace("updated remotely", "updated locally"));
    setRemoteItems(remote("Cloud Title", "updated remotely", "remote-v3"));
    await manager.syncNow({ silent: true });
    assert.equal(file.basename, "Cloud Title");
    assert.equal(updates.at(-1).content, "updated locally");
    assert.equal(updates.at(-1).title, "Cloud Title");
    assert.equal(await manager.shouldSyncRename(file), false);

    // Detect a local rename even when the application missed the vault event.
    await app.fileManager.renameFile(file, "DidaNotes/Local Title.md");
    assert.equal(await manager.shouldSyncRename(file), true);
    setRemoteItems(remote("Cloud Title", "body changed remotely", "remote-v4"));
    await manager.syncNow({ silent: true });
    assert.equal(updates.at(-1).title, "Local Title");
    assert.equal(updates.at(-1).content, "body changed remotely");
    assert.equal(await manager.shouldSyncRename(file), false);

    await app.fileManager.renameFile(file, "DidaNotes/Local Competing Title.md");
    setRemoteItems(remote("Cloud Competing Title", "body changed remotely", "remote-v5"));
    const beforeConflict = updates.length;
    assert.equal((await manager.syncNow({ silent: true })).errors.length, 1);
    assert.equal(updates.length, beforeConflict);
    await manager.forcePullRecord("note-1");
    assert.equal(file.basename, "Cloud Competing Title");

    // The first real Markdown heading must survive switching formats in both directions.
    plugin.settings.didaNoteSyncTitleToFilename = false;
    await app.vault.modify(file, vaultData.get(file.path).replace("body changed remotely", "## Agenda\n\nTasks"));
    await manager.syncNow({ silent: true });
    assert.equal(updates.at(-1).title, "Cloud Competing Title");
    assert.equal(updates.at(-1).content, "## Agenda\n\nTasks");
    assert.equal(file.basename, "Cloud Competing Title-note-1");
    assert.match(vaultData.get(file.path), /## Cloud Competing Title\n\n## Agenda\n\nTasks/);
    plugin.settings.didaNoteSyncTitleToFilename = true;
    setRemoteItems(remote("Cloud Competing Title", "## Agenda\n\nTasks", "remote-v6"));
    const beforeRoundTrip = updates.length;
    await manager.syncNow({ silent: true });
    assert.equal(file.basename, "Cloud Competing Title");
    assert.equal(parseNoteDocument(vaultData.get(file.path)).body.trim(), "## Agenda\n\nTasks");
    assert.equal(updates.length, beforeRoundTrip);

    const legacyEnv = makeApp();
    const legacyRuntime = makePlugin(legacyEnv.app);
    const legacyManager = new NoteSyncManager(legacyEnv.app, legacyRuntime.plugin);
    await legacyManager.syncNow({ silent: true });
    const legacyRecord = legacyRuntime.plugin.settings.didaNoteSyncRecords[0];
    delete legacyRecord.contentFormat;
    delete legacyRecord.localFileStem;
    legacyRuntime.plugin.settings.didaNoteSyncTitleToFilename = true;
    const legacyFile = legacyEnv.abstractFiles.get(legacyRecord.path);
    await legacyEnv.app.fileManager.renameFile(legacyFile, "DidaNotes/Renamed before migration.md");
    assert.equal(await legacyManager.shouldSyncRename(legacyFile), true);
    await legacyManager.syncNow({ silent: true });
    assert.equal(legacyRuntime.updates.length, 1);
    assert.equal(legacyRuntime.updates[0].title, "Renamed before migration");
    assert.equal(parseNoteDocument(legacyEnv.vaultData.get(legacyFile.path)).body.trim(), "remote body");

    assert.equal(sanitizeNoteFilenameStem("CON.txt"), "CON_.txt");
    assert.equal(sanitizeNoteFilenameStem("  /?#  "), "\u672a\u547d\u540d");
    assert.equal(sanitizeNoteFilenameStem("A/B: C?"), "A B C");
    assert.equal(sanitizeNoteFilenameStem("😀".repeat(70)), "😀".repeat(55));
}

run()
    .finally(() => {
        (Module as any)._load = originalLoad;
    })
    .catch((error) => {
        console.error(error);
        process.exitCode = 1;
    });
