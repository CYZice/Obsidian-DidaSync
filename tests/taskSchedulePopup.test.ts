import assert from "node:assert/strict";
import Module from "node:module";

// TaskSchedulePicker 现在会间接引入 ../utils（其中运行时 import 了 obsidian），
// 因此这里和 TimeBlock/DateView 等测试一样，先给 obsidian 打桩再 require。
const originalLoad = (Module as any)._load;
const obsidianMock = {
    App: class { },
    ItemView: class { },
    WorkspaceLeaf: class { },
    Notice: class { },
    setIcon: () => { }
};
(Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === "obsidian") return obsidianMock;
    return originalLoad.call(this, request, parent, isMain);
};

const { ScopedPopup } = require("../src/modals/TaskSchedulePicker");

class FakeElement {
    children: FakeElement[] = [];
    parent: FakeElement | null = null;
    className = "";
    styles: Record<string, string> = {};
    onclick: ((event?: unknown) => void) | null = null;
    rect = { top: 0, left: 0, right: 400, bottom: 600, width: 400, height: 600 };

    createDiv(className: string = "") {
        const child = new FakeElement();
        child.className = className;
        child.parent = this;
        this.children.push(child);
        return child;
    }

    setCssStyles(styles: Record<string, string>) {
        Object.assign(this.styles, styles);
    }

    getBoundingClientRect() {
        return this.rect;
    }

    contains(target: FakeElement) {
        let current: FakeElement | null = target;
        while (current) {
            if (current === this) return true;
            current = current.parent;
        }
        return false;
    }

    closest(selector: string) {
        let current: FakeElement | null = this;
        const className = selector.startsWith(".") ? selector.slice(1) : selector;
        while (current) {
            if (current.className.split(/\s+/).includes(className)) return current;
            current = current.parent;
        }
        return null;
    }
    stopPropagation() { }

    remove() {
        if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this);
        this.parent = null;
    }
}

const body = new FakeElement();
const listeners = new Map<string, Set<unknown>>();
const windowListeners = new Map<string, Set<unknown>>();
(globalThis as any).document = {
    body,
    visibilityState: "visible",
    addEventListener(type: string, listener: unknown) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(listener);
    },
    removeEventListener(type: string, listener: unknown) {
        listeners.get(type)?.delete(listener);
    }
};
(globalThis as any).window = {
    innerWidth: 400,
    innerHeight: 600,
    addEventListener(type: string, listener: unknown) {
        if (!windowListeners.has(type)) windowListeners.set(type, new Set());
        windowListeners.get(type)!.add(listener);
    },
    removeEventListener(type: string, listener: unknown) {
        windowListeners.get(type)?.delete(listener);
    }
};
(globalThis as any).Element = FakeElement;
(globalThis as any).DOMRect = class {
    right: number;
    bottom: number;
    constructor(public left: number, public top: number, public width: number, public height: number) {
        this.right = left + width;
        this.bottom = top + height;
    }
};

function emitDocument(type: string, event: unknown = {}) {
    for (const listener of listeners.get(type) || []) (listener as (event: unknown) => void)(event);
}

function emitWindow(type: string) {
    for (const listener of windowListeners.get(type) || []) (listener as () => void)();
}

const scope = new FakeElement();
const popup = new ScopedPopup(null, scope as any);
popup.open(container => {
    container.createDiv("calendar-content");
});
assert.ok(popup.container, "popup container should remain mounted after a successful render");
assert.equal(body.children.length, 2, "overlay and popup should both be mounted");
const inside = popup.container!.children[0];
emitDocument("pointerdown", { target: inside });
assert.ok(popup.container, "clicking inside the popup should keep it open");
const repeatOverlay = body.createDiv("dida-compact-repeat-overlay");
emitDocument("pointerdown", { target: repeatOverlay });
assert.ok(popup.container, "clicking the related repeat popup should keep the schedule popup open");
repeatOverlay.remove();
emitDocument("pointerdown", { target: new FakeElement() });
assert.equal(body.children.length, 0, "clicking elsewhere in Obsidian should close both popup layers");

const narrowScope = new FakeElement();
narrowScope.rect = { top: 40, left: 210, right: 440, bottom: 290, width: 230, height: 250 };
const bounded = new ScopedPopup(null, narrowScope as any);
bounded.open(() => {});
assert.equal(bounded.container.styles.maxWidth, "174px", "popup fits the visible part of a narrow pane");
assert.equal(bounded.container.styles.maxHeight, "234px");
bounded.close();

const overlayFreePopup = new ScopedPopup(null, scope as any, "", false);
overlayFreePopup.open(container => container.createDiv("calendar-content"));
assert.ok(overlayFreePopup.container, "an overlay-free popup should remain mounted after rendering");
assert.equal(body.children.length, 1, "an overlay-free popup should only mount its content layer");
emitDocument("pointerdown", { target: new FakeElement() });
assert.equal(body.children.length, 0, "an overlay-free popup should close when clicking elsewhere");

const blurredPopup = new ScopedPopup(null, scope as any);
blurredPopup.open(container => container.createDiv("calendar-content"));
emitWindow("blur");
assert.equal(body.children.length, 0, "clicking outside Obsidian should close the popup on window blur");

const hiddenPopup = new ScopedPopup(null, scope as any);
hiddenPopup.open(container => container.createDiv("calendar-content"));
(globalThis as any).document.visibilityState = "hidden";
emitDocument("visibilitychange");
assert.equal(body.children.length, 0, "hiding the Obsidian window should close the popup");
(globalThis as any).document.visibilityState = "visible";

const failingPopup = new ScopedPopup(null, scope as any);
assert.throws(() => failingPopup.open(() => {
    throw new Error("render failed");
}), /render failed/);
assert.equal(body.children.length, 0, "a failed render must not leave an overlay behind");
assert.equal(ScopedPopup.activePopup, null);
assert.equal(listeners.get("pointerdown")?.size || 0, 0, "outside-click listeners should be removed after close");
assert.equal(listeners.get("visibilitychange")?.size || 0, 0, "visibility listeners should be removed after close");
assert.equal(windowListeners.get("blur")?.size || 0, 0, "window blur listeners should be removed after close");

console.log("Task schedule popup tests passed");
