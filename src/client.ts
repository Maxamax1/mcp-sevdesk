import createClient from "openapi-fetch";
import type { paths } from "./generated/sevdesk-api.js";

const BASE_URL = "https://my.sevdesk.de/api/v1";

export type SevdeskRequestOptions = {
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
};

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
  });
}

export type SevdeskClient = ReturnType<typeof createSevdeskClient>;
