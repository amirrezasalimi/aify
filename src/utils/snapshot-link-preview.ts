import { browser } from "wxt/browser";
import { snapshotLink } from "./snapshots";

export type SnapshotLinkPreview = { title?: string; description?: string; site?: string; image?: string };

async function requestSite(url: URL) {
  const allowed = await browser.permissions.request({ origins: [`${url.protocol}//${url.hostname}/*`] });
  if (!allowed) throw new Error("Permission to fetch the preview was not granted.");
}

function fetchResource(url: URL, accept: string) {
  return fetch(url, {
    credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", signal: AbortSignal.timeout(10_000),
    headers: { Accept: accept },
  });
}

async function readImage(url: URL) {
  const response = await fetchResource(url, "image/*");
  const type = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (!response.ok || !response.body || !type || !/^image\/(?:jpeg|png|gif|webp|avif)$/.test(type)) {
    await response.body?.cancel();
    throw new Error("This site did not return a supported preview image.");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > 2 * 1024 * 1024) throw new Error("This preview image is too large.");
      chunks.push(new Uint8Array(chunk.value));
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return new Blob(chunks, { type });
}

export async function fetchSnapshotPreviewImage(href: string) {
  const url = snapshotLink(href);
  if (!url) throw new Error("This preview image has an invalid URL.");
  await requestSite(url);
  return readImage(url);
}

export async function fetchSnapshotLinkPreview(href: string): Promise<SnapshotLinkPreview> {
  const url = snapshotLink(href);
  if (!url) throw new Error("This link is not a web page.");
  await requestSite(url);
  const response = await fetchResource(url, "text/html,application/xhtml+xml");
  if (!response.ok || !response.body || !/^(text\/html|application\/xhtml\+xml)\b/i.test(response.headers.get("content-type") ?? "")) {
    await response.body?.cancel();
    throw new Error("No page metadata is available for this link.");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const limit = 384 * 1024;
  let size = 0;
  let html = "";
  try {
    while (size < limit) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const bytes = chunk.value.subarray(0, limit - size);
      size += bytes.length;
      html += decoder.decode(bytes, { stream: true });
      if (/<\/head\s*>/i.test(html)) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  html += decoder.decode();
  // Template content is inert: parsing does not load third-party subresources.
  const template = document.createElement("template");
  template.innerHTML = html;
  const values = new Map<string, string>();
  for (const meta of template.content.querySelectorAll("meta[content]")) {
    const key = (meta.getAttribute("property") ?? meta.getAttribute("name"))?.toLowerCase();
    const value = meta.getAttribute("content")?.trim();
    if (key && value && !values.has(key)) values.set(key, value);
  }
  const title = (values.get("og:title") ?? values.get("twitter:title") ?? template.content.querySelector("title")?.textContent?.trim())?.slice(0, 300);
  const description = (values.get("og:description") ?? values.get("twitter:description") ?? values.get("description"))?.slice(0, 600);
  const site = values.get("og:site_name")?.slice(0, 120);
  const rawImage = values.get("og:image:secure_url") ?? values.get("og:image") ?? values.get("og:image:url") ?? values.get("twitter:image");
  const image = rawImage && snapshotLink(rawImage, url.href)?.href;
  if (!title && !description && !image && !site) throw new Error("No page metadata is available for this link.");
  return { title, description, site, image };
}
