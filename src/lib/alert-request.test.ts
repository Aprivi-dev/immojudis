import { describe, expect, it } from "vitest";
import { withAlertRequest, withoutAlertRequest } from "./alert-request";

describe("marque d'une alerte demandée", () => {
  it("garde toute la requête quand un critère contient un « ? » non encodé", () => {
    const marked = withAlertRequest("/sales?query=gare?&city=Pau");
    expect(new URLSearchParams(marked.slice(marked.indexOf("?"))).get("city")).toBe("Pau");
    expect(withoutAlertRequest("/sales?query=gare?&city=Pau&alerte=demandee")).toBe(
      "/sales?query=gare%3F&city=Pau",
    );
  });
});
