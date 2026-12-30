import type { App, Editor, MarkdownFileInfo, TFile } from "obsidian";
import type { CanvasData } from "obsidian/canvas";

// Only the editing surface is public. Keep the optional live Canvas API here.
interface TextNode {
    id: string;
    text: string;
    isEditing: boolean;
    child?: { editor?: Editor };
    getData(): { type: string };
    setText(text: string): void;
}

interface CanvasView {
    file?: TFile;
    canvas?: { nodes: Map<string, TextNode>; requestSave(): void };
}

export interface CardTarget {
    file: TFile;
    id: string;
}

function views(app: App): CanvasView[] {
    return (app.workspace?.getLeavesOfType?.("canvas") || []).map(leaf => leaf.view as CanvasView);
}

export function* openBoards(app: App) {
    for (const { file, canvas } of views(app)) {
        if (!file || !canvas?.nodes) continue;
        const texts: string[] = [];
        for (const node of canvas.nodes.values()) {
            if (node.getData?.()?.type !== "text") continue;
            const text = node.isEditing ? node.child?.editor?.getValue() : node.text;
            if (typeof text === "string") texts.push(text);
        }
        yield { file, texts };
    }
}

export function cardTarget(app: App, info: MarkdownFileInfo): CardTarget | undefined {
    const node = (info as MarkdownFileInfo & { node?: TextNode }).node;
    if (!node || node.getData?.()?.type !== "text" || node.child?.editor !== info.editor) return;
    const open = views(app);
    const view = open.find(view => view.canvas?.nodes?.get(node.id) === node);
    if (view?.file && open.filter(item => item.file?.path === view.file.path).length === 1
        && view.canvas?.requestSave && node.setText) return { file: view.file, id: node.id };
}

function textNodes(content: string) {
    const data: CanvasData = JSON.parse(content);
    if (!Array.isArray(data?.nodes)) throw new Error("Missing Canvas nodes");
    const ids = new Set<string>();
    for (const node of data.nodes) {
        if (!node?.id || ids.has(node.id)) throw new Error("Invalid Canvas node ID");
        ids.add(node.id);
    }
    return { data, nodes: data.nodes.filter(node => node.type === "text" && typeof node.text === "string") };
}

export function cardTexts(content: string): string[] {
    return textNodes(content).nodes.map(node => node.text);
}

type Transform = (text: string, id: string) => string;

export function transformCanvas(content: string, transform: Transform): string {
    const { data, nodes } = textNodes(content);
    let changed = false;
    for (const node of nodes) {
        const next = transform(node.text, node.id);
        if (next !== node.text) {
            node.text = next;
            changed = true;
        }
    }
    return changed ? JSON.stringify(data, null, "\t") : content;
}

export async function updateCards(app: App, file: TFile, transform: Transform, beforeSave?: (content: string) => void): Promise<boolean> {
    const open = views(app).filter(view => view.file?.path === file.path);
    if (open.length) {
        // Never replace a live board with a possibly stale disk snapshot.
        const canvas = open[0].canvas;
        if (open.length !== 1 || !canvas?.nodes || !canvas.requestSave) throw new Error("Canvas is not uniquely editable");
        let changed = false;
        for (const node of canvas.nodes.values()) {
            if (node.getData?.()?.type !== "text") continue;
            const editor = node.isEditing ? node.child?.editor : undefined;
            if (node.isEditing && !editor) throw new Error("Canvas editor is not ready");
            const text = editor ? editor.getValue() : node.text;
            if (typeof text !== "string") continue;
            const next = transform(text, node.id);
            if (text === next) continue;
            if (editor) {
                const lines = text.split("\n");
                const updated = next.split("\n");
                if (lines.length !== updated.length) continue;
                updated.forEach((line, i) => {
                    if (line !== lines[i]) editor.setLine(i, line);
                });
            } else {
                node.setText(next);
                canvas.requestSave();
            }
            changed = true;
        }
        return changed;
    }

    // Preflight avoids touching timestamps on unrelated boards. Reapply to
    // the latest contents inside process in case the file changed meanwhile.
    const content = await app.vault.cachedRead(file);
    if (transformCanvas(content, transform) === content) return false;
    let changed = false;
    await app.vault.process(file, current => {
        if (views(app).some(view => view.file?.path === file.path)) throw new Error("Canvas opened during task update");
        const next = transformCanvas(current, transform);
        changed = next !== current;
        if (changed) beforeSave?.(next);
        return next;
    });
    return changed;
}

export function replaceCardLine(app: App, target: CardTarget, original: string, line: number, replacement: string) {
    return updateCards(app, target.file, (text, id) => {
        if (id !== target.id) return text;
        const lines = text.split("\n");
        const previous = original.split("\n");
        const expected = previous[line];
        if (!expected || (text !== original && previous.indexOf(expected) !== previous.lastIndexOf(expected))) return text;
        const index = text === original ? line : lines.indexOf(expected);
        if (index < 0 || (text !== original && lines.lastIndexOf(expected) !== index)) return text;
        lines[index] = replacement;
        return lines.join("\n");
    });
}
