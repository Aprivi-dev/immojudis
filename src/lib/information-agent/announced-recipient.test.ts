import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { announcedRecipientType } from "@/lib/information-agent/announced-recipient";
import { AUTOPILOT_RECIPIENT_TYPES } from "@/lib/information-agent/autopilot-rules";
import { informationAgentAudienceTemplateFingerprint } from "@/lib/information-agent/template-fingerprint";

const revision = (type: "notary" | "other") => ({
  recipient_template_revision: informationAgentAudienceTemplateFingerprint(type),
});
const notary = {
  metadata: revision("notary"),
  recipient: { questionAudience: "notary", roleAudience: "notary" as const },
  recipientKind: "source_contact",
  origin: { automated: false },
};

describe("type établi annoncé à l'envoi", () => {
  it("professionnel au rôle établi dont le texte annonce la reprise sans relecture", () => {
    expect(announcedRecipientType(notary)).toBe("notary");
    expect(
      announcedRecipientType({
        metadata: {},
        recipient: { questionAudience: "lawyer", roleAudience: "lawyer" },
        recipientKind: "source_lawyer",
        origin: { automated: false },
      }),
    ).toBe("lawyer");
  });

  it.each([
    ["adresse retrouvée par recherche", { ...notary, origin: { automated: true } }],
    ["greffe", { ...notary, origin: { automated: false, courtRegistry: true } }],
    ["adresse saisie par l'équipe", { ...notary, recipientKind: "manual_professional" }],
    [
      "type déduit de la seule vente",
      { ...notary, recipient: { questionAudience: "notary", roleAudience: null } },
    ],
    [
      "rôle non établi",
      {
        ...notary,
        metadata: revision("other"),
        recipient: { questionAudience: "other", roleAudience: "other" as const },
      },
    ],
    [
      "brouillon écrit quand le texte promettait une relecture",
      { ...notary, metadata: { recipient_template_revision: "0".repeat(16) } },
    ],
    ["brouillon sans révision", { ...notary, metadata: {} }],
  ])("%s : aucun", (_case, input) => {
    expect(announcedRecipientType(input)).toBeNull();
  });

  it("la base publie sans relecture pour ces types, et eux seuls (concordance TypeScript et SQL)", () => {
    const migrations = join(process.cwd(), "supabase", "migrations");
    const body = readdirSync(migrations)
      .filter((name) => name.endsWith(".sql"))
      .sort()
      .flatMap((name) => [
        ...readFileSync(join(migrations, name), "utf8").matchAll(
          /function public\.information_agent_case_recipients\(p_case_ids uuid\[\]\)[\s\S]*?\$\$([\s\S]*?)\$\$;/g,
        ),
      ])
      .at(-1)?.[1];
    expect(body).toMatch(/recipient_kind = 'source_lawyer'[\s\S]*?then 'lawyer'/);
    const list = /established_type in \(([^)]*)\)/.exec(body!)?.[1];
    const types = [...list!.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]);
    expect(["lawyer", ...types]).toEqual([...AUTOPILOT_RECIPIENT_TYPES]);
  });
});
