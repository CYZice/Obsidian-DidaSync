import { DidaTask } from "./types";

/** Event names consumed by To-Do to Done Mover (Indent). */
export const DIDASYNC_TASK_COMPLETED_EVENT = "dida-sync:task-completed";
export const DIDASYNC_TASK_UNCOMPLETED_EVENT = "dida-sync:task-uncompleted";

/** A completed task tree, mirroring the external integration contract. */
export interface CompletedTaskNode {
    title: string;
    desc?: string;
    completed: boolean;
    children?: CompletedTaskNode[];
}

export interface DidaTaskCompletedEvent {
    version: 1;
    origin: "local" | "remote";
    didaId: string;
    completedTime?: string;
    completionTimeKnown: boolean;
    task: CompletedTaskNode;
}

export interface DidaTaskUncompletedEvent {
    version: 1;
    didaId: string;
}

const MAX_DEPTH = 8;

export function didaTaskKey(task: DidaTask): string {
    return task.didaId || task.id || "";
}

function parentKeysOf(task: DidaTask): string[] {
    return [task.didaId, task.id].filter((key): key is string => typeof key === "string" && key.length > 0);
}

/**
 * Builds the completed-task tree for a broadcast: checklist items first, then
 * sub-tasks linked by parentId (recursively). Cyclic links are cut off.
 */
export function buildCompletedTaskNode(
    task: DidaTask,
    allTasks: DidaTask[],
    depth: number = 0,
    path: Set<string> = new Set()
): CompletedTaskNode {
    const node: CompletedTaskNode = {
        title: task.title || "",
        completed: task.status === 2 || task.completed === true
    };
    const desc = typeof task.desc === "string" ? task.desc.trim() : "";
    if (desc) node.desc = desc;
    if (depth >= MAX_DEPTH) return node;

    const children: CompletedTaskNode[] = [];

    for (const item of task.items || []) {
        if (!item || !item.title) continue;
        children.push({ title: item.title, completed: item.status === 1 });
    }

    const keys = new Set(parentKeysOf(task));
    for (const candidate of allTasks) {
        if (!candidate || !candidate.parentId || !keys.has(candidate.parentId)) continue;
        const candidateKey = didaTaskKey(candidate);
        if (candidateKey && path.has(candidateKey)) continue;
        const nextPath = new Set(path);
        if (candidateKey) nextPath.add(candidateKey);
        children.push(buildCompletedTaskNode(candidate, allTasks, depth + 1, nextPath));
    }

    if (children.length > 0) node.children = children;
    return node;
}
