import { cardTexts, openBoards } from "../editor/CanvasTasks";
import type { App, TFile } from "obsidian";
import { maskMarkdownCode, splitTaskLinks } from "../taskNoteBlock";

type Links = { manual: Set<string>; generated: Set<string>; note: boolean };

export function linkedIds(content: string) {
    const ids = new Set<string>();
    if (!content.includes("obsidian://dida-task?")) return ids;
    for (const match of maskMarkdownCode(content).matchAll(/obsidian:\/\/dida-task\?didaId=([^)&\s]+)/g)) {
        try { ids.add(decodeURIComponent(match[1])); } catch { continue; }
    }
    return ids;
}

// Disk entries only. Open editors are overlaid at lookup time, never persisted.
export class TaskLinkIndex {
    private files = new Map<TFile, Links>();
    private byId = new Map<string, Set<TFile>>();
    private dirty = new Set<TFile>();
    private header: string | undefined;
    private reading?: Promise<void>;

    constructor(private app: App, private getHeader: () => string) {}

    invalidate(file: TFile) {
        if (file.extension === "md" || file.extension === "canvas") this.dirty.add(file);
        else this.remove(file);
    }

    remove(file: TFile) {
        this.dirty.delete(file);
        const old = this.files.get(file);
        if (!old) return;
        for (const id of [...old.manual, ...old.generated]) {
            const references = this.byId.get(id);
            references?.delete(file);
            if (!references?.size) this.byId.delete(id);
        }
        this.files.delete(file);
    }

    private async refresh() {
        const header = this.getHeader() || "";
        if (this.header !== header) {
            this.header = header;
            for (const file of this.app.vault.getFiles()) this.invalidate(file);
        }
        for (const file of this.dirty) {
            const mtime = file.stat?.mtime;
            const content = await this.app.vault.cachedRead(file);
            if (!this.dirty.has(file)) continue;
            if (mtime !== file.stat?.mtime) {
                this.dirty.delete(file);
                this.dirty.add(file);
                continue;
            }
            let cards: string[] | undefined;
            if (file.extension === "canvas" && content.includes("obsidian://dida-task?")) {
                try { cards = cardTexts(content); }
                catch { continue; } // Keep the last known links during incomplete saves.
            }
            this.remove(file);
            const note = content.startsWith("---") && content.includes("didaNoteId");
            if (!note && !content.includes("obsidian://dida-task?")) continue;
            const { manualContent, generated } = cards
                ? { manualContent: "", generated: new Set<string>() }
                : splitTaskLinks(content, header);
            const manual = cards ? new Set(cards.flatMap(card => [...linkedIds(card)])) : linkedIds(manualContent);
            this.files.set(file, { manual, generated, note });
            for (const id of [...manual, ...generated]) {
                const references = this.byId.get(id) || new Set<TFile>();
                references.add(file);
                this.byId.set(id, references);
            }
        }
    }

    async entries() {
        if (!this.reading) this.reading = this.refresh().finally(() => { this.reading = undefined; });
        await this.reading;
        return this.files;
    }

    async find(ids: Set<string>) {
        await this.entries();
        const result = new Set<TFile>();
        for (const id of ids) {
            for (const file of this.byId.get(id) || []) result.add(file);
        }
        for (const leaf of this.app.workspace?.getLeavesOfType?.("markdown") || []) {
            const view = leaf.view as import("obsidian").MarkdownView;
            if (!view.file || view.getMode?.() !== "source") continue;
            const links = linkedIds(view.editor.getValue());
            if ([...links].some(id => ids.has(id))) result.add(view.file);
            else result.delete(view.file);
        }
        for (const { file, texts } of openBoards(this.app)) {
            if (texts.some(text => [...linkedIds(text)].some(id => ids.has(id)))) result.add(file);
        }
        return [...result];
    }
}
