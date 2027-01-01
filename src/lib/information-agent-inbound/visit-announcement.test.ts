import { describe, expect, it } from "vitest";
import { extractInformationAgentFacts } from "@/lib/information-agent-inbound/fact-extraction";
import { visitSlotsOf } from "@/lib/information-agent-inbound/visit-announcement";

const RECEIVED = "2027-03-01T09:00:00.000Z";

const slots = (text: string, receivedAt: string | null = RECEIVED) => {
  const visit = extractInformationAgentFacts(text, receivedAt).find(
    (fact) => fact.factKey === "visit_information",
  );
  return visit ? (visit.proposedValue.slots ?? null) : undefined;
};

describe("dates de visite annoncées sans ambiguïté", () => {
  it.each([
    ["Visite le 12 mars 2027 de 14h à 16h.", ["2027-03-12 14:00-16:00"]],
    ["La visite aura lieu le vendredi 12 mars 2027 à 14 h 30.", ["2027-03-12 14:30"]],
    ["Visites : 12/03/2027 de 14:00 à 16:00", ["2027-03-12 14:00-16:00"]],
    ["Visite le 12 mars entre 9h30 et 11h", ["2027-03-12 09:30-11:00"]],
    [
      "Les visites sont prévues le 12 mars 2027 de 14h à 16h et le 15 mars 2027 à 10h.",
      ["2027-03-12 14:00-16:00", "2027-03-15 10:00"],
    ],
    [
      "Bonjour,\nVisite le 12 mars 2027 de 14h à 16h.\nL’audience est fixée au 20 avril 2027 à 9h.",
      ["2027-03-12 14:00-16:00"],
    ],
  ])("« %s »", (text, expected) => {
    expect(slots(text)).toEqual(expected);
  });

  it("une année absente est la prochaine fois que ce jour vient, s'il est proche", () => {
    expect(slots("Visite le 8 janvier à 10h", "2026-12-20T09:00:00Z")).toEqual([
      "2027-01-08 10:00",
    ]);
    expect(slots("Visite le 20 février à 10h")).toBeNull();
  });

  it.each([
    "Visite le 12 mars 2027",
    "Visite le 12 mars 2027 dans l’après-midi",
    "Visite sur rendez-vous le 12 mars 2027 à 14h",
    "Visite le 12 mars 2027 à 14h. Merci de vous inscrire au préalable.",
    "Visite le 12 mars 2027 à 14h, sous réserve de l’accord de l’occupant",
    "Visite le 12 mars 2027 à 14h si le locataire est présent",
    "Visite le 12 mars 2027 à 14h avec Me Exemple",
    "Visite le 12 mars 2027 à 14h au 06 12 34 56 78",
    "Visite le lundi 12 mars 2027 à 14h",
    "Visite le 12 et le 14 mars 2027 à 14h",
    "Visite le 12 mars 2027 de 10h à 12h et de 14h à 16h",
    "Visite le 30 février 2027 à 14h",
    "Visite le 12 mars 2027 à 3h",
    "Visite le 12 mars 2027 de 16h à 14h",
    "Visite le 12 mars 2026 à 14h",
    "Visite le 12 mars 2027 à 14h. Une seconde le 14 mars 2027 à 10h.",
    "Visite le 12 mars 2027 à 14h. Ou plutôt vendredi.",
    "Il n’y aura plus de visite le 12 mars 2027 à 14h",
  ])("« %s » reste à relire", (text) => {
    expect(slots(text) ?? null).toBeNull();
  });

  it("sans date de réception, aucune date n'est retenue", () => {
    expect(slots("Visite le 12 mars 2027 à 14h", null)).toBeNull();
  });
});

describe("créneaux enregistrés", () => {
  it("lit tous les créneaux ou aucun", () => {
    const value = ["2027-03-12 14:00-16:00", "2027-03-15 10:00"];
    expect(visitSlotsOf({ value: "Visite", slots: value })).toEqual(value);
    for (const slots of [
      [],
      "2027-03-12 14:00",
      [...value, "2027-02-30 10:00"],
      ["2027-03-12 16:00-14:00"],
      ["2027-03-12 25:00"],
      ["2027-03-12 14:00 sur rendez-vous"],
      Array(7).fill("2027-03-12 14:00"),
    ]) {
      expect(visitSlotsOf({ slots })).toBeNull();
    }
    expect(visitSlotsOf({ value: "Visite" })).toBeNull();
  });
});
