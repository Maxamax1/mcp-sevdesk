import { z } from "zod";
import type { SevdeskClient } from "../client.js";

export const contactTools = {
  list_contacts: {
    description: "List all contacts from sevdesk. Supports filtering by various parameters.",
    inputSchema: z.object({
      depth: z.number().optional().describe("Defines depth of sub-objects returned"),
      customerNumber: z.string().optional().describe("Filter by customer number"),
      name: z.string().optional().describe("Filter by contact name"),
      limit: z.number().optional().describe("Limit the number of results (max 1000)"),
      offset: z.number().optional().describe("Skip a number of results"),
    }),
    handler: async (client: SevdeskClient, params: {
      depth?: number;
      customerNumber?: string;
      name?: string;
      limit?: number;
      offset?: number;
    }) => {
      const { data, error } = await client.GET("/Contact", {
        params: {
          query: {
            depth: params.depth as "0" | "1" | undefined,
            customerNumber: params.customerNumber,
            name: params.name,
            limit: params.limit,
            offset: params.offset,
          },
        },
      });
      if (error) throw new Error(JSON.stringify(error));
      return data;
    },
  },

  get_contact: {
    description: "Get a specific contact by ID from sevdesk",
    inputSchema: z.object({
      contactId: z.number().describe("The ID of the contact to retrieve"),
    }),
    handler: async (client: SevdeskClient, params: { contactId: number }) => {
      const { data, error } = await client.GET("/Contact/{contactId}", {
        params: {
          path: { contactId: params.contactId },
        },
      });
      if (error) throw new Error(JSON.stringify(error));
      return data;
    },
  },

  create_contact: {
    description: "Create a new contact in sevdesk",
    inputSchema: z.object({
      name: z.string().optional().describe("The name of the contact (for organizations)"),
      surename: z.string().optional().describe("The surname of the contact person"),
      familyname: z.string().optional().describe("The family name of the contact person"),
      customerNumber: z.string().optional().describe("Customer number"),
      description: z.string().optional().describe("Description of the contact"),
      categoryId: z.number().describe("Category ID (3 = customer, 4 = supplier, 28 = partner)"),
    }),
    handler: async (client: SevdeskClient, params: {
      name?: string;
      surename?: string;
      familyname?: string;
      customerNumber?: string;
      description?: string;
      categoryId: number;
    }) => {
      const { data, error } = await client.POST("/Contact", {
        body: {
          name: params.name,
          surename: params.surename,
          familyname: params.familyname,
          customerNumber: params.customerNumber,
          description: params.description,
          category: {
            id: params.categoryId,
            objectName: "Category",
          },
        } as any,
      });
      if (error) throw new Error(JSON.stringify(error));
      return data;
    },
  },

  update_contact: {
    description: "Update an existing contact in sevdesk",
    inputSchema: z.object({
      contactId: z.number().describe("The ID of the contact to update"),
      name: z.string().optional().describe("The name of the contact"),
      surename: z.string().optional().describe("The surname"),
      familyname: z.string().optional().describe("The family name"),
      customerNumber: z.string().optional().describe("Customer number"),
      description: z.string().optional().describe("Description"),
    }),
    handler: async (client: SevdeskClient, params: {
      contactId: number;
      name?: string;
      surename?: string;
      familyname?: string;
      customerNumber?: string;
      description?: string;
    }) => {
      const { contactId, ...updateData } = params;
      const { data, error } = await client.PUT("/Contact/{contactId}", {
        params: {
          path: { contactId },
        },
        body: updateData as any,
      });
      if (error) throw new Error(JSON.stringify(error));
      return data;
    },
  },

  delete_contact: {
    description: "Delete a contact from sevdesk",
    inputSchema: z.object({
      contactId: z.number().describe("The ID of the contact to delete"),
    }),
    handler: async (client: SevdeskClient, params: { contactId: number }) => {
      const { data, error } = await client.DELETE("/Contact/{contactId}", {
        params: {
          path: { contactId: params.contactId },
        },
      });
      if (error) throw new Error(JSON.stringify(error));
      return data ?? { success: true };
    },
  },

  list_countries: {
    description:
      "Alle Länder (StaticCountry) mit IDs auflisten – für create_contact_address.countryId (z. B. Irland, USA, Schweiz).",
    inputSchema: z.object({
      search: z.string().optional().describe("Filter nach Name/Code, z. B. 'Irland', 'USA', 'CH', 'Switzerland'"),
    }),
    handler: async (client: SevdeskClient, params: { search?: string }) => {
      const pageSize = 1000;
      const list: any[] = [];
      for (let offset = 0; ; offset += pageSize) {
        const r = await client.request("GET", "/StaticCountry", {
          query: { limit: pageSize, offset },
        });
        const batch: any[] = r?.objects ?? [];
        list.push(...batch);
        if (batch.length < pageSize) break;
      }
      const filtered = params.search
        ? list.filter((c) => {
            const q = params.search!.toLowerCase();
            const hay = `${c.name ?? ""} ${c.nameEn ?? ""} ${c.code ?? ""} ${c.translatedName ?? ""}`.toLowerCase();
            return hay.includes(q);
          })
        : list;
      return filtered.map((c) => ({
        id: Number(c.id),
        name: c.name ?? c.translatedName ?? c.nameEn,
        code: c.code ?? null,
      }));
    },
  },

  create_contact_address: {
    description:
      "Adresse inkl. Land für einen Kontakt anlegen. Wichtig für Reverse Charge / EU-Ausland: Lieferanten-Kontakt braucht das richtige Land (z. B. Irland), sonst zeigt die Beleg-UI oft Deutschland.",
    inputSchema: z.object({
      contactId: z.number().describe("ID des Kontakts"),
      countryId: z.number().describe("StaticCountry-ID (list_countries), z. B. Irland"),
      street: z.string().optional().describe("Straße und Hausnummer"),
      zip: z.string().optional().describe("PLZ"),
      city: z.string().optional().describe("Ort"),
      name: z.string().optional().describe("Optionaler Adressname (Abteilung, c/o)"),
      categoryId: z
        .number()
        .optional()
        .describe("Adress-Kategorie-ID (Category objectType=ContactAddress); leer = sevdesk-Standard"),
    }),
    handler: async (
      client: SevdeskClient,
      params: {
        contactId: number;
        countryId: number;
        street?: string;
        zip?: string;
        city?: string;
        name?: string;
        categoryId?: number;
      },
    ) => {
      const body: any = {
        contact: { id: params.contactId, objectName: "Contact" },
        country: { id: params.countryId, objectName: "StaticCountry" },
        street: params.street,
        zip: params.zip,
        city: params.city,
        name: params.name,
      };
      if (params.categoryId !== undefined) {
        body.category = { id: params.categoryId, objectName: "Category" };
      }
      const { data, error } = await client.POST("/ContactAddress", { body });
      if (error) throw new Error(JSON.stringify(error));
      return data;
    },
  },

  list_contact_addresses: {
    description: "Adressen eines Kontakts auflisten (inkl. Land) – prüfen, ob EU-/Ausland korrekt gesetzt ist.",
    inputSchema: z.object({
      contactId: z.number().describe("ID des Kontakts"),
    }),
    handler: async (client: SevdeskClient, params: { contactId: number }) => {
      return client.request("GET", "/ContactAddress", {
        query: {
          "contact[id]": params.contactId,
          "contact[objectName]": "Contact",
        },
      });
    },
  },
};
