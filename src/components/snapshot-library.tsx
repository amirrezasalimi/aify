import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Stack, Text, TextInput } from "@mantine/core";
import { browser } from "wxt/browser";
import { sendMessage } from "../utils/messaging";
import { parseSnapshot, SNAPSHOT_PREFIX, snapshotDocument, snapshotHeight, snapshotKey, snapshotPagePath, snapshotText, type SavedSnapshot } from "../utils/snapshots";
import { fetchSnapshotLinkPreview, fetchSnapshotPreviewImage, type SnapshotLinkPreview } from "../utils/snapshot-link-preview";

function useSnapshots() {
  const [items, setItems] = useState<SavedSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let disposed = false;
    const changed = new Set<string>();
    const parse = ([key, value]: [string, unknown]) => {
      const item = parseSnapshot(value);
      return item && snapshotKey(item.id) === key ? [item] : [];
    };
    const listener: Parameters<typeof browser.storage.onChanged.addListener>[0] = (changes, area) => {
      if (area !== "local") return;
      const entries = Object.entries(changes).filter(([key]) => key.startsWith(SNAPSHOT_PREFIX));
      if (!entries.length) return;
      const keys = new Set(entries.map(([key]) => key));
      for (const key of keys) changed.add(key);
      const next = entries.flatMap(([key, change]) => parse([key, change.newValue]));
      setItems((current) => [...current.filter(({ id }) => !keys.has(snapshotKey(id))), ...next]);
    };
    browser.storage.onChanged.addListener(listener);
    void browser.storage.local.get(null).then((entries) => {
      if (disposed) return;
      const saved = Object.entries(entries).filter(([key]) => key.startsWith(SNAPSHOT_PREFIX) && !changed.has(key)).flatMap(parse);
      setItems((current) => [...current, ...saved]);
    }).catch(() => { if (!disposed) setError("Could not load saved snapshots."); })
      .finally(() => { if (!disposed) setLoading(false); });
    return () => { disposed = true; browser.storage.onChanged.removeListener(listener); };
  }, []);
  return { items, loading, error };
}

function LinkPreview({ href }: { href: string }) {
  const [state, setState] = useState<{ loading?: boolean; error?: string; preview?: SnapshotLinkPreview }>({});
  const [image, setImage] = useState<{ loading?: boolean; error?: boolean; blob?: Blob }>({});
  const [imageUrl, setImageUrl] = useState<string>();
  useEffect(() => {
    if (!image.blob) { setImageUrl(undefined); return; }
    const objectUrl = URL.createObjectURL(image.blob);
    setImageUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [image.blob]);
  if (state.preview) {
    const { title, description, site, image: remoteImage } = state.preview;
    return <div className="mt-1 space-y-1 rounded border border-neutral-200 p-2 text-xs">
      {imageUrl && <img src={imageUrl} alt="" onError={() => setImage({ error: true })} className="max-h-36 max-w-full rounded object-contain" />}
      {site && <Text size="xs" c="dimmed">{site}</Text>}
      {title && <Text size="sm" fw={600}>{title}</Text>}
      {description && <Text size="xs">{description}</Text>}
      {remoteImage && !image.blob && <Button size="compact-xs" variant="subtle" loading={image.loading} onClick={(event) => {
        if (!event.nativeEvent.isTrusted) return;
        setImage({ loading: true });
        void fetchSnapshotPreviewImage(remoteImage).then((blob) => setImage({ blob }), () => setImage({ error: true }));
      }}>{image.error ? "Retry preview image" : "Load preview image"}</Button>}
      {image.error && <Text size="xs" c="dimmed" role="status">Could not load the preview image.</Text>}
    </div>;
  }
  return <>
    <Button size="compact-xs" variant="light" loading={state.loading} onClick={(event) => {
      if (!event.nativeEvent.isTrusted) return;
      setState({ loading: true });
      void fetchSnapshotLinkPreview(href).then((preview) => setState({ preview }), (error: unknown) => setState({
        error: error instanceof Error && !(error instanceof TypeError) ? error.message : "Could not fetch this preview. The site may redirect or block requests.",
      }));
    }}>{state.error ? "Retry preview" : "Load preview"}</Button>
    {state.error && <Text size="xs" c="dimmed" role="status">{state.error}</Text>}
  </>;
}

function SnapshotTile({ snapshot }: { snapshot: SavedSnapshot }) {
  const frame = useMemo(() => snapshotDocument(snapshot), [snapshot]);
  const width = snapshot.visual?.width ?? snapshot.width;
  const height = snapshot.visual?.height ?? snapshotHeight(snapshot) ?? 608;
  const preview = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);

  useEffect(() => {
    if (!preview.current) return;
    const observer = new ResizeObserver(([{ contentRect }]) => {
      setScale(contentRect.width / width);
    });
    observer.observe(preview.current);
    return () => observer.disconnect();
  }, [width]);

  return <li className="group mb-3 inline-block w-full break-inside-avoid overflow-hidden rounded-lg border border-neutral-200 align-top">
    <div ref={preview} className="relative max-h-96 w-full overflow-hidden bg-neutral-100" style={{ aspectRatio: width / height }}>
      {scale > 0 && <iframe title={`Preview of ${snapshot.title}`} srcDoc={frame} sandbox="" referrerPolicy="no-referrer" loading="lazy" tabIndex={-1} aria-hidden="true" inert
        className="pointer-events-none absolute top-0 left-0 block origin-top-left max-w-none border-0 bg-white" style={{ width, height, transform: `scale(${scale})` }} />}
      <div className="absolute right-2 bottom-2 [@media(hover:hover)]:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100">
        <Button component="a" href={snapshotPagePath(snapshot.id)} size="compact-xs" radius="sm" aria-label={`Open ${snapshot.title}`}>Open</Button>
      </div>
    </div>
  </li>;
}

function SnapshotDetail({ snapshot, onDelete, fullPage }: { snapshot: SavedSnapshot; onDelete: () => Promise<void>; fullPage: boolean }) {
  const frame = useMemo(() => snapshotDocument(snapshot), [snapshot]);
  const height = snapshot.visual?.height ?? snapshotHeight(snapshot);
  const width = snapshot.visual?.width ?? snapshot.width;
  const [status, setStatus] = useState<string>();
  const [confirmDelete, setConfirmDelete] = useState(false);
  return <Stack gap="xs">
    <Text component="h2" fw={600} className="break-words">{snapshot.title}</Text>
    <Text size="xs" className="break-all">Original page: <a className="underline" href={snapshot.source} target="_blank" rel="noopener noreferrer">{snapshot.source}</a></Text>
    <div className="flex flex-wrap gap-2">
      {!fullPage && <Button size="compact-xs" variant="light" onClick={(event) => {
        if (event.nativeEvent.isTrusted) void sendMessage("openSnapshotLibrary", { id: snapshot.id }).catch(() => setStatus("Could not open the snapshot page."));
      }}>Open at original size</Button>}
      {fullPage && <Button size="compact-xs" variant="light" onClick={(event) => {
        if (!event.nativeEvent.isTrusted) return;
        void navigator.clipboard.writeText(browser.runtime.getURL(snapshotPagePath(snapshot.id)))
          .then(() => setStatus("Snapshot link copied. It opens in this browser profile."), () => setStatus("Could not copy the snapshot link."));
      }}>Copy snapshot link</Button>}
      <Button size="compact-xs" variant="light" onClick={(event) => {
        if (!event.nativeEvent.isTrusted) return;
        if (!navigator.clipboard) { setStatus("Clipboard is unavailable here. Open the full library to copy."); return; }
        void navigator.clipboard.writeText(snapshotText(snapshot)).then(() => setStatus("Text and links copied."), () => setStatus("Could not copy text and links."));
      }}>Copy text and links</Button>
      <Button size="compact-xs" variant="subtle" color="red" onClick={(event) => {
        if (!event.nativeEvent.isTrusted) return;
        if (!confirmDelete) { setConfirmDelete(true); return; }
        void onDelete().catch(() => setStatus("Could not delete this snapshot."));
      }}>{confirmDelete ? "Confirm delete" : "Delete"}</Button>
      {confirmDelete && <Button size="compact-xs" variant="default" onClick={() => setConfirmDelete(false)}>Cancel</Button>}
    </div>
    {status && <Text size="xs" role="status">{status}</Text>}
    <Text size="xs" c="dimmed">Captured size: {Number(width.toFixed(2))}{height !== undefined ? ` × ${Number(height.toFixed(2))}` : " wide"} px</Text>
    <div className="w-full min-w-0 overflow-x-auto">
      <iframe title={`Snapshot of ${snapshot.title}`} srcDoc={frame} sandbox="allow-popups allow-popups-to-escape-sandbox" referrerPolicy="no-referrer"
        width={Math.ceil(width)} height={height === undefined ? undefined : Math.ceil(height)}
        className="block rounded bg-white ring-1 ring-inset ring-neutral-200"
        style={{ width, minWidth: width, maxWidth: width, height: height ?? "min(65vh, 38rem)", minHeight: height, maxHeight: height }} />
    </div>
    {!!snapshot.links.length && <Stack gap="xs">
      <Text component="h3" size="sm" fw={600}>Links ({snapshot.links.length})</Text>
      <Text size="xs" c="dimmed">{fullPage ? "Load a preview to fetch metadata from that site. Some sites block preview requests." : "Open the snapshot page to load link previews."}</Text>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))] items-start gap-3">
        {snapshot.links.map(({ label, url }) => <li key={url} className="min-w-0 space-y-2 rounded-md border border-neutral-200 p-3 [overflow-wrap:anywhere]">
          <a href={url} target="_blank" rel="noopener noreferrer" title={url} className="block text-sm font-medium underline">{label || url}</a>
          {label && <Text size="xs" c="dimmed">{new URL(url).hostname}</Text>}
          {fullPage && <div><LinkPreview href={url} /></div>}
        </li>)}
      </ul>
    </Stack>}
  </Stack>;
}

export function SnapshotLibrary({ fullPage = false }: { fullPage?: boolean }) {
  const { items, loading, error: loadError } = useSnapshots();
  const [selectedId, setSelectedId] = useState<string>();
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string>();
  // Continue to honor bookmarks created with the original hash-based route.
  const detailId = fullPage ? new URLSearchParams(location.search).get("id") ?? location.hash.slice(1) : selectedId;
  const selected = items.find(({ id }) => id === detailId);
  const filter = query.trim().toLowerCase();
  const list = items.filter(({ title, source }) => !filter || `${title} ${source}`.toLowerCase().includes(filter)).sort((a, b) => b.createdAt - a.createdAt);

  const closeDetail = () => {
    if (fullPage) location.assign(snapshotPagePath());
    else setSelectedId(undefined);
  };

  return <Stack gap="sm" className={`min-w-0 ${fullPage && !detailId ? "mx-auto w-full max-w-6xl" : ""}`}>
    <div className="flex flex-wrap gap-2">
      {!fullPage && <Button size="xs" variant="light" onClick={(event) => {
        if (event.nativeEvent.isTrusted) void sendMessage("openSnapshotLibrary", undefined).catch(() => setError("Could not open the full library."));
      }}>Open full library</Button>}
      {detailId && <Button size="xs" variant="default" onClick={closeDetail}>All snapshots</Button>}
    </div>
    {(error || loadError) && <Alert color="red" role="alert">{error ?? loadError}</Alert>}
    {selected ? <SnapshotDetail key={selected.id} snapshot={selected} fullPage={fullPage} onDelete={async () => {
      await browser.storage.local.remove(snapshotKey(selected.id));
      closeDetail();
    }} /> : detailId ? <Text size="sm" c="dimmed">{loading ? "Loading snapshot…" : "This snapshot was not found."}</Text> : <>
      {items.length > 0 && <TextInput size="xs" label="Find snapshots" value={query} onChange={(event) => setQuery(event.currentTarget.value)} />}
      {loading ? <Text size="sm" c="dimmed">Loading snapshots…</Text> : !list.length && <Text size="sm" c="dimmed">
        {filter ? "No matching snapshots." : "No saved snapshots. Use Capture snapshot in Aify on a webpage."}
      </Text>}
      {fullPage ? <ul role="list" className="columns-[17rem] gap-3">
        {list.map((item) => <SnapshotTile key={item.id} snapshot={item} />)}
      </ul> : <ul className="grid grid-cols-1 gap-2 lg:grid-cols-2">
        {list.map((item) => <li key={item.id}>
          <button type="button" onClick={() => setSelectedId(item.id)} className="block w-full rounded border border-neutral-200 px-3 py-2 text-start hover:border-blue-500">
            <span className="block break-words text-sm font-medium">{item.title}</span>
            <span className="block break-all text-xs">{new URL(item.source).hostname} · {new Date(item.createdAt).toLocaleDateString()} · {item.links.length} links</span>
          </button>
        </li>)}
      </ul>}
    </>}
  </Stack>;
}
