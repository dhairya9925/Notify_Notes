import { api } from "./api";
import type { DrawingBlob } from "./types";

export const NOTIFY_BLOB_SCHEME = "notify-blob://";
const MAX_UNCOMPRESSED_BLOB_BYTES = 1024 * 1024; // 1 MiB threshold before optional WebP resize

export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function utf8ToBase64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text));
}

export function base64ToUtf8(b64: string): string {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export function blobToDataUrl(blob: Pick<DrawingBlob, "mime_type" | "data_b64">): string {
  return `data:${blob.mime_type};base64,${blob.data_b64}`;
}

export function blobsToMap(blobs: DrawingBlob[]): Record<string, DrawingBlob> {
  const map: Record<string, DrawingBlob> = {};
  for (const blob of blobs) {
    map[blob.blob_id] = blob;
  }
  return map;
}

export function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("Could not read image file"));
    };
    reader.onerror = () => reject(reader.error ?? new Error("Failed reading image file"));
    reader.readAsDataURL(file);
  });
}

export async function maybeCompressDataUrl(
  dataUrl: string,
  mimeType: string,
  compressEnabled: boolean
): Promise<{ dataUrl: string; mimeType: string }> {
  const approxBytes = Math.ceil((dataUrl.length * 3) / 4);
  if (!compressEnabled || approxBytes <= MAX_UNCOMPRESSED_BLOB_BYTES) {
    return { dataUrl, mimeType };
  }
  if (!mimeType.startsWith("image/") || mimeType === "image/svg+xml" || mimeType === "image/gif") {
    return { dataUrl, mimeType };
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const maxDim = 1600;
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        resolve({ dataUrl, mimeType });
        return;
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const compressed = canvas.toDataURL("image/webp", 0.82);
      resolve({ dataUrl: compressed, mimeType: "image/webp" });
    };
    img.onerror = () => resolve({ dataUrl, mimeType });
    img.src = dataUrl;
  });
}

export async function saveImageFileBlob(
  itemId: string,
  file: File,
  compressLarge = true
): Promise<{ blob: DrawingBlob; markdownSnippet: string }> {
  const rawDataUrl = await readFileAsDataUrl(file);
  const rawMime = file.type || "image/png";
  const processed = await maybeCompressDataUrl(rawDataUrl, rawMime, compressLarge);
  const commaIdx = processed.dataUrl.indexOf(",");
  if (commaIdx < 0) {
    throw new Error("Invalid encoded image data");
  }
  const b64 = processed.dataUrl.slice(commaIdx + 1);
  const blobId = `img-${crypto.randomUUID()}`;
  const blob: DrawingBlob = {
    blob_id: blobId,
    item_id: itemId,
    mime_type: processed.mimeType,
    data_b64: b64,
    byte_size: Math.ceil((b64.length * 3) / 4),
  };
  await api.saveDrawingBlob(blob);

  const cleanAlt = (file.name || "Image")
    .replace(/\.[^.]+$/, "")
    .replace(/[\[\]()\r\n]/g, "")
    .trim() || "Image";

  return {
    blob,
    markdownSnippet: `![${cleanAlt}](${NOTIFY_BLOB_SCHEME}${blobId})`,
  };
}

