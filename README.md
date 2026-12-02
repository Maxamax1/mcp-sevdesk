# mcp-sevdesk

Ein MCP (Model Context Protocol) Server für die sevdesk API. Ermöglicht die Integration von sevdesk-Buchhaltungsfunktionen in Claude und andere MCP-kompatible Anwendungen.

## Features

- **Kontakte**: Erstellen, lesen, aktualisieren und löschen von Kontakten (Kunden, Lieferanten, Partner)
- **Rechnungen**: Auflisten, abrufen, als PDF exportieren, per E-Mail versenden, buchen und stornieren
- **Belege (Voucher)**: Verwalten von Eingangsrechnungen und Ausgaben, inkl. PDF-/Bild-Upload per API
- **Bankkonten**: Verwalten von Bankkonten und Transaktionen
- **Artikel**: Verwalten von Produkten und Dienstleistungen

## Installation

```bash
npm install
npm run generate-types
npm run build
```

## Konfiguration

Setze die Umgebungsvariable `SEVDESK_API_TOKEN` mit deinem sevdesk API-Token:

```bash
export SEVDESK_API_TOKEN="dein-32-zeichen-hex-token"
```

Den API-Token findest du in sevdesk unter: Einstellungen → Benutzer → API-Token

### OneDrive / SharePoint (optional)

Für `upload_voucher_file_from_onedrive` (private Dateien ohne öffentlichen Link) zusätzlich:

```bash
export AZURE_TENANT_ID="…"
export AZURE_CLIENT_ID="…"
export AZURE_CLIENT_SECRET="…"
```

Azure-App-Registrierung mit Application permission **`Files.Read.All`** und Admin-Consent. Funktioniert mit OneDrive for Business / SharePoint (M365), nicht mit persönlichem Outlook-OneDrive.

## Verwendung

### Als MCP-Server

Füge den Server zu deiner Claude Desktop Konfiguration hinzu (`~/.config/claude/claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "sevdesk": {
      "command": "node",
      "args": ["/pfad/zu/mcp-sevdesk/dist/index.js"],
      "env": {
        "SEVDESK_API_TOKEN": "dein-api-token",
        "AZURE_TENANT_ID": "optional-fuer-onedrive",
        "AZURE_CLIENT_ID": "optional-fuer-onedrive",
        "AZURE_CLIENT_SECRET": "optional-fuer-onedrive"
      }
    }
  }
}
```

### Direkt ausführen

```bash
SEVDESK_API_TOKEN="dein-token" npm start
```

## Verfügbare Tools

### Kontakte

| Tool | Beschreibung |
|------|-------------|
| `list_contacts` | Alle Kontakte auflisten |
| `get_contact` | Einzelnen Kontakt abrufen |
| `create_contact` | Neuen Kontakt erstellen |
| `update_contact` | Kontakt aktualisieren |
| `delete_contact` | Kontakt löschen |
| `list_countries` | Länder (StaticCountry) für Adressen |
| `create_contact_address` | Kontaktadresse inkl. Land anlegen (EU-Ausland/RC) |
| `list_contact_addresses` | Adressen eines Kontakts auflisten |

### Rechnungen

| Tool | Beschreibung |
|------|-------------|
| `list_invoices` | Alle Rechnungen auflisten |
| `get_invoice` | Einzelne Rechnung abrufen |
| `create_invoice` | Rechnung anlegen (Entwurf, taxRule 2.0) |
| `get_invoice_pdf` | Rechnung als PDF abrufen |
| `send_invoice_by_email` | Rechnung per E-Mail versenden |
| `mark_invoice_as_sent` | Rechnung als versendet markieren |
| `book_invoice` | Rechnung als bezahlt buchen |
| `cancel_invoice` | Rechnung stornieren |
| `create_invoice_from_order` | Rechnung aus Angebot/Auftrag erzeugen |

### Angebote / Aufträge

| Tool | Beschreibung |
|------|-------------|
| `list_orders` | Angebote/AB/Lieferscheine auflisten |
| `get_order` | Angebot/Auftrag inkl. Positionen abrufen |
| `create_order` | Angebot, AB oder Lieferschein anlegen |
| `get_order_pdf` | Angebot/Auftrag als PDF abrufen |
| `list_units` | Einheiten (Stück, Std. …) auflisten |
| `list_users` | sevdesk-Benutzer auflisten |

### Belege (Voucher)

| Tool | Beschreibung |
|------|-------------|
| `list_vouchers` | Alle Belege auflisten |
| `get_voucher` | Einzelnen Beleg abrufen |
| `book_voucher` | Beleg als bezahlt buchen |
| `get_voucher_positions` | Belegpositionen abrufen |
| `delete_voucher` | Beleg-Entwurf löschen (z. B. Duplikate) |
| `upload_voucher_file` | PDF/Bild/XML hochladen (`fileUrl` / `filePath` / Base64); optional an Entwurf anhängen |
| `upload_voucher_file_from_url` | Datei von HTTPS-URL laden und an Beleg-Entwurf anhängen (große PDFs) |
| `upload_voucher_file_from_onedrive` | Private OneDrive-/SharePoint-Datei per Graph (`driveId` + `itemId`) anhängen |
| `create_voucher` | Neuen Beleg anlegen, optional mit Datei (`fileUrl` / `filePath` / `fileBase64`) |
| `complete_voucher` | Entwurf vervollständigen, optional Datei anhängen |
| `approve_voucher` | Entwurf freigeben |
| `reset_voucher_to_open` | Bezahlt → offen (löst Zahlungen) |
| `reset_voucher_to_draft` | Offen → Entwurf (nötig vor Datei-Anhang an freigegebene Belege) |
| `voucher_worklist` | Entwürfe/offene Belege kompakt auflisten |
| `list_booking_accounts` | Buchungskonten inkl. Steuerregeln |

Große Beleg-PDFs bitte **nicht** als Base64 übergeben. Bevorzugt:

1. Datei in OneDrive legen → `upload_voucher_file_from_onedrive({ voucherId, driveId, itemId })`
2. oder öffentlichen HTTPS-Link → `upload_voucher_file_from_url` / `fileUrl`

Dateien lassen sich API-seitig nur an **Entwürfe** anhängen; freigegebene/bezahlte Belege zuerst mit `reset_voucher_to_*` zurücksetzen.

**Reverse Charge / EU-Ausland:** Steuerregel **14** = RC §13b Abs. 1 EU. Lieferanten als Kontakt mit korrektem Land anlegen (`list_countries` → `create_contact_address`), nicht nur als Freitext – sonst zeigt die sevdesk-UI oft „Deutschland“.

### Bankkonten

| Tool | Beschreibung |
|------|-------------|
| `list_check_accounts` | Alle Bankkonten auflisten |
| `get_check_account` | Einzelnes Bankkonto abrufen |
| `get_check_account_balance` | Kontostand abrufen |
| `list_transactions` | Transaktionen auflisten |
| `get_transaction` | Einzelne Transaktion abrufen |
| `create_transaction` | Neue Transaktion erstellen |

### Artikel

| Tool | Beschreibung |
|------|-------------|
| `list_parts` | Alle Artikel auflisten |
| `get_part` | Einzelnen Artikel abrufen |
| `create_part` | Neuen Artikel erstellen |
| `update_part` | Artikel aktualisieren |
| `get_part_stock` | Lagerbestand abrufen |

## API-Referenz

Dieser Server basiert auf der offiziellen sevdesk API v1. Weitere Informationen zur API findest du in der [sevdesk API-Dokumentation](https://api.sevdesk.de/).

## Offline-Prüfungen

Nach `npm ci --ignore-scripts` und `npm run generate-types` führt `npm run test:offline` Build und MCP-Protokolltests aus. Alle Tools werden mit synthetischem Token und abgefangenem HTTP geprüft, einschließlich Schreibaktionen, ungültigen Eingaben und API-Fehlern. Es werden keine echten Kontakte, Rechnungen oder Buchungen verändert und keine E-Mails versandt.

CI prüft dies unter Node 22 und 24 sowie mit `npm audit --audit-level=moderate`. `npm test` bleibt die bestehende Integrationstestsuite; ihre Tests werden ohne `SEVDESK_API_TOKEN` übersprungen und ersetzen keine Offline-Prüfung.

## Lizenz

MIT
