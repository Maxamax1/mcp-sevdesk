import { z } from "zod";
import type { SevdeskClient } from "../client.js";
import { resolveFileBytes } from "../client.js";
import { downloadDriveItem } from "../graph.js";

export const voucherTools = {
  list_vouchers: {
    description: "List all vouchers (receipts/expenses) from sevdesk",
    inputSchema: z.object({
      status: z.enum(["50", "100", "1000"]).optional().describe("Voucher status: 50=Draft, 100=Unpaid, 1000=Paid"),
      creditDebit: z.enum(["C", "D"]).optional().describe("C = Ausgabe/Eingangsrechnung, D = Einnahme"),
      descriptionLike: z.string().optional().describe("Filter by description (partial match)"),
      startDate: z.string().optional().describe("Filter by start date (Unix timestamp)"),
      endDate: z.string().optional().describe("Filter by end date (Unix timestamp)"),
      limit: z.number().optional().describe("Limit the number of results"),
      offset: z.number().optional().describe("Skip a number of results"),
    }),
    handler: async (client: SevdeskClient, params: {
      status?: "50" | "100" | "1000";
      creditDebit?: "C" | "D";
      descriptionLike?: string;
      startDate?: string;
      endDate?: string;
      limit?: number;
      offset?: number;
    }) => {
      const { data, error } = await client.GET("/Voucher", {
        params: {
          query: {
            status: params.status ? Number(params.status) : undefined,
            creditDebit: params.creditDebit,
            descriptionLike: params.descriptionLike,
            startDate: params.startDate ? Number(params.startDate) : undefined,
            endDate: params.endDate ? Number(params.endDate) : undefined,
            limit: params.limit,
            offset: params.offset,
          } as any,
        },
      });
      if (error) throw new Error(JSON.stringify(error));
      return data;
    },
  },

  get_voucher: {
    description: "Get a specific voucher by ID from sevdesk",
    inputSchema: z.object({
      voucherId: z.number().describe("The ID of the voucher to retrieve"),
    }),
    handler: async (client: SevdeskClient, params: { voucherId: number }) => {
      const { data, error } = await client.GET("/Voucher/{voucherId}", {
        params: {
          path: { voucherId: params.voucherId },
        },
      });
      if (error) throw new Error(JSON.stringify(error));
      return data;
    },
  },

  book_voucher: {
    description: "Book a voucher (mark it as paid)",
    inputSchema: z.object({
      voucherId: z.number().describe("The ID of the voucher to book"),
      amount: z.number().describe("Amount to book"),
      date: z.string().describe("Booking date (Unix timestamp)"),
      type: z.enum(["N", "CB", "CF", "O", "OF", "MF", "C"]).describe("Booking type: N=Normal, CB=Cash discount, etc."),
      checkAccountId: z.number().describe("ID of the check account"),
      checkAccountTransactionId: z.number().optional().describe("ID of an existing transaction to link"),
      createFeed: z.boolean().optional().describe("Create a feed entry"),
    }),
    handler: async (client: SevdeskClient, params: {
      voucherId: number;
      amount: number;
      date: string;
      type: "N" | "CB" | "CF" | "O" | "OF" | "MF" | "C";
      checkAccountId: number;
      checkAccountTransactionId?: number;
      createFeed?: boolean;
    }) => {
      const { data, error } = await client.PUT("/Voucher/{voucherId}/bookAmount", {
        params: {
          path: { voucherId: params.voucherId },
        },
        body: {
          amount: params.amount,
          date: params.date,
          type: params.type,
          checkAccount: {
            id: params.checkAccountId,
            objectName: "CheckAccount",
          },
          checkAccountTransaction: params.checkAccountTransactionId
            ? {
                id: params.checkAccountTransactionId,
                objectName: "CheckAccountTransaction",
              }
            : undefined,
          createFeed: params.createFeed,
        } as any,
      });
      if (error) throw new Error(JSON.stringify(error));
      return data;
    },
  },

  get_voucher_positions: {
    description: "Get all positions (line items) of a voucher",
    inputSchema: z.object({
      voucherId: z.number().describe("The ID of the voucher"),
    }),
    handler: async (client: SevdeskClient, params: { voucherId: number }) => {
      const { data, error } = await client.GET("/VoucherPos", {
        params: {
          query: {
            "voucher[id]": params.voucherId,
            "voucher[objectName]": "Voucher",
          } as any,
        },
      });
      if (error) throw new Error(JSON.stringify(error));
      return data;
    },
  },

  delete_voucher: {
    description:
      "Beleg-Entwurf löschen (nur Status 50). Für Duplikate, die fälschlich angelegt wurden. Freigegebene/bezahlte Belege zuerst mit reset_voucher_to_* auf Entwurf setzen – Zahlungen gehen dabei verloren.",
    inputSchema: z.object({
      voucherId: z.number().describe("ID des zu löschenden Beleg-Entwurfs"),
    }),
    handler: async (client: SevdeskClient, params: { voucherId: number }) => {
      const voucherRes = await client.GET("/Voucher/{voucherId}", {
        params: { path: { voucherId: params.voucherId } },
      });
      if (voucherRes.error) throw new Error(JSON.stringify(voucherRes.error));
      const existing =
        (voucherRes.data as any)?.objects?.[0] ?? (voucherRes.data as any)?.objects;
      if (!existing) throw new Error(`Beleg ${params.voucherId} nicht gefunden`);
      if (String(existing.status) !== "50") {
        throw new Error(
          `Beleg ${params.voucherId} ist kein Entwurf (Status ${existing.status}). Nur Entwürfe löschbar – ggf. zuerst reset_voucher_to_open / reset_voucher_to_draft.`,
        );
      }
      await client.request("DELETE", `/Voucher/${params.voucherId}`);
      return {
        ergebnis: "gelöscht",
        voucherId: params.voucherId,
        belegnummer: existing.description ?? null,
      };
    },
  },

  upload_voucher_file: {
    description:
      "PDF/Bild/XML für einen Beleg hochladen (multipart). Bevorzugt fileUrl oder filePath statt Base64 (große PDFs passen sonst nicht in den Tool-Aufruf). Mit voucherId an Entwurf anhängen; sonst nur Temp-Upload. Für freigegebene/bezahlte Belege vorher reset_voucher_to_draft.",
    inputSchema: z.object({
      voucherId: z
        .number()
        .optional()
        .describe("ID eines Beleg-Entwurfs – Datei wird direkt angehängt. Leer = nur Temp-Upload"),
      fileName: z
        .string()
        .optional()
        .describe("Dateiname inkl. Endung, z. B. rechnung.pdf"),
      fileUrl: z
        .string()
        .optional()
        .describe("HTTPS-URL zur Datei (OneDrive-/Dropbox-Freigabe ok). Server lädt selbst herunter."),
      filePath: z
        .string()
        .optional()
        .describe("Lokaler Pfad auf dem MCP-Host (nur wenn Server die Datei sehen kann)"),
      base64Content: z
        .string()
        .optional()
        .describe("Nur für kleine Dateien: Base64 ohne data:-Prefix. Große PDFs → fileUrl nutzen."),
    }),
    handler: async (
      client: SevdeskClient,
      params: {
        voucherId?: number;
        fileName?: string;
        fileUrl?: string;
        filePath?: string;
        base64Content?: string;
      },
    ) => uploadAndMaybeAttach(client, params),
  },

  upload_voucher_file_from_url: {
    description:
      "Belegdatei von einer HTTPS-URL laden und an einen Beleg-Entwurf anhängen (kein Base64). Ideal für große PDFs über OneDrive-/Dropbox-Freigabelink. Bei Status offen/bezahlt zuerst reset_voucher_to_open bzw. reset_voucher_to_draft.",
    inputSchema: z.object({
      voucherId: z.number().describe("ID des Beleg-Entwurfs"),
      url: z
        .string()
        .describe("Öffentlicher HTTPS-Link zur Datei (z. B. OneDrive-Freigabe mit Download-Recht)"),
      fileName: z
        .string()
        .optional()
        .describe("Optionaler Dateiname, falls die URL keinen liefert (z. B. alza-rechnung.pdf)"),
    }),
    handler: async (
      client: SevdeskClient,
      params: { voucherId: number; url: string; fileName?: string },
    ) =>
      uploadAndMaybeAttach(client, {
        voucherId: params.voucherId,
        fileUrl: params.url,
        fileName: params.fileName,
      }),
  },

  upload_voucher_file_from_onedrive: {
    description:
      "Private OneDrive-/SharePoint-Datei per Microsoft Graph laden und an einen Beleg-Entwurf anhängen (kein öffentlicher Link, kein Base64). Benötigt AZURE_TENANT_ID, AZURE_CLIENT_ID, AZURE_CLIENT_SECRET und Files.Read.All. Bei Status offen/bezahlt zuerst reset_voucher_to_*.",
    inputSchema: z.object({
      voucherId: z.number().describe("ID des Beleg-Entwurfs"),
      driveId: z.string().describe("Microsoft Graph Drive-ID"),
      itemId: z.string().describe("Microsoft Graph Item-ID der Datei"),
      fileName: z
        .string()
        .optional()
        .describe("Optionaler Dateiname-Override (sonst aus Graph-Metadaten)"),
    }),
    handler: async (
      client: SevdeskClient,
      params: { voucherId: number; driveId: string; itemId: string; fileName?: string },
    ) => {
      const { bytes, fileName } = await downloadDriveItem(
        params.driveId,
        params.itemId,
        params.fileName,
      );
      return uploadAndMaybeAttach(client, {
        voucherId: params.voucherId,
        bytes,
        fileName,
      });
    },
  },

  reset_voucher_to_open: {
    description:
      "Beleg von bezahlt (1000) zurück auf offen (100). Löst verknüpfte Zahlungen. Nicht möglich bei festgeschriebenen Belegen. Danach ggf. reset_voucher_to_draft für Datei-Upload.",
    inputSchema: z.object({
      voucherId: z.number().describe("ID des Belegs"),
    }),
    handler: async (client: SevdeskClient, params: { voucherId: number }) => {
      const { error } = await client.PUT("/Voucher/{voucherId}/resetToOpen", {
        params: { path: { voucherId: params.voucherId } },
      });
      if (error) throw new Error(JSON.stringify(error));
      return { ergebnis: "zurückgesetzt_auf_offen", voucherId: params.voucherId };
    },
  },

  reset_voucher_to_draft: {
    description:
      "Beleg von offen (100) zurück auf Entwurf (50). Löst verknüpfte Zahlungen. Danach kann upload_voucher_file_from_url die PDF anhängen; anschließend approve_voucher und Zahlungen neu buchen.",
    inputSchema: z.object({
      voucherId: z.number().describe("ID des Belegs"),
    }),
    handler: async (client: SevdeskClient, params: { voucherId: number }) => {
      const { error } = await client.PUT("/Voucher/{voucherId}/resetToDraft", {
        params: { path: { voucherId: params.voucherId } },
      });
      if (error) throw new Error(JSON.stringify(error));
      return { ergebnis: "zurückgesetzt_auf_entwurf", voucherId: params.voucherId };
    },
  },
};

async function uploadAndMaybeAttach(
  client: SevdeskClient,
  params: {
    voucherId?: number;
    fileName?: string;
    fileUrl?: string;
    filePath?: string;
    base64Content?: string;
    /** Pre-resolved bytes (e.g. from Microsoft Graph) – skips resolveFileBytes. */
    bytes?: Buffer;
  },
) {
  const { bytes, fileName } = params.bytes
    ? { bytes: params.bytes, fileName: params.fileName ?? "beleg.pdf" }
    : await resolveFileBytes(params);
  const uploaded = await client.uploadTempFile(fileName, bytes);

  if (params.voucherId === undefined) {
    return {
      ergebnis: "hochgeladen",
      filename: uploaded.filename,
      pages: uploaded.pages,
      mimeType: uploaded.originMimeType ?? uploaded.mimeType,
      hinweis:
        "Temp-Datei. Mit voucherId erneut aufrufen zum Anhängen, oder create_voucher/complete_voucher mit fileUrl nutzen.",
    };
  }

  const voucherRes = await client.GET("/Voucher/{voucherId}", {
    params: { path: { voucherId: params.voucherId } },
  });
  if (voucherRes.error) throw new Error(JSON.stringify(voucherRes.error));
  const existing = (voucherRes.data as any)?.objects?.[0] ?? (voucherRes.data as any)?.objects;
  if (!existing) throw new Error(`Beleg ${params.voucherId} nicht gefunden`);
  if (String(existing.status) !== "50") {
    throw new Error(
      `Beleg ${params.voucherId} ist kein Entwurf (Status ${existing.status}). Dateien nur an Entwürfe anhängbar – zuerst reset_voucher_to_open (falls bezahlt) und reset_voucher_to_draft.`,
    );
  }

  // Attribute order matters: voucherPosDelete before filename
  const body = {
    voucher: {
      id: Number(existing.id),
      objectName: "Voucher",
      mapAll: true,
      voucherDate: existing.voucherDate,
      deliveryDate: existing.deliveryDate ?? existing.voucherDate,
      paymentDeadline: existing.paymentDeadline ?? null,
      supplier: existing.supplier ?? null,
      supplierName: existing.supplierName ?? existing.supplierNameAtSave ?? null,
      description: existing.description ?? null,
      status: 50,
      taxRule: existing.taxRule
        ? { id: String(existing.taxRule.id ?? existing.taxRule), objectName: "TaxRule" }
        : { id: "9", objectName: "TaxRule" },
      creditDebit: existing.creditDebit ?? "C",
      voucherType: existing.voucherType ?? "VOU",
      currency: existing.currency ?? "EUR",
      document: existing.document ?? null,
    },
    voucherPosSave: null,
    voucherPosDelete: null,
    filename: uploaded.filename,
  };

  const { error } = await client.POST("/Voucher/Factory/saveVoucher", {
    body: body as any,
  });
  if (error) throw new Error(JSON.stringify(error));

  // No full API payload – saveVoucher embeds account/tax/bank data and bloats MCP replies
  return {
    ergebnis: "angehängt",
    voucherId: params.voucherId,
    filename: uploaded.filename,
    pages: uploaded.pages,
    mimeType: uploaded.originMimeType ?? uploaded.mimeType,
  };
}
