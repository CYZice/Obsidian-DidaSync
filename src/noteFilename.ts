/**
 * Pure helpers for mapping Dida note titles to Obsidian file names.
 *
 * Kept free of Obsidian imports so they can be unit tested without a vault mock.
 */

/** Fixed fallback used when a Dida note has a blank title. */
export const UNTITLED_NOTE_STEM = "未命名";

const ILLEGAL_FILENAME_CHARS = /[\\/:*?"<>|#^[\]]/g;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const MAX_STEM_LENGTH = 100;
const MAX_STEM_BYTES = 220;

/**
 * Normalize a Dida note title into a safe Obsidian file-name stem.
 *
 * The result intentionally keeps the title text as close as possible, because
 * the file name doubles as a directory entry the user reads and edits.
 */
export function sanitizeNoteFilenameStem(raw: string | null | undefined): string {
    const value = typeof raw === "string" ? raw : "";
    let sanitized = value
        .replace(/\r\n/g, "\n")
        .replace(/[\r\n\t]+/g, " ")
        .replace(CONTROL_CHARS, " ")
        .replace(ILLEGAL_FILENAME_CHARS, " ")
        .replace(/\s+/g, " ")
        .trim()
        .replace(/[. ]+$/g, "")
        .trim()
        .replace(/[. ]+$/g, "");
    const encoder = new TextEncoder();
    const chars = Array.from(sanitized).slice(0, MAX_STEM_LENGTH);
    while (encoder.encode(chars.join("")).length > MAX_STEM_BYTES) chars.pop();
    sanitized = chars.join("").replace(/[. ]+$/g, "");
    if (WINDOWS_RESERVED_NAME.test(sanitized)) {
        sanitized = sanitized.replace(
            /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i,
            (_match, base: string, extension: string = "") => `${base}_${extension}`
        );
    }
    return sanitized || UNTITLED_NOTE_STEM;
}

/** Build the ` (1)`, ` (2)` conflict stems used when a plain title is taken. */
export function buildConflictStem(base: string, index: number): string {
    const stem = base || UNTITLED_NOTE_STEM;
    return index <= 0 ? stem : `${stem} (${index})`;
}
