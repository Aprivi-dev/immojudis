// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import { emptyFavoriteDossier } from "@/lib/favorite-dossier-shared";
import { listingSaleStatus } from "@/lib/listing-evidence";
import type { AuctionSale } from "@/lib/types";
import type { SalePlausibilityInput } from "@/lib/sale-plausibility";
import { FIRST_OPENED_SALE_TEXT } from "@/lib/sale-unlock-visitor-texts";
import type { ValuePreview } from "@/lib/value-preview";
import { MarketReference, marketReferenceScale } from "./MarketReference";
import { PriceSummaryCard } from "./PriceSummaryCard";
import {
  SalePreparationSteps,
  nextPreparationStep,
  preparationState,
  preparationSteps,
  type PreparationProgress,
  type PreparationState,
} from "./SalePreparationSteps";
import overviewStyles from "./SaleOverview.module.css";
import { sectionForAnchor } from "./sale-detail-anchors";

afterEach(() => {
  cleanup();
});

/** L'invitation d'un visiteur : aucun geste après l'inscription (`VisitorSignupInvite`). */
const SIGNUP_INVITE = `Créez un compte gratuit : il débloque ${FIRST_OPENED_SALE_TEXT}`;

const preview = (values: Partial<ValuePreview> = {}): ValuePreview => ({
  available: true,
  lowEur: 215_000,
  highEur: 247_000,
  discountPct: 59,
  discountNotSignificant: false,
  startingPricePerM2: null,
  reliability: "forte",
  gapWithheld: null,
  ...values,
});

/** Les champs de la vente lus par le contrôle de vraisemblance, tous vides. */
const NO_SURFACE_SALE: SalePlausibilityInput = {
  title: null,
  property_type: null,
  rooms_count: null,
  app_surface_m2: null,
  habitable_surface_m2: null,
  carrez_surface_m2: null,
  land_surface_m2: null,
  app_surface_kind: null,
  surface_scope: null,
};

describe("MarketReference", () => {
  it("places the starting price on a scale that starts at zero", () => {
    const scale = marketReferenceScale(95_000, 215_000, 247_000);
    expect(scale.start).toBeLessThan(scale.low);
    expect(scale.low).toBeLessThan(scale.high);
    expect(scale.high).toBeLessThan(100);
    // 95 000 sur une échelle de 0 à 247 000 × 1,08 : environ 36 %, pas tout à gauche.
    expect(scale.start).toBeCloseTo(35.6, 0);
  });

  it("draws the scale for a vacant property with a meaningful gap", () => {
    render(<MarketReference startingPrice={95_000} preview={preview()} />);

    expect(
      screen.getByRole("img", { name: /Mise à prix de 95.000\s€ ; valeur estimée du bien entre/ }),
    ).toBeTruthy();
    expect(screen.getByText(/La mise à prix n’est pas le prix d’achat probable/)).toBeTruthy();
  });

  it("présente la valeur comme une fourchette indicative, sans couverture annoncée (n° 21)", () => {
    const { container } = render(<MarketReference startingPrice={95_000} preview={preview()} />);

    expect(container.textContent).toContain("Fourchette indicative de la valeur du bien");
    expect(container.textContent).not.toMatch(/80\s?%/);
    // Écart montrable : le libellé et le gras des montants ne changent pas.
    expect(container.querySelector("strong")?.textContent).toMatch(/215.000\s€ – 247.000\s€/);
    expect(container.textContent).not.toContain("sous réserve");
  });

  it("never compares an occupied property with the sales of vacant ones", () => {
    render(
      <MarketReference
        startingPrice={95_000}
        preview={preview({ discountPct: null, gapWithheld: "occupied" })}
      />,
    );

    expect(screen.queryByRole("img")).toBeNull();
    expect(
      screen.getByText(/Bien occupé : l’écart avec la valeur estimée n’est pas indiqué/),
    ).toBeTruthy();
    expect(screen.getByText(/215.000\s€ – 247.000\s€/)).toBeTruthy();
  });

  it("drops the scale for an implausible gap", () => {
    const { container } = render(
      <MarketReference
        startingPrice={20_000}
        preview={preview({ discountPct: null, discountNotSignificant: true })}
      />,
    );
    expect(screen.queryByRole("img")).toBeNull();
    // N25 : l'ancienne mention « Écart non significatif » cède la place au contrôle de vraisemblance.
    // Écart inhabituel : la fourchette est dite sous réserve des points de la notice, sans gras.
    expect(
      screen
        .getByText(/^Fourchette indicative, sous réserve des points ci-dessous : /)
        .textContent?.replace(/\s/g, " "),
    ).toBe("Fourchette indicative, sous réserve des points ci-dessous : 215 000 € – 247 000 €");
    expect(container.querySelector("strong")).toBeNull();
    expect(container.textContent).not.toContain("Fourchette indicative de la valeur du bien");
    const block = screen.getByTestId("market-gap-plausibility");
    // Sans incohérence relevée : la première et la dernière phrase seules, sans liste.
    expect(Array.from(block.querySelectorAll("p"), (line) => line.textContent)).toEqual([
      "Écart inhabituel entre la mise à prix et la valeur estimée : l’une ou l’autre peut reposer sur une donnée mal lue dans l’annonce (surface, lot ou type de bien).",
      "Vérifiez ces données dans les pièces de la vente.",
    ]);
    expect(within(block).queryByRole("list")).toBeNull();
    expect(screen.queryByText(/non significatif|Cause la plus fréquente/)).toBeNull();
    // Sans prix au m² (surface présumée ou inconnue) : aucune ligne de prix au m².
    expect(container.textContent).not.toContain("€/m²");
  });

  it.each([
    [
      "un local commercial",
      { title: "Local commercial", property_type: "commercial", app_surface_m2: 120 },
    ],
    ["un immeuble", { title: "Immeuble", property_type: "building", app_surface_m2: 300 }],
    [
      "un terrain",
      { title: "Terrain", property_type: "land", land_surface_m2: 2_000, app_surface_kind: "land" },
    ],
  ] as const)(
    "lists the starting price per m² for %s, even without any finding",
    (_label, fields) => {
      render(
        <MarketReference
          startingPrice={20_000}
          preview={preview({
            discountPct: null,
            discountNotSignificant: true,
            startingPricePerM2: 1_667,
          })}
          sale={{ ...NO_SURFACE_SALE, ...fields }}
        />,
      );
      const block = screen.getByTestId("market-gap-plausibility");
      const list = within(block).getByRole("list", {
        name: /^Incohérences relevées automatiquement/,
      });
      expect(
        within(list)
          .getAllByRole("listitem")
          .map((item) => item.textContent?.replace(/\s/g, " ")),
      ).toEqual(["mise à prix de 1 667 €/m², rapportée à la surface enregistrée sur la fiche"]);
      expect(list.getAttribute("aria-labelledby")).toBe(list.previousElementSibling?.id);
      expect(block.textContent).not.toMatch(/non significatif|\d+ %/);
    },
  );

  it("lists what to check in this sale for an implausible gap, without any percentage", () => {
    const { container } = render(
      <MarketReference
        startingPrice={20_000}
        preview={preview({
          discountPct: null,
          discountNotSignificant: true,
          startingPricePerM2: 14_286,
        })}
        startLabel="La première offre possible"
        sale={{
          ...NO_SURFACE_SALE,
          title: "Appartement 140 m²",
          property_type: "apartment",
          rooms_count: 4,
          app_surface_m2: 1.4,
        }}
      />,
    );
    const block = screen.getByTestId("market-gap-plausibility");
    expect(block.textContent).toContain(
      "Écart inhabituel entre la première offre possible et la valeur estimée : l’une ou l’autre peut reposer sur une donnée mal lue dans l’annonce (surface, lot ou type de bien).",
    );
    // Ordre lu par un lecteur d'écran : la phrase, l'en-tête, la vraie liste, puis le renvoi aux pièces.
    const list = within(block).getByRole("list");
    expect(Array.from(block.children, (child) => child.tagName)).toEqual(["P", "P", "UL", "P"]);
    expect(list.previousElementSibling?.textContent).toBe(
      "Incohérences relevées automatiquement (liste non exhaustive) :",
    );
    expect(list.nextElementSibling?.textContent).toBe(
      "Vérifiez ces données dans les pièces de la vente.",
    );
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent?.replace(/\s/g, " ")),
    ).toEqual([
      // Le prix au m² de la mise à prix en premier, puis les constats de vraisemblance.
      "mise à prix de 14 286 €/m², rapportée à la surface enregistrée sur la fiche",
      "le titre de la fiche indique 140 m², la surface enregistrée sur la fiche est de 1,4 m²",
      "surface de 1,4 m² pour un appartement de 4 pièces",
    ]);
    // La liste est nommée par son en-tête.
    expect(screen.getByRole("list", { name: /^Incohérences relevées automatiquement/ })).toBe(list);
    expect(list.getAttribute("aria-labelledby")).toBe(list.previousElementSibling?.id);
    expect(screen.queryByText("À vérifier :")).toBeNull();
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/non significatif|\d+ %/);
  });

  it("cites the title surface as it is read, up to two decimals", () => {
    render(
      <MarketReference
        startingPrice={20_000}
        preview={preview({ discountPct: null, discountNotSignificant: true })}
        sale={{ ...NO_SURFACE_SALE, title: "Local commercial 85,5 m²", app_surface_m2: 40 }}
      />,
    );
    expect(screen.getByRole("listitem").textContent?.replace(/\s/g, " ")).toBe(
      "le titre de la fiche indique 85,5 m², la surface enregistrée sur la fiche est de 40 m²",
    );
  });

  it("says nothing about a land surface shown as « Terrain » on the sale page", () => {
    render(
      <MarketReference
        startingPrice={20_000}
        preview={preview({ discountPct: null, discountNotSignificant: true })}
        sale={{
          ...NO_SURFACE_SALE,
          title: "Maison 800 m²",
          property_type: "house",
          rooms_count: 3,
          app_surface_m2: 800,
          app_surface_kind: "land",
        }}
      />,
    );
    expect(screen.getByTestId("market-gap-plausibility")).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("keeps the plausibility notice away from a meaningful or withheld gap", () => {
    const duplex = {
      ...NO_SURFACE_SALE,
      property_type: "apartment",
      rooms_count: 4,
      app_surface_m2: 1.4,
    };
    render(<MarketReference startingPrice={95_000} preview={preview()} sale={duplex} />);
    expect(screen.queryByTestId("market-gap-plausibility")).toBeNull();
    cleanup();
    render(
      <MarketReference
        startingPrice={95_000}
        preview={preview({ discountPct: null, gapWithheld: "occupied" })}
        sale={duplex}
      />,
    );
    expect(screen.queryByTestId("market-gap-plausibility")).toBeNull();
    expect(screen.queryByText(/À vérifier/)).toBeNull();
  });

  it("keeps the notice and its price per m² away from a visitor and a free account", () => {
    const implausible = preview({
      discountPct: null,
      discountNotSignificant: true,
      startingPricePerM2: 1_667,
    });
    const visitor = render(
      <MarketReference
        startingPrice={20_000}
        preview={implausible}
        signupHref="/login?reason=fiche"
      />,
    );
    expect(screen.queryByTestId("market-gap-plausibility")).toBeNull();
    expect(visitor.container.textContent).not.toContain("€/m²");
    cleanup();
    // Compte gratuit, vente non débloquée : le serveur ne rend que le niveau d'écart.
    const free = render(<MarketReference startingPrice={20_000} preview={null} band="under" />);
    expect(screen.queryByTestId("market-gap-plausibility")).toBeNull();
    expect(free.container.textContent).not.toContain("€/m²");
  });

  it("invites a visitor to create an account instead of showing the range", () => {
    render(
      <MarketReference startingPrice={95_000} preview={null} signupHref="/login?reason=fiche" />,
    );
    expect(screen.getByRole("link", { name: "Créez un compte gratuit" }).getAttribute("href")).toBe(
      "/login?reason=fiche",
    );
    const note = screen.getByText(/réservée à l’offre Analyse/);
    expect(note.textContent?.replace(/\s+/g, " ")).toContain(`${SIGNUP_INVITE}.`);
    expect(note.textContent).not.toMatch(/débloquez/);
    expect(screen.queryByText(/215/)).toBeNull();
  });

  it("gives a free account the level of the gap only, with no amount", () => {
    const { container } = render(
      <MarketReference startingPrice={95_000} preview={null} band="under" />,
    );
    const block = screen.getByTestId("market-reference");
    expect(block.getAttribute("data-band")).toBe("under");
    expect(block.textContent).toContain(
      "Mise à prix inférieure à la fourchette des ventes comparables",
    );
    expect(block.textContent).toContain("la mise à prix est volontairement basse");
    expect(screen.getByRole("link", { name: "Comment est calculé ce repère ?" })).toBeTruthy();
    expect(container.textContent).not.toMatch(/€|\d+ %/);
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("says why the gap is not situated, without the note on the starting price", () => {
    render(<MarketReference startingPrice={95_000} preview={null} band="occupancy_unknown" />);
    const block = screen.getByTestId("market-reference");
    expect(block.textContent).toContain("Occupation du bien non précisée");
    expect(block.textContent).not.toContain("volontairement basse");
  });

  it("shows nothing without an estimate", () => {
    const { container } = render(
      <MarketReference startingPrice={95_000} preview={preview({ available: false })} />,
    );
    expect(container.textContent).toBe("");
  });
});

describe("SalePreparationSteps", () => {
  const upcoming = (values: Partial<AuctionSale> = {}): AuctionSale => ({
    ...EXAMPLE_SALE,
    sale_date: "2099-11-19T09:30:00+01:00",
    ...values,
  });
  const notary = (values: Partial<AuctionSale> = {}) =>
    upcoming({ sale_venue_type: "notary", sale_procedure: null, source_blocks: null, ...values });
  const CALCULATION = { href: "#calculation", term: "enchère plafond" };
  const SUMMARY = { href: "#summary", term: "enchère plafond" };
  const steps = () => screen.getAllByRole("listitem").map((step) => step.textContent ?? "");
  const step = (title: string) => screen.getByText(title).closest("li")!;

  it("lists the lawyer, the hearing, the overbid window and the payment from the sale rules", () => {
    render(<SalePreparationSteps sale={upcoming()} ceiling={CALCULATION} />);

    expect(
      steps().some((step) =>
        /Avant l’audience.*Mandater un avocat.*Inscrit au barreau de Bordeaux$/.test(step),
      ),
    ).toBe(true);
    expect(
      steps().some((step) =>
        /Avant l’audience.*Préparer la garantie pour enchérir.*chèque de banque ou caution bancaire irrévocable de 9.500\s€ \(montant indiqué dans l’annonce\), remis à votre avocat : à confirmer dans le cahier des conditions de vente/.test(
          step,
        ),
      ),
    ).toBe(true);
    expect(
      screen.getByRole("button", { name: "Définition : garantie pour enchérir" }),
    ).toBeTruthy();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(
      steps().some((step) =>
        /19 nov\..*Audience d’adjudication.*à 9 h 30.* · votre avocat porte les enchères/.test(
          step,
        ),
      ),
    ).toBe(true);
    expect(steps().some((step) => /09 h 30/.test(step))).toBe(false);
    expect(
      steps().some((step) =>
        /\+10 jours.*l’adjudication n’est définitive qu’à l’expiration de ce délai, sauf surenchère/.test(
          step,
        ),
      ),
    ).toBe(true);
    expect(
      steps().some((step) =>
        /\+2 mois.*Paiement du prix et des frais.*2 mois après l’adjudication définitive/.test(
          step,
        ),
      ),
    ).toBe(true);
    expect(screen.getByRole("button", { name: "Définition : surenchère" })).toBeTruthy();
    expect(screen.queryByText(/Règles à confirmer/)).toBeNull();
  });

  it("leaves the payment to the conditions of sale outside a real estate seizure", () => {
    render(
      <SalePreparationSteps
        sale={upcoming({
          sale_legal_framework: "judicial_partition",
          sale_procedure: null,
          source_blocks: null,
        })}
        ceiling={CALCULATION}
      />,
    );
    const payment = step("Paiement du prix et des frais");
    expect(payment.textContent).toBe(
      "Après l’adjudicationPaiement du prix et des fraisdans le délai fixé par le cahier des conditions de vente",
    );
    expect(payment.textContent).not.toMatch(/2 mois|jours/);
  });

  it("asserts no mandatory lawyer while the rules of the sale are to be confirmed", () => {
    render(
      <SalePreparationSteps
        sale={upcoming({
          sale_verification_status: "pending",
          sale_procedure: null,
          source_blocks: null,
        })}
        ceiling={CALCULATION}
      />,
    );
    expect(
      screen
        .getByRole("link", { name: "Contacter l’organisateur pour préparer votre dossier" })
        .getAttribute("href"),
    ).toBe("#lawyer");
    expect(screen.queryByText("Mandater un avocat")).toBeNull();
    expect(screen.queryByText("Préparer la garantie pour enchérir")).toBeNull();
    const region = screen.getByRole("region", { name: "Préparer mon audience" });
    expect(region.textContent).not.toContain("votre avocat porte les enchères");
    expect(region.textContent).not.toMatch(/Inscrit au barreau/);
    expect(
      screen.getByText("Règles à confirmer dans l’avis et le cahier des conditions de vente."),
    ).toBeTruthy();
  });

  it("titles itself after the appointment of the sale, at the level of a block of its section (h3)", () => {
    render(<SalePreparationSteps sale={upcoming()} ceiling={CALCULATION} />);
    const title = screen.getByRole("heading", { name: "Préparer mon audience", level: 3 });
    expect(title.id).toBe("sale-timeline-title");
    const list = screen.getByRole("region", { name: "Préparer mon audience" });
    // L'ancre `#sale-timeline`, déclarée dans les démarches, mène à la liste.
    expect(list.id).toBe("sale-timeline");
    expect(sectionForAnchor("sale-timeline")).toBe("demarches");
    expect(screen.getByRole("link", { name: "Toutes les démarches" }).getAttribute("href")).toBe(
      "#rendez-vous",
    );
  });

  it.each([
    ["notary", "Préparer ma séance"],
    ["state", "Préparer mon échéance"],
    ["online", "Vos prochaines étapes"],
    ["unknown", "Vos prochaines étapes"],
  ] as const)("titles the list of a %s sale « %s »", (venue, name) => {
    render(
      <SalePreparationSteps
        sale={upcoming({ sale_venue_type: venue, sale_procedure: null, source_blocks: null })}
        ceiling={SUMMARY}
      />,
    );
    expect(screen.getByRole("heading", { name, level: 3 })).toBeTruthy();
  });

  it("links each step to the part of the listing that helps, in the order of the sale", () => {
    render(<SalePreparationSteps sale={upcoming()} ceiling={CALCULATION} />);

    const list = screen.getByRole("list");
    expect(
      within(list)
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")]),
    ).toEqual([
      [expect.stringMatching(/^(Visiter le bien|Confirmer les visites)/), "#rendez-vous"],
      ["Ma liste pour la visite", "#liste-visite"],
      ["Consulter les conditions et les pièces officielles", "#pieces"],
      ["Fixer votre enchère plafond", "#calculation"],
      ["Mandater un avocat", "#lawyer"],
      ["Préparer la garantie pour enchérir", "#participation"],
    ]);
    expect(steps()[2]).toMatch(/Avant l’audience.*le montant maximal que vous vous fixez/);
    expect(steps()[3]).toMatch(/Inscrit au barreau de Bordeaux/);
    expect(steps()[4]).toMatch(/Préparer la garantie pour enchérir/);
    expect(steps()[5]).toMatch(/Audience d’adjudication/);
    expect(step("Audience d’adjudication").querySelector("a")).toBeNull();
    expect(
      screen.getByRole("link", { name: "Le guide des ventes judiciaires" }).getAttribute("href"),
    ).toBe("/ventes-immobilieres-judiciaires");
  });

  it("leads the ceiling step to the price panel when the calculation is not open", () => {
    render(<SalePreparationSteps sale={upcoming()} ceiling={SUMMARY} />);
    expect(
      screen.getByRole("link", { name: "Fixer votre enchère plafond" }).getAttribute("href"),
    ).toBe("#summary");
  });

  it("names the ceiling with the term of the sale, and leaves it out when none is offered", () => {
    const named = render(
      <SalePreparationSteps
        sale={upcoming()}
        ceiling={{ href: "#summary", term: "offre plafond" }}
      />,
    );
    expect(screen.getByRole("link", { name: "Fixer votre offre plafond" })).toBeTruthy();
    named.unmount();

    render(<SalePreparationSteps sale={upcoming()} ceiling={null} />);
    expect(screen.queryByText(/Fixer votre/)).toBeNull();
    expect(screen.queryByText(/montant maximal/)).toBeNull();
    expect(steps()[2]).toMatch(/Mandater un avocat/);
  });

  it("names the next visit slot, or asks to confirm the visits without one", () => {
    const withVisit = render(
      <SalePreparationSteps
        sale={upcoming({ visit_dates: ["Le 3 novembre 2099 de 10 h à 11 h"] })}
        ceiling={CALCULATION}
      />,
    );
    expect(step("Visiter le bien").textContent).toMatch(/Visite.*3 novembre 2099 de 10 h à 11 h/);
    expect(screen.queryByText(/Confirmer les visites/)).toBeNull();
    withVisit.unmount();

    render(
      <SalePreparationSteps
        sale={upcoming({ visit_dates: null, source_blocks: null })}
        ceiling={CALCULATION}
      />,
    );
    expect(screen.queryByText("Visiter le bien")).toBeNull();
    expect(
      screen
        .getByRole("link", { name: "Confirmer les visites et les modalités de participation" })
        .getAttribute("href"),
    ).toBe("#rendez-vous");
  });

  it("leads the visit step to « Ma liste pour la visite », with or without a published visit", () => {
    const withVisit = render(
      <SalePreparationSteps
        sale={upcoming({ visit_dates: ["Le 3 novembre 2099 de 10 h à 11 h"] })}
        ceiling={CALCULATION}
      />,
    );
    expect(step("Visiter le bien").textContent).toMatch(
      /3 novembre 2099 de 10 h à 11 h · Ma liste pour la visite$/,
    );
    withVisit.unmount();

    render(
      <SalePreparationSteps
        sale={upcoming({ visit_dates: null, source_blocks: null })}
        ceiling={CALCULATION}
      />,
    );
    const link = within(step("Confirmer les visites et les modalités de participation")).getByRole(
      "link",
      { name: "Ma liste pour la visite" },
    );
    expect(link.getAttribute("href")).toBe("#liste-visite");
    // L'ancre est déclarée dans les démarches : la navigation par étapes y mène.
    expect(sectionForAnchor("liste-visite")).toBe("demarches");
  });

  it("writes no hour for a hearing dated without one", () => {
    render(<SalePreparationSteps sale={upcoming({ sale_date: "2099-11-19" })} ceiling={SUMMARY} />);
    const hearing = step("Audience d’adjudication");
    expect(hearing.textContent).toMatch(/19 nov\./);
    expect(hearing.textContent).not.toMatch(/\d h \d/);
  });

  it("leaves the computed guarantee amount out while the starting price is under review", () => {
    // Sans montant publié : la garantie serait calculée sur la mise à prix en cours de vérification,
    // que la fiche retire de la vente qu'elle transmet (`saleForAiReviewDisplay`).
    const computed = upcoming({
      starting_price_eur: null,
      source_blocks: { ...EXAMPLE_SALE.source_blocks, consignation: undefined },
    });
    render(<SalePreparationSteps sale={computed} ceiling={SUMMARY} />);
    const lawyer = step("Mandater un avocat");
    expect(lawyer.textContent).not.toMatch(/9.500/);
    expect(lawyer.textContent).not.toContain("garantie");
    const guarantee = step("Préparer la garantie pour enchérir");
    expect(guarantee.textContent).toMatch(
      /chèque de banque ou caution bancaire, remis à votre avocat/,
    );
    expect(guarantee.textContent).not.toMatch(/\d/);
  });

  it("writes the guarantee without an amount when the rules give none", () => {
    render(
      <SalePreparationSteps
        sale={upcoming({ starting_price_eur: null, sale_procedure: null, source_blocks: null })}
        ceiling={SUMMARY}
      />,
    );
    expect(step("Préparer la garantie pour enchérir").textContent).toMatch(
      /chèque de banque ou caution bancaire, remis à votre avocat/,
    );
  });

  it("dates nothing while the date is under review, and keeps the other steps", () => {
    render(
      <SalePreparationSteps
        sale={upcoming({ visit_dates: ["Le 3 novembre 2099 de 10 h à 11 h"] })}
        ceiling={SUMMARY}
        dateBlocked
      />,
    );
    const hearing = step("Audience d’adjudication");
    expect(hearing.textContent).toMatch(/^Date à confirmer/);
    expect(hearing.textContent).not.toMatch(/19 nov|\d h \d/);
    expect(screen.queryByText(/3 novembre 2099/)).toBeNull();
    expect(screen.getByText(/Confirmer les visites/)).toBeTruthy();
    expect(steps()).toHaveLength(8);
  });

  it("keeps the day of a hearing whose time contradicts the source text, as the top of the page", () => {
    render(
      <SalePreparationSteps
        sale={upcoming({
          source_description: "Adjudication le 19 novembre 2099 à 14 h 00.",
          description: null,
        })}
        ceiling={SUMMARY}
      />,
    );
    const hearing = step("Audience d’adjudication");
    expect(hearing.textContent).toMatch(/^19 nov\..*Horaire à faire confirmer/);
    expect(hearing.textContent).not.toMatch(/9 h 30|14 h/);
  });

  const toggled: string[] = [];
  const progress = (values: Partial<PreparationProgress> = {}): PreparationProgress => ({
    ceilingSaved: false,
    hearingOver: false,
    checks: {
      done: { visite: true, pieces: false, avocat: false, garantie: false },
      busy: false,
      onToggle: (key) => toggled.push(key),
      saved: null,
    },
    ...values,
  });

  it("marks the ceiling saved in « Mon dossier » as done, with the words of the card", () => {
    render(
      <SalePreparationSteps
        sale={upcoming()}
        ceiling={CALCULATION}
        progress={progress({ ceilingSaved: true, checks: null })}
      />,
    );
    const ceiling = step("Fixer votre enchère plafond");
    expect(ceiling.textContent).toMatch(/Enchère plafond enregistrée$/);
    expect(ceiling.textContent).not.toContain("montant maximal");
    expect(ceiling.querySelector("svg[aria-hidden]")).not.toBeNull();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("puts the overbid window and the payment first once the sale is won or lost", () => {
    const before = render(
      <SalePreparationSteps sale={upcoming()} ceiling={CALCULATION} progress={progress()} />,
    );
    const key = (title: string) => step(title).classList.contains(overviewStyles.keyStep);
    expect(key("Audience d’adjudication")).toBe(true);
    expect(key("Délai de surenchère")).toBe(false);
    expect(key("Paiement du prix et des frais")).toBe(false);
    before.unmount();

    render(
      <SalePreparationSteps
        sale={upcoming()}
        ceiling={CALCULATION}
        progress={progress({ hearingOver: true })}
      />,
    );
    expect(key("Audience d’adjudication")).toBe(false);
    expect(key("Délai de surenchère")).toBe(true);
    expect(key("Paiement du prix et des frais")).toBe(true);
  });

  it("offers a checkbox for the visit, the documents, the lawyer and the guarantee only", () => {
    toggled.length = 0;
    render(<SalePreparationSteps sale={upcoming()} ceiling={CALCULATION} progress={progress()} />);
    const boxes = screen.getAllByRole<HTMLInputElement>("checkbox");
    expect(
      boxes.map((box) => [box.closest("li")!.querySelector("a")!.textContent, box.checked]),
    ).toEqual([
      [expect.stringMatching(/^(Visiter le bien|Confirmer les visites)/), true],
      ["Consulter les conditions et les pièces officielles", false],
      ["Mandater un avocat", false],
      ["Préparer la garantie pour enchérir", false],
    ]);
    // Nommée par le titre de son étape et ce que la cocher veut dire, hors du lien, dans une cible
    // de 44 px (la classe du module).
    const lawyer = screen.getByRole("checkbox", { name: "Mandater un avocat : fait" });
    expect(lawyer.closest("a")).toBeNull();
    expect(lawyer.closest("label")?.className).toBe(overviewStyles.check);
    expect(lawyer.closest("span")?.className).toContain(overviewStyles.checkable);
    fireEvent.click(lawyer);
    expect(toggled).toEqual(["avocat"]);
    for (const title of ["Fixer votre enchère plafond", "Paiement du prix et des frais"]) {
      expect(step(title).querySelector("input")).toBeNull();
    }
    expect(step("Audience d’adjudication").querySelector("input")).toBeNull();
  });

  it("offers no checkbox for the lawyer or the guarantee while the rules are to be confirmed", () => {
    render(
      <SalePreparationSteps
        sale={upcoming({
          sale_verification_status: "pending",
          sale_procedure: null,
          source_blocks: null,
        })}
        ceiling={CALCULATION}
        progress={progress()}
      />,
    );
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    expect(
      step("Contacter l’organisateur pour préparer votre dossier").querySelector("input"),
    ).toBeNull();
  });

  it("offers the visit and documents checkboxes outside the court, not the organiser one", () => {
    render(<SalePreparationSteps sale={notary()} ceiling={null} progress={progress()} />);
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    expect(
      screen.getByRole("checkbox", {
        name: "Consulter les conditions et les pièces officielles : fait",
      }),
    ).toBeTruthy();
  });

  it("says which step was saved in a status region mounted empty with the checkboxes", () => {
    const view = render(
      <SalePreparationSteps sale={upcoming()} ceiling={CALCULATION} progress={progress()} />,
    );
    expect(screen.getByRole("status").textContent).toBe("");
    const saved = (step: "avocat" | "garantie", done: boolean) =>
      progress({ checks: { ...progress().checks!, saved: { step, done } } });

    view.rerender(
      <SalePreparationSteps
        sale={upcoming()}
        ceiling={CALCULATION}
        progress={saved("avocat", true)}
      />,
    );
    expect(screen.getByRole("status").textContent).toBe("Mandater un avocat : fait");
    view.rerender(
      <SalePreparationSteps
        sale={upcoming()}
        ceiling={CALCULATION}
        progress={saved("garantie", false)}
      />,
    );
    expect(screen.getByRole("status").textContent).toBe(
      "Préparer la garantie pour enchérir : à faire",
    );
  });

  it.each([
    ["past", { sale_date: "2020-01-15T09:30:00+01:00" }],
    ["postponed", { status: "postponed" }],
    ["cancelled", { status: "cancelled" }],
  ] as const)("shows no list for a %s sale", (_, values) => {
    const court = render(<SalePreparationSteps sale={upcoming(values)} ceiling={CALCULATION} />);
    expect(court.container.textContent).toBe("");
    court.unmount();
    const other = render(<SalePreparationSteps sale={notary(values)} ceiling={SUMMARY} />);
    expect(other.container.textContent).toBe("");
  });

  it("keeps the list while the bidding is in progress", () => {
    const sale = upcoming({
      sale_venue_type: "online",
      source_blocks: null,
      sale_date: "2020-01-01T10:00:00Z",
      sale_procedure: {
        sale_window: { opens_at: "2020-01-01T10:00:00Z", closes_at: "2099-01-01T10:00:00Z" },
      },
    });
    expect(listingSaleStatus(sale)).toBe("Enchères en cours");
    render(<SalePreparationSteps sale={sale} ceiling={null} />);
    expect(screen.getByRole("region", { name: "Vos prochaines étapes" })).toBeTruthy();
    expect(steps()).toHaveLength(3);
  });

  it("lists exactly three steps outside the court: visits, documents and organiser", () => {
    render(<SalePreparationSteps sale={notary({ visit_dates: null })} ceiling={SUMMARY} />);
    expect(
      screen
        .getAllByRole("listitem")
        .map((item) => [
          item.querySelector("a")?.textContent,
          item.querySelector("a")?.getAttribute("href"),
        ]),
    ).toEqual([
      ["Confirmer les visites et les modalités de participation", "#rendez-vous"],
      ["Consulter les conditions et les pièces officielles", "#pieces"],
      ["Contacter l’organisateur pour préparer votre dossier", "#rendez-vous"],
    ]);
    const text = screen.getByRole("region").textContent ?? "";
    expect(text).not.toMatch(/plafond|avocat|[Aa]udience|garantie/);
    expect(screen.queryByRole("link", { name: "Le guide des ventes judiciaires" })).toBeNull();
  });

  describe("étape suivante de la barre du bas (même liste)", () => {
    const NOTHING = { visite: false, pieces: false, avocat: false, garantie: false };
    const state = (values: Partial<PreparationState> = {}): PreparationState => ({
      ceilingSaved: false,
      hearingOver: false,
      done: NOTHING,
      ...values,
    });
    const next = (
      sale: AuctionSale,
      ceiling: { href: string; term: string } | null,
      value: PreparationState | null,
    ) => nextPreparationStep(preparationSteps({ sale, ceiling })?.steps ?? [], value);

    it("goes through visit, documents, ceiling, lawyer and guarantee, in the order of the list", () => {
      const sale = upcoming();
      // Date en vérification : pas de créneau de visite, la ligne des visites prend son titre long,
      // et la barre son titre court.
      expect(
        nextPreparationStep(
          preparationSteps({ sale, ceiling: CALCULATION, dateBlocked: true })!.steps,
          state({ done: { ...NOTHING, avocat: true } }),
        ),
      ).toEqual({ label: "Confirmer les visites", href: "#rendez-vous" });
      const order: Array<[PreparationState, string, string]> = [
        [state({ done: { ...NOTHING, visite: true } }), "Consulter les pièces", "#pieces"],
        [
          state({ done: { ...NOTHING, visite: true, pieces: true } }),
          "Fixer votre enchère plafond",
          "#calculation",
        ],
        [
          state({ ceilingSaved: true, done: { ...NOTHING, visite: true, pieces: true } }),
          "Mandater un avocat",
          "#lawyer",
        ],
        [
          state({
            ceilingSaved: true,
            done: { ...NOTHING, visite: true, pieces: true, avocat: true },
          }),
          "Préparer la garantie",
          "#participation",
        ],
      ];
      for (const [value, label, href] of order) {
        expect(next(sale, CALCULATION, value)).toEqual({ label, href });
      }
      // Une étape laissée de côté reste la suivante, même si les autres sont faites.
      expect(
        next(
          sale,
          CALCULATION,
          state({
            ceilingSaved: true,
            done: { ...NOTHING, visite: true, avocat: true, garantie: true },
          }),
        ),
      ).toEqual({ label: "Consulter les pièces", href: "#pieces" });
    });

    it("waits for a first checked box: a saved ceiling alone is not enough", () => {
      expect(next(upcoming(), CALCULATION, state())).toBeNull();
      expect(next(upcoming(), CALCULATION, state({ ceilingSaved: true }))).toBeNull();
      expect(
        next(upcoming(), CALCULATION, state({ done: { ...NOTHING, garantie: true } })),
      ).toEqual(expect.objectContaining({ href: "#rendez-vous" }));
    });

    it("proposes nothing once the sale is won or lost: the list puts the after-hearing first", () => {
      const done = { ...NOTHING, visite: true };
      expect(next(upcoming(), CALCULATION, state({ done }))).not.toBeNull();
      expect(next(upcoming(), CALCULATION, state({ done, hearingOver: true }))).toBeNull();
    });

    it("counts only the boxes of the lines this sale still has", () => {
      // Procédure repassée « à confirmer » : les lignes avocat et garantie disparaissent, la case de
      // l'avocat cochée en base ne compte plus.
      const toConfirm = upcoming({
        sale_verification_status: "pending",
        sale_procedure: null,
        source_blocks: null,
      });
      expect(
        next(toConfirm, CALCULATION, state({ done: { ...NOTHING, avocat: true } })),
      ).toBeNull();
      expect(next(upcoming(), CALCULATION, state({ done: { ...NOTHING, avocat: true } }))).toEqual(
        expect.objectContaining({ href: "#rendez-vous" }),
      );
    });

    it("gives the bar a short title where the full one does not fit, the list keeps the full one", () => {
      // Date en vérification : pas de créneau de visite, la ligne des visites prend son titre long.
      const sale = upcoming();
      const titles = preparationSteps({
        sale,
        ceiling: CALCULATION,
        dateBlocked: true,
      })!.steps.flatMap((item) =>
        item.href != null ? [[item.title, item.shortTitle ?? null]] : [],
      );
      expect(titles).toEqual([
        ["Confirmer les visites et les modalités de participation", "Confirmer les visites"],
        ["Consulter les conditions et les pièces officielles", "Consulter les pièces"],
        ["Fixer votre enchère plafond", null],
        ["Mandater un avocat", null],
        ["Préparer la garantie pour enchérir", "Préparer la garantie"],
      ]);
      render(<SalePreparationSteps sale={sale} ceiling={CALCULATION} dateBlocked />);
      expect(
        screen.getByText("Confirmer les visites et les modalités de participation"),
      ).toBeTruthy();
      expect(screen.getByText("Consulter les conditions et les pièces officielles")).toBeTruthy();
      expect(screen.getByText("Préparer la garantie pour enchérir")).toBeTruthy();
      expect(screen.queryByText("Consulter les pièces")).toBeNull();
      expect(screen.queryByText("Confirmer les visites")).toBeNull();
    });

    it("has no next step when everything is done, without checkboxes or without a followed sale", () => {
      const all = { visite: true, pieces: true, avocat: true, garantie: true };
      expect(next(upcoming(), CALCULATION, state({ ceilingSaved: true, done: all }))).toBeNull();
      expect(next(upcoming(), CALCULATION, state({ done: null }))).toBeNull();
      expect(next(upcoming(), CALCULATION, null)).toBeNull();
      // Sans plafond proposé, la ligne n'existe pas : elle ne peut pas être la suivante.
      expect(next(upcoming(), null, state({ done: all }))).toBeNull();
    });

    it("skips the lines that cannot be done: organiser, hearing, overbid, payment", () => {
      const done = { visite: true, pieces: true, avocat: false, garantie: false };
      expect(next(notary(), null, state({ done }))).toBeNull();
      expect(
        next(
          upcoming({
            sale_verification_status: "pending",
            sale_procedure: null,
            source_blocks: null,
          }),
          CALCULATION,
          state({ ceilingSaved: true, done }),
        ),
      ).toBeNull();
    });

    it.each([
      ["past", { sale_date: "2020-01-15T09:30:00+01:00" }],
      ["postponed", { status: "postponed" }],
      ["cancelled", { status: "cancelled" }],
    ] as const)("has no list, so no next step, for a %s sale", (_, values) => {
      const sale = upcoming(values);
      expect(preparationSteps({ sale, ceiling: CALCULATION })).toBeNull();
      expect(next(sale, CALCULATION, state({ done: { ...NOTHING, visite: true } }))).toBeNull();
    });

    it("reads the state from « Mon dossier »: followed sale, saved ceiling, outcome, checked steps", () => {
      const followed = {
        ...emptyFavoriteDossier("sale-1"),
        followed: true,
        preparationSteps: { ...NOTHING, pieces: true },
      };
      expect(preparationState(null)).toBeNull();
      expect(preparationState(emptyFavoriteDossier("sale-1"))).toBeNull();
      expect(preparationState(followed)).toEqual({
        ceilingSaved: false,
        hearingOver: false,
        done: { ...NOTHING, pieces: true },
      });
      expect(
        preparationState({
          ...followed,
          bidCeilingEur: 150_000,
          bidCeilingSavedAt: "2026-12-01",
          personalStatus: "lost",
          preparationSteps: null,
        }),
      ).toEqual({ ceilingSaved: true, hearingOver: true, done: null });
      // Un ancien plafond de 0 € ne compte pas.
      expect(preparationState({ ...followed, bidCeilingEur: 0 })?.ceilingSaved).toBe(false);
    });
  });
});

describe("PriceSummaryCard", () => {
  it("shows the three amounts and links to the calculation", () => {
    render(
      <PriceSummaryCard
        startLabel="Mise à prix"
        startingPrice={95_000}
        value={{ kind: "amount", amount: 230_000, note: "d’après 12 ventes comparables" }}
        ceilingLabel="Enchère plafond (simulation)"
        ceiling={{
          kind: "amount",
          amount: 135_000,
          note: "selon vos hypothèses",
          reliability: "à consolider",
        }}
        detailHref="#calculation"
      />,
    );

    const card = screen.getByRole("region", { name: "Le prix" });
    expect(card.textContent).toMatch(/95.000\s€.*135.000\s€.*230.000\s€/);
    expect(card.textContent).toContain("fiabilité : à consolider");
    expect(screen.getByRole("link", { name: "Voir le calcul" }).getAttribute("href")).toBe(
      "#calculation",
    );
  });

  it("annonce la fourchette de valeur comme indicative (n° 21)", () => {
    render(
      <PriceSummaryCard
        startLabel="Mise à prix"
        startingPrice={95_000}
        value={{ kind: "range", low: 215_000, high: 247_000 }}
        ceilingLabel="Enchère plafond (simulation)"
        ceiling={{ kind: "locked", action: <span>Avec l’offre Analyse</span> }}
        detailHref="#summary"
      />,
    );

    expect(screen.getByRole("region", { name: "Le prix" }).textContent).toContain(
      "fourchette indicative, ventes comparables",
    );
  });

  it("shows a free account the level of the gap in place of the range, without amount", () => {
    render(
      <PriceSummaryCard
        startLabel="Mise à prix"
        startingPrice={95_000}
        value={{ kind: "band", band: "near" }}
        valueWithheld={null}
        ceilingLabel="Enchère plafond (simulation)"
        ceiling={{ kind: "locked", action: <span>Avec l’offre Analyse</span> }}
        detailHref={null}
      />,
    );

    const card = screen.getByRole("region", { name: "Le prix" });
    expect(card.textContent).toContain("Repère marché");
    expect(card.textContent).toContain("Mise à prix dans la fourchette des ventes comparables");
    expect(card.textContent).not.toContain("Valeur estimée");
    // The starting price is the only amount.
    expect(card.textContent?.match(/€/g)).toHaveLength(1);
  });

  it("keeps the locked ceiling and the visitor's value behind their offers", () => {
    render(
      <PriceSummaryCard
        startLabel="Mise à prix"
        startingPrice={95_000}
        value={{ kind: "signup", href: "/login?reason=fiche" }}
        ceilingLabel="Enchère plafond (simulation)"
        ceiling={{ kind: "locked", action: <span>Avec l’offre Analyse</span> }}
        detailHref="#summary"
      />,
    );

    const link = screen.getByRole("link", { name: "Créez un compte gratuit" });
    expect(link.parentElement?.textContent?.replace(/\s+/g, " ")).toBe(SIGNUP_INVITE);
    expect(screen.getByText("Avec l’offre Analyse")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Voir le détail" }).getAttribute("href")).toBe(
      "#summary",
    );
  });
});

describe("Section anchors", () => {
  it("leads the neighbourhood anchors to their section", () => {
    expect(sectionForAnchor("urbanism")).toBe("urbanisme-risques");
    expect(sectionForAnchor("quartier")).toBe("marche");
    // Les points à vérifier restent dans « Le bien ».
    expect(sectionForAnchor("risks")).toBe("bien");
  });

  it("maps every former tab to its section", () => {
    expect(sectionForAnchor("apercu")).toBe("bien");
    expect(sectionForAnchor("estimation")).toBe("prix");
    expect(sectionForAnchor("statistiques")).toBe("marche");
    expect(sectionForAnchor("travaux")).toBe("travaux-financement");
    expect(sectionForAnchor("financement")).toBe("travaux-financement");
    expect(sectionForAnchor("demarches")).toBe("demarches");
    expect(sectionForAnchor("documents")).toBe("pieces");
    expect(sectionForAnchor("rendez-vous")).toBe("demarches");
    expect(sectionForAnchor("calculation")).toBe("prix");
    // Statistiques fermées par leur drapeau : leurs ancres ramènent en haut de la fiche.
    expect(sectionForAnchor("stats-overview", false)).toBe("bien");
    // « Mon dossier » est dans les démarches : l'ancre y mène même avant le chargement de la carte.
    expect(sectionForAnchor("mon-dossier")).toBe("demarches");
  });
});
