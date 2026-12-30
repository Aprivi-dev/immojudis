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
  type PrivacyRequestFacts,
} from "./privacy-request-emails";
import {
  PRIVACY_REQUEST_TYPES,
  privacyRequestTypeLabel,
  withdrawalTargetDetail,
  withdrawalTargetLabel,
  type PrivacyRequestType,
  type WithdrawalTarget,
} from "./privacy-request-types";

const envelope = {
  from: "Immojudis <compte@immojudis.test>",
  to: "client@example.test",
  appUrl: "https://immojudis.test",
};
const facts = {
  requestType: "erasure" as const,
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

const otherRequestTypes = PRIVACY_REQUEST_TYPES.filter(
  (type): type is Exclude<PrivacyRequestType, "contract_withdrawal"> =>
    type !== "contract_withdrawal",
);

/** Rétractation déposée le 19 décembre 2026 à 14 h 30 (heure de Paris), sans message. */
const withdrawal = {
  ...facts,
  requestType: "contract_withdrawal" as const,
  submittedAt: "2026-12-19T13:30:00Z",
  dueAt: "2027-01-02T13:30:00Z",
  withdrawal: {
    kind: "subscription",
    subscribedAt: "2026-12-09T09:15:00Z",
    priceLabel: "59 € TTC / mois",
  } as WithdrawalTarget,
  declarant: "Camille Martin" as string | null,
  message: null as string | null,
};
/** Prix payé volontairement différent du prix catalogue : c'est lui qui doit s'afficher. */
const paidPurchase: WithdrawalTarget = {
  kind: "sale_unlock_purchase",
  purchase: { paidAt: "2026-12-12T10:00:00Z", amountCents: 1234 },
  saleLine: "Appartement, Marseille 8e · audience du 15 janvier 2027",
};
const unknownPurchase: WithdrawalTarget = {
  kind: "sale_unlock_purchase",
  purchase: null,
  saleLine: null,
};
const UNSAFE_MESSAGE = `Commande du 12/12 <script>alert("x")</script> & 'merci'\nDeuxième ligne`;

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
    expect(message.subject).toBe(
      "[Immojudis] Nouvelle demande de droits : Supprimer mon compte et mes données",
    );
    expect(message.text).toContain("Déposée le : 15 novembre 2026");
    expect(message.text).toContain("Échéance : 15 décembre 2026 (délai d’un mois)");
    expect(message.text).toContain("https://immojudis.test/admin/compliance");
    expect(message.html).toContain("https://immojudis.test/admin/compliance");
    expect(`${message.text}${message.html}`).not.toContain("client@example.test");
    expect(message.replyTo).toBeNull();

    const withdrawalNotice = buildPrivacyRequestOperatorMessage(
      { ...withdrawal, message: UNSAFE_MESSAGE },
      { ...envelope, to: "proprietaire@immojudis.test" },
    );
    expect(JSON.stringify(withdrawalNotice)).not.toMatch(/Commande du 12\/12|Deuxième ligne/);
  });

  it("accusé de réception de toute autre demande : objet, lignes, phrase et bouton communs", () => {
    for (const requestType of otherRequestTypes) {
      const label = privacyRequestTypeLabel(requestType);
      const message = buildPrivacyRequestAcknowledgementMessage(
        { ...facts, requestType },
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
      expect(message.html).toContain(">Déposée le</td>");
      expect(message.html).toContain(">15 novembre 2026</td>");
      expect(message.html).toContain(">Échéance de réponse</td>");
      expect(message.html).toContain(">15 décembre 2026 (délai d’un mois)</td>");
      expect(message.html).toContain("Suivre ma demande");
      expect(message.html).not.toContain("Contrat concerné");
      expect(message.html).not.toContain("Prénom et nom");
      expect(message.html).not.toContain("Vos précisions");
    }
    const professional = buildPrivacyRequestAcknowledgementMessage(
      { ...facts, subjectKind: "information_agent_professional" },
      envelope,
    );
    expect(professional.text).toContain("La réponse vous sera adressée à cette adresse email.");
    expect(professional.text).not.toContain("/mes-droits");
  });

  it("le compilateur refuse une cible hors rétractation, et une rétractation sans cible", () => {
    // Vérifié par `tsc --noEmit` : chaque affectation marquée doit rester une erreur de type. Les objets
    // sont construits à part, pour que seule la forme des faits (et non l'excédent de propriétés d'un
    // littéral) les refuse.
    const erasureWithTarget = { ...facts, withdrawal: withdrawal.withdrawal };
    const erasureWithMessage = { ...facts, message: "Bonjour" };
    const withdrawalWithoutTarget = { ...facts, requestType: "contract_withdrawal" as const };
    // @ts-expect-error une demande d'effacement n'a pas de contrat visé
    const a: PrivacyRequestFacts = erasureWithTarget;
    // @ts-expect-error ni de message repris
    const b: PrivacyRequestFacts = erasureWithMessage;
    // @ts-expect-error une rétractation a toujours un contrat visé et un message (éventuellement nul)
    const c: PrivacyRequestFacts = withdrawalWithoutTarget;
    expect([a, b, c]).toHaveLength(3);
  });

  describe("accusé de réception d'une rétractation", () => {
    const followAndSignature = [
      "",
      "Vous pouvez suivre son avancement depuis l’espace Mes droits de votre compte.",
      "https://immojudis.test/mes-droits",
      "",
      "Cordialement,",
      "L’équipe Immojudis",
    ];

    it("abonnement Analyse, avec message : objet, aperçu, corps et précisions de la personne", () => {
      const message = buildPrivacyRequestAcknowledgementMessage(
        { ...withdrawal, message: "Souscrit par erreur.\nMerci." },
        envelope,
      );
      expect(message.subject).toBe("Votre rétractation est enregistrée : abonnement Analyse");
      expect(preheaderOf(message.html)).toBe(
        "Rétractation envoyée le 19 décembre 2026 à 14 h 30, heure de Paris.",
      );
      expect(message.text).toBe(
        [
          "Bonjour,",
          "",
          "Nous avons enregistré votre rétractation le 19 décembre 2026 à 14 h 30 (heure de Paris). Elle porte sur votre abonnement Analyse. Nous vous répondrons par email au plus tard à l’échéance indiquée ci-dessous.",
          "",
          "Nature de la demande : Rétractation d’un contrat",
          "Contrat concerné : Abonnement Analyse — Souscrit le 9 décembre 2026 · 59 € TTC / mois",
          "Prénom et nom : Camille Martin",
          "Envoyée le : 19 décembre 2026 à 14 h 30 (heure de Paris)",
          "Échéance de réponse : 2 janvier 2027 (14 jours après l’envoi)",
          "",
          "Vos précisions :",
          "Souscrit par erreur.",
          "Merci.",
          ...followAndSignature,
        ].join("\n"),
      );
      expect(message.html).toContain(
        "Nous avons enregistré votre rétractation le 19 décembre 2026 à 14 h 30 (heure de Paris). Elle porte sur votre abonnement Analyse. Nous vous répondrons par email au plus tard à l’échéance indiquée ci-dessous.",
      );
      expect(message.html).toContain(">Nature de la demande</td>");
      expect(message.html).toContain(">Rétractation d’un contrat</td>");
      expect(message.html).toContain(">Contrat concerné</td>");
      expect(message.html).toContain(
        ">Abonnement Analyse — Souscrit le 9 décembre 2026 · 59 € TTC / mois</td>",
      );
      expect(message.html).toContain(">Prénom et nom</td>");
      expect(message.html).toContain(">Camille Martin</td>");
      expect(message.html).toContain(">Envoyée le</td>");
      expect(message.html).toContain(">19 décembre 2026 à 14 h 30 (heure de Paris)</td>");
      // L'échéance de réponse ne se confond pas avec le délai de rétractation.
      expect(message.html).toContain(">2 janvier 2027 (14 jours après l’envoi)</td>");
      expect(message.text).not.toContain("délai de 14 jours");
      // Ordre des lignes, puis les précisions après le tableau.
      const order = [
        ">Nature de la demande</td>",
        ">Contrat concerné</td>",
        ">Prénom et nom</td>",
        ">Envoyée le</td>",
        ">Échéance de réponse</td>",
        ">Vos précisions :</p>",
        "Souscrit par erreur.<br />Merci.",
      ].map((part) => message.html.indexOf(part));
      expect(order.every((index) => index > 0)).toBe(true);
      expect([...order].sort((a, b) => a - b)).toEqual(order);
      expect(message.html).not.toMatch(/Enregistrée le|Contrat visé|d’une commande/);
      expect(message.html).toContain("Suivre ma demande");
    });

    it("achat d'une vente à l'unité, sans message : date et prix payés, écrits comme dans Mes droits", () => {
      const message = buildPrivacyRequestAcknowledgementMessage(
        { ...withdrawal, withdrawal: paidPurchase },
        envelope,
      );
      expect(message.subject).toBe(
        "Votre rétractation est enregistrée : achat d’une vente à l’unité",
      );
      expect(preheaderOf(message.html)).toBe(
        "Rétractation envoyée le 19 décembre 2026 à 14 h 30, heure de Paris.",
      );
      expect(message.text).toBe(
        [
          "Bonjour,",
          "",
          "Nous avons enregistré votre rétractation le 19 décembre 2026 à 14 h 30 (heure de Paris). Elle porte sur votre achat d’une vente à l’unité payé le 12 décembre 2026. Nous vous répondrons par email au plus tard à l’échéance indiquée ci-dessous.",
          "",
          "Nature de la demande : Rétractation d’un contrat",
          "Contrat concerné : Achat d’une vente à l’unité payé le 12 décembre 2026 (12,34\u00a0€) — Appartement, Marseille 8e · audience du 15 janvier 2027",
          "Prénom et nom : Camille Martin",
          "Envoyée le : 19 décembre 2026 à 14 h 30 (heure de Paris)",
          "Échéance de réponse : 2 janvier 2027 (14 jours après l’envoi)",
          ...followAndSignature,
        ].join("\n"),
      );
      // Mêmes libellés que la liste de la page « Renoncer au contrat » (une seule définition).
      expect(message.text).toContain(
        `Contrat concerné : ${withdrawalTargetLabel(paidPurchase)} — ${withdrawalTargetDetail(paidPurchase)}\n`,
      );
      expect(message.html).toContain(
        ">Achat d’une vente à l’unité payé le 12 décembre 2026 (12,34\u00a0€) — Appartement, Marseille 8e · audience du 15 janvier 2027</td>",
      );
      expect(message.html).toContain("Suivre ma demande");
      expect(message.html).not.toContain("Vos précisions");
    });

    it("demande ancienne : achat sans date, prix, vente ni nom lisibles, désigné sans eux", () => {
      const message = buildPrivacyRequestAcknowledgementMessage(
        { ...withdrawal, withdrawal: unknownPurchase, declarant: null },
        envelope,
      );
      expect(message.subject).toBe(
        "Votre rétractation est enregistrée : achat d’une vente à l’unité",
      );
      expect(message.text).toContain(
        "(heure de Paris). Elle porte sur votre achat d’une vente à l’unité. Nous vous répondrons par email",
      );
      expect(message.text).toContain("\nContrat concerné : Achat d’une vente à l’unité\n");
      expect(message.html).toContain(">Achat d’une vente à l’unité</td>");
      expect(message.text).not.toContain("payé le");
      expect(message.text).not.toContain("Prénom et nom");
      expect(message.html).not.toContain("Prénom et nom");
    });

    it("message repris tel quel, échappé une seule fois en HTML, jamais dans l'objet ni l'aperçu", () => {
      const message = buildPrivacyRequestAcknowledgementMessage(
        { ...withdrawal, message: UNSAFE_MESSAGE },
        envelope,
      );
      expect(message.text).toContain(`\nVos précisions :\n${UNSAFE_MESSAGE}\n`);
      expect(message.html).toContain(
        "Commande du 12/12 &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;merci&#39;<br />Deuxième ligne",
      );
      expect(message.html).not.toContain("<script>");
      expect(message.html).not.toContain("&amp;lt;");
      for (const part of ["Commande du 12/12", "Deuxième ligne"]) {
        expect(message.subject).not.toContain(part);
        expect(preheaderOf(message.html)).not.toContain(part);
      }
    });

    it("message vide ou blanc : rien n'est ajouté", () => {
      const without = buildPrivacyRequestAcknowledgementMessage(withdrawal, envelope);
      for (const blank of ["", "  \n "]) {
        expect(
          buildPrivacyRequestAcknowledgementMessage({ ...withdrawal, message: blank }, envelope),
        ).toEqual(without);
      }
      expect(without.text).not.toContain("Vos précisions");
    });

    it("précisions longues et multilignes : reprises entières, citées dans un encadré", () => {
      const long = `${"Ligne de précisions. ".repeat(190)}Fin du texte.`.slice(-4000);
      expect(long).toHaveLength(4000);
      const message = buildPrivacyRequestAcknowledgementMessage(
        { ...withdrawal, message: long },
        envelope,
      );
      expect(message.text).toContain(`\nVos précisions :\n${long}\n`);
      expect(message.html).toContain(long);
      // L'encadré : le panneau à fond coloré de `emailPanel`, qui contient le texte cité.
      expect(message.html).toMatch(/class="ej-panel"[^>]*>(?:(?!<\/td>).)*Fin du texte\./s);
    });

    it("retours à la ligne Windows ou isolés : jamais un \\r brut dans le HTML", () => {
      const message = buildPrivacyRequestAcknowledgementMessage(
        { ...withdrawal, message: "Première\r\nDeuxième\rTroisième\nQuatrième" },
        envelope,
      );
      expect(message.html).toContain("Première<br />Deuxième<br />Troisième<br />Quatrième");
      expect(message.html).not.toContain("\r");
    });

    it("heure de Paris de part et d'autre des changements d'heure", () => {
      const recordedAt = (submittedAt: string) =>
        buildPrivacyRequestAcknowledgementMessage(
          { ...withdrawal, submittedAt },
          envelope,
        ).text.match(/Envoyée le : (.+)/)?.[1];
      // Passage à l'heure d'été (29 mars 2026, 1 h UTC) : UTC+1 avant, UTC+2 après.
      expect(recordedAt("2026-03-29T00:30:00Z")).toBe("29 mars 2026 à 1 h 30 (heure de Paris)");
      expect(recordedAt("2026-03-29T01:30:00Z")).toBe("29 mars 2026 à 3 h 30 (heure de Paris)");
      // Retour à l'heure d'hiver (25 octobre 2026, 1 h UTC) : UTC+2 avant, UTC+1 après.
      expect(recordedAt("2026-10-25T00:30:00Z")).toBe("25 octobre 2026 à 2 h 30 (heure de Paris)");
      expect(recordedAt("2026-10-25T02:30:00Z")).toBe("25 octobre 2026 à 3 h 30 (heure de Paris)");
      // Le jour est celui de Paris, pas celui d'UTC.
      expect(recordedAt("2026-12-31T23:30:00Z")).toBe("1er janvier 2027 à 0 h 30 (heure de Paris)");
    });

    it("ne dit rien de l'issue : ni examen, ni remboursement, ni appréciation de la rétractation", () => {
      for (const target of [withdrawal.withdrawal, paidPurchase, unknownPurchase]) {
        const message = buildPrivacyRequestAcknowledgementMessage(
          { ...withdrawal, withdrawal: target },
          envelope,
        );
        const all = `${message.subject}\n${message.text}\n${message.html}`;
        for (const word of [
          /examin/i,
          /rembours/i,
          /valable/i,
          /acceptée/i,
          /prise en compte/i,
          /résili/i,
        ]) {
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
    expect(message.subject).toBe(
      "Votre demande a été traitée : Supprimer mon compte et mes données",
    );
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

    const withdrawalClosure = buildPrivacyRequestClosureMessage(
      { ...withdrawal, message: UNSAFE_MESSAGE },
      closure,
      envelope,
    );
    expect(withdrawalClosure.text).not.toContain("CNIL");
    // Ni les précisions ni le nom déclaré ne sont repris à la clôture.
    expect(JSON.stringify(withdrawalClosure)).not.toMatch(/Commande du 12\/12|Deuxième ligne/);
    expect(JSON.stringify(withdrawalClosure)).not.toContain("Camille Martin");
  });
});
