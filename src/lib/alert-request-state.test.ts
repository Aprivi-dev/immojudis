// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { alertRequestId, alertRequestState, recordAlertRequests } from "./alert-request-state";

const NOW = Date.UTC(2026, 11, 24, 10, 0, 0);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const KEY = "immojudis:alertes-demandees";
const PAU = alertRequestId({ city: "Pau", maxPrice: 200_000 });

beforeEach(() => window.localStorage.clear());

describe("état d'une alerte demandée", () => {
  it("traitée : connue pendant 24 heures, oubliée juste après", () => {
    recordAlertRequests([PAU], "handled", NOW);
    expect(alertRequestState(PAU, NOW + DAY - 1)).toBe("handled");
    expect(alertRequestState(PAU, NOW + DAY + 1)).toBe("unknown");
  });

  it("création en cours : oubliée après une minute", () => {
    recordAlertRequests([PAU], "pending", NOW);
    expect(alertRequestState(PAU, NOW + MINUTE - 1)).toBe("pending");
    expect(alertRequestState(PAU, NOW + MINUTE + 1)).toBe("unknown");
  });

  it.each([
    ["illisible", "pas du json"],
    ["d'une autre forme", '{"id":"x"}'],
    ["aux entrées invalides", JSON.stringify([null, 3, { id: PAU, state: "handled" }])],
    ["d'un état inconnu", JSON.stringify([{ id: PAU, at: NOW, state: "autre" }])],
    ["daté du futur", JSON.stringify([{ id: PAU, at: NOW + DAY, state: "handled" }])],
  ])("ignore un contenu %s, puis enregistre normalement", (_, raw) => {
    window.localStorage.setItem(KEY, raw);
    expect(alertRequestState(PAU, NOW)).toBe("unknown");
    recordAlertRequests([PAU], "handled", NOW);
    expect(alertRequestState(PAU, NOW)).toBe("handled");
  });

  it("n'enregistre aucun critère en clair", () => {
    recordAlertRequests([PAU], "handled", NOW);
    const raw = window.localStorage.getItem(KEY) ?? "";
    expect(JSON.parse(raw)).toEqual([{ id: PAU, at: NOW, state: "handled" }]);
    expect(raw).not.toMatch(/Pau|200000|city|maxPrice/);
  });
});
