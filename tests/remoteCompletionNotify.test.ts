import assert from "node:assert/strict";
import { reconcileMissingRemoteTasks } from "../src/sync/RemoteTaskReconciler";

function baseOptions(tasks: any[], fetchCompletedTasks: (q: any) => Promise<any[]>) {
    return {
        localTasks: tasks,
        activeRemoteTasks: [] as any[],
        hasPendingOperation: () => false,
        isNoteTask: () => false,
        getMeta: () => ({ missingStreak: 0, lastSeenAt: null, lastMissingAt: null }),
        verifyTask: async () => ({ kind: "uncertain" } as any),
        verifyBudget: { value: 0 },
        fetchCompletedTasks
    };
}

async function main() {
    // A missing task reported complete with a timestamp → callback with that time.
    {
        const tasks: any[] = [{ id: "t1", didaId: "t1", title: "A", status: 0, projectId: "inbox" }];
        const seen: Array<{ id: string; time: string | null }> = [];
        const count = await reconcileMissingRemoteTasks({
            ...baseOptions(tasks, async () => [{ id: "t1", completedTime: "2026-12-21T10:00:00+0800" }]),
            onRemoteCompleted: (task, completedTime) => seen.push({ id: task.didaId as string, time: completedTime })
        } as any);
        assert.equal(count, 1);
        assert.deepEqual(seen, [{ id: "t1", time: "2026-12-21T10:00:00+0800" }]);
    }

    // Complete but without a timestamp → callback with null (unknown time).
    {
        const tasks: any[] = [{ id: "t2", didaId: "t2", title: "B", status: 0, projectId: "inbox" }];
        const seen: Array<string | null> = [];
        await reconcileMissingRemoteTasks({
            ...baseOptions(tasks, async () => [{ id: "t2" }]),
            onRemoteCompleted: (_task, completedTime) => seen.push(completedTime)
        } as any);
        assert.deepEqual(seen, [null]);
    }

    console.log("remote completion notify tests passed");
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
