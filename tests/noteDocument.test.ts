import assert from "node:assert/strict";
import Module from "node:module";

const originalLoad = (Module as any)._load;
(Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === "obsidian") {
        const yaml = require("js-yaml");
        return { parseYaml: yaml.load, stringifyYaml: yaml.dump };
    }
    return originalLoad.call(this, request, parent, isMain);
};

try {
    const { parseNoteDocument, renderNoteDocument } = require("../src/noteDocument");
    assert.deepEqual(parseNoteDocument("just body\n"), { frontmatter: {}, body: "just body\n" });
    assert.equal(parseNoteDocument("---\nno closing fence\n").body, "---\nno closing fence\n");

    const legacy = parseNoteDocument([
        "---",
        "didaNoteId: 'note-1'",
        "didaNoteKind: 'NOTE'",
        "didaRemoteEtag: 'old'",
        "tags:",
        "  - dida",
        "\"user:label\": 'x'",
        "custom:",
        "  date: '2026-11-25'",
        "---",
        "",
        "## Test",
        "",
        "123",
        ""
    ].join("\n"));
    assert.equal(legacy.frontmatter.didaNoteId, "note-1");
    assert.equal(legacy.body, "## Test\n\n123\n");
    const rendered = renderNoteDocument(
        { didaNoteId: "note-1", didaNoteKind: "NOTE", didaEtag: "e'2" },
        legacy.body,
        legacy.frontmatter
    );
    assert.equal((rendered.match(/didaNoteId:/g) || []).length, 1, "managed keys must not be duplicated");
    assert.deepEqual(parseNoteDocument(rendered), {
        frontmatter: {
            didaNoteId: "note-1", didaNoteKind: "NOTE", didaEtag: "e'2",
            tags: ["dida"], "user:label": "x", custom: { date: "2026-11-25" }
        },
        body: "## Test\n\n123\n"
    });
    assert.equal(renderNoteDocument({ didaNoteId: "n" }, ""), "---\ndidaNoteId: 'n'\n---\n");
} finally {
    (Module as any)._load = originalLoad;
}
console.log("noteDocument tests passed");
