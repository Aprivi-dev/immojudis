import { describe, expect, it } from "vitest";
import { databaseErrorFields, errorCode } from "@/lib/log-error-code";

describe("errorCode", () => {
  it.each([
    ["le code d'une erreur de la base", { code: "57014", message: "délai dépassé" }, "57014"],
    ["le nom, sans code", new TypeError("fetch failed"), "TypeError"],
    ["le nom d'un objet qui n'est pas une Error", { name: "AuthApiError" }, "AuthApiError"],
    ["rien d'autre", "client@example.test introuvable", "unknown"],
    ["rien, sans erreur", null, "unknown"],
  ])("donne %s", (_label, error, expected) => {
    expect(errorCode(error)).toBe(expected);
  });

  it.each([
    "client@example.test",
    "11111111-1111-4111-8111-111111111111",
    "Adresse refusée par le prestataire",
  ])("ne recopie jamais « %s », en code comme en nom", (personal) => {
    const error = Object.assign(new Error(personal), { code: personal, name: personal });
    expect(errorCode(error)).toBe("unknown");
  });
});

describe("databaseErrorFields", () => {
  it.each([
    ["une erreur SQL : son code et le statut", "57014", 500, { code: "57014", status: 500 }],
    ["une base injoignable : le statut 0", "", 0, { code: "unknown", status: 0 }],
  ])("donne %s, jamais le message", (_label, code, status, expected) => {
    const error = { code, message: "personne@example.test introuvable" };
    expect(databaseErrorFields({ error, status })).toEqual(expected);
  });
});
