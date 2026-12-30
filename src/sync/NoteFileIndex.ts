import { App, TFile } from "obsidian";
import { parseNoteDocument } from "../noteDocument";

export type NoteFileIndex = Map<string, TFile[]>;

export function notePathStem(path: string) {
    return (path.split("/").pop() || "").replace(/\.md$/i, "");
}

export function indexNoteFile(index: NoteFileIndex, file: TFile, content: string) {
    if (!content.startsWith("---") || !content.includes("didaNoteId")) return;
    let id: unknown;
    try {
        id = parseNoteDocument(content).frontmatter.didaNoteId;
    } catch {
        // Malformed frontmatter cannot establish a note's identity.
        return;
    }
    if (typeof id !== "string" || !id.trim()) return;
    const files = index.get(id);
    if (files) files.push(file);
    else index.set(id, [file]);
}

export async function readNoteFileIndex(app: App): Promise<NoteFileIndex> {
    const index: NoteFileIndex = new Map();
    for (const file of app.vault.getMarkdownFiles()) {
        indexNoteFile(index, file, await app.vault.cachedRead(file));
    }
    return index;
}
