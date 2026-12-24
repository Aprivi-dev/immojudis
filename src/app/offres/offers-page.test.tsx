// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LAUNCH_OFFER_VISITOR_TEXT } from "@/lib/launch-offer";
import { PLAN_LIMITS } from "@/lib/plans";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const mocks = vi.hoisted(() => ({
  launch: vi.fn(() => ({ active: false, pending: false })),
  user: vi.fn((): { id: string } | null => null),
  offer: vi.fn(),
  legalReady: vi.fn(),
  billingActionsProps: vi.fn(),
  track: vi.fn(),
}));
vi.mock("@/lib/product-events", () => ({ trackProductEvent: mocks.track }));

vi.mock("@/lib/client-billing", () => ({ fetchBillingOffer: mocks.offer }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: mocks.user(), loading: false }) }));
vi.mock("@/hooks/use-launch-offer", () => ({ useLaunchOffer: () => mocks.launch() }));
vi.mock("@/lib/legal-documents", () => ({
  legalPublisherConfigurationStatus: mocks.legalReady,
}));
vi.mock("@/components/BillingActions", () => ({
  BillingActions: (props: unknown) => {
    mocks.billingActionsProps(props);
    return <button>Démarrer l’essai Analyse</button>;
  },
}));
import type { FeeRegimeKey } from "@/lib/fee-regime-open";
import { offersFixedContent } from "./offers-fixed-content";
import { OffersPage as OffersPageView } from "./offers-page";

/** Comme `page.tsx` : les contenus fixes et les régimes ouverts, calculés par le serveur. */
function OffersPage({
  openFeeRegimes,
  ...props
}: Omit<ComponentProps<typeof OffersPageView>, "content"> & {
  openFeeRegimes?: readonly FeeRegimeKey[];
}) {
  return <OffersPageView {...props} content={offersFixedContent(openFeeRegimes)} />;
}

/** La question de la FAQ dont l'intitulé contient `question`, réponse comprise. */
function faqItem(container: HTMLElement, question: string): HTMLElement {
  const item = Array.from(container.querySelectorAll("details")).find((node) =>
    node.querySelector("summary")?.textContent?.includes(question),
  );
  if (!item) throw new Error(`Question absente de la FAQ : ${question}`);
  return item;
}

/** Le texte de la question de la FAQ dont l'intitulé contient `question`, réponse comprise. */
function faqAnswer(container: HTMLElement, question: string): string {
  return faqItem(container, question).textContent ?? "";
}

beforeEach(() => {
  mocks.launch.mockReturnValue({ active: false, pending: false });
  mocks.user.mockReturnValue(null);
  mocks.legalReady.mockReturnValue({ ready: true, missing: [] });
  mocks.offer.mockResolvedValue({
    configured: true,
    trialAvailable: true,
    label: "59 € TTC / mois",
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("page Offres", () => {
  it("mesure la consultation des offres une fois, sans donnée personnelle", () => {
    render(<OffersPage />);
    expect(mocks.track).toHaveBeenCalledTimes(1);
    expect(mocks.track).toHaveBeenCalledWith("offers_viewed");
  });

  it("présente trois bénéfices concrets, le comparatif, la FAQ et le prix TTC", async () => {
    render(<OffersPage />);
    expect(
      screen.getByRole("heading", { name: "Une enchère plafond ou une offre plafond chiffrée" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "Des alertes sur les nouvelles ventes" }),
    ).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Des comparables de ventes réelles" })).toBeTruthy();

    const table = screen.getByRole("table", { name: /Comparaison des offres/ });
    expect(within(table).getByRole("columnheader", { name: "Découverte" })).toBeTruthy();
    expect(within(table).getByRole("columnheader", { name: "Analyse" })).toBeTruthy();
    expect(
      within(table).getByRole("rowheader", { name: /Enchère plafond ou offre plafond chiffrée/ }),
    ).toBeTruthy();

    expect(screen.getAllByText(/59 € TTC \/ mois/).length).toBeGreaterThan(0);
    await waitFor(() => expect(mocks.offer).toHaveBeenCalled());
  });

  it("indique le chemin de résiliation : Mon compte, bouton « Résilier mon abonnement »", () => {
    const { container } = render(<OffersPage />);
    const answer =
      container.querySelector('section[aria-labelledby="faq"] details')?.textContent ?? "";
    expect(answer).toContain("« Mon compte », le bouton « Résilier mon abonnement »");
    expect(answer).toContain("date de fin d’accès est affichée avant confirmation");
  });

  it("répond aux six questions attendues", () => {
    const { container } = render(<OffersPage />);
    const questions = Array.from(
      container.querySelectorAll('section[aria-labelledby="faq"] details > summary'),
    ).map((node) => node.textContent?.trim());
    expect(questions).toEqual([
      "Comment résilier ?",
      "Y a-t-il un essai gratuit ?",
      "Comment fonctionne le déblocage du compte gratuit ?",
      "Puis-je être remboursé ?",
      "Quelle est la couverture géographique ?",
      "En quoi est-ce différent d’un avocat ?",
    ]);
  });

  it("ne cite ni fournisseur ni « Premium » ni l'historique météo", () => {
    const { container } = render(<OffersPage />);
    expect(container.textContent).not.toMatch(/Stripe|Meteostat|ClimaScore|Premium|météo/i);
  });

  it("promet les statistiques des tribunaux, le rapport PDF et l'export", () => {
    render(<OffersPage />);
    expect(
      screen.getByText(
        "Statistiques des tribunaux : prix d’adjudication, quand l’historique du tribunal est suffisant ; rapport PDF et export des résultats",
      ),
    ).toBeTruthy();
    // Réserve de couverture sous le comparatif : source tierce, période, passé, seuil de ventes.
    const note = screen.getByText(/Les scénarios d’enchères s’appuient sur les adjudications/);
    expect(note.textContent).toMatch(
      /trois dernières années publiées par Licitor \(source tierce, non officielle\)/,
    );
    expect(note.textContent).toMatch(/assez de ventes comparables/);
    expect(note.textContent).toMatch(/ne prédisent pas le prix final/);
    expect(note.textContent).toMatch(/informations et des pièces disponibles/);
  });

  it("annonce le suivi des changements des favoris dans les fonctionnalités d'Analyse", () => {
    render(<OffersPage />);
    expect(
      screen.getByText(
        "Suivi des changements de vos favoris (date, mise à prix, statut, documents), consultable dans Mes ventes",
      ),
    ).toBeTruthy();
  });

  it("n'ajoute jamais d'essai avec carte au paiement : abonnement mensuel, ou tarif prévu", async () => {
    const open = render(<OffersPage />);
    expect(
      await screen.findByText(
        /Abonnement mensuel prélevé automatiquement chaque mois jusqu’à sa résiliation\. Sans engagement/,
      ),
    ).toBeTruthy();
    expect(open.container.textContent).not.toMatch(/avec carte bancaire/);
    cleanup();

    mocks.offer.mockResolvedValue({
      configured: false,
      trialAvailable: false,
      label: "59 € TTC / mois",
    });
    render(<OffersPage />);
    expect(
      await screen.findByText(/Tarif prévu : 59 € TTC \/ mois\. Pas encore souscriptible\./),
    ).toBeTruthy();
    expect(screen.queryByText(/Abonnement mensuel prélevé automatiquement/)).toBeNull();
  });

  it("n'annonce aucun essai tant que l'offre est en chargement ou en erreur", async () => {
    mocks.offer.mockReturnValue(new Promise(() => undefined));
    const { container, unmount } = render(<OffersPage />);
    expect(container.textContent).not.toMatch(/essai de 7 jours|Essai gratuit de 7 jours/);
    expect(container.textContent).not.toMatch(/Ouverture prochaine|ne sont pas ouvertes/);
    expect(container.textContent).not.toMatch(/Tarif prévu|Pas encore souscriptible/);
    expect(container.textContent).toContain(
      "Les conditions de souscription s’affichent une fois l’offre chargée.",
    );
    unmount();

    mocks.offer.mockRejectedValue(new Error("réseau"));
    const failed = render(<OffersPage />);
    await waitFor(() => expect(mocks.offer).toHaveBeenCalled());
    expect(failed.container.textContent).toContain(
      "Les conditions de souscription s’affichent une fois l’offre chargée.",
    );
    expect(failed.container.textContent).not.toMatch(/essai de 7 jours|Essai gratuit de 7 jours/);
    expect(failed.container.textContent).not.toMatch(/Ouverture prochaine|Tarif prévu/);
  });

  it("affiche « Recommandée » seulement quand l'offre est ouverte", async () => {
    render(<OffersPage />);
    expect(screen.queryByText("Recommandée")).toBeNull();
    expect(await screen.findByText("Recommandée")).toBeTruthy();
    cleanup();

    mocks.offer.mockResolvedValue({ configured: false, trialAvailable: true, label: "59 €" });
    render(<OffersPage />);
    await screen.findByText(/Tarif prévu : 59 € TTC \/ mois\. Pas encore souscriptible\./);
    expect(screen.queryByText("Recommandée")).toBeNull();
    cleanup();

    mocks.offer.mockResolvedValue({ configured: true, trialAvailable: true, label: "59 €" });
    mocks.legalReady.mockReturnValue({ ready: false, missing: ["NEXT_PUBLIC_LEGAL_ENTITY_NAME"] });
    render(<OffersPage />);
    await screen.findByText(/Tarif prévu : 59 € TTC \/ mois\. Pas encore souscriptible\./);
    expect(screen.queryByText("Recommandée")).toBeNull();
  });

  it("lit l'offre une seule fois et la partage avec le bouton de paiement", async () => {
    render(<OffersPage />);
    await screen.findByText(
      /Abonnement mensuel prélevé automatiquement chaque mois jusqu’à sa résiliation\. Sans engagement/,
    );
    expect(mocks.offer).toHaveBeenCalledTimes(1);
    const props = mocks.billingActionsProps.mock.calls.at(-1)?.[0] as {
      offerSource: { offer: { status: string }; reload: () => void };
      handleCheckoutReturn: boolean;
    };
    expect(props.offerSource.offer.status).toBe("ready");
    expect(props.handleCheckoutReturn).toBe(true);
  });

  it("relit l'offre quand le bouton « Réessayer » du paiement appelle reload", async () => {
    mocks.offer.mockRejectedValueOnce(new Error("réseau"));
    render(<OffersPage />);
    await waitFor(() => expect(mocks.billingActionsProps).toHaveBeenCalled());
    await waitFor(() =>
      expect(
        (
          mocks.billingActionsProps.mock.calls.at(-1)?.[0] as {
            offerSource: { offer: { status: string } };
          }
        ).offerSource.offer.status,
      ).toBe("error"),
    );
    const props = mocks.billingActionsProps.mock.calls.at(-1)?.[0] as {
      offerSource: { reload: () => void };
    };
    act(() => props.offerSource.reload());
    expect(
      await screen.findByText(
        /Abonnement mensuel prélevé automatiquement chaque mois jusqu’à sa résiliation\. Sans engagement/,
      ),
    ).toBeTruthy();
    expect(mocks.offer).toHaveBeenCalledTimes(2);
  });

  it("annonce le déblocage d'une seule vente, sans quota mensuel", () => {
    expect(PLAN_LIMITS.decouverte.saleUnlocks).toBe(1);
    const { container } = render(<OffersPage />);
    const text = container.textContent ?? "";

    expect(
      screen.getByText(
        /^Le déblocage de la première fiche que vous ouvrez une fois connecté : l’analyse complète de la vente \(l’enchère plafond ou l’offre plafond, l’estimation détaillée et les ventes comparables, la lecture des pièces/,
      ),
    ).toBeTruthy();
    expect(text).toContain(
      "elle comprend le déblocage d’une vente, qui ouvre pour cette vente l’analyse complète de la vente (l’enchère plafond ou l’offre plafond",
    );
    // La fourchette et l'écart chiffré ne sont plus gratuits : la carte Découverte dit ce qui l'est.
    expect(text).toContain(
      "Niveau d’écart avec le marché et aperçu chiffré de l’analyse (nombre de ventes comparables, de points relevés dans les pièces, de passages)",
    );
    expect(text).not.toContain("Fourchette de valeur estimée et écart avec la mise à prix");
    expect(text).not.toMatch(/déblocages par mois|par mois en détail|ventes chiffrées par mois/);
    // Never the names the owner excluded.
    expect(text).not.toMatch(
      /analyses? (complètes? )?gratuites?|essai gratuit des? (déblocages|ventes)/i,
    );
  });

  it("répond à la question sur le déblocage : périmètre, une seule vente, restitution, ce qui reste à Analyse", () => {
    const { container } = render(<OffersPage />);
    const answer = faqAnswer(container, "déblocage du compte gratuit");

    expect(answer).toContain(
      "vous avez l’analyse complète, c’est-à-dire tout ce que l’offre Analyse donne sur une vente",
    );
    expect(answer).toContain(
      "l’enchère plafond ou l’offre plafond, l’estimation détaillée et les ventes comparables, le budget travaux détaillé, la lecture des pièces, l’historique de la vente, les statistiques du tribunal de cette vente, l’urbanisme et le cadastre, les pièces du dossier, le rapport enregistré et le rapport PDF",
    );
    expect(answer).toContain("Votre compte Découverte comprend le déblocage d’une vente");
    expect(answer).toContain("il vous est rendu si la vente est retirée avant d’avoir lieu");
    expect(answer).toContain("Pour ouvrir d’autres ventes, il faut l’offre Analyse.");
    expect(answer).not.toMatch(/1er du mois|heure de Paris|reportés|chaque mois/);
    expect(answer).toContain("tant qu’elle est en ligne");
    expect(answer).toContain("Aucune carte bancaire n’est demandée");
    expect(answer).toContain(
      "L’export CSV, les alertes avancées, le partage d’un rapport par lien et les statistiques des autres tribunaux restent réservés à Analyse.",
    );
    expect(answer).toContain("lorsqu’elle les comporte");
    expect(answer).toContain("dans la limite de 24 mois après le déblocage");
  });

  it("montre dans le comparatif « 1 vente débloquée » plutôt que « Non inclus »", () => {
    render(<OffersPage />);
    const table = screen.getByRole("table", { name: /Comparaison des offres/ });
    const ceiling = within(table).getByRole("rowheader", {
      name: /Enchère plafond ou offre plafond chiffrée/,
    }).parentElement!;
    expect(ceiling.textContent).toContain("1 vente débloquée");
    expect(ceiling.textContent).not.toContain("Non inclus");
    const csv = within(table).getByRole("rowheader", {
      name: /Export CSV des résultats de recherche/,
    }).parentElement!;
    expect(csv.textContent).toContain("Non inclus");
  });

  it("ne promet le plafond « pour toutes les ventes » que pour celles dont un régime de frais est ouvert", () => {
    const { container } = render(<OffersPage />);
    const text = container.textContent ?? "";
    expect(text).toContain(
      "Enchère plafond (ventes au tribunal et ventes notariales à la bougie) ou offre plafond (ventes notariales interactives) chiffrée : travaux, libération, portage et tous les frais",
    );
    expect(text).not.toContain("plafond chiffrée pour toutes les ventes :");
    expect(text).toContain(`${PLAN_LIMITS.decouverte.favoriteSales} favoris`);
    expect(text).not.toContain("trois favoris");
  });

  it("suit l'interrupteur par régime : seul le tribunal ouvert, la page ne parle que d'enchère plafond", () => {
    const { container } = render(<OffersPage openFeeRegimes={["tribunal"]} />);
    const text = container.textContent ?? "";
    expect(screen.getByRole("heading", { name: "Une enchère plafond chiffrée" })).toBeTruthy();
    expect(text).toContain("l’enchère plafond, l’estimation détaillée et les ventes comparables");
    expect(text).toContain("Enchère plafond (ventes au tribunal) chiffrée");
    expect(text).not.toContain("offre plafond");
    expect(text).not.toContain("ventes notariales");
  });

  it("n'ouvre à l'offre plafond que le régime interactif quand la bougie est fermée", () => {
    const { container } = render(<OffersPage openFeeRegimes={["tribunal", "notary_online"]} />);
    const text = container.textContent ?? "";
    expect(text).toContain(
      "l’enchère plafond ou l’offre plafond, l’estimation détaillée et les ventes comparables",
    );
    expect(text).toContain("ventes notariales interactives");
    expect(text).not.toContain("ventes notariales à la bougie");
  });

  it("offre fermée : le tarif prévu est annoncé sans promettre un prix à payer", async () => {
    mocks.offer.mockResolvedValue({ configured: false, trialAvailable: true, label: "59 €" });
    const { container } = render(<OffersPage />);
    await screen.findByText(/Tarif prévu : 59 € TTC \/ mois\. Pas encore souscriptible\./);
    expect(container.textContent).toContain("Analyse : tarif prévu 59 € TTC / mois, pas encore");
    expect(container.textContent).not.toContain("Analyse est un abonnement");
    expect(screen.queryByTestId("launch-offer-banner")).toBeNull();
  });

  it("ne promet les pièces et l'historique que « quand ils existent »", () => {
    const { container } = render(<OffersPage />);
    const text = container.textContent ?? "";
    expect(text).toContain("Pièces du dossier et leur lecture, pour les ventes qui en comportent");
    expect(text).toContain("Historique de la vente, quand il existe");
    expect(text).not.toContain("Pièces du dossier et leur lecture pour toutes les ventes");
    expect(text).not.toContain("Historique de la vente pour toutes les ventes");
  });

  it("souscription fermée : « Tarif prévu » sous le prix, résilier et rembourser au futur", async () => {
    mocks.offer.mockResolvedValue({ configured: false, trialAvailable: true, label: "59 €" });
    const { container } = render(<OffersPage />);
    expect((await screen.findByTestId("price-note")).textContent).toBe(
      "Tarif prévu, pas encore souscriptible",
    );
    expect(faqAnswer(container, "Comment résilier ?")).toContain(
      "Quand l’abonnement sera ouvert, ",
    );
    expect(faqAnswer(container, "Puis-je être remboursé ?")).toContain(
      "Quand l’abonnement sera ouvert, ",
    );
  });

  it("la résiliation prend effet à la fin de la période mensuelle en cours", async () => {
    const { container } = render(<OffersPage />);
    expect(
      await screen.findByText(
        /Sans engagement : résiliez quand vous voulez, même dès le premier jour ; vous gardez l’accès jusqu’à la fin de la période mensuelle en cours\./,
      ),
    ).toBeTruthy();
    const answer = faqAnswer(container, "Comment résilier ?");
    expect(answer).toContain(
      "vous pouvez résilier dès le premier jour et garder l’accès jusqu’à la fin de la période mensuelle en cours. Depuis la page « Mon compte »",
    );
    expect(answer).toContain(
      "La résiliation prend effet à la fin de la période mensuelle en cours. Le bouton « Gérer mon abonnement »",
    );
    expect(container.textContent).not.toMatch(/mois payé|période payée/);
  });

  it("« Puis-je être remboursé ? » dit comment exercer la rétractation, avec un lien vers la page", () => {
    const { container } = render(<OffersPage />);
    expect(faqAnswer(container, "Puis-je être remboursé ?")).toContain(
      "Vous disposez d’un délai de rétractation de 14 jours. Pour l’exercer, utilisez le lien « Renoncer au contrat ici », en bas de chaque page. Si vous demandez l’exécution immédiate du service",
    );
    const link = within(faqItem(container, "Puis-je être remboursé ?")).getByRole("link", {
      name: "Renoncer au contrat ici",
    });
    expect(link.getAttribute("href")).toBe("/renoncer-au-contrat");
  });

  it("achat à l'unité ouvert : la réponse renvoie aussi à l'article 6 pour l'achat", async () => {
    mocks.offer.mockResolvedValue({
      configured: true,
      trialAvailable: true,
      label: "59 € TTC / mois",
      saleUnlock: { open: true, label: "19 € TTC", amountCents: 1900 },
    });
    const { container } = render(<OffersPage />);
    await screen.findByTestId("offers-sale-purchase-line");
    expect(faqAnswer(container, "Puis-je être remboursé ?")).toContain(
      "Vous disposez d’un délai de rétractation de 14 jours. Pour l’exercer, utilisez le lien « Renoncer au contrat ici », en bas de chaque page. Pour un achat à l’unité, l’article 6 des conditions générales précise quand ce droit ne s’applique plus. Si vous demandez l’exécution immédiate du service",
    );
  });

  it("souscription ouverte : ni note de tarif prévu ni préfixe dans la FAQ", async () => {
    const { container } = render(<OffersPage />);
    await screen.findByText(
      /Abonnement mensuel prélevé automatiquement chaque mois jusqu’à sa résiliation\. Sans engagement/,
    );
    expect(screen.queryByTestId("price-note")).toBeNull();
    expect(container.textContent).not.toContain("Quand l’abonnement sera ouvert");
  });

  it("essai gratuit : le tarif prévu reste sous le prix, la FAQ explique l'essai et ses règles", async () => {
    mocks.launch.mockReturnValue({ active: true, pending: false });
    mocks.offer.mockResolvedValue({ configured: false, trialAvailable: false, label: "59 €" });
    const { container } = render(<OffersPage />);
    expect((await screen.findByTestId("price-note")).textContent).toBe(
      "Tarif prévu, pas encore souscriptible",
    );
    const unlocks = faqAnswer(container, "déblocage du compte gratuit");
    expect(unlocks).toContain("qui suivent la confirmation de l’adresse email");
    expect(unlocks).toContain("sont aussi ouverts au compte gratuit");
    expect(unlocks).toContain("redeviennent réservés à Analyse ensuite");
    const trial = faqAnswer(container, "Y a-t-il un essai gratuit ?");
    expect(trial).toContain("Oui. Une fois votre adresse email confirmée");
    expect(trial).toContain("n’est proposé qu’une fois par personne");
    expect(trial).toContain("en cas d’abus ou d’impératif technique ou juridique");
    expect(trial).toContain("restent conservées tant que votre compte existe");
    expect(trial).toContain("l’abonnement n’est pas encore ouvert (tarif prévu : 59 € TTC / mois)");
    expect(container.textContent).not.toContain("prendront fin au plus tard au lancement officiel");
    expect(container.textContent).not.toContain("Qu’est-ce que l’offre de lancement ?");
  });

  it("réserve la hauteur du bandeau tant que l'état est inconnu, sans le rendre", () => {
    mocks.launch.mockReturnValue({ active: false, pending: true });
    render(<OffersPage />);
    const placeholder = screen.getByTestId("launch-offer-banner-placeholder");
    expect(placeholder.className).toContain("min-h-");
    expect(placeholder.getAttribute("aria-hidden")).toBe("true");
    expect(placeholder.textContent).toBe("");
    expect(screen.queryByTestId("launch-offer-banner")).toBeNull();
    cleanup();

    mocks.launch.mockReturnValue({ active: false, pending: false });
    render(<OffersPage />);
    expect(screen.queryByTestId("launch-offer-banner-placeholder")).toBeNull();
  });

  it("comparatif : une liste d'une ligne par fonctionnalité sous 640 px, le tableau au-dessus", () => {
    render(<OffersPage />);
    const list = screen.getByRole("list", { name: /en liste/ });
    expect(list.className).toContain("sm:hidden");
    const item = within(list)
      .getAllByRole("listitem")
      .find((node) => node.textContent?.includes("Export CSV des résultats de recherche"))!;
    expect(item.textContent).toContain("Découverte : Non inclus");
    expect(item.textContent).toContain("Analyse : Inclus");
    const table = screen.getByRole("table", { name: /Comparaison des offres/ });
    expect(table.parentElement?.className).toContain("hidden");
    expect(table.parentElement?.className).toContain("sm:block");
  });

  it("essai gratuit : l'invitation passe avant les offres pour un visiteur, sans bouton de paiement", async () => {
    mocks.launch.mockReturnValue({ active: true, pending: false });
    render(<OffersPage />);

    const banner = screen.getByTestId("launch-offer-banner");
    // Le texte complet des conditions reste dans la page (masqué tant qu'on ne l'ouvre pas).
    expect(banner.textContent).toContain(LAUNCH_OFFER_VISITOR_TEXT);
    // Le titre passe d'abord : le bandeau le suit.
    expect(
      screen.getByRole("heading", { level: 1 }).compareDocumentPosition(banner) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen.getAllByRole("link", { name: /Créer mon compte gratuit/ }).length,
    ).toBeGreaterThan(0);

    // Aucun parcours d'achat sans compte : la carte Analyse ne monte pas le bouton de paiement.
    expect(mocks.billingActionsProps).not.toHaveBeenCalled();
    const panel = screen.getByTestId("launch-offer-panel");
    expect(panel.textContent).toContain(
      "Offerte pendant 7 jours à l’inscription, sans carte bancaire.",
    );
    expect(
      await within(panel).findByText(/Abonnement mensuel prélevé automatiquement/),
    ).toBeTruthy();
    expect(within(panel).getByRole("link", { name: "Commencer l’essai gratuit" })).toBeTruthy();
  });

  it("essai gratuit : le bandeau tient en deux lignes et ouvre le texte complet à un tap", () => {
    mocks.launch.mockReturnValue({ active: true, pending: false });
    render(<OffersPage />);

    const banner = screen.getByTestId("launch-offer-banner");
    const conditions = screen.getByTestId("launch-offer-conditions");
    expect(banner.textContent).toContain("Essai gratuit de 7 jours, sans carte bancaire.");
    expect(conditions.hidden).toBe(true);

    const toggle = within(banner).getByRole("button", { name: "Voir les conditions" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(conditions.hidden).toBe(false);
    expect(conditions.textContent).toBe(LAUNCH_OFFER_VISITOR_TEXT);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.textContent).toBe("Masquer les conditions");
  });

  it("un seul bouton primaire dans l'en-tête : l'essai pour un visiteur quand il est proposé", () => {
    const primaryOf = (container: HTMLElement) =>
      Array.from(container.querySelector("section")!.querySelectorAll("a, button")).filter((node) =>
        node.className.includes("bg-ink-black text-white hover:bg-brand-navy"),
      );
    mocks.launch.mockReturnValue({ active: true, pending: false });
    const trial = render(<OffersPage />);
    const [primary, ...others] = primaryOf(trial.container);
    expect(others).toEqual([]);
    expect(primary.textContent).toBe("Commencer l’essai gratuit de 7 jours");
    expect(primary.getAttribute("href")).toBe(
      "/login?mode=investor&redirect=%2Fsales&reason=offre",
    );
    // L'analyse exemple reste proposée, en bouton secondaire.
    const header = trial.container.querySelector("section")!;
    const example = within(header).getByRole("link", { name: "Voir une analyse exemple" });
    expect(example.getAttribute("href")).toBe("/annonce-exemple");
    expect(example.className).not.toContain("bg-gold text-brand-navy");
    cleanup();

    // Sans essai, ou pour un compte connecté : les boutons d'origine.
    for (const state of [
      { launch: { active: false, pending: false }, user: null },
      { launch: { active: false, pending: true }, user: null },
      { launch: { active: true, pending: false }, user: { id: "user-1" } },
    ]) {
      mocks.launch.mockReturnValue(state.launch);
      mocks.user.mockReturnValue(state.user);
      const { container } = render(<OffersPage />);
      expect(primaryOf(container).map((node) => node.textContent)).toEqual([
        "Voir une analyse exemple",
      ]);
      expect(container.textContent).not.toContain("Commencer l’essai gratuit de 7 jours");
      cleanup();
    }
  });

  it("inscrit depuis /offres avec le motif « offre »", () => {
    mocks.launch.mockReturnValue({ active: true, pending: false });
    render(<OffersPage />);
    const signup = "/login?mode=investor&redirect=%2Fsales&reason=offre";
    const discovery = screen.getByRole("article", { name: "Découverte" });
    expect(
      within(discovery)
        .getByRole("link", { name: "Créer mon compte gratuit" })
        .getAttribute("href"),
    ).toBe(signup);
    expect(
      within(screen.getByTestId("launch-offer-panel"))
        .getByRole("link", { name: "Commencer l’essai gratuit" })
        .getAttribute("href"),
    ).toBe(signup);
  });

  it("dit ce que chaque offre chiffre : une vente, ou toutes", () => {
    render(<OffersPage />);
    expect(
      screen.getByRole("heading", {
        level: 2,
        name: "Une vente chiffrée avec le compte gratuit, toutes avec Analyse.",
      }),
    ).toBeTruthy();
    expect(screen.queryByText("Deux offres, un prix clair")).toBeNull();
    expect(screen.getByRole("article", { name: "Découverte" }).textContent).toContain(
      "Pour repérer les ventes et chiffrer celle qui vous intéresse le plus.",
    );
    expect(screen.getByRole("article", { name: "Analyse" }).textContent).toContain(
      "Le plafond des ventes au tribunal ou chez le notaire, avant de choisir celles qui méritent une visite.",
    );
    // Sous les deux cartes, la phrase pour qui étudie beaucoup de ventes.
    expect(screen.getByTestId("offers-heavy-use-note").textContent).toBe(
      "Vous étudiez plusieurs ventes, ou vous suivez plusieurs secteurs ? C’est l’usage pour lequel l’offre Analyse est faite : toutes les ventes ouvertes, jusqu’à 25 alertes, export CSV.",
    );
    expect(PLAN_LIMITS.analyse.saleUnlocks).toBeNull();
  });

  it("décrit l'offre Analyse par les seules ventes au tribunal quand le notarial est fermé", () => {
    render(<OffersPage openFeeRegimes={["tribunal"]} />);
    expect(screen.getByRole("article", { name: "Analyse" }).textContent).toContain(
      "Le plafond des ventes au tribunal, avant de choisir celles qui méritent une visite.",
    );
  });

  it("comparatif : les différences en tête, ce qui est commun replié sous « Inclus dans les deux offres »", () => {
    const { container } = render(<OffersPage />);
    const table = screen.getByRole("table", { name: /Comparaison des offres/ });
    const rowHeaders = within(table)
      .getAllByRole("rowheader")
      .map((node) => node.textContent ?? "");
    expect(rowHeaders[0]).toMatch(/^Déblocage d’une vente/);
    expect(rowHeaders[1]).toMatch(/^Enchère plafond ou offre plafond chiffrée/);
    expect(rowHeaders.some((text) => text.startsWith("Catalogue, filtres"))).toBe(false);

    const shared = screen.getByTestId("offer-comparison-shared");
    expect(shared.tagName).toBe("DETAILS");
    expect((shared as HTMLDetailsElement).open).toBe(false);
    expect(shared.querySelector("summary")?.textContent).toBe("Inclus dans les deux offres");
    expect(shared.textContent).toContain("Catalogue, filtres et fiches des ventes");
    expect(shared.textContent).toContain("Annuaire des avocats par barreau");
    // Le groupe commun suit le comparatif, avant la FAQ.
    expect(container.querySelector('section[aria-labelledby="comparatif"]')?.contains(shared)).toBe(
      true,
    );
  });

  it("dit le prix dans l'en-tête, avec le tarif prévu tant que rien ne se souscrit", async () => {
    mocks.offer.mockResolvedValue({ configured: false, trialAvailable: true, label: "59 €" });
    render(<OffersPage initialSubscriptionOpen={false} />);
    const line = screen.getByTestId("offers-price-line");
    expect(line.textContent).toBe(
      "Découverte gratuite · Analyse 59 € TTC / mois, pas encore souscriptible",
    );
    expect(screen.getByRole("heading", { level: 1 }).parentElement?.contains(line)).toBe(true);
  });

  it("le bandeau et son emplacement réservé ont la même hauteur minimale", () => {
    mocks.launch.mockReturnValue({ active: false, pending: true });
    render(<OffersPage />);
    const reserved = screen.getByTestId("launch-offer-banner-placeholder").className;
    cleanup();
    mocks.launch.mockReturnValue({ active: true, pending: false });
    render(<OffersPage />);
    const banner = screen.getByTestId("launch-offer-banner").className;
    const heights = (classes: string) =>
      classes.split(" ").filter((name) => name.includes("min-h-"));
    expect(heights(reserved)).toEqual(heights(banner));
    expect(heights(banner).length).toBeGreaterThan(0);
  });

  it("essai gratuit : un compte connecté n'a pas l'invitation, mais son parcours d'abonnement", () => {
    mocks.launch.mockReturnValue({ active: true, pending: false });
    mocks.user.mockReturnValue({ id: "user-1" });
    render(<OffersPage />);
    expect(screen.queryByTestId("launch-offer-banner")).toBeNull();
    expect(screen.queryByTestId("launch-offer-panel")).toBeNull();
    expect(mocks.billingActionsProps).toHaveBeenCalled();
  });

  it("n'affiche ni l'offre de lancement ni le bouton de paiement tant que l'état est inconnu", () => {
    mocks.launch.mockReturnValue({ active: false, pending: true });
    render(<OffersPage />);
    expect(screen.queryByTestId("launch-offer-banner")).toBeNull();
    expect(mocks.billingActionsProps).not.toHaveBeenCalled();
    expect(screen.getByRole("status", { name: "Chargement de l’offre" })).toBeTruthy();
  });

  it("définit l'enchère plafond là où elle est présentée, vers le lexique du guide", async () => {
    render(<OffersPage />);

    // Une bulle près du titre du bénéfice, une dans le comparatif.
    const hints = screen.getAllByRole("button", { name: "Définition : enchère plafond" });
    expect(hints).toHaveLength(2);
    // Le titre garde son nom accessible : la bulle est à côté, pas dedans.
    expect(
      screen.getByRole("heading", { name: "Une enchère plafond ou une offre plafond chiffrée" }),
    ).toBeTruthy();

    fireEvent.click(hints[0]);
    expect((await screen.findByRole("link", { name: "En savoir plus" })).getAttribute("href")).toBe(
      "/ventes-immobilieres-judiciaires#lexique-enchere-plafond",
    );
  });

  it("explique la formule de l'enchère plafond aux lecteurs d'écran", () => {
    render(<OffersPage />);
    expect(
      screen.getByText(
        "Enchère plafond = valeur estimée moins marge de sécurité moins frais et travaux.",
      ),
    ).toBeTruthy();
  });

  it("coupe les libellés du schéma de la formule plutôt que de déborder à 320 px", () => {
    render(<OffersPage />);
    const label = screen
      .getAllByText("Enchère plafond (simulation)")
      .find((element) => element.closest("[aria-hidden]"));
    expect(label?.className).toContain("break-words");
  });

  it("rendu serveur : ne dit pas « Analyse est un abonnement » tant que l'état de l'offre n'est pas lu", () => {
    // Pas d'effet côté serveur : l'état de l'offre de lancement et de la souscription est inconnu.
    mocks.launch.mockReturnValue({ active: false, pending: true });
    const html = renderToStaticMarkup(<OffersPage />);
    expect(html).not.toMatch(/Analyse est un abonnement/);
    expect(html).not.toMatch(/résiliable à tout moment/);
    expect(html).toContain("Les conditions de souscription s’affichent une fois l’offre chargée.");
    expect(html).not.toContain("launch-offer-free-note");
  });

  it("annonce « Analyse est un abonnement » seulement quand la souscription est lue ouverte", async () => {
    render(<OffersPage />);
    expect(screen.queryByText(/Analyse est un abonnement/)).toBeNull();
    expect(
      await screen.findByText(
        /Analyse est un abonnement à 59 € TTC \/ mois, prélevé automatiquement chaque mois/,
      ),
    ).toBeTruthy();
  });

  it("essai gratuit : le prix reste dit, et la carte Découverte et le comparatif disent quand ses limites s'appliquent", async () => {
    mocks.launch.mockReturnValue({ active: true, pending: false });
    mocks.offer.mockResolvedValue({ configured: false, trialAvailable: false, label: "59 €" });
    const { container } = render(<OffersPage />);
    await screen.findByTestId("price-note");
    expect(container.textContent).not.toMatch(/Analyse est un abonnement/);
    expect(container.textContent).toContain(
      "Analyse : tarif prévu 59 € TTC / mois, pas encore souscriptible. Elle est offerte pendant 7 jours à l’inscription, sans carte bancaire.",
    );
    const discovery = screen.getByTestId("launch-offer-free-note");
    const comparison = screen.getByTestId("launch-offer-comparison-note");
    for (const note of [discovery, comparison]) {
      expect(note.textContent).toContain("qui suivent la confirmation de son adresse email");
      expect(note.textContent).toContain("bénéficie de l’offre Analyse (un essai par personne)");
      expect(note.textContent).toContain("s’appliquent ensuite");
    }
    // La carte Découverte contient sa mention, le comparatif la sienne.
    expect(discovery.closest("article")?.textContent).toContain("Découverte");
    expect(comparison.nextElementSibling?.tagName).toBe("UL");
  });

  it("hors offre de lancement, aucune mention de l'offre de lancement dans la carte ni le comparatif", async () => {
    render(<OffersPage />);
    await screen.findByText(
      /Abonnement mensuel prélevé automatiquement chaque mois jusqu’à sa résiliation\. Sans engagement/,
    );
    expect(screen.queryByTestId("launch-offer-free-note")).toBeNull();
    expect(screen.queryByTestId("launch-offer-comparison-note")).toBeNull();
  });

  it("ne liste plus les « scénarios » parmi les bénéfices de l'offre Analyse", () => {
    render(<OffersPage />);
    const analysis = screen.getByRole("article", { name: "Analyse" });
    expect(analysis.textContent).not.toMatch(/scénarios/i);
    expect(analysis.textContent).toContain("Statistiques des tribunaux : prix d’adjudication");
  });
});

describe("page Offres : achat d'une vente à l'unité", () => {
  const plain = (text: string | null | undefined) => (text ?? "").replace(/[\u00a0\u202f]/g, " ");

  it("achat fermé : la page actuelle, sans ligne ni phrase ni ligne du comparatif", async () => {
    mocks.offer.mockResolvedValue({
      configured: true,
      trialAvailable: true,
      label: "59 € TTC / mois",
      saleUnlock: { open: false, label: "19 € TTC", amountCents: 1900 },
    });
    const { container } = render(<OffersPage />);
    await screen.findByText("Recommandée");
    expect(screen.queryByTestId("offers-sale-purchase-line")).toBeNull();
    expect(screen.queryByTestId("offers-sale-purchase-note")).toBeNull();
    expect(container.textContent).not.toMatch(/à l’unité|19 €/);
    expect(container.textContent).toContain(
      "Pour ouvrir d’autres ventes, il faut l’offre Analyse.",
    );
  });

  it("propose en haut un lien vers le titre des prix, qui peut recevoir le focus", () => {
    render(<OffersPage />);
    const link = screen.getByRole("link", { name: "Voir les prix" });
    const target = document.querySelector(link.getAttribute("href")!);
    expect(target?.tagName).toBe("H2");
    expect(target?.getAttribute("tabindex")).toBe("-1");
  });

  it("achat ouvert : la ligne sous Découverte, la phrase sous les cartes et la ligne du comparatif", async () => {
    mocks.offer.mockResolvedValue({
      configured: true,
      trialAvailable: true,
      label: "59 € TTC / mois",
      saleUnlock: { open: true, label: "19 € TTC", amountCents: 1900 },
    });
    render(<OffersPage />);
    const line = await screen.findByTestId("offers-sale-purchase-line");
    expect(line.textContent).toBe("Vente supplémentaire à l’unité : 19 € TTC");
    expect(line.closest("article")?.getAttribute("aria-labelledby")).toBe("offre-Découverte");
    expect(screen.getByTestId("offers-sale-purchase-note").textContent).toBe(
      "Vous n’avez besoin que d’une vente de plus ? Elle s’achète à l’unité. À partir de quatre ventes achetées à l’unité dans le même mois, l’abonnement revient moins cher.",
    );
    const table = screen.getByRole("table", {
      name: "Comparaison des offres Découverte et Analyse",
    });
    const row = within(table).getByRole("rowheader", { name: /Vente supplémentaire à l’unité/ });
    expect(plain(row.closest("tr")?.textContent)).toContain("19 € TTC");
  });

  it("achat ouvert : la FAQ du déblocage propose la vente à l'unité ou l'offre Analyse", async () => {
    mocks.offer.mockResolvedValue({
      configured: true,
      trialAvailable: true,
      label: "59 € TTC / mois",
      saleUnlock: { open: true, label: "19 € TTC", amountCents: 1900 },
    });
    const { container } = render(<OffersPage />);
    await screen.findByTestId("offers-sale-purchase-line");
    const answer = faqAnswer(container, "déblocage du compte gratuit");
    expect(answer).toContain(
      "mois après le déblocage. Pour ouvrir d’autres ventes, vous pouvez les débloquer à l’unité (19 € TTC la vente) ou prendre l’offre Analyse. Aucune carte bancaire",
    );
    expect(answer).not.toContain("il faut l’offre Analyse");
  });

  it("le prix suit l'offre lue, et le seuil de la comparaison suit l'arithmétique des prix", async () => {
    mocks.offer.mockResolvedValue({
      configured: true,
      trialAvailable: true,
      label: "59 € TTC / mois",
      saleUnlock: { open: true, label: "12 € TTC", amountCents: 1200 },
    });
    render(<OffersPage />);
    expect((await screen.findByTestId("offers-sale-purchase-line")).textContent).toBe(
      "Vente supplémentaire à l’unité : 12 € TTC",
    );
    // 4 × 12 € = 48 € ≤ 59 € < 5 × 12 € = 60 €.
    expect(screen.getByTestId("offers-sale-purchase-note").textContent).toBe(
      "Vous n’avez besoin que d’une vente de plus ? Elle s’achète à l’unité. À partir de cinq ventes achetées à l’unité dans le même mois, l’abonnement revient moins cher.",
    );
  });

  it("achat ouvert mais éditeur non identifié : rien n'est proposé", async () => {
    mocks.legalReady.mockReturnValue({ ready: false, missing: ["NEXT_PUBLIC_LEGAL_ENTITY_NAME"] });
    mocks.offer.mockResolvedValue({
      configured: true,
      trialAvailable: true,
      label: "59 € TTC / mois",
      saleUnlock: { open: true, label: "19 € TTC", amountCents: 1900 },
    });
    render(<OffersPage />);
    await screen.findByText(/Tarif prévu : 59 € TTC \/ mois\. Pas encore souscriptible\./);
    expect(screen.queryByTestId("offers-sale-purchase-line")).toBeNull();
  });
});
