import assert from "node:assert/strict";
import Module from "node:module";

const originalLoad = (Module as any)._load;
(Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === "../main" || request.endsWith("/main")) {
        return class DidaSyncPlugin { };
    }
    return originalLoad.call(this, request, parent, isMain);
};

async function run() {
    (globalThis as any).navigator = { onLine: true };
    (globalThis as any).window = {
        addEventListener(event: string, cb: () => void) {
            if (event === "offline") (this as any).offline = cb;
            if (event === "online") (this as any).online = cb;
        }
    };

    const { NativeTaskSyncManager } = require("../src/managers/NativeTaskSyncManager");
    const manager = new NativeTaskSyncManager({ app: {} } as any);
    const content = [
        "- [ ] Plain task 📅 2026-06-24 🔴",
        "  - [x] Timed linked [🔗Dida](obsidian://dida-task?didaId=abc123) [09:00 - 10:30] 📅 2026-06-25 🔁 every week",
        "```",
        "- [ ] ignored in code",
        "```",
        "- [ ] `ignored inline`",
        "> - [ ] Quote task [Dida](obsidian://dida-task?didaId=def456) 2026-06-26",
        "- [ ] Disconnected task 🗑️"
    ].join("\n");

    const tasks = manager.detectNativeTasks(content, "Daily.md");
    assert.equal(tasks.length, 4);
    assert.equal(tasks[0].title, "Plain task");
    assert.equal(tasks[0].priority, 5);
    assert.equal(tasks[0].taskDate, "2026-06-24");
    assert.equal(tasks[0].parentLineNumber, null);
    assert.equal(tasks[1].isCompleted, true);
    assert.equal(tasks[1].indent, "  ");
    assert.equal(tasks[1].parentLineNumber, 0);
    assert.equal(tasks[1].didaId, "abc123");
    assert.equal(tasks[1].isAllDay, false);
    assert.match(tasks[1].startDate || "", /T09:00:00/);
    assert.match(tasks[1].dueDate || "", /T10:30:00/);
    assert.equal(tasks[1].repeatFlag, "RRULE:FREQ=WEEKLY;INTERVAL=1");
    assert.equal(tasks[2].didaId, "def456");
    assert.equal(tasks[3].title, "Disconnected task");
    assert.equal(tasks[3].hasLink, false);
    assert.equal(manager.generateTaskId("A B.md", 2, "hello!"), "A_B_md_2_hello_");

    const hierarchyContent = [
        "- [ ] Root [🔗Dida](obsidian://dida-task?didaId=root123)",
        "  - [ ] Child [🔗Dida](obsidian://dida-task?didaId=child123)",
        "    - [ ] Grandchild",
        "\t- [ ] Tab sibling",
        "- [ ] Other root",
        "    - [ ] Other child"
    ].join("\n");
    const hierarchy = manager.detectNativeTasks(hierarchyContent, "Plan.md");
    assert.deepEqual(
        hierarchy.map((task: any) => task.parentLineNumber),
        [null, 0, 1, 1, null, 4]
    );
    assert.equal(manager.findParentTask(hierarchyContent, "Plan.md", 2)?.didaId, "child123");
    assert.equal(manager.findParentTask(hierarchyContent, "Plan.md", 3)?.didaId, "child123");
    assert.equal(manager.findParentTask(hierarchyContent, "Plan.md", 4), null);

    const quotedHierarchyContent = [
        "> - [ ] Quoted root [🔗Dida](obsidian://dida-task?didaId=quotedRoot123)",
        ">   - [ ] Quoted child",
        "- [ ] Outside root",
        "  - [ ] Outside child"
    ].join("\n");
    const quotedHierarchy = manager.detectNativeTasks(quotedHierarchyContent, "Quoted.md");
    assert.deepEqual(
        quotedHierarchy.map((task: any) => task.parentLineNumber),
        [null, 0, null, 2]
    );
    assert.equal(manager.findParentTask(quotedHierarchyContent, "Quoted.md", 1)?.didaId, "quotedRoot123");

    const nestedQuoteReturnContent = [
        "> - [ ] Outer root [🔗Dida](obsidian://dida-task?didaId=outerRoot123)",
        "> > - [ ] Nested root [🔗Dida](obsidian://dida-task?didaId=nestedRoot123)",
        "> >   - [ ] Nested child",
        ">   - [ ] Back to outer child"
    ].join("\n");
    const nestedQuoteReturn = manager.detectNativeTasks(nestedQuoteReturnContent, "NestedQuote.md");
    assert.deepEqual(
        nestedQuoteReturn.map((task: any) => task.parentLineNumber),
        [null, null, 1, 0]
    );
    assert.equal(manager.findParentTask(nestedQuoteReturnContent, "NestedQuote.md", 3)?.didaId, "outerRoot123");

    const textSeparatedContent = [
        "- [ ] Earlier root [🔗Dida](obsidian://dida-task?didaId=earlier123)",
        "A regular paragraph ends the first task hierarchy.",
        "  - [ ] Later independent task"
    ].join("\n");
    const textSeparated = manager.detectNativeTasks(textSeparatedContent, "Separated.md");
    assert.deepEqual(
        textSeparated.map((task: any) => task.parentLineNumber),
        [null, null]
    );
    assert.equal(manager.findParentTask(textSeparatedContent, "Separated.md", 2), null);

    const quoteSeparatedContent = [
        "> - [ ] Earlier quote task [🔗Dida](obsidian://dida-task?didaId=quotedEarlier123)",
        "A non-quoted paragraph ends the first blockquote.",
        ">   - [ ] Later independent quote task"
    ].join("\n");
    const quoteSeparated = manager.detectNativeTasks(quoteSeparatedContent, "QuoteSeparated.md");
    assert.deepEqual(
        quoteSeparated.map((task: any) => task.parentLineNumber),
        [null, null]
    );
    assert.equal(manager.findParentTask(quoteSeparatedContent, "QuoteSeparated.md", 2), null);

    const continuationTextContent = [
        "- [ ] Parent with description [🔗Dida](obsidian://dida-task?didaId=describedParent123)",
        "  This explanatory text remains part of the parent task.",
        "  - [ ] Child after description"
    ].join("\n");
    const continuationText = manager.detectNativeTasks(continuationTextContent, "Continuation.md");
    assert.deepEqual(
        continuationText.map((task: any) => task.parentLineNumber),
        [null, 0]
    );
    assert.equal(manager.findParentTask(continuationTextContent, "Continuation.md", 2)?.didaId, "describedParent123");

    const nestedCodeBlockContent = [
        "- [ ] Parent with code [🔗Dida](obsidian://dida-task?didaId=codeParent123)",
        "  ```ts",
        "  example();",
        "  ```",
        "  - [ ] Child after code block"
    ].join("\n");
    const nestedCodeBlock = manager.detectNativeTasks(nestedCodeBlockContent, "CodeBlock.md");
    assert.deepEqual(
        nestedCodeBlock.map((task: any) => task.parentLineNumber),
        [null, 0]
    );
    assert.equal(manager.findParentTask(nestedCodeBlockContent, "CodeBlock.md", 4)?.didaId, "codeParent123");

    const link = "- [ ] Draft [Dida](obsidian://dida-task?didaId=abc123) #work";
    const notes = ["Daily", "Project", "Weekly"].map(path => ({ path, extension: "md", stat: { mtime: 1 } }));
    const texts = new Map([
        [notes[0], link + "\r\n> " + link],
        [notes[1], "> " + link],
        [notes[2], ["~~~", link, "~~~", "> ```md", "> " + link, "> ```", link].join("\n")]
    ]);
    const timers = new Map<number, () => void>();
    const intents: any[] = [];
    let seq = 0;
    Object.assign(window, {
        setTimeout(fn: () => void) { timers.set(++seq, fn); return seq; },
        clearTimeout(id: number) { timers.delete(id); }
    });
    let scans = 0, reads = 0;
    Object.assign(manager.plugin, {
        t: () => "Untitled",
        settings: { enableNativeTaskSync: true },
        applyLinkedStatus: async (id: string, status: number) => { intents.push([id, status]); },
        taskNoteSyncManager: { editorFor() { return undefined; } },
    });
    Object.assign(manager.plugin.app, { vault: {
            getFiles: () => { scans++; return notes; },
            cachedRead: async (f: typeof notes[number]) => { reads++; return texts.get(f); },
            process: async (f: typeof notes[number], update: (value: string) => string) => {
                const value = update(texts.get(f)!);
                texts.set(f, value);
                return value;
            }
        }
    });
    manager.remember(notes[0], link);
    manager.observe(notes[0], texts.get(notes[0]));
    assert.equal(timers.size, 0);
    manager.observe(notes[0], texts.get(notes[0])!.replace("[ ]", "[x]"));
    for (const invoke of timers.values()) invoke();
    timers.clear();
    assert.deepEqual(intents, [["abc123", 2]]);
    const originalTexts = new Map(texts);
    assert.equal(await manager.projectStatuses(new Map([["abc123", 2]])), 4);
    assert.equal(texts.get(notes[2]), originalTexts.get(notes[2])!.slice(0, -link.length) + link.replace("[ ]", "[x]"));
    for (const file of notes) manager.observe(file, texts.get(file));
    assert.equal(timers.size, 0);
    assert.equal(await manager.projectStatuses(new Map([["abc123", 0]])), 4);
    assert.deepEqual(texts, originalTexts);
    const task = { didaId: "abc123", title: "Revised", dueDate: "2027-01-04T12:00:00", isAllDay: true, priority: 5, projectName: "Work" };
    texts.set(notes[1], "> " + link + " ^[Inbox]");
    assert.equal(await manager.projectTask(task), 4);
    for (const file of notes) assert.match(texts.get(file)!, /Revised .*📅 2027-01-04 🔴/);
    assert.ok(texts.get(notes[1])!.endsWith("^[Work]"));
    assert.ok(!texts.get(notes[0])!.includes("^[Work]"));
    assert.ok(texts.get(notes[2])!.startsWith("~~~\n" + link));
    const batch = [{ task: { ...task, title: "Retry" }, title: true, schedule: false }];
    const processFile = manager.plugin.app.vault.process;
    manager.plugin.app.vault.process = async (file: typeof notes[number], change: (text: string) => string) =>
        file === notes[1] ? texts.get(file) : processFile(file, change);
    await assert.rejects(manager.projectTasks(batch), /Project: File changed/);
    assert.match(texts.get(notes[2])!, /Retry/);
    manager.plugin.app.vault.process = processFile;
    assert.equal(await manager.projectTasks(batch), 1);
    assert.match(texts.get(notes[1])!, /Retry/);
    assert.ok((await manager.links.find(new Set(["abc123"]))).includes(notes[1]), "placement projection preserves reference identity");
    assert.equal(await manager.unlinkFromFile("abc123", notes[1]), 1);
    manager.links.invalidate(notes[1]);
    assert.doesNotMatch(texts.get(notes[1])!, /didaId=abc123/);
    assert.match(texts.get(notes[1])!, /- \[ \] Retry/);
    assert.equal((await manager.links.find(new Set(["abc123"]))).length, 2, "unlink only removes the selected file from lookup");
    const inlineLink = "[Dida](obsidian://dida-task?didaId=abc123)";
    const samples = ["```md", link, "```", "> ~~~md", "> " + link, "> ~~~", "`" + inlineLink + "`",
        "Example: ``" + inlineLink + "\ncontinued``"];
    texts.set(notes[1], [link, "See " + inlineLink, ...samples].join("\r\n"));
    assert.equal(await manager.unlinkFromFile("abc123", notes[1]), 2);
    assert.equal(texts.get(notes[1]), ["- [ ] Draft #work 🗑️", "See Dida", ...samples].join("\r\n"));
    manager.links.invalidate(notes[1]);
    assert.ok(!(await manager.links.find(new Set(["abc123"]))).includes(notes[1]), "code is not a live reference");

    const otherLink = "- [ ] Keep generated [Dida](obsidian://dida-task?didaId=other123)";
    texts.set(notes[1], ['> [!didasync] {"range":"today"}', "> <!-- didasync:start -->",
        "> " + link, "> " + otherLink, "> <!-- didasync:end -->"].join("\n"));
    assert.equal(await manager.unlinkFromFile("abc123", notes[1]), 1);
    assert.match(texts.get(notes[1])!, /^> \[!didasync\]\n> <!-- didasync:config .*"excludedIds":\["abc123"\]/);
    assert.match(texts.get(notes[1])!, /<!-- didasync:generated other123 -->/);
    // Restore fixture for the cache/invalidation assertions below.
    texts.set(notes[1], "> " + link);
    manager.links.invalidate(notes[1]);
    await manager.links.entries();
    const priorReads = reads;
    assert.equal((await manager.links.find(new Set(["abc123"]))).length, 3);
    assert.equal(reads, priorReads);
    texts.set(notes[1], "");
    manager.links.invalidate(notes[1]);
    assert.equal((await manager.links.find(new Set(["abc123"]))).length, 2);
    assert.equal(scans, 1);
    assert.equal(reads, priorReads + 1);
    (globalThis as any).window.offline();
    assert.equal(manager.getNetworkStatus(), false);
    (globalThis as any).window.online();
    assert.equal(manager.checkNetworkConnection(), true);

    console.log("NativeTaskSyncManager detection tests passed");
}

run()
    .finally(() => {
        (Module as any)._load = originalLoad;
    })
    .catch((error) => {
        console.error(error);
        process.exitCode = 1;
    });
