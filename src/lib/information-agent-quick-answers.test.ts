import { describe, expect, it } from "vitest";
import {
  QUICK_QUESTIONS,
  quickAnswersNote,
  quickQuestionKeys,
  type QuickAnswerValues,
} from "@/lib/information-agent-quick-answers";
import {
  extractInformationAgentFacts,
  extractQuickAnswerFacts,
} from "@/lib/information-agent-inbound/fact-extraction";
import { INFORMATION_AGENT_ASKABLE_QUESTION_KEYS } from "@/lib/information-agent-questions";

const note = (answers: QuickAnswerValues, freeText = "") =>
  quickAnswersNote(INFORMATION_AGENT_ASKABLE_QUESTION_KEYS, answers, freeText);
const facts = (answers: QuickAnswerValues) =>
  extractInformationAgentFacts(note(answers), "2026-12-31T09:00:00.000Z").map((fact) => [
    fact.factKey,
    fact.displayValue,
  ]);

describe("réponses à choix fermés du formulaire", () => {
  it.each<[QuickAnswerValues, string, string]>([
    [{ surface: { area: "62,4", type: "Carrez" } }, "surface_m2", "Surface Carrez : 62,4 m²"],
    [{ surface: { area: "62,4", type: "habitable" } }, "surface_m2", "Surface habitable : 62,4 m²"],
    [{ surface: { area: "540", type: "du terrain" } }, "land_surface_m2", "Terrain : 540 m²"],
    [{ surface: { area: "62" } }, "surface_m2", "Surface : 62 m²"],
    [{ occupancy: { status: "libre" } }, "occupancy_status", "Bien libre"],
    [{ occupancy: { status: "occupé" } }, "occupancy_status", "Bien occupé"],
    [{ occupancy: { status: "loué" } }, "occupancy_status", "Bien loué"],
    [
      { visit: { date: "2027-01-12", time: "10:00" } },
      "visit_information",
      "Visite : 12/01/2027 à 10:00",
    ],
    [{ diagnostics: { class: "D" } }, "energy_diagnostics", "DPE D"],
    [{ starting_price_eur: { price: "60000" } }, "starting_price_eur", "60 000 €"],
    [{ sale_date: { date: "2027-01-14" } }, "sale_date", "14/01/2027"],
    [{ composition: { rooms: "4" } }, "rooms_count", "4 pièces"],
  ])("la lecture des réponses reconnaît %j", (answers, factKey, displayValue) => {
    const read = facts(answers).map(([key, value]) => [key, value?.replace(/\s/gu, " ")]);
    expect(read).toEqual([[factKey, displayValue]]);
  });

  it("« je ne sais pas » est transmis sans devenir une information", () => {
    const unknown: QuickAnswerValues = {
      surface: { type: "je ne sais pas" },
      occupancy: { status: "je ne sais pas" },
      diagnostics: { class: "je ne sais pas" },
    };
    expect(note(unknown).split("\n")).toHaveLength(3);
    expect(facts(unknown)).toEqual([]);
  });

  it.each<[QuickAnswerValues, string, string, string[]]>([
    [
      { occupancy: { status: "libre" } },
      "Le bien est loué.",
      "occupancy_status",
      ["vacant", "rented"],
    ],
    [
      { surface: { area: "62", type: "habitable" } },
      "La surface habitable est de 75 m².",
      "surface_m2",
      ["62", "75"],
    ],
    [
      { starting_price_eur: { price: "60000" } },
      "La mise à prix est fixée à 80 000 €.",
      "starting_price_eur",
      ["60000", "80000"],
    ],
  ])(
    "un choix et une précision qui se contredisent partent en relecture : %j, « %s »",
    (...row) => {
      const [answers, precision, factKey, values] = row;
      const read = extractQuickAnswerFacts(note(answers, precision), null);
      const proposed = read.filter((fact) => fact.factKey === factKey);
      expect(proposed.map((fact) => String(fact.proposedValue.value))).toEqual(values);
      for (const fact of proposed) expect(fact.reviewReasons).toContain("contradictory_answer");
    },
  );

  it("sans contradiction, la lecture est celle de toute réponse", () => {
    const text = note({ occupancy: { status: "loué" } }, "Le bien est loué. Il compte 4 pièces.");
    const read = extractQuickAnswerFacts(text, null);
    expect(read).toEqual(extractInformationAgentFacts(text, null));
    expect(read.map((fact) => fact.factKey)).toEqual(
      expect.arrayContaining(["occupancy_status", "rooms_count"]),
    );
    expect(read.flatMap((fact) => fact.reviewReasons ?? [])).not.toContain("contradictory_answer");
  });

  it("ne transmet que ce qui est répondu, puis la précision libre", () => {
    expect(note({})).toBe("");
    expect(note({ surface: { type: "Carrez", area: "  " }, visit: { time: "10:00" } })).toBe("");
    expect(
      note(
        { documents: { link: "https://cabinet.example/cahier", where: "au greffe" } },
        "Appelez l’étude.",
      ),
    ).toBe(
      "Lien du cahier des conditions de vente : https://cabinet.example/cahier\nOù consulter le cahier : au greffe\n\nAppelez l’étude.",
    );
  });

  it("chaque question que l'agent peut poser a sa réponse ; une clé inconnue est ignorée", () => {
    expect(Object.keys(QUICK_QUESTIONS).sort()).toEqual(
      [...INFORMATION_AGENT_ASKABLE_QUESTION_KEYS].sort(),
    );
    expect(quickQuestionKeys(["occupancy", "photos", 3, "toString"])).toEqual(["occupancy"]);
    expect(quickQuestionKeys(undefined)).toEqual([]);
  });
});
