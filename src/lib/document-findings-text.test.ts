import { describe, expect, it } from "vitest";
import {
  FINDING_DAYS,
  LISTING,
  storedFindingRow,
  storedProof,
} from "@/test/document-findings-cases";
import { storedFindings } from "./document-findings-stored";
import { shownFinding, type FindingDays } from "./document-findings-text";

type Row = ReturnType<typeof storedFindingRow>;

function shown(row: Row, days: FindingDays = FINDING_DAYS) {
  const [finding] = storedFindings([row]);
  return shownFinding(finding, days);
}

const title = (subject: string, state: string, overrides = {}) =>
  shown(storedFindingRow(subject, state, overrides)).title;

describe("phrase de chaque sujet", () => {
  it.each([
    ["amiante", null, "Amiante relevé"],
    ["plomb", null, "Plomb relevé"],
    ["termites", null, "Traces de termites ou de mérule relevées"],
    ["electricite", null, "Électricité : anomalies relevées"],
    ["gaz", null, "Gaz : anomalies relevées"],
    ["assainissement", null, "Assainissement : non-conformité ou défaut relevé"],
    ["dpe", "F", "DPE : classe F écrite dans le document"],
    ["desordres", null, "Désordres décrits"],
    ["servitude", "burden", "Servitude citée pour ce bien"],
    ["servitude", "benefit", "Droit cité au profit du bien"],
    ["occupation", "rented", "Occupation : selon le document, le bien est loué"],
    [
      "occupation",
      "owner",
      "Occupation : selon le document, le bien est occupé par son propriétaire",
    ],
    [
      "occupation",
      "without_title",
      "Occupation : selon le document, le bien est occupé sans droit ni titre",
    ],
    ["occupation", null, "Occupation : selon le document, le bien est occupé"],
    [
      "copropriete",
      "building_arrears",
      "Copropriété : le document signale des impayés de l’immeuble",
    ],
    [
      "copropriete",
      "lot_arrears",
      "Copropriété : le document signale des charges dues pour le lot",
    ],
    ["copropriete", "procedure", "Copropriété : le document signale une procédure"],
    [
      "copropriete",
      "administrator",
      "Copropriété : le document signale un administrateur provisoire",
    ],
    ["copropriete", "works_voted", "Copropriété : le document signale des travaux votés"],
    [
      "copropriete",
      null,
      "Copropriété : le document signale un impayé, une procédure ou des travaux votés",
    ],
    ["peril", null, "Péril ou insalubrité : arrêté cité"],
    [
      "inondation",
      null,
      "Inondation : le document situe le bien en zone à risque ou décrit une inondation",
    ],
  ])("constaté : %s (%s)", (subject, detail, expected) => {
    expect(title(subject, "present", { detail })).toBe(expected);
  });

  it.each([
    ["amiante", null, "Amiante : le document n’en a pas repéré dans les parties visitées"],
    [
      "plomb",
      null,
      "Plomb : le document n’en a pas mesuré au-dessus du seuil dans les parties visitées",
    ],
    [
      "termites",
      null,
      "Termites : le document n’en a pas repéré dans les parties visitées, à sa date",
    ],
    [
      "electricite",
      null,
      "Électricité : le document ne relève pas d’anomalie sur ce qui a été contrôlé",
    ],
    ["gaz", null, "Gaz : le document ne relève pas d’anomalie sur ce qui a été contrôlé"],
    [
      "assainissement",
      null,
      "Assainissement : le document ne relève pas de non-conformité, à sa date",
    ],
    ["dpe", "C", "DPE : classe C écrite dans le document, ni F ni G"],
    ["desordres", null, "Désordres : le document dit ne pas en avoir constaté"],
    ["servitude", null, "Servitude : le document dit ne pas en connaître"],
    [
      "occupation",
      "free",
      "Occupation : selon le document, le bien est libre à la date du 12 novembre 2026",
    ],
    ["occupation", null, "Occupation : le document ne relève pas d’occupant"],
    [
      "copropriete",
      null,
      "Copropriété : le document écarte un impayé, une procédure ou des travaux votés, à sa date",
    ],
    ["peril", null, "Péril ou insalubrité : le document ne relève pas d’arrêté en vigueur"],
    [
      "inondation",
      null,
      "Inondation : le document ne situe pas le bien en zone inondable, à sa date",
    ],
  ])("rien relevé : %s (%s)", (subject, detail, expected) => {
    const finding = shown(storedFindingRow(subject, "absent", { detail }));
    expect(finding).toMatchObject({ state: "absent", title: expected });
  });

  it.each([
    ["not_visited", "des parties n’ont pas été visitées ou contrôlées"],
    ["pending", "une analyse ou une réponse est attendue"],
    ["no_conclusion", "le document ne conclut pas"],
    ["doubt", "le document laisse un doute"],
    ["partial_reading", "une partie des documents n’a pas pu être lue"],
    ["lot_unclear", "le document ne dit pas clairement quel lot est concerné"],
    ["old_document", "le document est ancien"],
    ["other_building", "la pièce parle d’un autre bâtiment de la copropriété"],
  ])("à vérifier : %s", (reason, expected) => {
    expect(title("amiante", "to_check", { reason })).toBe(`Amiante : ${expected}`);
  });

  it("à vérifier : pièce annoncée et pièces en désaccord", () => {
    expect(title("gaz", "to_check", { reason: "announced", proofs: [] })).toBe(
      "Gaz : un document est annoncé, son résultat n’est pas dans les pièces lues",
    );
    const proofs = [storedProof("Bien loué."), storedProof("Bien libre.")];
    expect(title("occupation", "to_check", { reason: "contradiction", proofs })).toBe(
      "Occupation : deux documents ne disent pas la même chose",
    );
  });

  it("n'écrit « libre » qu'avec la date à laquelle la pièce le dit", () => {
    const proofs = [storedProof("Le logement est libre.", { document_date: null })];
    expect(title("occupation", "absent", { detail: "free", proofs })).not.toContain("libre");
  });
});

describe("ce que dit l'annonce", () => {
  const said = storedProof("Extrait de l’annonce.", LISTING);
  const piece = storedProof("Extrait de la pièce.");

  it.each([
    ["dpe", "F", "DPE : classe F écrite dans l’annonce"],
    ["occupation", "rented", "Occupation : selon l’annonce, le bien est loué"],
    ["copropriete", "procedure", "Copropriété : l’annonce signale une procédure"],
  ])("constaté : %s", (subject, detail, expected) => {
    expect(title(subject, "present", { detail, proofs: [said, piece] })).toBe(expected);
  });

  it.each([
    "amiante",
    "plomb",
    "termites",
    "electricite",
    "gaz",
    "assainissement",
    "dpe",
    "desordres",
    "servitude",
    "occupation",
    "copropriete",
    "peril",
    "inondation",
  ])("rien relevé : %s, sans citer de document, de visite ni de date", (subject) => {
    const detail = subject === "dpe" ? "C" : null;
    const text = title(subject, "absent", { detail, proofs: [said] });
    expect(text).toContain("l’annonce");
    expect(text).not.toMatch(/document|visitées|contrôlé|à sa date/);
  });

  it.each([[[said]], [[said, piece]]])("n'écrit jamais « libre » sur sa seule parole", (proofs) => {
    expect(title("occupation", "absent", { detail: "free", proofs })).toBe(
      "Occupation : l’annonce ne relève pas d’occupant",
    );
  });

  it.each([
    ["no_conclusion", "l’annonce ne conclut pas"],
    ["doubt", "l’annonce laisse un doute"],
    ["lot_unclear", "l’annonce ne dit pas clairement quel lot est concerné"],
    ["other_building", "l’annonce parle d’un autre bâtiment de la copropriété"],
  ])("à vérifier : %s", (reason, expected) => {
    expect(title("peril", "to_check", { reason, proofs: [said] })).toBe(
      `Péril ou insalubrité : ${expected}`,
    );
  });

  it.each([
    [[piece, said], "l’annonce et un document ne disent pas la même chose"],
    [[said, said], "deux passages de l’annonce ne disent pas la même chose"],
  ])("contradiction", (proofs, expected) => {
    expect(title("gaz", "to_check", { reason: "contradiction", proofs })).toBe(`Gaz : ${expected}`);
  });

  it("a pour source « Annonce de la vente », sans page, date ni lien", () => {
    expect(shown(storedFindingRow("gaz", "present", { proofs: [said] })).proofs).toEqual([
      {
        quote: "Extrait de l’annonce.",
        label: "Annonce de la vente",
        documentType: "annonce_vente",
        page: null,
        href: null,
      },
    ]);
  });
});

describe("élément et endroit", () => {
  const cited = (quote: string | null, scope = "property") =>
    title("amiante", "present", {
      scope,
      proofs: [storedProof(quote, { element: "conduit", place: "cave" })],
    });

  it("les reprend quand la citation les écrit, et dit les parties communes", () => {
    expect(cited("Un conduit amianté en cave.")).toBe("Amiante relevé (conduit, cave)");
    expect(cited("Un conduit amianté en cave.", "common_areas")).toBe(
      "Amiante relevé (conduit, cave, parties communes)",
    );
  });

  it.each([
    ["Plaques ondulées", "plaques ondulées"],
    ["Élément de toiture", "élément de toiture"],
    ["PVC collé", "PVC collé"],
    ["CONDUIT en cave", "CONDUIT en cave"],
    ["C15 du tableau", "C15 du tableau"],
  ])("écrit « %s » au milieu d'une phrase", (element, expected) => {
    const proofs = [storedProof(`${element} : amiante.`, { element })];
    expect(title("amiante", "present", { proofs })).toBe(`Amiante relevé (${expected})`);
  });

  it("ne les reprend pas quand la citation ne les écrit pas, ou qu'elle est retenue", () => {
    expect(cited("Un conduit amianté.")).toBe("Amiante relevé (conduit)");
    expect(cited(null)).toBe("Amiante relevé");
  });

  it("ne les ajoute jamais à l'occupation ni à la copropriété", () => {
    const proofs = [storedProof("Le locataire occupe le bien.", { element: "locataire" })];
    expect(title("occupation", "present", { detail: "rented", proofs })).not.toContain("(");
    expect(title("copropriete", "present", { proofs })).not.toContain("(");
  });
});

describe("ancienneté", () => {
  const absent = (subject: string, document_date: string | null, days = FINDING_DAYS) =>
    shown(
      storedFindingRow(subject, "absent", {
        detail: subject === "dpe" ? "C" : null,
        proofs: [storedProof("Rien.", { document_date })],
      }),
      days,
    );

  it.each([
    ["termites", "2026-09-10", "2026-09-09", "plus de 6 mois avant la vente"],
    ["inondation", "2026-09-10", "2026-09-09", "plus de 6 mois avant la vente"],
    ["gaz", "2024-03-10", "2024-03-09", "plus de 3 ans avant la vente"],
    ["electricite", "2024-03-10", "2024-03-09", "plus de 3 ans avant la vente"],
    ["assainissement", "2024-03-10", "2024-03-09", "plus de 3 ans avant la vente"],
    ["amiante", "2013-04-01", "2013-03-31", "avant le 1er avril 2013"],
    ["dpe", "2021-07-01", "2021-06-30", "avant le 1er juillet 2021"],
  ])("%s : « rien relevé » tient au %s, plus au %s", (subject, kept, old, age) => {
    expect(absent(subject, kept).state).toBe("absent");
    const finding = absent(subject, old);
    expect(finding.state).toBe("to_check");
    expect(finding.title).toContain(age);
    expect(finding.note).toContain("Demandez s’il en existe un plus récent.");
  });

  it("garde le résultat de la pièce sous sa date", () => {
    expect(absent("termites", "2026-02-03")).toMatchObject({
      title: "Termites : ce document date du 3 février 2026, plus de 6 mois avant la vente",
      note: "Le document n’en a pas repéré dans les parties visitées, à sa date. Demandez s’il en existe un plus récent.",
    });
  });

  it("compte l'âge au jour même quand la date de la vente n'est pas connue", () => {
    const days = { saleDay: null, today: "2027-01-02" };
    expect(absent("termites", "2026-07-02", days).state).toBe("absent");
    expect(absent("termites", "2026-07-01", days).title).toContain("il y a plus de 6 mois");
  });

  it("compte six mois depuis un 31 jusqu'au dernier jour du mois", () => {
    const at = (saleDay: string) => absent("termites", "2026-08-31", { saleDay, today: saleDay });
    expect(at("2027-02-28").state).toBe("absent");
    expect(at("2027-03-01").state).toBe("to_check");
  });

  it.each(["plomb", "desordres", "servitude", "copropriete", "peril"])(
    "%s : aucune limite d'âge",
    (subject) => {
      expect(absent(subject, "1999-01-01").state).toBe("absent");
    },
  );

  it("date non lue : le dit, sans changer l'état", () => {
    const finding = absent("termites", null);
    expect(finding.state).toBe("absent");
    expect(finding.proofs[0].label).toBe("Dossier de diagnostics techniques, date non lue");
  });

  it("ne change jamais un constat", () => {
    const proofs = [storedProof("Logement classé G.", { document_date: "2012-05-04" })];
    for (const row of [
      storedFindingRow("dpe", "present", { detail: "G", proofs }),
      storedFindingRow("termites", "present", { proofs }),
      storedFindingRow("amiante", "present", { proofs }),
    ])
      expect(shown(row).state).toBe("present");
  });

  it("dit qu'une classe d'avant 2027 a pu changer avec un chauffage électrique", () => {
    const note = (document_date: string | null) =>
      shown(
        storedFindingRow("dpe", "present", {
          detail: "F",
          proofs: [storedProof("Classe F.", { document_date })],
        }),
      ).note;
    expect(note("2026-12-31")).toContain("chauffé à l’électricité");
    expect(note("2027-01-01")).toBeNull();
    expect(note(null)).toBeNull();
  });
});

describe("preuve affichée", () => {
  const proof = (overrides: Record<string, unknown>) =>
    shown(
      storedFindingRow("peril", "absent", { proofs: [storedProof("Aucun arrêté.", overrides)] }),
    ).proofs[0];

  it("nomme la pièce, sa date et mène à la page", () => {
    expect(proof({})).toEqual({
      quote: "Aucun arrêté.",
      label: "Dossier de diagnostics techniques du 12 novembre 2026",
      documentType: "diagnostics_techniques",
      page: 4,
      href: "https://pieces.example.test/diagnostics.pdf#page=4",
    });
  });

  it("ne montre ni nom de fichier ni adresse qui ne soit pas un site", () => {
    expect(
      proof({ document_label: "PV_MARTINEAU.pdf", document_url: "javascript:alert(1)" }),
    ).toMatchObject({ label: "Diagnostics techniques du 12 novembre 2026", href: null });
  });
});
