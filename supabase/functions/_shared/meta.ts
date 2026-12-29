import { env, Rejected } from "./env.ts";

const TIMEOUT_MS = 15_000;

/** Calls the Graph API. The token travels in a header so it never lands in a URL or an error log. */
export async function graph(path: string, token: string, init: { host?: string; params?: Record<string, string>; body?: unknown } = {}) {
  const url = new URL(`https://${init.host ?? "graph.facebook.com"}/${env("GRAPH_VERSION")}/${path}`);
  for (const [k, v] of Object.entries(init.params ?? {})) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method: init.body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: init.body ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    const e = data.error ?? {};
    throw new Rejected(`Meta ${res.status} (code ${e.code ?? "?"}): ${e.error_data?.details ?? e.message ?? "no details"}`);
  }
  return data;
}

/** Reads every page of a Graph API list. */
export async function graphAll(path: string, token: string, params: Record<string, string>) {
  const rows = [];
  let after: string | undefined;
  do {
    const page = await graph(path, token, { params: after ? { ...params, after } : params });
    rows.push(...(page.data ?? []));
    after = page.paging?.next ? page.paging.cursors?.after : undefined;
  } while (after);
  return rows;
}

export async function hasValidSignature(rawBody: Uint8Array<ArrayBuffer>, header: string | null, secret: string): Promise<boolean> {
  const hex = header?.match(/^sha256=([0-9a-f]{64})$/i)?.[1];
  if (!hex) return false;
  const signature = Uint8Array.from(hex.match(/../g)!, (b) => parseInt(b, 16));
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"],
  );
  return crypto.subtle.verify("HMAC", key, signature, rawBody);
}
