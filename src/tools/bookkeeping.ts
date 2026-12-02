import { z } from "zod";
import type { SevdeskClient } from "../client.js";
import { resolveFileBytes, sevdeskRequest, sevdeskUploadTempFile } from "../client.js";

/**
 * Belegbuchhaltung (sevdesk-Update 2.0):
 *  - Buchungskonten (AccountDatev) inkl. erlaubter Steuerregeln nachschlagen
 *  - Arbeitsliste der Beleg-Entwürfe (z. B. aus dem sevdesk-Mail-Import)
 *  - Entwürfe vervollständigen (Lieferant, Datum, Positionen mit Konto/Steuer)
 *  - neue Belege anlegen (optional mit PDF), Belege freigeben
 *  - offene Bankumsätze für den Abgleich auflisten
 *
 * Konvention in sevdesk: creditDebit "C" = Ausgabe/Eingangsrechnung, "D" = Einnahme.
 */

function token(): string {
  const t = process.env.SEVDESK_API_TOKEN;
  if (!t) throw new Error("SEVDESK_API_TOKEN fehlt");
  return t;
}

async function sev(
  method: "GET" | "POST" | "PUT",
  path: string,
  opts: { query?: Record<string, string | number | boolean | undefined>; body?: unknown } = {},
): Promise<any> {
  return sevdeskRequest(token(), method, path, opts);
}

/** YYYY-MM-DD → dd.mm.yyyy (Format, das sevdesk für Belege dokumentiert). */
function deDate(d?: string | null): string | undefined {
  if (!d) return undefined;
  const m = d.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : d;
}

function isoDay(d?: string | null): string | null {
  return d ? String(d).slice(0, 10) : null;
}

// ---------- Buchungskonten ----------

type AccountGuide = {
  accountDatevId: number;
  accountNumber: string;
  accountName: string;
  description?: string;
  allowedTaxRules?: { id: number; name: string; description: string; taxRates: string[] }[];
  allowedReceiptTypes?: string[];
};

const accountCache: Record<string, { at: number; data: AccountGuide[] }> = {};

async function accounts(kind: "expense" | "revenue" | "all"): Promise<AccountGuide[]> {
  const hit = accountCache[kind];
  if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.data;
  const path =
    kind === "expense" ? "/ReceiptGuidance/forExpense" : kind === "revenue" ? "/ReceiptGuidance/forRevenue" : "/ReceiptGuidance/forAllAccounts";
  const data: AccountGuide[] = (await sev("GET", path))?.objects ?? [];
  accountCache[kind] = { at: Date.now(), data };
  return data;
}

// ---------- Voucher-Hilfen ----------

const positionSchema = z.object({
  accountDatevId: z.number().describe("Buchungskonto: accountDatevId aus list_booking_accounts"),
  amount: z.number().describe("Betrag der Position (brutto oder netto je nach amountsAre)"),
  taxRate: z.number().describe("Steuersatz in Prozent, z. B. 19, 7 oder 0"),
  comment: z.string().optional().describe("Positionstext, z. B. 'Druckerpapier'"),
});
type Position = z.infer<typeof positionSchema>;

const voucherFields = {
  supplierName: z
    .string()
    .optional()
    .describe("Lieferant als Freitext – nur wenn kein Kontakt. Bei Reverse Charge (12/13/14) vermeiden: UI zeigt sonst oft Deutschland."),
  supplierContactId: z
    .number()
    .optional()
    .describe(
      "Lieferant als Kontakt-ID (bevorzugt). Für EU-Ausland/RC Steuerregel 14: Kontaktadresse mit EU-Land setzen (list_countries + create_contact_address), z. B. Irland.",
    ),
  voucherDate: z.string().optional().describe("Belegdatum YYYY-MM-DD"),
  deliveryDate: z.string().optional().describe("Leistungsdatum YYYY-MM-DD (Standard: Belegdatum)"),
  paymentDeadline: z.string().optional().describe("Fälligkeit YYYY-MM-DD"),
  description: z.string().optional().describe("Belegnummer/Rechnungsnummer des Lieferanten"),
  taxRuleId: z
    .number()
    .optional()
    .describe(
      "Steuerregel-ID aus list_booking_accounts. Ausgaben: 9=Vorsteuer DE, 8=IG Erwerb, 10=ohne Vorsteuer, 12=RC §13b Abs.2, 13=RC ohne Vorsteuer, 14=RC §13b Abs.1 EU (= EU-Ausland in der UI). Für 12/13/14 Lieferanten-Kontakt mit korrektem Land nutzen (create_contact_address), nicht nur Freitext – sonst zeigt die UI oft Deutschland.",
    ),
  creditDebit: z.enum(["C", "D"]).optional().describe("C = Ausgabe/Eingangsrechnung (Standard), D = Einnahme"),
  currency: z.string().optional().describe("Währung, Standard EUR"),
  amountsAre: z.enum(["gross", "net"]).optional().describe("Positionsbeträge sind brutto (Standard) oder netto"),
  positions: z.array(positionSchema).optional().describe("Positionen; ersetzt alle bisherigen Positionen des Belegs"),
};

function mapPositions(positions: Position[], amountsAre: "gross" | "net") {
  const net = amountsAre === "net";
  return positions.map((p) => ({
    objectName: "VoucherPos",
    mapAll: true,
    accountDatev: { id: p.accountDatevId, objectName: "AccountDatev" },
    taxRate: p.taxRate,
    net,
    sumNet: net ? p.amount : undefined,
    sumGross: net ? undefined : p.amount,
    comment: p.comment ?? null,
  }));
}

/** Baut das voucher-Objekt aus bestehendem Beleg + Änderungen (mapAll=true → alle Felder mitschicken). */
function voucherObject(existing: any, p: any, status: number) {
  const supplier =
    p.supplierContactId !== undefined
      ? { id: p.supplierContactId, objectName: "Contact" }
      : p.supplierName !== undefined
        ? null
        : existing?.supplier ?? null;
  const voucherDate = deDate(p.voucherDate) ?? deDate(isoDay(existing?.voucherDate));
  return {
    ...(existing?.id ? { id: Number(existing.id) } : {}),
    objectName: "Voucher",
    mapAll: true,
    voucherDate,
    deliveryDate: deDate(p.deliveryDate) ?? deDate(isoDay(existing?.deliveryDate)) ?? voucherDate,
    paymentDeadline: deDate(p.paymentDeadline) ?? deDate(isoDay(existing?.paymentDeadline)) ?? null,
    supplier,
    supplierName: p.supplierName ?? (supplier ? null : existing?.supplierName ?? existing?.supplierNameAtSave ?? null),
    description: p.description ?? existing?.description ?? null,
    status,
    taxRule: { id: String(p.taxRuleId ?? existing?.taxRule?.id ?? 9), objectName: "TaxRule" },
    creditDebit: p.creditDebit ?? existing?.creditDebit ?? "C",
    voucherType: existing?.voucherType ?? "VOU",
    currency: p.currency ?? existing?.currency ?? "EUR",
    document: existing?.document ?? null,
  };
}

async function loadVoucher(id: number) {
  const v = (await sev("GET", `/Voucher/${id}`))?.objects?.[0];
  if (!v) throw new Error(`Beleg ${id} nicht gefunden`);
  const pos = (await sev("GET", "/VoucherPos", { query: { "voucher[id]": id, "voucher[objectName]": "Voucher" } }))?.objects ?? [];
  return { v, pos };
}

function compactVoucher(v: any, pos: any[] = []) {
  const missing: string[] = [];
  if (!pos.length) missing.push("Positionen/Konto");
  if (!Number(v.sumGross)) missing.push("Betrag");
  if (!v.supplier && !v.supplierName && !v.supplierNameAtSave) missing.push("Lieferant");
  if (!v.voucherDate) missing.push("Belegdatum");
  if (!v.document) missing.push("Belegdatei");
  const taxRuleId = v.taxRule?.id != null ? Number(v.taxRule.id) : null;
  const reverseCharge = taxRuleId != null && [12, 13, 14].includes(taxRuleId);
  const onlyFreitextSupplier = !v.supplier && Boolean(v.supplierName || v.supplierNameAtSave);
  return {
    id: Number(v.id),
    status: { "50": "Entwurf", "100": "offen", "1000": "bezahlt" }[String(v.status)] ?? v.status,
    art: v.creditDebit === "D" ? "Einnahme" : "Ausgabe",
    belegdatum: isoDay(v.voucherDate),
    lieferant: v.supplierName ?? v.supplierNameAtSave ?? (v.supplier ? `Kontakt ${v.supplier.id}` : null),
    lieferantKontaktId: v.supplier?.id != null ? Number(v.supplier.id) : null,
    belegnummer: v.description,
    brutto: Number(v.sumGross),
    netto: Number(v.sumNet),
    waehrung: v.currency,
    steuerregel: taxRuleId,
    hatDatei: Boolean(v.document),
    angelegt: isoDay(v.create),
    positionen: pos.map((p) => ({
      konto: p.accountDatev?.id ? Number(p.accountDatev.id) : null,
      steuersatz: Number(p.taxRate),
      brutto: Number(p.sumGross),
      text: p.comment,
    })),
    fehlt: missing,
    ...(reverseCharge && onlyFreitextSupplier
      ? {
          hinweis:
            "Reverse-Charge ohne Lieferanten-Kontakt: In der UI oft „Deutschland“. Kontakt mit EU-/Ausland-Adresse anlegen (create_contact_address) und als supplierContactId setzen; Regel 14 = EU-Ausland.",
        }
      : {}),
  };
}

async function uploadOptionalFile(p: {
  fileName?: string;
  fileBase64?: string;
  filePath?: string;
  fileUrl?: string;
}): Promise<string | undefined> {
  if (!p.fileBase64 && !p.filePath && !p.fileUrl) return undefined;
  const { bytes, fileName } = await resolveFileBytes({
    fileName: p.fileName,
    base64Content: p.fileBase64,
    filePath: p.filePath,
    fileUrl: p.fileUrl,
  });
  const uploaded = await sevdeskUploadTempFile(token(), fileName, bytes);
  return uploaded.filename;
}

const fileFields = {
  fileName: z.string().optional().describe("Dateiname der Belegdatei, z. B. rechnung.pdf"),
  fileUrl: z
    .string()
    .optional()
    .describe("HTTPS-URL zur Datei (bevorzugt bei großen PDFs; OneDrive-/Dropbox-Freigabe ok)"),
  filePath: z
    .string()
    .optional()
    .describe("Lokaler Pfad auf dem MCP-Host (nur wenn der Server die Datei sehen kann)"),
  fileBase64: z
    .string()
    .optional()
    .describe("Nur für kleine Dateien: Base64 ohne data:-Prefix. Große PDFs → fileUrl nutzen."),
};

// ---------- Tools ----------

export const bookkeepingTools = {
  list_booking_accounts: {
    description:
      "Buchungskonten (Kategorien) aus sevdesk mit accountDatevId und erlaubten Steuerregeln. Vor dem Anlegen/Vervollständigen eines Belegs aufrufen, um Konto und taxRuleId zu wählen.",
    inputSchema: z.object({
      kind: z.enum(["expense", "revenue", "all"]).optional().describe("expense = Ausgaben (Standard), revenue = Einnahmen, all = alle"),
      search: z.string().optional().describe("Suchbegriff in Kontoname/Beschreibung/Kontonummer, z. B. 'Software', 'Telefon', '6815'"),
    }),
    handler: async (_c: SevdeskClient, p: { kind?: "expense" | "revenue" | "all"; search?: string }) => {
      let list = await accounts(p.kind ?? "expense");
      if (p.search) {
        const words = p.search.toLowerCase().split(/\s+/).filter(Boolean);
        list = list.filter((a) => {
          const hay = `${a.accountNumber} ${a.accountName} ${a.description ?? ""}`.toLowerCase();
          return words.some((w) => hay.includes(w));
        });
      }
      return list.slice(0, 80).map((a) => ({
        accountDatevId: a.accountDatevId,
        nummer: a.accountNumber,
        name: a.accountName,
        beschreibung: a.description,
        steuerregeln: (a.allowedTaxRules ?? []).map((t) => ({ id: t.id, name: t.description, saetze: t.taxRates })),
      }));
    },
  },

  voucher_worklist: {
    description:
      "Arbeitsliste: Beleg-Entwürfe (Standard) bzw. offene Belege kompakt mit Positionen und Hinweis, was fehlt. Grundlage für die Freigabeliste.",
    inputSchema: z.object({
      status: z.enum(["50", "100"]).optional().describe("50 = Entwürfe (Standard), 100 = offen/unbezahlt"),
      limit: z.number().optional().describe("Max. Anzahl (Standard 30)"),
    }),
    handler: async (_c: SevdeskClient, p: { status?: "50" | "100"; limit?: number }) => {
      const list = (await sev("GET", "/Voucher", { query: { status: p.status ?? "50", limit: p.limit ?? 30, orderByCreate: "DESC" } }))?.objects ?? [];
      const out = [];
      for (const v of list) {
        const pos = (await sev("GET", "/VoucherPos", { query: { "voucher[id]": v.id, "voucher[objectName]": "Voucher" } }))?.objects ?? [];
        out.push(compactVoucher(v, pos));
      }
      return out;
    },
  },

  complete_voucher: {
    description:
      "Bestehenden Beleg (z. B. Entwurf aus dem Mail-Import) vervollständigen: Lieferant, Datum, Belegnummer, Steuerregel und Positionen mit Buchungskonto. Optional PDF per fileUrl/filePath/fileBase64 anhängen. Bleibt ENTWURF, außer finalize=true.",
    inputSchema: z.object({
      voucherId: z.number().describe("ID des Belegs"),
      ...voucherFields,
      ...fileFields,
      finalize: z.boolean().optional().describe("true = direkt freigeben (Status offen). Standard false = Entwurf"),
    }),
    handler: async (_c: SevdeskClient, p: any) => {
      const { v, pos } = await loadVoucher(p.voucherId);
      if (String(v.status) !== "50") throw new Error(`Beleg ${p.voucherId} ist kein Entwurf (Status ${v.status}) – nur Entwürfe werden geändert`);
      const filename = await uploadOptionalFile(p);
      // Attribute order matters: voucherPosDelete before filename
      const body: any = {
        voucher: voucherObject(v, p, p.finalize ? 100 : 50),
        voucherPosSave: p.positions?.length ? mapPositions(p.positions, p.amountsAre ?? "gross") : null,
        voucherPosDelete: p.positions?.length && pos.length ? pos.map((x: any) => ({ id: Number(x.id), objectName: "VoucherPos" })) : null,
        ...(filename ? { filename } : {}),
      };
      await sev("POST", "/Voucher/Factory/saveVoucher", { body });
      const saved = await loadVoucher(p.voucherId);
      return { ergebnis: "gespeichert", beleg: compactVoucher(saved.v, saved.pos) };
    },
  },

  create_voucher: {
    description:
      "Neuen Beleg (Ausgabe oder Einnahme) als ENTWURF anlegen, optional mit Belegdatei (bevorzugt fileUrl für große PDFs; alternativ filePath/fileBase64). Für Belege ohne Mail-Import oder Bankumsätze ohne Beleg.",
    inputSchema: z.object({
      ...voucherFields,
      positions: z.array(positionSchema).describe("Positionen (mind. eine)"),
      ...fileFields,
      finalize: z.boolean().optional().describe("true = direkt freigeben. Standard false = Entwurf"),
    }),
    handler: async (_c: SevdeskClient, p: any) => {
      const filename = await uploadOptionalFile(p);
      const body: any = {
        voucher: voucherObject(null, { ...p, voucherDate: p.voucherDate ?? new Date().toISOString().slice(0, 10) }, p.finalize ? 100 : 50),
        voucherPosSave: mapPositions(p.positions, p.amountsAre ?? "gross"),
        voucherPosDelete: null,
        ...(filename ? { filename } : {}),
      };
      const r = await sev("POST", "/Voucher/Factory/saveVoucher", { body });
      const id = Number(r?.objects?.voucher?.id ?? r?.objects?.id);
      if (!id) return r;
      const saved = await loadVoucher(id);
      return { ergebnis: "angelegt", beleg: compactVoucher(saved.v, saved.pos) };
    },
  },

  approve_voucher: {
    description:
      "Beleg-Entwurf freigeben (Status Entwurf → offen). Nur aufrufen, wenn der Nutzer den Beleg ausdrücklich freigegeben hat. Prüft vorher, dass Positionen und Betrag vorhanden sind.",
    inputSchema: z.object({ voucherId: z.number().describe("ID des Belegs") }),
    handler: async (_c: SevdeskClient, p: { voucherId: number }) => {
      const { v, pos } = await loadVoucher(p.voucherId);
      if (String(v.status) !== "50") throw new Error(`Beleg ${p.voucherId} ist kein Entwurf (Status ${v.status})`);
      if (!pos.length || !Number(v.sumGross)) throw new Error(`Beleg ${p.voucherId} hat noch keine Positionen/Betrag – erst complete_voucher`);
      await sev("POST", "/Voucher/Factory/saveVoucher", {
        body: { voucher: voucherObject(v, {}, 100), voucherPosSave: null, voucherPosDelete: null },
      });
      const saved = await loadVoucher(p.voucherId);
      return { ergebnis: "freigegeben", beleg: compactVoucher(saved.v, saved.pos) };
    },
  },

  list_open_transactions: {
    description:
      "Noch nicht zugeordnete Bankumsätze (Status 'erstellt') über alle oder ein Bankkonto – für den Abgleich mit Belegen/Rechnungen. Zuordnen dann mit book_voucher / book_invoice (checkAccountTransactionId).",
    inputSchema: z.object({
      checkAccountId: z.number().optional().describe("Nur dieses Bankkonto (Standard: alle Online-/Bankkonten)"),
      direction: z.enum(["out", "in", "all"]).optional().describe("out = Abbuchungen, in = Gutschriften, all (Standard)"),
      sinceDays: z.number().optional().describe("Nur Umsätze der letzten N Tage (Standard 90)"),
      limit: z.number().optional().describe("Max. Anzahl je Konto (Standard 100)"),
    }),
    handler: async (_c: SevdeskClient, p: any) => {
      const accs = p.checkAccountId
        ? [{ id: p.checkAccountId, name: "" }]
        : ((await sev("GET", "/CheckAccount"))?.objects ?? []).filter((a: any) => a.iban || a.type === "online");
      const since = Math.floor((Date.now() - (p.sinceDays ?? 90) * 86400_000) / 1000);
      const out: any[] = [];
      for (const a of accs) {
        const tx =
          (
            await sev("GET", "/CheckAccountTransaction", {
              query: {
                "checkAccount[id]": a.id,
                "checkAccount[objectName]": "CheckAccount",
                isBooked: false,
                startDate: since,
                onlyDebit: p.direction === "out" ? true : undefined,
                onlyCredit: p.direction === "in" ? true : undefined,
                limit: p.limit ?? 100,
              },
            })
          )?.objects ?? [];
        for (const t of tx) {
          if (String(t.status) !== "100") continue;
          out.push({
            transactionId: Number(t.id),
            checkAccountId: Number(a.id),
            konto: a.name,
            datum: isoDay(t.valueDate),
            betrag: Number(t.amount),
            gegenpartei: t.payeePayerName,
            verwendungszweck: t.paymtPurpose,
          });
        }
      }
      return out.sort((x, y) => String(y.datum).localeCompare(String(x.datum)));
    },
  },
};
