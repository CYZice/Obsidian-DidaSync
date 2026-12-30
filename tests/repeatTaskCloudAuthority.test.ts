import assert from "node:assert/strict";
import Module from "node:module";
import type { DidaTask } from "../src/types";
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
            Notice: class Notice {
                constructor(_message?: string) { }
            }
        };
    }
    if (request === "../main" || request.endsWith("/main")) {
        return class DidaSyncPlugin { };
    }
    if (request === "../views/TaskView" || request.endsWith("/views/TaskView")) {
        return {
            TASK_VIEW_TYPE: "dida-task-view",
            TaskView: class TaskView { }
        };
    }
    return originalLoad.call(this, request, parent, isMain);
};

async function run() {
    const { SyncManager } = require("../src/managers/SyncManager");
    const buildApiUrl = (path: string) => `https://api.dida365.com/open/v1${path}`;
    const pluginClassifiers = {
        isNoteProjectLike(project: any) {
            const kind = typeof project?.kind === "string" ? project.kind.trim().toUpperCase() : "";
            const viewMode = typeof project?.viewMode === "string" ? project.viewMode.trim().toLowerCase() : "";
            return kind === "NOTE" || viewMode === "note";
        },
        isNoteSyncTaskLike(task: any) {
            if (!task || typeof task !== "object") return false;
            if (task.kind === "NOTE" || task.projectKind === "NOTE") return true;
            if (typeof task.projectViewMode === "string" && task.projectViewMode.trim().toLowerCase() === "note") return true;
            return false;
        },
        isTaskListItem(task: any) {
            return !this.isNoteSyncTaskLike(task);
        }
    };

    const localRepeatCopy = {
        id: "local-repeat-copy",
        title: "每日任务",
        content: "",
        desc: "",
        didaId: undefined,
        projectId: "inbox",
        dueDate: "2026-06-15T00:00:00+0800",
        startDate: "2026-06-15T00:00:00+0800",
        repeatFlag: "RRULE:FREQ=DAILY;INTERVAL=1",
        status: 0,
        updatedAt: "2026-06-14T08:00:00+0800",
        items: []
    };

    const remoteRepeatTask = {
        id: "remote-repeat-next",
        title: "每日任务",
        content: "",
        desc: "",
        projectId: "inbox",
        dueDate: "2026-06-15T00:00:00+0800",
        startDate: "2026-06-15T00:00:00+0800",
        repeatFlag: "RRULE:FREQ=DAILY;INTERVAL=1",
        status: 0,
        etag: "remote-etag",
        isAllDay: true,
        kind: "TEXT",
        reminders: [],
        priority: 0,
        createdTime: "2026-06-14T08:01:00+0800"
    };

    let saveCount = 0;
    const plugin = {
        settings: {
            tasks: [localRepeatCopy]
        },
        async saveSettings() {
            saveCount++;
        }
    };

    const manager = new SyncManager(withTestTranslator(plugin, "zh") as any);
    const matchIndex = manager.findLocalRepeatTaskCopyIndex(remoteRepeatTask);
    assert.equal(matchIndex, 0, "remote repeat instance should match the old local optimistic copy");

    const merged = await manager.mergeRemoteRepeatTaskIntoLocalCopy(matchIndex, remoteRepeatTask, {
        id: "inbox",
        name: "收集箱"
    });

    assert.equal(plugin.settings.tasks.length, 1, "merge must not append a second task");
    assert.equal(merged.didaId, "remote-repeat-next");
    assert.equal(merged.etag, "remote-etag");
    assert.equal(merged.projectName, "收集箱");
    assert.equal(saveCount, 1, "merge should persist the remote id binding");

    const statuses: string[] = [];
    const projected = new Map<string, number | null>();
    let blockWrite = false;
    const batches: string[][] = [];
    const syncPlugin = {
        nativeTaskSyncManager: {
            async projectTasks(changes: { task: DidaTask; title: boolean; schedule: boolean }[]) {
                if (blockWrite) throw new Error("File busy");
                batches.push(changes.map(({ task, title, schedule }) => [task.id, title, schedule].join(":")));
            },
            async projectStatuses(changes: Map<string, number | null>) {
                for (const [id, status] of changes) projected.set(id, status);
                return changes.size;
            }
        },
        settings: {
            accessToken: "access-token",
            tasks: [],
            reverseCompletionMeta: {},
            syncConsistencyMeta: {}
        },
        apiClient: {
            buildApiUrl,
            async getCompletedTasks() {
                return [];
            },
            async makeAuthenticatedRequest() {
                return { ok: true, status: 200, async json() { return []; } };
            }
        },
        mergeRemoteProjectsIntoCatalog() {
            return false;
        },
        ...pluginClassifiers,
        updateStatusBar(status: string) {
            statuses.push(status);
        },
        refreshTaskView() { },
        async saveSettings() { },
        isReverseUpdating: false
    };
    const syncManager = new SyncManager(withTestTranslator(syncPlugin, "zh") as any);

    await syncManager.syncFromDidaList();
    assert.deepEqual(statuses, ["同步中...", "已连接"], "a no-op sync should restore the connected status");
    assert.equal(syncManager.isSyncing, false, "a successful sync should release the sync lock");

    statuses.length = 0;
    let cleanupCalled = false;
    syncPlugin.apiClient.makeAuthenticatedRequest = async () => {
        return { ok: false, status: 503, async json() { return {}; } };
    };
    syncManager.syncDeletedTasks = async () => {
        cleanupCalled = true;
        return 0;
    };
    await syncManager.syncFromDidaList();
    assert.deepEqual(statuses, ["同步中...", "同步失败"], "failed remote pulls should expose the failure status");
    assert.equal(cleanupCalled, false, "failed remote pulls should not run missing-task cleanup");
    assert.equal(syncManager.isSyncing, false, "a failed sync should release the sync lock");

    const snapshotParent: DidaTask = { id: "parent", didaId: "parent", title: "Parent", projectId: "inbox", content: "", status: 0 };
    const snapshotChild: DidaTask = { id: "child", didaId: "child", title: "Child", parentId: "parent", projectId: "inbox", content: "", status: 0 };
    const snapshotTasks = [snapshotParent, snapshotChild];
    const completedTime = new Date().toISOString();
    const remoteSnapshot = [
        { ...snapshotParent, status: 2, completedTime, items: [{ id: "item", title: "Updated checklist", status: 1 }] },
        { ...snapshotChild, status: 2, completedTime }
    ];
    const snapshotEvents: string[] = [];
    const reopened: string[] = [];
    let completedHistory: typeof remoteSnapshot = [];
    let savedStatuses: number[] = [];
    const snapshotPlugin = {
        ...syncPlugin,
        settings: { ...syncPlugin.settings, tasks: snapshotTasks, reverseCompletionMeta: {}, syncConsistencyMeta: {} },
        apiClient: {
            ...syncPlugin.apiClient,
            async getCompletedTasks() { return completedHistory; },
            async makeAuthenticatedRequest(url: string) {
                return { ok: true, status: 200, async json() { return url.endsWith("/project/inbox/task") ? remoteSnapshot : []; } };
            }
        },
        async saveSettings() { savedStatuses = snapshotTasks.map(task => task.status); },
        notifyRemoteTaskCompleted(task: typeof snapshotParent, time: string) {
            assert.deepEqual(savedStatuses, [2, 2]);
            assert.equal(time, completedTime);
            if (task === snapshotParent) {
                assert.equal(task.items?.[0]?.status, 1, "the parent event should see the updated checklist");
                assert.equal(snapshotChild.status, 2, "the parent event should see the child updated later in the snapshot");
            }
            snapshotEvents.push(task.id);
        },
        emitTaskUncompletedEvent(task: typeof snapshotParent) {
            assert.deepEqual(savedStatuses, [0, 2]);
            reopened.push(task.id);
        }
    };
    const snapshotManager = new SyncManager(withTestTranslator(snapshotPlugin) as any);
    await snapshotManager.syncFromDidaList();
    assert.deepEqual(snapshotEvents, ["parent", "child"]);
    assert.equal(projected.get("parent"), 2);
    assert.equal(projected.get("child"), 2);
    batches.length = 0;
    remoteSnapshot[0].title = "Updated parent";
    remoteSnapshot[1].priority = 5;
    remoteSnapshot[0].status = 0;
    await snapshotManager.syncFromDidaList();
    assert.deepEqual(batches, [["parent:true:false", "child:false:true"]]);
    assert.deepEqual(reopened, ["parent"]);
    assert.equal(projected.get("parent"), 0);
    assert.equal(snapshotEvents.length, 2, "unchanged completion should not be announced again");

    blockWrite = true;
    remoteSnapshot[0].title = "Retry parent";
    await snapshotManager.syncFromDidaList();
    assert.equal((snapshotPlugin.settings as any).pendingSyncProjections[0].attempts, 1);
    blockWrite = false;
    await snapshotManager.syncFromDidaList();
    assert.deepEqual(batches[1], ["parent:true:false"]);
    assert.equal((snapshotPlugin.settings as any).pendingSyncProjections.length, 0);

    snapshotChild.status = 0;
    snapshotChild.completed = false;
    completedHistory = remoteSnapshot.splice(1);
    remoteSnapshot[0].status = 2;
    snapshotEvents.length = 0;
    const mixedResult = await snapshotManager.syncFromDidaList();
    assert.equal(mixedResult.outcome, "success");
    assert.deepEqual(snapshotEvents, ["parent", "child"], "publish only after the snapshot and completion history have both been saved");

    const partialTask = {
        id: "local-b",
        didaId: "remote-b",
        title: "Keep me",
        content: "",
        status: 0,
        projectId: "b",
        updatedAt: "2026-06-20T00:00:00+0800"
    };
    const partialStatuses: string[] = [];
    const partialPlugin = {
        settings: { accessToken: "token", tasks: [partialTask], pendingSyncOperations: [], reverseCompletionMeta: {}, syncConsistencyMeta: {} },
        apiClient: {
            buildApiUrl,
            async makeAuthenticatedRequest(url: string) {
                if (url.endsWith("/project")) return { ok: true, status: 200, async json() { return [{ id: "a", name: "A" }, { id: "b", name: "B" }]; } };
                if (url.includes("/project/a/")) return { ok: true, status: 200, async json() { return []; } };
                if (url.includes("/project/b/")) return { ok: false, status: 503, async json() { return {}; } };
                if (url.includes("inbox") || url.endsWith("/task")) return { ok: true, status: 200, async json() { return []; } };
                return { ok: false, status: 503, async json() { return {}; } };
            }
        },
        mergeRemoteProjectsIntoCatalog() { return false; },
        ...pluginClassifiers,
        updateStatusBar(status: string) { partialStatuses.push(status); },
        refreshTaskView() { },
        async saveSettings() { },
        isReverseUpdating: false
    };
    const partialManager = new SyncManager(withTestTranslator(partialPlugin, "zh") as any);
    const partialResult = await partialManager.syncFromDidaList();
    assert.equal(partialResult.outcome, "partial", "one failed project should make the sync partial");
    assert.equal(partialResult.cleanupPerformed, false, "partial snapshots must not run missing-task cleanup");
    assert.equal(partialTask.status, 0, "tasks from a failed project must remain unchanged");
    assert.equal(partialStatuses.at(-1), "部分同步失败");

    const dirtyTask = {
        id: "dirty-local",
        didaId: "dirty-remote",
        title: "Local pending title",
        content: "local",
        status: 0,
        projectId: "p1",
        updatedAt: "2026-06-24T00:00:00+0800"
    };
    let uploadShouldFail = true;
    const dirtyPlugin = {
        settings: { accessToken: "token", tasks: [dirtyTask], pendingSyncOperations: [], reverseCompletionMeta: {}, syncConsistencyMeta: {} },
        apiClient: {
            buildApiUrl,
            async makeAuthenticatedRequest(url: string) {
                if (uploadShouldFail) return { ok: false, status: 503, async json() { return {}; }, async text() { return "unavailable"; } };
                if (url.endsWith("/project")) return { ok: true, status: 200, async json() { return [{ id: "p1", name: "P1" }]; } };
                if (url.includes("/project/p1/")) return { ok: true, status: 200, async json() { return [{ id: "dirty-remote", title: "Remote old title", content: "", projectId: "p1", status: 0 }]; } };
                return { ok: true, status: 200, async json() { return []; } };
            }
        },
        mergeRemoteProjectsIntoCatalog() { return false; },
        ...pluginClassifiers,
        app: { workspace: { getLeavesOfType() { return []; } } },
        updateStatusBar() { },
        refreshTaskView() { },
        async saveSettings() { },
        isReverseUpdating: false
    };
    const dirtyManager = new SyncManager(withTestTranslator(dirtyPlugin, "zh") as any);
    await assert.rejects(() => dirtyManager.updateTaskInDidaList(dirtyTask as any), /更新任务失败/);
    assert.equal(dirtyPlugin.settings.pendingSyncOperations.length, 1, "failed uploads must remain in the outbox");
    uploadShouldFail = false;
    await dirtyManager.syncFromDidaList();
    assert.equal(dirtyTask.title, "Local pending title", "remote pulls must not overwrite a task with pending local changes");
    await dirtyManager.updateTaskInDidaList(dirtyTask as any);
    assert.equal(dirtyPlugin.settings.pendingSyncOperations.length, 0, "successful uploads must clear the outbox");
    await dirtyManager.syncFromDidaList();
    assert.equal(dirtyTask.title, "Remote old title", "clean local tasks should accept remote edits");
    assert.equal(dirtyTask.content, "", "remote empty content should clear stale local content");

    const emptyResponsePlugin = {
        settings: { accessToken: "token", tasks: [], pendingSyncOperations: [], reverseCompletionMeta: {}, syncConsistencyMeta: {} },
        apiClient: {
            buildApiUrl,
            async makeAuthenticatedRequest() {
                return {
                    ok: true,
                    status: 200,
                    async text() { return ""; },
                    async json() { throw new Error("should not parse empty body"); }
                };
            }
        },
        mergeRemoteProjectsIntoCatalog() { return false; },
        app: { workspace: { getLeavesOfType() { return []; } } },
        updateStatusBar() { },
        refreshTaskView() { },
        async saveSettings() { },
        isReverseUpdating: false
    };
    const emptyResponseTask = { id: "t1", didaId: "r1", title: "Task", content: "", status: 0, projectId: "p1" };
    const emptyResponseManager = new SyncManager(withTestTranslator(emptyResponsePlugin, "zh") as any);
    await emptyResponseManager.updateTaskInDidaList(emptyResponseTask as any);

    const placementTask = {
        id: "place-local",
        didaId: "place-remote",
        title: "Move me",
        content: "",
        status: 0,
        projectId: "p2",
        projectName: "P2",
        parentId: "parent-remote",
        updatedAt: "2026-06-24T00:00:00+0800",
        syncPlacementPending: true
    };
    let placementMoveCount = 0;
    const placementPlugin = {
        settings: {
            accessToken: "token",
            tasks: [placementTask],
            pendingSyncOperations: [{
                localTaskId: "place-local",
                didaId: "place-remote",
                projectId: "p2",
                type: "placement",
                payload: {
                    fromProjectId: "p1",
                    fromProjectName: "P1",
                    fromParentId: null,
                    toProjectId: "p2",
                    toProjectName: "P2",
                    toParentId: "parent-remote",
                    parentDidaId: "parent-remote"
                },
                createdAt: "2026-06-24T00:00:00+0800",
                attempts: 0
            }],
            reverseCompletionMeta: {},
            syncConsistencyMeta: {}
        },
        apiClient: {
            buildApiUrl,
            async moveTask() {
                placementMoveCount++;
            },
            async makeAuthenticatedRequest(url: string) {
                if (url.includes("/task/place-remote")) {
                    return { ok: false, status: 503, async text() { return "placement failed"; } };
                }
                return { ok: true, status: 200, async json() { return []; } };
            }
        },
        getProjectDisplayInfo(projectId: string, fallbackName?: string) {
            return { id: projectId, name: fallbackName || projectId };
        },
        refreshTaskView() { },
        async saveSettings() { },
        isReverseUpdating: false
    };
    const placementManager = new SyncManager(withTestTranslator(placementPlugin, "zh") as any);
    const placementResult = await placementManager.flushPendingOperations();
    assert.equal(placementResult.uploaded, 0);
    assert.equal(placementResult.failed.length, 1);
    assert.match(placementResult.failed[0], /更新任务失败/);
    assert.equal(placementMoveCount, 2, "failed reparent after cross-project move should trigger remote compensation");
    assert.equal(placementTask.projectId, "p1", "successful compensation should restore local project");
    assert.equal(placementTask.parentId, null, "successful compensation should restore local parent");
    assert.equal(placementTask.syncPlacementPending, false);
    assert.ok(placementTask.syncPlacementError, "rollback should still leave a visible placement error");
    assert.equal(placementPlugin.settings.pendingSyncOperations.length, 0, "compensated placement failures should leave no retry item");

    statuses.length = 0;
    syncManager.isSyncing = true;
    await syncManager.syncFromDidaList();
    assert.deepEqual(statuses, [], "a skipped overlapping sync should not overwrite the active status");

    const lifecyclePlugin = {
        settings: { accessToken: "token", tasks: [], pendingSyncOperations: [], reverseCompletionMeta: {}, syncConsistencyMeta: {} },
        updateStatusBar() { },
        refreshTaskView() { },
        isReverseUpdating: false
    };
    const lifecycleManager = new SyncManager(withTestTranslator(lifecyclePlugin, "zh") as any);
    let releaseFirstUpload: (() => void) | null = null;
    const firstUploadGate = new Promise<void>(resolve => { releaseFirstUpload = resolve; });
    let uploadRuns = 0;
    let downloadRuns = 0;
    lifecycleManager.syncNewTasksToDidaList = async () => {
        uploadRuns++;
        if (uploadRuns === 1) await firstUploadGate;
        return { outcome: "success", uploaded: 1, downloaded: 0, failedScopes: [], failedOperations: [], cleanupPerformed: false };
    };
    lifecycleManager.syncFromDidaList = async () => {
        downloadRuns++;
        return { outcome: "success", uploaded: 0, downloaded: 1, failedScopes: [], failedOperations: [], cleanupPerformed: true };
    };
    const firstRun = lifecycleManager.runBidirectionalSync();
    await Promise.resolve();
    const queuedRun = lifecycleManager.runBidirectionalSync();
    assert.equal(lifecycleManager.getSyncState().queued, true, "an overlapping trigger should request one trailing run");
    releaseFirstUpload?.();
    const [firstResult, queuedResult] = await Promise.all([firstRun, queuedRun]);
    assert.equal(uploadRuns, 2, "overlapping triggers should be coalesced into one trailing upload pass");
    assert.equal(downloadRuns, 2, "the trailing pass should also pull remote changes");
    assert.equal(firstResult.uploaded, 2);
    assert.equal(queuedResult.downloaded, 2);
    assert.equal(lifecycleManager.getSyncState().isRunning, false, "the lifecycle must leave the running state");

    let verifyCalls = 0;
    const deletedTask = { id: "local-deleted", didaId: "remote-deleted", projectId: "p1", status: 0 };
    const deletionPlugin = {
        settings: { accessToken: "token", tasks: [deletedTask], pendingSyncOperations: [], reverseCompletionMeta: {}, syncConsistencyMeta: {} },
        apiClient: {
            buildApiUrl,
            async makeAuthenticatedRequest() {
                verifyCalls++;
                return { ok: false, status: 404 };
            }
        },
        updateStatusBar() { },
        refreshTaskView() { },
        async saveSettings() { },
        isReverseUpdating: false
    };
    const deletionManager = new SyncManager(withTestTranslator(deletionPlugin, "zh") as any);
    const deleted = await deletionManager._decideReverseCompletion(deletedTask, {
        verifyBudget: { value: 20 },
        decisionCache: new Map()
    });
    assert.equal(deleted, true, "a missing task should be verified during the first complete snapshot");
    assert.equal(deletedTask.remoteDeleted, true, "a verified 404 should be classified as a remote deletion");
    assert.equal(verifyCalls, 1);

    const remotelyCompletedTask: DidaTask = {
        id: "local-completed",
        didaId: "remote-completed",
        projectId: "p1",
        status: 0,
        title: "Completed history",
        content: "",
        updatedAt: new Date().toISOString()
    };
    let completedVerificationCalls = 0;
    let savedStatus = 0;
    const completedPlugin = {
        settings: { accessToken: "token", tasks: [remotelyCompletedTask], pendingSyncOperations: [], reverseCompletionMeta: {}, syncConsistencyMeta: {} },
        apiClient: {
            async getCompletedTasks() {
                completedVerificationCalls++;
                return [{
                    id: "remote-completed", completedTime: "2026-08-29T12:00:00+0800",
                    items: [{ id: "item", title: "Finished checklist", status: 1 }]
                }];
            }
        },
        isNoteSyncTaskLike() { return false; },
        updateStatusBar() { },
        refreshTaskView() { },
        async saveSettings() { savedStatus = remotelyCompletedTask.status; },
        isReverseUpdating: false
    };
    const completedManager = new SyncManager(withTestTranslator(completedPlugin, "zh") as any);
    const { completionChanges } = await completedManager.markExtraTasksAsCompleted([]);
    assert.equal(remotelyCompletedTask.status, 2, "completed history should win over deletion classification");
    assert.equal(remotelyCompletedTask.remoteDeleted, false);
    assert.equal(savedStatus, 2);
    assert.deepEqual(completionChanges[0].task.items, [{ id: "item", title: "Finished checklist", status: 1 }]);
    assert.ok(completedVerificationCalls > 0);

    console.log("repeat task cloud authority regression test passed");
}

run()
    .finally(() => {
        (Module as any)._load = originalLoad;
    })
    .catch((error) => {
        console.error(error);
        process.exitCode = 1;
    });
