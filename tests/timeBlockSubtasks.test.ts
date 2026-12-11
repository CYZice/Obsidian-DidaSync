import assert from "node:assert/strict";
import Module from "node:module";

const originalLoad = (Module as any)._load;
class BaseView {
    containerEl: any;
    constructor() {
        this.containerEl = { children: [{}, {}] };
    }
}

const obsidianMock = {
    App: BaseView,
    ItemView: BaseView,
    WorkspaceLeaf: BaseView,
    Notice: class { },
    setIcon: () => { }
};

(Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === "obsidian") return obsidianMock;
    return originalLoad.call(this, request, parent, isMain);
};

function buildPlugin(tasks: any[]) {
    return {
        settings: {
            tasks,
            completedTasks: [],
            timeBlockStartHour: 0,
            pomodoroSettings: {},
            childTaskCollapsedStates: {}
        },
        resolveTaskProjectInfo(task: any) {
            return {
                id: task.projectId || "inbox",
                name: task.projectName || "收集箱",
                isArchived: false,
                isLocalOnly: false
            };
        },
        isNoteSyncTaskLike(task: any) {
            return !!task && task.kind === "NOTE";
        },
        isTaskListItem(task: any) {
            return !this.isNoteSyncTaskLike(task);
        },
        isProjectVisible() {
            return true;
        },
        buildDefaultCompletedTaskQuery() {
            return {};
        }
    };
}

async function run() {
    try {
        const { TaskView } = require("../src/views/TaskView");
        const { taskBelongsToTimeGridDate } = require("../src/timeGrid");

        const parent = {
            id: "parent-local",
            didaId: "parent-dida",
            title: "父任务",
            status: 0,
            projectId: "p1",
            projectName: "项目",
            dueDate: "2026-12-11T00:00:00.000+08:00",
            startDate: "2026-12-11T00:00:00.000+08:00",
            isAllDay: true
        };
        const child = {
            id: "child-local",
            didaId: "child-dida",
            title: "子任务",
            status: 0,
            parentId: "parent-dida",
            projectId: "p1",
            projectName: "项目",
            dueDate: "2026-12-11T00:00:00.000+08:00",
            startDate: "2026-12-11T00:00:00.000+08:00",
            isAllDay: true
        };
        const orphanChild = {
            id: "orphan-local",
            didaId: "orphan-dida",
            title: "父任务不在当天的子任务",
            status: 0,
            parentId: "missing-parent",
            projectId: "p1",
            projectName: "项目",
            dueDate: "2026-12-11T00:00:00.000+08:00",
            startDate: "2026-12-11T00:00:00.000+08:00",
            isAllDay: true
        };
        const nextDay = {
            id: "next-local",
            didaId: "next-dida",
            title: "明天的任务",
            status: 0,
            projectId: "p1",
            projectName: "项目",
            dueDate: "2026-12-12T00:00:00.000+08:00",
            startDate: "2026-12-12T00:00:00.000+08:00",
            isAllDay: true
        };

        const otherTopLevel = {
            id: "other-local",
            didaId: "other-dida",
            title: "同级任务",
            status: 0,
            projectId: "p1",
            projectName: "项目",
            dueDate: "2026-12-11T00:00:00.000+08:00",
            startDate: "2026-12-11T00:00:00.000+08:00",
            isAllDay: true
        };

        // 子任务在数组里排在父任务之前，且中间夹着无关任务，用来验证分组顺序
        const plugin = buildPlugin([child, otherTopLevel, parent, orphanChild, nextDay]);
        const view = new TaskView({} as any, plugin as any);
        const day = new Date("2026-12-11T00:00:00.000+08:00");

        // 子任务不再被时间网格上下文直接排除
        assert.equal(taskBelongsToTimeGridDate(child, day, 0), true, "子任务归属当天网格");
        assert.equal(taskBelongsToTimeGridDate(nextDay, day, 0), false, "其他日期任务不归属当天网格");

        // 默认折叠：只显示父任务，同时父任务不在当天的子任务仍然独立显示
        const collapsedTasks = view.getTasksForTimeBlockDate(day);
        assert.deepEqual(collapsedTasks.map((task: any) => task.id), ["other-local", "parent-local", "orphan-local"]);

        // 展开后子任务紧跟在父任务之后，而不是按数组原顺序散落在其他任务之间
        plugin.settings.childTaskCollapsedStates = { "parent-dida": false };
        const expandedTasks = view.getTasksForTimeBlockDate(day);
        assert.deepEqual(expandedTasks.map((task: any) => task.id), ["other-local", "parent-local", "child-local", "orphan-local"]);

        // 显式折叠仍然隐藏
        plugin.settings.childTaskCollapsedStates = { "parent-dida": true };
        const reCollapsedTasks = view.getTasksForTimeBlockDate(day);
        assert.deepEqual(reCollapsedTasks.map((task: any) => task.id), ["other-local", "parent-local", "orphan-local"]);

        console.log("Time block subtask tests passed");
    } finally {
        (Module as any)._load = originalLoad;
    }
}

run().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
