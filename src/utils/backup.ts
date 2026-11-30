import { modelMessageSchema } from "ai";
import { browser } from "wxt/browser";
import { z } from "zod/v4";
import { SETTINGS } from "../constants";
import { agentTools } from "./agents";
import { parseApiEndpoint } from "./api";
import { chatKey, CHAT_PREFIX } from "./chat-history";
import { blockModes, validateRegexBlock } from "./regex-blocking";
import { parseSnapshot, snapshotKey, SNAPSHOT_PREFIX } from "./snapshots";

const format = "aify-backup";
const version = 1;
const maxBackupBytes = 32 * 1024 * 1024;
const str = z.string();
const num = z.number().finite();
const pos = z.number().int().nonnegative();
const id = str.min(1).refine((value) => !Object.hasOwn(Object.prototype, value));
const bool = z.boolean();
const tools = z.object(Object.fromEntries(Object.keys(agentTools).map((name) => [name, bool.optional()])));
const scoped = z.object({ id, host: str.min(1), selector: str.min(1) });
const marker = z.object({ selector: str.min(1), text: str.optional(), path: str.optional() });
const attachment = z.object({
  id, label: str, text: str, truncated: bool, selector: str.optional(), pageHost: str.optional(),
  blockMarkers: z.array(marker).optional(), chunkEnds: z.array(pos).optional(),
  images: z.array(z.object({ url: str, alt: str, dataUrl: str.optional() })).optional(),
  imagePositions: z.array(z.object({ offset: pos, urls: z.array(str) })).optional(),
});
const chat = z.object({
  version: z.literal(1), id, updatedAt: num,
  turns: z.array(z.object({
    id, input: str, context: str.optional(), text: str, agentId: str, agentName: str,
    model: str.optional(), error: str.optional(), attachments: z.array(attachment).optional(),
    status: z.enum(["running", "done", "stopped", "error"]),
    response: z.array(modelMessageSchema.refine(({ role }) => role !== "system")),
    activity: z.array(z.object({
      id, label: str, error: str.optional(), status: z.enum(["running", "done", "error"]),
      tool: str.refine((value) => Object.hasOwn(agentTools, value)).optional(),
    })),
  })).nonempty(),
});

const settingSchemas = {
  [SETTINGS.ENABLED]: bool,
  [SETTINGS.THEME]: z.enum(["light", "dark", "auto"]),
  [SETTINGS.INPUT_ACTIONS]: str,
  [SETTINGS.TEXT_ACTIONS]: str,
  [SETTINGS.INSTANT_MODE]: bool,
  [SETTINGS.DEFAULT_ACTION]: str.nullable(),
  [SETTINGS.MIN_WORDS]: num,
  [SETTINGS.API_KEY]: str,
  [SETTINGS.API_ENDPOINT]: str,
  [SETTINGS.SELECTED_MODEL]: str,
  [SETTINGS.TRANSLATION_LANGUAGES]: z.array(str),
  [SETTINGS.AGENT_PROFILES]: z.array(z.object({ id, name: str, soul: str, seed: str, model: str.optional(), tools: tools.optional() })),
  [SETTINGS.SELECTED_AGENT]: str,
  [SETTINGS.DEFAULT_AGENT_TOOLS]: tools,
  [SETTINGS.ELEMENT_ACTIONS]: z.array(scoped.extend({ title: str, instruction: str, agentId: str })),
  [SETTINGS.ELEMENT_BLOCK_RULES]: z.array(scoped.extend({ label: str, mode: z.enum(blockModes), markers: z.array(marker).optional(), keywords: z.array(str).optional() })),
  [SETTINGS.REGEX_BLOCK_RULES]: z.array(scoped.extend({
    title: str, markerSelector: str, pattern: str, flags: str, mode: z.enum(blockModes),
  }).refine((rule) => {
    try { validateRegexBlock(rule, document); return true; } catch { return false; }
  }, "Invalid regex rule")),
  [SETTINGS.ELEMENT_BLOCK_STATS]: z.record(id, z.object({ total: pos, daily: z.record(str.regex(/^\d{4}-\d{2}-\d{2}$/), pos) })),
  [SETTINGS.TEXT_ACTION_HISTORY]: z.array(z.object({ action: str, text: str, result: str, timestamp: num })),
} satisfies Partial<Record<typeof SETTINGS[keyof typeof SETTINGS], z.ZodTypeAny>>;

type StoredBackup = Record<string, unknown>;

export type BackupPreview = {
  entries: StoredBackup;
  settingsCount: number;
  chatCount: number;
  snapshotCount: number;
  hasApiKey: boolean;
};

export async function exportBackup(includeApiKey: boolean) {
  const stored = await browser.storage.local.get(null);
  // Settings are stored as JSON strings; chats are stored as structured objects.
  // Preserve both representations and skip regenerated caches and session-only data.
  const entries = Object.fromEntries(Object.entries(stored).filter(([key]) =>
    (Object.hasOwn(settingSchemas, key) || key.startsWith(CHAT_PREFIX) || key.startsWith(SNAPSHOT_PREFIX)) &&
    (key !== SETTINGS.API_KEY || includeApiKey)));
  return new Blob([JSON.stringify({ format, version, entries })], { type: "application/json" });
}

export async function readBackup(file: File): Promise<BackupPreview> {
  if (file.size > maxBackupBytes) throw new Error("Backup files must be 32 MB or smaller.");
  let data: unknown;
  try { data = JSON.parse(await file.text()); } catch { throw new Error("The selected file is not valid JSON."); }
  const header = z.object({ format: z.literal(format), version: z.number(), entries: z.object({}).passthrough() }).safeParse(data);
  if (!header.success) throw new Error("This file is not an Aify backup.");
  if (header.data.version !== version) throw new Error("This backup version is not supported by this version of Aify.");

  const entries: StoredBackup = Object.create(null);
  let settingsCount = 0;
  let chatCount = 0;
  let snapshotCount = 0;
  for (const [key, stored] of Object.entries(header.data.entries)) {
    if (key.startsWith(CHAT_PREFIX)) {
      const parsed = chat.safeParse(stored);
      if (!parsed.success || chatKey(parsed.data.id) !== key) throw new Error("This backup contains an invalid chat record.");
      entries[key] = stored;
      chatCount++;
    } else if (key.startsWith(SNAPSHOT_PREFIX)) {
      const snapshot = parseSnapshot(stored);
      if (!snapshot || snapshotKey(snapshot.id) !== key) throw new Error("This backup contains an invalid snapshot.");
      entries[key] = snapshot;
      snapshotCount++;
    } else if (Object.hasOwn(settingSchemas, key)) {
      const schema = settingSchemas[key as keyof typeof settingSchemas];
      let value: unknown;
      try { value = typeof stored === "string" ? JSON.parse(stored) : undefined; } catch { /* Invalid setting. */ }
      if (!schema.safeParse(value).success) throw new Error(`This backup contains an invalid setting: ${key}.`);
      entries[key] = stored;
      settingsCount++;
    } else {
      throw new Error("This backup contains an unrecognized storage entry.");
    }
  }
  if (!settingsCount && !chatCount && !snapshotCount) throw new Error("This backup does not contain any settings or saved data.");
  return { entries, settingsCount, chatCount, snapshotCount, hasApiKey: Object.hasOwn(entries, SETTINGS.API_KEY) };
}

function decodeString(value: unknown): string {
  try { return z.string().parse(typeof value === "string" ? JSON.parse(value) : undefined); } catch { return ""; }
}

export async function restoreBackup(backup: BackupPreview, restoreApiKey: boolean) {
  const entries = { ...backup.entries };
  const current = await browser.storage.local.get(SETTINGS.API_ENDPOINT);
  const currentEndpoint = decodeString(current[SETTINGS.API_ENDPOINT]);
  const hasEndpoint = Object.hasOwn(entries, SETTINGS.API_ENDPOINT);
  const importedEndpoint = hasEndpoint ? decodeString(entries[SETTINGS.API_ENDPOINT]) : currentEndpoint;
  const normalize = (endpoint: string) => parseApiEndpoint(endpoint)?.href.replace(/\/+$/, "") ?? endpoint.trim();
  const endpointChanged = normalize(currentEndpoint) !== normalize(importedEndpoint);
  if (restoreApiKey && backup.hasApiKey) {
    if (!hasEndpoint && decodeString(entries[SETTINGS.API_KEY])) throw new Error("This backup has an API key but no API endpoint. Restore without the key.");
  } else {
    delete entries[SETTINGS.API_KEY];
    // Never send an existing credential to a different provider after importing its endpoint.
    if (endpointChanged) entries[SETTINGS.API_KEY] = JSON.stringify("");
  }
  await browser.storage.local.set(entries);
  return { apiKeyCleared: endpointChanged && !(restoreApiKey && backup.hasApiKey) };
}
