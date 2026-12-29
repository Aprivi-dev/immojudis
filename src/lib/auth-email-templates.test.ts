import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AUTH_EMAIL_TEMPLATES,
  authEmailLink,
  authEmailVisibleLink,
  buildAuthEmailTemplate,
  type AuthEmailLinkVariant,
} from "./auth-email-templates";
import { parseAuthLink } from "./auth-confirmation";

const root = process.cwd();
const config = readFileSync(join(root, "supabase/config.toml"), "utf8");
const update = process.env.UPDATE_AUTH_EMAIL_TEMPLATES === "1";

const DIRECTORIES: Record<AuthEmailLinkVariant, string> = {
  "token-hash": "supabase/templates",
  "confirmation-url": "docs/runbooks/emails-authentification/retour-arriere",
};

function file(variant: AuthEmailLinkVariant, name: string): string {
  return join(root, DIRECTORIES[variant], name);
}

/** Les avis de sécurité n'ont pas de lien, donc pas de fichier de retour arrière. */
function definitionsWithFile(variant: AuthEmailLinkVariant) {
  return AUTH_EMAIL_TEMPLATES.filter(
    (definition) => variant === "token-hash" || !definition.notification,
  );
}

if (update) {
  for (const variant of Object.keys(DIRECTORIES) as AuthEmailLinkVariant[]) {
    mkdirSync(join(root, DIRECTORIES[variant]), { recursive: true });
    for (const definition of definitionsWithFile(variant)) {
      writeFileSync(file(variant, definition.file), buildAuthEmailTemplate(definition, variant));
    }
  }
}

const VARIANTS = Object.keys(DIRECTORIES) as AuthEmailLinkVariant[];
const ALLOWED_VARIABLES = new Set([
  "{{ .TokenHash }}",
  "{{ .RedirectTo }}",
  "{{ .RedirectTo | urlquery }}",
  "{{ .ConfirmationURL }}",
  "{{ .Email }}",
  "{{ .NewEmail }}",
  "{{ .OldEmail }}",
  "{{ .Token }}",
]);

function visibleText(html: string): string {
  return (
    html
      .replace(/<style[\s\S]*?<\/style>/g, " ")
      // Le lien de repli en clair (adresse technique : « signup », « token_hash »…) n'est pas de la prose.
      .replace(/<span[^>]*word-break:break-all[^>]*>[\s\S]*?<\/span>/g, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;|&zwnj;/g, " ")
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&")
      .replace(/\s+/g, " ")
  );
}

describe("gabarits des emails d'authentification Supabase", () => {
  it("couvre les huit gabarits de Supabase, chacun déclaré dans supabase/config.toml avec son objet", () => {
    expect(AUTH_EMAIL_TEMPLATES.map((definition) => definition.id).sort()).toEqual([
      "confirmation",
      "email_change",
      "email_changed",
      "invite",
      "magic_link",
      "password_changed",
      "reauthentication",
      "recovery",
    ]);
    for (const definition of AUTH_EMAIL_TEMPLATES) {
      const kind = definition.notification ? "notification" : "template";
      const start = config.indexOf(`[auth.email.${kind}.${definition.id}]`);
      expect(start, definition.id).toBeGreaterThanOrEqual(0);
      const section = config.slice(start).split(/\n\[/)[0];
      expect(section).toContain(`subject = "${definition.subject}"`);
      // L'outil Supabase lit le chemin d'un avis depuis `supabase/`, celui d'un gabarit depuis la racine.
      const folder = definition.notification ? "./templates" : "./supabase/templates";
      expect(section).toContain(`content_path = "${folder}/${definition.file}"`);
      if (definition.notification) expect(section).toMatch(/^enabled = true$/m);
    }
  });

  it("garde les objets validés par le propriétaire", () => {
    const subjects = Object.fromEntries(
      AUTH_EMAIL_TEMPLATES.map((definition) => [definition.id, definition.subject]),
    );
    expect(subjects.confirmation).toBe("Confirmez votre adresse email pour accéder à Immojudis");
    expect(subjects.recovery).toBe("Réinitialisation de votre mot de passe Immojudis");
    expect(subjects.email_change).toBe("Confirmez votre nouvelle adresse email Immojudis");
  });

  it.each(VARIANTS)(
    "les fichiers (%s) sont ceux que génère src/lib/auth-email-templates.ts",
    (variant) => {
      for (const definition of definitionsWithFile(variant)) {
        expect(
          readFileSync(file(variant, definition.file), "utf8"),
          `${DIRECTORIES[variant]}/${definition.file} : relancer avec UPDATE_AUTH_EMAIL_TEMPLATES=1`,
        ).toBe(buildAuthEmailTemplate(definition, variant));
      }
    },
  );

  describe.each(VARIANTS)("variante %s", (variant) => {
    const templates = AUTH_EMAIL_TEMPLATES.map((definition) => ({
      definition,
      html: buildAuthEmailTemplate(definition, variant),
    }));

    it("suit le modèle unique : doctype, langue, viewport, titre, schéma de couleurs, mode sombre, logo", () => {
      for (const { definition, html } of templates) {
        expect(html, definition.id).toMatch(/^<!doctype html>/);
        expect(html).toContain('<html lang="fr">');
        expect(html).toContain('<meta charset="utf-8">');
        expect(html).toContain('<meta name="viewport"');
        expect(html).toContain('<meta name="color-scheme" content="light dark">');
        expect(html).toContain(`<title>${definition.subject}</title>`);
        expect(html).toContain("@media (prefers-color-scheme: dark)");
        expect(html).toContain("https://immojudis.com/brand/email/immojudis-logo-email-v2.png");
        expect(html).toContain(
          "https://immojudis.com/brand/email/immojudis-logo-email-dark-v2.png",
        );
        expect(html).toContain('alt="Immojudis"');
        expect(html).toContain('<table role="presentation"');
        expect(html).not.toContain("<div");
        expect(html).toContain("border-top:1px solid #d6c9ad"); // filet du pied
        expect(html).toContain("#cf8760"); // filet or de la carte
        expect(html).not.toMatch(/ImmoJudis|IMMOJUDIS/);
      }
    });

    it("n'emploie que les variables Go prévues, bien formées (aucun « {{ » ni « }} » égaré, CSS compris)", () => {
      for (const { definition, html } of templates) {
        const used = html.match(/\{\{[^{}]*\}\}/g) ?? [];
        for (const variable of used) {
          expect(ALLOWED_VARIABLES.has(variable), `${definition.id} : ${variable}`).toBe(true);
        }
        expect(html.replace(/\{\{[^{}]*\}\}/g, "")).not.toMatch(/\{\{|\}\}/);
      }
    });

    it("est en français, sans anglais ni contenu commercial, signé « L’équipe Immojudis »", () => {
      for (const { definition, html } of templates) {
        const text = visibleText(html);
        expect(text, definition.id).not.toMatch(
          /\b(the|your|click|confirm your|reset your|password reset|hello|thanks|please|sign ?up|log ?in|link|account)\b/i,
        );
        expect(text.replace("Il ne contient aucune offre commerciale.", "")).not.toMatch(
          /offre|abonnement|promo|gratuit|tarif|prix|remise|découvrez|nouveauté|newsletter/i,
        );
        expect(text).toContain("Cordialement, L’équipe Immojudis");
        expect(text).toContain(
          "Message de sécurité lié à votre compte Immojudis (immojudis.com). Il ne contient aucune offre commerciale.",
        );
        expect(text).toContain("Immojudis · immojudis.com · contact@immojudis.com");
        // Apostrophes typographiques : aucune apostrophe droite dans le texte visible hors variables.
        expect(text.replace(/\{\{[^{}]*\}\}/g, "")).not.toMatch(/\p{L}'\p{L}/u);
      }
    });

    it("n'a pas de couleur de texte blanche ou noire hors bouton", () => {
      for (const { html } of templates) {
        // Le seul bloc <style> est dans <head> : on ne contrôle que le corps du message.
        expect(html.indexOf("<style")).toBeLessThan(html.indexOf("<body"));
        const body = html.slice(html.indexOf("<body"));
        const withoutButton = body.replace(/<a [^>]*class="ej-btn-a"[^>]*>/g, "");
        const colors = [...withoutButton.matchAll(/[^-]color:\s*(#[0-9a-f]{3,6})/gi)].map((match) =>
          match[1].toLowerCase(),
        );
        for (const color of colors) {
          expect(["#000", "#000000", "#fff", "#ffffff"]).not.toContain(color);
        }
        // Le texte du bouton principal est le seul blanc, et il est sur fond marine.
        expect(body.match(/(?<![-\w])color:#ffffff/g)?.length ?? 0).toBe(
          body.includes('class="ej-btn-a"') ? 1 : 0,
        );
      }
    });
  });

  it("confirmation, mot de passe, changement d'adresse : textes et boutons validés", () => {
    const html = (id: string) =>
      visibleText(
        buildAuthEmailTemplate(
          AUTH_EMAIL_TEMPLATES.find((definition) => definition.id === id)!,
          "token-hash",
        ),
      );
    expect(html("confirmation")).toContain(
      "Vous venez de créer un compte Immojudis avec l’adresse {{ .Email }}. Pour l’activer, confirmez cette adresse. Ce lien est temporaire ; s’il a expiré, demandez-en un nouveau depuis la page de connexion. Si vous n’êtes pas à l’origine de cette inscription, ignorez ce message : aucun compte ne sera activé.",
    );
    expect(html("confirmation")).toContain("Confirmer mon adresse");
    expect(html("recovery")).toContain(
      "Nous avons reçu une demande de réinitialisation du mot de passe du compte Immojudis associé à {{ .Email }}. Ce lien ne peut servir qu’une fois. Si vous n’êtes pas à l’origine de cette demande, ignorez ce message : votre mot de passe actuel reste valable. Ne transmettez ce lien à personne.",
    );
    expect(html("recovery")).toContain("Choisir un nouveau mot de passe");
    expect(html("email_change")).toContain(
      "Vous avez demandé à remplacer l’adresse {{ .Email }} par {{ .NewEmail }} sur votre compte Immojudis. Le changement ne sera effectif qu’après confirmation. Si vous n’êtes pas à l’origine de cette demande, ignorez ce message et changez votre mot de passe.",
    );
    expect(html("email_change")).toContain("Confirmer le changement");
    for (const id of ["confirmation", "recovery", "email_change", "invite", "magic_link"]) {
      expect(html(id)).toContain(
        "Le bouton ne fonctionne pas ? Copiez ce lien dans votre navigateur :",
      );
    }
  });

  it("avis de sécurité : objets et textes validés, aucun bouton ni lien d'action", () => {
    const expected = {
      password_changed: {
        subject: "Votre mot de passe Immojudis a été modifié",
        text: "Le mot de passe du compte Immojudis associé à {{ .Email }} vient d’être modifié. Si c’est vous, vous n’avez rien à faire. Sinon, choisissez tout de suite un nouveau mot de passe depuis la page de connexion, puis écrivez-nous à contact@immojudis.com.",
      },
      email_changed: {
        subject: "L’adresse de votre compte Immojudis a été modifiée",
        text: "Le compte Immojudis associé à {{ .OldEmail }} utilise maintenant l’adresse {{ .Email }}. Si c’est vous, vous n’avez rien à faire. Sinon, écrivez-nous tout de suite à contact@immojudis.com.",
      },
    };
    const notifications = AUTH_EMAIL_TEMPLATES.filter((definition) => definition.notification);
    expect(notifications.map((definition) => definition.id)).toEqual(Object.keys(expected));
    for (const definition of notifications) {
      const { subject, text } = expected[definition.id as keyof typeof expected];
      const html = buildAuthEmailTemplate(definition, "token-hash");
      expect(definition.subject).toBe(subject);
      expect(visibleText(html)).toContain(text);
      // Seuls liens : ceux du cadre commun (logo, site, adresse de contact).
      const hrefs = new Set([...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]));
      expect([...hrefs].sort()).toEqual(["https://immojudis.com", "mailto:contact@immojudis.com"]);
      // `.OldEmail` n'existe que pour l'avis d'adresse modifiée.
      expect(html.includes("{{ .OldEmail }}")).toBe(definition.id === "email_changed");
    }
  });

  it("préheaders validés", () => {
    const preheader = (id: string) =>
      AUTH_EMAIL_TEMPLATES.find((definition) => definition.id === id)!.preheader;
    expect(preheader("confirmation")).toBe("Un clic pour activer votre compte.");
    expect(preheader("recovery")).toBe("Choisissez un nouveau mot de passe.");
    expect(preheader("email_change")).toBe("Votre adresse ne changera qu’après confirmation.");
  });

  describe("liens", () => {
    it("la variante principale renvoie vers /auth/confirmer avec le jeton, le type et l'adresse de retour en dernier", () => {
      expect(authEmailLink("token-hash", "signup")).toBe(
        "https://immojudis.com/auth/confirmer?token_hash={{ .TokenHash }}&type=signup&redirect_to={{ .RedirectTo }}",
      );
      for (const definition of AUTH_EMAIL_TEMPLATES.filter((entry) => entry.button)) {
        const html = buildAuthEmailTemplate(definition, "token-hash");
        const href = `https://immojudis.com/auth/confirmer?token_hash={{ .TokenHash }}&amp;type=${definition.button!.type}&amp;redirect_to={{ .RedirectTo }}`;
        expect(html, definition.id).toContain(`href="${href}"`);
        expect(html).not.toContain("ConfirmationURL");
        expect(html).not.toContain("/auth/v1/verify");
        // Lien de repli affiché en clair : le même, adresse de retour encodée par `urlquery` (dans le
        // texte, `html/template` ne l'encode pas : un « & » coupait le lien copié).
        const visible = href.replace(
          "redirect_to={{ .RedirectTo }}",
          "redirect_to={{ .RedirectTo | urlquery }}",
        );
        expect(html).toContain(`>${visible}</span>`);
        expect(html).not.toContain(`>${href}</span>`);
      }
    });

    it("le lien en clair ne diffère du bouton que par l'encodage de l'adresse de retour", () => {
      expect(authEmailVisibleLink("token-hash", "signup")).toBe(
        "https://immojudis.com/auth/confirmer?token_hash={{ .TokenHash }}&type=signup&redirect_to={{ .RedirectTo | urlquery }}",
      );
      expect(authEmailVisibleLink("confirmation-url", "signup")).toBe("{{ .ConfirmationURL }}");
      // Rendu de Go simulé : `urlquery` (QueryEscape) encode « : / ? = & » comme encodeURIComponent.
      const redirectTo = "https://immojudis.com/sales?department=74&type=maison";
      const url = authEmailVisibleLink("token-hash", "signup")
        .replace("{{ .TokenHash }}", "9f2c3d4e5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f")
        .replace("{{ .RedirectTo | urlquery }}", encodeURIComponent(redirectTo));
      expect(new URL(url).searchParams.get("redirect_to")).toBe(redirectTo);
      expect(parseAuthLink(new URL(url).search)?.redirectTo).toBe(redirectTo);
    });

    it("aucun gabarit n'emploie {{ .SiteURL }} ni ne produit « //auth » (SiteURL porte une barre finale)", () => {
      for (const variant of VARIANTS) {
        for (const definition of definitionsWithFile(variant)) {
          for (const html of [
            buildAuthEmailTemplate(definition, variant),
            readFileSync(file(variant, definition.file), "utf8"),
          ]) {
            expect(html, `${variant}/${definition.id}`).not.toContain("//auth");
            expect(html, `${variant}/${definition.id}`).not.toContain("{{ .SiteURL }}");
            expect(html, `${variant}/${definition.id}`).not.toContain("SiteURL");
          }
        }
      }
    });

    it("la page lit ce que les gabarits écrivent, une fois les variables Go remplacées", () => {
      for (const redirectTo of [
        "https://immojudis.com/bienvenue?retour=%2Fsales%2F12",
        encodeURIComponent("https://immojudis.com/bienvenue?retour=/sales/12&x=1"),
      ]) {
        for (const definition of AUTH_EMAIL_TEMPLATES.filter((entry) => entry.button)) {
          const url = authEmailLink("token-hash", definition.button!.type)
            .replace("{{ .TokenHash }}", "9f2c3d4e5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f")
            .replace("{{ .RedirectTo }}", redirectTo);
          const parsed = parseAuthLink(new URL(url).search);
          expect(parsed?.type, definition.id).toBe(definition.button!.type);
          expect(parsed?.tokenHash).toBe(
            "9f2c3d4e5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f",
          );
          expect(parsed?.redirectTo).toBeTruthy();
        }
      }
    });

    it("la variante de retour arrière n'emploie que {{ .ConfirmationURL }}", () => {
      for (const definition of AUTH_EMAIL_TEMPLATES.filter((entry) => entry.button)) {
        const html = buildAuthEmailTemplate(definition, "confirmation-url");
        expect(html, definition.id).toContain('href="{{ .ConfirmationURL }}"');
        expect(html).not.toContain("token_hash");
        expect(html).not.toContain("/auth/confirmer");
        expect(html).not.toContain("{{ .SiteURL }}");
      }
    });

    it("la réauthentification n'envoie qu'un code, sans lien de vérification", () => {
      const definition = AUTH_EMAIL_TEMPLATES.find((entry) => entry.id === "reauthentication")!;
      for (const variant of VARIANTS) {
        const html = buildAuthEmailTemplate(definition, variant);
        expect(html).toContain("{{ .Token }}");
        expect(html).not.toContain("ConfirmationURL");
        expect(html).not.toContain("token_hash");
        expect(html).not.toContain('class="ej-btn-a"');
      }
    });
  });
});
