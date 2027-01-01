import { describe, expect, it } from "vitest";
import {
  informationAgentContactName,
  type InformationAgentContactCandidate,
} from "@/lib/information-agent/contact-resolution";
import { listingContactOppositionKeys } from "@/lib/information-agent/listing-contact-keys";

const LAWYER = "Maître Jean Exemple";
const KEY = "lawyer|bordeaux|exemple jean";
const sale = {
  tribunal: "Tribunal Judiciaire de Bordeaux",
  city: "Bordeaux",
  lawyer_name: LAWYER,
};

const contact = (
  kind: InformationAgentContactCandidate["provenance"][number]["kind"],
  field: string,
  overrides: Partial<InformationAgentContactCandidate> = {},
): InformationAgentContactCandidate => ({
  email: "jean@cabinet.example.test",
  name: null,
  role: "lawyer",
  recipientKind: "source_lawyer",
  confidence: "high",
  score: 100,
  provenance: [{ kind, field, sourceName: null, sourceUrl: null }],
  ...overrides,
});

describe("nom de l'avocat de la vente prêté à une adresse", () => {
  it.each([
    ["sale_field", "lawyer_contact"],
    ["source_block", "source_property_features.lawyer.email"],
    ["source_block", "source_blocks.avocat_poursuivant_email"],
    ["source_block", "source_blocks_by_source.avoventes:primary.contact_avocat"],
    ["source_block", "information_agent_contacts"],
  ] as const)("champ fermé %s %s : prêté", (kind, field) => {
    expect(informationAgentContactName(contact(kind, field), LAWYER)).toBe(LAWYER);
    expect(listingContactOppositionKeys(sale, contact(kind, field)).identityKeys).toEqual([KEY]);
  });

  it.each([
    ["source_block", "source_blocks.organisation_visites"],
    ["source_block", "source_blocks.contact_visites"],
    ["source_block", "source_blocks.visites"],
    ["source_block", "source_blocks.visites_avocat"],
    ["source_block", "source_blocks.renseignements"],
    ["source_text", "description"],
  ] as const)("texte libre %s %s : jamais, mais son opposition reste contrôlée", (kind, field) => {
    expect(informationAgentContactName(contact(kind, field), LAWYER)).toBeNull();
    const keys = listingContactOppositionKeys(sale, contact(kind, field));
    expect(keys.identityKeys).toEqual([]);
    expect(keys.checkKeys).toContain(KEY);
  });

  it("une adresse lue aussi dans un champ fermé garde le nom", () => {
    const both = contact("source_text", "description");
    both.provenance.push(...contact("sale_field", "lawyer_contact").provenance);
    expect(informationAgentContactName(both, LAWYER)).toBe(LAWYER);
  });

  it("le nom propre du contact prime ; un autre rôle n'emprunte jamais celui de l'avocat", () => {
    const named = contact("sale_field", "lawyer_contact", { name: "Maître Anne Fictive" });
    expect(informationAgentContactName(named, LAWYER)).toBe("Maître Anne Fictive");
    const notary = contact("sale_field", "lawyer_contact", { role: "notary" });
    expect(informationAgentContactName(notary, LAWYER)).toBeNull();
    expect(listingContactOppositionKeys(sale, notary).checkKeys.join()).not.toContain("exemple");
  });
});
