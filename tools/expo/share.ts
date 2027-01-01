import { Directory, File, Paths } from "expo-file-system";
import { getLinkingURL } from "expo-linking";
import { clearSharedPayloads, getSharedPayloads } from "expo-sharing";
import { useCallback, useEffect, useState } from "react";
import { AppState, Linking } from "react-native";

/** Small handoff from native to the editor. The bytes stay in the app cache
 *  until the editor asks for them through `takeSharedFiles`. */
export type IncomingShare = {
  id: string;
  text?: string;
  url?: string;
};

/** The picker bridge's shape plus the metadata Quick Add needs to preview a
 *  file whose bytes did not fit through the bridge. */
export type SharedFileEntry = {
  name: string;
  type: string;
  size: number;
  image: boolean;
  data?: string;
  error?: string;
};

type PendingFile = SharedFileEntry & { uri: string };

type PendingShare = IncomingShare & {
  files: PendingFile[];
  folder?: Directory;
};

// The same batch limit the pickers use so base64 never crosses the Expo bridge
// above 25 MB at once.
const SHARE_BYTES = 25_000_000;
const shares = new Map<string, PendingShare>();
let sequence = 0;

function isShareLink(url: string | null) {
  if (!url) return false;
  const match = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(url);
  return match?.[1]?.toLowerCase() === "expo-sharing";
}

function fileNameFrom(uri: string) {
  const raw = uri.split("/").pop() ?? "";
  try {
    return decodeURIComponent(raw) || "Shared file";
  } catch {
    return raw || "Shared file";
  }
}

function safeFileName(name: string) {
  const clean = name.replace(/[\\/:*?"<>|]/g, "_").trim();
  return clean.slice(-120) || "file";
}

function clearStaleShares() {
  try {
    for (const entry of new Directory(Paths.cache).list()) {
      if (entry instanceof Directory && entry.name.startsWith("share-"))
        entry.delete();
    }
  } catch {
    // Cache cleanup is best effort; a read-only cache must not block sharing.
  }
}

async function readSharedShare(): Promise<PendingShare | null> {
  const payloads = getSharedPayloads();
  if (!payloads.length) return null;
  const id = `${Date.now()}-${++sequence}`;
  const parts: string[] = [];
  let url: string | undefined;
  const files: PendingFile[] = [];
  let folder: Directory | undefined;

  for (const payload of payloads) {
    if (payload.shareType === "text") {
      if (payload.value.trim()) parts.push(payload.value);
      continue;
    }
    if (payload.shareType === "url") {
      url ??= payload.value;
      continue;
    }
    if (payload.shareType !== "image" && payload.shareType !== "file") continue;
    const source = new File(payload.value);
    const name = fileNameFrom(payload.value);
    const image = payload.shareType === "image";
    const type = payload.mimeType || source.type || "application/octet-stream";
    let size = source.size;
    let uri = payload.value;
    let error: string | undefined;
    try {
      folder ??= new Directory(Paths.cache, `share-${id}`);
      folder.create({ idempotent: true, intermediates: true });
      const copy = new File(folder, `${files.length}-${safeFileName(name)}`);
      await source.copy(copy);
      uri = copy.uri;
      size ||= copy.size;
    } catch {
      error = "Couldn’t read the shared file.";
    }
    files.push({ name, type, size, image, uri, error });
  }

  // Everything needed for the draft is either captured here or copied into
  // the app's cache. Release the app-group copy before the formatter returns.
  clearSharedPayloads();
  const text = parts.length ? parts.join("\n") : undefined;
  if (!text && !url && !files.length) return null;
  return { id, text, url, files, folder };
}

async function ingestShare(next: (share: IncomingShare) => void) {
  try {
    const pending = await readSharedShare();
    if (!pending) return;
    shares.set(pending.id, pending);
    next({ id: pending.id, text: pending.text, url: pending.url });
  } catch {
    clearSharedPayloads();
  }
}

/** The one place the editor reads shared file bytes. Called once per share;
 *  the cached copy is deleted as soon as its bytes are handed over. */
export async function takeSharedFiles(id: string): Promise<SharedFileEntry[]> {
  const pending = shares.get(id);
  if (!pending) return [];
  shares.delete(id);
  let budget = SHARE_BYTES;
  const result: SharedFileEntry[] = [];
  for (const file of pending.files) {
    const { uri, ...rest } = file;
    if (file.error) {
      result.push(rest);
      continue;
    }
    if (file.size > budget) {
      result.push({
        ...rest,
        error: "Share up to 25 MB of files at a time.",
      });
      continue;
    }
    try {
      const data = await new File(uri).base64();
      budget -= file.size;
      result.push({ ...rest, data });
    } catch {
      result.push({ ...rest, error: "Couldn’t read the shared file." });
    }
  }
  try {
    pending.folder?.delete();
  } catch {
    // The cache copy is already read; cleanup is best effort.
  }
  return result;
}

/** Listens for both kinds of link the app accepts: a node link opens an
 *  outline target, and a share link reads expo-sharing's payload once. Shares
 *  wait in a queue until the app has a session and a mounted editor. */
export function useIncomingLinks() {
  const [link, setLink] = useState<string | null>(() => {
    const url = getLinkingURL();
    return url && !isShareLink(url) ? url : null;
  });
  const [shares, setShares] = useState<IncomingShare[]>([]);
  useEffect(() => {
    let active = true;
    let chain = Promise.resolve();
    clearStaleShares();
    const receive = () => {
      chain = chain.then(() => {
        if (!active) return;
        return ingestShare((share) => {
          if (active) setShares((list) => [...list, share]);
        });
      });
    };
    const initial = getLinkingURL();
    if (initial && isShareLink(initial)) receive();
    else if (getSharedPayloads().length) receive();
    const listener = Linking.addEventListener("url", ({ url }) => {
      if (isShareLink(url)) receive();
      else setLink(url);
    });
    const app = AppState.addEventListener("change", (state) => {
      if (state === "active" && getSharedPayloads().length) receive();
    });
    return () => {
      active = false;
      listener.remove();
      app.remove();
    };
  }, []);
  const clearLink = useCallback(() => setLink(null), []);
  const clearShare = useCallback(() => setShares((list) => list.slice(1)), []);
  return {
    link,
    clearLink,
    share: shares[0] ?? null,
    clearShare,
  };
}
