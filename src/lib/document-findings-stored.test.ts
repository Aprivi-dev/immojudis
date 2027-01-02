import { describe, expect, it } from "vitest";
import {
  LISTING,
  RICH_STORED_FINDINGS,
  storedFindingRow,
  storedProof,
} from "@/test/document-findings-cases";
import { FINDING_SUBJECTS } from "./document-findings";
import { storedFindings } from "./document-findings-stored";

describe("storedFindings", () => {
  it("lit les treize sujets, dans l'ordre de la fiche", () => {
    expect(storedFindings(RICH_STORED_FINDINGS).map(({ subject }) => subject)).toEqual([
      ...FINDING_SUBJECTS,
    ]);
  });

  it.each([
    ["sujet inconnu", storedFindingRow("radon", "present")],
    ["état inconnu", storedFindingRow("amiante", "maybe")],
    ["motif inconnu", storedFindingRow("amiante", "to_check", { reason: "other" })],
    ["« à vérifier » sans motif", storedFindingRow("amiante", "to_check")],
    ["constaté avec un motif", storedFindingRow("amiante", "present", { reason: "doubt" })],
    ["constaté sans preuve", storedFindingRow("amiante", "present", { proofs: [] })],
    [
      "contradiction à une seule preuve",
      storedFindingRow("amiante", "to_check", { reason: "contradiction" }),
    ],
    ["classe DPE contraire à l'état", storedFindingRow("dpe", "present", { detail: "C" })],
    ["classe DPE absente", storedFindingRow("dpe", "absent")],
    ["occupation inconnue", storedFindingRow("occupation", "present", { detail: "autre" })],
    ["portée inconnue", storedFindingRow("amiante", "present", { scope: "street" })],
    [
      "phrase retenue mais servie",
      storedFindingRow("occupation", "present", {
        proofs: [storedProof("Le bien est loué.", { quote_withheld: true })],
      }),
    ],
    [
      "date impossible",
      storedFindingRow("amiante", "present", {
        proofs: [storedProof("Extrait.", { document_date: "2026-02-30" })],
      }),
    ],
    [
      "page impossible",
      storedFindingRow("amiante", "present", { proofs: [storedProof("Extrait.", { page: 0 })] }),
    ],
    ...(
      [
        ["pièce sans page", { page: null }],
        ["annonce avec un lien", { ...LISTING, document_url: "https://pieces.example.test/a.pdf" }],
        ["annonce avec une date", { ...LISTING, document_date: "2026-11-12" }],
      ] as const
    ).map(([name, overrides]): [string, unknown] => [
      name,
      storedFindingRow("amiante", "present", { proofs: [storedProof("Extrait.", overrides)] }),
    ]),
    ["pas un objet", "amiante"],
  ])("ignore un constat invalide (%s) et garde les autres", (_, invalid) => {
    const findings = storedFindings([invalid, storedFindingRow("plomb", "absent")]);
    expect(findings.map(({ subject }) => subject)).toEqual(["plomb"]);
  });

  it("garde « à vérifier » quand la phrase n'a pas pu être relue", () => {
    const row = storedFindingRow("termites", "to_check", { reason: "partial_reading", proofs: [] });
    expect(storedFindings([row])).toHaveLength(1);
  });

  it.each([null, {}, "[]", 3])("une colonne d'une autre forme n'a aucun constat (%s)", (value) => {
    expect(storedFindings(value)).toEqual([]);
  });

  it("repasse la citation, l'élément et l'endroit par le filtre des noms", () => {
    const findings = storedFindings([
      storedFindingRow("desordres", "present", {
        proofs: [
          storedProof("Dégâts chez Monsieur Jean DUPONT.", {
            element: "Monsieur Jean DUPONT",
            place: "chambre de Mme MARTIN",
            document_label: "Constat Monsieur Jean DUPONT",
          }),
        ],
      }),
    ]);
    expect(findings).toHaveLength(1);
    expect(JSON.stringify(findings)).not.toMatch(/DUPONT|MARTIN/);
  });
});
