import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import createClient from "openapi-fetch";
import type { paths } from "./generated/sevdesk-api.js";

export const BASE_URL = "https://my.sevdesk.de/api/v1";

export type SevdeskRequestOptions = {
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
};

export type SevdeskUploadResult = {
  pages?: number;
  mimeType?: string;
  originMimeType?: string;
  /** Internal sevdesk filename – pass as `filename` to saveVoucher. */
  filename: string;
  contentHash?: string;
};

function mimeFromFileName(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".xml")) return "application/xml";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  return "application/octet-stream";
}

const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;

function assertSafeHttpsUrl(url: URL): void {
  if (url.protocol !== "https:") {
    throw new Error(`Nur https://-URLs erlaubt (bekommen: ${url.protocol})`);
  }
  const host = url.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
  ) {
    throw new Error(`URL-Host nicht erlaubt (privates/lokales Netz): ${host}`);
  }
}

/** Rewrite common share links into direct-download variants. */
export function toDirectDownloadUrl(rawUrl: string): URL {
  const url = new URL(rawUrl);
  assertSafeHttpsUrl(url);

  const host = url.hostname.toLowerCase();
  if (host.includes("dropbox.com")) {
    url.searchParams.set("dl", "1");
  }
  if (
    host.includes("1drv.ms") ||
    host.includes("onedrive.live.com") ||
    host.includes("sharepoint.com") ||
    host.includes("sharepoint.de")
  ) {
    if (!url.searchParams.has("download")) {
      url.searchParams.set("download", "1");
    }
  }
  return url;
}

function fileNameFromContentDisposition(header: string | null): string | undefined {
  if (!header) return undefined;
  const utf = header.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
  if (utf?.[1]) {
    try {
      return decodeURIComponent(utf[1].trim().replace(/["']/g, ""));
    } catch {
      /* ignore */
    }
  }
  const plain = header.match(/filename\s*=\s*"([^"]+)"/i) ?? header.match(/filename\s*=\s*([^;]+)/i);
  return plain?.[1]?.trim().replace(/^["']|["']$/g, "") || undefined;
}

function fileNameFromUrlPath(url: URL): string | undefined {
  const last = basename(url.pathname);
  if (last && last.includes(".")) return decodeURIComponent(last);
  return undefined;
}

/**
 * Download a receipt file from a public HTTPS URL (OneDrive/Dropbox share links supported).
 * Avoids huge Base64 payloads in MCP tool calls.
 */
export async function downloadFileFromUrl(
  rawUrl: string,
  preferredFileName?: string,
): Promise<{ bytes: Buffer; fileName: string }> {
  const url = toDirectDownloadUrl(rawUrl);
  const res = await fetch(url, {
    method: "GET",
    redirect: "follow",
    headers: {
      Accept: "application/pdf,image/*,application/xml,application/octet-stream,*/*",
      "User-Agent": "mcp-sevdesk/1.0",
    },
  });

  if (!res.ok) {
    throw new Error(`Download fehlgeschlagen: HTTP ${res.status} von ${url.origin}${url.pathname}`);
  }

  // Re-check final URL after redirects (SSRF). Synthetic/mocked Responses may have empty res.url.
  const finalUrl = res.url ? new URL(res.url) : url;
  assertSafeHttpsUrl(finalUrl);

  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > MAX_DOWNLOAD_BYTES) {
    throw new Error(`Datei zu groß (${len} Bytes, max. ${MAX_DOWNLOAD_BYTES})`);
  }

  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.byteLength > MAX_DOWNLOAD_BYTES) {
    throw new Error(`Datei zu groß (${buf.byteLength} Bytes, max. ${MAX_DOWNLOAD_BYTES})`);
  }
  if (buf.byteLength === 0) {
    throw new Error("Download lieferte eine leere Datei");
  }

  const fileName =
    preferredFileName ||
    fileNameFromContentDisposition(res.headers.get("content-disposition")) ||
    fileNameFromUrlPath(finalUrl) ||
    "beleg.pdf";

  return { bytes: buf, fileName };
}

/**
 * Resolve file bytes from URL, local path, or Base64.
 * Prefer fileUrl / filePath over Base64 (avoids huge tool-call payloads).
 */
export async function resolveFileBytes(opts: {
  fileName?: string;
  base64Content?: string;
  filePath?: string;
  fileUrl?: string;
}): Promise<{ bytes: Buffer; fileName: string }> {
  if (opts.fileUrl) {
    return downloadFileFromUrl(opts.fileUrl, opts.fileName);
  }
  if (opts.filePath) {
    const bytes = await readFile(opts.filePath);
    return { bytes, fileName: opts.fileName ?? basename(opts.filePath) };
  }
  if (opts.base64Content) {
    const fileName = opts.fileName ?? "beleg.pdf";
    return { bytes: Buffer.from(opts.base64Content, "base64"), fileName };
  }
  throw new Error("Entweder fileUrl, filePath oder base64Content muss angegeben werden");
}

/**
 * Multipart upload to /Voucher/Factory/uploadTempFile.
 * Returns the internal filename needed for saveVoucher.
 */
export async function sevdeskUploadTempFile(
  apiToken: string,
  fileName: string,
  bytes: Buffer,
): Promise<SevdeskUploadResult> {
  const form = new FormData();
  form.append(
    "file",
    new Blob([new Uint8Array(bytes)], { type: mimeFromFileName(fileName) }),
    fileName,
  );

  const res = await fetch(`${BASE_URL}/Voucher/Factory/uploadTempFile`, {
    method: "POST",
    headers: {
      Authorization: apiToken,
      Accept: "application/json",
      // Do not set Content-Type – fetch sets multipart boundary automatically
    },
    body: form,
  });

  const text = await res.text();
  let json: any;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }

  if (!res.ok) {
    throw new Error(
      `sevdesk POST /Voucher/Factory/uploadTempFile -> HTTP ${res.status}: ${text.slice(0, 1000)}`,
    );
  }

  const objects = json?.objects ?? json;
  const filename = objects?.filename;
  if (!filename) {
    throw new Error(`Upload ohne Dateiname: ${text.slice(0, 500)}`);
  }

  return {
    pages: objects.pages,
    mimeType: objects.mimeType,
    originMimeType: objects.originMimeType,
    filename: String(filename),
    contentHash: objects.contentHash,
  };
}

/**
 * Raw HTTP for endpoints missing from the OpenAPI spec (e.g. SevUser, Unity, SevSequence).
 * Uses the same token/base URL as the typed client.
 */
export async function sevdeskRequest(
  apiToken: string,
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  opts: SevdeskRequestOptions = {},
): Promise<any> {
  const url = new URL(BASE_URL + path);
  for (const [key, value] of Object.entries(opts.query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }

  const res = await fetch(
    new Request(url, {
      method,
      headers: {
        Authorization: apiToken,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    }),
  );

  const text = await res.text();
  let json: any;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }

  if (!res.ok) {
    throw new Error(`sevdesk ${method} ${path} -> HTTP ${res.status}: ${text.slice(0, 1000)}`);
  }
  return json;
}

export function createSevdeskClient(apiToken: string) {
  const client = createClient<paths>({
    baseUrl: BASE_URL,
    headers: {
      Authorization: apiToken,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
  });

  return Object.assign(client, {
    /** Raw request using the same API token (for non-OpenAPI endpoints). */
    request: (
      method: "GET" | "POST" | "PUT" | "DELETE",
      path: string,
      opts?: SevdeskRequestOptions,
    ) => sevdeskRequest(apiToken, method, path, opts),
    /** Multipart upload for voucher/receipt documents (PDF, image, XML/e-invoice). */
    uploadTempFile: (fileName: string, bytes: Buffer) =>
      sevdeskUploadTempFile(apiToken, fileName, bytes),
  });
}

export type SevdeskClient = ReturnType<typeof createSevdeskClient>;
