import { t3Platform } from "../../platform/native.ts";

const FILE = "pdf-reading-pages.json";
const LIMIT = 50;
const pages = new Map<string, number>();
let loaded: Promise<void> | undefined;
let writes = Promise.resolve();

export function loadPdfReadingPages(): Promise<void> {
  loaded ??= t3Platform()
    .readCacheFile(FILE)
    .then((raw) => {
      if (raw === undefined || raw === null) return;
      const entries: unknown = JSON.parse(raw);
      if (!Array.isArray(entries)) return;
      for (const entry of entries.slice(-LIMIT)) {
        if (
          Array.isArray(entry) &&
          typeof entry[0] === "string" &&
          typeof entry[1] === "number" &&
          Number.isSafeInteger(entry[1]) &&
          entry[1] > 0
        ) {
          pages.set(entry[0], entry[1]);
        }
      }
    })
    .catch(() => undefined);
  return loaded;
}

export function readPdfPage(key: string): number | undefined {
  return pages.get(key);
}

export function savePdfPage(key: string, page: number): void {
  if (!Number.isSafeInteger(page) || page < 1 || (pages.get(key) ?? 1) === page) return;
  pages.delete(key);
  pages.set(key, page);
  if (pages.size > LIMIT) {
    for (const oldest of pages.keys()) {
      pages.delete(oldest);
      break;
    }
  }
  writes = writes
    .then(() => t3Platform().writeCacheFile(FILE, JSON.stringify([...pages])))
    .catch((error) => console.warn("[pdf] could not persist reading page", error));
}
