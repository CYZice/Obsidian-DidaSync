import assert from "node:assert/strict";
import {
    collectBlockRows,
    DIDASYNC_BLOCK_END_MARKER,
    DIDASYNC_BLOCK_START_MARKER,
    insertDidaSyncBlock,
    parseDidaSyncBlocks,
    parseDidaSyncBlockConfig,
    refreshBlockRows,
    replaceDidaSyncBlockContent,
    replaceDidaSyncBlockDeclaration,
    serializeDidaSyncBlockConfig
} from "../src/taskNoteBlock";

{
    const oldRow = "> - [ ] Expired [Dida](obsidian://dida-task?didaId=expired)";
    const lines = ['> [!didasync] {"range":"today"}', `> ${DIDASYNC_BLOCK_START_MARKER}`,
        oldRow, `> ${DIDASYNC_BLOCK_END_MARKER}`];
    const [legacy] = parseDidaSyncBlocks(lines);
    const migrated = replaceDidaSyncBlockDeclaration(lines, legacy, "> [!didasync]", { ...legacy.config, blockId: "new-id" });
    const [block] = parseDidaSyncBlocks(migrated);
    const { owned, keep } = collectBlockRows(migrated, block);
    assert.deepEqual([...owned], ["expired"]);
    assert.ok(!refreshBlockRows(migrated, block, [], keep).includes(oldRow));
}

{
    const config = { range: "all", projects: [], tags: ["one", "two"], titleRegex: "^Read", includeCompleted: false };
    assert.deepEqual(parseDidaSyncBlockConfig(serializeDidaSyncBlockConfig(config)).config, config);
    assert.ok(parseDidaSyncBlockConfig('{"range":"today","titleRegex":"["}').error);
    const legacy = parseDidaSyncBlockConfig('{"range":"today","task_name":".*周会.*"}');
    assert.equal(legacy.config.titleRegex, ".*周会.*");
    assert.deepEqual(parseDidaSyncBlockConfig(serializeDidaSyncBlockConfig(legacy.config)).config, legacy.config);
    for (const fields of [{ task_name: "[" }, { task_name: null }, { task_name: "x", titleContains: "y" }, { task_name: "x", titleRegex: "y" }]) {
        assert.ok(parseDidaSyncBlockConfig(JSON.stringify({ range: "today", ...fields })).error);
    }
    assert.ok(parseDidaSyncBlockConfig('{"range":"week","tags":"bad"}').error);
}

{
    const parsed = parseDidaSyncBlockConfig('{"range":"2026-01-01~2026-12-31","projects":["project1","id:abc"]}');
    assert.equal(parsed.error, undefined);
    assert.deepEqual(parsed.range, {
        type: "custom",
        startDate: "2026-01-01",
        endDate: "2026-12-31"
    });
    assert.deepEqual(parsed.config.projects, ["project1", "id:abc"]);
    assert.deepEqual(parsed.projectKeys, ["name:project1", "id:abc"]);
}

{
    const parsed = parseDidaSyncBlockConfig('{"range":"2026-06-17"}');
    assert.equal(parsed.error, undefined);
    assert.deepEqual(parsed.range, {
        type: "day",
        startDate: "2026-06-17",
        endDate: "2026-06-17"
    });
}

{
    const parsed = parseDidaSyncBlockConfig('{"range":"2026-12-31~2026-01-01"}');
    assert.equal(parsed.error, undefined);
    assert.deepEqual(parsed.range, {
        type: "custom",
        startDate: "2026-01-01",
        endDate: "2026-12-31"
    });
}

{
    const parsed = parseDidaSyncBlockConfig("{bad json");
    assert.equal(parsed.error, "Invalid didasync JSON");
}

{
    const parsed = parseDidaSyncBlockConfig('{"range":"2026-99-99"}');
    assert.equal(parsed.error, "Invalid didasync range");
}

{
    assert.equal(
        serializeDidaSyncBlockConfig({ range: "2026-06-17", projects: [] }),
        '{"range":"2026-06-17"}'
    );
    assert.equal(
        serializeDidaSyncBlockConfig({ range: "2026-01-01~2026-12-31", projects: ["project1", "id:abc"] }),
        '{"range":"2026-01-01~2026-12-31","projects":["project1","id:abc"]}'
    );
}

{
    const lines = [
        "# Project",
        '> [!didasync] {"range":"2026-01-01~2026-12-31","projects":["project1"]}',
        "> old handwritten line",
        "",
        '> [!didasync] {"range":"2026-06-17"}',
        `> ${DIDASYNC_BLOCK_START_MARKER}`,
        "> - [ ] old task",
        `> ${DIDASYNC_BLOCK_END_MARKER}`,
        "> trailing line"
    ];

    const blocks = parseDidaSyncBlocks(lines);
    assert.equal(blocks.length, 2);
    assert.equal(blocks[0].lineIndex, 1);
    assert.equal(blocks[0].isCallout, true);
    assert.equal(blocks[0].insertIndex, 2);
    assert.equal(blocks[1].lineIndex, 4);
    assert.equal(blocks[1].startMarkerIndex, 5);
    assert.equal(blocks[1].endMarkerIndex, 7);

    const replaced = replaceDidaSyncBlockContent(lines, blocks[1], ["> - [ ] new task"]);
    assert.deepEqual(replaced.slice(4, 9), [
        '> [!didasync] {"range":"2026-06-17"}',
        `> ${DIDASYNC_BLOCK_START_MARKER}`,
        "> - [ ] new task",
        `> ${DIDASYNC_BLOCK_END_MARKER}`,
        "> trailing line"
    ]);
}

{
    const lines = [
        "> [!todo]",
        '> [!todo] {"range":"2026-06-17"}',
        "> old task",
        '> [!didasync] {"range":"2026-06-18"}'
    ];
    const blocks = parseDidaSyncBlocks(lines, "> [!todo]");
    assert.equal(blocks.length, 2);
    assert.equal(blocks[0].lineIndex, 1);
    assert.equal(blocks[0].isCallout, true);
    assert.equal(blocks[0].range.startDate, "2026-06-17");
    assert.equal(blocks[1].lineIndex, 3);
    assert.equal(blocks[1].range.startDate, "2026-06-18");
}

{
    const lines = [
        '## Tasks {"range":"2026-06-17"}',
        "<!-- didasync:start -->",
        "- [ ] old task",
        "<!-- didasync:end -->",
        "## Next"
    ];
    const blocks = parseDidaSyncBlocks(lines, "## Tasks");
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].isCallout, false);
    assert.equal(blocks[0].startMarkerIndex, 1);
    assert.equal(blocks[0].endMarkerIndex, 3);

    const replaced = replaceDidaSyncBlockContent(lines, blocks[0], ["- [ ] new task"]);
    assert.deepEqual(replaced.slice(0, 5), [
        '## Tasks {"range":"2026-06-17"}',
        DIDASYNC_BLOCK_START_MARKER,
        "- [ ] new task",
        DIDASYNC_BLOCK_END_MARKER,
        "## Next"
    ]);
}

{
    const lines = [
        '> [!didasync] {"range":"2026-06-17"}',
        `> ${DIDASYNC_BLOCK_START_MARKER}`,
        "> - [ ] existing task",
        `> ${DIDASYNC_BLOCK_END_MARKER}`
    ];
    const [block] = parseDidaSyncBlocks(lines);
    const replaced = replaceDidaSyncBlockDeclaration(lines, block, "> [!todo]", {
        range: "2026-06-18",
        projects: ["project1"]
    });
    assert.deepEqual(replaced, [
        '> [!todo]',
        '> <!-- didasync:config {"range":"2026-06-18","projects":["project1"]} -->',
        `> ${DIDASYNC_BLOCK_START_MARKER}`,
        "> - [ ] existing task",
        `> ${DIDASYNC_BLOCK_END_MARKER}`
    ]);
}

{
    const lines = [
        '> [!didasync] {"range":"2026-06-17"}',
        `> ${DIDASYNC_BLOCK_START_MARKER}`,
        "> - [ ] existing task",
        `> ${DIDASYNC_BLOCK_END_MARKER}`
    ];
    const [block] = parseDidaSyncBlocks(lines);
    const replaced = replaceDidaSyncBlockDeclaration(lines, block, "## Tasks", {
        range: "2026-06-18",
        projects: []
    });
    assert.deepEqual(replaced, [
        '## Tasks',
        '<!-- didasync:config {"range":"2026-06-18"} -->',
        DIDASYNC_BLOCK_START_MARKER,
        "- [ ] existing task",
        DIDASYNC_BLOCK_END_MARKER
    ]);
}

{
    const lines = [
        '## Tasks',
        '<!-- didasync:config {"range":"2026-06-17"} -->',
        DIDASYNC_BLOCK_START_MARKER,
        "- [ ] existing task",
        DIDASYNC_BLOCK_END_MARKER
    ];
    const [block] = parseDidaSyncBlocks(lines, "## Tasks");
    const replaced = replaceDidaSyncBlockDeclaration(lines, block, "> [!todo]", {
        range: "2026-06-18",
        projects: []
    });
    assert.deepEqual(replaced, [
        '> [!todo]',
        '> <!-- didasync:config {"range":"2026-06-18"} -->',
        `> ${DIDASYNC_BLOCK_START_MARKER}`,
        "> - [ ] existing task",
        `> ${DIDASYNC_BLOCK_END_MARKER}`
    ]);
}

{
    const inserted = insertDidaSyncBlock(["# Note"], 1, {
        header: "> [!todo]",
        config: { range: "2026-06-17", projects: [] }
    });
    assert.deepEqual(inserted, [
        "# Note",
        '> [!todo]',
        '> <!-- didasync:config {"range":"2026-06-17"} -->',
        `> ${DIDASYNC_BLOCK_START_MARKER}`,
        `> ${DIDASYNC_BLOCK_END_MARKER}`
    ]);
}

{
    const inserted = insertDidaSyncBlock(["# Note", "body"], 1, {
        header: "## Tasks",
        config: { range: "2026-06-17", projects: ["project1"] }
    });
    assert.deepEqual(inserted, [
        "# Note",
        '## Tasks',
        '<!-- didasync:config {"range":"2026-06-17","projects":["project1"]} -->',
        DIDASYNC_BLOCK_START_MARKER,
        DIDASYNC_BLOCK_END_MARKER,
        "body"
    ]);
}

{
    const config = { range: "week", projects: ["name:Road--map"], includeCompleted: false };
    const lines = insertDidaSyncBlock([], 0, { header: "> [!todo] Roadmap", config });
    const [block] = parseDidaSyncBlocks(lines, "## Custom", "sunday");
    assert.deepEqual(block.config, config);
    assert.equal(new Date(block.range.startDate + "T12:00:00").getDay(), 0);
    assert.equal(block.startMarkerIndex, 2);
    assert.equal(block.endMarkerIndex, 3);
    assert.equal(parseDidaSyncBlocks(["~~~md", ...lines, "~~~", "> [!todo]"]).length, 0);
    assert.ok(parseDidaSyncBlocks(lines.slice(0, -1))[0].error);
    assert.deepEqual(replaceDidaSyncBlockDeclaration(lines, block, "> [!todo] Roadmap", config), lines);
    assert.equal(parseDidaSyncBlockConfig('{"range":"today"}').range.type, "day");
}

console.log("taskNoteBlock tests passed");
