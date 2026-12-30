import { Menu } from "obsidian";

export class TaskDetailMenu {
    private active: { anchor: HTMLElement; menu: Menu } | null = null;

    toggle(anchor: HTMLElement, build: (menu: Menu) => void): void {
        if (this.active?.anchor === anchor) {
            this.close();
            return;
        }
        this.close();

        const ownerWindow = anchor.ownerDocument.defaultView!;
        const menu = new Menu().setUseNativeMenu(false);
        build(menu);
        this.active = { anchor, menu };

        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopImmediatePropagation();
            menu.hide();
            anchor.focus({ preventScroll: true });
        };
        const onPointerDown = (event: PointerEvent) => {
            if (event.button !== 0 || !event.composedPath().includes(anchor)) return;
            menu.hide();

            // The click from this pointer press belongs to the close, not a new toggle.
            const gesture = new AbortController();
            const endGesture = () => gesture.abort();
            const onClick = (click: MouseEvent) => {
                endGesture();
                if (!click.composedPath().includes(anchor)) return;
                click.preventDefault();
                click.stopImmediatePropagation();
            };
            ownerWindow.addEventListener("click", onClick, { capture: true, signal: gesture.signal });
            ownerWindow.addEventListener("pointerdown", endGesture, { capture: true, once: true, signal: gesture.signal });
            ownerWindow.addEventListener("pointercancel", endGesture, { capture: true, once: true, signal: gesture.signal });
        };

        menu.onHide(() => {
            // Obsidian can dismiss the menu before this same Escape reaches our listener.
            ownerWindow.setTimeout(() => ownerWindow.removeEventListener("keydown", onKeyDown, true), 0);
            ownerWindow.removeEventListener("pointerdown", onPointerDown, true);
            if (this.active?.menu === menu) this.active = null;
        });
        ownerWindow.addEventListener("keydown", onKeyDown, true);
        ownerWindow.addEventListener("pointerdown", onPointerDown, true);
        const rect = anchor.getBoundingClientRect();
        menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 }, anchor.ownerDocument);
    }

    close(): boolean {
        if (!this.active) return false;
        this.active.menu.hide();
        return true;
    }
}
