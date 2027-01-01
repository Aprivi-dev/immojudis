import { readFileSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  discoverInformationAgentContacts,
  INFORMATION_AGENT_REGISTRY_CHANNELS,
  INFORMATION_AGENT_SUPERSEDED_CHANNEL_SUFFIX,
  selectInformationAgentContact,
  type InformationAgentRegistryContact,
} from "@/lib/information-agent/contact-resolution";
import { listingContactOppositionKeys } from "@/lib/information-agent/listing-contact-keys";
import { resolveInformationAgentAddressOrigin } from "@/lib/information-agent/address-origin";
import { personIdentityKeys } from "@/lib/information-agent/opposition-keys";
import type { AuctionSale } from "@/lib/types";

const mocks = vi.hoisted(() => ({ from: vi.fn(), rows: [] as Array<Record<string, unknown>> }));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: mocks.from },
}));

const SALE_ID = "11111111-1111-4111-8111-111111111111";
const LISTING_URL =
  "https://www.licitor.com/annonce/10/99/99/vente-aux-encheres/un-appartement/paris-16eme/paris/109999.html";

function registryContact(
  overrides: Partial<InformationAgentRegistryContact> = {},
): InformationAgentRegistryContact {
  return {
    email: "maitre@exemple.test",
    displayName: "Maître Jeanne Exemple, Avocat",
    role: "lawyer",
    sourceName: "licitor",
    sourceUrl: LISTING_URL,
    observedAt: "2026-10-14T10:00:00.000Z",
    ...overrides,
  };
}

function sale(overrides: Record<string, unknown> = {}): AuctionSale {
  return {
    id: SALE_ID,
    source_name: "licitor",
    source_url: LISTING_URL,
    lawyer_name: "Maître Jeanne Exemple",
    lawyer_contact: "1, rue du Palais - 75001 Paris | Tél.: 01 00 00 00 01",
    description: "Appartement à Paris.",
    ...overrides,
  } as unknown as AuctionSale;
}

describe("adresses du registre interne de l'agent (email Licitor décodé, jamais publié)", () => {
  it("sans adresse dans la vente publiée, l'agent trouve celle du registre avec son origine", () => {
    const candidates = discoverInformationAgentContacts({
      ...sale(),
      registry_contacts: [registryContact()],
    });

    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      email: "maitre@exemple.test",
      name: "Maître Jeanne Exemple, Avocat",
      role: "lawyer",
      recipientKind: "source_lawyer",
      confidence: "high",
      provenance: [
        {
          kind: "source_block",
          field: "information_agent_contacts",
          sourceName: "licitor",
          sourceUrl: LISTING_URL,
        },
      ],
      source: {
        kind: "sale_listing",
        url: LISTING_URL,
        observedAt: "2026-10-14T10:00:00.000Z",
        observedBy: "agent",
      },
    });
    // Un seul candidat de confiance : l'agent le choisit seul.
    expect(selectInformationAgentContact(candidates)?.email).toBe("maitre@exemple.test");
  });

  it("adresse retrouvée par l'agent : dernier recours, avec son origine réelle", () => {
    const searched = registryContact({
      email: "contact@cabinet-exemple.test",
      displayName: "Maître Jeanne Exemple",
      sourceName: null,
      sourceUrl: "https://cabinet-exemple.test/contact",
      searchedKind: "firm_website",
    });
    const [candidate, ...others] = discoverInformationAgentContacts({
      ...sale(),
      registry_contacts: [searched],
    });
    expect(others).toEqual([]);
    expect(candidate).toMatchObject({
      role: "lawyer",
      recipientKind: "source_lawyer",
      source: { kind: "firm_website", url: "https://cabinet-exemple.test/contact" },
      provenance: [{ kind: "agent_search", field: "firm_website" }],
    });
    // L'annonce ne nomme pas le titulaire : une messagerie grand public reste refusée au pilote.
    expect(candidate?.namedInContactField).toBeUndefined();
    expect(
      discoverInformationAgentContacts({
        ...sale(),
        registry_contacts: [searched, registryContact()],
      }).map(({ email }) => email),
    ).toEqual(["maitre@exemple.test"]);
  });

  it("sans ligne de registre, la vente publiée ne donne aucune adresse", () => {
    expect(discoverInformationAgentContacts(sale())).toEqual([]);
    expect(discoverInformationAgentContacts({ ...sale(), registry_contacts: [] })).toEqual([]);
  });

  it("écarte les adresses de juridiction, RPVA, Ordre, barreau et CARPA du registre", () => {
    const candidates = discoverInformationAgentContacts({
      ...sale(),
      registry_contacts: [
        "greffe@tj-exemple.justice.fr",
        "accueil@ta-exemple.justice.gouv.fr",
        "maitre@avocat-conseil.fr",
        "contact@ordre-avocats-exemple.test",
        "carpa@cabinet-exemple.test",
        "pas une adresse",
      ].map((email) => registryContact({ email })),
    });

    expect(candidates).toEqual([]);
  });

  it("fusionne avec la même adresse lue ailleurs sans doublon et garde l'origine du registre", () => {
    const candidates = discoverInformationAgentContacts({
      ...sale({ lawyer_contact: "Tél.: 01 00 00 00 01 | maitre@exemple.test" }),
      registry_contacts: [registryContact({ email: "Maitre@Exemple.test" })],
    });

    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.provenance.map((item) => item.field).sort()).toEqual([
      "information_agent_contacts",
      "lawyer_contact",
    ]);
    expect(candidates[0]?.source?.observedAt).toBe("2026-10-14T10:00:00.000Z");
  });

  it.each([
    ["nom", { lawyer_name: "Maître Jeanne Exemple, avocat du débiteur" }, false],
    ["nom", { lawyer_name: "Maître Jeanne Exemple, avocat de la partie saisie" }, false],
    ["contact", { lawyer_contact: "Avocat de la partie saisie | 01 00 00 00 01" }, false],
    ["contact", { lawyer_contact: "1, rue du Palais | Avocat du débiteur" }, false],
    ["nom", { lawyer_name: "Maître Jeanne Exemple, avocat du créancier poursuivant" }, true],
  ])("%s de la vente %o : adresse du registre retenue %s", (_field, overrides, kept) => {
    for (const contact of [
      registryContact(),
      registryContact({ displayName: null }),
      registryContact({ displayName: "SELARL Exemple, Avocat" }),
      registryContact({ searchedKind: "firm_website" }),
    ]) {
      const candidates = discoverInformationAgentContacts({
        ...sale(overrides),
        registry_contacts: [contact],
      });
      expect(candidates.map(({ email }) => email)).toEqual(kept ? ["maitre@exemple.test"] : []);
    }
  });

  it("deux adresses du registre pour une même vente restent à départager par l'administrateur", () => {
    const candidates = discoverInformationAgentContacts({
      ...sale(),
      registry_contacts: [
        registryContact(),
        registryContact({ email: "associe@exemple.test", displayName: "Maître Associé, Avocat" }),
      ],
    });

    expect(candidates.map((item) => item.email).sort()).toEqual([
      "associe@exemple.test",
      "maitre@exemple.test",
    ]);
    expect(selectInformationAgentContact(candidates)).toBeNull();
  });
});

describe("plusieurs adresses dans un même bloc du registre interne", () => {
  const choose = (emails: string[], overrides: Partial<InformationAgentRegistryContact>[] = []) =>
    selectInformationAgentContact(
      discoverInformationAgentContacts({
        ...sale(),
        registry_contacts: emails.map((email, index) =>
          registryContact({ email, ...overrides[index] }),
        ),
      }),
    )?.email ?? null;
  const NAMED = "jeanne.exemple@cabinet.example.test";
  const COLLEAGUE = "paul.fictif@cabinet.example.test";
  const GENERIC = "contact@cabinet.example.test";

  it.each([
    ["l'adresse générique d'abord", [NAMED, GENERIC], GENERIC],
    ["sans générique, celle qui porte le nom publié", [COLLEAGUE, NAMED], NAMED],
    ["aucune ne porte le nom publié", [COLLEAGUE, "anne@cabinet.example.test"], null],
    ["deux portent le nom publié", [NAMED, "jexemple@cabinet.example.test"], null],
    ["deux génériques", [GENERIC, "accueil@cabinet.example.test"], null],
  ])("%s", (_case, emails, expected) => {
    expect(choose(emails)).toBe(expected);
    expect(choose([...emails].reverse())).toBe(expected);
  });

  it.each([
    ["un autre intitulé", { displayName: "Maître Paul Fictif, Avocat" }],
    ["une autre page", { sourceUrl: "https://www.licitor.com/annonce/autre.html" }],
    ["aucun intitulé", { displayName: null }],
  ])("%s : autre bloc, aucune préférence", (_case, other) => {
    expect(choose([NAMED, GENERIC], [{}, other])).toBeNull();
    expect(choose([NAMED, COLLEAGUE], [{}, other])).toBeNull();
  });
});

describe("nom du bloc plus pauvre que celui de la vente", () => {
  const resolve = (overrides: Record<string, unknown> = {}, displayName = "Maître Exemple") => {
    const listing = sale({
      tribunal: "Tribunal Judiciaire de Lyon",
      lawyer_name: "Maître Jeanne Exemple, Avocat",
      source_urls: [LISTING_URL],
      ...overrides,
    });
    const [contact] = discoverInformationAgentContacts({
      ...listing,
      registry_contacts: [registryContact({ displayName })],
    });
    return { name: contact.name, ...listingContactOppositionKeys(listing, contact) };
  };
  const KEY = "lawyer|lyon|exemple jeanne";

  it("même annonce, même nom de famille : nom complet, et son opposition est contrôlée", () => {
    const { name, identityKeys, checkKeys } = resolve();
    expect(name).toBe("Maître Jeanne Exemple, Avocat");
    expect(identityKeys).toContain(KEY);
    expect(checkKeys).toContain(KEY);
  });

  it.each([
    ["vente réunie avec une autre annonce", { source_urls: [LISTING_URL, "https://a.test/1"] }],
    ["annonce principale d'une autre source", { source_url: "https://a.test/1" }],
    ["bloc lu sur une autre annonce", { source_block_urls: { "autre:1": "https://a.test/1" } }],
    ["rôle non établi", { lawyer_name: "Maître Jeanne Exemple, avocat des héritiers" }],
  ])("%s : le nom du bloc reste", (_case, overrides) => {
    const { name, identityKeys } = resolve(overrides);
    expect(name).toBe("Maître Exemple");
    expect(personIdentityKeys(identityKeys)).toEqual([]);
  });

  it("nom d'un seul mot : le domaine qui le porte identifie l'avocat, sauf rôle non établi", () => {
    const merged = { source_urls: [LISTING_URL, "https://a.test/1"] };
    expect(resolve(merged).firmDomain).toBe("exemple.test");
    const lawyer_name = "Maître Jeanne Exemple, avocat des héritiers";
    expect(resolve({ ...merged, lawyer_name }).firmDomain).toBeNull();
  });

  it("un nom de bloc déjà complet garde ses propres clés", () => {
    const { name, identityKeys } = resolve({}, "Maître Anne Exemple, Avocat");
    expect(name).toBe("Maître Anne Exemple, Avocat");
    expect(identityKeys).toEqual(["lawyer|lyon|anne exemple"]);
  });
});

describe("personne qui suit la vente, relevée quand l'annonce ne donne rien d'autre", () => {
  const person = (overrides: Partial<InformationAgentRegistryContact> = {}) =>
    registryContact({
      email: "camille.exemple@office.test",
      displayName: "Camille Exemple",
      role: "notary",
      sourceName: "notaires",
      namedPerson: true,
      ...overrides,
    });
  const resolve = (
    registry_contacts: InformationAgentRegistryContact[],
    overrides: Record<string, unknown> = {},
  ) =>
    discoverInformationAgentContacts({
      ...sale({ source_name: "notaires", lawyer_name: null, lawyer_contact: null, ...overrides }),
      registry_contacts,
    });

  it("seule adresse de la vente : choisie, avec le rôle du notaire", () => {
    const candidates = resolve([person()]);
    expect(selectInformationAgentContact(candidates)).toMatchObject({
      email: "camille.exemple@office.test",
      name: "Camille Exemple",
      role: "notary",
      structureKind: "notary_office",
      addressKind: "nominative",
    });
  });

  it.each([
    ["Camille Exemple", false],
    ["Camille Exemple, particulier", false],
    ["Camille Exemple (fille du défunt)", false],
    ["Camille Exemple, notaire", true],
  ])(
    "« %s » sur une messagerie grand public : profession dite par l'annonce, %s",
    (name, named) => {
      const email = "camille.exemple@gmail.com";
      const [candidate] = resolve([person({ email, displayName: name })]);
      expect(candidate?.namedInContactField ?? false).toBe(named);
    },
  );

  it("responsable chez l'opérateur de l'AGRASC : organisateur de la vente, identité complète", () => {
    const overrides = {
      source_name: "agrasc",
      information_agent_organizer_type: "state_service",
      city: "Exempleville",
    };
    const selected = selectInformationAgentContact(
      resolve([person({ role: "organizer", sourceName: "agrasc" })], overrides),
    );
    expect(selected).toMatchObject({ role: "organizer", structureKind: "sale_organizer" });
    expect(
      personIdentityKeys(listingContactOppositionKeys(sale(overrides), selected!).identityKeys),
    ).not.toEqual([]);
  });

  it.each([
    ["l'adresse de l'office", { lawyer_contact: "etude@office.test" }, []],
    ["une adresse dans la description", { description: "Écrire à accueil@office.test" }, []],
    [
      "une autre adresse du registre",
      { source_name: "licitor" },
      [registryContact({ email: "maitre@exemple.test" })],
    ],
  ])("jamais proposée devant %s", (_label, overrides, others) => {
    const emails = resolve([person(), ...others], overrides).map((item) => item.email);
    expect(emails).toHaveLength(1);
    expect(emails).not.toContain("camille.exemple@office.test");
  });

  it("une adresse jamais sollicitée (juridiction) ne compte pas comme un autre contact", () => {
    const candidates = resolve([person()], { lawyer_contact: "greffe@tj-exemple.justice.fr" });
    expect(candidates.map((item) => item.email)).toEqual(["camille.exemple@office.test"]);
  });
});

describe("origine affichée dans le pied du message", () => {
  beforeEach(() => {
    mocks.rows = [];
    mocks.from.mockReset();
    mocks.from.mockImplementation(() => {
      const filters: Array<[string, unknown]> = [];
      const query = {
        select: vi.fn(() => query),
        eq: vi.fn((column: string, value: unknown) => {
          filters.push([column, value]);
          return query;
        }),
        limit: vi.fn(() =>
          Promise.resolve({
            data: mocks.rows.filter((row) => filters.every(([c, v]) => row[c] === v)),
            error: null,
          }),
        ),
      };
      return query;
    });
  });

  it("cite l'annonce Licitor, son lien et la date de relevé", async () => {
    mocks.rows = [
      {
        normalized_email: "maitre@exemple.test",
        scope_sale_id: SALE_ID,
        source_kind: "sale_listing",
        source_directory_name: null,
        source_name: "licitor",
        source_url: LISTING_URL,
        observed_at: "2026-10-14T10:00:00.000Z",
        observed_by: "agent",
      },
    ];

    const result = await resolveInformationAgentAddressOrigin({
      email: "maitre@exemple.test",
      saleId: SALE_ID,
      manualOriginUrl: null,
    });

    expect(result.known).toBe(true);
    expect(result.kind).toBe("sale_listing");
    expect(result.origin.url).toBe(LISTING_URL);
    expect(result.origin.text).toContain("annonce publique de cette vente sur Licitor");
    expect(result.origin.text).toContain(LISTING_URL);
    expect(result.origin.text).toContain("14/10/2026");
  });

  it("cite l'annonce Avoventes, jamais Licitor, pour l'adresse décodée sur ce site", async () => {
    const url = "https://avoventes.fr/enchere/un-bien-exemple";
    mocks.rows = [
      {
        normalized_email: "contact@exemple.test",
        scope_sale_id: SALE_ID,
        source_kind: "sale_listing",
        source_directory_name: null,
        source_name: "avoventes",
        source_url: url,
        observed_at: "2026-10-14T10:00:00.000Z",
        observed_by: "agent",
      },
    ];

    const { origin } = await resolveInformationAgentAddressOrigin({
      email: "contact@exemple.test",
      saleId: SALE_ID,
      manualOriginUrl: null,
    });

    expect(origin.text).toContain(
      `figure dans l’annonce publique de cette vente sur Avoventes (${url})`,
    );
    expect(origin.text).not.toContain("Licitor");
  });

  it("le suffixe d'un canal retiré est celui que la collecte écrit", () => {
    const python = readFileSync(
      resolvePath(process.cwd(), "services/data-pipeline/src/storage/internal_contacts.py"),
      "utf8",
    );
    expect(python.match(/^_SUPERSEDED_SUFFIX = "(.+)"$/m)?.[1]).toBe(
      INFORMATION_AGENT_SUPERSEDED_CHANNEL_SUFFIX,
    );
  });

  it.each(INFORMATION_AGENT_REGISTRY_CHANNELS)(
    "adresse que son annonce ne donne plus (%s) : origine inconnue, sauf page citée par l'administrateur",
    async (channel) => {
      const row = {
        normalized_email: "maitre@exemple.test",
        scope_sale_id: SALE_ID,
        source_kind: "sale_listing",
        source_directory_name: null,
        source_name: "licitor",
        source_url: LISTING_URL,
        observed_at: "2026-10-14T10:00:00.000Z",
        observed_by: "agent",
      };
      const origin = (observation_channel: string, manualOriginUrl: string | null = null) => {
        mocks.rows = [{ ...row, metadata: { observation_channel } }];
        return resolveInformationAgentAddressOrigin({
          email: "maitre@exemple.test",
          saleId: SALE_ID,
          manualOriginUrl,
        });
      };
      const superseded = `${channel}${INFORMATION_AGENT_SUPERSEDED_CHANNEL_SUFFIX}`;

      expect(await origin(channel)).toMatchObject({ known: true, kind: "sale_listing" });
      const withdrawn = await origin(superseded);
      expect(withdrawn).toMatchObject({ known: false, kind: null });
      expect(withdrawn.origin.text).not.toContain(LISTING_URL);
      expect(await origin(superseded, "https://cabinet.exemple.test/contact")).toMatchObject({
        known: true,
        kind: "admin_entry",
        origin: { url: "https://cabinet.exemple.test/contact" },
      });
    },
  );
});
