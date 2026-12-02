import { z } from "zod";
import type { SevdeskClient } from "../client.js";

/**
 * Rechnungen und Angebote anlegen (sevdesk-Update 2.0, taxRule statt taxType).
 * OpenAPI-Endpunkte laufen über den typed Client; SevUser / Unity / SevSequence
 * über client.request (fehlen in der Spezifikation).
 */

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

async function defaultContactPersonId(client: SevdeskClient): Promise<number> {
  const r = await client.request("GET", "/SevUser");
  const id = r?.objects?.[0]?.id;
  if (!id) {
    throw new Error("Kein sevdesk-Benutzer (SevUser) gefunden – bitte contactPersonId angeben");
  }
  return Number(id);
}

type ContactAddressInfo = {
  address?: string;
  countryId: number;
};

async function resolveContactAddress(
  client: SevdeskClient,
  contactId: number,
): Promise<ContactAddressInfo> {
  const fallback: ContactAddressInfo = { countryId: 1 }; // 1 = Deutschland
  try {
    const contactRes = await client.GET("/Contact/{contactId}", {
      params: { path: { contactId } },
    });
    const contactRaw = (contactRes.data as any)?.objects;
    const c = Array.isArray(contactRaw) ? contactRaw[0] : contactRaw;
    const name =
      c?.name ||
      [c?.surename, c?.familyname].filter(Boolean).join(" ") ||
      undefined;

    // ContactAddress filters are not in the OpenAPI query schema
    const addrRes = await client.request("GET", "/ContactAddress", {
      query: {
        "contact[id]": contactId,
        "contact[objectName]": "Contact",
      },
    });
    const a = addrRes?.objects?.[0];
    const countryId = Number(a?.country?.id ?? a?.country) || 1;
    const lines = [name, a?.street, [a?.zip, a?.city].filter(Boolean).join(" ")].filter(
      (l) => l && String(l).trim(),
    );
    return {
      address: lines.length ? lines.join("\n") : undefined,
      countryId,
    };
  } catch {
    return fallback;
  }
}

const TAX_TEXTS: Record<string, string> = {
  "1": "Umsatzsteuer",
  "2": "Ausfuhren",
  "3": "Innergemeinschaftliche Lieferungen",
  "4": "Steuerfreie Umsätze §4 UStG",
  "5": "Reverse Charge gem. §13b UStG",
  "11": "Steuer nicht erhoben nach §19 UStG (Kleinunternehmer)",
};

const positionSchema = z.object({
  name: z.string().describe("Bezeichnung der Position"),
  quantity: z.number().describe("Menge"),
  price: z.number().describe("Einzelpreis NETTO in EUR"),
  taxRate: z
    .number()
    .optional()
    .describe("Steuersatz in Prozent (Standard 19; 0 bei Kleinunternehmer/Reverse Charge)"),
  text: z.string().optional().describe("Optionale Beschreibung der Position"),
  unityId: z
    .number()
    .optional()
    .describe("ID der Einheit (Standard 1 = Stück). Mit list_units nachschlagen."),
});

type Position = z.infer<typeof positionSchema>;

const commonFields = {
  contactId: z.number().describe("ID des Kunden (Contact) – mit list_contacts ermitteln"),
  positions: z.array(positionSchema).describe("Positionen des Dokuments"),
  header: z.string().optional().describe("Betreff/Überschrift des Dokuments"),
  headText: z.string().optional().describe("Einleitungstext (HTML erlaubt)"),
  footText: z.string().optional().describe("Schlusstext (HTML erlaubt)"),
  address: z
    .string()
    .optional()
    .describe("Empfängeradresse (mehrzeilig). Leer = aus dem Kontakt übernehmen"),
  addressCountryId: z
    .number()
    .optional()
    .describe("StaticCountry-ID der Empfängeradresse (Standard: Land der Kontaktadresse, sonst 1=DE)"),
  taxRule: z
    .enum(["1", "2", "3", "4", "5", "11"])
    .optional()
    .describe(
      "Steuerregel: 1=umsatzsteuerpflichtig (Standard), 2=Ausfuhr, 3=innergem. Lieferung, 4=steuerfrei §4, 5=Reverse Charge §13b, 11=Kleinunternehmer §19",
    ),
  contactPersonId: z
    .number()
    .optional()
    .describe("ID des sevdesk-Benutzers als Ansprechpartner (Standard: erster Benutzer)"),
};

function mapPositions(positions: Position[], objectName: "InvoicePos" | "OrderPos", taxRule: string) {
  const noVat = taxRule !== "1";
  return positions.map((p, i) => ({
    objectName,
    mapAll: true,
    name: p.name,
    text: p.text,
    quantity: p.quantity,
    price: p.price,
    positionNumber: i,
    taxRate: p.taxRate ?? (noVat ? 0 : 19),
    unity: { id: p.unityId ?? 1, objectName: "Unity" },
  }));
}

/** Next order number via SevSequence; falls back to local increment if unavailable. */
async function nextOrderNumber(client: SevdeskClient, orderType: string): Promise<string> {
  try {
    const r = await client.request("GET", "/SevSequence/Factory/getByType", {
      query: { objectType: "Order", type: orderType },
    });
    const seq = r?.objects;
    if (seq?.nextSequence != null) {
      const n = Number(seq.nextSequence);
      const format: string | undefined = seq.format;
      if (format && format.includes("%NUMBER%")) {
        return format.replace("%NUMBER%", String(n));
      }
      // Common sevdesk formats: AN1000 / AN-1000
      const prefix = typeof seq.type === "string" ? seq.type : orderType;
      return `${prefix}-${n}`;
    }
  } catch {
    // fall through
  }

  const { data, error } = await client.GET("/Order", {
    params: {
      query: {
        // orderType is used by the API but not always in the typed query schema
        ...({ orderType, limit: 100 } as any),
      },
    },
  });
  if (error) throw new Error(JSON.stringify(error));

  const numbers: string[] = ((data as any)?.objects ?? []).map((o: any) =>
    String(o.orderNumber ?? ""),
  );
  let best: { prefix: string; n: number; width: number } | undefined;
  for (const num of numbers) {
    const m = num.match(/^(.*?)(\d+)$/);
    if (!m) continue;
    const n = Number(m[2]);
    if (!best || n > best.n) best = { prefix: m[1], n, width: m[2].length };
  }
  if (!best) return orderType === "AN" ? "AN-1000" : `${orderType}-1000`;
  return best.prefix + String(best.n + 1).padStart(best.width, "0");
}

function throwIfError(error: unknown): void {
  if (error) throw new Error(JSON.stringify(error));
}

export const documentTools = {
  create_invoice: {
    description:
      "Rechnung in sevdesk anlegen (standardmäßig als ENTWURF, status 100). Preise netto. Gibt die angelegte Rechnung zurück.",
    inputSchema: z.object({
      ...commonFields,
      invoiceDate: z.string().optional().describe("Rechnungsdatum YYYY-MM-DD (Standard: heute)"),
      deliveryDate: z
        .string()
        .optional()
        .describe("Leistungs-/Lieferdatum YYYY-MM-DD (darf nicht nach dem Rechnungsdatum liegen)"),
      timeToPay: z.number().optional().describe("Zahlungsziel in Tagen"),
      status: z
        .enum(["100", "200"])
        .optional()
        .describe("100=Entwurf (Standard), 200=offen/festgeschrieben"),
      invoiceType: z
        .enum(["RE", "AR", "TR", "ER"])
        .optional()
        .describe("RE=Rechnung (Standard), AR=Abschlagsrechnung, TR=Teilrechnung, ER=Schlussrechnung"),
    }),
    handler: async (client: SevdeskClient, p: any) => {
      const taxRule = p.taxRule ?? "1";
      const contactPersonId = p.contactPersonId ?? (await defaultContactPersonId(client));
      const resolved =
        p.address !== undefined && p.addressCountryId !== undefined
          ? { address: p.address, countryId: p.addressCountryId }
          : await resolveContactAddress(client, p.contactId);
      const address = p.address ?? resolved.address;
      const countryId = p.addressCountryId ?? resolved.countryId;
      const invoiceDate = p.invoiceDate ?? today();

      const { data, error } = await client.POST("/Invoice/Factory/saveInvoice", {
        body: {
          invoice: {
            objectName: "Invoice",
            mapAll: true,
            invoiceDate,
            deliveryDate: p.deliveryDate ?? invoiceDate,
            header: p.header,
            headText: p.headText,
            footText: p.footText,
            timeToPay: p.timeToPay,
            contact: { id: p.contactId, objectName: "Contact" },
            contactPerson: { id: contactPersonId, objectName: "SevUser" },
            address,
            addressCountry: { id: countryId, objectName: "StaticCountry" },
            discount: 0,
            status: Number(p.status ?? "100"),
            invoiceType: p.invoiceType ?? "RE",
            currency: "EUR",
            taxRate: 0,
            taxRule: { id: taxRule, objectName: "TaxRule" },
            taxText: TAX_TEXTS[taxRule] ?? "Umsatzsteuer",
            showNet: true,
            smallSettlement: taxRule === "11",
          },
          invoicePosSave: mapPositions(p.positions, "InvoicePos", taxRule),
          invoicePosDelete: null,
          discountSave: null,
          discountDelete: null,
          takeDefaultAddress: address ? false : true,
        } as any,
      });
      throwIfError(error);
      return data;
    },
  },

  create_order: {
    description:
      "Angebot (Standard), Auftragsbestätigung oder Lieferschein in sevdesk anlegen – standardmäßig als ENTWURF. Preise netto.",
    inputSchema: z.object({
      ...commonFields,
      orderType: z
        .enum(["AN", "AB", "LI"])
        .optional()
        .describe("AN=Angebot (Standard), AB=Auftragsbestätigung, LI=Lieferschein"),
      orderNumber: z
        .string()
        .optional()
        .describe("Nummer, z. B. AN-1005. Leer = nächste freie Nummer automatisch"),
      orderDate: z.string().optional().describe("Datum YYYY-MM-DD (Standard: heute)"),
      status: z
        .enum(["100", "200"])
        .optional()
        .describe("100=Entwurf (Standard), 200=versendet/offen"),
    }),
    handler: async (client: SevdeskClient, p: any) => {
      const taxRule = p.taxRule ?? "1";
      const orderType = p.orderType ?? "AN";
      const contactPersonId = p.contactPersonId ?? (await defaultContactPersonId(client));
      const resolved =
        p.address !== undefined && p.addressCountryId !== undefined
          ? { address: p.address, countryId: p.addressCountryId }
          : await resolveContactAddress(client, p.contactId);
      const address = p.address ?? resolved.address;
      const countryId = p.addressCountryId ?? resolved.countryId;
      const orderNumber = p.orderNumber ?? (await nextOrderNumber(client, orderType));
      const typeLabel =
        orderType === "AN" ? "Angebot" : orderType === "AB" ? "Auftragsbestätigung" : "Lieferschein";

      const { data, error } = await client.POST("/Order/Factory/saveOrder", {
        body: {
          order: {
            objectName: "Order",
            mapAll: true,
            orderNumber,
            orderDate: p.orderDate ?? today(),
            orderType,
            status: Number(p.status ?? "100"),
            header: p.header ?? `${typeLabel} ${orderNumber}`,
            headText: p.headText,
            footText: p.footText,
            version: 0,
            contact: { id: p.contactId, objectName: "Contact" },
            contactPerson: { id: contactPersonId, objectName: "SevUser" },
            address,
            addressCountry: { id: countryId, objectName: "StaticCountry" },
            currency: "EUR",
            taxRate: 0,
            taxRule: { id: taxRule, objectName: "TaxRule" },
            taxText: TAX_TEXTS[taxRule] ?? "Umsatzsteuer",
            showNet: true,
            smallSettlement: taxRule === "11",
          },
          orderPosSave: mapPositions(p.positions, "OrderPos", taxRule),
          orderPosDelete: null,
        } as any,
      });
      throwIfError(error);
      return data;
    },
  },

  list_orders: {
    description: "Angebote/Auftragsbestätigungen/Lieferscheine auflisten",
    inputSchema: z.object({
      orderType: z
        .enum(["AN", "AB", "LI"])
        .optional()
        .describe("AN=Angebot, AB=Auftragsbestätigung, LI=Lieferschein"),
      status: z
        .enum(["100", "200", "300", "500", "750", "1000"])
        .optional()
        .describe(
          "100=Entwurf, 200=versendet, 300=abgelehnt, 500=angenommen, 750=teilweise berechnet, 1000=berechnet",
        ),
      contactId: z.number().optional().describe("Nur Dokumente dieses Kontakts"),
      limit: z.number().optional(),
      offset: z.number().optional(),
    }),
    handler: async (client: SevdeskClient, p: any) => {
      const { data, error } = await client.GET("/Order", {
        params: {
          query: {
            status: p.status ? Number(p.status) : undefined,
            "contact[id]": p.contactId,
            "contact[objectName]": p.contactId ? "Contact" : undefined,
            ...({
              orderType: p.orderType,
              limit: p.limit,
              offset: p.offset,
              embed: "contact",
            } as any),
          },
        },
      });
      throwIfError(error);
      return data;
    },
  },

  get_order: {
    description: "Ein Angebot/Auftrag inkl. Positionen abrufen",
    inputSchema: z.object({
      orderId: z.number().describe("ID des Angebots/Auftrags"),
    }),
    handler: async (client: SevdeskClient, p: { orderId: number }) => {
      const orderRes = await client.GET("/Order/{orderId}", {
        params: { path: { orderId: p.orderId } },
      });
      throwIfError(orderRes.error);

      const posRes = await client.GET("/Order/{orderId}/getPositions", {
        params: { path: { orderId: p.orderId } },
      });
      throwIfError(posRes.error);

      const orderData = orderRes.data as any;
      const posData = posRes.data as any;
      return {
        order: orderData?.objects?.[0] ?? orderData?.objects ?? orderData,
        positions: posData?.objects ?? posData,
      };
    },
  },

  get_order_pdf: {
    description: "PDF eines Angebots/Auftrags als Base64 abrufen",
    inputSchema: z.object({
      orderId: z.number().describe("ID des Angebots/Auftrags"),
      preventSendBy: z
        .boolean()
        .optional()
        .describe("true = Dokument dabei NICHT als versendet markieren (Standard true)"),
    }),
    handler: async (
      client: SevdeskClient,
      p: { orderId: number; preventSendBy?: boolean },
    ) => {
      const { data, error } = await client.GET("/Order/{orderId}/getPdf", {
        params: {
          path: { orderId: p.orderId },
          query: {
            download: true,
            preventSendBy: p.preventSendBy ?? true,
          } as any,
        },
      });
      throwIfError(error);
      return data;
    },
  },

  create_invoice_from_order: {
    description: "Aus einem Angebot/Auftrag eine Rechnung (Entwurf) erzeugen",
    inputSchema: z.object({
      orderId: z.number().describe("ID des Angebots/Auftrags"),
      type: z
        .enum(["percentage", "net", "gross"])
        .optional()
        .describe("Nur für Teil-/Abschlagsrechnungen: Art des Betrags"),
      amount: z
        .number()
        .optional()
        .describe("Nur für Teil-/Abschlagsrechnungen: Betrag bzw. Prozent"),
      partialType: z
        .enum(["RE", "TR", "AR"])
        .optional()
        .describe("RE=Rechnung (Standard), TR=Teilrechnung, AR=Abschlagsrechnung"),
    }),
    handler: async (client: SevdeskClient, p: any) => {
      const { data, error } = await client.POST("/Invoice/Factory/createInvoiceFromOrder", {
        body: {
          order: { id: p.orderId, objectName: "Order" },
          type: p.type,
          amount: p.amount,
          partialType: p.partialType,
        } as any,
      });
      throwIfError(error);
      return data;
    },
  },

  list_units: {
    description:
      "Verfügbare Einheiten (Stück, Std., pauschal …) mit IDs auflisten – für unityId in Positionen",
    inputSchema: z.object({}),
    handler: async (client: SevdeskClient) => client.request("GET", "/Unity"),
  },

  list_users: {
    description: "sevdesk-Benutzer (SevUser) auflisten – für contactPersonId",
    inputSchema: z.object({}),
    handler: async (client: SevdeskClient) => client.request("GET", "/SevUser"),
  },
};
