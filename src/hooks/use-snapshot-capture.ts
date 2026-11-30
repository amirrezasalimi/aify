import { useEffect, useRef, useState } from "react";
import { browser } from "wxt/browser";
import type { PickPageAttachment } from "../utils/page-attachment";
import { parseSnapshot, snapshotKey } from "../utils/snapshots";

export function useSnapshotCapture(pick?: PickPageAttachment) {
  const active = useRef<AbortController | null>(null);
  const [picking, setPicking] = useState(false);
  const [status, setStatus] = useState<{ error?: boolean; text: string }>();
  useEffect(() => () => active.current?.abort(), []);

  async function capture(onSaved?: (id: string) => void) {
    if (!pick || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setPicking(true);
    setStatus(undefined);
    try {
      const result = await pick(controller.signal, "snapshot");
      if (!result || controller.signal.aborted) return;
      const snapshot = parseSnapshot(result.snapshot);
      if (!snapshot) throw new Error("Could not read the captured area.");
      try { await browser.storage.local.set({ [snapshotKey(snapshot.id)]: snapshot }); }
      catch { throw new Error("Could not save the snapshot. Extension storage may be full; delete an older snapshot and try again."); }
      setStatus({ text: "Snapshot saved." });
      onSaved?.(snapshot.id);
    } catch (error) {
      if (!controller.signal.aborted) setStatus({ error: true, text: error instanceof Error ? error.message : "Could not capture this area." });
    } finally {
      active.current = null;
      setPicking(false);
    }
  }

  return { capture, picking, status, dismiss: () => setStatus(undefined), cancel: () => active.current?.abort() };
}
