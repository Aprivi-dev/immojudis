import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));

import {
  autopilotRecipientTypeGaps,
  autopilotRecipientTypesReadiness,
  autopilotTemplateApproved,
  currentPrivacyVersion,
} from "@/lib/information-agent/autopilot-readiness";
import { AUTOPILOT_RECIPIENT_TYPES } from "@/lib/information-agent/autopilot-rules";
import { INFORMATION_AGENT_QUESTION_AUDIENCES } from "@/lib/information-agent/recipient-questions";
import { informationAgentAudienceTemplateFingerprint } from "@/lib/information-agent/template-fingerprint";

const LAWYER = "0123456789abcdef";
const STATE = informationAgentAudienceTemplateFingerprint("state_service")!;
const NOTARY = informationAgentAudienceTemplateFingerprint("notary")!;
const approving = (value: string) => ({ INFORMATION_AGENT_AUTOPILOT_APPROVED_TEMPLATE: value });
/** Politique qui décrit ces envois, publiée. */
const published = { privacyVersion: "2099-01-02.1", minPrivacyVersion: "2099-01-01.1" };

describe("empreintes approuvées", () => {
  it("une seule valeur, comme avant, ou plusieurs séparées par des virgules", () => {
    expect(autopilotTemplateApproved(LAWYER, approving(` ${LAWYER.toUpperCase()} `))).toBe(true);
    const list = approving(`${LAWYER}, ${STATE},`);
    expect(autopilotTemplateApproved(LAWYER, list)).toBe(true);
    expect(autopilotTemplateApproved(STATE, list)).toBe(true);
    expect(autopilotTemplateApproved(NOTARY, list)).toBe(false);
    expect(autopilotTemplateApproved(LAWYER, approving(""))).toBe(false);
    expect(autopilotTemplateApproved(LAWYER, {})).toBe(false);
  });
});

describe("conditions d'ouverture d'un type", () => {
  it("avocat : aucune (ce sont celles du mode réel)", () => {
    expect(autopilotRecipientTypeGaps("lawyer", {})).toEqual([]);
  });

  it("les autres types attendent la première politique de confidentialité qui les décrit", () => {
    const env = {
      ...approving(`${STATE},${NOTARY}`),
      INFORMATION_AGENT_NOTARY_SEND_ENABLED: "true",
    };
    for (const type of ["state_service", "notary"] as const) {
      expect(autopilotRecipientTypeGaps(type, env), type).toEqual([]);
      expect(autopilotRecipientTypeGaps(type, env, { privacyVersion: "2027-01-01.1" })).toEqual([
        "recipient_privacy_version",
      ]);
    }
  });

  it("texte propre et approuvé, politique publiée, et verrou des envois pour les notaires", () => {
    expect(autopilotRecipientTypeGaps("state_service", approving(STATE), published)).toEqual([]);
    expect(autopilotRecipientTypeGaps("state_service", approving(LAWYER), published)).toEqual([
      "recipient_template_not_approved",
    ]);
    expect(autopilotRecipientTypeGaps("notary", approving(NOTARY), published)).toEqual([
      "notary_send_closed",
    ]);
    expect(
      autopilotRecipientTypeGaps("state_service", approving(STATE), {
        ...published,
        privacyVersion: currentPrivacyVersion(),
      }),
    ).toEqual(["recipient_privacy_version"]);
  });

  it("donne l'empreinte de chaque modèle ; un type sans texte propre le dit", () => {
    const report = autopilotRecipientTypesReadiness({ revision: 9, fingerprint: LAWYER }, {});
    // Le rôle non établi a son modèle, mais ne s'ouvre pas au pilote.
    expect(report.map(({ type }) => type)).toEqual([...AUTOPILOT_RECIPIENT_TYPES]);
    const fingerprints = Object.fromEntries(report.map((row) => [row.type, row.fingerprint]));
    expect(fingerprints).toMatchObject({ lawyer: LAWYER, notary: NOTARY, state_service: STATE });
    for (const { fingerprint, gaps } of report) {
      expect(gaps.includes("recipient_template_missing")).toBe(fingerprint === null);
    }
  });
});
