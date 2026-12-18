/**
 * Short-lived links to files in the private `uploads` bucket.
 *
 * Files are stored once, and the database keeps the link Supabase gave at
 * upload time (".../object/public/uploads/<path>"). That link is only a way to
 * find the file's path. To open a file, the server checks the user may see it
 * (routes/files.ts) and hands out a signed link that expires in minutes.
 */
import { createAdminSupabase } from "./supabase.js";

const BUCKET = "uploads";
const PUBLIC_MARKER = "/object/public/uploads/";

/** The storage path inside the bucket, taken from a stored link. Null when the link has another shape. */
export function storagePathFromUrl(url: string): string | null {
  const at = url.indexOf(PUBLIC_MARKER);
  if (at === -1) return null;
  const raw = url.slice(at + PUBLIC_MARKER.length).split("?")[0] ?? "";
  try {
    return decodeURIComponent(raw) || null;
  } catch {
    return null;
  }
}

/**
 * A signed link to one file, valid for `expiresInSec` seconds. `download` makes
 * the browser save it under that name. Null when the file cannot be signed.
 */
export async function signUploadsPath(
  path: string,
  expiresInSec: number,
  download?: string | boolean
): Promise<string | null> {
  try {
    const { data, error } = await createAdminSupabase()
      .storage.from(BUCKET)
      .createSignedUrl(path, expiresInSec);
    if (error || !data?.signedUrl) {
      console.warn(`[file-links] could not sign ${path}: ${error?.message ?? "no url"}`);
      return null;
    }
    // The download name is added here, encoded once. The library's own
    // `download` option encodes it and the storage server decodes it again, so
    // a Hebrew name arrived as "%D7%97%D7%A7...". The token only covers the
    // path, so the name can be added afterwards.
    if (!download) return data.signedUrl;
    const name = typeof download === "string" ? encodeURIComponent(download) : "";
    return `${data.signedUrl}${data.signedUrl.includes("?") ? "&" : "?"}download=${name}`;
  } catch (err) {
    console.warn(`[file-links] could not sign ${path}: ${(err as Error).message}`);
    return null;
  }
}

/**
 * For Telegram: a stored link turned into a signed one. If it cannot be
 * signed, the original link is returned, so a notification still goes out
 * (and works while the bucket is public) and never throws.
 */
export async function signedFromStoredUrl(storedUrl: string, expiresInSec: number): Promise<string> {
  const path = storagePathFromUrl(storedUrl);
  if (!path) return storedUrl;
  return (await signUploadsPath(path, expiresInSec)) ?? storedUrl;
}
