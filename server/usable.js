// An answer worth showing has at least one pointer line, a mermaid fence, or a table with one full row.
const USABLE = /^[ \t]*(?:[-•*][ \t]+\S|```[ \t]*mermaid|\|[ \t:|-]*-[ \t:|-]*\|[ \t]*\r?\n[ \t]*\|.*\|)/m;

export const isUsable = (text) => USABLE.test(text);
