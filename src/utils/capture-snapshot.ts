import { newChatId } from "./chat-history";
import { sendMessage } from "./messaging";
import { maxSnapshotBytes, maxSnapshotNodes, snapshotLink, snapshotTags, type SavedSnapshot } from "./snapshots";

const excluded = "script,style,noscript,template,iframe,frame,object,embed,link,meta,input,textarea,select,[contenteditable]:not([contenteditable='false']),[hidden],text-transformer-ui";
const properties = (`display visibility direction writing-mode box-sizing width height min-width min-height max-width max-height
  margin padding border border-radius outline outline-offset background-color background-position background-size background-repeat background-origin background-clip background-blend-mode
  color opacity box-shadow text-shadow font-family font-size font-style font-weight font-variant line-height letter-spacing word-spacing
  text-align text-indent text-transform text-decoration white-space overflow-wrap word-break vertical-align list-style-type list-style-position
  position top right bottom left z-index float clear overflow overflow-x overflow-y object-fit object-position aspect-ratio transform transform-origin
  flex flex-direction flex-wrap justify-content align-items align-content align-self order gap grid-template-columns grid-template-rows grid-auto-flow
  grid-auto-columns grid-auto-rows grid-column grid-row justify-items justify-self border-collapse border-spacing table-layout caption-side`).split(/\s+/);

function styles(computed: CSSStyleDeclaration, root: boolean) {
  const style = document.createElement("span").style;
  for (const property of properties) {
    const value = computed.getPropertyValue(property);
    if (value && !/url\(|image-set\(|var\(/i.test(value)) style.setProperty(property, value);
  }
  if (root) {
    style.margin = "0";
    style.position = "relative";
    style.inset = "auto";
    style.transform = "none";
  } else if (computed.position === "fixed" || computed.position === "sticky") {
    style.position = "relative";
    style.inset = "auto";
  }
  return style.cssText;
}

function saveBitmap(image: CanvasImageSource, width: number, height: number, x = 0, y = 0) {
  if (!width || !height) return;
  try {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) return;
    for (const size of [1000, 640, 320]) {
      const scale = Math.min(1, size / Math.max(width, height));
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      context.drawImage(image, x, y, width, height, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL("image/webp", 0.8);
      if (data.length <= 120_000 && /^data:image\/(webp|png);base64,/.test(data)) return data;
    }
  } catch { /* Cross-origin or protected pixels are unavailable. */ }
}

const cssUrl = /url\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^\s()]+))\s*\)/gi;

async function copyImage(value: string, signal: AbortSignal) {
  const webUrl = snapshotLink(value);
  if (!webUrl && !/^data:image\/(?:png|jpeg|webp|gif|avif);base64,[a-z\d+/=]+$/i.test(value)) return;
  if (value.length > (webUrl ? 8192 : 300_000)) return;
  if (signal.aborted) return;
  const image = new Image();
  // Only embed pixels the browser permits us to read. Do not send cross-origin credentials.
  image.crossOrigin = "anonymous";
  image.referrerPolicy = "no-referrer";
  return new Promise<string | undefined>((resolve) => {
    const finish = (data?: string) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      image.onload = image.onerror = null;
      image.removeAttribute("src");
      resolve(data);
    };
    const cancel = () => finish();
    const timer = window.setTimeout(cancel, 2500);
    signal.addEventListener("abort", cancel, { once: true });
    image.onload = () => finish(saveBitmap(image, image.naturalWidth, image.naturalHeight));
    image.onerror = cancel;
    image.src = webUrl?.href ?? value;
  });
}

function ancestorBackdrop(root: Element) {
  const layer = document.createElement("canvas");
  layer.width = layer.height = 1;
  const context = layer.getContext("2d");
  if (!context) return;
  const colors: string[] = [];
  for (let ancestor: Element | null = root.parentElement ?? (root.getRootNode() instanceof ShadowRoot ? (root.getRootNode() as ShadowRoot).host : null); ancestor;) {
    colors.push(getComputedStyle(ancestor).backgroundColor);
    const tree = ancestor.getRootNode();
    ancestor = ancestor.parentElement ?? (tree instanceof ShadowRoot ? tree.host : null);
  }
  for (const color of colors.reverse()) {
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
  }
  const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
  if (a) return `rgba(${r}, ${g}, ${b}, ${a / 255})`;
}

type ElementEntry = Extract<SavedSnapshot["nodes"][number], { tag: string }>;
type MissingImage = { entry: ElementEntry; node: Element; src?: string };

function visibleImageRect(node: MissingImage["node"]) {
  const rect = node.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2 || rect.left < 0 || rect.top < 0 || rect.right > innerWidth || rect.bottom > innerHeight) return;
  // Don't copy an overlay or spill outside a clipped image.
  for (const [x, y] of [[0.15, 0.15], [0.85, 0.15], [0.5, 0.5], [0.15, 0.85], [0.85, 0.85]]) {
    const hit = node.getRootNode();
    if (!(hit instanceof Document || hit instanceof ShadowRoot) || hit.elementFromPoint(rect.left + rect.width * x, rect.top + rect.height * y) !== node) return;
  }
  return rect;
}

async function captureVisibleImages(images: MissingImage[], signal: AbortSignal, hidePicker: (hidden: boolean) => void) {
  const output = new Map<ElementEntry, string>();
  if (!images.length || signal.aborted || document.visibilityState !== "visible" || (visualViewport?.scale ?? 1) !== 1) return output;
  hidePicker(true);
  try {
    // Allow one paint without the selection outline before taking the screenshot.
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    if (signal.aborted || document.visibilityState !== "visible") return output;
    const width = innerWidth, height = innerHeight;
    const candidates = images.flatMap(({ node, entry }) => {
      const rect = visibleImageRect(node);
      return rect ? [{ node, entry, rect }] : [];
    });
    if (!candidates.length) return output;
    const screenshot = await sendMessage("captureSnapshotViewport", { expectedUrl: location.href });
    if (!screenshot || signal.aborted || width !== innerWidth || height !== innerHeight || document.visibilityState !== "visible") return output;
    const png = screenshot.match(/^data:image\/png;base64,([a-z\d+/=]+)$/i)?.[1];
    if (!png) return output;
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(png), (char) => char.charCodeAt(0))], { type: "image/png" }));
    try {
      const sx = bitmap.width / width, sy = bitmap.height / height;
      for (const { node, entry, rect } of candidates) {
        const current = visibleImageRect(node);
        if (!current || current.x !== rect.x || current.y !== rect.y || current.width !== rect.width || current.height !== rect.height) continue;
        const data = saveBitmap(bitmap, rect.width * sx, rect.height * sy, rect.x * sx, rect.y * sy);
        if (data) output.set(entry, data);
      }
    } finally { bitmap.close(); }
  } catch { /* If capture is unavailable, keep whichever images were copied directly. */ }
  finally { hidePicker(false); }
  return output;
}

export async function captureSnapshot(root: Element, label: string, signal: AbortSignal, hidePicker: (hidden: boolean) => void): Promise<SavedSnapshot> {
  const source = snapshotLink(location.href);
  if (!source || source.href.length > 8192 || !root.isConnected) throw new Error("The selected area is no longer available.");
  const nodes: SavedSnapshot["nodes"] = [];
  const links = new Map<string, string>();
  const text: string[] = [];
  const backgrounds: { entry: ElementEntry; node: Element; value: string }[] = [];
  const missing: MissingImage[] = [];
  const directImages = new Map<ElementEntry, string>();
  let storedChars = 0;
  const add = (item: SavedSnapshot["nodes"][number]) => {
    storedChars += JSON.stringify(item).length;
    if (nodes.length >= maxSnapshotNodes || storedChars > maxSnapshotBytes) throw new Error("This area is too large to save. Select a smaller area.");
    return nodes.push(item) - 1;
  };
  function visit(node: Node, parent: number, depth: number) {
    if (depth > 100) throw new Error("This area is too deeply nested. Select a smaller area.");
    if (node.nodeType === Node.TEXT_NODE && node.nodeValue) {
      add({ parent, text: node.nodeValue });
      text.push(node.nodeValue);
      return;
    }
    if (!(node instanceof Element) || node.matches(excluded)) return;
    const computed = getComputedStyle(node);
    if (computed.display === "none" || computed.visibility === "hidden" || computed.visibility === "collapse") return;
    const isBlock = !computed.display.startsWith("inline") && computed.display !== "contents";
    const canvas = node instanceof HTMLCanvasElement;
    const image = node instanceof HTMLImageElement;
    const tag = canvas || image ? "img" : snapshotTags.has(node.localName) ? node.localName : "span";
    const href = tag === "a" && node.hasAttribute("href") ? snapshotLink(node.getAttribute("href")!, node.baseURI)?.href : undefined;
    const validHref = href && href.length <= 8192 ? href : undefined;
    if (validHref && !links.has(validHref)) links.set(validHref, (node.textContent?.trim() || node.getAttribute("aria-label") || node.querySelector("img")?.alt || "").slice(0, 500));
    const entry: ElementEntry = { parent, tag, style: styles(computed, parent === -1), href: validHref };
    if (computed.backgroundImage !== "none") backgrounds.push({ entry, node, value: computed.backgroundImage });
    if (image || canvas) {
      entry.alt = (image ? node.alt : node.getAttribute("aria-label") ?? "Canvas").slice(0, 1000);
      const data = image ? saveBitmap(node, node.naturalWidth, node.naturalHeight) : saveBitmap(node, node.width, node.height);
      if (data) directImages.set(entry, data);
      else missing.push({ entry, node, src: image ? node.currentSrc || (node.hasAttribute("src") ? node.src : undefined) : undefined });
    }
    if (node instanceof HTMLTableCellElement) { entry.colspan = node.colSpan; entry.rowspan = node.rowSpan; }
    if (node instanceof HTMLDetailsElement) entry.open = node.open;
    const index = add(entry);
    if (isBlock || tag === "br") text.push("\n");
    const children = node instanceof HTMLSlotElement ? node.assignedNodes({ flatten: true }) : [];
    for (const child of children.length ? children : Array.from((node.shadowRoot ?? node).childNodes)) visit(child, index, depth + 1);
    if (isBlock) text.push("\n");
  }
  visit(root, -1, 0);
  if (!nodes.length) throw new Error("Nothing in this area could be saved.");
  const heading = root.matches("h1,h2,h3") ? root : root.querySelector("h1,h2,h3");
  const rect = root.getBoundingClientRect();
  const dimensions = (width: number, height: number) => ({
    width: Math.min(100_000, Math.max(1, width)),
    height: Math.min(100_000, Math.max(1, height)),
  });
  // The viewport rectangle includes CSS zoom/transforms; layout dimensions do not.
  const visual = dimensions(rect.width, rect.height);
  const layout = root instanceof HTMLElement
    ? dimensions(root.offsetWidth || rect.width, root.offsetHeight || rect.height)
    : visual;
  const snapshot: SavedSnapshot = {
    version: 1, id: newChatId(), title: (heading?.textContent?.trim() || document.title.trim() || label).slice(0, 160),
    source: source.href, createdAt: Date.now(),
    width: Math.ceil(visual.width), height: Math.ceil(visual.height), visual, layout,
    backdrop: ancestorBackdrop(root),
    text: text.join("").replace(/[^\S\n]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim(), nodes,
    links: Array.from(links, ([url, label]) => ({ url, label })),
  };
  let remaining = maxSnapshotBytes - new TextEncoder().encode(JSON.stringify(snapshot)).length;
  if (remaining < 0) throw new Error("This area is too large to save. Select a smaller area.");
  const images = new Map<string, Promise<string | undefined>>();
  const queueImage = (url: string) => { if (url && !images.has(url) && images.size < 24) images.set(url, copyImage(url, signal)); };
  for (const { src } of missing) if (src) queueImage(src);
  const keyFor = (_match: string, double?: string, single?: string, bare?: string) => (double ?? single ?? bare ?? "").replace(/\\([\\"'])/g, "$1");
  for (const { value } of backgrounds) {
    for (const match of value.matchAll(cssUrl)) {
      const url = keyFor(match[0], match[1], match[2], match[3]);
      queueImage(url);
    }
  }
  const copied = new Map(await Promise.all([...images].map(async ([url, data]) => [url, await data] as const)));
  signal.throwIfAborted();
  const unresolved = missing.filter(({ src }) => !src || !copied.get(src));
  // For decorative, empty boxes the painted crop can stand in for the CSS image
  // without baking text or interactive content into the background.
  for (const { entry, node, value } of backgrounds) {
    if (entry.tag === "img" || node.childElementCount || node.shadowRoot || node.textContent?.trim()) continue;
    if (Array.from(value.matchAll(cssUrl)).some((match) => !copied.get(keyFor(match[0], match[1], match[2], match[3])))) unresolved.push({ entry, node });
  }
  const visible = await captureVisibleImages(unresolved, signal, hidePicker);
  signal.throwIfAborted();
  for (const { entry, src } of missing) {
    const data = (src ? copied.get(src) : undefined) ?? visible.get(entry);
    if (data) directImages.set(entry, data);
  }
  for (const node of nodes) {
    if (!("tag" in node)) continue;
    const data = directImages.get(node);
    if (!data) continue;
    const bytes = data.length + 48;
    if (bytes > remaining) continue;
    node.image = data;
    if (visible.has(node) && node.style.length < 23_900) node.style += " object-fit: fill; object-position: center;";
    remaining -= bytes;
  }
  for (const { entry, value } of backgrounds) {
    const render = (includeImages: boolean) => value.replace(cssUrl, (...groups) => {
      const data = includeImages && copied.get(keyFor(groups[0], groups[1], groups[2], groups[3]));
      // A transparent image keeps background layer indices stable, including image-set().
      return data ? `url("${data}")` : "linear-gradient(transparent, transparent)";
    });
    const crop = entry.tag !== "img" ? visible.get(entry) : undefined;
    for (const backgroundImage of [crop ? `url("${crop}")` : render(true), render(true), render(false)]) {
      const bytes = new TextEncoder().encode(JSON.stringify({ backgroundImage })).length;
      if (backgroundImage.length <= 400_000 && bytes <= remaining) {
        entry.backgroundImage = backgroundImage;
        remaining -= bytes;
        if (crop && backgroundImage === `url("${crop}")`) {
          entry.style += " background-size: 100% 100%; background-position: center; background-repeat: no-repeat; background-origin: border-box;";
        }
        break;
      }
    }
  }
  return snapshot;
}
