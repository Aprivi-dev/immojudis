import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ACCOUNT_ERASURE_POLICY_TEXT,
  ACCOUNT_ERASURE_RETAINED_ROWS,
  buildPrivacyRequestAcknowledgementMessage,
  buildPrivacyRequestClosureMessage,
  buildPrivacyRequestOperatorMessage,
  PROFESSIONAL_ERASURE_KEPT_TEXT,
} from "./privacy-request-emails";
import { PRIVACY_REQUEST_TYPES, privacyRequestTypeLabel } from "./privacy-request-types";

const envelope = {
  from: "Immojudis <compte@immojudis.test>",
  to: "client@example.test",
  appUrl: "https://immojudis.test",
};
const facts = {
  requestType: "erasure",
  submittedAt: "2026-11-15T09:00:00Z",
  dueAt: "2026-12-15T09:00:00Z",
  subjectKind: "account" as const,
};

/** Aperçu caché d'un email (texte affiché par la messagerie à côté de l'objet). */
function preheaderOf(html: string): string | undefined {
  return html.match(/<span data-skip-in-text="true"[^>]*>(.*?)(?:&nbsp;&zwnj;)+<\/span>/)?.[1];
}

/** Texte d'un fichier source, espaces et retours à la ligne ramenés à une espace (texte JSX coupé). */
function flatSource(path: string): string {
  return readFileSync(join(process.cwd(), path), "utf8").replace(/\s+/g, " ");
}

describe("emails de suivi d'une demande de droits", () => {
  it("cite la politique de confidentialité publiée mot pour mot (aucun texte inventé)", () => {
    const privacy = flatSource("src/routes/privacy.tsx");
    expect(privacy).toContain(ACCOUNT_ERASURE_POLICY_TEXT);
    for (const [purpose, retention] of ACCOUNT_ERASURE_RETAINED_ROWS) {
      expect(privacy).toContain(`purpose: "${purpose}"`);
      expect(privacy).toContain(retention);
    }
    expect(flatSource("src/app/api/information-agent/rights/route.ts")).toContain(
      PROFESSIONAL_ERASURE_KEPT_TEXT,
    );
  });

  it("à l'exploitation : nature, dates, lien vers Conformité ; jamais l'adresse ni le message", () => {
    const message = buildPrivacyRequestOperatorMessage(facts, {
      ...envelope,
      to: "proprietaire@immojudis.test",
    });
    expect(message.subject).toBe("[Immojudis] Nouvelle demande de droits : Effacement / compte");
    expect(message.text).toContain("Déposée le : 15 novembre 2026");
    expect(message.text).toContain("Échéance : 15 décembre 2026 (délai d’un mois)");
    expect(message.text).toContain("https://immojudis.test/admin/compliance");
    expect(message.html).toContain("https://immojudis.test/admin/compliance");
    expect(`${message.text}${message.html}`).not.toContain("client@example.test");
    expect(message.replyTo).toBeNull();
  });

  it("accusé de réception de toute autre demande : objet, lignes et phrase communs", () => {
    for (const requestType of PRIVACY_REQUEST_TYPES.filter((t) => t !== "contract_withdrawal")) {
      const label = privacyRequestTypeLabel(requestType);
      const message = buildPrivacyRequestAcknowledgementMessage(
        { ...facts, requestType },
        null,
        envelope,
      );
      expect(message.subject).toBe(`Nous avons bien reçu votre demande : ${label}`);
      expect(message.text).toBe(
        [
          "Bonjour,",
          "",
          "Nous avons bien reçu votre demande. Elle est enregistrée et sera traitée au plus tard à l’échéance indiquée.",
          "",
          `Nature de la demande : ${label}`,
          "Déposée le : 15 novembre 2026",
          "Échéance de réponse : 15 décembre 2026 (délai d’un mois)",
          "",
          "Vous pouvez suivre son avancement depuis l’espace Mes droits de votre compte.",
          "https://immojudis.test/mes-droits",
          "",
          "Cordialement,",
          "L’équipe Immojudis",
        ].join("\n"),
      );
      expect(preheaderOf(message.html)).toBe(
        "Demande enregistrée le 15 novembre 2026, réponse au plus tard le 15 décembre 2026.",
      );
      expect(message.html).toContain(
        "Nous avons bien reçu votre demande. Elle est enregistrée et sera traitée au plus tard à l’échéance indiquée.",
      );
      expect(message.html).not.toContain("Contrat visé");
    }
    const professional = buildPrivacyRequestAcknowledgementMessage(
      { ...facts, subjectKind: "information_agent_professional" },
      null,
      envelope,
    );
    expect(professional.text).toContain("La réponse vous sera adressée à cette adresse email.");
    expect(professional.text).not.toContain("/mes-droits");
  });

  describe("accusé de réception d'une rétractation", () => {
    const withdrawal = {
      ...facts,
      requestType: "contract_withdrawal",
      submittedAt: "2026-12-19T13:30:00Z",
      dueAt: "2027-01-02T13:30:00Z",
    };
    const purchase = {
      kind: "sale_unlock_purchase" as const,
      purchase: { paidAt: "2026-12-12T10:00:00Z", amountCents: 1900 },
    };
    const followAndSignature = [
      "",
      "Vous pouvez suivre son avancement depuis l’espace Mes droits de votre compte.",
      "https://immojudis.test/mes-droits",
      "",
      "Cordialement,",
      "L’équipe Immojudis",
    ];

    it("abonnement Analyse : objet, aperçu et corps du texte validé", () => {
      const message = buildPrivacyRequestAcknowledgementMessage(
        withdrawal,
        { kind: "subscription" },
        envelope,
      );
      expect(message.subject).toBe("Votre rétractation est enregistrée : abonnement Analyse");
      expect(preheaderOf(message.html)).toBe(
        "Rétractation enregistrée le 19 décembre 2026 à 14 h 30, heure de Paris.",
      );
      expect(message.text).toBe(
        [
          "Bonjour,",
          "",
          "Nous avons enregistré votre rétractation le 19 décembre 2026 à 14 h 30 (heure de Paris). Elle porte sur votre abonnement Analyse. Votre demande sera examinée et vous recevrez une réponse par email au plus tard à l’échéance indiquée ci-dessous.",
          "",
          "Nature de la demande : Rétractation d’une commande",
          "Contrat visé : Abonnement Analyse",
          "Enregistrée le : 19 décembre 2026 à 14 h 30 (heure de Paris)",
          "Échéance de réponse : 2 janvier 2027 (délai de 14 jours)",
          ...followAndSignature,
        ].join("\n"),
      );
      expect(message.html).toContain(
        "Nous avons enregistré votre rétractation le 19 décembre 2026 à 14 h 30 (heure de Paris). Elle porte sur votre abonnement Analyse.",
      );
      expect(message.html).toContain(">Contrat visé</td>");
      expect(message.html).toContain(">Abonnement Analyse</td>");
      expect(message.html).toContain("Suivre ma demande");
    });

    it("achat d'une vente à l'unité : date de paiement et prix payé, écrit comme dans Mes droits", () => {
      const message = buildPrivacyRequestAcknowledgementMessage(withdrawal, purchase, envelope);
      expect(message.subject).toBe(
        "Votre rétractation est enregistrée : achat d’une vente à l’unité",
      );
      expect(preheaderOf(message.html)).toBe(
        "Rétractation enregistrée le 19 décembre 2026 à 14 h 30, heure de Paris.",
      );
      expect(message.text).toBe(
        [
          "Bonjour,",
          "",
          "Nous avons enregistré votre rétractation le 19 décembre 2026 à 14 h 30 (heure de Paris). Elle porte sur votre achat d’une vente à l’unité payé le 12 décembre 2026. Votre demande sera examinée et vous recevrez une réponse par email au plus tard à l’échéance indiquée ci-dessous.",
          "",
          "Nature de la demande : Rétractation d’une commande",
          "Contrat visé : Achat d’une vente à l’unité payé le 12 décembre 2026 (19,00\u00a0€)",
          "Enregistrée le : 19 décembre 2026 à 14 h 30 (heure de Paris)",
          "Échéance de réponse : 2 janvier 2027 (délai de 14 jours)",
          ...followAndSignature,
        ].join("\n"),
      );
      expect(message.html).toContain(
        ">Achat d’une vente à l’unité payé le 12 décembre 2026 (19,00\u00a0€)</td>",
      );
    });

    it("achat illisible : désigné sans date ni prix", () => {
      const message = buildPrivacyRequestAcknowledgementMessage(
        withdrawal,
        { kind: "sale_unlock_purchase", purchase: null },
        envelope,
      );
      expect(message.subject).toBe(
        "Votre rétractation est enregistrée : achat d’une vente à l’unité",
      );
      expect(message.text).toContain(
        "(heure de Paris). Elle porte sur votre achat d’une vente à l’unité. Votre demande sera examinée",
      );
      expect(message.text).toContain("\nContrat visé : Achat d’une vente à l’unité\n");
      expect(message.html).toContain(">Achat d’une vente à l’unité</td>");
      expect(message.text).not.toContain("payé le");
    });

    it("heure de Paris de part et d'autre des changements d'heure", () => {
      const recordedAt = (submittedAt: string) =>
        buildPrivacyRequestAcknowledgementMessage(
          { ...withdrawal, submittedAt },
          { kind: "subscription" },
          envelope,
        ).text.match(/Enregistrée le : (.+)/)?.[1];
      // Passage à l'heure d'été (29 mars 2026, 1 h UTC) : UTC+1 avant, UTC+2 après.
      expect(recordedAt("2026-03-29T00:30:00Z")).toBe("29 mars 2026 à 1 h 30 (heure de Paris)");
      expect(recordedAt("2026-03-29T01:30:00Z")).toBe("29 mars 2026 à 3 h 30 (heure de Paris)");
      // Retour à l'heure d'hiver (25 octobre 2026, 1 h UTC) : UTC+2 avant, UTC+1 après.
      expect(recordedAt("2026-10-25T00:30:00Z")).toBe("25 octobre 2026 à 2 h 30 (heure de Paris)");
      expect(recordedAt("2026-10-25T02:30:00Z")).toBe("25 octobre 2026 à 3 h 30 (heure de Paris)");
      // Le jour est celui de Paris, pas celui d'UTC.
      expect(recordedAt("2026-12-31T23:30:00Z")).toBe("1er janvier 2027 à 0 h 30 (heure de Paris)");
    });

    it("ne dit rien de l'issue : ni remboursement, ni appréciation de la rétractation", () => {
      for (const target of [
        { kind: "subscription" as const },
        purchase,
        { kind: "sale_unlock_purchase" as const, purchase: null },
      ]) {
        const message = buildPrivacyRequestAcknowledgementMessage(withdrawal, target, envelope);
        const all = `${message.subject}\n${message.text}\n${message.html}`;
        for (const word of [/rembours/i, /valable/i, /acceptée/i, /prise en compte/i, /résili/i]) {
          expect(all).not.toMatch(word);
        }
      }
    });
  });

  it("clôture d'un effacement : ce qui est effacé et ce qui est conservé, sans renvoi au compte", () => {
    const message = buildPrivacyRequestClosureMessage(
      facts,
      {
        status: "completed",
        closedAt: "2026-11-20T09:00:00Z",
        erasureExecuted: true,
        response: null,
      },
      envelope,
    );
    expect(message.subject).toBe("Votre demande a été traitée : Effacement / compte");
    expect(message.text).toContain(ACCOUNT_ERASURE_POLICY_TEXT);
    expect(message.text).toContain("Demandes clôturées supprimées après 5 ans");
    expect(message.text).not.toContain("/mes-droits");
    expect(message.text).not.toContain("CNIL");
  });

  it("refus : motifs de l'équipe et rappel de la CNIL, sauf pour une rétractation", () => {
    const closure = {
      status: "rejected" as const,
      closedAt: "2026-11-20T09:00:00Z",
      erasureExecuted: false,
      response: "Motif <b>précis</b>.",
    };
    const refused = buildPrivacyRequestClosureMessage(
      { ...facts, requestType: "objection" },
      closure,
      envelope,
    );
    expect(refused.text).toContain("Réponse de notre équipe :\nMotif <b>précis</b>.");
    expect(refused.html).toContain("Motif &lt;b&gt;précis&lt;/b&gt;.");
    expect(refused.text).toContain("https://www.cnil.fr/fr/plaintes");
    expect(refused.text).toContain("https://immojudis.test/mes-droits");

    const withdrawal = buildPrivacyRequestClosureMessage(
      { ...facts, requestType: "contract_withdrawal" },
      closure,
      envelope,
    );
    expect(withdrawal.text).not.toContain("CNIL");
  });
});
