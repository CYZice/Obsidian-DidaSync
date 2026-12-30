import { syntaxTree } from "@codemirror/language";
import { Extension, RangeSetBuilder } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate, WidgetType } from "@codemirror/view";
import { editorInfoField, MarkdownFileInfo, setIcon, setTooltip } from "obsidian";
import { parseTaskLine } from "../taskLineFormat";
import { Translator } from "../i18n";

type OpenAction = (info: MarkdownFileInfo, lineNumber: number) => void;

class NativeTaskActionWidget extends WidgetType {
    constructor(
        private lineNumber: number,
        private linked: boolean,
        private onOpen: OpenAction,
        private t: Translator
    ) {
        super();
    }

    eq(other: NativeTaskActionWidget) {
        return other.lineNumber === this.lineNumber && other.linked === this.linked;
    }

    toDOM(view: EditorView) {
        const button = view.dom.ownerDocument.createElement("button");
        button.type = "button";
        button.className = "dida-native-task-action-widget";
        const label = this.t(this.linked ? "nativeTask.openActions" : "nativeTask.addToDida");
        button.setAttribute("aria-label", label);
        setTooltip(button, label, { classes: ["dida-native-task-tooltip"] });
        setIcon(button, this.linked ? "circle-check" : "circle-plus");
        button.onmousedown = event => event.preventDefault();
        button.onclick = event => {
            event.preventDefault();
            event.stopPropagation();
            this.onOpen(view.state.field(editorInfoField, false), this.lineNumber);
        };
        return button;
    }

    ignoreEvent() {
        return true;
    }
}

function buildDecorations(view: EditorView, onOpen: OpenAction, enabled: () => boolean, t: Translator): DecorationSet {
    const builder = new RangeSetBuilder<Decoration>();
    if (!enabled() || !view.state.field(editorInfoField, false)?.editor) return builder.finish();
    const seen = new Set<number>();
    for (const range of view.visibleRanges) {
        let position = range.from;
        while (position <= range.to) {
            const line = view.state.doc.lineAt(position);
            if (!seen.has(line.number)) {
                seen.add(line.number);
                const parsed = parseTaskLine(line.text);
                if (parsed?.checkbox === " " && !/code|frontmatter/i.test(syntaxTree(view.state).resolveInner(line.from, 1).name)) {
                    builder.add(line.to, line.to, Decoration.widget({
                        widget: new NativeTaskActionWidget(line.number - 1, !!parsed.didaId, onOpen, t),
                        side: 1
                    }));
                }
            }
            if (line.to >= range.to) break;
            position = line.to + 1;
        }
    }
    return builder.finish();
}

export function createNativeTaskActionExtension(
    onOpen: OpenAction,
    enabled: () => boolean,
    t: Translator
): Extension {
    return ViewPlugin.fromClass(class {
        decorations: DecorationSet;

        constructor(view: EditorView) {
            this.decorations = buildDecorations(view, onOpen, enabled, t);
        }

        update(update: ViewUpdate) {
            if (update.docChanged || update.viewportChanged) {
                this.decorations = buildDecorations(update.view, onOpen, enabled, t);
            }
        }
    }, {
        decorations: value => value.decorations
    });
}
