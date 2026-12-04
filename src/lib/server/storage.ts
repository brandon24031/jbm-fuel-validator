import "server-only";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, access } from "node:fs/promises";
import { join } from "node:path";
import { getSetting } from "./settings";

export function sha256Hex(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Store an uploaded file immutably, content-addressed by its SHA-256. Returns the stored path. */
export async function storeFile(data: Uint8Array, sha: string, extension: string): Promise<string> {
  const { filesPath } = await getSetting("storage");
  const dir = join(filesPath, sha.slice(0, 2));
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${sha}${extension}`);
  try {
    await access(path);
  } catch {
    await writeFile(path, data, { flag: "wx" });
  }
  return path;
}

export async function readStoredFile(path: string): Promise<Buffer> {
  return readFile(path);
}
