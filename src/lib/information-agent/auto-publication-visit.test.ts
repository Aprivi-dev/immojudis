import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  visitReasons,
  type AutoPublicationVisitContext,
} from "@/lib/information-agent/auto-publication-visit";

const SLOTS = ["2027-03-12 14:00-16:00", "2027-03-15 10:00"];
const context = (
  patch: Partial<AutoPublicationVisitContext> = {},
): AutoPublicationVisitContext => ({
  now: new Date("2027-02-20T12:00:00Z"),
  announced: true,
  saleDate: "2027-03-25T13:00:00Z",
  saleTimeZone: null,
  listedVisits: null,
  acceptedVisits: [],
  ...patch,
});

describe("conditions propres à une date de visite", () => {
  it("des dates à venir, avant l'audience, sans visite contraire", () => {
    expect(visitReasons(SLOTS, context())).toEqual([]);
  });

  it("message qui n'annonçait pas la reprise des dates de visite", () => {
    expect(visitReasons(SLOTS, context({ announced: false }))).toEqual([
      "publication_not_announced",
    ]);
  });

  it.each([
    ["date de vente inconnue", { saleDate: null }],
    ["date de vente illisible", { saleDate: "bientôt" }],
    ["une des dates est passée", { now: new Date("2027-03-12T13:00:00Z") }],
    ["une des dates est le jour de l'audience", { saleDate: "2027-03-15T13:00:00Z" }],
    ["une des dates suit l'audience", { saleDate: "2027-03-13T13:00:00Z" }],
  ])("%s : aucune n'est publiée", (_case, patch) => {
    expect(visitReasons(SLOTS, context(patch))).toEqual(["visit_out_of_window"]);
  });

  it.each([
    ["passée", ["Mercredi 10 février 2027 à 14h"]],
    ["passée, sans heure", ["2027-02-19"]],
    ["reprise par la réponse", ["Vendredi 12 mars 2027 à 14h"]],
    ["reprise, sans heure dans l'annonce", ["12 mars 2027"]],
    ["passée, et une autre reprise", ["10 février 2027 à 14h", "15 mars 2027 à 10h"]],
  ])("visite de l'annonce %s : les dates de la réponse s'y ajoutent", (_case, listedVisits) => {
    expect(visitReasons(SLOTS, context({ listedVisits }))).toEqual([]);
  });

  it("toutes les dates de l'annonce reprises, même deux le même jour, plus une nouvelle", () => {
    expect(
      visitReasons(
        ["2027-03-12 09:00", "2027-03-12 14:00", "2027-03-15 10:00"],
        context({ listedVisits: ["12 mars 2027 à 9h", "12 mars 2027 à 14h"] }),
      ),
    ).toEqual([]);
  });

  it.each([
    ["à venir, un autre jour", ["Mercredi 10 mars 2027 à 14h"]],
    ["aujourd'hui, sans heure", ["2027-02-20"]],
    ["à venir, sans heure, un autre jour", ["10 mars 2027"]],
    ["une reprise, une autre non", ["12 mars 2027 à 14h", "18 mars 2027 à 10h"]],
    ["même jour, autre heure", ["Vendredi 12 mars 2027 à 9h"]],
    ["texte que personne ne peut dater", ["Sur rendez-vous auprès de l'étude"]],
  ])("visite de l'annonce %s : relecture", (_case, listedVisits) => {
    expect(visitReasons(SLOTS, context({ listedVisits }))).toEqual(["visit_conflict"]);
  });

  it("une visite de l'annonce est passée à l'heure du lieu de la vente", () => {
    const patch = {
      now: new Date("2027-03-10T15:00:00Z"),
      saleDate: "2027-03-25T18:00:00Z",
      listedVisits: ["10 mars 2027 à 14h"],
    };
    expect(visitReasons(SLOTS, context(patch))).toEqual([]);
    expect(visitReasons(SLOTS, context({ ...patch, saleTimeZone: "America/Martinique" }))).toEqual([
      "visit_conflict",
    ]);
  });

  it("toutes les dates déjà sur la fiche : rien à ajouter", () => {
    expect(
      visitReasons(["2027-03-15 10:00"], context({ listedVisits: ["Lundi 15 mars 2027 à 10h"] })),
    ).toEqual(["field_not_empty"]);
    expect(
      visitReasons(SLOTS, context({ acceptedVisits: [{ slots: SLOTS, displayed: true }] })),
    ).toEqual(["field_not_empty"]);
  });

  it("texte validé par une personne : relecture", () => {
    const acceptedVisits = [{ slots: null, displayed: true }];
    expect(visitReasons(SLOTS, context({ acceptedVisits }))).toEqual(["visit_conflict"]);
  });

  // Même table que la base : le test SQL la tient, « jour heure » compté depuis un même jour.
  const cases = [
    ...readFileSync(
      "supabase/tests/9998_information_agent_reply_publication_recipients.sql",
      "utf8",
    ).matchAll(
      /^ {2}\('(?<label>[^']+)', '(?<published>[^']+)', (?<displayed>true|false), '(?<reply>[^']+)', '(?<reason>[a-z_]*)'\)[,;]$/gm,
    ),
  ].map(({ groups }) => groups as Record<string, string>);
  const slotsOf = (text: string) =>
    text.split(", ").map((slot) => `2027-03-${slot.replace(/^\d /, "0$&")}`);

  it("la table partagée avec la base est lue", () => {
    expect(cases.length).toBeGreaterThanOrEqual(7);
  });

  it.each(cases)("visite déjà publiée, $label : « $reason »", (row) => {
    const acceptedVisits = [
      { slots: slotsOf(row.published!), displayed: row.displayed === "true" },
    ];
    expect(visitReasons(slotsOf(row.reply!), context({ acceptedVisits }))).toEqual(
      row.reason ? [row.reason] : [],
    );
  });
});
