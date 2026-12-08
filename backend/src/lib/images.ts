import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Downloads the post images the extension found, so Gemini can see them next to the text.
 * The URLs come from users, so only public https images are fetched: no IP addresses or
 * private hosts, no redirects, a size cap and a short timeout. Any image that fails is
 * skipped and the comment is written from the text alone.
 */
export type PostImage = { mimeType: string; data: string; alt: string | undefined };

const MAX_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 4000;
const TYPES = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"];

function isPrivateAddress(address: string) {
  if (address.includes(":")) {
    const a = address.toLowerCase();
    if (a.startsWith("::ffff:")) return isPrivateAddress(a.slice(7));
    return a === "::1" || a === "::" || a.startsWith("fc") || a.startsWith("fd") || a.startsWith("fe80");
  }
  const [a = 0, b = 0] = address.split(".").map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

async function isSafeUrl(raw: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) return false;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) || host === "localhost" || /\.(local|internal|localhost)$/i.test(host)) return false;
  try {
    const addresses = await lookup(host, { all: true });
    return addresses.length > 0 && addresses.every((a) => !isPrivateAddress(a.address));
  } catch {
    return false;
  }
}

async function fetchImage(url: string): Promise<{ mimeType: string; data: string } | null> {
  if (!(await isSafeUrl(url))) return null;
  const res = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { Accept: "image/webp,image/jpeg,image/png,image/*;q=0.8" },
  });
  if (!res.ok || !res.body) return null;
  const mimeType = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (!TYPES.includes(mimeType)) return null;
  if (Number(res.headers.get("content-length") ?? 0) > MAX_BYTES) return null;

  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.byteLength;
    if (size > MAX_BYTES) return null;
    chunks.push(chunk);
  }
  return { mimeType, data: Buffer.concat(chunks).toString("base64") };
}

export async function loadPostImages(images: { url: string; alt?: string }[] = []): Promise<PostImage[]> {
  const results = await Promise.all(
    images.map(async ({ url, alt }) => {
      try {
        const image = await fetchImage(url);
        return image ? { ...image, alt } : null;
      } catch {
        return null;
      }
    }),
  );
  return results.filter((r): r is PostImage => r !== null);
}
