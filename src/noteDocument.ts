import { parseYaml, stringifyYaml } from "obsidian";

export const MANAGED_NOTE_PROPERTIES = [
    "didaNoteId", "didaNoteKind", "didaNoteSyncStatus", "didaEtag", "didaModifiedTime",
    "didaLastSyncedContentHash", "didaLastSyncedAt", "didaNoteLayout", "didaNoteTitle", "didaNoteFileStem",
    "didaRemoteEtag", "didaRemoteModifiedTime"
] as const;

export function parseNoteDocument(content: string) {
    const normalized = content.replace(/\r\n/g, "\n");
    const header = normalized.match(/^---\n([\s\S]*?)^---[ \t]*(?:\n|$)/m);
    if (!header || header.index !== 0) return { frontmatter: {}, body: normalized };
    const frontmatter = parseYaml(header[1]) ?? {};
    if (typeof frontmatter !== "object" || Array.isArray(frontmatter)) {
        throw new Error("Invalid note frontmatter");
    }
    return { frontmatter: frontmatter as Record<string, unknown>, body: normalized.slice(header[0].length).replace(/^\n/, "") };
}

export function renderNoteDocument(
    managed: Record<string, string>,
    body: string,
    existing: Record<string, unknown> = {}
): string {
    const properties = { ...existing };
    for (const key of MANAGED_NOTE_PROPERTIES) delete properties[key];
    const ownedLines = Object.entries(managed).map(([key, value]) => {
        if (/[\r\n]/.test(value)) return stringifyYaml({ [key]: value }).trimEnd();
        return key + ": '" + value.replace(/'/g, "''") + "'";
    });
    const userYaml = Object.keys(properties).length ? stringifyYaml(properties).trimEnd() : "";
    if (userYaml) ownedLines.push(userYaml);
    const header = ownedLines.length ? ["---", ...ownedLines, "---", ""].join("\n") : "";
    const markdown = body.replace(/\r\n/g, "\n").replace(/^\n+/, "").trimEnd();
    return markdown ? header + markdown + "\n" : header;
}
