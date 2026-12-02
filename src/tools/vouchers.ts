import { z } from "zod";
import type { SevdeskClient } from "../client.js";
import { resolveFileBytes } from "../client.js";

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

  upload_voucher_file: {
    description:
      "PDF/Bild/XML für einen Beleg hochladen (multipart). Mit voucherId wird die Datei an den Entwurf angehängt; ohne voucherId nur Temp-Upload (internal filename für create_voucher/complete_voucher). Entweder base64Content oder filePath angeben.",
    inputSchema: z.object({
      voucherId: z
        .number()
        .optional()
        .describe("ID eines Beleg-Entwurfs – Datei wird direkt angehängt. Leer = nur Temp-Upload"),
      fileName: z
        .string()
        .optional()
        .describe("Dateiname inkl. Endung, z. B. rechnung.pdf (bei filePath optional)"),
      base64Content: z
        .string()
        .optional()
        .describe("Dateiinhalt als Base64 (ohne data:-Prefix)"),
      filePath: z
        .string()
        .optional()
        .describe("Lokaler Pfad zur Datei (Alternative zu base64Content)"),
    }),
    handler: async (
      client: SevdeskClient,
      params: {
        voucherId?: number;
        fileName?: string;
        base64Content?: string;
        filePath?: string;
      },
    ) => {
      const { bytes, fileName } = await resolveFileBytes(params);
      const uploaded = await client.uploadTempFile(fileName, bytes);

      if (params.voucherId === undefined) {
        return {
          ergebnis: "hochgeladen",
          filename: uploaded.filename,
          pages: uploaded.pages,
          mimeType: uploaded.originMimeType ?? uploaded.mimeType,
          hinweis:
            "Temp-Datei. Als filename an create_voucher / complete_voucher übergeben, oder voucherId setzen zum direkten Anhängen.",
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
          `Beleg ${params.voucherId} ist kein Entwurf (Status ${existing.status}) – Dateien nur an Entwürfe anhängbar`,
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

      const { data, error } = await client.POST("/Voucher/Factory/saveVoucher", {
        body: body as any,
      });
      if (error) throw new Error(JSON.stringify(error));

      return {
        ergebnis: "angehängt",
        voucherId: params.voucherId,
        filename: uploaded.filename,
        pages: uploaded.pages,
        mimeType: uploaded.originMimeType ?? uploaded.mimeType,
        raw: data,
      };
    },
  },
};
