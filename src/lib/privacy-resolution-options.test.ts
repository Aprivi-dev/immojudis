import { describe, expect, it } from "vitest";
import {
  PRIVACY_REQUEST_TYPES,
  privacyResolutionText,
  type PrivacyRequestType,
} from "./privacy-request-types";
import { proposedResolutionCodes, resolutionLabel } from "./privacy-resolution-options";

const fresh = { status: "received", resolutionCode: null } as const;

describe("issues proposées dans Conformité", () => {
  it.each<[PrivacyRequestType, string[], string[]]>([
    ["access", ["Copie des données transmise", "Demande traitée"], ["Demande refusée"]],
    ["portability", ["Copie des données transmise", "Demande traitée"], ["Demande refusée"]],
    ["rectification", ["Demande traitée"], ["Demande refusée"]],
    ["erasure", ["Rien à effacer", "Effacement refusé"], ["Effacement refusé"]],
    ["restriction", ["Demande traitée"], ["Demande refusée"]],
    ["objection", ["Demande traitée"], ["Demande refusée"]],
    ["consent_withdrawal", ["Demande traitée"], ["Demande refusée"]],
    ["contract_withdrawal", ["Rétractation traitée à la main"], ["Demande refusée"]],
  ])(
    "%s : selon « Traitée » ou « Rejetée », rien tant qu'elle est ouverte",
    (requestType, completed, rejected) => {
      const labels = (status: "completed" | "rejected" | "in_review") =>
        proposedResolutionCodes({ ...fresh, requestType }, status).map(resolutionLabel);
      expect(labels("completed")).toEqual(completed);
      expect(labels("rejected")).toEqual(rejected);
      expect(labels("in_review")).toEqual([]);
    },
  );

  it("couvre tous les types de demande", () => {
    for (const requestType of PRIVACY_REQUEST_TYPES)
      expect(proposedResolutionCodes({ ...fresh, requestType }, "rejected")).not.toEqual([]);
  });

  it("garde le code enregistré, sauf s'il contredit le statut choisi", () => {
    const request = {
      requestType: "access",
      status: "completed",
      resolutionCode: "access_copy_delivered",
    } as const;
    expect(proposedResolutionCodes(request, "in_review")).toEqual(["access_copy_delivered"]);
    expect(proposedResolutionCodes(request, "rejected")).toEqual(["request_refused"]);
    // Donnée ancienne : l'issue enregistrée avec ce statut reste montrée.
    expect(proposedResolutionCodes({ ...request, status: "rejected" }, "rejected")).toContain(
      "access_copy_delivered",
    );
  });

  it.each([
    "withdrawal_executed",
    "erasure_executed",
    "information_agent_professional_erasure_executed",
  ])(
    "ne propose %s, posé par le site, que déjà enregistré sur une demande restée close",
    (resolutionCode) => {
      const request = { requestType: "erasure", status: "completed", resolutionCode } as const;
      expect(proposedResolutionCodes(request, "completed")).toContain(resolutionCode);
      expect(proposedResolutionCodes(request, "in_review")).not.toContain(resolutionCode);
      expect(proposedResolutionCodes(request, "rejected")).not.toContain(resolutionCode);
      expect(
        proposedResolutionCodes({ ...request, status: "in_review" }, "in_review"),
      ).not.toContain(resolutionCode);
    },
  );

  it("ne dit rien au demandeur pour les deux issues générales", () => {
    expect(privacyResolutionText("request_refused")).toBeNull();
    expect(privacyResolutionText("request_handled")).toBeNull();
  });
});
