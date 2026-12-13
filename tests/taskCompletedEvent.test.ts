import assert from "node:assert/strict";
import { buildCompletedTaskNode } from "../src/eventOut";

const tasks: any[] = [
    {
        id: "root",
        didaId: "root",
        title: "根任务",
        desc: "任务介绍",
        status: 2,
        items: [
            { id: "i1", title: "检查项 1", status: 1 },
            { id: "i2", title: "检查项 2", status: 0 }
        ]
    },
    { id: "s1", didaId: "s1", title: "子任务 1", desc: "子介绍", status: 2, parentId: "root" },
    { id: "s2", didaId: "s2", title: "子任务 2", status: 0, parentId: "root" },
    { id: "s1a", didaId: "s1a", title: "孙任务", status: 2, parentId: "s1" },
    { id: "unrelated", didaId: "unrelated", title: "别的任务", status: 0, parentId: "other" }
];

assert.deepEqual(buildCompletedTaskNode(tasks[0], tasks), {
    title: "根任务",
    desc: "任务介绍",
    completed: true,
    children: [
        { title: "检查项 1", completed: true },
        { title: "检查项 2", completed: false },
        {
            title: "子任务 1",
            desc: "子介绍",
            completed: true,
            children: [{ title: "孙任务", completed: true }]
        },
        { title: "子任务 2", completed: false }
    ]
}, "items come first, then sub-tasks, recursively");

// A task with no descendants has no children field.
assert.deepEqual(buildCompletedTaskNode({ id: "x", didaId: "x", title: "T", status: 2 } as any, []), {
    title: "T",
    completed: true
});

// Cyclic parent links must not recurse forever.
const cyclic: any[] = [
    { id: "a", didaId: "a", title: "A", status: 2, parentId: "b" },
    { id: "b", didaId: "b", title: "B", status: 2, parentId: "a" }
];
const cycleNode = buildCompletedTaskNode(cyclic[0], cyclic, 0, new Set(["a"]));
assert.equal(cycleNode.title, "A");
assert.equal(cycleNode.children?.[0]?.title, "B");
assert.equal(cycleNode.children?.[0]?.children, undefined);

// An item with a completed flag but no status is treated as incomplete.
assert.deepEqual(
    buildCompletedTaskNode({ id: "y", didaId: "y", title: "Y", status: 0, completed: true, desc: "  d  " } as any, []),
    { title: "Y", desc: "d", completed: true }
);

console.log("task completed event tests passed");
