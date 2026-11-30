import { z } from "zod/v4";

export const SNAPSHOT_PREFIX = "aify:snapshot:";
export const snapshotKey = (id: string) => `${SNAPSHOT_PREFIX}${id}`;
export const snapshotPagePath = (id?: string): `/snapshots.html${string}` =>
  id && /^[0-9a-f]{32}$/.test(id) ? `/snapshots.html?id=${id}` : "/snapshots.html";
export const maxSnapshotBytes = 900_000;
export const maxSnapshotNodes = 2000;
export const snapshotTags = new Set("a abbr address article aside b bdi bdo blockquote br caption cite code dd del details div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark nav ol p pre q s samp section small span strong sub summary sup table tbody td tfoot th thead time tr u ul var wbr".split(" "));
export const snapshotLink = (value: string, base?: string) => {
  try {
    const url = new URL(value, base);
    if (/^https?:$/.test(url.protocol) && !url.username && !url.password) return url;
  } catch { /* Not a navigable web URL. */ }
};

const url = z.string().max(8192).refine((value) => !!snapshotLink(value));
const bitmap = z.string().max(300_000).regex(/^data:image\/(?:png|jpeg|webp);base64,[a-z\d+/=]+$/i);
const dimensions = z.object({ width: z.number().min(1).max(100_000), height: z.number().min(1).max(100_000) });
const node = z.union([
  z.object({ parent: z.number().int(), text: z.string().max(maxSnapshotBytes) }),
  z.object({ parent: z.number().int(), tag: z.string().refine((tag) => snapshotTags.has(tag)),
     style: z.string().max(24_000), backgroundImage: z.string().max(400_000).optional(), href: url.optional(), image: bitmap.optional(), alt: z.string().max(1000).optional(),
    colspan: z.number().int().min(1).max(1000).optional(), rowspan: z.number().int().min(0).max(65534).optional(), open: z.boolean().optional() }),
]);

export const snapshotSchema = z.object({
  version: z.literal(1), id: z.string().regex(/^[0-9a-f]{32}$/), title: z.string().min(1).max(160),
  source: url, createdAt: z.number().int().min(0).max(8.64e15), width: z.number().int().min(1).max(100_000),
  height: z.number().int().min(1).max(100_000).optional(),
  visual: dimensions.optional(), layout: dimensions.optional(),
  backdrop: z.string().max(100).optional(),
  text: z.string().max(maxSnapshotBytes),
  links: z.array(z.object({ url, label: z.string().max(500) })).max(maxSnapshotNodes),
  nodes: z.array(node).min(1).max(maxSnapshotNodes),
}).refine(({ nodes }) => nodes.every((item, index) => {
  if (index === 0) return item.parent === -1 && "tag" in item;
  if (item.parent < 0 || item.parent >= index) return false;
  const parent = nodes[item.parent];
  return parent && "tag" in parent;
}));

export type SavedSnapshot = z.infer<typeof snapshotSchema>;

export function parseSnapshot(value: unknown) {
  const result = snapshotSchema.safeParse(value);
  if (result.success && new TextEncoder().encode(JSON.stringify(result.data)).length <= maxSnapshotBytes) return result.data;
}

export function snapshotText(snapshot: SavedSnapshot) {
  return [snapshot.text, snapshot.links.map(({ label, url }) => label && label !== url ? `${label} — ${url}` : url).join("\n")].filter(Boolean).join("\n\n");
}

export function snapshotHeight(snapshot: SavedSnapshot) {
  if (snapshot.height !== undefined) return snapshot.height;
  // Earlier snapshots saved the computed root style but not its border-box height.
  const root = snapshot.nodes[0];
  if (!root || !("tag" in root)) return;
  const style = document.createElement("div").style;
  style.cssText = root.style;
  if (!/^\d+(?:\.\d+)?px$/.test(style.height)) return;
  const edges = style.boxSizing === "border-box" ? 0 :
    [style.paddingTop, style.paddingBottom, style.borderTopWidth, style.borderBottomWidth]
      .reduce((total, edge) => total + (/^\d+(?:\.\d+)?px$/.test(edge) ? parseFloat(edge) : 0), 0);
  return Math.min(100_000, Math.max(1, parseFloat(style.height) + edges));
}

export function snapshotDocument(snapshot: SavedSnapshot) {
  const template = document.createElement("template");
  const doc = template.content.ownerDocument;
  const nodes: Node[] = [];
  const layout = snapshot.layout ?? { width: snapshot.width, height: snapshotHeight(snapshot) };
  for (const item of snapshot.nodes) {
    let child: Node;
    if ("text" in item) child = doc.createTextNode(item.text);
    else {
      const element = doc.createElement(item.tag);
      element.style.cssText = item.style;
      if (item.parent === -1) {
        const style = element.style;
        // Computed min/max values from the original layout can override a fixed size.
        style.boxSizing = "border-box";
        style.width = style.minWidth = style.maxWidth = `${layout.width}px`;
        if (layout.height !== undefined) style.height = style.minHeight = style.maxHeight = `${layout.height}px`;
        style.margin = "0";
        style.float = "none";
        style.position = "relative";
        style.inset = "auto";
        if (style.display === "inline" || style.display === "contents") style.display = "inline-block";
      }
      if (item.backgroundImage) element.style.backgroundImage = item.backgroundImage;
      if (item.tag === "a" && item.href) {
        element.setAttribute("href", item.href);
        element.setAttribute("target", "_blank");
        element.setAttribute("rel", "noopener noreferrer");
      }
      if (item.tag === "img") {
        if (item.image) element.setAttribute("src", item.image);
        element.setAttribute("alt", item.alt ?? "");
      }
      if (item.open && item.tag === "details") element.setAttribute("open", "");
      if (item.colspan !== undefined) element.setAttribute("colspan", String(item.colspan));
      if (item.rowspan !== undefined) element.setAttribute("rowspan", String(item.rowspan));
      child = element;
    }
    (nodes[item.parent] ?? template.content).appendChild(child);
    nodes.push(child);
  }
  const body = doc.createElement("body");
  body.style.width = `${snapshot.width}px`;
  body.style.backgroundColor = snapshot.backdrop ?? "";
  const visual = snapshot.visual;
  if (visual && layout.height && (visual.width !== layout.width || visual.height !== layout.height)) {
    const viewport = doc.createElement("div");
    viewport.style.cssText = `width:${visual.width}px;height:${visual.height}px;overflow:clip`;
    const scene = doc.createElement("div");
    scene.style.cssText = `width:${layout.width}px;height:${layout.height}px;transform-origin:top left;transform:scale(${visual.width / layout.width},${visual.height / layout.height})`;
    scene.append(template.content);
    viewport.append(scene);
    body.append(viewport);
  } else body.append(template.content);
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"><style>html,body{margin:0;text-size-adjust:none;-webkit-text-size-adjust:none}</style></head>${body.outerHTML}</html>`;
}
