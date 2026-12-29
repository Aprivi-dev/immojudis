// @vitest-environment jsdom

import { act, cleanup, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { hydrateRoot } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { axe } from "vitest-axe";
import {
  LaunchOfferContext,
  type LaunchOfferState,
  type LaunchOfferStore,
} from "@/hooks/use-launch-offer";
import { LAUNCH_OFFER_SHORT_TEXT, LAUNCH_OFFER_VISITOR_TEXT } from "@/lib/launch-offer";
import type { FeeRegimeKey } from "@/lib/fee-regime-open";
import type { AuctionSale, SaleVenueType } from "@/lib/types";
import { FREE_ACCESS_LINE } from "@/lib/sale-unlocks";
import { publicSaleVenueCopy, SalePublicPreview as PublicPreview } from "./SalePublicPreview";
import { pepiteCriteriaPayload, pepiteCriteriaViews } from "@/lib/sale-pepite-view";
import { salePublicPreview } from "@/lib/sale-procedure";
import { rememberSearchTrail } from "@/lib/search/search-trail";
import type { ComponentProps } from "react";

/** La page passe la procédure lue là où la vente arrive (`salePublicPreview`) : même lecture ici. */
function SalePublicPreview(props: Omit<ComponentProps<typeof PublicPreview>, "procedure">) {
  return <PublicPreview {...props} procedure={salePublicPreview(props.preview).procedure} />;
}

const pepiteMocks = vi.hoisted(() => ({ pepite: vi.fn(), status: null as string | null }));
const dynamicLoads = vi.hoisted((): Promise<unknown>[] => []);
vi.mock("@/hooks/use-sale-pepite", () => ({
  useSalePepite: (args: unknown) => pepiteMocks.pepite(args),
  // Le contenu (`pepiteMocks.pepite`) et, quand il manque, l'état de la lecture (`pepiteMocks.status`).
  useSalePepiteState: (args: unknown) => {
    const payload = pepiteMocks.pepite(args);
    return { payload, status: payload ? "ready" : (pepiteMocks.status ?? "idle") };
  },
}));
// Comme Next : `useSearchParams` donne l'adresse de la fiche affichée (son `?from=`).
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock("next/dynamic", () => ({
  default: (loader: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
    // Le bloc chargé à la demande : le vrai composant, résolu tout de suite.
    let Component: React.ComponentType<Record<string, unknown>> | null = null;
    dynamicLoads.push(
      loader().then((resolved) => {
        Component = resolved;
      }),
    );
    return function Lazy(props: Record<string, unknown>) {
      return Component ? <Component {...props} /> : null;
    };
  },
}));

// Every lazy module (the pépite block, the alert form) finishes loading before the first test,
// never after the environment is torn down. A lazy module can declare another one while it loads
// (`SectorAlertCta` evaluates `SectorAlertFormLazy`), after a first `Promise.all` has read the list:
// wait again until no load has been added.
beforeAll(async () => {
  for (let awaited = 0; awaited < dynamicLoads.length; ) {
    const pending = dynamicLoads.slice(awaited);
    awaited = dynamicLoads.length;
    await Promise.all(pending);
  }
});
afterEach(cleanup);

describe("SalePublicPreview", () => {
  it("keeps the requested section and search return in the login destination", () => {
    render(
      <SalePublicPreview
        saleId="sale-1"
        preview={{ id: "sale-1" } as AuctionSale}
        returnTo="/sales?city=Toulouse"
        requestedHash="#proofs"
      />,
    );
    // Un seul bouton de compte (N5 : une invitation par écran), dans la synthèse, collante sur
    // ordinateur ; l'analyse n'en répète plus un sous ses lignes.
    const links = screen.getAllByRole("link", { name: /Créer mon compte gratuit/ });
    expect(links).toHaveLength(1);
    for (const link of links) {
      const params = new URL(link.getAttribute("href")!, "https://example.test").searchParams;
      expect(params.get("redirect")).toBe("/sales/sale-1?from=%2Fsales%3Fcity%3DToulouse#proofs");
      // Le bandeau de la page de connexion explique ce que le compte gratuit ouvre sur cette fiche.
      expect(params.get("mode")).toBe("investor");
      expect(params.get("reason")).toBe("fiche");
    }
  });

  it("announces the statistics of the tribunal in the unlock only while their flag is open", () => {
    const tribunal = { id: "sale-1", sale_venue_type: "tribunal" } as AuctionSale;
    const closed = render(
      <SalePublicPreview saleId="sale-1" preview={tribunal} returnTo="/sales" />,
    );
    const intro = (view: typeof closed) =>
      view.container.querySelector("[class*=tierFree]")?.textContent ?? "";
    expect(intro(closed)).toContain("le déblocage d’une vente, qui ouvre pour cette vente");
    expect(intro(closed)).not.toContain("déblocages de ventes");
    expect(intro(closed)).toContain(
      "qui ouvre pour cette vente l’analyse complète de la vente (l’enchère plafond, l’estimation détaillée",
    );
    expect(intro(closed)).toContain("niveau d’écart avec le marché");
    expect(intro(closed)).not.toContain("fourchette de valeur");
    expect(intro(closed)).not.toContain("statistiques du tribunal");
    closed.unmount();

    const open = render(
      <SalePublicPreview
        saleId="sale-1"
        preview={tribunal}
        returnTo="/sales"
        adjudicationStatisticsEnabled
      />,
    );
    expect(intro(open)).toContain("les statistiques du tribunal");
  });

  it.each([
    ["tribunal", "Bien immobilier vendu au tribunal"],
    ["notary", "Bien immobilier vendu chez le notaire"],
    ["state", "Bien immobilier vendu par l’État"],
    ["online", "Bien immobilier vendu aux enchères"],
    ["unknown", "Bien immobilier vendu aux enchères"],
  ] satisfies Array<[SaleVenueType, string]>)(
    "explains the %s venue with a dedicated public title",
    (venueType, title) => {
      expect(publicSaleVenueCopy(venueType).title).toBe(title);
      expect(publicSaleVenueCopy(venueType).explanation.length).toBeGreaterThan(70);
    },
  );

  it("makes a notarial sale explicit without leaking protected listing data", () => {
    const { container } = renderPreview({
      sale_venue_type: "notary",
      sale_verification_status: "cross_checked",
      lawyer_contact: "confidential@example.test",
    });

    // Le type de vente reste écrit en toutes lettres près du titre, dans la ligne sous le titre.
    expect(container.querySelector("header")?.textContent).toContain("Vente chez le notaire");
    expect(screen.getAllByText("Vente notariale").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("Modalités à consulter dans le dossier")).toBeTruthy();
    expect(screen.getByText("Un seul catalogue, plusieurs procédures")).toBeTruthy();
    expect(container.textContent).toContain(
      "ventes immobilières au tribunal, chez le notaire et les ventes domaniales",
    );
    expect(container.textContent).not.toContain("confidential@example.test");
    // The notarial regimes are open: the ceiling is promised, with both terms while the mode of the
    // sale (candle or interactive) is not readable by a visitor.
    expect(container.textContent).toContain("enchère plafond ou offre plafond");
    expect(screen.queryByText(/Activité publique du tribunal/)).toBeNull();

    const cta = screen.getAllByRole("link", { name: /Créer mon compte gratuit/ })[0];
    expect(cta.getAttribute("href")).toContain("mode=investor");
    // The unfiltered catalogue is the default way back: no `?from=/sales` in the destination.
    const redirect = new URL(cta.getAttribute("href")!, "https://example.test").searchParams.get(
      "redirect",
    );
    expect(redirect).toBe("/sales/sale-1");
  });

  describe("photo principale", () => {
    const ORIGINAL = "https://www.licitor.com/photos/maison.jpg";
    const BASE = "https://ci.supabase.co/storage/v1/object/public/sale-photos/";

    beforeEach(() => vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://ci.supabase.co"));
    afterEach(() => vi.unstubAllEnvs());

    it("affiche la copie hébergée et crédite la source de l'URL d'origine, sans lien", () => {
      renderPreview({
        media: [
          {
            type: "image",
            url: ORIGINAL,
            mirror: {
              path640: "s/a-640.webp",
              path1600: "s/a-1600.webp",
              width: 1600,
              height: 1200,
            },
          },
        ],
      });

      const image = screen.getByRole("img", { name: /Photo du bien/ });
      expect(image.getAttribute("src")).toBe(`${BASE}s/a-1600.webp`);
      expect(image.getAttribute("srcset")).toContain("640w");
      // La page publique ne reçoit pas l'annonce d'origine : le nom de la source, sans lien.
      expect(screen.getByTestId("photo-credit").textContent).toBe("Photo : via Licitor");
      expect(screen.queryByRole("link", { name: "Licitor" })).toBeNull();
    });

    it("sans copie, la photo de la source reste affichée telle quelle", () => {
      renderPreview({ media: [{ type: "image", url: ORIGINAL }] });

      expect(screen.getByRole("img", { name: /Photo du bien/ }).getAttribute("src")).toBe(ORIGINAL);
      expect(screen.getByTestId("photo-credit").textContent).toBe("Photo : via Licitor");
    });

    it("hôte inconnu : « source de l'annonce », sans hôte brut ni lien", () => {
      renderPreview({ media: [{ type: "image", url: "https://d1x9.cloudfront.net/p/a.jpg" }] });

      const credit = screen.getByTestId("photo-credit");
      expect(credit.textContent).toBe("Photo : source de l'annonce");
      expect(credit.textContent).not.toContain("cloudfront");
      expect(credit.querySelector("a")).toBeNull();
    });

    it("sans photo, aucun crédit", () => {
      renderPreview({ media: [] });
      expect(screen.queryByTestId("photo-credit")).toBeNull();
    });
  });

  it("links to the guide, the costs article, the courts and the fees simulator", () => {
    render(
      <SalePublicPreview
        saleId="sale-1"
        preview={{ id: "sale-1" } as AuctionSale}
        returnTo="/sales"
      />,
    );
    const section = screen.getByRole("region", { name: "Pour aller plus loin" });
    expect(section.querySelector("h2")?.textContent).toBe("Pour aller plus loin");
    const hrefs = Array.from(section.querySelectorAll("a")).map((link) =>
      link.getAttribute("href"),
    );
    expect(hrefs).toEqual([
      "/ventes-immobilieres-judiciaires",
      "/ressources/frais-vente-encheres-judiciaire",
      "/simulateur-frais-encheres",
    ]);
  });

  it("keeps court-specific guidance without exposing court statistics in the public teaser", () => {
    renderPreview({
      sale_venue_type: "tribunal",
      sale_verification_status: "verified",
      tribunal_code: "tj-bordeaux",
      tribunal_name: "Tribunal judiciaire de Bordeaux",
    });

    expect(screen.getByText("Avocat obligatoire pour enchérir")).toBeTruthy();
    expect(screen.getByText(/lors d’une audience d’/)).toBeTruthy();
    expect(screen.queryByText(/Activité publique du tribunal/)).toBeNull();
  });

  it("links the name of the tribunal to its page, and keeps plain text without a code", () => {
    renderPreview({
      sale_venue_type: "tribunal",
      sale_verification_status: "verified",
      tribunal_code: "justice_tj_1_93",
      tribunal_name: "TJ Bobigny",
    });
    expect(
      screen.getByRole("link", { name: "Tribunal judiciaire de Bobigny" }).getAttribute("href"),
    ).toBe("/tribunaux/justice-tj-1-93");
    // Cible tactile de 44 px (repasse n° 20) : classe `factLink`, réglée dans la feuille de style.
    expect(screen.getByRole("link", { name: "Tribunal judiciaire de Bobigny" }).className).toMatch(
      /factLink/,
    );
    cleanup();

    // Base pas encore migrée, ou tribunal inconnu du référentiel : le nom reste un texte simple.
    renderPreview({
      sale_venue_type: "tribunal",
      sale_verification_status: "verified",
      tribunal_code: null,
      tribunal_name: "TJ Bobigny",
    });
    expect(screen.getByText("Tribunal judiciaire de Bobigny")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Tribunal judiciaire de Bobigny" })).toBeNull();
  });

  it("shows the domanial method before price and avoids promising auctions", () => {
    const { container } = renderPreview({
      sale_venue_type: "state",
      sale_verification_status: "cross_checked",
      starting_price_eur: null,
    });
    expect(screen.getByText("Mode de cession")).toBeTruthy();
    expect(screen.getByText(/Prix non publié/)).toBeTruthy();
    expect(container.textContent).not.toContain("estimation de votre enchère plafond");
    expect(container.textContent).not.toContain("L'inscription et les enchères");
  });

  it("gives each sale its own heading, built from the facts of the sale", () => {
    renderPreview({
      sale_venue_type: "tribunal",
      sale_verification_status: "verified",
      property_type: "apartment",
      app_surface_m2: 50,
      city: "Romainville",
      department: "93",
      sale_date: "2099-10-20T09:00:00+02:00",
      tribunal: "TJ Bobigny",
    });
    // Titre court ; le lieu, le type de vente et la date passent dans la ligne sous le titre
    // (maquette du 06/11/2026 : lieu · type de vente · date et heure).
    const heading = screen.getByRole("heading", { level: 1 });
    // Espace insécable entre la surface et son unité : « 50 m² » ne se coupe pas (repasse n° 24).
    expect(heading.firstChild?.textContent).toBe("Appartement de 50\u00a0m² à Romainville");
    expect(
      screen.getByText(
        "Seine-Saint-Denis (93) · Vente au tribunal, audience le 20 octobre 2099 à 9 h 00",
      ),
    ).toBeTruthy();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });

  it("never gives two different sales the same heading", () => {
    const facts = {
      sale_venue_type: "tribunal",
      property_type: "apartment",
      app_surface_m2: 50,
      city: "Romainville",
      department: "93",
      sale_date: "2026-10-20T09:00:00+02:00",
    } as const;
    const first = renderPreview({ ...facts, id: "005a914d-563c-427b-88a4-740cbf851afb" });
    const firstHeading = screen.getByRole("heading", { level: 1 }).textContent;
    first.unmount();
    renderPreview(
      { ...facts, id: "7c1e22ab-563c-427b-88a4-740cbf851afb" },
      "7c1e22ab-563c-427b-88a4-740cbf851afb",
    );
    const secondHeading = screen.getByRole("heading", { level: 1 }).textContent;
    expect(firstHeading).not.toBe(secondHeading);
  });

  it("shows what the catalogue card shows, without an account", () => {
    renderPreview({
      sale_venue_type: "tribunal",
      sale_verification_status: "verified",
      property_type: "house",
      app_surface_m2: 92,
      rooms_count: 4,
      city: "Pau",
      department: "64",
      sale_date: "2026-10-20T07:30:00Z",
      tribunal: "TJ Pau",
      media: [{ type: "image", url: "https://example.test/property-photo.jpg" }],
    });
    const facts = screen.getByText("Type de bien").closest("dl")!;
    expect(facts.textContent).toContain("Maison");
    expect(facts.textContent).toContain("92 m²");
    expect(facts.textContent).toContain("4");
    expect(facts.textContent).toContain("Pau (64)");
    // La date et le tribunal sont dans la synthèse, sous la mise à prix.
    const summary = screen.getByRole("complementary", { name: "Synthèse de la vente" });
    expect(summary.textContent).toContain("20 octobre 2026 à 9 h 30");
    expect(summary.textContent).toContain("Tribunal judiciaire de Pau");
    expect(screen.getByRole("img", { name: /Photo du bien/ })).toBeTruthy();
  });

  it("écrit la commune comme le titre dans le fait « Lieu » et sous l'illustration", () => {
    renderPreview({
      property_type: "apartment",
      app_surface_m2: 50,
      city: "Aix-En-Provence",
      department: "13",
      media: null,
    });
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.firstChild?.textContent).toBe("Appartement de 50\u00a0m² à Aix-en-Provence");
    const place = screen.getByText("Lieu").nextElementSibling;
    expect(place?.textContent).toBe("Aix-en-Provence (13)");
    expect(document.querySelector("[class*=illustrationPlace]")?.textContent).toBe(
      "Aix-en-Provence",
    );
    expect(document.body.textContent).not.toContain("Aix-En-Provence");
  });

  it("leaves out what is unknown and never prints a midnight time", () => {
    renderPreview({
      property_type: "land",
      app_surface_m2: null,
      rooms_count: null,
      sale_date: "2026-10-23T00:00:00+00:00",
    });
    const facts = screen.getByText("Type de bien").closest("dl")!;
    expect(facts.textContent).not.toContain("Surface");
    expect(facts.textContent).not.toContain("Pièces");
    const summary = screen.getByRole("complementary", { name: "Synthèse de la vente" });
    expect(summary.textContent).toContain("23 octobre 2026");
    expect(summary.textContent).not.toMatch(/\d h \d{2}/);
    // Sans photo, aucune image ne passe pour une photo du bien : l'illustration du type, signalée.
    expect(screen.queryByRole("img", { name: /Photo du bien/ })).toBeNull();
    expect(screen.getByRole("img", { name: /^Illustration générique/ })).toBeTruthy();
  });

  it("says what the free account opens in two places only, not three or four", () => {
    const { container } = renderPreview({
      sale_venue_type: "tribunal",
      sale_verification_status: "verified",
      photo_count: 5,
      has_visit_dates: true,
      document_count: 3,
    });
    expect(screen.queryByText(/protège les informations/)).toBeNull();
    // Le bloc sous le prix, puis la comparaison des offres : plus la liste ni l'introduction.
    expect(screen.queryByText("Avec le compte gratuit, vous voyez aussi")).toBeNull();
    expect(container.textContent).not.toContain("Le compte Découverte est gratuit");
    expect(
      container.textContent?.match(
        /voir l’adresse, l’occupation, les photos et le niveau d’écart/g,
      ),
    ).toHaveLength(1);
    expect(container.textContent?.match(/Découverte · gratuit/g)).toHaveLength(1);
    // Le nombre de photos de l'annonce n'est dit qu'une fois, dans la galerie (maquette du
    // 06/11/2026), sans lien : l'invitation au compte est celle de la fiche de vente, à côté (N5).
    expect(container.textContent?.match(/5 photos/g)).toHaveLength(1);
    expect(screen.queryByRole("link", { name: /photos/ })).toBeNull();
  });

  describe("bloc d'inscription sous le prix", () => {
    /** L'inscription suit le prix et la date dans la fiche de vente, avant le lieu et les conditions. */
    const followsPrice = (block: HTMLElement) => {
      const price = within(screen.getByRole("complementary", { name: "Synthèse de la vente" }))
        .getByText(/^Mise à prix$|^Prix publié$/)
        .closest("[class*=priceBlock]")!;
      expect(price.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(price.parentElement).toBe(block.parentElement);
    };

    it("vient juste après le prix, avec la phrase, le bouton et la ligne d'accès commune", () => {
      renderPreview({ sale_venue_type: "tribunal", starting_price_eur: 59_000 });
      const block = screen.getByTestId("public-signup");
      expect(block.textContent).toContain(
        "Créez votre compte gratuit pour voir l’adresse, l’occupation, les photos et le niveau d’écart avec le marché de cette vente.",
      );
      expect(block.textContent).toContain(FREE_ACCESS_LINE);
      expect(within(block).getByRole("link", { name: /Créer mon compte gratuit/ })).toBeTruthy();
      followsPrice(block);
    });

    it("se place juste sous la date, avant le lieu, le type de vente et les conditions (P12)", () => {
      renderPreview({
        sale_venue_type: "tribunal",
        starting_price_eur: 59_000,
        sale_date: "2099-03-16T09:00:00+01:00",
      });
      // Panneau collant à partir de 1024 px : le bouton reste en vue sous la date d'audience ; le
      // lieu, le type de vente et « Pour enchérir » (avocat, frais) viennent après.
      const signup = screen.getByTestId("public-signup");
      const date = screen.getByText("Date de l’audience");
      const venue = screen.getByText("Type de vente");
      const bidding = screen.getByText("Pour enchérir");
      const lawyer = screen.getByTestId("public-lawyer-links");
      const follows = (a: Node, b: Node) =>
        Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
      expect(follows(date, signup)).toBe(true);
      for (const below of [venue, bidding, lawyer]) expect(follows(signup, below)).toBe(true);
      // Rien entre la date et l'inscription : la liste de la date est la voisine du bloc.
      const dateList = date.closest("dl")!;
      expect(dateList.nextElementSibling).toBe(signup);
      // La mise en garde de l'agenda reste sous la date.
      expect(dateList.textContent).toContain("à vérifier auprès de l’avocat poursuivant");
      expect(signup.parentElement).toBe(venue.closest("dl")?.parentElement);
    });

    it("sans date, l'inscription suit le prix, sans liste vide", () => {
      const { container } = renderPreview({ sale_venue_type: "tribunal", sale_date: null });
      expect(screen.queryByText("Date de l’audience")).toBeNull();
      const signup = screen.getByTestId("public-signup");
      expect(signup.previousElementSibling?.className).toContain("priceBlock");
      for (const list of container.querySelectorAll("dl")) {
        expect(list.children.length).toBeGreaterThan(0);
      }
    });

    it("n'ajoute aucun bouton ni lien sous le calcul : une seule invitation par écran (N5)", () => {
      renderPreview({ sale_venue_type: "tribunal", starting_price_eur: 59_000 });
      const teaser = screen
        .getByRole("heading", { name: "L’analyse de cette vente" })
        .closest("section")!;
      expect(within(teaser).queryAllByRole("link")).toHaveLength(0);
      expect(within(teaser).queryAllByRole("button")).toHaveLength(0);
      // Le bouton reste celui de la fiche de vente.
      expect(
        within(screen.getByTestId("public-signup")).getByRole("link", {
          name: /Créer mon compte gratuit/,
        }),
      ).toBeTruthy();
    });

    it("replie « Cette vente en clair » et garde l'explication dans la page", () => {
      renderPreview({ sale_venue_type: "tribunal", starting_price_eur: 59_000 });
      // Le titre est dans le <summary> (cliquable), en <span> : ni <h2> ni <div> dans un <summary>.
      const title = screen.getByText("Cette vente en clair");
      const fold = title.closest("details") as HTMLDetailsElement;
      expect(fold.open).toBe(false);
      const summary = fold.querySelector("summary")!;
      expect(summary.contains(title)).toBe(true);
      expect(title.tagName).toBe("SPAN");
      expect(summary.querySelector("h1, h2, h3, h4, h5, h6, div, p")).toBeNull();
      expect(within(fold).getByText(/Visible maintenant/)).toBeTruthy();
      // « Continuer ma recherche » reste hors du repli.
      const next = screen.getByRole("link", { name: "Continuer ma recherche" });
      expect(fold.contains(next)).toBe(false);
    });

    it("suit le prix aussi pour une vente notariale", () => {
      renderPreview({ sale_venue_type: "notary", starting_price_eur: 59_000 });
      followsPrice(screen.getByTestId("public-signup"));
    });

    it("dit « les autres photos » quand une photo est déjà visible, « les photos » sinon", () => {
      const withPhoto = renderPreview({
        sale_venue_type: "tribunal",
        media: [{ type: "image", url: "https://www.licitor.com/photo.jpg" }],
      } as Partial<AuctionSale>);
      const text = screen.getByTestId("public-signup").textContent ?? "";
      expect(text).toContain(
        "voir l’adresse, l’occupation, les autres photos et le niveau d’écart avec le marché",
      );
      expect(text).not.toContain("les photos et le niveau");
      expect(text).not.toContain("fourchette");
      withPhoto.unmount();
      renderPreview({ sale_venue_type: "tribunal" });
      expect(screen.getByTestId("public-signup").textContent).toContain(
        "voir l’adresse, l’occupation, les photos et le niveau d’écart avec le marché",
      );
    });

    it("dit « Vérification de votre compte… » à la place du bouton quand une session est détectée", () => {
      const { container } = renderPreview({ sale_venue_type: "tribunal" }, "sale-1", true);
      const block = screen.getByTestId("public-signup");
      expect(within(block).getByRole("status").textContent).toBe("Vérification de votre compte…");
      expect(screen.queryByRole("link", { name: /Créer mon compte gratuit/ })).toBeNull();
      expect(container.textContent).not.toContain(FREE_ACCESS_LINE);
      // La suite de la recherche reste proposée.
      expect(screen.getByRole("link", { name: "Continuer ma recherche" })).toBeTruthy();
    });
  });

  describe("avocat, frais, source et signalement", () => {
    const SALE = "4655881c-249d-4eab-beba-f2624d8a1af0";

    it("« Avocat obligatoire » renvoie vers /avocats de la vente et vers le simulateur de frais", () => {
      renderPreview({ sale_venue_type: "tribunal" }, SALE);
      const links = screen.getByTestId("public-lawyer-links");
      expect(links.parentElement?.textContent).toContain("Avocat obligatoire pour enchérir");
      expect(
        within(links).getByRole("link", { name: "Trouver un avocat" }).getAttribute("href"),
      ).toBe(`/avocats?saleId=${SALE}`);
      expect(
        within(links)
          .getByRole("link", { name: /Estimer les frais/ })
          .getAttribute("href"),
      ).toBe("/simulateur-frais-encheres");
    });

    it("donne 44 px de cible à « Trouver un avocat » et au lien du tribunal (repasse n° 20)", async () => {
      const { readFileSync } = await import("node:fs");
      const css = readFileSync("src/components/SalePublicPreview.module.css", "utf8");
      const rule = css.slice(css.indexOf(".factLinks a,\n.factLink {"));
      expect(rule.slice(0, rule.indexOf("}"))).toContain("min-height: 44px;");
    });

    it("n'ajoute aucun lien d'avocat pour une vente chez le notaire", () => {
      renderPreview({ sale_venue_type: "notary" });
      expect(screen.queryByTestId("public-lawyer-links")).toBeNull();
    });

    it("« Signaler une erreur sur cette fiche » ouvre /contact prérempli avec la vente et la rubrique", () => {
      renderPreview({ sale_venue_type: "tribunal" }, SALE);
      const link = screen.getByRole("link", { name: "Signaler une erreur sur cette fiche" });
      expect(link.getAttribute("href")).toBe(`/contact?sujet=erreur&vente=${SALE}&rubrique=fiche`);
    });

    it("nomme la source de l'annonce près des faits, et seulement quand elle est connue", () => {
      const { unmount } = renderPreview({
        sale_venue_type: "tribunal",
        source_label: "Licitor",
      });
      const note = screen.getByTestId("public-source-note");
      expect(note.textContent).toContain("Source de l’annonce : Licitor.");
      // Dans la section « Le bien », sous les faits et la description (maquette du 06/11/2026).
      const property = screen.getByRole("region", { name: "Le bien" });
      expect(property.contains(note)).toBe(true);
      const facts = within(property).getByText("Type de bien").closest("dl")!;
      expect(facts.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      unmount();
      renderPreview({ sale_venue_type: "tribunal" });
      expect(screen.getByTestId("public-source-note").textContent).not.toContain("Source de");
      expect(
        screen.getByRole("link", { name: "Signaler une erreur sur cette fiche" }),
      ).toBeTruthy();
    });
  });

  describe("alerte du secteur", () => {
    it("propose l'alerte du département de la vente, avec retour à la page de confirmation", () => {
      renderPreview({ sale_venue_type: "tribunal", department: "64" });
      const block = screen.getByTestId("public-sector-alert");
      const link = within(block).getByRole("link", {
        name: "Recevoir les nouvelles ventes de ce secteur",
      });
      expect(link.getAttribute("href")).toBe(
        "/login?redirect=%2Falertes%2Fcreer%3Fdepartment%3D64&mode=investor&reason=alerte",
      );
    });

    it("n'en propose pas sans département, ni pendant la vérification du compte", () => {
      renderPreview({ sale_venue_type: "tribunal", department: null });
      expect(screen.queryByTestId("public-sector-alert")).toBeNull();
      cleanup();
      renderPreview({ sale_venue_type: "tribunal", department: "64" }, "sale-1", true);
      expect(screen.queryByTestId("public-sector-alert")).toBeNull();
    });
  });

  describe("écart au marché en trois bandes", () => {
    it.each([
      ["under", "Mise à prix inférieure à la fourchette des ventes comparables"],
      ["near", "Mise à prix dans la fourchette des ventes comparables"],
      ["above", "Mise à prix au-dessus de la fourchette des ventes comparables"],
    ] as const)("annonce la bande %s sous la mise à prix, sans chiffre", (band, label) => {
      renderPreview({
        sale_venue_type: "tribunal",
        starting_price_eur: 59_000,
        market_gap_band: band,
      });
      const note = screen.getByTestId("market-gap-band");
      expect(note.textContent).toContain(label);
      expect(note.getAttribute("data-band")).toBe(band);
      // Rien de chiffré : ni pourcentage, ni valeur estimée, ni fourchette.
      expect(note.textContent).not.toMatch(/\d/);
      expect(note.textContent).toContain("indicatif");
      expect(note.textContent).toContain("Ne remplace ni une visite ni l’avis d’un professionnel");
      expect(note.textContent).toContain("prix d’adjudication peut être très différent");
      expect(note.textContent).toContain(
        "Aux enchères, la mise à prix est volontairement basse : le prix final est souvent bien supérieur.",
      );
      expect(note.textContent).toContain(
        "DVF (base des ventes immobilières déclarées aux notaires)",
      );
      // Le libellé est exclu des extraits de recherche.
      expect(note.querySelector("[data-nosnippet]")?.textContent).toBe(label);
      // Sous le prix, dans le même bloc : l'inscription le suit toujours, dans la synthèse.
      const priceBlock = screen.getByText("Prix de départ, hors frais").parentElement!;
      expect(priceBlock.contains(note)).toBe(true);
      const signup = screen.getByTestId("public-signup");
      expect(priceBlock.parentElement).toBe(signup.parentElement);
      expect(
        priceBlock.compareDocumentPosition(signup) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it("renvoie à la page de méthode", () => {
      renderPreview({ sale_venue_type: "tribunal", market_gap_band: "near" });
      const link = within(screen.getByTestId("market-gap-band")).getByRole("link", {
        name: "Comment est calculé ce repère ?",
      });
      expect(link.getAttribute("href")).toBe("/methode-ecart-marche");
    });

    it("dit que l'estimation n'est pas assez fiable plutôt que de deviner", () => {
      renderPreview({ sale_venue_type: "tribunal", market_gap_band: "insufficient" });
      const note = screen.getByTestId("market-gap-band");
      expect(note.textContent).toContain(
        "Pas assez de ventes comparables fiables pour situer cette mise à prix",
      );
      expect(note.textContent).not.toMatch(/nettement|proche|au-dessus/);
      expect(note.textContent).not.toContain("volontairement basse");
    });

    it.each([
      [
        "insufficient_surface",
        "Surface du bien inconnue : pas de comparaison possible avec les ventes du secteur",
      ],
      [
        "insufficient_type",
        "Type de bien non pris en charge par la comparaison avec les ventes du secteur",
      ],
    ] as const)("sépare la raison d'insuffisance %s", (band, label) => {
      renderPreview({ sale_venue_type: "tribunal", market_gap_band: band });
      const note = screen.getByTestId("market-gap-band");
      expect(note.textContent).toContain(label);
      expect(note.textContent).not.toContain("Pas assez de ventes comparables fiables");
      expect(note.textContent).not.toContain("volontairement basse");
    });

    it("dit « bien occupé » à la place de « inférieure à la fourchette »", () => {
      renderPreview({ sale_venue_type: "tribunal", market_gap_band: "occupied" });
      const note = screen.getByTestId("market-gap-band");
      expect(note.textContent).toContain(
        "Bien occupé : la comparaison avec les ventes de biens libres n'est pas pertinente",
      );
      expect(note.textContent).not.toMatch(/inférieure|fourchette|volontairement basse/);
      expect(
        within(note).getByRole("link", { name: "Comment est calculé ce repère ?" }),
      ).toBeTruthy();
    });

    it("dit « occupation non précisée » sans bande ni phrase sur la mise à prix basse", () => {
      renderPreview({ sale_venue_type: "tribunal", market_gap_band: "occupancy_unknown" });
      const note = screen.getByTestId("market-gap-band");
      expect(note.textContent).toContain(
        "Occupation du bien non précisée : la comparaison avec les ventes de biens libres ne peut pas être située",
      );
      expect(note.textContent).not.toMatch(/inférieure|dans la fourchette|volontairement basse/);
      expect(
        within(note).getByRole("link", { name: "Comment est calculé ce repère ?" }),
      ).toBeTruthy();
    });

    it("dit qu'une vente aux droits partiels mentionnés n'a pas de repère, et n'en promet pas", () => {
      renderPreview({ sale_venue_type: "tribunal", market_gap_band: "partial_rights" });
      const note = screen.getByTestId("market-gap-band");
      expect(note.textContent).toContain(
        "L’annonce mentionne une nue-propriété, un usufruit ou une quote-part : pas de repère marché, car il est calculé pour une pleine propriété",
      );
      expect(note.textContent).not.toMatch(/fourchette|volontairement basse/);
      expect(screen.getByTestId("public-signup").textContent).toContain(
        "Créez votre compte gratuit pour voir l’adresse, l’occupation et les photos de cette vente.",
      );
    });

    describe("occupation et écart à l'inscription quand la bande dit l'occupation", () => {
      const signupText = () => screen.getByTestId("public-signup").textContent ?? "";
      const PROMISE =
        "Créez votre compte gratuit pour voir l’adresse, l’occupation, les photos et le niveau d’écart avec le marché de cette vente.";
      // Bien occupé : le compte promet le détail de l'occupation. Occupation inconnue : la phrase
      // courte. Le compte retient l'écart pour ces deux biens (`marketGapWithheldReason`).
      it.each([
        [
          "occupied",
          "Créez votre compte gratuit pour voir l’adresse, le détail de l’occupation et les photos de cette vente.",
        ],
        [
          "occupancy_unknown",
          "Créez votre compte gratuit pour voir l’adresse et les photos de cette vente.",
        ],
      ] as const)("bande %s affichée : l'écart sort de la liste du compte", (band, sentence) => {
        renderPreview({ sale_venue_type: "tribunal", market_gap_band: band });
        expect(screen.getByTestId("market-gap-band").getAttribute("data-band")).toBe(band);
        expect(signupText()).toContain(sentence);
        expect(signupText()).not.toContain("l’adresse, l’occupation");
        expect(signupText()).not.toContain("écart");
        expect(signupText()).not.toContain("marché");
      });

      it.each([
        "under",
        "near",
        "above",
        "insufficient",
        "insufficient_surface",
        "insufficient_type",
        null,
      ] as const)("bande %s : le texte d'inscription reste inchangé", (band) => {
        renderPreview({ sale_venue_type: "tribunal", market_gap_band: band });
        expect(signupText()).toContain(PROMISE);
      });

      it("bande « bien occupé » non affichée (vente passée, sans mise à prix) : l'occupation reste promise", () => {
        const past = renderPreview({
          sale_venue_type: "tribunal",
          sale_date: "2020-03-12T09:00:00+00:00",
          market_gap_band: "occupied",
        });
        expect(screen.queryByTestId("market-gap-band")).toBeNull();
        expect(signupText()).toContain(PROMISE);
        past.unmount();
        renderPreview({
          sale_venue_type: "tribunal",
          starting_price_eur: null,
          market_gap_band: "occupied",
        });
        expect(screen.queryByTestId("market-gap-band")).toBeNull();
        expect(signupText()).toContain(PROMISE);
      });

      it.each([
        [
          "occupied",
          "Créez votre compte gratuit pour voir l’adresse, le détail de l’occupation et les autres photos de cette vente.",
        ],
        [
          "occupancy_unknown",
          "Créez votre compte gratuit pour voir l’adresse et les autres photos de cette vente.",
        ],
      ] as const)(
        "bande %s avec une photo visible : retire l'écart, garde « les autres photos »",
        (band, sentence) => {
          renderPreview({
            sale_venue_type: "tribunal",
            market_gap_band: band,
            media: [{ type: "image", url: "https://example.test/photo.jpg" }],
          });
          expect(signupText()).toContain(sentence);
          expect(signupText()).not.toContain("écart");
        },
      );

      it("vraie bande avec une photo visible : la phrase reste inchangée", () => {
        renderPreview({
          sale_venue_type: "tribunal",
          market_gap_band: "under",
          media: [{ type: "image", url: "https://example.test/photo.jpg" }],
        });
        expect(signupText()).toContain(
          "Créez votre compte gratuit pour voir l’adresse, l’occupation, les autres photos et le niveau d’écart avec le marché de cette vente.",
        );
      });
    });

    it("n'affiche rien sans bande, ni sans mise à prix", () => {
      const absent = renderPreview({ sale_venue_type: "tribunal" });
      expect(screen.queryByTestId("market-gap-band")).toBeNull();
      absent.unmount();
      const noPrice = renderPreview({
        sale_venue_type: "tribunal",
        starting_price_eur: null,
        market_gap_band: "near",
      });
      expect(screen.queryByTestId("market-gap-band")).toBeNull();
      noPrice.unmount();
      renderPreview({ sale_venue_type: "tribunal", market_gap_band: null });
      expect(screen.queryByTestId("market-gap-band")).toBeNull();
    });

    it("garde le chiffre pour le compte : la ligne d'aperçu parle d'écart chiffré", () => {
      // Avec un plafond promis (vente au tribunal), les ventes comparables restent une ligne réservée du
      // calcul, et l'écart chiffré n'en est pas une : la valeur estimée le porte.
      const tribunal = renderPreview({ sale_venue_type: "tribunal", market_gap_band: "near" });
      const withCeiling = screen.getByRole("region", { name: "L’analyse de cette vente" });
      expect(withCeiling.textContent).toContain("Ventes comparables du secteur");
      expect(withCeiling.textContent).not.toContain("Écart chiffré avec la mise à prix");
      tribunal.unmount();
      // Sans plafond promis (vente domaniale), l'analyse nomme l'écart chiffré et les comparables.
      renderPreview({ sale_venue_type: "state", market_gap_band: "near" });
      const teaser = screen.getByRole("region", { name: "L’analyse de cette vente" });
      expect(teaser.textContent).toContain("Écart chiffré avec la mise à prix");
      expect(teaser.textContent).toContain("Ventes comparables du secteur");
    });

    it("n'a pas de défaut d'accessibilité", async () => {
      const { container } = renderPreview({
        sale_venue_type: "tribunal",
        market_gap_band: "under",
      });
      const result = await axe(container, { rules: { "color-contrast": { enabled: false } } });
      expect(result.violations.map(({ id, help }) => ({ id, help }))).toEqual([]);
    });
  });

  it("garde le h1 et expose un fil d'Ariane cohérent avec le JSON-LD (Accueil, Ventes, le département, la vente)", () => {
    renderPreview({
      sale_venue_type: "tribunal",
      property_type: "apartment",
      app_surface_m2: 50,
      city: "Romainville",
      department: "93",
      sale_date: "2026-10-20T09:00:00+02:00",
    });
    const nav = screen.getByRole("navigation", { name: "Fil d’Ariane" });
    const items = Array.from(nav.querySelectorAll("li"));
    expect(items.map((item) => item.textContent)).toEqual([
      "Accueil",
      "Ventes",
      "Seine-Saint-Denis",
      screen.getByRole("heading", { level: 1 }).firstChild?.textContent,
    ]);
    expect(nav.querySelector('a[href="/"]')?.textContent).toBe("Accueil");
    expect(nav.querySelector('a[href="/sales"]')?.textContent).toBe("Ventes");
    expect(nav.querySelector('[aria-current="page"]')).toBe(items[3].firstElementChild);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });

  it("« Retour aux ventes » revient à la recherche d'origine, sur la carte de cette vente", () => {
    renderPreview(
      { id: "7c1e22ab-563c-427b-88a4-740cbf851afb" },
      "7c1e22ab",
      false,
      "/sales?city=Lyon&page=2",
    );
    expect(screen.getByRole("link", { name: /Retour aux ventes/ }).getAttribute("href")).toBe(
      "/sales?city=Lyon&page=2#sale-card-7c1e22ab-563c-427b-88a4-740cbf851afb",
    );
  });

  it("ouverte depuis la recherche : vente précédente et suivante, absentes du HTML du serveur", async () => {
    const returnTo = "/sales?city=Lyon&page=2";
    const [previousId, id, nextId] = [1, 2, 3].map(
      (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    );
    rememberSearchTrail({ returnTo, saleIds: [previousId, id, nextId], offset: 24, total: 60 });
    window.history.replaceState(null, "", `/sales/${id}?from=${encodeURIComponent(returnTo)}`);
    const recoverable: unknown[] = [];
    try {
      const element = (
        <SalePublicPreview saleId={id} returnTo={returnTo} preview={{ id } as AuctionSale} />
      );
      const html = renderToString(element);
      expect(html).not.toContain("votre recherche");
      const container = document.createElement("div");
      document.body.appendChild(container);
      container.innerHTML = html;
      await act(async () => {
        hydrateRoot(container, element, { onRecoverableError: (error) => recoverable.push(error) });
      });
      expect(recoverable).toEqual([]);
      const nav = within(container).getByRole("navigation", { name: "Ventes de votre recherche" });
      expect(nav.textContent).toContain("26 sur 60 dans votre recherche");
      expect(
        within(nav)
          .getByRole("link", { name: "Vente précédente de votre recherche" })
          .getAttribute("href"),
      ).toBe(`/sales/${previousId}?from=%2Fsales%3Fcity%3DLyon%26page%3D2`);
      container.remove();
    } finally {
      window.sessionStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("arrivée directe sur la fiche : aucune navigation dans la recherche", () => {
    renderPreview({ id: "sale-1" }, "sale-1", false, "/sales?city=Lyon");
    expect(screen.queryByRole("navigation", { name: "Ventes de votre recherche" })).toBeNull();
  });

  it("nomme la page d'origine dans le lien de retour (tribunal, audiences, carte)", () => {
    const cases = [
      ["/tribunaux/justice-tj-1-93", "Retour au tribunal", "/tribunaux/justice-tj-1-93"],
      ["/audiences-a-venir", "Retour aux audiences", "/audiences-a-venir"],
      ["/sales?city=Lyon&map=true", "Retour à la carte", null],
    ] as const;
    for (const [from, label, href] of cases) {
      const { unmount } = renderPreview({ id: "sale-1" }, "sale-1", false, from);
      const link = screen.getByRole("link", { name: new RegExp(label) });
      if (href) expect(link.getAttribute("href")).toBe(href);
      else expect(link.getAttribute("href")).toContain("/sales?city=Lyon&map=true#sale-card-");
      unmount();
    }
  });

  it("annonce aux lecteurs d'écran que les valeurs réservées sont masquées, et ce qui les ouvre", () => {
    renderPreview({ sale_venue_type: "tribunal", starting_price_eur: 80_000 });
    const teaser = screen.getByRole("region", { name: "L’analyse de cette vente" });
    const reserved = Array.from(teaser.querySelectorAll("[data-cascade-line='reserved'] dd"));
    // Valeur estimée, comparables, marge, coût total maximal, frais, plafond : jamais avec le seul compte
    // gratuit.
    expect(reserved).toHaveLength(6);
    for (const row of reserved) {
      expect(row.querySelector(".sr-only")?.textContent).toBe(
        "Valeur masquée, visible avec l’offre Analyse, ou avec un déblocage",
      );
      // Ni barre floutée, ni chiffre : la ligne est nommée, sa valeur n'existe pas dans la page.
      expect(row.textContent).not.toMatch(/\d/);
      expect(row.querySelector("[data-nosnippet]")).toBeNull();
    }
  });

  describe("calcul en cascade (N5) : lignes publiques remplies, lignes réservées nommées", () => {
    const TRIBUNAL_FEES = {
      stepLabel: "Frais de la vente",
      amount: 12_345,
      preliminaryFees: 5_000,
      lawyerFees: 1_500,
    };
    const lines = () =>
      Array.from(
        screen
          .getByRole("region", { name: "L’analyse de cette vente" })
          .querySelectorAll("[data-cascade-line]"),
      ).map((row) => [
        row.getAttribute("data-cascade-line"),
        row.querySelector("dt")?.textContent,
        row.querySelector("[class*=cascadeValue]")?.textContent?.replace(/[\u202f\u00a0]/g, " ") ??
          null,
      ]);

    it("remplit la mise à prix et les frais à la mise à prix, puis nomme les lignes du plafond", () => {
      render(
        <SalePublicPreview
          saleId="sale-1"
          returnTo="/sales"
          startingPriceFees={TRIBUNAL_FEES}
          preview={
            { id: "sale-1", sale_venue_type: "tribunal", starting_price_eur: 80_000 } as AuctionSale
          }
        />,
      );
      expect(lines()).toEqual([
        ["public", "Mise à prix", "80 000 €"],
        ["public", "Frais de la vente estimés à la mise à prix", "12 345 €"],
        ["reserved", "Valeur estimée du bien", null],
        ["reserved", "Ventes comparables du secteur", null],
        ["reserved", "Marge de sécurité", null],
        ["reserved", "Coût total maximal", null],
        ["reserved", "Frais de la vente", null],
        ["reserved", "Enchère plafond (simulation)", null],
      ]);
    });

    it("dit sous les frais les hypothèses comptées par le serveur, avec le lien du simulateur", () => {
      render(
        <SalePublicPreview
          saleId="sale-1"
          returnTo="/sales"
          startingPriceFees={TRIBUNAL_FEES}
          preview={
            { id: "sale-1", sale_venue_type: "tribunal", starting_price_eur: 80_000 } as AuctionSale
          }
        />,
      );
      const row = screen
        .getByRole("region", { name: "L’analyse de cette vente" })
        .querySelector("[data-cascade-line='public']:nth-child(2) dd");
      expect(row?.textContent?.replace(/[\u202f\u00a0]/g, " ")).toBe(
        "12 345 €dont 5 000 € de frais préalables et 1 500 € d’honoraires supposés ; le montant réel figure dans le cahier des conditions de vente. Simulateur de frais",
      );
      expect(
        within(row as HTMLElement)
          .getByRole("link", { name: "Simulateur de frais" })
          .getAttribute("href"),
      ).toBe("/simulateur-frais-encheres");
    });

    it("ne cite que les hypothèses que le régime compte, et aucune phrase sans hypothèse", () => {
      const preliminaryOnly = render(
        <SalePublicPreview
          saleId="sale-1"
          returnTo="/sales"
          startingPriceFees={{ ...TRIBUNAL_FEES, lawyerFees: 0 }}
          preview={
            { id: "sale-1", sale_venue_type: "tribunal", starting_price_eur: 80_000 } as AuctionSale
          }
        />,
      );
      expect(
        preliminaryOnly.container
          .querySelector("[class*=cascadeHypotheses]")
          ?.textContent?.replace(/[\u202f\u00a0]/g, " "),
      ).toBe(
        "dont 5 000 € de frais préalables supposés ; le montant réel figure dans le cahier des conditions de vente. Simulateur de frais",
      );
      preliminaryOnly.unmount();

      // Vente notariale : ni frais préalables ni avocat dans le calcul, donc ni phrase ni lien.
      const notary = render(
        <SalePublicPreview
          saleId="sale-1"
          returnTo="/sales"
          startingPriceFees={{
            stepLabel: "Frais de l’opération",
            amount: 9_876,
            preliminaryFees: 0,
            lawyerFees: 0,
          }}
          preview={
            { id: "sale-1", sale_venue_type: "notary", starting_price_eur: 80_000 } as AuctionSale
          }
        />,
      );
      expect(lines()[1]).toEqual([
        "public",
        "Frais de l’opération estimés à la mise à prix",
        "9 876 €",
      ]);
      expect(notary.container.querySelector("[class*=cascadeHypotheses]")).toBeNull();
      const teaser = screen.getByRole("region", { name: "L’analyse de cette vente" });
      expect(within(teaser).queryByRole("link", { name: "Simulateur de frais" })).toBeNull();
      expect(teaser.textContent).not.toContain("supposés");
    });

    it("nomme la ligne des frais sans trancher le régime tant que le mode de la vente notariale est inconnu", () => {
      const reservedLabels = () =>
        lines()
          .filter(([status]) => status === "reserved")
          .map(([, label]) => label);
      const unknown = renderPreview({ sale_venue_type: "notary", starting_price_eur: 80_000 });
      expect(reservedLabels()).toContain("Frais de la vente ou de l’opération");
      expect(reservedLabels()).not.toContain("Frais de la vente");
      unknown.unmount();

      // Un seul régime notarial ouvert : son libellé.
      const online = render(
        <SalePublicPreview
          saleId="sale-1"
          returnTo="/sales"
          openFeeRegimes={["tribunal", "notary_online"]}
          preview={
            { id: "sale-1", sale_venue_type: "notary", starting_price_eur: 80_000 } as AuctionSale
          }
        />,
      );
      expect(reservedLabels()).toContain("Frais de l’opération");
      online.unmount();

      // Vente au tribunal sans mise à prix : le régime est connu, son libellé.
      renderPreview({ sale_venue_type: "tribunal", starting_price_eur: null });
      expect(reservedLabels()).toContain("Frais de la vente");
    });

    it("sans frais calculés par le serveur, n'invente aucun montant : la ligne n'est pas affichée", () => {
      renderPreview({ sale_venue_type: "tribunal", starting_price_eur: 80_000 });
      expect(lines().filter(([status]) => status === "public")).toEqual([
        ["public", "Mise à prix", "80 000 €"],
      ]);
    });

    it("sans mise à prix publiée, la ligne dit « À confirmer »", () => {
      renderPreview({ sale_venue_type: "tribunal", starting_price_eur: null });
      expect(lines()[0]).toEqual(["public", "Mise à prix", "À confirmer"]);
    });

    it("sans plafond promis (vente domaniale), nomme seulement les lignes de l'analyse", () => {
      renderPreview({ sale_venue_type: "state", starting_price_eur: 80_000 });
      expect(lines()).toEqual([
        ["reserved", "Valeur estimée du bien", null],
        ["reserved", "Écart chiffré avec la mise à prix", null],
        ["reserved", "Ventes comparables du secteur", null],
      ]);
    });

    it("ne met dans le HTML du serveur que les montants publics", () => {
      const html = renderToString(
        <SalePublicPreview
          saleId="sale-1"
          returnTo="/sales"
          startingPriceFees={TRIBUNAL_FEES}
          preview={
            { id: "sale-1", sale_venue_type: "tribunal", starting_price_eur: 80_000 } as AuctionSale
          }
        />,
      );
      const amounts = [...html.matchAll(/(\d[\d\s\u202f\u00a0]*)\u20ac/g)].map((match) =>
        match[1].replace(/[\s\u202f\u00a0]/g, ""),
      );
      // La mise à prix, les frais à la mise à prix et leurs hypothèses par défaut, publiques.
      expect(new Set(amounts)).toEqual(new Set(["80000", "12345", "5000", "1500"]));
    });
  });

  it("reprend les points à vérifier sous l'ancre #points-a-verifier, sans l'occupation", () => {
    renderPreview({
      sale_venue_type: "tribunal",
      sale_date: "2099-01-20T08:30:00+00:00",
      app_surface_m2: null,
      occupancy_status: null,
    });
    const section = screen.getByRole("region", { name: "1 point à vérifier" });
    expect(section.id).toBe("points-a-verifier");
    expect(section.textContent).toContain("Surface non communiquée dans l’annonce");
    expect(section.textContent).not.toContain("Occupation");
  });

  it("n'ajoute aucun bloc de points quand l'aperçu n'en laisse aucun ouvert", () => {
    renderPreview({ sale_venue_type: "tribunal", app_surface_m2: 60 });
    expect(document.getElementById("points-a-verifier")).toBeNull();
  });

  it("vente à date passée : pas de bouton d'agenda, pas de bande d'écart", () => {
    renderPreview({
      sale_venue_type: "tribunal",
      sale_date: "2020-03-12T09:00:00+00:00",
      market_gap_band: "under",
    });
    expect(screen.queryByRole("button", { name: "Ajouter à mon agenda" })).toBeNull();
    expect(screen.queryByTestId("market-gap-band")).toBeNull();
  });

  describe("vente reportée, annulée ou passée : le même statut que la fiche d'un compte", () => {
    const hearing = {
      sale_venue_type: "tribunal",
      sale_date: "2099-03-12T09:30:00+01:00",
      market_gap_band: "under",
    } as const;
    const postponedTo = { ...hearing, status: "postponed", postponed_new_date: hearing.sale_date };

    it.each([
      [
        "Vente reportée au 12 mars 2099",
        postponedTo,
        "Faites confirmer la nouvelle date par l’organisateur.",
      ],
      [
        "Vente reportée · nouvelle date à confirmer",
        { ...hearing, status: "postponed" },
        "L’ancienne date ne vaut plus. Faites confirmer la nouvelle par l’organisateur.",
      ],
      [
        "Vente annulée",
        { ...hearing, status: "cancelled" },
        "Il n’y a rien à préparer pour cette vente.",
      ],
      [
        "Date de vente passée · résultat à confirmer",
        { ...hearing, sale_date: "2020-03-12T09:00:00+00:00" },
        "Il n’y a plus rien à préparer pour cette vente.",
      ],
    ])("« %s » en tête et dans la fiche de vente, sans agenda ni plafond", (status, sale, text) => {
      const { container } = renderPreview(sale as Partial<AuctionSale>);
      expect(container.querySelector("header")?.textContent).toContain(
        `Vente au tribunal · ${status}`,
      );
      expect(screen.getByTestId("public-sale-over").textContent).toBe(`${status}${text}`);
      expect(screen.queryByRole("button", { name: "Ajouter à mon agenda" })).toBeNull();
    });

    it("ne montre l'ancienne date nulle part quand la nouvelle est à confirmer", () => {
      const { container } = renderPreview({ ...hearing, status: "postponed" });
      expect(container.innerHTML).not.toMatch(/12 mars|12\/03|2099/);
      // Reportée, la vente garde son repère de marché.
      expect(screen.getByTestId("market-gap-band")).toBeTruthy();
    });

    it("porte le statut d'une vente reportée dès le HTML du serveur", () => {
      const sale = { id: "sale-1", ...postponedTo } as unknown as AuctionSale;
      expect(
        renderToString(<SalePublicPreview saleId="sale-1" returnTo="/sales" preview={sale} />),
      ).toContain("Vente reportée au 12 mars 2099");
    });

    it("hors du tribunal, sans calendrier servi, une date passée peut n'être que l'ouverture", () => {
      const { container } = renderPreview({ sale_date: "2020-03-12T09:00:00+00:00" });
      expect(screen.getByTestId("past-sale-date").textContent).toBe("Date de vente passée");
      expect(container.textContent).not.toMatch(/résultat à confirmer|rien à préparer/);
    });

    it("hors du tribunal, un créneau écarté mais pas fini tait aussi l'avis", () => {
      const { container } = renderPreview({
        sale_date: "2020-03-12T09:00:00+00:00",
        sale_procedure: {
          sale_window: {
            opens_at: "2099-03-01T09:00:00+00:00",
            closes_at: "2099-03-20T11:00:00+00:00",
          },
          sale_session: null,
        },
      } as unknown as Partial<AuctionSale>);
      expect(container.textContent).not.toMatch(/résultat à confirmer|rien à préparer/);
    });

    describe("vente ouverte aux offres plusieurs jours", () => {
      const offers = {
        sale_date: "2020-03-12T09:00:00+00:00",
        sale_procedure: {
          sale_window: {
            opens_at: "2020-03-12T09:00:00+00:00",
            closes_at: "2099-03-20T11:00:00+00:00",
          },
          sale_session: null,
        },
      } as unknown as Partial<AuctionSale>;

      it("offres en cours : la clôture partout, jamais une date passée", () => {
        const { container } = renderPreview(offers);
        expect(container.querySelector("header")?.textContent).toContain(
          "Vente chez le notaire · clôture le 20 mars 2099 à 12 h 00",
        );
        expect(container.textContent).toContain("Date annoncéeClôture le 20 mars 2099 à 12 h 00");
        expect(container.textContent).toContain("mise à prix · clôture le 20 mars 2099");
        expect(container.innerHTML).not.toMatch(/passée|mars 2020/);
      });

      it("offres closes : la clôture, et le statut de la fiche d'un compte", () => {
        const window = {
          opens_at: "2020-03-12T09:00:00+00:00",
          closes_at: "2020-03-20T11:00:00+00:00",
        };
        const { container } = renderPreview({
          ...offers,
          sale_procedure: { sale_window: window, sale_session: null },
        } as unknown as Partial<AuctionSale>);
        expect(container.textContent).toContain("Clôture le 20 mars 2020 à 12 h 00");
        expect(screen.getByTestId("public-sale-over").textContent).toBe(
          "Date de vente passée · résultat à confirmerIl n’y a plus rien à préparer pour cette vente.",
        );
      });

      it("reportée puis ouverte : la nouvelle date vaut jusqu'à la clôture", () => {
        const { container } = renderPreview({
          ...offers,
          status: "postponed",
          postponed_new_date: offers.sale_date,
        });
        expect(screen.getByTestId("public-sale-over").textContent).toBe(
          "Vente reportée, clôture le 20 mars 2099Faites confirmer la nouvelle date par l’organisateur.",
        );
        expect(container.textContent).toContain("Clôture le 20 mars 2099 à 12 h 00");
      });
    });
  });

  it("calcule la mention « date passée » après montage : le rendu serveur ne la porte jamais", () => {
    const html = renderToString(
      <SalePublicPreview
        saleId="sale-1"
        returnTo="/sales"
        preview={
          {
            id: "sale-1",
            sale_venue_type: "tribunal",
            sale_date: "2020-03-12T09:00:00+00:00",
            starting_price_eur: 59_000,
            market_gap_band: "under",
          } as AuctionSale
        }
      />,
    );
    expect(html).not.toContain("Date de vente passée");
    expect(html).not.toContain("public-sale-over");
  });

  it("s'hydrate sans différence quand le jour de la vente passe entre le serveur et le navigateur", async () => {
    vi.useFakeTimers();
    const recoverable: unknown[] = [];
    try {
      const sale = {
        id: "sale-1",
        sale_venue_type: "tribunal",
        // 12 mars 2026, 12 h à Paris.
        sale_date: "2026-03-12T11:00:00+00:00",
        starting_price_eur: 59_000,
      } as AuctionSale;
      const element = <SalePublicPreview saleId="sale-1" returnTo="/sales" preview={sale} />;
      // Le serveur rend le soir du 12 mars (23 h 59 à Paris) : la vente n'est pas passée.
      vi.setSystemTime(new Date("2026-03-12T22:59:00Z"));
      const container = document.createElement("div");
      document.body.appendChild(container);
      container.innerHTML = renderToString(element);
      expect(container.querySelector("[data-testid=public-sale-over]")).toBeNull();
      // Le navigateur hydrate le lendemain (minuit passé) : la mention apparaît, sans erreur d'hydratation.
      vi.setSystemTime(new Date("2026-03-12T23:01:00Z"));
      await act(async () => {
        hydrateRoot(container, element, { onRecoverableError: (error) => recoverable.push(error) });
      });
      expect(container.querySelector("[data-testid=public-sale-over]")?.textContent).toContain(
        "Date de vente passée",
      );
      // Aucune différence entre le HTML du serveur et le premier rendu du navigateur.
      expect(recoverable).toEqual([]);
      container.remove();
    } finally {
      vi.useRealTimers();
    }
  });

  it("garde l'agenda et la bande d'écart d'une vente à venir, sans signal de date passée", () => {
    renderPreview({
      sale_venue_type: "tribunal",
      sale_date: "2099-01-20T08:30:00+00:00",
      market_gap_band: "under",
    });
    expect(screen.queryByTestId("past-sale-date")).toBeNull();
    expect(screen.getByRole("button", { name: "Ajouter à mon agenda" })).toBeTruthy();
    expect(screen.getByTestId("market-gap-band")).toBeTruthy();
  });

  it("donne leur définition à « mise à prix » et à « adjudication »", () => {
    renderPreview({ sale_venue_type: "tribunal" });
    expect(screen.getByRole("button", { name: "Définition : mise à prix" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Définition : adjudication" })).toBeTruthy();
  });

  it("n'annonce pas « Mise à prix » comme terme à définir pour une cession de l'État", () => {
    renderPreview({ sale_venue_type: "state", starting_price_eur: 10_000 });
    expect(screen.queryByRole("button", { name: "Définition : mise à prix" })).toBeNull();
  });

  it("ne met aucun chiffre factice dans le HTML : ni « 000 000 € » ni « 00 ventes », ni barre", () => {
    renderPreview({
      sale_venue_type: "tribunal",
      starting_price_eur: 59_000,
    });
    const teaser = screen.getByRole("region", { name: "L’analyse de cette vente" });
    expect(teaser.querySelectorAll("[data-nosnippet]")).toHaveLength(0);
    expect(teaser.innerHTML).not.toMatch(/000 000|00 ventes|00 %/);
    // Seul montant : la mise à prix publiée, sur sa ligne publique.
    expect(teaser.textContent?.match(/€/g)).toHaveLength(1);
    expect(teaser.textContent).not.toMatch(/%|ventes? comparables? : \d/);
  });

  it("describes the property from its facts and teases the analysis without figures", () => {
    renderPreview({
      sale_venue_type: "tribunal",
      property_type: "house",
      app_surface_m2: 92,
      land_surface_m2: 640,
      city: "Pau",
      department: "64",
      has_garden: true,
    });
    const description = screen.getByRole("region", { name: "Le bien" });
    expect(description.textContent).toContain(
      "Maison de 92 m², sur un terrain de 640 m², à Pau (64).",
    );
    expect(description.textContent).toContain("Jardin");
    const teaser = screen.getByRole("region", { name: "L’analyse de cette vente" });
    expect(teaser.textContent).toContain("Enchère plafond (simulation)");
    expect(teaser.textContent).not.toMatch(/000 000/);
    expect(teaser.textContent).not.toMatch(/[1-9]\d* ?\d* €/);
  });

  it("annonce « Mon dossier » au visiteur d'une vente au tribunal, hors du bloc d'analyse", () => {
    renderPreview({ sale_venue_type: "tribunal" });
    const note = screen.getByTestId("public-dossier-teaser");
    expect(note.textContent).toBe(
      "Compte gratuit : notez votre statut et votre enchère plafond sur chaque vente suivie.",
    );
    const teaser = screen.getByRole("region", { name: "L’analyse de cette vente" });
    expect(teaser.contains(note)).toBe(false);
  });

  it("ne cite pas le plafond sur une vente domaniale : le statut seul", () => {
    renderPreview({ sale_venue_type: "state" });
    expect(screen.getByTestId("public-dossier-teaser").textContent).toBe(
      "Compte gratuit : notez votre statut sur chaque vente suivie.",
    );
  });

  it("names both terms of the ceiling on a notarial sale, whose mode is not readable before the unlock", () => {
    renderPreview({ sale_venue_type: "notary" });
    expect(screen.getByTestId("public-dossier-teaser").textContent).toBe(
      "Compte gratuit : notez votre statut et votre enchère plafond ou offre plafond sur chaque vente suivie.",
    );
    const teaser = screen.getByRole("region", { name: "L’analyse de cette vente" });
    expect(teaser.textContent).toContain("Enchère plafond ou offre plafond (simulation)");
    expect(teaser.textContent).toContain("Valeur estimée du bien");
    expect(teaser.textContent).toContain("Ventes comparables");
  });

  it("does not promise a bid ceiling for a domanial sale", () => {
    renderPreview({ sale_venue_type: "state" });
    const teaser = screen.getByRole("region", { name: "L’analyse de cette vente" });
    expect(teaser.textContent).not.toContain("plafond");
    expect(teaser.textContent).toContain("Ventes comparables");
  });

  it("offers « Ajouter à mon agenda » on a tribunal hearing, never on another venue or without date", () => {
    const tribunal = renderPreview({
      sale_venue_type: "tribunal",
      sale_date: "2099-01-20T08:30:00+00:00",
    });
    expect(screen.getByRole("button", { name: "Ajouter à mon agenda" })).toBeTruthy();
    expect(screen.getByText(/à vérifier auprès de l’avocat poursuivant/)).toBeTruthy();
    tribunal.unmount();

    const notary = renderPreview({
      sale_venue_type: "notary",
      sale_date: "2099-01-20T08:30:00+00:00",
    });
    expect(screen.queryByRole("button", { name: "Ajouter à mon agenda" })).toBeNull();
    notary.unmount();

    renderPreview({ sale_venue_type: "tribunal", sale_date: null });
    expect(screen.queryByRole("button", { name: "Ajouter à mon agenda" })).toBeNull();
  });

  it("écrit « Date de la vente : à confirmer » pour une vente notariale sans date, et pas ailleurs", () => {
    const notary = renderPreview({ sale_venue_type: "notary", sale_date: null });
    const fact = screen.getByTestId("sale-date-to-confirm");
    expect(fact.parentElement?.textContent).toBe("Date de la venteÀ confirmer");
    notary.unmount();

    const dated = renderPreview({
      sale_venue_type: "notary",
      sale_date: "2099-01-20T08:30:00+00:00",
    });
    expect(screen.queryByTestId("sale-date-to-confirm")).toBeNull();
    dated.unmount();

    renderPreview({ sale_venue_type: "tribunal", sale_date: null });
    expect(screen.queryByTestId("sale-date-to-confirm")).toBeNull();
  });

  it("has no structural accessibility violations", async () => {
    const { container } = renderPreview({
      sale_venue_type: "state",
      sale_verification_status: "verified",
    });
    const result = await axe(container, { rules: { "color-contrast": { enabled: false } } });
    expect(result.violations.map(({ id, help }) => ({ id, help }))).toEqual([]);
  });
});

function renderPreview(
  overrides: Partial<AuctionSale> = {},
  saleId = "sale-1",
  verifyingAccount = false,
  returnTo = "/sales",
) {
  return render(
    <SalePublicPreview
      saleId={saleId}
      returnTo={returnTo}
      verifyingAccount={verifyingAccount}
      preview={
        {
          id: "sale-1",
          starting_price_eur: 59_000,
          sale_venue_type: "notary",
          sale_verification_status: "cross_checked",
          ...overrides,
        } as AuctionSale
      }
    />,
  );
}

describe("plafond annoncé selon le régime de frais de la vente", () => {
  it("annonce l'enchère plafond d'une vente au tribunal, avec le texte actuel", () => {
    const { container } = renderPreview({ sale_venue_type: "tribunal" });
    const text = container.textContent ?? "";
    expect(text).toContain(
      "Compte gratuit : notez votre statut et votre enchère plafond sur chaque vente suivie.",
    );
    expect(text).toContain("calcul de votre enchère plafond");
    expect(text).toContain("l’enchère plafond");
  });

  function renderNotarial(openFeeRegimes?: readonly FeeRegimeKey[], venue = "notary") {
    return render(
      <SalePublicPreview
        saleId="sale-1"
        returnTo="/sales"
        openFeeRegimes={openFeeRegimes}
        preview={
          {
            id: "sale-1",
            starting_price_eur: 59_000,
            sale_venue_type: venue,
            sale_verification_status: "cross_checked",
          } as AuctionSale
        }
      />,
    );
  }

  it("annonce l'enchère plafond ou l'offre plafond d'une vente notariale : les deux régimes sont ouverts par défaut", () => {
    const { container } = renderNotarial();
    const text = container.textContent ?? "";
    expect(text).toContain(
      "Compte gratuit : notez votre statut et votre enchère plafond ou offre plafond sur chaque vente suivie.",
    );
    expect(text).toContain(
      "l’enchère plafond ou l’offre plafond, l’estimation détaillée et les ventes comparables",
    );
    expect(text).toContain("calcul de votre enchère plafond ou offre plafond");
  });

  it("n'annonce que l'enchère plafond quand seul le régime de la bougie est ouvert", () => {
    const { container } = renderNotarial(["tribunal", "notary_auction"]);
    const text = container.textContent ?? "";
    expect(text).toContain("votre enchère plafond sur chaque vente suivie.");
    expect(text).not.toContain("offre plafond");
  });

  it("n'annonce que l'offre plafond quand seul le régime interactif est ouvert", () => {
    const { container } = renderNotarial(["tribunal", "notary_online"]);
    const text = container.textContent ?? "";
    expect(text).toContain("votre offre plafond sur chaque vente suivie.");
    expect(text).toContain("(l’offre plafond, l’estimation détaillée et les ventes comparables");
    expect(text).not.toContain("enchère plafond");
  });

  it("n'annonce aucun plafond pour une vente notariale quand le serveur ne liste que le tribunal", () => {
    const { container } = renderNotarial(["tribunal"]);
    const text = container.textContent ?? "";
    expect(text).toContain("Compte gratuit : notez votre statut sur chaque vente suivie.");
    expect(text).not.toContain("plafond");
  });

  it("n'annonce aucun plafond pour une vente domaniale, même quand tous les régimes sont listés ouverts", () => {
    const { container } = renderNotarial(
      ["tribunal", "notary_auction", "notary_online", "state_auction"],
      "state",
    );
    const text = container.textContent ?? "";
    expect(text).toContain("Compte gratuit : notez votre statut sur chaque vente suivie.");
    expect(text).not.toContain("plafond");
  });
});

describe("essai gratuit à l'inscription sur la fiche publique", () => {
  const sale = {
    id: "sale-1",
    starting_price_eur: 59_000,
    sale_venue_type: "tribunal",
    sale_verification_status: "cross_checked",
  } as AuctionSale;

  function storeWith(state: LaunchOfferState): LaunchOfferStore {
    return {
      getSnapshot: () => state,
      // Le serveur ne lit pas l'état dans ces tests : « pas encore lu », comme un fournisseur sans valeur initiale.
      getServerSnapshot: () => ({ active: false, pending: true }),
      subscribe: () => () => {},
      ensure: () => {},
    };
  }
  function withOffer(state: LaunchOfferState) {
    return (
      <LaunchOfferContext.Provider value={storeWith(state)}>
        <SalePublicPreview saleId="sale-1" returnTo="/sales" preview={sale} />
      </LaunchOfferContext.Provider>
    );
  }

  it("offre active : la mention du visiteur sous le bouton, et les étiquettes de l'offre", () => {
    render(withOffer({ active: true, pending: false }));
    const block = screen.getByTestId("public-signup");
    // Trois lignes factuelles au lieu du texte de l'offre en entier (durée, retrait « sans préavis »…) :
    // l'essentiel, puis un renvoi vers /offres où le texte complet reste lisible.
    const line = screen.getByTestId("public-signup-line");
    expect(line.textContent).toContain(LAUNCH_OFFER_SHORT_TEXT);
    expect(line.textContent).not.toContain("sans préavis");
    expect(line.textContent).not.toContain(LAUNCH_OFFER_VISITOR_TEXT);
    expect(line.textContent?.length).toBeLessThan(200);
    expect(
      within(line).getByRole("link", { name: "Voir les conditions" }).getAttribute("href"),
    ).toBe("/offres");
    expect(block.textContent).not.toContain(FREE_ACCESS_LINE);
    const teaser = screen.getByRole("region", { name: "L’analyse de cette vente" });
    expect(teaser.textContent).toContain("Essai gratuit de 7 jours");
    expect(teaser.textContent).not.toContain("une vente débloquée");
    expect(teaser.textContent).not.toContain("Offre Analyse");
  });

  it("offre coupée : la ligne et les étiquettes habituelles", () => {
    render(withOffer({ active: false, pending: false }));
    expect(screen.getByTestId("public-signup-line").textContent).toBe(FREE_ACCESS_LINE);
    const teaser = screen.getByRole("region", { name: "L’analyse de cette vente" });
    expect(teaser.textContent).toContain("Offre Analyse, ou une vente débloquée");
  });

  it("rendu serveur : l'état est inconnu, le HTML ne promet ni quota ni offre", () => {
    // Le magasin annonce « offre active », mais le serveur ne lit pas l'état : il rend « inconnu ».
    const html = renderToString(withOffer({ active: true, pending: false }));
    // Le quota de l'étiquette d'accès (« Offre Analyse, ou une vente débloquée ») dépend de
    // l'état ; la description fixe de l'offre Découverte (« Et le déblocage d’une vente… ») n'en dépend pas.
    expect(html).not.toContain("ou une vente débloquée");
    expect(html).not.toContain("offre de lancement");
    expect(html).toContain("Gratuit, sans carte bancaire");
    expect(html).toContain("Selon votre compte");
  });
});

describe("SalePublicPreview : repère « Pépite »", () => {
  const LOCKED = pepiteCriteriaPayload(
    pepiteCriteriaViews(
      ["pass:regime_open", "pass:sale_upcoming", "pass:test_c_cost"],
      [],
      "notary_auction",
    ),
  );

  async function renderPreview(preview: Partial<AuctionSale>) {
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <SalePublicPreview
          saleId="sale-1"
          preview={{ id: "sale-1", sale_venue_type: "tribunal", ...preview } as AuctionSale}
          returnTo="/sales"
        />
      </QueryClientProvider>,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <SalePublicPreview
          saleId="sale-1"
          preview={{ id: "sale-1", sale_venue_type: "tribunal", ...preview } as AuctionSale}
          returnTo="/sales"
        />
      </QueryClientProvider>,
    );
    return view;
  }

  it("ne change rien pour une vente qui n'est pas une pépite", async () => {
    pepiteMocks.pepite.mockReturnValue(null);
    await renderPreview({});
    expect(screen.queryByTestId("pepite-badge")).toBeNull();
    expect(document.body.textContent).not.toMatch(/pépite/i);
    expect(pepiteMocks.pepite).not.toHaveBeenCalled();
  });

  it("réserve la place du bloc tant que les critères d'une pépite arrivent", async () => {
    pepiteMocks.pepite.mockReturnValue(null);
    pepiteMocks.status = "loading";
    try {
      await renderPreview({ pepite: true });
      expect(screen.getByTestId("pepite-block-loading").className).toContain("min-h-44");
    } finally {
      pepiteMocks.status = null;
    }
    cleanup();
    // Plus une pépite (404) : aucune place réservée, la page ne garde aucun trou.
    pepiteMocks.pepite.mockReturnValue(null);
    pepiteMocks.status = "absent";
    try {
      await renderPreview({ pepite: true });
      expect(screen.queryByTestId("pepite-block-loading")).toBeNull();
    } finally {
      pepiteMocks.status = null;
    }
  });

  it("pose la pastille et « Pourquoi ? » en tête, puis le bloc verrouillé, sans invitation propre", async () => {
    pepiteMocks.pepite.mockReturnValue(LOCKED);
    await renderPreview({ pepite: true });
    expect(screen.getByTestId("pepite-badge").textContent).toBe("Pépite");
    expect(screen.getByRole("link", { name: "Pourquoi ?" }).getAttribute("href")).toBe("#pepite");
    // Niveau « criteria » seulement : la vente est déjà connue comme pépite, aucun montant.
    expect(pepiteMocks.pepite).toHaveBeenCalledWith(
      expect.objectContaining({ view: "criteria", known: true }),
    );
    const block = screen.getByRole("region", {
      name: "Pépite : critère rempli",
    });
    expect(block.textContent).toContain(
      "Montant et détail réservés à l’offre Analyse ou à une vente débloquée",
    );
    expect(block.textContent).not.toContain("débloquez cette vente");
    // Une seule invitation par écran (N5) : le bloc nomme ce qui est réservé, sans répéter
    // l'invitation au compte gratuit de la fiche de vente.
    expect(block.textContent).not.toContain("Créez un compte gratuit");
    expect(block.textContent).not.toContain("pour voir le détail du calcul");
    expect(within(block).queryByRole("link", { name: "Créez un compte gratuit" })).toBeNull();
    expect(block.textContent).not.toMatch(/€|Prix de référence|fourchette/);
    expect(block.innerHTML).not.toMatch(/blur/);
  });

  describe("quand le détail ne s'affiche pas", () => {
    afterEach(() => {
      pepiteMocks.status = null;
    });

    it("pendant la lecture : un emplacement de hauteur fixe, et « Pourquoi ? » mène à la méthode", async () => {
      pepiteMocks.pepite.mockReturnValue(null);
      pepiteMocks.status = "loading";
      await renderPreview({ pepite: true });
      expect(screen.getByTestId("pepite-block-loading").className).toMatch(/min-h-/);
      expect(screen.queryByRole("link", { name: "Pourquoi ?" })).toBeNull();
      expect(document.querySelector("#pepite")).toBeNull();
      const head = screen.getByTestId("pepite-badge").parentElement!;
      expect(
        within(head)
          .getByRole("link", { name: "Comment repérons-nous les pépites ?" })
          .getAttribute("href"),
      ).toBe("/methode-pepites");
    });

    it("en cas de panne (503, 429, réseau) : une ligne d'erreur, jamais une ancre morte", async () => {
      pepiteMocks.pepite.mockReturnValue(null);
      pepiteMocks.status = "error";
      await renderPreview({ pepite: true });
      expect(screen.getByTestId("pepite-block-error").textContent).toContain(
        "n’a pas pu être chargé",
      );
      expect(screen.queryByRole("link", { name: "Pourquoi ?" })).toBeNull();
      expect(document.querySelector("a[href='#pepite']")).toBeNull();
    });

    it("quand le bloc est chargé : « Pourquoi ? » mène à l'ancre qui existe", async () => {
      pepiteMocks.pepite.mockReturnValue(LOCKED);
      await renderPreview({ pepite: true });
      expect(screen.getByRole("link", { name: "Pourquoi ?" }).getAttribute("href")).toBe("#pepite");
      expect(document.querySelector("#pepite")).not.toBeNull();
    });
  });

  it("n'emploie qu'une formulation pour le déblocage : « le déblocage d’une vente »", async () => {
    pepiteMocks.pepite.mockReturnValue(null);
    render(
      <SalePublicPreview
        saleId="sale-1"
        preview={{ id: "sale-1", sale_venue_type: "tribunal" } as AuctionSale}
        returnTo="/sales"
      />,
    );
    const text = document.body.textContent ?? "";
    expect(text).toContain("le déblocage d’une vente");
    expect(text).not.toContain("déblocages par mois");
    expect(text).not.toContain("en débloquant la vente");
    expect(text).not.toContain("déblocages de ventes");
    expect(screen.getByRole("region", { name: "L’analyse de cette vente" }).textContent).toContain(
      "Valeur masquée, visible avec l’offre Analyse, ou avec un déblocage",
    );
  });
});

describe("fiche publique en dossier numéroté (maquette du 06/11/2026)", () => {
  const RENT = {
    rentPerM2: 36.1,
    source: "anil_commune",
    reliability: "reliable",
    segment: "apt_all",
    communeCode: "75108",
    lowPerM2: 27.3,
    highPerM2: 47.8,
    observations: 8293,
    vintage: 2025,
    sourceUpdatedOn: "2025-12-11",
  } as const;
  const TENSION = {
    communeCode: "75056",
    zoning: "tendue",
    decreeReference: null,
    sourceUpdatedOn: "2025-12-30",
    sourceUrl: "https://www.data.gouv.fr/",
  } as const;

  /** Les nombres de `Intl` portent des espaces insécables : on les compare en espaces simples. */
  const plain = (text: string | null | undefined) => (text ?? "").replace(/[\u202f\u00a0]/g, " ");

  function renderFull(
    overrides: Partial<AuctionSale> = {},
    market = true,
    partialRights: boolean | null = false,
  ) {
    return render(
      <SalePublicPreview
        saleId="sale-1"
        returnTo="/sales?city=Paris"
        rentReference={market ? { ...RENT } : null}
        housingTension={market ? { ...TENSION } : null}
        partialRights={partialRights}
        preview={
          {
            id: "sale-1",
            starting_price_eur: 450_000,
            sale_venue_type: "notary",
            sale_verification_status: "cross_checked",
            property_type: "apartment",
            app_surface_m2: 47,
            rooms_count: 2,
            bedrooms_count: 1,
            city: "Paris 8e Arrondissement",
            department: "75",
            ...overrides,
          } as AuctionSale
        }
      />,
    );
  }

  it("numérote le sommaire et les sections dans l'ordre, la première mise en avant", () => {
    renderFull();
    const toc = screen.getByRole("navigation", { name: "Sommaire de la fiche" });
    const links = within(toc).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual([
      "01Le bien",
      "02La vente",
      "03Marché local",
      "04Analyse",
      "05Pièces et vérifications",
      "06Être prévenu",
    ]);
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "#le-bien",
      "#la-vente",
      "#marche-local",
      "#analyse",
      "#pieces-et-verifications",
      "#etre-prevenu",
    ]);
    expect(links[0].getAttribute("aria-current")).toBe("true");
    expect(links.slice(1).every((link) => !link.hasAttribute("aria-current"))).toBe(true);
    // Chaque lien mène à une section qui existe.
    for (const link of links) {
      expect(document.getElementById(link.getAttribute("href")!.slice(1))).not.toBeNull();
    }
  });

  it("réserve la hauteur du sommaire collant au défilement, sans doubler l'écart des ancres (P10 a)", async () => {
    renderFull();
    const toc = screen.getByRole("navigation", { name: "Sommaire de la fiche" });
    expect(toc.hasAttribute("data-sale-tabs")).toBe(true);
    const { readFileSync } = await import("node:fs");
    const site = readFileSync("src/styles.css", "utf8");
    expect(site).toMatch(
      /html:has\(\[data-sale-tabs\]\) \{\s*scroll-padding-top: var\(--sale-sticky-offset\);/,
    );
    expect(site).toMatch(/--sale-sticky-offset: 9rem;/);
    // 9rem (144 px) + la marge des sections : la même place qu'avant, 150 px puis 170 px.
    const css = readFileSync("src/components/SalePublicPreview.module.css", "utf8");
    const margins = [...css.matchAll(/\.sec \{[^}]*scroll-margin-top: (\d+)px;/g)].map(
      (match) => 144 + Number(match[1]),
    );
    expect(margins).toEqual([150, 170]);
  });

  it("renumérote la suite quand une section n'a rien à dire (pas de marché local, pas d'alerte)", () => {
    renderFull({ department: null }, false);
    const links = within(
      screen.getByRole("navigation", { name: "Sommaire de la fiche" }),
    ).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual([
      "01Le bien",
      "02La vente",
      "03Analyse",
      "04Pièces et vérifications",
    ]);
    expect(document.getElementById("marche-local")).toBeNull();
  });

  it("met les chiffres du marché locatif en phrase, avec la fourchette et le zonage", () => {
    renderFull();
    const market = screen.getByRole("region", { name: "Marché local" });
    expect(plain(market.textContent)).toContain(
      "Dans la commune, le loyer d’annonce des appartements est estimé à 36,1 €/m² par mois, charges comprises, d’après 8 293 annonces observées dans la commune.",
    );
    expect(plain(market.textContent)).toContain("Fourchette de 27,3 €/m² à 47,8 €/m².");
    expect(within(market).getByTestId("housing-tension-line").textContent).toContain(
      "Commune en zone tendue (TLV)",
    );
    expect(market.querySelector("[data-rent-source-notice]")).not.toBeNull();
  });

  it("affiche le rendement brut calculé par le serveur, avec son libellé et sa mise en garde", () => {
    render(
      <SalePublicPreview
        saleId="sale-1"
        returnTo="/sales"
        rentReference={{ ...RENT }}
        housingTension={null}
        rentalYield={{
          kind: "yield",
          text: "6,1 % (de 4,6 % à 8,1 % selon la fourchette de loyer)",
        }}
        preview={
          { id: "sale-1", sale_venue_type: "tribunal", starting_price_eur: 90_000 } as AuctionSale
        }
      />,
    );
    const market = screen.getByRole("region", { name: "Marché local" });
    expect(market.textContent).toContain(
      "Rendement brut à la mise à prix (charges comprises) : 6,1 % (de 4,6 % à 8,1 % selon la fourchette de loyer)",
    );
    expect(market.textContent).toContain("pas une promesse de gain");
    expect(market.textContent).not.toContain("Rendement non significatif");
  });

  it("affiche le loyer mensuel estimé à la place d'un rendement non significatif", () => {
    render(
      <SalePublicPreview
        saleId="sale-1"
        returnTo="/sales"
        rentReference={{ ...RENT }}
        housingTension={null}
        rentalYield={{ kind: "rent", text: "entre 610 € et 1 040 €" }}
        preview={
          { id: "sale-1", sale_venue_type: "tribunal", starting_price_eur: 9_000 } as AuctionSale
        }
      />,
    );
    const market = screen.getByRole("region", { name: "Marché local" });
    expect(plain(market.textContent)).toContain(
      "Loyer mensuel estimé (charges comprises) : entre 610 € et 1 040 €",
    );
    expect(market.textContent).toContain(
      "Rendement non significatif à la mise à prix : le prix final est souvent bien plus élevé.",
    );
    expect(market.textContent).not.toContain("Rendement brut à la mise à prix (charges comprises)");
  });

  it("donne le prix au m² d'une surface publiée, jamais d'une surface absente", () => {
    const { unmount } = renderFull();
    expect(plain(screen.getByText("Prix de départ, hors frais").textContent)).toBe(
      "Prix de départ, hors frais · 9 574 €/m²",
    );
    unmount();
    renderFull({ app_surface_m2: null });
    expect(screen.getByText("Prix de départ, hors frais").textContent).toBe(
      "Prix de départ, hors frais",
    );
  });

  it.each([
    ["mentionné par l'annonce", {}, true],
    ["non lu", {}, null],
    ["dit par la bande du marché", { market_gap_band: "partial_rights" as const }, false],
  ])("ne donne pas de prix au m² pour un droit partiel %s", (_case, overrides, partialRights) => {
    renderFull(overrides, true, partialRights);
    expect(screen.getByText("Prix de départ, hors frais").textContent).toBe(
      "Prix de départ, hors frais",
    );
  });

  it("pose la réglette sous une vraie bande, jamais sous un message d'insuffisance", () => {
    const { unmount } = renderFull({ market_gap_band: "under" });
    const note = screen.getByTestId("market-gap-band");
    expect(note.textContent).toContain("Bas de fourchette");
    unmount();
    renderFull({ market_gap_band: "occupied" });
    expect(screen.getByTestId("market-gap-band").textContent).not.toContain("Bas de fourchette");
  });

  it("propose Suivre, Comparer et Partager sous le bouton d'inscription", () => {
    renderFull();
    const block = screen.getByTestId("public-signup");
    const follow = within(block).getByRole("link", { name: "Suivre cette vente" });
    expect(follow.getAttribute("href")).toBe(
      "/login?redirect=%2Fsales%2Fsale-1%3Ffrom%3D%252Fsales%253Fcity%253DParis&mode=investor&reason=favori",
    );
    expect(
      within(block)
        .getByRole("link", { name: /^Comparer/ })
        .getAttribute("href"),
    ).toBe("/sales?city=Paris&comparer=sale-1#sale-card-sale-1");
    expect(within(block).getByRole("button", { name: "Partager cette annonce" })).toBeTruthy();
    expect(
      screen.getByRole("link", { name: /Calculer les frais d’enchères/ }).getAttribute("href"),
    ).toBe("/simulateur-frais-encheres");
  });

  it("garde la mise à prix et l'inscription dans une barre du bas, sauf pendant la vérification du compte", () => {
    const { container, unmount } = renderFull({ sale_date: "2026-11-06T11:00:00Z" });
    const bar = container.querySelector<HTMLElement>("[class*=mobileBar]")!;
    expect(plain(bar.textContent)).toContain("450 000 €");
    expect(bar.textContent).toContain("mise à prix · 6 nov. 2026");
    const cta = within(bar).getByRole("link", { name: "Créer mon compte" });
    expect(cta.getAttribute("href")).toBe(
      screen.getAllByRole("link", { name: /Créer mon compte gratuit/ })[0].getAttribute("href"),
    );
    unmount();
    render(
      <SalePublicPreview
        saleId="sale-1"
        returnTo="/sales"
        verifyingAccount
        preview={{ id: "sale-1", sale_venue_type: "notary" } as AuctionSale}
      />,
    );
    expect(document.querySelector("[class*=mobileBar]")).toBeNull();
  });

  it("n'imprime pas la barre du bas, ni ne réserve sa hauteur, quelle que soit la largeur du papier", async () => {
    // Le papier est moins large que 1024 px : sans règle d'impression, la barre fixe s'imprime sur
    // chaque page, même depuis une fenêtre d'ordinateur où elle est rendue mais masquée.
    const { readFileSync } = await import("node:fs");
    const css = readFileSync("src/components/SalePublicPreview.module.css", "utf8");
    expect(css.slice(css.lastIndexOf("@media print {"))).toMatch(
      /^@media print \{\s*\.mobileBar \{\s*display: none;\s*\}\s*:root:has\(\.mobileBar\) \{\s*--sale-mobile-bar-height: 0px;\s*\}\s*\}/,
    );
  });

  it("règle la barre du bas sur le bouton « Créer mon compte gratuit » de la fiche (n° 74)", () => {
    const observed: Element[] = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe(target: Element) {
          observed.push(target);
        }
        unobserve() {}
        disconnect() {}
        takeRecords() {
          return [];
        }
      },
    );
    try {
      renderFull();
      const signup = within(screen.getByTestId("public-signup")).getByRole("link", {
        name: /Créer mon compte gratuit/,
      });
      expect(observed).toContain(signup);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("montre la frise de la vente en trois étapes, le jour de la vente au milieu", () => {
    renderFull({ sale_venue_type: "tribunal", sale_date: "2026-11-20T09:00:00Z" });
    const steps = screen.getByRole("list", { name: "Déroulement de la vente" });
    const items = within(steps).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[0].textContent).toContain("Avant la vente");
    expect(items[1].textContent).toContain("20 novembre 2026 à 10 h 00");
    expect(items[1].textContent).toContain("Vente au tribunal");
    expect(items[2].textContent).toContain("Après la vente");
    // « surenchère » porte sa définition au survol, comme dans le guide (repasse n° 26).
    expect(within(items[2]).getByRole("button", { name: "Définition : surenchère" })).toBeTruthy();
    expect(items[2].textContent).toContain("Délai de surenchère de dix jours");
  });

  it("liste les pièces verrouillées et le lien vers Géorisques, et le niveau de vérification", () => {
    renderFull({ document_count: 3 });
    const checks = screen.getByRole("region", { name: "Pièces et vérifications" });
    expect(checks.textContent).toContain("Recoupé");
    const docs = within(checks).getByRole("list", { name: "Pièces et sources" });
    expect(docs.textContent).toContain("3 pièces, avec l’offre Analyse");
    expect(
      within(docs).getByRole("link", { name: "Consulter Géorisques" }).getAttribute("href"),
    ).toBe("https://www.georisques.gouv.fr/");
    // Vente notariale : pas de cahier des conditions de vente à consulter au greffe.
    expect(docs.textContent).not.toContain("Cahier des conditions de vente");
  });

  it("dit, selon le type de vente, où consulter le cahier sans compte", () => {
    const cahierLine = () =>
      within(
        within(screen.getByRole("region", { name: "Pièces et vérifications" })).getByRole("list", {
          name: "Pièces et sources",
        }),
      )
        .getAllByRole("listitem")
        .find((item) => item.textContent?.startsWith("Cahier des conditions de vente"))
        ?.textContent ?? null;
    // Saisie immobilière confirmée : le greffe du juge de l'exécution ou l'avocat du créancier poursuivant.
    renderFull({
      sale_venue_type: "tribunal",
      sale_legal_framework: "judicial_seizure",
      document_count: 3,
    });
    expect(cahierLine()).toBe(
      "Cahier des conditions de vente" +
        "Consultable au greffe du juge de l’exécution du tribunal judiciaire ou au cabinet de l’avocat du créancier poursuivant",
    );
    cleanup();
    // Autre vente au tribunal confirmée.
    renderFull({ sale_venue_type: "tribunal", sale_legal_framework: "judicial_partition" });
    expect(cahierLine()).toBe(
      "Cahier des conditions de vente" +
        "Consultable au greffe du tribunal judiciaire ou auprès de l’avocat poursuivant ; l’avis de vente indique où.",
    );
    cleanup();
    // Type de vente non confirmé.
    renderFull({ sale_venue_type: "tribunal", sale_verification_status: "pending" });
    expect(cahierLine()).toBe(
      "Cahier des conditions de vente" + "Le lieu de consultation figure dans l’avis de vente.",
    );
  });

  it("dit, près des données clés, d'où viennent les données et ce qui seul fait foi", () => {
    renderFull();
    const synthesis = screen.getByRole("complementary", { name: "Synthèse de la vente" });
    expect(synthesis.textContent).toContain(
      "Les données de cette fiche viennent de l’annonce, des pièces ou de réponses de professionnels. Comme toute donnée de la fiche, elles sont à confirmer dans le cahier des conditions de vente (ou le cahier des charges d’une vente notariale) et les pièces officielles, qui seuls font foi.",
    );
  });

  it("dit le nombre de photos seulement quand l'annonce en a d'autres, sans lien (N5)", () => {
    const { container, unmount } = renderFull({
      photo_count: 1,
      media: [{ type: "image", url: "https://www.licitor.com/photo.jpg" }],
    });
    expect(container.querySelector("[class*=gallerySideCount]")).toBeNull();
    unmount();
    const full = renderFull({
      photo_count: 4,
      media: [{ type: "image", url: "https://www.licitor.com/photo.jpg" }],
    });
    expect(full.container.querySelector("[class*=gallerySideCount]")?.textContent).toBe("4 photos");
    expect(screen.queryByRole("link", { name: /photos/ })).toBeNull();
    expect(screen.getByText("Photo 1 sur 4, les autres avec un compte gratuit")).toBeTruthy();
  });

  it("accorde « 1 photo » au singulier quand l'annonce n'en a qu'une, réservée au compte", () => {
    const { container } = renderFull({ photo_count: 1, media: [] });
    expect(container.querySelector("[class*=gallerySideCount]")?.textContent).toBe("1 photo");
  });

  it("garde dans le HTML du serveur tout le texte utile au référencement", () => {
    const html = renderToString(
      <SalePublicPreview
        saleId="sale-1"
        returnTo="/sales"
        rentReference={{ ...RENT }}
        housingTension={{ ...TENSION }}
        preview={
          {
            id: "sale-1",
            starting_price_eur: 450_000,
            sale_venue_type: "notary",
            sale_verification_status: "cross_checked",
            property_type: "apartment",
            app_surface_m2: 47,
            city: "Paris 8e Arrondissement",
            department: "75",
            sale_date: "2026-11-20T09:00:00Z",
          } as AuctionSale
        }
      />,
    );
    const text = html.replace(/&#x27;/g, "'").replace(/<!-- -->/g, "");
    for (const expected of [
      // Espace insécable entre la surface et son unité (repasse n° 24) : le texte reste le même.
      "Appartement de 47\u00a0m² à Paris 8e Arrondissement",
      "Paris (75) · Vente chez le notaire le 20 novembre 2026 à 10 h 00",
      "Le bien",
      "La vente",
      "Marché local",
      "L’analyse de cette vente",
      "Pièces et vérifications",
      "Pour aller plus loin",
      "Le guide des ventes aux enchères judiciaires immobilières",
    ]) {
      expect(text).toContain(expected);
    }
    expect(text).toMatch(/450\s000\s€/);
  });

  it("n'a pas de défaut d'accessibilité structurel", async () => {
    const { container } = renderFull({
      market_gap_band: "near",
      photo_count: 3,
      document_count: 2,
      app_surface_m2: null,
    });
    const result = await axe(container, { rules: { "color-contrast": { enabled: false } } });
    expect(result.violations.map(({ id, help }) => ({ id, help }))).toEqual([]);
  });
});

describe("source « avocat poursuivant » sur la fiche publique", () => {
  // Texte retenu le 14/11/2026, suivi du lien vers la section des pièces.
  const MENTION =
    "Source : avocat poursuivant, message du 12/11/2026. À confirmer dans le cahier des conditions de vente, comme toute donnée de la fiche. Où consulter le cahier";
  const facts = {
    sale_venue_type: "tribunal" as SaleVenueType,
    property_type: "apartment",
    app_surface_m2: 54,
    rooms_count: 3,
    bedrooms_count: 2,
    starting_price_eur: 95_000,
    sale_date: "2099-01-20T08:30:00+00:00",
  };
  const manual = (key: NonNullable<AuctionSale["lawyer_fact_sources"]>[number]["key"]) => ({
    key,
    receivedOn: "2026-11-12",
    mode: "manual" as const,
  });

  it("dit une seule mention pour les valeurs voisines du bloc « Le bien », en les nommant", () => {
    renderPreview({
      ...facts,
      lawyer_fact_sources: [manual("surface_m2"), manual("rooms_count")],
    });
    const mentions = screen.getAllByTestId("lawyer-fact-source").map((node) => node.textContent);
    expect(mentions).toEqual([
      "Source de la surface et du nombre de pièces (sans les chambres) : avocat poursuivant, message du 12/11/2026. À confirmer dans le cahier des conditions de vente, comme toute donnée de la fiche. Où consulter le cahier",
    ]);
  });

  it("dit le texte retenu après « Prix de départ, hors frais », et borne la date au jour", () => {
    renderPreview({
      ...facts,
      lawyer_fact_sources: [manual("starting_price_eur"), manual("sale_date")],
    });
    const nodes = screen.getAllByTestId("lawyer-fact-source");
    const mentions = nodes.map((node) => node.textContent);
    expect(mentions).toContain(MENTION);
    expect(mentions).toContain(
      "Source du jour de la vente (l’heure vient de l’annonce) : avocat poursuivant, message du 12/11/2026. À confirmer dans le cahier des conditions de vente, comme toute donnée de la fiche. Où consulter le cahier",
    );
    // P4 : la nature du prix d'abord, sa source ensuite.
    const priceNote = screen.getByText(/^Prix de départ, hors frais/);
    const priceMention = nodes.find((node) => node.textContent === MENTION)!;
    expect(
      priceNote.compareDocumentPosition(priceMention) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("ouvre la définition des deux termes du glossaire et mène à la section des pièces", () => {
    renderPreview({ ...facts, lawyer_fact_sources: [manual("starting_price_eur")] });
    const mention = screen.getByTestId("lawyer-fact-source");
    expect(
      within(mention).getByRole("button", { name: "Définition : avocat poursuivant" }),
    ).toBeTruthy();
    expect(
      within(mention).getByRole("button", {
        name: "Définition : cahier des conditions de vente",
      }),
    ).toBeTruthy();
    expect(
      within(mention).getByRole("link", { name: "Où consulter le cahier" }).getAttribute("href"),
    ).toBe("#pieces-et-verifications");
    expect(document.getElementById("pieces-et-verifications")).not.toBeNull();
  });

  it("dit « lu automatiquement » pour une publication automatique", () => {
    renderPreview({
      ...facts,
      lawyer_fact_sources: [{ key: "starting_price_eur", receivedOn: "2026-11-13", mode: "auto" }],
    });
    expect(screen.getByTestId("lawyer-fact-source").textContent).toBe(
      "Source : avocat poursuivant, message du 13/11/2026, lu automatiquement. À confirmer dans le cahier des conditions de vente, comme toute donnée de la fiche. Où consulter le cahier",
    );
  });

  it("attribue la surface d'une vente « terrain seul » au terrain transmis", () => {
    renderPreview({
      ...facts,
      property_type: "land",
      app_surface_m2: 1_200,
      land_surface_m2: 1_200,
      rooms_count: null,
      bedrooms_count: null,
      lawyer_fact_sources: [manual("land_surface_m2")],
    });
    expect(screen.getByTestId("lawyer-fact-source").textContent).toMatch(
      /^Source de la surface : avocat poursuivant/,
    );
  });

  it("ne dit rien sans réponse de l'avocat", () => {
    renderPreview(facts);
    expect(screen.queryByTestId("lawyer-fact-source")).toBeNull();
  });

  it("dit, sous le bloc « Le bien », la pièce et la page des valeurs relevées automatiquement", () => {
    renderPreview({
      ...facts,
      document_fact_sources: [
        {
          key: "app_surface_m2",
          documentType: "cahier_conditions_vente",
          documentLabel: "Cahier des conditions",
          page: 12,
          documentKey: "a".repeat(64),
        },
        {
          key: "rooms_count",
          documentType: "pv_descriptif",
          documentLabel: "PV descriptif",
          page: 3,
          documentKey: "b".repeat(64),
        },
      ],
    });
    const mentions = screen.getAllByTestId("document-fact-source");
    expect(mentions.map((node) => node.textContent)).toEqual([
      "Surface relevée automatiquement dans la pièce « Cahier des conditions », page 12.",
      "Nombre de pièces relevé automatiquement dans la pièce « PV descriptif », page 3.",
    ]);
    // La fiche publique ne sert pas les pièces : aucun lien.
    for (const mention of mentions) expect(within(mention).queryByRole("link")).toBeNull();
  });

  it("ne dit rien d'une valeur relevée qui n'est plus affichée", () => {
    renderPreview({
      ...facts,
      rooms_count: null,
      document_fact_sources: [
        {
          key: "rooms_count",
          documentType: "pv_descriptif",
          documentLabel: "PV descriptif",
          page: 3,
          documentKey: null,
        },
      ],
    });
    expect(screen.queryByTestId("document-fact-source")).toBeNull();
  });

  it("reste accessible avec les mentions", async () => {
    const { container } = renderPreview({
      ...facts,
      document_fact_sources: [
        {
          key: "app_surface_m2",
          documentType: "bail",
          documentLabel: "Bail / occupation",
          page: 2,
          documentKey: null,
        },
      ],
      lawyer_fact_sources: [
        manual("property_type"),
        manual("sale_date"),
        manual("starting_price_eur"),
      ],
    });
    expect(screen.getAllByTestId("lawyer-fact-source")).toHaveLength(3);
    const result = await axe(container, { rules: { "color-contrast": { enabled: false } } });
    expect(result.violations.map(({ id, help }) => ({ id, help }))).toEqual([]);
  });
});
