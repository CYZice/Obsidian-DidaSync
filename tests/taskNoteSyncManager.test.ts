import assert from "node:assert/strict";
import Module from "node:module";
import { MessageKey, MessageParams, translate } from "../src/i18n";

const notices: string[] = [];
const originalLoad = (Module as any)._load;
class MockTFile {
    path: string;
    basename: string;
    extension: string;
    constructor(path = "Daily.md") {
        this.path = path;
        this.basename = path.replace(/\.md$/, "");
        this.extension = "md";
    }
}
const obsidianMock = {
    Notice: class Notice {
        constructor(message?: string) { if (message) notices.push(message); }
    },
    TFile: MockTFile,
    normalizePath: (value: string) => value.replace(/\/+/g, "/")
};
(Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === "obsidian") {
        return obsidianMock;
    }
    if (request === "../main" || request.endsWith("/main")) {
        return class DidaSyncPlugin { };
    }
    return originalLoad.call(this, request, parent, isMain);
};

async function run() {
    const { TaskNoteSyncManager } = require("../src/managers/TaskNoteSyncManager");
    const { TFile } = require("obsidian");
    const file = new TFile("DidaSync/2026-06-24.md");
    const vaultData = new Map<string, string>([[file.path, "# Day\n"]]);
    const abstractFiles = new Map<string, any>([[file.path, file]]);
    const createdFolders: string[] = [];
    const app = {
        vault: {
            getAbstractFileByPath: (path: string) => abstractFiles.get(path) || null,
            createFolder: async (path: string) => {
                createdFolders.push(path);
                abstractFiles.set(path, { path, children: [] });
            },
            create: async (path: string, content: string) => {
                const created = new TFile(path);
                vaultData.set(path, content);
                abstractFiles.set(path, created);
                return created;
            },
            read: async (target: any) => vaultData.get(target.path) || "",
            cachedRead: async (target: any) => vaultData.get(target.path) || "",
            modify: async (target: any, content: string) => vaultData.set(target.path, content),
            process: async (target: any, cb: (data: string) => string) => {
                vaultData.set(target.path, cb(vaultData.get(target.path) || ""));
            }
        },
        metadataCache: { getFileCache: () => ({ frontmatter: {} }) },
        workspace: { getActiveFile: () => file, getLeaf: () => ({ openFile: async () => { } }) }
    };
    const plugin = {
        t(key: MessageKey, params?: MessageParams) { return translate("zh", key, params); },
        settings: {
            accessToken: "",
            tasks: [
                { id: "1", didaId: "r1", title: "Alpha", status: 0, projectId: "inbox", projectName: "收集箱", dueDate: "2026-06-24T00:00:00+0800", isAllDay: true },
                { id: "2", didaId: "r2", title: "Beta", status: 0, projectId: "p1", projectName: "项目甲", dueDate: "2026-06-25T09:00:00+0800", startDate: "2026-06-25T08:00:00+0800", isAllDay: false },
                { id: "3", didaId: "r3", title: "Gamma", status: 0, projectId: "p2", projectName: "项目乙", dueDate: "2026-06-26T00:00:00+0800", isAllDay: true }
            ],
            taskNoteSyncUseRemoteQuery: false,
            taskNoteSyncTargetBlockHeader: "> [!todo]",
            taskNoteSyncFolder: "DidaSync",
            taskNoteSyncWeekStart: "monday",
            taskNoteSyncPathPatterns: { day: "", week: "", month: "", year: "" }
        },
        resolveTaskProjectInfo(task: any) { return { id: task.projectId, name: task.projectName }; },
        getProjectFilterKeyAliases(id: string, name: string) { return [`id:${id}`, `name:${name}`]; },
        formatDidaDateTime(date: Date) { return date.toISOString(); },
        normalizeRemoteTask(task: any) { return task; },
        apiClient: { filterTasks: async (_filters: any): Promise<any[]> => [] }
    };
    const manager = new TaskNoteSyncManager(app as any, plugin as any);

    const delayed = new TFile("Delayed.md");
    abstractFiles.set(delayed.path, delayed);
    vaultData.set(delayed.path, [
        "# Inserted after the task was queued",
        "> [!todo] Other",
        '> <!-- didasync:config {"range":"all"} -->',
        "",
        "> [!todo] Original",
        '> <!-- didasync:config {"range":"all","blockId":"origin"} -->',
        "> <!-- didasync:start -->",
        "> <!-- didasync:generated remote123 -->",
        "> - [ ] Delayed [🔗Dida](obsidian://dida-task?didaId=remote123)",
        "> <!-- didasync:end -->",
        ""
    ].join("\n"));
    const queued: any = { id: "local", title: "Delayed", status: 0, pendingTodoBlock: { path: "Previous.md", blockId: "origin" } };
    const host = plugin as any;
    host.saveSettings = async () => {};
    host.settings.tasks.push(queued);
    manager.movePendingBlockTargets("Previous.md", delayed.path);
    await manager.finishTaskBlockLink(queued);
    assert.equal(queued.pendingTodoBlock.path, delayed.path, "offline task retains the renamed destination");
    // Recreate the manager as Obsidian would on restart.
    const afterRestart = new TaskNoteSyncManager(app as any, host);
    queued.didaId = "remote123";
    const retry = { ...queued, pendingTodoBlock: { ...queued.pendingTodoBlock } };
    await afterRestart.finishTaskBlockLink(queued);
    const linked = vaultData.get(delayed.path)!;
    assert.equal(queued.pendingTodoBlock, undefined);
    assert.equal(linked.match(/didaId=remote123/g)?.length, 1);
    assert.ok(linked.indexOf("didaId=remote123") > linked.indexOf("<!-- didasync:end -->"), "already-generated row becomes a pinned reference");
    await afterRestart.finishTaskBlockLink(retry);
    assert.equal(vaultData.get(delayed.path), linked, "retry after writing the file is idempotent");

    const missing = { ...queued, pendingTodoBlock: { path: delayed.path, blockId: "removed" } };
    await afterRestart.finishTaskBlockLink(missing);
    assert.equal(missing.pendingTodoBlock, undefined);
    assert.equal(vaultData.get(delayed.path), linked, "missing original block never falls back to another block");
    host.settings.tasks.pop();

    const mobileFile = await manager.ensureMarkdownFile("Mobile/Nested.md", "# Mobile\n");
    assert.equal(mobileFile.path, "Mobile/Nested.md");
    assert.deepEqual(createdFolders, ["Mobile"]);

    assert.deepEqual(manager.createRange("week", "2026-06-24"), { type: "week", startDate: "2026-06-22", endDate: "2026-06-28" });
    assert.deepEqual(manager.createRange("custom", "2026-06-26", "2026-06-24"), { type: "custom", startDate: "2026-06-24", endDate: "2026-06-26" });

    const selected = await manager.getTasksForRange(
        { type: "custom", startDate: "2026-06-24", endDate: "2026-06-26" },
        ["id:p1"],
        "custom"
    );
    assert.deepEqual(selected.map((task: any) => task.title), ["Beta"]);

    await manager.smartAppendTasksToHeader(
        file,
        "> [!todo]",
        selected,
        { type: "custom", startDate: "2026-06-24", endDate: "2026-06-26" },
        true
    );
    const written = vaultData.get(file.path) || "";
    assert.match(written, /> \[!todo\]/);
    assert.match(written, /> ### 2026-06-25/);
    assert.match(written, /> - \[ \] Beta/);

    await manager.saveDidaBlockConfigInFile(file, {
        header: "> [!didasync]",
        config: { range: "2026-06-24~2026-06-25", projects: ["id:p1"] }
    });
    const analysis = await manager.analyzeDidaBlocksInFile(file);
    assert.equal(analysis?.totalBlocks, 1);
    assert.equal(analysis?.validBlocks, 1);
    assert.equal(analysis?.items[0].projectsText, "id:p1");

    await manager.syncDidaBlocksInFile(file);
    const syncedBlock = vaultData.get(file.path) || "";
    assert.match(syncedBlock, /<!-- didasync:start -->/);
    assert.match(syncedBlock, /Beta/);

    const manual = "> - [ ] Pinned [Dida](obsidian://dida-task?didaId=r2)";
    const legacy = '> [!todo] {"range":"2026-06-26"}';
    assert.equal(manager.hasTodoBlocks(legacy), true);
    assert.equal(manager.hasTodoBlocks('> [!didasync] {"range":"today"}'), true);
    assert.equal(manager.hasTodoBlocks("> [!todo] Personal"), false);
    assert.equal(manager.hasTodoBlocks(["```md", legacy, "```"].join("\n")), false);
    vaultData.set(file.path, [
        "# Review", "", "> [!todo] Notes", '> <!-- didasync:config {"range":"2026-06-25"} -->',
        "> <!-- didasync:start -->", "> <!-- didasync:generated r2 -->",
        "> - [ ] Beta [Dida](obsidian://dida-task?didaId=r2)",
        "> - [ ] Local", "> My comment", "> <!-- didasync:end -->", manual, "", legacy, ""
    ].join("\r\n"));
    await manager.syncDidaBlocksInFile(file, undefined, true);
    const refreshed = vaultData.get(file.path)!;
    assert.equal(refreshed.match(/didaId=r2/g)?.length, 1);
    assert.ok(refreshed.includes("> - [ ] Local\r\n> My comment\r\n" + manual));
    assert.ok(refreshed.endsWith(legacy + "\r\n"));
    assert.ok(!refreshed.includes("Gamma"));
    await manager.syncDidaBlocksInFile(file, undefined, true);
    assert.equal(vaultData.get(file.path), refreshed);
    await manager.syncDidaBlocksInFile(file, refreshed.split("\r\n").indexOf(legacy));
    assert.ok(vaultData.get(file.path)!.includes("Gamma"));
    assert.ok(vaultData.get(file.path)!.includes(legacy));
    await manager.saveDidaBlockConfigInFile(file, {
        blockIndex: 1, header: "> [!todo] Migrated",
        config: { range: "2026-06-24", projects: [] }
    });
    const migrated = vaultData.get(file.path)!;
    assert.ok(migrated.includes("> [!todo] Migrated\r\n> <!-- didasync:config"));
    assert.ok(migrated.includes("Alpha") && !migrated.includes("Gamma"));
    assert.ok(migrated.includes(manual));
    assert.equal(manager.parseExistingTaskBlock(migrated.split("\r\n"), "> [!todo]").hasHeader, false);

    let remoteFilters: any = null;
    plugin.settings.accessToken = "token";
    plugin.settings.taskNoteSyncUseRemoteQuery = true;
    plugin.apiClient.filterTasks = async (filters: any) => {
        remoteFilters = filters;
        return [{ id: "r-completed", didaId: "r-completed", title: "Remote completed", status: 2, projectId: "p1", projectName: "项目甲", dueDate: "2026-06-25T10:00:00+0800" }];
    };
    const remoteSelected = await manager.getTasksForRange(
        { type: "day", startDate: "2026-06-25", endDate: "2026-06-25" }
    );
    assert.deepEqual(remoteFilters.status, [0, 2]);
    assert.deepEqual(remoteSelected.map((task: any) => task.title), ["Beta", "Remote completed"]);
    vaultData.set(file.path, '> [!didasync] {"range":"2026-06-25"}');
    await manager.syncDidaBlocksInFile(file);
    assert.equal((plugin.settings as any).completedTasks[0].didaId, "r-completed");

    vaultData.set(file.path, "Intro\n\nAfter");
    await manager.saveDidaBlockConfigInFile(file, {
        insertLine: 1, header: "> [!todo] Report",
        config: { range: "2026-06-25", projects: [], includeCompleted: false }
    });
    const report = vaultData.get(file.path)!;
    assert.ok(report.startsWith("Intro\n\n> [!todo] Report"));
    assert.ok(report.endsWith("\n\nAfter"));
    assert.deepEqual(remoteFilters.status, [0]);
    assert.ok(!report.includes("Beta") && !report.includes("Remote completed"));
    plugin.apiClient.filterTasks = async () => {
        vaultData.set(file.path, report + "\nImportant edit");
        return [{ id: "r2", title: "Changed", status: 0, dueDate: "2026-06-25T09:00:00+0800" }];
    };
    await manager.syncDidaBlocksInFile(file);
    assert.equal(vaultData.get(file.path), report + "\nImportant edit");
    plugin.apiClient.filterTasks = async () => { throw new Error("offline"); };
    await manager.syncDidaBlocksInFile(file);
    assert.equal(vaultData.get(file.path), report + "\nImportant edit");
    assert.ok(notices[notices.length - 1]?.includes("offline"));

    const open = { id: "open", title: "Review [A]", tags: ["Study"], status: 0, projectId: "p1" };
    plugin.apiClient.filterTasks = async filters => {
        remoteFilters = filters;
        return [open, { ...open, id: "other", projectId: "p2" }, { ...open, id: "wrong", tags: ["Else"] },
            { ...open, id: "title", title: "Review A" }, { ...open, id: "done", status: 2 }];
    };
    vaultData.set(file.path, "");
    await manager.saveDidaBlockConfigInFile(file, {
        insertLine: 0, header: "> [!todo] Project",
        config: { range: "all", projects: ["id:p1"], tags: ["work", "study"], titleContains: "[a]" }
    });
    assert.deepEqual(remoteFilters, { projectIds: ["p1"], status: [0] });
    const project = vaultData.get(file.path)!;
    assert.ok(project.includes("didasync:generated open -->"));
    assert.ok(!project.includes("📅") && !project.includes("⚪"));
    plugin.apiClient.filterTasks = async () => Array(200).fill(open);
    await manager.syncDidaBlocksInFile(file);
    assert.equal(vaultData.get(file.path), project);
    plugin.settings.accessToken = "";
    await manager.syncDidaBlocksInFile(file);
    assert.equal(vaultData.get(file.path), project);
    assert.ok(notices.at(-1)?.includes(plugin.t("error.oauthRequired")));
    plugin.settings.accessToken = "token";
    const second = project.replace("id:p1", "id:p2").replace(/open/g, "other");
    vaultData.set(file.path, project + "\n\n" + second);
    plugin.apiClient.filterTasks = async filters => {
        if (filters.projectIds[0] === "p2") throw new Error("offline");
        return [{ ...open, title: "Updated [A]" }];
    };
    await manager.syncDidaBlocksInFile(file);
    const partial = vaultData.get(file.path)!;
    assert.ok(partial.includes("Updated [A]"));
    assert.ok(partial.endsWith(second));
    assert.ok(notices[notices.length - 1]?.includes("第 2 个待办块：offline"));
    const onOpen = new TaskNoteSyncManager(app as any, plugin as any);
    let queries = 0;
    plugin.apiClient.filterTasks = async () => { queries++; return [open]; };
    vaultData.set(file.path, project);
    Object.assign(plugin.settings, { autoSync: false, syncInterval: 5 });
    await onOpen.refreshActiveBlocks(true);
    assert.equal(queries, 0);
    Object.assign(plugin.settings, { autoSync: true });
    await Promise.all([onOpen.refreshActiveBlocks(true), onOpen.refreshActiveBlocks(true)]);
    await onOpen.refreshActiveBlocks(true);
    assert.equal(queries, 1);
    await onOpen.refreshActiveBlocks();
    assert.equal(queries, 2);
    console.log("TaskNoteSyncManager tests passed");
}

run()
    .finally(() => {
        (Module as any)._load = originalLoad;
    })
    .catch((error) => {
        console.error(error);
        process.exitCode = 1;
    });
