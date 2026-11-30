import { RE2JS } from "re2js";

export const blockModes = ["preview", "hide", "off"] as const;
export type BlockMode = typeof blockModes[number];

export interface RegexBlockFields {
  title: string;
  selector: string;
  markerSelector: string;
  pattern: string;
  flags: string;
  mode: BlockMode;
}

export interface RegexBlockRule extends RegexBlockFields {
  id: string;
  host: string;
}

export type RegexBlockChange =
  | { action: "create"; fields: Partial<RegexBlockFields> }
  | { action: "update"; id: string; fields: Partial<RegexBlockFields> }
  | { action: "delete"; id: string };

export function compileBlockRegex(pattern: string, flags: string) {
  if (!pattern.trim() || pattern.length > 512) throw new Error("Enter a regex pattern of 1–512 characters.");
  if (!/^[ims]*$/.test(flags) || new Set(flags).size !== flags.length) {
    throw new Error("Regex flags must be a combination of i, m, and s, with no repeats.");
  }
  // RE2 avoids catastrophic backtracking on arbitrary page text.
  try {
    return RE2JS.compile(pattern,
      (flags.includes("i") ? RE2JS.CASE_INSENSITIVE : 0) |
      (flags.includes("m") ? RE2JS.MULTILINE : 0) |
      (flags.includes("s") ? RE2JS.DOTALL : 0));
  } catch (error) {
    throw new Error(`Invalid or unsupported regex: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function validateBlockSelector(selector: unknown, label: string, root?: ParentNode) {
  if (typeof selector !== "string" || !selector.trim() || selector.length > 512 || /[{}\n\r]/.test(selector)) {
    throw new Error(`${label} must be a CSS selector of 1–512 characters on one line.`);
  }
  try { root?.querySelector(selector); } catch { throw new Error(`${label} is not a valid CSS selector.`); }
  return selector.trim();
}

export function validateRegexBlock(fields: Partial<RegexBlockFields>, root?: ParentNode): RegexBlockFields {
  const { title, pattern, flags = "", mode = "preview" } = fields;
  if (typeof title !== "string" || !title.trim() || title.trim().length > 100) throw new Error("Enter a title of 1–100 characters.");
  const selector = validateBlockSelector(fields.selector, "Parent selector", root);
  const markerSelector = validateBlockSelector(fields.markerSelector, "Inside marker selector", root);
  if (typeof pattern !== "string" || typeof flags !== "string") throw new Error("Provide a regex pattern and optional flags as text.");
  compileBlockRegex(pattern, flags);
  if (!blockModes.includes(mode)) throw new Error("Mode must be preview, hide, or off.");
  return { title: title.trim(), selector, markerSelector, pattern, flags, mode };
}
