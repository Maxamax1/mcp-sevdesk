/**
 * Microsoft Graph helpers for OneDrive / SharePoint (M365 app-only).
 * Requires AZURE_TENANT_ID, AZURE_CLIENT_ID, AZURE_CLIENT_SECRET
 * and application permission Files.Read.All (admin consent).
 */

const GRAPH_BASE = "https://graph.microsoft.com/v1.0";
const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;

type TokenCache = {
  accessToken: string;
  expiresAt: number;
};

let tokenCache: TokenCache | null = null;

function azureConfig(): { tenantId: string; clientId: string; clientSecret: string } {
  const tenantId = process.env.AZURE_TENANT_ID;
  const clientId = process.env.AZURE_CLIENT_ID;
  const clientSecret = process.env.AZURE_CLIENT_SECRET;
  if (!tenantId || !clientId || !clientSecret) {
    throw new Error(
      "OneDrive-Upload benötigt AZURE_TENANT_ID, AZURE_CLIENT_ID und AZURE_CLIENT_SECRET",
    );
  }
  return { tenantId, clientId, clientSecret };
}

/** Client-credentials token with short in-memory cache. */
export async function getGraphAccessToken(): Promise<string> {
  if (tokenCache && Date.now() < tokenCache.expiresAt) {
    return tokenCache.accessToken;
  }

  const { tenantId, clientId, clientSecret } = azureConfig();
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    scope: "https://graph.microsoft.com/.default",
    grant_type: "client_credentials",
  });

  const res = await fetch(`https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });

  const text = await res.text();
  let json: any;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = {};
  }

  if (!res.ok || !json.access_token) {
    throw new Error(
      `Azure-Token fehlgeschlagen: HTTP ${res.status}: ${text.slice(0, 800)}`,
    );
  }

  const expiresIn = Number(json.expires_in ?? 3600);
  tokenCache = {
    accessToken: String(json.access_token),
    expiresAt: Date.now() + Math.max(60, expiresIn - 60) * 1000,
  };
  return tokenCache.accessToken;
}

/** Clear cached token (tests). */
export function clearGraphTokenCache(): void {
  tokenCache = null;
}

type DriveItemMeta = {
  name?: string;
  size?: number;
};

async function getDriveItemMeta(
  accessToken: string,
  driveId: string,
  itemId: string,
): Promise<DriveItemMeta> {
  const res = await fetch(
    `${GRAPH_BASE}/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(itemId)}?$select=name,size`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
      },
    },
  );
  const text = await res.text();
  if (!res.ok) {
    throw new Error(
      `Graph Item-Metadaten fehlgeschlagen: HTTP ${res.status}: ${text.slice(0, 800)}`,
    );
  }
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return {};
  }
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
  const plain =
    header.match(/filename\s*=\s*"([^"]+)"/i) ?? header.match(/filename\s*=\s*([^;]+)/i);
  return plain?.[1]?.trim().replace(/^["']|["']$/g, "") || undefined;
}

/**
 * Download a private OneDrive/SharePoint file via Microsoft Graph.
 */
export async function downloadDriveItem(
  driveId: string,
  itemId: string,
  preferredFileName?: string,
): Promise<{ bytes: Buffer; fileName: string }> {
  const accessToken = await getGraphAccessToken();
  const meta = await getDriveItemMeta(accessToken, driveId, itemId);

  if (meta.size != null && Number(meta.size) > MAX_DOWNLOAD_BYTES) {
    throw new Error(
      `OneDrive-Datei zu groß (${meta.size} Bytes, max. ${MAX_DOWNLOAD_BYTES})`,
    );
  }

  const res = await fetch(
    `${GRAPH_BASE}/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(itemId)}/content`,
    {
      method: "GET",
      redirect: "follow",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/pdf,image/*,application/xml,application/octet-stream,*/*",
      },
    },
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(
      `Graph Content-Download fehlgeschlagen: HTTP ${res.status}: ${errText.slice(0, 800)}`,
    );
  }

  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > MAX_DOWNLOAD_BYTES) {
    throw new Error(`OneDrive-Datei zu groß (${len} Bytes, max. ${MAX_DOWNLOAD_BYTES})`);
  }

  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.byteLength > MAX_DOWNLOAD_BYTES) {
    throw new Error(
      `OneDrive-Datei zu groß (${bytes.byteLength} Bytes, max. ${MAX_DOWNLOAD_BYTES})`,
    );
  }
  if (bytes.byteLength === 0) {
    throw new Error("OneDrive-Download lieferte eine leere Datei");
  }

  const fileName =
    preferredFileName ||
    meta.name ||
    fileNameFromContentDisposition(res.headers.get("content-disposition")) ||
    "beleg.pdf";

  return { bytes, fileName };
}
