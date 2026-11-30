import { useRef, useState } from "react";
import { Alert, Button, Checkbox, Divider, Stack, Text } from "@mantine/core";
import { IconDownload, IconUpload } from "@tabler/icons-react";
import { exportBackup, readBackup, restoreBackup, type BackupPreview } from "../utils/backup";

type PendingBackup = BackupPreview & { filename: string };

export function BackupSettings() {
  const [includeApiKey, setIncludeApiKey] = useState(false);
  const [restoreApiKey, setRestoreApiKey] = useState(false);
  const [pending, setPending] = useState<PendingBackup>();
  const [busy, setBusy] = useState<"export" | "read" | "restore">();
  const [status, setStatus] = useState<{ error?: boolean; text: string }>();
  const fileHost = useRef<HTMLSpanElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  async function download() {
    setBusy("export");
    setStatus(undefined);
    try {
      const url = URL.createObjectURL(await exportBackup(includeApiKey));
      try {
        // Keep the object URL out of the host page's DOM in the in-page UI.
        const link = document.createElement("a");
        link.href = url;
        link.download = `aify-backup-${new Date().toISOString().slice(0, 10)}.json`;
        link.click();
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 30_000);
      }
    } catch {
      setStatus({ error: true, text: "Could not export the backup. Try again." });
    } finally {
      setBusy(undefined);
    }
  }

  async function open(file: File) {
    setBusy("read");
    setStatus(undefined);
    setPending(undefined);
    setRestoreApiKey(false);
    try {
      setPending({ ...await readBackup(file), filename: file.name });
    } catch (error) {
      setStatus({ error: true, text: error instanceof Error ? error.message : "Could not open the backup." });
    } finally {
      setBusy(undefined);
    }
  }

  function chooseFile() {
    if (!fileHost.current) return;
    if (!fileInput.current) {
      // In-page settings are rendered in an open shadow root. Keep the selected
      // File out of that tree so page scripts cannot read it from input.files.
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ".json,application/json";
      input.addEventListener("change", (event) => {
        const file = input.files?.[0];
        input.value = "";
        if (event.isTrusted && file) void open(file);
      });
      fileHost.current.attachShadow({ mode: "closed" }).append(input);
      fileInput.current = input;
    }
    fileInput.current.click();
  }

  async function restore() {
    if (!pending) return;
    setBusy("restore");
    setStatus(undefined);
    try {
      const { apiKeyCleared } = await restoreBackup(pending, restoreApiKey);
      setPending(undefined);
      setStatus({ text: apiKeyCleared ? "Backup imported. The API endpoint changed, so the saved API key was cleared." : "Backup imported successfully." });
    } catch (error) {
      setStatus({ error: true, text: error instanceof Error ? error.message : "Could not import the backup." });
    } finally {
      setBusy(undefined);
    }
  }

  return <Stack component="section" aria-label="Backup and restore" gap="xs" className="min-w-0">
    <Divider />
    <Text component="h2" size="sm" fw={600}>Backup and restore</Text>
    <Text size="xs" c="dimmed">Export settings, agents, Quick Actions, block rules and counts, snapshots, and history to a JSON file. Backups are not encrypted and may contain private content. Only import files you trust.</Text>
    <Checkbox size="xs" label="Include API key in the export" checked={includeApiKey} disabled={!!busy}
      onChange={(event) => { if (event.nativeEvent.isTrusted) setIncludeApiKey(event.currentTarget.checked); }} />
    <div className="flex flex-wrap gap-2">
      <Button size="xs" variant="light" leftSection={<IconDownload size={15} />} disabled={!!busy} loading={busy === "export"}
        onClick={(event) => { if (event.nativeEvent.isTrusted) void download(); }}>Export backup</Button>
      <Button size="xs" variant="default" leftSection={<IconUpload size={15} />} disabled={!!busy} loading={busy === "read"}
        onClick={(event) => { if (event.nativeEvent.isTrusted) chooseFile(); }}>Import backup</Button>
      <span ref={fileHost} hidden />
    </div>
    {pending && <Alert color="yellow" title="Confirm import">
      <Stack gap="xs">
        <Text size="xs" className="break-all">{pending.filename} · {pending.settingsCount} settings and data entries · {pending.chatCount} chats · {pending.snapshotCount} snapshots</Text>
        <Text size="xs">Matching settings, chats, and snapshots will be overwritten. Data not in this file will be kept. If the provider changes and no API key is imported, the current key will be cleared.</Text>
        {pending.hasApiKey && <Checkbox size="xs" label="Restore the API key from this file" checked={restoreApiKey} disabled={!!busy}
          onChange={(event) => { if (event.nativeEvent.isTrusted) setRestoreApiKey(event.currentTarget.checked); }} />}
        <div className="flex flex-wrap gap-2">
          <Button size="compact-xs" disabled={!!busy} loading={busy === "restore"} onClick={(event) => {
            if (event.nativeEvent.isTrusted) void restore();
          }}>Confirm import</Button>
          <Button size="compact-xs" variant="default" disabled={!!busy} onClick={() => { setPending(undefined); setStatus(undefined); }}>Cancel</Button>
        </div>
      </Stack>
    </Alert>}
    {status && <Alert color={status.error ? "red" : "green"} role={status.error ? "alert" : "status"}>{status.text}</Alert>}
  </Stack>;
}
