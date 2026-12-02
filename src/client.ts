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

/**
 * Resolve file bytes from Base64 and/or a local path.
 * Prefer filePath when both are provided (avoids huge Base64 in the tool call).
 */
export async function resolveFileBytes(opts: {
  fileName?: string;
  base64Content?: string;
  filePath?: string;
}): Promise<{ bytes: Buffer; fileName: string }> {
  if (opts.filePath) {
    const bytes = await readFile(opts.filePath);
    return { bytes, fileName: opts.fileName ?? basename(opts.filePath) };
  }
  if (opts.base64Content) {
    const fileName = opts.fileName ?? "beleg.pdf";
    return { bytes: Buffer.from(opts.base64Content, "base64"), fileName };
  }
  throw new Error("Entweder base64Content oder filePath muss angegeben werden");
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
