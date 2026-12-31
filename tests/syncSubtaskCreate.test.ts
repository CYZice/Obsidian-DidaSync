import { strict as assert } from "assert";
import Module = require("module");
import { MessageKey, MessageParams, ResolvedLanguage, translate } from "../src/i18n";

function withTestTranslator<T extends object>(plugin: T, language: ResolvedLanguage = "en"): T & { t: (key: MessageKey, params?: MessageParams) => string } {
    return Object.assign(plugin, {
        t: (key: MessageKey, params?: MessageParams) => translate(language, key, params)
    });
}

const originalLoad = (Module as any)._load;
(Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === "obsidian") {
        return {
            Notice: class Notice { constructor(_message: string) { } }
        };
    }
    if (request.endsWith("/main") || request === "../main") {
        return class DidaSyncPlugin { };
    }
    if (request.endsWith("/views/TaskView") || request === "../views/TaskView") {
        return { TASK_VIEW_TYPE: "dida-task-view", TaskView: class TaskView { } };
    }
    return originalLoad.call(this, request, parent, isMain);
};

const { SyncManager } = require("../src/managers/SyncManager");
const buildApiUrl = (path: string) => `https://api.dida365.com/open/v1${path}`;

async function testQueuedEditSurvivesOlderSuccessfulUpdate() {
    const task = { id: "local", didaId: "remote", projectId: "p1", title: "Queued edit", status: 0, priority: 1 };
    let pauseNextSave = false;
    let resumeSave: () => void;
    let signalSaveStarted: () => void;
    const saveStarted = new Promise<void>(resolve => { signalSaveStarted = resolve; });
    const writes: number[] = [];
    let send: () => Promise<{ ok: boolean; json: () => Promise<object>; status?: number; text?: () => Promise<string> }> =
        async () => ({ ok: true, json: async () => ({}) });
    const plugin = withTestTranslator({
        settings: { tasks: [task], pendingSyncOperations: [] },
        getUserTimeZone: () => "UTC",
        async saveSettings() {
            if (!pauseNextSave) return;
            pauseNextSave = false;
            await new Promise<void>(resolve => {
                resumeSave = resolve;
                signalSaveStarted();
            });
        },
        apiClient: {
            buildApiUrl,
            async makeAuthenticatedRequest(_url: string, options: any) {
                if (options.body) writes.push(JSON.parse(options.body).priority);
                return send();
            }
        }
    });
    const manager = new SyncManager(plugin);
    await manager.queueOperation(task, "upsert");
    pauseNextSave = true;
    let current = true;
    const firstUpdate = manager.updateTaskInDidaList(task, false, true, true, () => current, true);
    await saveStarted;
    current = false;
    task.priority = 5;
    const latest = await manager.queueOperation(task, "upsert");
    resumeSave();
    await firstUpdate;
    assert.deepEqual(plugin.settings.pendingSyncOperations, [latest], "an older response must not clear the new edit");
    await manager.updateTaskInDidaList(task, false);
    assert.deepEqual(writes, [1, 5]);
    assert.deepEqual(plugin.settings.pendingSyncOperations, []);

    // Simulate reopening while the older completion request is still in flight.
    let failRequest: () => void;
    let signalRequestStarted: () => void;
    const requestStarted = new Promise<void>(resolve => { signalRequestStarted = resolve; });
    send = () => new Promise(resolve => {
        failRequest = () => resolve({ ok: false, status: 503, json: async () => ({}), text: async () => "unavailable" });
        signalRequestStarted();
    });
    task.status = 2;
    const completion = manager.toggleTaskInDidaList(task);
    await requestStarted;
    task.status = 0;
    const reopen = await manager.queueOperation(task, "upsert");
    failRequest();
    await assert.rejects(completion);
    assert.deepEqual(plugin.settings.pendingSyncOperations, [reopen]);
    assert.equal(reopen.attempts, 0, "an older failure must not put the new edit into backoff");
}

async function testCompletionAndEditsShareRemoteOrder() {
    const task = { id: "local", didaId: "remote", projectId: "p1", title: "Checklist", status: 2,
        items: [{ id: "item", title: "Edited after completion", status: 0 }] };
    let release!: () => void;
    let started!: () => void;
    const inFlight = new Promise<void>(resolve => { started = resolve; });
    const allowCompletion = new Promise<void>(resolve => { release = resolve; });
    const writes: Array<string | { items: unknown; status?: number }> = [];
    let status = 0;
    const plugin = withTestTranslator({
        settings: { tasks: [task], pendingSyncOperations: [] as any[] },
        getUserTimeZone: () => "UTC",
        async saveSettings() {},
        apiClient: {
            buildApiUrl,
            async makeAuthenticatedRequest(url: string, options: any) {
                if (url.endsWith("/complete")) {
                    writes.push("complete");
                    started();
                    await allowCompletion;
                    status = 2;
                } else if (url.endsWith("/task")) {
                    throw new Error("inbox lookup failed");
                } else {
                    const payload = JSON.parse(options.body);
                    writes.push({ items: payload.items, status: payload.status });
                    if (payload.status !== undefined) status = payload.status;
                }
                return { ok: true, json: async () => ({}) };
            }
        }
    });
    const manager = new SyncManager(plugin);
    const completion = manager.toggleTaskInDidaList(task);
    await inFlight;
    task.status = 0;
    const reopening = manager.toggleTaskInDidaList(task);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(writes, ["complete"], "reopen must wait for the completion write");
    release();
    await Promise.all([completion, reopening]);
    assert.equal(status, 0);
    assert.deepEqual(plugin.settings.pendingSyncOperations, []);

    task.status = 2;
    const edit = await manager.queueOperation(task, "upsert");
    await manager.updateTaskInDidaList(task, false, true, true, undefined, true, edit);
    assert.deepEqual(writes.slice(-2), [{ items: task.items, status: undefined }, "complete"]);

    task.status = 0;
    task.projectId = "inbox";
    const pending = await manager.queueOperation(task, "upsert");
    await assert.rejects(manager.updateTaskInDidaList(task, false, true, true, undefined, true, pending), /inbox lookup failed/);
    assert.equal(pending.attempts, 1);
    assert.ok(pending.nextRetryAt);
}

async function run() {
    await testQueuedEditSurvivesOlderSuccessfulUpdate();
    await testCompletionAndEditsShareRemoteOrder();
    const calls: any[] = [];
    const task: any = {
        id: "local-child",
        title: "子任务",
        content: "",
        desc: "",
        status: 0,
        projectId: "p1",
        projectName: "项目",
        parentId: "parent-remote",
        items: []
    };

    const plugin: any = {
        settings: { tasks: [task] },
        getUserTimeZone() { return "Asia/Shanghai"; },
        isNoteSyncTaskLike(task: any) {
            return task?.kind === "NOTE" || task?.projectKind === "NOTE" || task?.projectViewMode === "note";
        },
        saveSettingsCalls: 0,
        async saveSettings() { this.saveSettingsCalls++; },
        notifyRemoteTaskCompleted() { },
        apiClient: {
            buildApiUrl,
            async getCompletedTasks() { return []; },
            async makeAuthenticatedRequest(url: string, options: any = {}) {
                calls.push({ url, payload: options.body ? JSON.parse(options.body) : null });
                return {
                    ok: true,
                    async json() {
                        return {
                            id: "child-remote",
                            status: 0,
                            kind: "TEXT",
                            projectViewMode: "list",
                            projectKind: "TASK"
                        };
                    },
                    async text() { return ""; }
                };
            }
        }
    };

    const manager = new SyncManager(withTestTranslator(plugin, "zh"));
    const linked: string[] = [];
    plugin.taskNoteSyncManager = {
        async finishTaskBlockLink(created: any) {
            assert.ok(created.didaId, "projection must receive the remote ID");
            linked.push(created.didaId);
        }
    };
    await Promise.all([manager.createTaskInDidaList(task), manager.createTaskInDidaList(task)]);
    assert.equal(calls.filter(call => call.url.endsWith("/open/v1/task")).length, 1, "foreground and queued creation share a request");
    assert.deepEqual(linked, ["child-remote"]);

    assert.equal(calls[0].payload.parentId, "parent-remote");
    assert.equal(task.didaId, "child-remote");
    assert.equal(task.parentId, "parent-remote");
    assert.ok(plugin.saveSettingsCalls >= 1);

    const completedSubtask: any = {
        id: "local-child-completed",
        title: "已完成子任务",
        content: "",
        desc: "",
        status: 2,
        projectId: "p1",
        projectName: "项目",
        parentId: "parent-remote",
        items: []
    };
    plugin.settings.tasks.push(completedSubtask);
    plugin.apiClient.makeAuthenticatedRequest = async (url: string, options: any = {}) => {
        calls.push({ url, payload: options.body ? JSON.parse(options.body) : null });
        if (url.includes("/complete")) {
            return {
                ok: true,
                status: 200,
                async json() { return {}; },
                async text() { return ""; }
            };
        }
        return {
            ok: true,
            async json() {
                return {
                    id: "child-completed-remote",
                    status: 0,
                    kind: "TEXT",
                    projectViewMode: "list",
                    projectKind: "TASK",
                    parentId: "parent-remote"
                };
            },
            async text() { return ""; }
        };
    };

    await manager.createTaskInDidaList(completedSubtask);
    assert.equal(calls.at(-2).payload.parentId, "parent-remote");
    assert.match(calls.at(-1).url, /\/complete$/);
    assert.equal(completedSubtask.didaId, "child-completed-remote");
    assert.equal(typeof completedSubtask.completedTime, "string");

    const updateSubtask: any = {
        id: "local-child-update",
        didaId: "child-update-remote",
        title: "更新完成子任务",
        content: "",
        desc: "",
        status: 2,
        projectId: "p1",
        projectName: "项目",
        parentId: "parent-remote",
        items: []
    };
    plugin.settings.tasks.push(updateSubtask);
    plugin.apiClient.makeAuthenticatedRequest = async (url: string, options: any = {}) => {
        calls.push({ url, payload: options.body ? JSON.parse(options.body) : null });
        return {
            ok: true,
            status: 200,
            async text() { return ""; },
            async json() { return {}; }
        };
    };
    await manager.updateTaskInDidaList(updateSubtask);
    assert.equal(calls.at(-2).payload.parentId, "parent-remote");
    assert.equal(calls.at(-2).payload.completedTime, undefined);
    assert.match(calls.at(-1).url, /\/complete$/);
    assert.equal(typeof updateSubtask.completedTime, "string");

    const clearParentSubtask: any = {
        id: "local-child-clear-parent",
        didaId: "child-clear-parent-remote",
        title: "解除父任务",
        content: "",
        desc: "",
        status: 0,
        projectId: "p1",
        projectName: "项目",
        parentId: null,
        items: []
    };
    plugin.settings.tasks.push(clearParentSubtask);
    plugin.apiClient.makeAuthenticatedRequest = async (url: string, options: any = {}) => {
        calls.push({ url, payload: options.body ? JSON.parse(options.body) : null });
        return {
            ok: true,
            status: 200,
            async text() { return ""; },
            async json() { return {}; }
        };
    };
    await manager.updateTaskInDidaList(clearParentSubtask);
    assert.equal(calls.at(-1).payload.parentId, "");
    assert.equal(clearParentSubtask.parentId, null);

    // 收集箱任务更新时也必须带上 projectId（滴答会返回 400 invalid_request）
    const inboxTask: any = {
        id: "local-inbox-task",
        didaId: "inbox-task-remote",
        title: "收集箱任务",
        content: "",
        desc: "",
        status: 0,
        projectId: "inbox",
        projectName: "收集箱",
        items: []
    };
    plugin.settings.tasks.push(inboxTask);
    plugin.settings.remoteInboxProjectId = "inbox1010590000";
    plugin.apiClient.makeAuthenticatedRequest = async (url: string, options: any = {}) => {
        calls.push({ url, payload: options.body ? JSON.parse(options.body) : null });
        return {
            ok: true,
            status: 200,
            async text() { return ""; },
            async json() { return {}; }
        };
    };
    await manager.updateTaskInDidaList(inboxTask);
    assert.equal(calls.at(-1).payload.id, "inbox-task-remote");
    assert.equal(calls.at(-1).payload.projectId, "inbox1010590000");

    const localParent: any = {
        id: "local-parent",
        title: "本地父任务",
        content: "",
        desc: "",
        status: 0,
        projectId: "p1",
        projectName: "项目",
        items: []
    };
    const childWithLocalParent: any = {
        id: "local-child-with-local-parent",
        title: "本地父子任务",
        content: "",
        desc: "",
        status: 0,
        projectId: "p1",
        projectName: "项目",
        parentId: "local-parent",
        items: []
    };
    plugin.settings.tasks.push(localParent, childWithLocalParent);
    const localParentCalls: any[] = [];
    plugin.apiClient.makeAuthenticatedRequest = async (url: string, options: any = {}) => {
        const payload = options.body ? JSON.parse(options.body) : null;
        localParentCalls.push({ url, payload });
        return {
            ok: true,
            status: 200,
            async text() { return ""; },
            async json() {
                return {
                    id: payload?.title === "本地父任务" ? "local-parent-remote" : "local-child-with-parent-remote",
                    status: 0,
                    kind: "TEXT",
                    projectViewMode: "list",
                    projectKind: "TASK",
                    parentId: payload?.parentId
                };
            }
        };
    };
    await manager.createTaskInDidaList(childWithLocalParent);
    assert.equal(localParentCalls[0].payload.parentId, undefined);
    assert.equal(localParentCalls[1].payload.parentId, "local-parent-remote");
    assert.equal(localParent.didaId, "local-parent-remote");
    assert.equal(childWithLocalParent.parentId, "local-parent-remote");

    const inboxProbeCalls: any[] = [];
    const inboxProbePlugin: any = {
        settings: {
            tasks: [],
            remoteInboxProjectId: "",
            pendingSyncOperations: []
        },
        async saveSettings() { },
        refreshTaskView() { },
        apiClient: {
            buildApiUrl,
            async makeAuthenticatedRequest(url: string, options: any = {}) {
                const payload = options.body ? JSON.parse(options.body) : null;
                inboxProbeCalls.push({ url, method: options.method || "GET", payload });
                if (url.endsWith("/open/v1/task")) {
                    return {
                        ok: true,
                        status: 200,
                        async text() {
                            return JSON.stringify({ id: "probe-remote", projectId: "inbox1010590000" });
                        },
                        async json() {
                            return { id: "probe-remote", projectId: "inbox1010590000" };
                        }
                    };
                }
                return {
                    ok: true,
                    status: 200,
                    async text() { return ""; },
                    async json() { return {}; }
                };
            }
        }
    };
    const inboxProbeManager = new SyncManager(withTestTranslator(inboxProbePlugin, "zh"));
    await inboxProbeManager.deleteTaskInDidaList("remote-inbox-task", "inbox", false);
    assert.equal(inboxProbePlugin.settings.remoteInboxProjectId, "inbox1010590000");
    assert.match(inboxProbeCalls[1].url, /\/project\/inbox1010590000\/task\/probe-remote$/);
    assert.match(inboxProbeCalls[2].url, /\/project\/inbox1010590000\/task\/remote-inbox-task$/);

    const reverseCompletedSubtask: any = {
        id: "local-child-reverse",
        didaId: "child-reverse-remote",
        title: "反向完成子任务",
        content: "",
        desc: "",
        status: 0,
        projectId: "p1",
        projectName: "项目",
        parentId: "parent-remote",
        items: []
    };
    plugin.settings.tasks.push(reverseCompletedSubtask);
    plugin.apiClient.getCompletedTasks = async () => [{
        id: "child-reverse-remote",
        completedTime: "2026-08-29T12:00:00+0800"
    }];
    await manager.markExtraTasksAsCompleted([
        { id: "child-remote" },
        { id: "child-completed-remote" },
        { id: "child-update-remote" }
    ]);
    assert.equal(reverseCompletedSubtask.status, 2);
    assert.equal(typeof reverseCompletedSubtask.completedTime, "string");

    let deletedMarkdown = "> - [ ] 云端已删除 [Dida](obsidian://dida-task?didaId=deletedremote)";
    const deletedPlugin: any = {
        settings: {
            tasks: [{ id: "deleted-local", didaId: "deletedremote", title: "云端已删除", status: 0, projectId: "p1", remoteDeleted: true }],
            reverseCompletionMeta: { deletedremote: { missingStreak: 3 } },
            syncConsistencyMeta: {}
        },
        isNoteSyncTaskLike() { return false; },
        taskNoteSyncManager: { editorFor() { return undefined; } },
        app: {
            vault: {
                getFiles() { return [{ path: "Daily.md", extension: "md", stat: { mtime: 1 } }]; },
                async cachedRead() { return deletedMarkdown; },
                async process(_file: any, update: (content: string) => string) { return deletedMarkdown = update(deletedMarkdown); }
            }
        },
        async saveSettings() { }
    };
    const { NativeTaskSyncManager } = require("../src/managers/NativeTaskSyncManager");
    Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true });
    (globalThis as any).window = { addEventListener() {} };
    deletedPlugin.nativeTaskSyncManager = new NativeTaskSyncManager(deletedPlugin);
    await new SyncManager(withTestTranslator(deletedPlugin, "zh")).markCompletedNativeTasksWithLinks([]);
    assert.equal(deletedMarkdown, "> - [ ] 云端已删除 🗑️");
    assert.equal(deletedPlugin.settings.tasks.length, 0);

    const convertedNotePlugin: any = {
        settings: {
            accessToken: "token",
            tasks: [
                {
                    id: "active-local",
                    didaId: "active-remote",
                    title: "Active remote task",
                    status: 0,
                    projectId: "p1",
                    projectName: "Project"
                },
                {
                    id: "converted-local",
                    didaId: "converted-note",
                    title: "Converted note",
                    status: 0,
                    projectId: "p1",
                    projectName: "Project"
                },
                {
                    id: "converted-child",
                    didaId: "converted-child-remote",
                    title: "Converted child",
                    status: 0,
                    parentId: "converted-note",
                    projectId: "p1",
                    projectName: "Project"
                },
                {
                    id: "note-local",
                    didaId: "note-to-task",
                    title: "Note to task",
                    status: 0,
                    projectId: "p1",
                    projectName: "Project",
                    kind: "NOTE"
                }
            ],
            pendingSyncOperations: [
                { localTaskId: "converted-local", didaId: "converted-note", type: "upsert" },
                { localTaskId: "converted-child", didaId: "converted-child-remote", type: "upsert" }
            ],
            projectCatalog: [],
            projects: [],
            reverseCompletionMeta: { "converted-note": { missingStreak: 2 } },
            syncConsistencyMeta: { "converted-note": { title: "Converted note" } },
            remoteInboxProjectId: "inbox"
        },
        statuses: [] as string[],
        saved: 0,
        refreshed: 0,
        updateStatusBar(value: string) { this.statuses.push(value); },
        async saveSettings() { this.saved++; },
        refreshTaskView() { this.refreshed++; },
        isReverseUpdating: false,
        isNoteProjectLike(project: any) {
            return project?.kind === "NOTE" || project?.viewMode === "note";
        },
        mergeRemoteProjectsIntoCatalog(projectMap: Map<string, any>) {
            this.settings.projectCatalog = Array.from(projectMap.values()).map((project) => ({
                id: project.id,
                name: project.name,
                isArchived: project.closed === true,
                isLocalOnly: false,
                kind: project.kind,
                viewMode: project.viewMode
            }));
            return true;
        },
        isNoteSyncTaskLike(task: any) {
            return task?.kind === "NOTE" || task?.projectKind === "NOTE" || task?.projectViewMode === "note";
        },
        isTaskListItem(task: any) {
            return !this.isNoteSyncTaskLike(task);
        },
        nativeTaskSyncManager: {
            async projectStatuses() { return 0; }
        },
        app: {
            vault: {
                getFiles() { return []; }
            },
            workspace: {
                getLeavesOfType() { return []; }
            }
        },
        apiClient: {
            buildApiUrl,
            async makeAuthenticatedRequest(url: string) {
                if (url.endsWith("/open/v1/project")) {
                    return {
                        ok: true,
                        status: 200,
                        async json() {
                            return [
                                { id: "p1", name: "Project", closed: false, kind: "TASK", viewMode: "list" },
                                { id: "note-p", name: "Notes", closed: false, kind: "NOTE", viewMode: "note" }
                            ];
                        },
                        async text() { return ""; }
                    };
                }
                if (url.includes("/project/p1/")) {
                    return {
                        ok: true,
                        status: 200,
                        async json() {
                            return [
                                { id: "active-remote", title: "Active remote task", status: 0, kind: "TEXT" },
                                { id: "converted-note", title: "Converted note", status: 0, kind: "NOTE" },
                                { id: "note-to-task", title: "Note to task", status: 0, kind: "TEXT" }
                            ];
                        },
                        async text() { return ""; }
                    };
                }
                if (url.includes("/project/note-p/")) {
                    return {
                        ok: true,
                        status: 200,
                        async json() { return []; },
                        async text() { return "[]"; }
                    };
                }
                if (url.includes("/project/inbox/") || url.endsWith("/open/v1/task")) {
                    return {
                        ok: true,
                        status: 200,
                        async json() { return []; },
                        async text() { return "[]"; }
                    };
                }
                return {
                    ok: false,
                    status: 404,
                    async json() { return {}; },
                    async text() { return ""; }
                };
            }
        }
    };
    const convertedNoteManager = new SyncManager(withTestTranslator(convertedNotePlugin, "zh"));
    (convertedNoteManager as any)._refreshReverseCompletionSeenMeta = () => { };
    (convertedNoteManager as any)._scheduleSyncConsistencyFollowUp = () => { };
    const convertedResult = await convertedNoteManager.syncFromDidaList();
    assert.equal(convertedResult.outcome, "success");
    assert.equal(convertedResult.cleanupPerformed, true);
    assert.equal(convertedNotePlugin.settings.projectCatalog.some((project: any) => project.id === "note-p"), true);
    const convertedNoteTask = convertedNotePlugin.settings.tasks.find((task: any) => task.didaId === "converted-note");
    assert.equal(convertedNoteTask.kind, "NOTE");
    assert.equal(convertedNotePlugin.isTaskListItem(convertedNoteTask), false);
    const noteToTask = convertedNotePlugin.settings.tasks.find((task: any) => task.didaId === "note-to-task");
    assert.equal(noteToTask.kind, "TEXT");
    assert.equal(convertedNotePlugin.isTaskListItem(noteToTask), true);
    assert.equal(convertedNotePlugin.settings.tasks.some((task: any) => task.didaId === "active-remote"), true);
    assert.equal(convertedNotePlugin.settings.pendingSyncOperations.some((operation: any) => operation.didaId === "converted-note"), false);
    assert.ok(convertedNotePlugin.refreshed >= 1);
}

run().then(() => {
    console.log("sync subtask create tests passed");
});
