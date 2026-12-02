import { z } from "zod";
import type { SevdeskClient } from "../client.js";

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

const BASE_URL = "https://my.sevdesk.de/api/v1";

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
  const url = new URL(BASE_URL + path);
  for (const [k, v] of Object.entries(opts.query ?? {})) {
    if (v !== undefined) url.searchParams.set(k, String(v));
  }
  const res = await fetch(url, {
    method,
    headers: { Authorization: token(), "Content-Type": "application/json", Accept: "application/json" },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json: any;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  if (!res.ok) throw new Error(`sevdesk ${method} ${path} -> HTTP ${res.status}: ${text.slice(0, 1500)}`);
  return json;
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
  supplierName: z.string().optional().describe("Lieferant als Freitext (wenn kein Kontakt existiert)"),
  supplierContactId: z.number().optional().describe("Lieferant als sevdesk-Kontakt-ID (bevorzugt, falls vorhanden)"),
  voucherDate: z.string().optional().describe("Belegdatum YYYY-MM-DD"),
  deliveryDate: z.string().optional().describe("Leistungsdatum YYYY-MM-DD (Standard: Belegdatum)"),
  paymentDeadline: z.string().optional().describe("Fälligkeit YYYY-MM-DD"),
  description: z.string().optional().describe("Belegnummer/Rechnungsnummer des Lieferanten"),
  taxRuleId: z
    .number()
    .optional()
    .describe("Steuerregel-ID aus allowedTaxRules des gewählten Kontos (z. B. 9 = Vorsteuerabziehbare Aufwendungen, 12 = Reverse Charge Ausland)"),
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
  return {
    id: Number(v.id),
    status: { "50": "Entwurf", "100": "offen", "1000": "bezahlt" }[String(v.status)] ?? v.status,
    art: v.creditDebit === "D" ? "Einnahme" : "Ausgabe",
    belegdatum: isoDay(v.voucherDate),
    lieferant: v.supplierName ?? v.supplierNameAtSave ?? (v.supplier ? `Kontakt ${v.supplier.id}` : null),
    belegnummer: v.description,
    brutto: Number(v.sumGross),
    netto: Number(v.sumNet),
    waehrung: v.currency,
    steuerregel: v.taxRule?.id ?? null,
    hatDatei: Boolean(v.document),
    angelegt: isoDay(v.create),
    positionen: pos.map((p) => ({
      konto: p.accountDatev?.id ? Number(p.accountDatev.id) : null,
      steuersatz: Number(p.taxRate),
      brutto: Number(p.sumGross),
      text: p.comment,
    })),
    fehlt: missing,
  };
}

async function uploadTempFile(fileName: string, base64: string): Promise<string> {
  const form = new FormData();
  const bytes = Buffer.from(base64, "base64");
  const type = fileName.toLowerCase().endsWith(".xml") ? "application/xml" : fileName.toLowerCase().match(/\.(jpe?g)$/) ? "image/jpeg" : fileName.toLowerCase().endsWith(".png") ? "image/png" : "application/pdf";
  form.append("file", new Blob([bytes], { type }), fileName);
  const res = await fetch(BASE_URL + "/Voucher/Factory/uploadTempFile", {
    method: "POST",
    headers: { Authorization: token(), Accept: "application/json" },
    body: form,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Upload fehlgeschlagen: HTTP ${res.status}: ${text.slice(0, 800)}`);
  const filename = JSON.parse(text)?.objects?.filename;
  if (!filename) throw new Error(`Upload ohne Dateiname: ${text.slice(0, 500)}`);
  return filename;
}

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
      "Bestehenden Beleg (z. B. Entwurf aus dem Mail-Import) vervollständigen: Lieferant, Datum, Belegnummer, Steuerregel und Positionen mit Buchungskonto. Bleibt ENTWURF, außer finalize=true. Die Belegdatei bleibt erhalten.",
    inputSchema: z.object({
      voucherId: z.number().describe("ID des Belegs"),
      ...voucherFields,
      finalize: z.boolean().optional().describe("true = direkt freigeben (Status offen). Standard false = Entwurf"),
    }),
    handler: async (_c: SevdeskClient, p: any) => {
      const { v, pos } = await loadVoucher(p.voucherId);
      if (String(v.status) !== "50") throw new Error(`Beleg ${p.voucherId} ist kein Entwurf (Status ${v.status}) – nur Entwürfe werden geändert`);
      const body: any = {
        voucher: voucherObject(v, p, p.finalize ? 100 : 50),
        voucherPosSave: p.positions?.length ? mapPositions(p.positions, p.amountsAre ?? "gross") : null,
        voucherPosDelete: p.positions?.length && pos.length ? pos.map((x: any) => ({ id: Number(x.id), objectName: "VoucherPos" })) : null,
      };
      const r = await sev("POST", "/Voucher/Factory/saveVoucher", { body });
      const saved = await loadVoucher(p.voucherId);
      return { ergebnis: "gespeichert", beleg: compactVoucher(saved.v, saved.pos), raw: r?.objects ? undefined : r };
    },
  },

  create_voucher: {
    description:
      "Neuen Beleg (Ausgabe oder Einnahme) als ENTWURF anlegen, optional mit Belegdatei (Base64, max. wenige MB). Für Belege, die nicht über den Mail-Import kommen, oder Bankumsätze ohne Beleg.",
    inputSchema: z.object({
      ...voucherFields,
      positions: z.array(positionSchema).describe("Positionen (mind. eine)"),
      fileName: z.string().optional().describe("Dateiname der Belegdatei, z. B. rechnung.pdf"),
      fileBase64: z.string().optional().describe("Belegdatei als Base64"),
      finalize: z.boolean().optional().describe("true = direkt freigeben. Standard false = Entwurf"),
    }),
    handler: async (_c: SevdeskClient, p: any) => {
      const filename = p.fileBase64 ? await uploadTempFile(p.fileName ?? "beleg.pdf", p.fileBase64) : undefined;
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
