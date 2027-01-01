import type { AutopilotRecipientType } from "@/lib/information-agent/autopilot-rules";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  INFORMATION_AGENT_OBJECTION_STATEMENT,
  INFORMATION_AGENT_STRUCTURE_OBJECTION_SCOPE_STATEMENT,
  informationAgentAddressOrigin,
  informationAgentLegalFooterLines,
  type InformationAgentLegalFooter,
} from "@/lib/information-agent-compliance";
import { DEFAULT_INFORMATION_AGENT_EMAIL_TEMPLATE } from "@/lib/information-agent-email-template";
import { isPublicErrorMessage } from "@/lib/api-error-detail";
import {
  informationAgentStructureKeyHolds,
  type InformationAgentStructureKind,
} from "@/lib/information-agent/contact-structure";
import {
  INFORMATION_AGENT_OUTDATED_TEMPLATE_MESSAGE,
  INFORMATION_AGENT_UNVERIFIED_ADDRESS_MESSAGE,
} from "@/lib/information-agent/draft-checks";
import { INFORMATION_AGENT_UNVERIFIED_CANCEL_MESSAGE } from "@/lib/information-agent/mission-store";
import { missionRecipient } from "@/lib/information-agent/mission-identity";
import { classifyApiError } from "@/lib/api-observability";
import {
  INFORMATION_AGENT_QUESTIONS,
  type InformationAgentQuestionKey,
} from "@/lib/information-agent-questions";
import { informationAgentTemplateFingerprint } from "@/lib/information-agent/template-fingerprint";
import {
  QUESTION_FIRST_EMAIL_TEMPLATE,
  QUESTION_FIRST_METADATA,
} from "@/lib/information-agent/question-first-message";
import {
  INFORMATION_AGENT_IDENTITY_OPPOSED_MESSAGE,
  INFORMATION_AGENT_STRUCTURE_OPPOSED_MESSAGE,
  INFORMATION_AGENT_STRUCTURE_UNKNOWN_MESSAGE,
} from "@/lib/information-agent/contacts";
import { buildInformationRequestParts } from "../../emails/information-request";
import {
  buildInformationRequestDraft,
  INFORMATION_AGENT_NO_GAP_FOR_LISTING_FIELDS_MESSAGE,
  INFORMATION_AGENT_NO_GAP_MESSAGE,
} from "@/lib/information-agent/draft";
import {
  assertInformationAgentNotarySendAllowed,
  INFORMATION_AGENT_NOTARY_SEND_DISABLED_MESSAGE,
} from "@/lib/information-agent/config";
import {
  assertInformationAgentQuestionsAllowed,
  INFORMATION_AGENT_AUDIENCE_UNKNOWN_MESSAGE,
  informationAgentQuestionNotAllowedMessage,
  INFORMATION_AGENT_LISTING_FIELD_QUESTION_KEYS,
  INFORMATION_AGENT_QUESTION_AUDIENCES,
  INFORMATION_AGENT_QUESTION_KEYS_BY_AUDIENCE,
  informationAgentQuestionAudience,
  informationAgentQuestionTextFor,
  informationAgentQuestionTopics,
  informationAgentSaleAudience,
  isInformationAgentQuestionAllowed,
  isInformationAgentQuestionAudience,
  type InformationAgentQuestionAudience,
} from "@/lib/information-agent/recipient-questions";
import {
  informationAgentAudienceTemplate,
  informationAgentMessageInvitesDocuments,
  informationAgentMessageLayout,
} from "@/lib/information-agent/recipient-templates";

describe("destinataire des questions : le rôle établi, sinon l'organisateur de la vente, sinon la source", () => {
  const audience = (
    role: string | null,
    organizerType: "pursuing_lawyer" | "notary" | "state_service" | "unknown",
    sourceName: string | null = "licitor",
    structureKind?: InformationAgentStructureKind,
  ) => informationAgentQuestionAudience({ role, organizerType, sourceName, structureKind });

  it("rôle établi", () => {
    expect(audience("lawyer", "pursuing_lawyer")).toBe("lawyer");
    expect(audience("notary", "notary", "notaires")).toBe("notary");
    expect(audience("organizer", "state_service", "cessions_etat", "state_service")).toBe(
      "state_service",
    );
    expect(audience("commissaire_de_justice", "pursuing_lawyer")).toBe("judicial_officer");
    expect(audience("organizer", "state_service", "agrasc", "sale_organizer")).toBe(
      "sale_organizer",
    );
  });

  it("la liste des types est fermée", () => {
    expect(INFORMATION_AGENT_QUESTION_AUDIENCES).toEqual([
      "lawyer",
      "notary",
      "state_service",
      "judicial_officer",
      "sale_organizer",
      "other",
    ]);
    expect(isInformationAgentQuestionAudience("judicial_officer")).toBe(true);
    for (const value of ["commissaire_de_justice", "", null, undefined, 1]) {
      expect(isInformationAgentQuestionAudience(value)).toBe(false);
    }
  });

  it.each([null, "source_contact", "organizer", "manual_professional"])(
    "rôle non établi (%s) : liste courte sur une vente notariale ou une cession, inchangé ailleurs",
    (role) => {
      expect(audience(role, "notary")).toBe("notary");
      expect(audience(role, "state_service")).toBe("state_service");
      expect(audience(role, "pursuing_lawyer")).toBe("other");
      expect(audience(role, "unknown")).toBe("other");
    },
  );

  it.each([null, "source_contact", "manual_professional"])(
    "organisateur inconnu, rôle non établi (%s) : la source de l'annonce départage",
    (role) => {
      // Adresse saisie par l'administrateur sur une vente d'une source `notaires` : liste courte, envoi fermé.
      expect(audience(role, "unknown", "notaires")).toBe("notary");
      expect(audience(role, "unknown", "cessions_etat")).toBe("state_service");
      expect(audience(role, "unknown", "avoventes")).toBe("other");
      expect(audience(role, "unknown", null)).toBe("other");
      // Même départage quand l'organisateur déclaré contredit la source.
      expect(audience(role, "pursuing_lawyer", "notaires")).toBe("notary");
    },
  );

  it("un notaire désigné reste un notaire même si l'organisateur de la vente est inconnu", () => {
    expect(audience("notary", "unknown", null)).toBe("notary");
  });

  it("un avocat reçoit le modèle de l'avocat, quels que soient l'organisateur et la source de la vente", () => {
    expect(audience("lawyer", "notary", "notaires")).toBe("lawyer");
    expect(audience("lawyer", "pursuing_lawyer", "notaires")).toBe("lawyer");
    expect(audience("lawyer", "unknown", "notaires")).toBe("lawyer");
    expect(audience("lawyer", "state_service", "cessions_etat")).toBe("lawyer");
    const lawyer = audience("lawyer", "notary", "notaires");
    expect(informationAgentAudienceTemplate(lawyer, true)).toBeNull();
  });

  it("ce que la vente désigne ne dépend pas du destinataire", () => {
    const sale = (
      organizerType: "pursuing_lawyer" | "notary" | "state_service" | "unknown",
      sourceName: string | null,
    ) => informationAgentSaleAudience({ organizerType, sourceName });
    expect(sale("notary", "licitor")).toBe("notary");
    expect(sale("pursuing_lawyer", "notaires")).toBe("notary");
    expect(sale("unknown", "cessions_etat")).toBe("state_service");
    expect(sale("state_service", "agrasc")).toBe("sale_organizer");
    expect(sale("unknown", "agrasc")).toBe("sale_organizer");
    expect(sale("notary", "agrasc")).toBe("notary");
    expect(sale("pursuing_lawyer", "avoventes")).toBeNull();
    expect(sale("unknown", null)).toBeNull();
  });
});

describe("questions admises", () => {
  it("commissaire de justice, organisateur, rôle non établi : chacun sa liste fermée", () => {
    const { judicial_officer, sale_organizer, other } = INFORMATION_AGENT_QUESTION_KEYS_BY_AUDIENCE;
    expect(judicial_officer).toEqual(["visit"]);
    expect(sale_organizer).toEqual(["visit", "documents", "surface", "composition"]);
    expect(other).toEqual(["visit", "documents"]);
  });

  it("notaire et service de l'État : liste courte fermée ; avocat : inchangé", () => {
    expect(INFORMATION_AGENT_LISTING_FIELD_QUESTION_KEYS).toEqual([
      "surface",
      "composition",
      "occupancy",
      "visit",
      "documents",
    ]);
    expect(INFORMATION_AGENT_QUESTION_KEYS_BY_AUDIENCE.notary).toBe(
      INFORMATION_AGENT_LISTING_FIELD_QUESTION_KEYS,
    );
    expect(INFORMATION_AGENT_QUESTION_KEYS_BY_AUDIENCE.state_service).toBe(
      INFORMATION_AGENT_LISTING_FIELD_QUESTION_KEYS,
    );
    expect([...INFORMATION_AGENT_QUESTION_KEYS_BY_AUDIENCE.lawyer].sort()).toEqual(
      Object.keys(INFORMATION_AGENT_QUESTIONS).sort(),
    );
    expect(informationAgentQuestionTextFor("lawyer", "documents")).toBe(
      INFORMATION_AGENT_QUESTIONS.documents.question,
    );
    for (const key of ["sale_date", "starting_price_eur", "sale_terms", "diagnostics"] as const) {
      expect(isInformationAgentQuestionAllowed("notary", key)).toBe(false);
      expect(() => informationAgentQuestionTextFor("state_service", key)).toThrow("not allowed");
    }
  });

  it("occupation : le notaire répond selon l'annonce ou le cahier des charges, sans le loyer", () => {
    expect(informationAgentQuestionTextFor("notary", "occupancy")).toBe(
      "Selon l’annonce ou le cahier des charges, le bien est-il libre, occupé ou loué ?",
    );
    expect(informationAgentQuestionTextFor("state_service", "occupancy")).toBe(
      "Le bien est-il libre, occupé ou loué ?",
    );
    // Avocat poursuivant : selon le cahier, sans loyer ni occupant (juridique-rgpd du 14/11/2026).
    expect(informationAgentQuestionTextFor("lawyer", "occupancy")).toBe(
      "Selon le cahier des conditions de vente, le bien est-il libre, occupé ou loué ?",
    );
  });

  it("relecture à l'aperçu et à l'envoi : liste courte rejouée, valeur inconnue refusée", () => {
    expect(() =>
      assertInformationAgentQuestionsAllowed("notary", ["surface", "visit"]),
    ).not.toThrow();
    expect(() =>
      assertInformationAgentQuestionsAllowed("notary", ["surface", "sale_terms"]),
    ).toThrow("n'est pas dans la liste admise pour ce type de destinataire");
    expect(() => assertInformationAgentQuestionsAllowed("state_service", ["photos"])).toThrow(
      "n'est pas dans la liste admise pour ce type de destinataire",
    );
    // Avocat : inchangé, même avec une ancienne clé.
    expect(() => assertInformationAgentQuestionsAllowed("lawyer", ["sale_terms"])).not.toThrow();
    expect(() => assertInformationAgentQuestionsAllowed("other", ["documents"])).not.toThrow();
    for (const [audience, key] of [
      ["other", "surface"],
      ["judicial_officer", "occupancy"],
      ["sale_organizer", "occupancy"],
    ]) {
      expect(() => assertInformationAgentQuestionsAllowed(audience, [key])).toThrow("type de");
    }
    for (const unknown of ["tout_le_monde", null, 3]) {
      expect(() => assertInformationAgentQuestionsAllowed(unknown, [])).toThrow("non identifié");
    }
  });
});

describe("texte du message selon le destinataire", () => {
  const PROFESSIONALS = [
    ["notary", "notary_office", ["visit", "documents"]],
    ["state_service", "state_service", ["visit", "documents"]],
    ["judicial_officer", "judicial_officer_office", ["visit"]],
    ["sale_organizer", "sale_organizer", ["visit", "documents"]],
    ["other", "unknown", ["visit", "documents"]],
  ] as const;
  const message = (
    audience: InformationAgentQuestionAudience,
    structureAddress: InformationAgentLegalFooter["structureAddress"],
    questionKeys: readonly InformationAgentQuestionKey[],
    announcedType: Exclude<AutopilotRecipientType, "lawyer"> | null = audience === "other" ||
    audience === "lawyer"
      ? null
      : audience,
  ) => {
    const draft = buildInformationRequestDraft({
      sale: {
        id: "sale-1",
        title: "Maison",
        property_type: "house",
        address: "8 rue du Témoin",
        postal_code: "99100",
        city: "Valmont-sur-Exemple",
        sale_date: "2027-01-14T13:00:00.000Z",
        starting_price_eur: 60_000,
      } as never,
      recipientName: null,
      questionKeys,
      topics: informationAgentQuestionTopics(audience, questionKeys),
      questionLines: questionKeys.map((key) => informationAgentQuestionTextFor(audience, key)),
      template: informationAgentAudienceTemplate(audience, announcedType !== null) ?? undefined,
    });
    const origin = informationAgentAddressOrigin({
      sourceKind: "sale_listing",
      sourceName: "Annonces Exemple",
      sourceUrl: "https://annonces.example/a/1.html",
      observedAt: "2026-12-20T08:00:00Z",
      observedBy: "agent",
      structureAddress,
    });
    const { text } = buildInformationRequestParts({
      ...draft,
      replyTo: "enquete+0000@reponses.example",
      caseReference: "IJ-0001",
      questionFirst: informationAgentMessageLayout(
        { audience, courtRegistry: false },
        { question_keys: questionKeys },
      ),
      legalFooter: {
        controllerName: "Exemple Éditions SAS",
        controllerAddress: "1 rue de l’Exemple, 99000 Exempleville",
        contactEmail: "contact@editeur.example",
        saleReference: "Maison — Valmont-sur-Exemple",
        addressOrigin: origin.text,
        structureAddress,
        replyDisplay: announcedType ?? "professional",
        // Un contact au rôle non établi ne reçoit de message qu'après validation par l'équipe.
        automaticSend: announcedType !== null,
        aiProvider: { id: "exemple", name: "Lecteur Exemple", country: "Irlande" },
        privacyUrl: "https://immojudis.example/privacy",
        optOutUrl: "https://immojudis.example/opposition",
      },
    });
    return { draft, full: `Objet : ${draft.subject}\n\n${text}` };
  };

  // Ce que chacun reçoit, en-tête et pied compris. Un écart ici change un message réel : le faire relire d'abord.
  it.each(PROFESSIONALS)("%s : message complet", (audience, kind, keys) => {
    expect(message(audience, kind, keys).full).toMatchSnapshot();
  });

  it.each(PROFESSIONALS.map(([audience, kind, keys]) => [audience, kind, keys] as const))(
    "%s, rôle non établi : relecture annoncée, rien sans relecture",
    (audience, kind, keys) => {
      const { draft, full } = message(audience, kind, keys, null);
      expect(draft.bodyText).toContain(
        "Votre réponse est lue avec l’aide d’un outil d’IA, puis relue par notre équipe avant toute mise à jour de la fiche.",
      );
      expect(full).toContain(
        "Notre équipe relit chaque information avant toute mise à jour de la fiche.",
      );
      expect(full).not.toMatch(/sans relecture préalable|reprises? automatiquement/);
    },
  );

  it.each(PROFESSIONALS.filter(([audience]) => audience !== "other"))(
    "%s, type établi : la reprise sans relecture est annoncée, jamais une relecture de chaque information",
    (audience, kind, keys) => {
      const { draft, full } = message(audience, kind, keys);
      expect(draft.bodyText).toContain(
        "Certaines informations d’une réponse par email peuvent être reprises automatiquement sur la fiche, après une analyse par un outil d’IA et sans relecture préalable par notre équipe ; vous pouvez en demander le retrait à tout moment.",
      );
      expect(full).not.toMatch(/relue par notre équipe avant|vérifie chaque|relit chaque/);
    },
  );

  it.each(PROFESSIONALS)(
    "%s : aucune pièce demandée, ni origine du bien",
    (audience, kind, keys) => {
      const { draft, full } = message(audience, kind, keys);
      expect(draft.bodyText).toContain("Inutile de joindre des pièces.");
      expect(draft.bodyText.indexOf("- ")).toBeLessThan(
        draft.bodyText.indexOf("Répondre est facultatif"),
      );
      expect(full).not.toContain("espace privé");
      // Ni l'origine du bien, ni la procédure, ni le prix.
      expect(`${draft.subject}\n${draft.bodyText}`).not.toMatch(
        /confisqu|saisi|débiteur|garantie|mise à prix|cahier des conditions de vente|procès-verbal/i,
      );
      expect(informationAgentMessageInvitesDocuments({ audience, courtRegistry: false })).toBe(
        false,
      );
    },
  );

  it.each([
    ["avocat", { audience: "lawyer", courtRegistry: false }],
    ["greffe", { audience: "other", courtRegistry: true }],
  ])("%s : lien de dépôt et mise en page retenue par le brouillon", (_recipient, target) => {
    expect(informationAgentMessageInvitesDocuments(target)).toBe(true);
    const mission = { question_keys: ["surface"], metadata: {} };
    expect(informationAgentMessageLayout(target, mission)).toBeNull();
    expect(
      informationAgentMessageLayout(target, { ...mission, metadata: QUESTION_FIRST_METADATA }),
    ).toEqual({ asksDocuments: false });
  });

  it("l'avocat garde le modèle publié", () => {
    expect(informationAgentAudienceTemplate("lawyer", true)).toBeNull();
  });

  it("avocat : les deux modèles approuvés ne changent pas d'un caractère", () => {
    expect(informationAgentTemplateFingerprint(DEFAULT_INFORMATION_AGENT_EMAIL_TEMPLATE)).toBe(
      "4ae65b2098f7038c",
    );
    expect(informationAgentTemplateFingerprint(QUESTION_FIRST_EMAIL_TEMPLATE)).toBe(
      "2d73ca54515e83c0",
    );
  });
});

describe("envois aux notaires fermés par défaut", () => {
  const notary = { role: "notary", questionAudience: "notary", email: "jean.martin@example.test" };

  it("refuse tant que le réglage n'est pas exactement `true`", () => {
    for (const env of [{}, { INFORMATION_AGENT_NOTARY_SEND_ENABLED: "false" }]) {
      expect(() => assertInformationAgentNotarySendAllowed(notary, env)).toThrow(
        INFORMATION_AGENT_NOTARY_SEND_DISABLED_MESSAGE,
      );
    }
    for (const value of ["1", "TRUE", "oui", " true"]) {
      expect(() =>
        assertInformationAgentNotarySendAllowed(notary, {
          INFORMATION_AGENT_NOTARY_SEND_ENABLED: value,
        }),
      ).toThrow("Envoi à un notaire fermé");
    }
    expect(() =>
      assertInformationAgentNotarySendAllowed(notary, {
        INFORMATION_AGENT_NOTARY_SEND_ENABLED: "true",
      }),
    ).not.toThrow();
  });

  it("vaut pour le rôle notaire et pour tout destinataire d'une vente notariale, pas pour les autres", () => {
    const email = "jean.martin@example.test";
    expect(() =>
      assertInformationAgentNotarySendAllowed(
        { role: null, questionAudience: "notary", email },
        {},
      ),
    ).toThrow("Envoi à un notaire fermé");
    expect(() =>
      assertInformationAgentNotarySendAllowed(
        { role: "notary", questionAudience: "other", email },
        {},
      ),
    ).toThrow("Envoi à un notaire fermé");
    for (const recipient of [
      { role: "lawyer", questionAudience: "lawyer", email },
      { role: "lawyer", questionAudience: "lawyer", saleAudience: null, email },
      { role: "organizer", questionAudience: "state_service", email },
      { role: null, questionAudience: "other", email },
    ]) {
      expect(() => assertInformationAgentNotarySendAllowed(recipient, {})).not.toThrow();
    }
  });

  it("un avocat d'une vente notariale reçoit le modèle de l'avocat, mais l'envoi reste fermé", () => {
    const lawyer = {
      role: "lawyer",
      questionAudience: "lawyer",
      saleAudience: "notary",
      email: "me.durand@cabinet-durand.example.test",
    };
    expect(() => assertInformationAgentNotarySendAllowed(lawyer, {})).toThrow(
      "Envoi à un notaire fermé",
    );
    expect(() =>
      assertInformationAgentNotarySendAllowed(lawyer, {
        INFORMATION_AGENT_NOTARY_SEND_ENABLED: "true",
      }),
    ).not.toThrow();
  });

  it("vaut pour toute adresse en `notaires.fr` ou l'un de ses sous-domaines, quel que soit le rôle", () => {
    const lawyer = { role: "lawyer", questionAudience: "lawyer" };
    for (const email of [
      "jean.martin@exemple-fictif.notaires.fr",
      "ETUDE@Paris.Exemple-Fictif.Notaires.fr",
    ]) {
      expect(() => assertInformationAgentNotarySendAllowed({ ...lawyer, email }, {})).toThrow(
        "Envoi à un notaire fermé",
      );
      expect(() =>
        assertInformationAgentNotarySendAllowed(
          { ...lawyer, email },
          { INFORMATION_AGENT_NOTARY_SEND_ENABLED: "true" },
        ),
      ).not.toThrow();
    }
    // Un domaine qui contient le mot sans être le domaine du notariat n'est pas concerné.
    for (const email of ["contact@mesnotaires.example.test", "contact@notaires.fr.example.test"]) {
      expect(() => assertInformationAgentNotarySendAllowed({ ...lawyer, email }, {})).not.toThrow();
    }
  });
});

describe("pied du message, variante « structure »", () => {
  const footer = (
    overrides: Partial<InformationAgentLegalFooter>,
  ): InformationAgentLegalFooter => ({
    controllerName: "Immojudis SAS",
    controllerAddress: "1 rue de la Paix, 33000 Bordeaux",
    contactEmail: "contact@immojudis.example",
    addressOrigin: "Origine.",
    aiProvider: { name: "Anthropic", country: "États-Unis" } as never,
    privacyUrl: "https://immojudis.example/privacy",
    optOutUrl: "https://immojudis.example/api/information-agent/opt-out",
    ...overrides,
  });
  const listing = {
    sourceKind: "sale_listing" as const,
    sourceName: "licitor",
    sourceUrl: "https://annonces.example.test/licitor/1",
    observedAt: "2026-11-10T08:00:00Z",
    observedBy: "agent" as const,
  };
  const WORDS = [
    ["law_firm", "de votre cabinet", "de ce cabinet"],
    ["notary_office", "de votre étude", "de cette étude"],
    ["state_service", "de votre service", "de ce service"],
  ] as const;

  it.each(WORDS)(
    "%s : le mot de la structure dans l'origine, les catégories et la portée",
    (kind, yours, that) => {
      const origin = informationAgentAddressOrigin({ ...listing, structureAddress: kind });
      expect(origin.text).toBe(
        `L’adresse de contact ${yours} figure dans l’annonce publique de cette vente sur Licitor (https://annonces.example.test/licitor/1), consultée le 10/11/2026.`,
      );
      expect(origin.structureAddress).toBe(kind);
      const lines = informationAgentLegalFooterLines(
        footer({ addressOrigin: origin.text, structureAddress: kind, structureOpposition: kind }),
      ).join("\n");
      expect(lines).toContain(
        `Vos données : l’adresse de contact ${yours} et, si vous répondez, le nom, la fonction et les coordonnées de la personne qui répond, ainsi que nos échanges. Origine : L’adresse de contact ${yours} figure`,
      );
      // Une clé de structure tient (quel que soit le type) : toute la structure est promise.
      expect(lines).toContain(
        `Opposition : ${INFORMATION_AGENT_OBJECTION_STATEMENT} Si vous vous opposez depuis l’adresse de contact ${yours}, nous n’écrirons plus à aucune adresse ${that}.`,
      );
      // Sans clé qui tienne : cette adresse seule, et la phrase le dit.
      expect(
        informationAgentLegalFooterLines(
          footer({ addressOrigin: origin.text, structureAddress: kind, structureOpposition: null }),
        ).join("\n"),
      ).toContain(
        `Opposition : ${INFORMATION_AGENT_OBJECTION_STATEMENT} Si vous vous opposez depuis l’adresse de contact ${yours}, nous n’écrirons plus à cette adresse ; les autres adresses ${that} ne sont pas concernées.`,
      );
      // Un cabinet d'avocat n'est jamais appelé « étude » ou « service », et inversement.
      for (const [other, otherYours] of WORDS) {
        if (other !== kind) expect(lines).not.toContain(otherYours);
      }
    },
  );

  it("ne promet « toute la structure » qu'avec une clé qui vaut pour l'adresse : gouv.fr, notaires.fr sans office, avocat.fr", () => {
    const recipient = (email: string, role: string, structureKind: string, officeCode?: string) =>
      missionRecipient(
        {
          recipient_kind: "source_contact",
          recipient_name: null,
          metadata: {
            contact_identity: {
              role,
              structure_kind: structureKind,
              address_kind: "generic",
              ...(officeCode ? { office_code: officeCode } : {}),
            },
            contact_discovery: { selected_email: email },
          },
        } as never,
        null,
        email,
      );
    // Domaine partagé de l'État, domaine du notariat sans numéro d'office, messagerie de profession.
    expect(
      recipient("ddfip33@dgfip.finances.gouv.fr", "organizer", "state_service").structureOpposition,
    ).toBeNull();
    expect(
      recipient("etude.martin@notaires.fr", "notary", "notary_office").structureOpposition,
    ).toBeNull();
    expect(
      recipient("cabinet.dupont@avocat.fr", "lawyer", "law_firm").structureOpposition,
    ).toBeNull();
    // gouv.fr générique : l'adresse seule, dite comme telle dans le pied.
    const gouv = recipient("ddfip33@dgfip.finances.gouv.fr", "organizer", "state_service");
    expect(gouv.structureAddress).toBe("state_service");
    expect(
      informationAgentLegalFooterLines(
        footer({
          structureAddress: gouv.structureAddress,
          structureOpposition: gouv.structureOpposition,
        }),
      ).join("\n"),
    ).toContain(
      "Si vous vous opposez depuis l’adresse de contact de votre service, nous n’écrirons plus à cette adresse ; les autres adresses de ce service ne sont pas concernées.",
    );
    // Avec une clé qui vaut pour l'adresse : domaine propre d'un cabinet, numéro d'office d'une étude.
    expect(recipient("contact@cabinet-dupont.fr", "lawyer", "law_firm").structureOpposition).toBe(
      "law_firm",
    );
    const ownDomain = recipient("contact@cabinet-dupont.fr", "lawyer", "law_firm");
    expect(
      informationAgentLegalFooterLines(
        footer({
          structureAddress: ownDomain.structureAddress,
          structureOpposition: ownDomain.structureOpposition,
        }),
      ).join("\n"),
    ).toContain(
      "Si vous vous opposez depuis l’adresse de contact de votre cabinet, nous n’écrirons plus à aucune adresse de ce cabinet.",
    );
    // Personne nommée au domaine propre du cabinet : la clé tient, toute la structure est promise (juridique-rgpd,
    // ronde 3 du 14/11/2026).
    const named = missionRecipient(
      {
        recipient_kind: "source_contact",
        recipient_name: "Maître Anne Dupont",
        metadata: {
          contact_identity: { role: "lawyer", structure_kind: "law_firm", address_kind: "generic" },
          contact_discovery: { selected_email: "contact@cabinet-dupont.fr" },
        },
      } as never,
      null,
      "contact@cabinet-dupont.fr",
    );
    expect(named.structureAddress).toBeNull();
    expect(named.structureOpposition).toBe("law_firm");
    const namedLines = informationAgentLegalFooterLines(
      footer({
        structureAddress: named.structureAddress,
        structureOpposition: named.structureOpposition,
      }),
    ).join("\n");
    expect(namedLines).toContain(
      "Si vous vous opposez depuis l’adresse de contact de votre cabinet, nous n’écrirons plus à aucune adresse de ce cabinet.",
    );
    // Personne nommée sans clé qui tienne (messagerie de la profession) : aucune phrase de portée.
    const namedWithoutKey = missionRecipient(
      {
        recipient_kind: "source_contact",
        recipient_name: "Maître Anne Dupont",
        metadata: {
          contact_identity: { role: "lawyer", structure_kind: "law_firm", address_kind: "generic" },
          contact_discovery: { selected_email: "cabinet.dupont@avocat.fr" },
        },
      } as never,
      null,
      "cabinet.dupont@avocat.fr",
    );
    expect(namedWithoutKey.structureAddress).toBeNull();
    expect(namedWithoutKey.structureOpposition).toBeNull();
    expect(
      informationAgentLegalFooterLines(
        footer({
          structureAddress: namedWithoutKey.structureAddress,
          structureOpposition: namedWithoutKey.structureOpposition,
        }),
      ).join("\n"),
    ).not.toContain("Si vous vous opposez depuis l’adresse de contact");
    expect(
      recipient("etude.martin@notaires.fr", "notary", "notary_office", "33001").structureOpposition,
    ).toBe("notary_office");
    // Une clé enregistrée sous une règle plus ancienne ne porte pas la promesse.
    expect(informationAgentStructureKeyHolds("structure|domain|avocat.fr", "x@avocat.fr")).toBe(
      false,
    );
    expect(
      informationAgentStructureKeyHolds("structure|domain|gouv.fr", "a@dgfip.finances.gouv.fr"),
    ).toBe(false);
    expect(
      informationAgentStructureKeyHolds("structure|domain|notaires.fr", "etude@notaires.fr"),
    ).toBe(false);
    expect(
      informationAgentStructureKeyHolds(
        "structure|domain|cabinet-dupont.fr",
        "contact@cabinet-dupont.fr",
      ),
    ).toBe(true);
    expect(informationAgentStructureKeyHolds("structure|office|33001", "etude@notaires.fr")).toBe(
      true,
    );
  });

  it("structure inconnue : formule générale", () => {
    const origin = informationAgentAddressOrigin({ ...listing, structureAddress: "unknown" });
    expect(origin.text).toContain(
      "L’adresse de contact de votre étude, de votre cabinet ou de votre service figure dans l’annonce",
    );
    expect(
      informationAgentLegalFooterLines(footer({ structureOpposition: "unknown" })).join("\n"),
    ).toContain(
      "Si vous vous opposez depuis l’adresse de contact de votre étude, de votre cabinet ou de votre service, nous n’écrirons plus à aucune adresse de cette structure.",
    );
    expect(INFORMATION_AGENT_STRUCTURE_OBJECTION_SCOPE_STATEMENT).toBe(
      "Si vous vous opposez depuis l’adresse de contact d’une étude, d’un cabinet ou d’un service, nous n’écrirons plus à aucune adresse de cette structure.",
    );
  });

  it("sans variante : pied de la personne ; un greffe garde la sienne", () => {
    const person = informationAgentAddressOrigin(listing);
    expect(person.text).toContain("Votre adresse professionnelle figure dans l’annonce publique");
    expect(person.structureAddress).toBeUndefined();
    const lines = informationAgentLegalFooterLines(footer({})).join("\n");
    expect(lines).toContain(
      "Vos données : votre nom, votre fonction, votre adresse professionnelle",
    );
    expect(lines).not.toContain("nous n’écrirons plus à aucune adresse");
    const court = informationAgentAddressOrigin({
      sourceKind: "court_registry_fallback",
      structureAddress: "law_firm",
    });
    expect(court.courtRegistry).toBe(true);
    expect(court.structureAddress).toBeUndefined();
  });

  it("personne nommée à une adresse générique : catégories ordinaires et portée de l'opposition, sans contradiction", () => {
    const lines = informationAgentLegalFooterLines(
      footer({
        addressOrigin: informationAgentAddressOrigin(listing).text,
        structureAddress: null,
        structureOpposition: "law_firm",
      }),
    ).join("\n");
    expect(lines).toContain(
      "Vos données : votre nom, votre fonction, votre adresse professionnelle et nos échanges. Origine : Votre adresse professionnelle figure",
    );
    expect(lines).not.toContain("si vous répondez, le nom, la fonction");
    expect(lines).toContain("nous n’écrirons plus à aucune adresse de ce cabinet.");
  });
});

describe("les messages de refus de l'agent arrivent tels quels à l'administrateur", () => {
  it.each([
    ["destinataire du brouillon non identifié", INFORMATION_AGENT_AUDIENCE_UNKNOWN_MESSAGE],
    ["envois aux notaires fermés", INFORMATION_AGENT_NOTARY_SEND_DISABLED_MESSAGE],
    ["structure opposée", INFORMATION_AGENT_STRUCTURE_OPPOSED_MESSAGE],
    ["structure non identifiable", INFORMATION_AGENT_STRUCTURE_UNKNOWN_MESSAGE],
    ["professionnel opposé", INFORMATION_AGENT_IDENTITY_OPPOSED_MESSAGE],
    ["question hors liste", informationAgentQuestionNotAllowedMessage("notary")],
    ["brouillon antérieur aux modèles propres", INFORMATION_AGENT_OUTDATED_TEMPLATE_MESSAGE],
    ["adresse changée, envoi à vérifier", INFORMATION_AGENT_UNVERIFIED_ADDRESS_MESSAGE],
    ["abandon, envoi à vérifier", INFORMATION_AGENT_UNVERIFIED_CANCEL_MESSAGE],
    ["aucune lacune", INFORMATION_AGENT_NO_GAP_MESSAGE],
    ["aucune lacune de la liste courte", INFORMATION_AGENT_NO_GAP_FOR_LISTING_FIELDS_MESSAGE],
  ])("%s : ni marqueur technique ni longueur excessive", async (_label, message) => {
    // L'enveloppe des routes admin remplace par son message générique tout message que ce filtre refuse.
    expect(isPublicErrorMessage(message)).toBe(true);
    expect(
      classifyApiError(new Error(message), {
        fallbackMessage: "Action impossible.",
        exposeBusinessMessages: true,
      }),
    ).toMatchObject({ status: 400, message });
  });

  it("le message de régénération nomme le bouton de l'écran", () => {
    expect(INFORMATION_AGENT_AUDIENCE_UNKNOWN_MESSAGE).toBe(
      "Destinataire du brouillon non identifié : régénérez le brouillon avec le bouton “Régénérer le brouillon”.",
    );
  });
});

describe("la mesure à blanc n'est exposée par aucune route", () => {
  const files = (directory: string): string[] =>
    readdirSync(directory).flatMap((entry) => {
      const full = path.join(directory, entry);
      return statSync(full).isDirectory() ? files(full) : [full];
    });

  it("aucun fichier de `src/app` n'importe `information-agent/dry-run`", () => {
    const app = path.resolve(process.cwd(), "src/app");
    const sources = files(app).filter((file) => /\.(?:ts|tsx)$/.test(file));
    expect(sources.length).toBeGreaterThan(50);
    const importers = sources.filter((file) =>
      /information-agent\/dry-run|measureInformationAgentRecipients/.test(
        readFileSync(file, "utf8"),
      ),
    );
    expect(importers).toEqual([]);
  });

  it("ni le point d'entrée de l'agent ni les composants ne la réexportent", () => {
    for (const file of [
      "src/lib/information-agent.ts",
      "src/lib/admin-information-agent.ts",
      ...files(path.resolve(process.cwd(), "src/components")).filter(
        (entry) => /\.(?:ts|tsx)$/.test(entry) && !/\.test\./.test(entry),
      ),
    ]) {
      expect(readFileSync(path.resolve(process.cwd(), file), "utf8")).not.toMatch(
        /information-agent\/dry-run/,
      );
    }
  });
});
