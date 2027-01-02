import { describe, expect, it } from "vitest";
import { LISTING, storedFindingRow, storedProof } from "@/test/document-findings-cases";
import { pointsBesideFindings } from "./document-findings-points";
import { storedFindings } from "./document-findings-stored";
import type { DocumentReadingPoint } from "./document-reading";

const point = (title: string): DocumentReadingPoint => ({
  theme: "diagnostics",
  importance: "info",
  title,
  explanation: null,
  quote: "Extrait.",
  page: 1,
  document: null,
});

function beside(title: string, subject: string, state: string, overrides = {}) {
  const row = storedFindingRow(subject, state, {
    ...(state === "to_check" ? { reason: "doubt" } : {}),
    ...overrides,
  });
  const [kept] = pointsBesideFindings([point(title)], storedFindings([row]));
  return kept ? (kept.judged ? "jugé" : "libre") : "retiré";
}

describe("pointsBesideFindings", () => {
  it.each([
    ["Présence d’amiante dans les conduits", "amiante", "present", "jugé"],
    ["Présence d’amiante dans les conduits", "amiante", "absent", "retiré"],
    ["Aucun amiante repéré", "amiante", "absent", "jugé"],
    ["Aucun amiante repéré", "amiante", "present", "retiré"],
    ["Aucun amiante repéré", "amiante", "to_check", "retiré"],
    ["Présence d’amiante dans les conduits", "amiante", "to_check", "retiré"],
    ["Il n’a pas été repéré de termites", "termites", "absent", "jugé"],
    ["Bien libre de toute occupation", "occupation", "present", "retiré"],
    ["Bien occupé sans bail", "occupation", "present", "jugé"],
    ["Logement loué", "occupation", "absent", "retiré"],
    ["Installation électrique non conforme", "electricite", "absent", "retiré"],
    ["Installation électrique conforme", "electricite", "absent", "jugé"],
    ["Chauffage électrique", "electricite", "absent", "libre"],
    ["Travaux de plomberie récents", "plomb", "absent", "libre"],
    ["Frais de procédure", "copropriete", "absent", "libre"],
  ])("« %s », %s %s : %s", (title, subject, state, expected) => {
    expect(beside(title, subject, state)).toBe(expected);
  });

  it("compare la classe d'un DPE, et garde un titre qui n'en donne pas", () => {
    expect(beside("DPE classé F", "dpe", "absent", { detail: "C" })).toBe("retiré");
    expect(beside("DPE classe G", "dpe", "present", { detail: "G" })).toBe("jugé");
    expect(beside("DPE réalisé en 2024", "dpe", "absent", { detail: "C" })).toBe("jugé");
  });

  it.each(["announced", "partial_reading"])(
    "un jugement sans citation (%s) ne retire aucun point cité",
    (reason) => {
      const overrides = { reason, proofs: [] };
      expect(beside("Présence d’amiante au garage", "amiante", "to_check", overrides)).toBe(
        "libre",
      );
    },
  );

  it("une absence que seule l'annonce affirme ne retire aucun point d'une pièce", () => {
    const proofs = [storedProof("Pas d’amiante.", LISTING)];
    expect(beside("Présence d’amiante au garage", "amiante", "absent", { proofs })).toBe("libre");
  });

  it("retire un point qui contredit un seul de ses sujets", () => {
    const findings = storedFindings([
      storedFindingRow("amiante", "absent"),
      storedFindingRow("plomb", "present", { proofs: [storedProof("Plomb mesuré.")] }),
    ]);
    expect(pointsBesideFindings([point("Amiante et plomb relevés")], findings)).toEqual([]);
  });

  it.each([
    ["Extrait.", 4, true],
    ["Avant. EXTRAIT. Après.", 4, true],
    ["Extrait.", 5, undefined],
    ["Autre passage.", 4, undefined],
  ])("passage déjà cité par un constat : « %s », page %i", (quote, page, quotedAbove) => {
    const findings = storedFindings([
      storedFindingRow("plomb", "present", { proofs: [storedProof("Extrait.")] }),
    ]);
    const [kept] = pointsBesideFindings([{ ...point("Autre sujet"), quote, page }], findings);
    expect(kept.quotedAbove).toBe(quotedAbove);
  });

  it("ne change rien à un point dont le sujet n'est pas jugé", () => {
    const points = [point("Présence d’amiante")];
    expect(
      pointsBesideFindings(points, storedFindings([storedFindingRow("plomb", "absent")])),
    ).toEqual(points);
  });
});
