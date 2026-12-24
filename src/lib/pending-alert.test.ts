// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  PENDING_ALERT_STORAGE_KEY,
  PENDING_ALERT_TTL_MS,
  clearPendingAlert,
  isAlertRequestKnownHere,
  peekPendingAlert,
  savePendingAlert,
  takePendingAlert,
} from "./pending-alert";
import { SAVE_SEARCH_ALERT_EMAIL_CONSENT_TEXTS } from "@/lib/alert-email-consent-texts/save-search";

const TEXT_VERSION = SAVE_SEARCH_ALERT_EMAIL_CONSENT_TEXTS.daily.version;

const NOW = Date.UTC(2026, 9, 23, 10, 0, 0);

beforeEach(() => window.localStorage.clear());
afterEach(() => window.localStorage.clear());

describe("alerte en attente", () => {
  it("garde les critères et le choix d'email récapitulatif, et les rend validés", () => {
    savePendingAlert(
      { department: "33", homeTypes: ["house"], maxPrice: 150000, belowRange: true },
      { emailRecap: TEXT_VERSION, frequency: "weekly", name: "Gironde" },
      NOW,
    );
    expect(peekPendingAlert(NOW + 1000)).toEqual({
      search: expect.objectContaining({
        department: "33",
        homeTypes: ["house"],
        maxPrice: 150000,
        belowRange: true,
      }),
      options: { emailRecap: TEXT_VERSION, frequency: "weekly", name: "Gironde" },
    });
  });

  it("ne garde aucune donnée personnelle : seulement les critères et le choix d'email", () => {
    savePendingAlert({ department: "33" }, { emailRecap: TEXT_VERSION }, NOW);
    const raw = window.localStorage.getItem(PENDING_ALERT_STORAGE_KEY) ?? "";
    expect(Object.keys(JSON.parse(raw)).sort()).toEqual(["options", "savedAt", "search"]);
    expect(raw).not.toMatch(/@|user|email":/);
  });

  it("ne sert qu'une fois", () => {
    savePendingAlert({ department: "33" }, {}, NOW);
    expect(takePendingAlert(NOW)).not.toBeNull();
    expect(takePendingAlert(NOW)).toBeNull();
    expect(peekPendingAlert(NOW)).toBeNull();
  });

  it("traitée, reste connue 24 heures sans garder ses critères", () => {
    expect(isAlertRequestKnownHere(NOW)).toBe(false);
    savePendingAlert({ department: "33" }, {}, NOW);
    expect(isAlertRequestKnownHere(NOW)).toBe(true);
    takePendingAlert(NOW);
    expect(isAlertRequestKnownHere(NOW + PENDING_ALERT_TTL_MS)).toBe(true);
    expect(window.localStorage.getItem(PENDING_ALERT_STORAGE_KEY)).not.toContain("33");
    expect(isAlertRequestKnownHere(NOW + PENDING_ALERT_TTL_MS + 1)).toBe(false);
    expect(window.localStorage.getItem(PENDING_ALERT_STORAGE_KEY)).toBeNull();
  });

  it("expire au bout de 24 heures et s'efface", () => {
    savePendingAlert({ department: "33" }, {}, NOW);
    expect(peekPendingAlert(NOW + PENDING_ALERT_TTL_MS)).not.toBeNull();
    expect(peekPendingAlert(NOW + PENDING_ALERT_TTL_MS + 1)).toBeNull();
    expect(window.localStorage.getItem(PENDING_ALERT_STORAGE_KEY)).toBeNull();
  });

  it("efface une trace illisible ou falsifiée", () => {
    for (const raw of ["pas du json", "[]", '{"savedAt":"hier","search":{}}', '{"savedAt":1}']) {
      window.localStorage.setItem(PENDING_ALERT_STORAGE_KEY, raw);
      expect(peekPendingAlert(NOW)).toBeNull();
      expect(window.localStorage.getItem(PENDING_ALERT_STORAGE_KEY)).toBeNull();
    }
  });

  it("ignore une fréquence inconnue et ne rend que des critères validés", () => {
    window.localStorage.setItem(
      PENDING_ALERT_STORAGE_KEY,
      JSON.stringify({
        savedAt: NOW,
        search: { department: "33", maxPrice: "abc", page: -4 },
        // La version du texte accepté n'est comparée aux versions connues qu'à la création
        // (`PendingAlertCreator`) ; ici, seule une chaîne est gardée.
        options: { frequency: "hourly", emailRecap: 42 },
      }),
    );
    const pending = peekPendingAlert(NOW);
    expect(pending?.options).toEqual({});
    expect(pending?.search.department).toBe("33");
    expect(pending?.search.maxPrice).toBeUndefined();
  });

  it("clearPendingAlert supprime la demande", () => {
    savePendingAlert({ department: "33" }, {}, NOW);
    clearPendingAlert();
    expect(peekPendingAlert(NOW)).toBeNull();
  });
});
