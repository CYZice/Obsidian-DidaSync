import assert from "node:assert/strict";
import Module from "node:module";

const originalLoad = (Module as any)._load;
const notices: string[] = [];

(Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === "obsidian") {
        return {
            App: class App { },
            ItemView: class ItemView { },
            MarkdownView: class MarkdownView { },
            Menu: class Menu { },
            Modal: class Modal { },
            Notice: class Notice {
                constructor(message: string) {
                    notices.push(message);
                }
            },
            Platform: { isMobile: false },
            Plugin: class Plugin { },
            PluginSettingTab: class PluginSettingTab { },
            Setting: class Setting { },
            TFile: class TFile { },
            WorkspaceLeaf: class WorkspaceLeaf { },
            getIconIds: () => [],
            getLanguage: () => "en",
            normalizePath: (path: string) => path,
            setIcon: () => { },
            requestUrl: async () => ({ status: 200, json: async () => ({}) })
        };
    }
    if (request === "electron") return {};
    return originalLoad.call(this, request, parent, isMain);
};

type PluginOptions = {
    parentDidaId?: string | null;
    hasParent?: boolean;
    parentProjectId?: string;
    parentProjectName?: string;
    childProjectName?: string;
    responseParentId?: string | null;
    enableIndentedSubtasks?: boolean;
};

function makePlugin(options: PluginOptions = {}) {
    const DidaSyncPlugin = require("../src/main").default;
    const { NativeTaskSyncManager } = require("../src/managers/NativeTaskSyncManager");
    const plugin = new DidaSyncPlugin();
    const requests: any[] = [];
    let updatedLine = "";
    const hasParent = options.hasParent !== false;
    const parentDidaId = options.parentDidaId || null;
    const parentProjectId = options.parentProjectId || "p1";
    const parentProjectName = options.parentProjectName || "Project One";
    const taskLine = hasParent
        ? `  - [ ] Child${options.childProjectName ? ` ^[${options.childProjectName}]` : ""}`
        : "- [ ] Root";
    const content = hasParent
        ? [
            parentDidaId
                ? `- [ ] Parent [🔗Dida](obsidian://dida-task?didaId=${parentDidaId})`
                : "- [ ] Parent",
            taskLine
        ].join("\n")
        : taskLine;

    plugin.settings = {
        accessToken: "token",
        tasks: parentDidaId
            ? [{
                id: "local-parent",
                didaId: parentDidaId,
                title: "Parent",
                projectId: parentProjectId,
                projectName: parentProjectName,
                status: 0
            }]
            : [],
        projects: [],
        projectCatalog: [
            { id: "p1", name: "Project One", isArchived: false, isLocalOnly: false },
            { id: "p2", name: "Project Two", isArchived: false, isLocalOnly: false }
        ],
        projectIcons: {},
        enableIndentedSubtasks: options.enableIndentedSubtasks === true
    };
    plugin.app = {
        workspace: {
            getActiveFile: () => ({ path: "Plan.md" })
        }
    };
    (globalThis as any).navigator = { onLine: true };
    (globalThis as any).window = { addEventListener() { } };
    plugin.nativeTaskSyncManager = new NativeTaskSyncManager(plugin);
    plugin.apiClient = {
        buildApiUrl: (path: string) => path,
        makeAuthenticatedRequest: async (_url: string, requestOptions: any) => {
            const body = JSON.parse(requestOptions.body);
            requests.push(body);
            return {
                ok: true,
                json: async () => {
                    const response: any = {
                        id: "child123",
                        projectId: body.projectId || "inbox"
                    };
                    response.parentId = options.responseParentId !== undefined
                        ? options.responseParentId
                        : body.parentId || null;
                    return response;
                }
            };
        }
    };
    plugin.saveSettings = async () => { };
    plugin.refreshTaskView = () => { };
    plugin.t = (key: string) => key;

    const editor = {
        getValue: () => content,
        setLine: (_lineNumber: number, line: string) => {
            updatedLine = line;
        }
    };

    return {
        plugin,
        editor,
        requests,
        taskLine,
        cursor: { line: hasParent ? 1 : 0, ch: 0 },
        getUpdatedLine: () => updatedLine
    };
}

async function run() {
    try {
        {
            const { plugin, editor, requests, taskLine, cursor, getUpdatedLine } = makePlugin({ parentDidaId: "parent123", enableIndentedSubtasks: true });
            await plugin.syncTaskToDidaList(editor, cursor, taskLine);

            assert.equal(requests.length, 1);
            assert.equal(requests[0].parentId, "parent123");
            assert.equal(requests[0].projectId, "p1");
            const child = plugin.settings.tasks.find((task: any) => task.didaId === "child123");
            assert.equal(child.parentId, "parent123");
            assert.equal(child.projectId, "p1");
            assert.equal(child.projectName, "Project One");
            assert.match(getUpdatedLine(), /didaId=child123/);
        }

        {
            const { plugin, editor, requests, taskLine, cursor } = makePlugin({ parentDidaId: "parent123" });
            await plugin.syncTaskToDidaList(editor, cursor, taskLine);

            assert.equal(requests.length, 1);
            assert.equal("parentId" in requests[0], false);
            assert.equal(plugin.settings.tasks[1].parentId, null);
        }

        {
            notices.length = 0;
            const { plugin, editor, requests, taskLine, cursor } = makePlugin({ enableIndentedSubtasks: true });
            await plugin.syncTaskToDidaList(editor, cursor, taskLine);

            assert.equal(requests.length, 0);
            assert.deepEqual(notices, ["error.parentNotSynced"]);
            assert.equal(plugin.settings.tasks.length, 0);
        }

        {
            const { plugin, editor, requests, taskLine, cursor } = makePlugin({ hasParent: false });
            await plugin.syncTaskToDidaList(editor, cursor, taskLine);

            assert.equal(requests.length, 1);
            assert.equal("parentId" in requests[0], false);
            assert.equal(plugin.settings.tasks[0].parentId, null);
        }

        {
            const { plugin, editor, taskLine, cursor } = makePlugin({
                parentDidaId: "parent123",
                enableIndentedSubtasks: true,
                responseParentId: null
            });
            await plugin.syncTaskToDidaList(editor, cursor, taskLine);

            const child = plugin.settings.tasks.find((task: any) => task.didaId === "child123");
            assert.equal(child.parentId, null);
        }

        {
            notices.length = 0;
            const { plugin, editor, requests, taskLine, cursor } = makePlugin({
                parentDidaId: "parent123",
                enableIndentedSubtasks: true,
                childProjectName: "Project Two"
            });
            await plugin.syncTaskToDidaList(editor, cursor, taskLine);

            assert.equal(requests.length, 0);
            assert.deepEqual(notices, ["error.subtaskProjectMismatch"]);
        }

        {
            const { plugin, editor, taskLine, cursor, requests } = makePlugin({ hasParent: false });
            const { cardTarget, cardTexts, replaceCardLine, transformCanvas } = require("../src/editor/CanvasTasks");
            const file = { path: "Board.canvas", extension: "canvas" };
            const target = { file, id: "a" };
            const board = {
                nodes: [
                    { id: "a", type: "text", text: taskLine, x: 0, custom: { color: "1" } },
                    { id: "b", type: "text", text: taskLine },
                    { id: "c", type: "file", file: "Plan.md", text: taskLine }
                ],
                edges: [{ id: "edge", fromNode: "a", toNode: "b" }],
                extra: true
            };
            let disk = JSON.stringify(board);
            const leaves: any[] = [];
            plugin.app.workspace.getLeavesOfType = () => leaves;
            plugin.app.vault = {
                getFiles: () => [file],
                cachedRead: async () => disk,
                process: async (_file: unknown, change: (text: string) => string) => {
                    const current = JSON.parse(disk);
                    current.nodes[0].x = 123;
                    disk = change(JSON.stringify(current));
                }
            };
            plugin.settings.enableNativeTaskSync = true;
            assert.deepEqual(cardTexts(disk), [taskLine, taskLine]);
            assert.equal(transformCanvas(disk, (text: string) => text), disk);
            assert.throws(() => transformCanvas("broken", () => "oops"));
            await plugin.syncTaskToDidaList(editor, cursor, taskLine, target);
            assert.equal(requests.length, 1);
            const saved = JSON.parse(disk);
            assert.match(saved.nodes[0].text, /didaId=child123/);
            assert.deepEqual(saved, { ...board, nodes: [{ ...board.nodes[0], x: 123, text: saved.nodes[0].text }, ...board.nodes.slice(1)] });
            plugin.nativeTaskSyncManager.remember(file, disk);
            await plugin.nativeTaskSyncManager.projectStatuses(new Map([["child123", 2]]));
            plugin.nativeTaskSyncManager.observe(file, disk);
            assert.equal(plugin.nativeTaskSyncManager.pending.size, 0, "a projected checkbox must not be uploaded again");
            assert.match(cardTexts(disk)[0], /- \[x\]/);
            await plugin.nativeTaskSyncManager.projectStatuses(new Map([["child123", 0]]));
            assert.equal(cardTexts(disk)[0], saved.nodes[0].text);

            const before = disk;
            let live = "inserted\n" + taskLine;
            const active = {
                getValue: () => live,
                setLine: (index: number, value: string) => {
                    const lines = live.split("\n");
                    lines[index] = value;
                    live = lines.join("\n");
                }
            };
            const node = { id: "a", isEditing: true, child: { editor: active }, getData: () => ({ type: "text" }), setText() { assert.fail(); } };
            const canvas = { nodes: new Map([["a", node]]), requestSave() { assert.fail(); } };
            leaves.push({ view: { file, canvas } });
            assert.deepEqual(cardTarget(plugin.app, { node, editor: active }), target);
            assert.equal(cardTarget(plugin.app, { node: { ...node }, editor: active }), undefined);
            await plugin.linkTaskToLine(active, cursor, plugin.settings.tasks[0], target, taskLine);
            assert.match(live, /^inserted\n- \[ \] Root .*didaId=child123/);
            live = taskLine + "\n" + taskLine;
            assert.equal(await replaceCardLine(plugin.app, target, taskLine, 0, "wrong"), false);
            live = "edited";
            assert.equal(await replaceCardLine(plugin.app, target, taskLine, 0, "wrong"), false);
            assert.equal(live, "edited");
            assert.equal(disk, before);
            leaves.length = 0;
            await plugin.nativeTaskSyncManager.projectTask({ didaId: "child123", title: "Revised", priority: 5 });
            assert.match(cardTexts(disk)[0], /Revised .*🔴/);
            await plugin.nativeTaskSyncManager.unlink("child123");
            assert.equal(cardTexts(disk)[0], "- [ ] Revised 🔴");
            assert.equal(cardTexts(disk)[1], taskLine);
        }

        console.log("Native Markdown subtask creation and Canvas task tests passed");
    } finally {
        (Module as any)._load = originalLoad;
    }
}

run().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
