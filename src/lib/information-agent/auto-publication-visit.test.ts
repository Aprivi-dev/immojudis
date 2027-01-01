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

  it("une visite de l'annonce un autre jour reste, la nouvelle s'y ajoute", () => {
    expect(visitReasons(SLOTS, context({ listedVisits: ["Mercredi 10 mars 2027 à 14h"] }))).toEqual(
      [],
    );
  });

  it.each([
    ["même jour, autre heure", ["Vendredi 12 mars 2027 à 9h"]],
    ["texte que personne ne peut dater", ["Sur rendez-vous auprès de l'étude"]],
  ])("annonce, %s : relecture", (_case, listedVisits) => {
    expect(visitReasons(SLOTS, context({ listedVisits }))).toEqual(["visit_conflict"]);
  });

  it("toutes les dates déjà sur la fiche : rien à ajouter", () => {
    expect(
      visitReasons(["2027-03-15 10:00"], context({ listedVisits: ["Lundi 15 mars 2027 à 10h"] })),
    ).toEqual(["field_not_empty"]);
    expect(visitReasons(SLOTS, context({ acceptedVisits: [SLOTS] }))).toEqual(["field_not_empty"]);
  });

  it.each<[string, AutoPublicationVisitContext["acceptedVisits"]]>([
    ["même jour, autre créneau", [["2027-03-12 09:00"]]],
    ["texte validé par une personne", [null]],
  ])("visite déjà acceptée, %s : relecture", (_case, acceptedVisits) => {
    expect(visitReasons(SLOTS, context({ acceptedVisits }))).toEqual(["visit_conflict"]);
  });
});
