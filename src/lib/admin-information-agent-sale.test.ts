import { AdminRequiredError } from "@/lib/api-errors";
import { assertAdmin } from "@/lib/admin-auth.server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ from: vi.fn(), courtFallback: vi.fn() }));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: mocks.from },
}));
vi.mock("@/lib/information-agent/court-registry", () => ({
  findCourtRegistryFallback: mocks.courtFallback,
}));

import {
  classifyInformationAgentSaleContacts,
  loadAdminInformationAgentEmailAvailability,
  loadAdminInformationAgentSale,
} from "./admin-information-agent-sale";

const saleId = "11111111-1111-4111-8111-111111111111";
const auth = { isAdmin: true };

function baseQuery(data: unknown, error: unknown = null) {
  const query = {
    select: vi.fn(),
    eq: vi.fn(),
    maybeSingle: vi.fn(),
  };
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  query.maybeSingle.mockResolvedValue({ data, error });
  return query;
}

function documentsQuery(data: unknown[], error: unknown = null) {
  const query = {
    select: vi.fn(),
    in: vi.fn(),
    order: vi.fn(),
    limit: vi.fn(),
  };
  query.select.mockReturnValue(query);
  query.in.mockReturnValue(query);
  query.order.mockReturnValue(query);
  query.limit.mockResolvedValue({ data, error });
  return query;
}

function sourcePresenceQuery(data: unknown[], error: unknown = null) {
  const query = {
    select: vi.fn(),
    eq: vi.fn(),
  };
  query.select.mockReturnValue(query);
  query.eq.mockResolvedValue({ data, error });
  return query;
}

function registryQuery(data: unknown[], error: unknown = null) {
  const query = {
    select: vi.fn(),
    eq: vi.fn(),
    or: vi.fn(),
    neq: vi.fn(),
    order: vi.fn(),
    limit: vi.fn(),
  };
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  query.or.mockReturnValue(query);
  query.neq.mockReturnValue(query);
  query.order.mockReturnValue(query);
  query.limit.mockResolvedValue({ data, error });
  return query;
}

function setup({
  sale,
  documents = [],
  sourcePresence = [],
  registryContacts = [],
  saleError = null,
  documentsError = null,
  sourcePresenceError = null,
  registryError = null,
}: {
  sale: unknown;
  documents?: unknown[];
  sourcePresence?: unknown[];
  registryContacts?: unknown[];
  saleError?: unknown;
  documentsError?: unknown;
  sourcePresenceError?: unknown;
  registryError?: unknown;
}) {
  const saleQuery = baseQuery(sale, saleError);
  const docsQuery = documentsQuery(documents, documentsError);
  const sourcePresenceQueryInstance = sourcePresenceQuery(sourcePresence, sourcePresenceError);
  const registry = registryQuery(registryContacts, registryError);
  mocks.from.mockImplementation((table: string) => {
    if (table === "auction_sales") return saleQuery;
    if (table === "auction_documents") return docsQuery;
    if (table === "auction_sale_source_presence") return sourcePresenceQueryInstance;
    if (table === "information_agent_contacts") return registry;
    throw new Error(`unexpected table ${table}`);
  });
  return { saleQuery, docsQuery, sourcePresenceQuery: sourcePresenceQueryInstance, registry };
}

const quarantinedInternalSale = {
  id: saleId,
  status: "upcoming",
  premium_readiness_status: "internal_only",
  raw_payload: {
    publication_quarantine: "source_detail_excluded",
    source_description: "Maître Dupont — contact dupont@example.test",
    llm_display_description: "Synthèse interne.",
    source_conflicts: [
      {
        field: "starting_price_eur",
        selected: "120000",
        alternative: "125000",
        selected_source: "primary-source",
        alternative_source: "second-source",
      },
    ],
    source_checks: {
      starting_price_eur: { checked_at: "2026-10-07T12:00:00Z" },
    },
    source_presence: {
      raw_only: {
        state: "raw-only",
        availability: "available",
        checked_at: "2026-10-07T12:00:00Z",
      },
    },
    source_blocks: {
      lawyer: "Maître Dupont dupont@example.test",
      page_text: "Conditions de vente à confirmer.",
    },
    pdf_occupancy_candidates: [
      {
        value: "occupied",
        evidence: "Occupé par M. Exemple, locataire",
        page_number: 14,
        document_type: "pv_huissier",
        document_label: "PV descriptif",
      },
    ],
    source_energy_diagnostics: { dpe_class: "E", ges_class: "D" },
    visit_contact: "04 00 00 00 00",
    raw_image_url: "https://assets.example.test/front.jpg",
    source_images: [
      "https://assets.example.test/front.jpg",
      "https://assets.example.test/logo.png",
      "https://assets.example.test/plan.pdf",
    ],
  },
  observations: [
    {
      source_name: "second-source",
      source_url: "https://second.example.test/annonce/9",
      raw_payload: {
        source_blocks: { contact: "Etude second@example.test" },
        source_images: ["https://assets.example.test/second.jpg"],
      },
    },
  ],
  source_name: "primary-source",
  source_url: "https://source.example.test/sale/1",
  primary_source: "primary-source",
  title: "Appartement à Paris",
  description: "Description publique du lot.",
  city: "Paris",
  department: "75",
  postal_code: "75001",
  address: "1 rue de Test",
  tribunal: "Tribunal judiciaire de Paris",
  tribunal_code: "7501",
  property_type: "apartment",
  starting_price_eur: 120000,
  sale_date: "2026-12-10T09:00:00Z",
  visit_dates: ["2026-12-01T10:00:00Z"],
  lawyer_name: "Maître Dupont",
  lawyer_contact: "dupont@example.test",
  occupancy_status: "unknown",
  app_surface_m2: 42,
  rooms_count: 2,
  sale_procedure: { verification: { status: "pending" } },
  documents: [{ url: "https://source.example.test/conditions.pdf" }],
  quality_flags: [],
  sale_venue_type: "tribunal",
  sale_legal_framework: "judicial_seizure",
  sale_verification_status: "pending",
  created_at: "2026-10-01T00:00:00Z",
  updated_at: "2026-10-07T00:00:00Z",
};

beforeEach(() => vi.resetAllMocks());

describe("admin information-agent sale loader", () => {
  it("loads an internal quarantined sale without using the public projection", async () => {
    const { saleQuery, docsQuery, sourcePresenceQuery } = setup({
      sale: quarantinedInternalSale,
      sourcePresence: [
        {
          source_name: "diagnostics",
          state: "missing",
          availability: "absent",
          checked_at: "2026-10-07T12:00:00Z",
          extras: { audit_error: { code: "timeout" } },
        },
      ],
      documents: [
        {
          document_url: "https://source.example.test/conditions.pdf",
          label: "Cahier des conditions",
          document_type: "conditions",
          extraction_status: "extracted",
          download_status: "downloaded",
          docling_status: "complete",
          text_chars: 4200,
        },
      ],
    });

    const sale = await loadAdminInformationAgentSale({ auth, saleId });

    expect(sale.id).toBe(saleId);
    expect(sale.status).toBe("upcoming");
    expect(sale.source_description).toContain("dupont@example.test");
    expect(sale.source_conflicts).toEqual([
      {
        field: "starting_price_eur",
        selected: "120000",
        alternative: "125000",
        selected_source: "primary-source",
        alternative_source: "second-source",
      },
    ]);
    expect(sale.source_checks).toEqual({
      starting_price_eur: { checked_at: "2026-10-07T12:00:00Z" },
    });
    expect(sale.source_presence).toEqual({
      diagnostics: {
        audit_error: { code: "timeout" },
        state: "missing",
        availability: "absent",
        checked_at: "2026-10-07T12:00:00Z",
      },
    });
    expect(sale.source_blocks).toEqual(quarantinedInternalSale.raw_payload.source_blocks);
    expect(sale.source_blocks_by_source).toEqual({
      "primary-source:primary": quarantinedInternalSale.raw_payload.source_blocks,
      "second-source:1": quarantinedInternalSale.observations[0].raw_payload.source_blocks,
    });
    expect(sale.documents_rich).toEqual([
      {
        url: "https://source.example.test/conditions.pdf",
        label: "Cahier des conditions",
        type: "conditions",
        document_type: "conditions",
        extraction_status: "extracted",
        download_status: "downloaded",
        docling_status: "complete",
        text_chars: 4200,
      },
    ]);
    expect(sale.media).toEqual([
      {
        type: "image",
        url: "https://assets.example.test/front.jpg",
        source: "primary-source",
      },
      {
        type: "image",
        url: "https://assets.example.test/second.jpg",
        source: "second-source",
      },
    ]);
    expect(sale).not.toHaveProperty("raw_payload");
    expect(sale).not.toHaveProperty("observations");

    expect(mocks.from).toHaveBeenCalledWith("auction_sales");
    expect(mocks.from).toHaveBeenCalledWith("auction_documents");
    expect(mocks.from).toHaveBeenCalledWith("auction_sale_source_presence");
    expect(mocks.from).not.toHaveBeenCalledWith("v_auction_sales_app");
    expect(saleQuery.select).toHaveBeenCalledWith(
      expect.not.stringContaining("v_auction_sales_app"),
    );
    expect(saleQuery.select).toHaveBeenCalledWith(expect.not.stringContaining("media"));
    // Les pièces de toutes les sources de la fiche sont lues, pas seulement l'annonce principale.
    expect(docsQuery.in).toHaveBeenCalledWith("source_url", [
      quarantinedInternalSale.source_url,
      "https://second.example.test/annonce/9",
    ]);
    expect(sale.source_block_urls).toEqual({
      "primary-source:primary": quarantinedInternalSale.source_url,
      "second-source:1": "https://second.example.test/annonce/9",
    });
    expect(sale.information_agent_signals).toEqual({
      pdfFacts: {
        occupancy: { documentLabel: "PV descriptif", documentType: "pv_huissier", page: 14 },
      },
      energyClasses: { dpe: "E", ges: "D" },
      cadastre: null,
      visitContact: true,
    });
    // Les extraits des PDF (données personnelles possibles) ne sont jamais recopiés.
    expect(JSON.stringify(sale)).not.toContain("locataire");
    expect(docsQuery.select).toHaveBeenCalledWith(
      "document_url,label,document_type,extraction_status,download_status,docling_status,text_chars",
    );
    expect(sourcePresenceQuery.select).toHaveBeenCalledWith(
      "source_name,availability,state,attempted_at,checked_at,run_id,extras",
    );
    expect(sourcePresenceQuery.eq).toHaveBeenCalledWith("sale_id", saleId);
  });

  it("reads the internal registry addresses of this sale only, never the public projection", async () => {
    const { registry } = setup({
      sale: quarantinedInternalSale,
      registryContacts: [
        {
          email: "maitre@exemple.test",
          display_name: "Maître Exemple, Avocat",
          role: "lawyer",
          source_name: "licitor",
          source_url: "https://www.licitor.com/annonce/10/99/99/x/109999.html",
          observed_at: "2026-10-14T10:00:00Z",
          channel: "licitor_cloudflare_decoded",
        },
        {
          email: "contact@exemple.test",
          display_name: "SELARL Exemple Avocats",
          role: "lawyer",
          source_name: "avoventes",
          source_url: "https://avoventes.fr/enchere/un-bien-exemple",
          observed_at: "2026-10-14T10:00:00Z",
          channel: "avoventes_script_decoded",
        },
        {
          email: "camille@exemple.test",
          display_name: "Camille Exemple",
          role: "notary",
          source_name: "notaires",
          source_url: null,
          observed_at: "2026-10-14T10:00:00Z",
          channel: "listing_named_person",
        },
      ],
    });

    const sale = await loadAdminInformationAgentSale({ auth, saleId });

    expect(sale.registry_contacts).toEqual([
      {
        email: "maitre@exemple.test",
        displayName: "Maître Exemple, Avocat",
        role: "lawyer",
        sourceName: "licitor",
        sourceUrl: "https://www.licitor.com/annonce/10/99/99/x/109999.html",
        observedAt: "2026-10-14T10:00:00Z",
        namedPerson: false,
        licitorDecoded: true,
      },
      {
        email: "contact@exemple.test",
        displayName: "SELARL Exemple Avocats",
        role: "lawyer",
        sourceName: "avoventes",
        sourceUrl: "https://avoventes.fr/enchere/un-bien-exemple",
        observedAt: "2026-10-14T10:00:00Z",
        namedPerson: false,
        licitorDecoded: false,
      },
      {
        email: "camille@exemple.test",
        displayName: "Camille Exemple",
        role: "notary",
        sourceName: "notaires",
        sourceUrl: null,
        observedAt: "2026-10-14T10:00:00Z",
        namedPerson: true,
        licitorDecoded: false,
      },
    ]);
    expect(registry.eq).toHaveBeenCalledWith("scope_sale_id", saleId);
    // Canaux du pipeline et adresses retrouvées par l'agent ; jamais une saisie de l'équipe ni un annuaire.
    expect(registry.or).toHaveBeenCalledWith(
      "and(source_kind.eq.sale_listing,metadata->>observation_channel.in.(licitor_cloudflare_decoded,avoventes_script_decoded,listing_named_person)),source_kind.in.(other_listing,firm_website)",
    );
    expect(registry.neq).toHaveBeenCalledWith("opposition_status", "opposed");
    expect(registry.neq).toHaveBeenCalledWith("bounce_status", "permanent");
    // L'adresse du registre n'est recopiée dans aucun champ de la vente.
    const { registry_contacts: _internal, ...visible } = sale;
    expect(JSON.stringify(visible)).not.toMatch(/(?:maitre|contact|camille)@exemple\.test/);
  });

  it("degrades to no registry address, without leaking anything, when the registry cannot be read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    setup({
      sale: quarantinedInternalSale,
      registryError: { code: "42501", message: "denied for maitre@exemple.test" },
    });

    const sale = await loadAdminInformationAgentSale({ auth, saleId });

    expect(sale.registry_contacts).toEqual([]);
    expect(sale.id).toBe(saleId);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("maitre@exemple.test");
    expect(JSON.stringify(warn.mock.calls)).toContain("42501");
    warn.mockRestore();
  });

  it("refuses a non-admin before touching the service-role data", async () => {
    await expect(
      loadAdminInformationAgentSale({ auth: { isAdmin: false }, saleId }),
    ).rejects.toThrow(AdminRequiredError);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("never falls back to raw source presence, even when the projection relation is reported absent", async () => {
    setup({
      sale: quarantinedInternalSale,
      sourcePresenceError: {
        code: "PGRST205",
        message: "Could not find the table 'public.auction_sale_source_presence'",
      },
    });

    await expect(loadAdminInformationAgentSale({ auth, saleId })).rejects.toMatchObject({
      code: "PGRST205",
    });
  });

  it("does not fall back to stale raw presence when the projection is empty", async () => {
    setup({ sale: quarantinedInternalSale, sourcePresence: [] });

    const sale = await loadAdminInformationAgentSale({ auth, saleId });

    expect(sale.source_presence).toBeNull();
  });

  it("fails closed on projection permission errors", async () => {
    setup({
      sale: quarantinedInternalSale,
      sourcePresenceError: { code: "42501", message: "permission denied" },
    });

    await expect(loadAdminInformationAgentSale({ auth, saleId })).rejects.toMatchObject({
      code: "42501",
    });
  });

  it("rejects a sale that is no longer available for a request", async () => {
    setup({ sale: { ...quarantinedInternalSale, status: "past" } });

    await expect(loadAdminInformationAgentSale({ auth, saleId })).rejects.toThrow(
      "n'est plus disponible",
    );
  });

  it("exposes the same explicit guard for callers that already have auth context", () => {
    expect(() => assertAdmin({ isAdmin: true })).not.toThrow();
    expect(() => assertAdmin({ isAdmin: false })).toThrow(AdminRequiredError);
  });
});

describe("loadAdminInformationAgentEmailAvailability", () => {
  const phoneOnlyId = "22222222-2222-4222-8222-222222222222";
  const nameOnlyId = "33333333-3333-4333-8333-333333333333";
  const emptyId = "44444444-4444-4444-8444-444444444444";
  const blockEmailId = "55555555-5555-4555-8555-555555555555";
  const registryId = "66666666-6666-4666-8666-666666666666";
  const missingId = "77777777-7777-4777-8777-777777777777";

  function sale(id: string, extra: Record<string, unknown>) {
    return {
      id,
      lawyer_name: null,
      lawyer_contact: null,
      description: null,
      source_name: "licitor",
      source_url: "https://example.test/annonce",
      source_urls: null,
      observations: [],
      source_blocks: null,
      source_description: null,
      ...extra,
    };
  }

  function listQuery(data: unknown[], error: unknown = null) {
    const query = { select: vi.fn(), in: vi.fn() };
    query.select.mockReturnValue(query);
    query.in.mockResolvedValue({ data, error });
    return query;
  }

  function registryListQuery(data: unknown[], error: unknown = null) {
    const query = {
      select: vi.fn(),
      in: vi.fn(),
      eq: vi.fn(),
      or: vi.fn(),
      neq: vi.fn(),
      order: vi.fn(),
      limit: vi.fn(),
    };
    for (const name of ["select", "in", "eq", "or", "neq", "order"] as const) {
      query[name].mockReturnValue(query);
    }
    query.limit.mockResolvedValue({ data, error });
    return query;
  }

  function setupList(sales: unknown[], registry: unknown[] = [], registryError: unknown = null) {
    const salesQuery = listQuery(sales);
    const contactsQuery = registryListQuery(registry, registryError);
    mocks.from.mockImplementation((table: string) => {
      if (table === "auction_sales") return salesQuery;
      if (table === "information_agent_contacts") return contactsQuery;
      throw new Error(`unexpected table ${table}`);
    });
    return { salesQuery, contactsQuery };
  }

  it("ne compte que les adresses email valides : ni téléphone, ni nom, ni champ vide", async () => {
    setupList([
      sale(phoneOnlyId, { lawyer_contact: "Tél. : 05 56 00 00 01", lawyer_name: "Me Dupont" }),
      sale(nameOnlyId, { lawyer_name: "Maître Jean Dupont", lawyer_contact: "Cabinet Dupont" }),
      sale(emptyId, { lawyer_contact: "  " }),
      sale(saleId, { lawyer_contact: "Maître Dupont <dupont@cabinet-dupont.test> 05 56 00 00 01" }),
      sale(blockEmailId, { source_blocks: { contact_avocat: "contact@cabinet-bloc.test" } }),
    ]);

    const availability = await loadAdminInformationAgentEmailAvailability([
      phoneOnlyId,
      nameOnlyId,
      emptyId,
      saleId,
      blockEmailId,
    ]);

    expect(Object.fromEntries(availability)).toEqual({
      [phoneOnlyId]: false,
      [nameOnlyId]: false,
      [emptyId]: false,
      [saleId]: true,
      [blockEmailId]: true,
    });
  });

  it("ignore l'adresse d'une juridiction, comme la préparation du brouillon", async () => {
    setupList([sale(saleId, { lawyer_contact: "greffe@tj-bordeaux.justice.fr | 05 56 00 00 01" })]);

    const availability = await loadAdminInformationAgentEmailAvailability([saleId]);

    expect(availability.get(saleId)).toBe(false);
  });

  it("compte une adresse du registre interne et traite une vente introuvable comme sans email", async () => {
    setupList(
      [sale(registryId, { lawyer_contact: "Tél. : 05 56 00 00 01" })],
      [
        {
          scope_sale_id: registryId,
          email: "licitor@cabinet-registre.test",
          display_name: "Me Registre",
          role: "lawyer",
          source_name: "licitor",
          source_url: "https://example.test/annonce",
          observed_at: "2026-10-20T10:00:00Z",
        },
      ],
    );

    const availability = await loadAdminInformationAgentEmailAvailability([registryId, missingId]);

    expect(availability.get(registryId)).toBe(true);
    expect(availability.get(missingId)).toBe(false);
  });

  it("ne grise pas le bouton à tort quand le registre est illisible : l'absence d'email est inconnue", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    setupList(
      [sale(phoneOnlyId, { lawyer_contact: "Tél. : 05 56 00 00 01" }), sale(emptyId, {})],
      [],
      { code: "42501" },
    );
    const availability = await loadAdminInformationAgentEmailAvailability([
      phoneOnlyId,
      emptyId,
      missingId,
    ]);
    expect(availability.get(phoneOnlyId)).toBe(true);
    expect(availability.get(emptyId)).toBe(true);
    // Une vente introuvable reste sans email, registre lisible ou non.
    expect(availability.get(missingId)).toBe(false);

    // Registre lisible et vide : le bouton reste grisé pour une vente sans email.
    setupList([sale(phoneOnlyId, { lawyer_contact: "Tél. : 05 56 00 00 01" })], []);
    expect((await loadAdminInformationAgentEmailAvailability([phoneOnlyId])).get(phoneOnlyId)).toBe(
      false,
    );
  });

  it("garde les adresses de l'annonce quand le registre est illisible, et propage l'erreur des ventes", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    setupList([sale(saleId, { lawyer_contact: "dupont@cabinet-dupont.test" })], [], {
      code: "42501",
    });
    expect((await loadAdminInformationAgentEmailAvailability([saleId])).get(saleId)).toBe(true);

    const failing = listQuery([], { code: "XX000", message: "boom" });
    mocks.from.mockImplementation((table: string) =>
      table === "auction_sales" ? failing : registryListQuery([]),
    );
    await expect(loadAdminInformationAgentEmailAvailability([saleId])).rejects.toMatchObject({
      code: "XX000",
    });
  });
});

describe("classifyInformationAgentSaleContacts : classes A, B, C et D", () => {
  const classA = "a1111111-1111-4111-8111-111111111111";
  const classB = "b2222222-2222-4222-8222-222222222222";
  const classC = "c3333333-3333-4333-8333-333333333333";
  const classCNoAddress = "c4444444-4444-4444-8444-444444444444";
  const classD = "d5555555-5555-4555-8555-555555555555";
  const notCourt = "e6666666-6666-4666-8666-666666666666";

  function row(id: string, extra: Record<string, unknown>) {
    return {
      id,
      lawyer_name: null,
      lawyer_contact: null,
      description: null,
      source_name: "licitor",
      source_url: "https://example.test/annonce",
      source_urls: null,
      observations: [],
      source_blocks: null,
      source_description: null,
      ...extra,
    };
  }

  function setup(sales: unknown[], registryError: unknown = null) {
    const salesQuery = { select: vi.fn(), in: vi.fn() };
    salesQuery.select.mockReturnValue(salesQuery);
    salesQuery.in.mockResolvedValue({ data: sales, error: null });
    const contacts = {
      select: vi.fn(),
      in: vi.fn(),
      eq: vi.fn(),
      or: vi.fn(),
      neq: vi.fn(),
      order: vi.fn(),
      limit: vi.fn(),
    };
    for (const name of ["select", "in", "eq", "or", "neq", "order"] as const) {
      contacts[name].mockReturnValue(contacts);
    }
    contacts.limit.mockResolvedValue({ data: [], error: registryError });
    mocks.from.mockImplementation((table: string) =>
      table === "auction_sales" ? salesQuery : contacts,
    );
  }

  const court = { sale_venue_type: "tribunal", sale_verification_status: "verified" };

  beforeEach(() => {
    mocks.courtFallback.mockReset();
    mocks.courtFallback.mockImplementation(async (sale: { tribunal_code?: string }) =>
      sale.tribunal_code === "T-OK" ? { court: { code: "T-OK" } } : null,
    );
  });

  it("répartit les ventes en A (avocat), B (à confirmer), C (greffe) et D (impossible)", async () => {
    setup([
      row(classA, { lawyer_contact: "Me Dupont dupont@cabinet-dupont.test" }),
      row(classB, {
        lawyer_contact: "Contact : premier@cabinet-un.test ou second@cabinet-deux.test",
        source_blocks: { contact_avocat: "premier@cabinet-un.test ou second@cabinet-deux.test" },
      }),
      row(classC, { ...court, tribunal_code: "T-OK", lawyer_contact: "05 56 00 00 01" }),
      row(classCNoAddress, { ...court, tribunal_code: "T-KO" }),
      row(classD, { lawyer_contact: "05 56 00 00 01" }),
      row(notCourt, { sale_venue_type: "notaire", tribunal_code: "T-OK" }),
    ]);

    const classes = await classifyInformationAgentSaleContacts([
      classA,
      classB,
      classC,
      classCNoAddress,
      classD,
      notCourt,
    ]);

    expect(classes.get(classA)).toBe("A");
    expect(classes.get(classB)).toBe("B");
    expect(classes.get(classC)).toBe("C");
    expect(classes.get(classCNoAddress)).toBe("D");
    expect(classes.get(classD)).toBe("D");
    expect(classes.get(notCourt)).toBe("D");
  });

  it("ne cherche le greffe que pour une vente sans aucune adresse d'avocat", async () => {
    setup([row(classA, { ...court, tribunal_code: "T-OK", lawyer_contact: "me@cabinet-a.test" })]);
    expect((await classifyInformationAgentSaleContacts([classA])).get(classA)).toBe("A");
    expect(mocks.courtFallback).not.toHaveBeenCalled();
  });

  it("la file ne dépend plus de la recherche automatique d'adresse", async () => {
    vi.stubEnv("INFORMATION_AGENT_ADDRESS_SEARCH_ENABLED", "true");
    setup([row(classD, { lawyer_contact: "05 56 00 00 01" })]);
    expect((await classifyInformationAgentSaleContacts([classD])).get(classD)).toBe("D");
    vi.unstubAllEnvs();
  });

  it("une adresse mal formée n'est pas un contact quand le contrôle d'adresses est actif", async () => {
    vi.stubEnv("INFORMATION_AGENT_ADDRESS_CHECK", "on");
    setup([row(classA, { lawyer_contact: "dupont@cabinet.test" })]);
    expect((await classifyInformationAgentSaleContacts([classA])).get(classA)).toBe("D");
    vi.unstubAllEnvs();
  });

  it("registre illisible : une vente sans email reste B (inconnu), jamais écartée à tort", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    setup([row(classD, { lawyer_contact: "05 56 00 00 01" })], { code: "42501" });
    expect((await classifyInformationAgentSaleContacts([classD])).get(classD)).toBe("B");
  });
});
