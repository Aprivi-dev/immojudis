// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { LawyerDirectoryProfile, LawyerDirectoryResponse } from "@/lib/lawyer-directory";

const mocks = vi.hoisted(() => ({
  fetchLawyerDirectory: vi.fn(),
  fetchLawyerProsecutedSales: vi.fn(),
  fetchAccessPlan: vi.fn(),
  user: null as { id: string } | null,
  query: "bar=Bordeaux",
  prerendering: false,
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => {
    // Comme Next : au prérendu, l'adresse est inconnue et la frontière Suspense est laissée au navigateur.
    if (mocks.prerendering) throw new Error("BAILOUT_TO_CLIENT_SIDE_RENDERING");
    return new URLSearchParams(mocks.query);
  },
}));

vi.mock("@/lib/client-api", () => ({
  fetchLawyerDirectory: mocks.fetchLawyerDirectory,
  fetchLawyerProsecutedSales: mocks.fetchLawyerProsecutedSales,
}));
vi.mock("@/lib/client-billing", () => ({ fetchAccessPlan: mocks.fetchAccessPlan }));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: mocks.user, session: null, profile: null, loading: false }),
}));
vi.mock("@/components/LawyerReferralButton", () => ({
  LawyerReferralButton: ({ requestedLawyerId }: { requestedLawyerId?: string }) => (
    <button type="button">Demande à {requestedLawyerId}</button>
  ),
}));

import { LawyerDirectoryPage } from "./lawyer-directory-page";

function profile(overrides: Partial<LawyerDirectoryProfile>): LawyerDirectoryProfile {
  return {
    id: "lawyer-1",
    displayName: "Maître Dupont",
    firmName: null,
    email: null,
    phone: null,
    websiteUrl: null,
    barAssociation: "Bordeaux",
    barNumber: null,
    city: "Bordeaux",
    department: "33",
    address: null,
    profileSummary: null,
    practiceTags: [],
    acceptsRemoteContact: false,
    coverageLabels: [],
    matchingLabel: null,
    isSponsored: false,
    placement: null,
    source: "immojudis",
    oathDate: null,
    languages: [],
    ...overrides,
  };
}

function renderDirectory(lawyers: LawyerDirectoryProfile[], query = "bar=Bordeaux") {
  mocks.query = query;
  const response: LawyerDirectoryResponse = {
    lawyers,
    sectorLabel: "Bordeaux",
    barAssociation: "Bordeaux",
    isDemo: false,
    officialSource: null,
  };
  mocks.fetchLawyerDirectory.mockResolvedValue(response);
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <LawyerDirectoryPage />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  mocks.fetchLawyerDirectory.mockReset();
  mocks.fetchLawyerProsecutedSales.mockReset();
  mocks.fetchAccessPlan.mockReset();
  mocks.user = null;
});

describe("annuaire des avocats", () => {
  it("ne laisse pas entendre de spécialisation dans les titres", async () => {
    renderDirectory([profile({ id: "a" })]);
    expect(await screen.findByRole("heading", { name: "Avocats de l'annuaire" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Avocats inscrits au barreau",
    );
    expect(document.body.textContent).not.toMatch(/Spécialistes en droit immobilier/i);
  });

  it("a une colonne unique sur mobile : l'en-tête ne déborde pas à 390 px", async () => {
    renderDirectory([profile({ id: "a" })]);
    const title = await screen.findByRole("heading", { level: 1 });
    const grid = title.parentElement?.parentElement;
    expect(grid?.className).toMatch(/\blg:grid-cols-/);
    expect(grid?.className).not.toMatch(/(^|\s)(sm:|md:)?grid-cols-/);
    expect(title.parentElement?.className).toContain("min-w-0");
  });

  it("propose aux avocats de présenter leur cabinet, vers le contact prérempli, sans attendre l'annuaire", () => {
    // Le bloc est dans le HTML de la page, avant même que l'annuaire réponde.
    mocks.fetchLawyerDirectory.mockReturnValue(new Promise(() => {}));
    mocks.query = "bar=Bordeaux";
    render(
      <QueryClientProvider client={new QueryClient()}>
        <LawyerDirectoryPage />
      </QueryClientProvider>,
    );
    const entry = screen.getByRole("complementary", { name: "Vous êtes avocat ?" });
    const link = within(entry).getByRole("link", { name: "Présenter mon cabinet" });
    expect(link.getAttribute("href")).toBe("/contact?sujet=avocat");
    // Cible tactile de 48 px et pleine largeur sous 640 px (320 et 390 px) : rien ne déborde.
    expect(link.className).toContain("min-h-12");
    expect(link.className).toContain("max-sm:w-full");
    expect(entry.textContent).toContain("Publicité · Sponsorisé");
    // Repasse n° 18 : l'avocat trouve aussi le dépôt d'une vente.
    const publish = within(entry).getByRole("link", { name: "Publier une vente" });
    expect(publish.getAttribute("href")).toBe("/publish");
    expect(publish.className).toContain("min-h-12");
  });

  it("place les encadrés « avocat » après les résultats, qui suivent le formulaire (repasse n° 16)", () => {
    mocks.fetchLawyerDirectory.mockReturnValue(new Promise(() => {}));
    mocks.query = "bar=Bordeaux";
    render(
      <QueryClientProvider client={new QueryClient()}>
        <LawyerDirectoryPage />
      </QueryClientProvider>,
    );
    const form = screen.getByRole("textbox", { name: "Rechercher un barreau" }).closest("form");
    const results = screen.getByRole("region", { name: "Résultats de l'annuaire" });
    const entry = screen.getByRole("complementary", { name: "Vous êtes avocat ?" });
    const following = Node.DOCUMENT_POSITION_FOLLOWING;
    expect(form?.compareDocumentPosition(results)).toBe(following);
    expect(results.compareDocumentPosition(entry) & following).toBe(following);
  });

  it("indique à l'avocat poursuivant comment faire corriger une fiche, vers le contact prérempli", () => {
    mocks.fetchLawyerDirectory.mockReturnValue(new Promise(() => {}));
    mocks.query = "bar=Bordeaux&saleId=11111111-1111-4111-8111-111111111111";
    render(
      <QueryClientProvider client={new QueryClient()}>
        <LawyerDirectoryPage />
      </QueryClientProvider>,
    );
    const entry = screen.getByRole("complementary", { name: "Vous poursuivez une vente ?" });
    const link = within(entry).getByRole("link", { name: "Signaler une erreur sur une fiche" });
    expect(link.getAttribute("href")).toBe(
      "/contact?sujet=avocat-poursuivant&vente=11111111-1111-4111-8111-111111111111&rubrique=fiche",
    );
    expect(entry.textContent).toContain("la fiche de cette vente");
    expect(entry.textContent).toContain("Je suis l’avocat poursuivant d’une vente");
    expect(entry.textContent).toContain("n’est pas vérifiée automatiquement");
    expect(link.className).toContain("text-action");
  });

  it("garde le lien de l'avocat poursuivant sans vente quand aucune annonce n'est sélectionnée", () => {
    mocks.fetchLawyerDirectory.mockReturnValue(new Promise(() => {}));
    mocks.query = "bar=Bordeaux";
    render(
      <QueryClientProvider client={new QueryClient()}>
        <LawyerDirectoryPage />
      </QueryClientProvider>,
    );
    const entry = screen.getByRole("complementary", { name: "Vous poursuivez une vente ?" });
    expect(within(entry).getByRole("link").getAttribute("href")).toBe(
      "/contact?sujet=avocat-poursuivant",
    );
    expect(entry.textContent).toContain("la fiche d’une vente que vous poursuivez");
    expect(entry.textContent).not.toContain("cette vente");
  });

  it("affiche « Publicité · Sponsorisé » sur les profils sponsorisés seulement", async () => {
    renderDirectory([
      profile({
        id: "a",
        displayName: "Maître Sponsorisé",
        isSponsored: true,
        placement: "active",
      }),
      profile({ id: "b", displayName: "Maître Standard" }),
    ]);
    const sponsored = (await screen.findByText("Maître Sponsorisé")).closest("article");
    const standard = screen.getByText("Maître Standard").closest("article");
    expect(sponsored).not.toBeNull();
    expect(standard).not.toBeNull();
    expect(within(sponsored as HTMLElement).getByText("Publicité · Sponsorisé")).toBeTruthy();
    expect(within(standard as HTMLElement).queryByText(/Sponsorisé/)).toBeNull();
    expect(document.body.textContent).not.toMatch(/partenaire/i);
  });

  it("propose la mise en relation avec tout avocat référencé par Immojudis, mis en avant ou non", async () => {
    renderDirectory(
      [
        profile({ id: "a", isSponsored: true, placement: "active" }),
        profile({ id: "b", displayName: "Maître Standard" }),
        profile({ id: "c", displayName: "Maître Annuaire", source: "cnb" }),
      ],
      "saleId=sale-1",
    );
    await screen.findByText("Maître Standard");
    expect(
      screen.getAllByRole("button", { name: /^Demande à/ }).map((button) => button.textContent),
    ).toEqual(["Demande à a", "Demande à b"]);
  });

  it("signale une mise en avant encore en essai comme telle, sans la dire payée", async () => {
    renderDirectory([
      profile({ id: "t", displayName: "Maître Essai", isSponsored: true, placement: "trial" }),
    ]);
    const trial = (await screen.findByText("Maître Essai")).closest("article") as HTMLElement;
    expect(
      within(trial).getByText("Publicité · Sponsorisé (période d’essai gratuite)"),
    ).toBeTruthy();
    expect(within(trial).queryByText("Publicité · Sponsorisé")).toBeNull();
    expect(
      screen.getByText(/mise en avant payante ou période d'essai de cette offre\.$/),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain("rémunèrent Immojudis");
  });

  it("décrit le classement réel des avocats", async () => {
    renderDirectory([profile({ id: "a" })]);
    const heading = await screen.findByRole("heading", {
      name: "Comment sont classés les avocats ?",
    });
    const text = heading.parentElement?.textContent ?? "";
    expect(text).toContain("barreau");
    expect(text).toContain("niveau de priorité attribué par Immojudis");
    expect(text).toContain("ordre alphabétique");
    expect(text).toContain("annuaire officiel du CNB");
    expect(text).toContain(
      "Une mise en avant ne donne aucune priorité sur les demandes de mise en relation",
    );
    expect(text).toContain("attribuée à tour de rôle parmi les avocats référencés par Immojudis");
    expect(text).toContain("ne constitue ni une notation, ni une recommandation juridique");
    // Après les résultats, à l'ancre que visent /sales, les tribunaux et le classement des annonces.
    expect(heading.id).toBe("lawyer-ranking-title");
    const results = screen.getByRole("region", { name: "Résultats de l'annuaire" });
    expect(results.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it("n'affiche que les informations de la fiche : ni adresse, ni secteur inventés", async () => {
    renderDirectory([
      profile({ id: "a", displayName: "Maître Vide", city: null, matchingLabel: null }),
      profile({
        id: "b",
        displayName: "Maître Secteurs",
        coverageLabels: ["Barreau de Bordeaux", "Libourne"],
      }),
    ]);
    const empty = (await screen.findByText("Maître Vide")).closest("article") as HTMLElement;
    expect(within(empty).queryByText("Intervention")).toBeNull();
    expect(within(empty).queryByText("Cabinet")).toBeNull();
    expect(empty.textContent).not.toMatch(/À distance|à confirmer/);
    const covered = screen.getByText("Maître Secteurs").closest("article") as HTMLElement;
    expect(within(covered).getByText("Intervention").nextElementSibling?.textContent).toBe(
      "Libourne",
    );
  });

  it("dit la source d'un profil qui ne vient pas de l'annuaire du CNB, et d'aucun autre", async () => {
    renderDirectory([
      profile({ id: "a", displayName: "Maître Référencé" }),
      profile({ id: "cnb:123", displayName: "Maître Officiel", source: "cnb" }),
    ]);
    const listed = (await screen.findByText("Maître Référencé")).closest("article") as HTMLElement;
    expect(within(listed).getByText("Référencé par Immojudis")).toBeTruthy();
    const official = screen.getByText("Maître Officiel").closest("article") as HTMLElement;
    expect(within(official).queryByText("Source")).toBeNull();
  });

  it("nomme le barreau une seule fois, que la source écrive « Barreau de » ou non", async () => {
    renderDirectory([
      profile({
        id: "a",
        displayName: "Maître Barreau",
        barAssociation: "Barreau de Bordeaux",
        coverageLabels: [],
        matchingLabel: "Barreau de bordeaux",
      }),
    ]);
    const row = (await screen.findByText("Maître Barreau")).closest("article") as HTMLElement;
    expect(within(row).getByText("Barreau").nextElementSibling?.textContent).toBe("Bordeaux");
    expect(within(row).queryByText("Intervention")).toBeNull();
  });

  it("n'affiche pas plus de trois domaines d'intervention par avocat", async () => {
    renderDirectory([
      profile({ id: "a", practiceTags: ["un", "deux", "trois", "quatre", "cinq"] }),
    ]);
    const tags = await screen.findByRole("list", { name: "Domaines d'intervention" });
    expect(
      within(tags)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Un", "Deux", "Trois"]);
  });

  describe("ventes à venir de l'avocat poursuivant (comptes payants seulement)", () => {
    const upcoming = {
      total: 7,
      sales: [
        {
          id: "0b1f7f3e-9a2c-4c55-8d5e-111111111111",
          city: "Mérignac",
          propertyType: "apartment",
          saleDate: "2026-12-01T09:00:00Z",
          startingPriceEur: 85_000,
          tribunalName: "Tribunal judiciaire de Bordeaux",
        },
        {
          id: "0b1f7f3e-9a2c-4c55-8d5e-222222222222",
          city: null,
          propertyType: null,
          saleDate: null,
          startingPriceEur: 0,
          tribunalName: null,
        },
      ],
    };
    const SECTION = "Ventes à venir en tant qu'avocat poursuivant";

    /** Le compte connecté, avec le plan que rend `/api/feature-entitlements?scope=plan`. */
    function signIn(plan: { hasAnalysisAccess: boolean; launchOffer?: true }) {
      mocks.user = { id: "account-a" };
      mocks.fetchAccessPlan.mockResolvedValue({ plan });
      mocks.fetchLawyerProsecutedSales.mockResolvedValue({ lawyers: { a: upcoming } });
    }

    it("liste ses ventes à un abonné, avec des faits publics seulement, chacune liée à sa fiche", async () => {
      signIn({ hasAnalysisAccess: true });
      renderDirectory([
        profile({ id: "a", displayName: "Maître Claire Durand" }),
        profile({ id: "b", displayName: "Maître Sans Vente" }),
      ]);
      const card = (await screen.findByText("Maître Claire Durand")).closest("article");
      const section = await within(card as HTMLElement).findByRole("region", { name: SECTION });

      expect(mocks.fetchLawyerProsecutedSales).toHaveBeenCalledWith(["a", "b"]);
      const links = within(section).getAllByRole("link");
      expect(links.map((link) => link.getAttribute("href"))).toEqual([
        "/sales/0b1f7f3e-9a2c-4c55-8d5e-111111111111",
        "/sales/0b1f7f3e-9a2c-4c55-8d5e-222222222222",
      ]);
      expect(links[0].textContent).toContain("Appartement à Mérignac");
      expect(links[0].textContent).toContain("Tribunal judiciaire de Bordeaux");
      expect(links[0].textContent).toMatch(/Mise à prix 85\s000\s€/);
      // A sale with nothing public to say still shows only what it has, never a 0 € price.
      expect(links[1].textContent).not.toMatch(/Mise à prix/);
      expect(within(section).getByText("5 autres ventes à venir non affichées.")).toBeTruthy();
      // La mention reste pour les comptes payants.
      expect(section.textContent).toContain("Rapprochement automatique");
      expect(section.textContent).toContain("vérifiez-le sur l'annonce");
      expect(section.textContent).toContain("Cette liste n'est pas une recommandation.");
      const other = screen.getByText("Maître Sans Vente").closest("article") as HTMLElement;
      expect(within(other).queryByText(/avocat poursuivant/)).toBeNull();
    });

    it("ne charge rien et n'affiche rien pour un visiteur", async () => {
      renderDirectory([profile({ id: "a", displayName: "Maître Claire Durand" })]);
      await screen.findByText("Maître Claire Durand");

      expect(mocks.fetchAccessPlan).not.toHaveBeenCalled();
      expect(mocks.fetchLawyerProsecutedSales).not.toHaveBeenCalled();
      expect(document.body.textContent).not.toMatch(/en tant qu'avocat poursuivant/);
      expect(document.body.textContent).not.toContain("Rapprochement automatique");
    });

    it("ne charge rien et n'affiche rien, pas même un teaser, pour un compte gratuit", async () => {
      signIn({ hasAnalysisAccess: false });
      renderDirectory([profile({ id: "a", displayName: "Maître Claire Durand" })]);
      await screen.findByText("Maître Claire Durand");
      await waitFor(() => expect(mocks.fetchAccessPlan).toHaveBeenCalled());

      expect(mocks.fetchLawyerProsecutedSales).not.toHaveBeenCalled();
      expect(document.body.textContent).not.toMatch(/en tant qu'avocat poursuivant/);
      expect(document.body.textContent).not.toMatch(/ventes à venir/i);
      expect(document.body.textContent).not.toContain("Rapprochement automatique");
    });

    it("ne charge rien et n'affiche rien pour un compte gratuit qui a l'offre de lancement", async () => {
      signIn({ hasAnalysisAccess: true, launchOffer: true });
      renderDirectory([profile({ id: "a", displayName: "Maître Claire Durand" })]);
      await screen.findByText("Maître Claire Durand");
      await waitFor(() => expect(mocks.fetchAccessPlan).toHaveBeenCalled());

      expect(mocks.fetchLawyerProsecutedSales).not.toHaveBeenCalled();
      expect(document.body.textContent).not.toMatch(/en tant qu'avocat poursuivant/);
      expect(document.body.textContent).not.toContain("Rapprochement automatique");
    });

    it("laisse les cartes sans liste quand la lecture échoue", async () => {
      signIn({ hasAnalysisAccess: true });
      mocks.fetchLawyerProsecutedSales.mockRejectedValue(new Error("Ventes à venir indisponibles"));
      renderDirectory([profile({ id: "a", displayName: "Maître Claire Durand" })]);
      await screen.findByText("Maître Claire Durand");
      await waitFor(() => expect(mocks.fetchLawyerProsecutedSales).toHaveBeenCalled());

      expect(screen.queryByText(SECTION)).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("garde la mention « Publicité · Sponsorisé » d'un profil mis en avant, sans rien y ajouter", async () => {
      signIn({ hasAnalysisAccess: true });
      renderDirectory([
        profile({
          id: "a",
          displayName: "Maître Sponsorisé",
          isSponsored: true,
          placement: "active",
        }),
      ]);
      const card = (await screen.findByText("Maître Sponsorisé")).closest("article") as HTMLElement;

      expect(within(card).getByText("Publicité · Sponsorisé")).toBeTruthy();
      expect(within(card).getAllByText(/Publicité · Sponsorisé/)).toHaveLength(1);
      expect(await within(card).findByRole("region", { name: SECTION })).toBeTruthy();
    });

    it("n'affiche aucune section sans vente rapprochée", async () => {
      signIn({ hasAnalysisAccess: true });
      mocks.fetchLawyerProsecutedSales.mockResolvedValue({
        lawyers: { a: { total: 0, sales: [] } },
      });
      renderDirectory([profile({ id: "a" }), profile({ id: "b", displayName: "Maître Autre" })]);
      await screen.findByText("Maître Autre");
      await waitFor(() => expect(mocks.fetchLawyerProsecutedSales).toHaveBeenCalled());

      expect(screen.queryByText(SECTION)).toBeNull();
    });

    it("ne demande que les profils Immojudis, jamais ceux de l'annuaire officiel", async () => {
      signIn({ hasAnalysisAccess: true });
      renderDirectory([
        profile({ id: "a", displayName: "Maître Référencé" }),
        profile({ id: "cnb:123", displayName: "Maître Officiel", source: "cnb" }),
      ]);
      await screen.findByText("Maître Référencé");
      await waitFor(() => expect(mocks.fetchLawyerProsecutedSales).toHaveBeenCalled());

      expect(mocks.fetchLawyerProsecutedSales).toHaveBeenCalledWith(["a"]);
    });
  });

  describe("filtres lus dans l'adresse, côté navigateur", () => {
    it("remplit le formulaire et interroge l'annuaire avec les filtres de l'adresse", async () => {
      renderDirectory([profile({ id: "a" })], "bar=Pau&saleId=abc&city=Tarbes&department=64&x=1");

      await screen.findByRole("heading", { name: "Avocats de l'annuaire" });

      expect(mocks.fetchLawyerDirectory).toHaveBeenCalledTimes(1);
      expect(mocks.fetchLawyerDirectory).toHaveBeenCalledWith({
        bar: "Pau",
        saleId: "abc",
        city: "Tarbes",
        department: "64",
      });
      // Pour une annonce, le champ montre le barreau du tribunal que l'annuaire a cherché.
      expect(
        (screen.getByPlaceholderText("Bordeaux, Paris, Lyon…") as HTMLInputElement).value,
      ).toBe("Bordeaux");
      expect(document.querySelector('input[name="saleId"]')?.getAttribute("value")).toBe("abc");
      expect(screen.getByRole("link", { name: "Retour à l'annonce" }).getAttribute("href")).toBe(
        "/sales/abc",
      );
    });

    it("garde la dernière valeur d'un paramètre répété, comme la page serveur d'avant", async () => {
      renderDirectory([profile({ id: "a" })], "saleId=x&saleId=abc&bar=Lyon&bar=Paris");

      await screen.findByRole("heading", { name: "Avocats de l'annuaire" });

      expect(mocks.fetchLawyerDirectory).toHaveBeenCalledWith({ saleId: "abc", bar: "Paris" });
    });

    it("sans annonce, garde dans le champ le barreau demandé", async () => {
      renderDirectory([profile({ id: "a" })], "bar=Pau");

      await screen.findByRole("heading", { name: "Avocats de l'annuaire" });

      expect(
        (screen.getByPlaceholderText("Bordeaux, Paris, Lyon…") as HTMLInputElement).value,
      ).toBe("Pau");
    });

    it("sans filtre : laisse le champ de recherche et l'annuaire du CNB, sans interroger l'annuaire (repasse n° 5)", async () => {
      renderDirectory([profile({ id: "a" })], "");

      expect(await screen.findByRole("link", { name: /Ouvrir l'annuaire du CNB/ })).toBeTruthy();
      expect(screen.getByRole("textbox", { name: "Rechercher un barreau" })).toBeTruthy();
      expect(mocks.fetchLawyerDirectory).not.toHaveBeenCalled();
      expect(screen.queryByText("Maître Dupont")).toBeNull();
      expect(screen.getByRole("link", { name: "Retour aux ventes" }).getAttribute("href")).toBe(
        "/sales",
      );
      expect(document.querySelector('input[name="saleId"]')).toBeNull();
    });

    it("?department= interroge l'annuaire sur le département et affiche son libellé", async () => {
      mocks.query = "department=13";
      mocks.fetchLawyerDirectory.mockResolvedValue({
        lawyers: [profile({ id: "a", barAssociation: "Aix-en-Provence" })],
        pagination: { page: 1, pageSize: 50, total: 1, hasMore: false },
        sectorLabel: "Bouches-du-Rhône (13)",
        barAssociation: null,
        isDemo: false,
        officialSource: null,
      } satisfies LawyerDirectoryResponse);
      render(
        <QueryClientProvider client={new QueryClient()}>
          <LawyerDirectoryPage />
        </QueryClientProvider>,
      );

      expect(await screen.findByRole("heading", { name: "Bouches-du-Rhône (13)" })).toBeTruthy();
      expect(mocks.fetchLawyerDirectory).toHaveBeenCalledWith({ department: "13" });
    });
  });

  describe("champ « Rechercher un barreau » : ce que la personne y écrit", () => {
    const SALE = "11111111-1111-4111-8111-111111111111";
    const field = () => screen.getByRole("textbox", { name: "Rechercher un barreau" });
    const fieldValue = () => (field() as HTMLInputElement).value;
    const type = (value: string) => fireEvent.change(field(), { target: { value } });

    /** L'annuaire répond par le barreau demandé ; pour une annonce, par celui de son tribunal. */
    function answerWithSearchedBar() {
      mocks.fetchLawyerDirectory.mockImplementation(
        async ({ saleId, bar }: { saleId?: string; bar?: string }) => {
          const barAssociation = saleId ? "Bordeaux" : (bar ?? null);
          return {
            lawyers: [profile({ id: "a" })],
            sectorLabel: `Barreau de ${barAssociation}`,
            barAssociation,
            isDemo: false,
            officialSource: null,
          } satisfies LawyerDirectoryResponse;
        },
      );
    }

    function directory(client = new QueryClient()) {
      return (
        <QueryClientProvider client={client}>
          <LawyerDirectoryPage />
        </QueryClientProvider>
      );
    }

    /** Affiche la page servie, laisse la personne agir, puis fait arriver les scripts. */
    async function hydrateAfter(query: string, before: () => void) {
      answerWithSearchedBar();
      mocks.query = query;
      mocks.prerendering = true;
      const container = document.body.appendChild(document.createElement("div"));
      container.innerHTML = renderToString(directory());
      mocks.prerendering = false;
      before();
      const served = { title: screen.getByRole("heading", { level: 1 }), field: field() };
      const errors: string[] = [];
      const root = await act(async () =>
        hydrateRoot(container, directory(), {
          onRecoverableError: (error) => errors.push(String(error)),
        }),
      );
      // Seul l'abandon voulu de la frontière au prérendu : tout autre signale un écart serveur/navigateur.
      expect(errors).toEqual([expect.stringContaining("BAILOUT_TO_CLIENT_SIDE_RENDERING")]);
      onTestFinished(async () => {
        await act(async () => root.unmount());
        container.remove();
      });
      return served;
    }

    it("garde le texte et le focus antérieurs aux scripts, sans recréer la page servie", async () => {
      const served = await hydrateAfter("bar=Pau", () => {
        field().focus();
        type("Lyon");
      });
      expect(await screen.findByRole("heading", { name: /Barreau de Pau$/ })).toBeTruthy();
      expect(screen.getByRole("heading", { level: 1 })).toBe(served.title);
      expect(field()).toBe(served.field);
      expect(document.activeElement).toBe(served.field);
      expect(fieldValue()).toBe("Lyon");
    });

    it("complète la page servie avec l'annonce de l'adresse, sans toucher au texte écrit", async () => {
      await hydrateAfter(`saleId=${SALE}`, () => type("Lyon"));
      await screen.findByRole("heading", { name: /Barreau de Bordeaux$/ });
      expect(screen.getByRole("link", { name: "Retour à l'annonce" }).getAttribute("href")).toBe(
        `/sales/${SALE}`,
      );
      expect(document.querySelector('input[name="saleId"]')?.getAttribute("value")).toBe(SALE);
      expect(fieldValue()).toBe("Lyon");
    });

    it.each([
      ["un autre barreau", "Lyon", false],
      ["le même barreau", "Bordeaux", true],
      ["le même barreau, écrit autrement", " bordeaux ", true],
      ["un champ vidé", "", true],
    ])("depuis une annonce, cherche %s : « %s », annonce gardée %s", async (_, bar, keepsSale) => {
      await hydrateAfter(`saleId=${SALE}`, () => type("Pau"));
      await screen.findByRole("heading", { name: /Barreau de Bordeaux$/ });
      const form = field().closest("form") as HTMLFormElement;
      // Un premier envoi vers un autre barreau ne décide pas du suivant (retour arrière du navigateur).
      fireEvent.submit(form);
      type(bar);
      fireEvent.submit(form);
      expect(Object.fromEntries(new FormData(form))).toEqual(
        keepsSale ? { saleId: SALE, bar } : { bar },
      );
    });

    it("remplit le champ resté vide avec le barreau de l'annonce, en gardant le focus", async () => {
      const served = await hydrateAfter(`saleId=${SALE}`, () => field().focus());
      await waitFor(() => expect(fieldValue()).toBe("Bordeaux"));
      expect(document.activeElement).toBe(served.field);
    });

    it("garde le texte écrit pendant que l'annuaire cherche le barreau de l'annonce", async () => {
      let answer = (_: LawyerDirectoryResponse) => {};
      mocks.fetchLawyerDirectory.mockReturnValue(
        new Promise<LawyerDirectoryResponse>((resolve) => {
          answer = resolve;
        }),
      );
      mocks.query = `saleId=${SALE}`;
      render(directory());
      type("Lyon");
      answer({
        lawyers: [profile({ id: "a" })],
        sectorLabel: "Barreau de Bordeaux",
        barAssociation: "Bordeaux",
        isDemo: false,
        officialSource: null,
      });
      await screen.findByRole("heading", { name: /Barreau de Bordeaux$/ });
      expect(fieldValue()).toBe("Lyon");
    });

    it("suit l'adresse d'un filtre à l'autre, même après une saisie", async () => {
      answerWithSearchedBar();
      const client = new QueryClient();
      mocks.query = "bar=Pau";
      const { rerender } = render(directory(client));
      const goTo = (query: string) => {
        mocks.query = query;
        rerender(directory(client));
      };
      expect(fieldValue()).toBe("Pau");
      type("Lyon");
      goTo(`saleId=${SALE}`);
      await waitFor(() => expect(fieldValue()).toBe("Bordeaux"));
      type("Lyon");
      goTo("");
      expect(fieldValue()).toBe("");
      goTo("bar=Pau");
      expect(fieldValue()).toBe("Pau");
      await screen.findByRole("heading", { name: /Barreau de Pau$/ });
    });
  });

  describe("état vide et pages suivantes", () => {
    it("nomme le barreau de l'annonce quand il n'y a aucun avocat, et le met dans le champ (repasse n° 4)", async () => {
      mocks.query = "saleId=52d72de3-d795-492e-be50-58eb72d2eb47";
      mocks.fetchLawyerDirectory.mockResolvedValue({
        lawyers: [],
        pagination: { page: 1, pageSize: 50, total: 0, hasMore: false },
        sectorLabel: "Barreau de Aix-en-Provence",
        barAssociation: "Aix-en-Provence",
        isDemo: false,
        officialSource: null,
      } satisfies LawyerDirectoryResponse);
      render(
        <QueryClientProvider client={new QueryClient()}>
          <LawyerDirectoryPage />
        </QueryClientProvider>,
      );

      expect(
        await screen.findByRole("heading", {
          name: "Aucun avocat trouvé pour le barreau de Aix-en-Provence",
        }),
      ).toBeTruthy();
      expect(
        (screen.getByPlaceholderText("Bordeaux, Paris, Lyon…") as HTMLInputElement).value,
      ).toBe("Aix-en-Provence");
    });

    it("« Voir les avocats suivants » ajoute la page suivante sous la première", async () => {
      mocks.query = "bar=Paris";
      const first = Array.from({ length: 2 }, (_, index) =>
        profile({ id: `p1-${index}`, displayName: `Maître Premier ${index}` }),
      );
      mocks.fetchLawyerDirectory
        .mockResolvedValueOnce({
          lawyers: first,
          pagination: { page: 1, pageSize: 2, total: 3, hasMore: true },
          sectorLabel: "Barreau de Paris",
          barAssociation: "Paris",
          isDemo: false,
          officialSource: null,
        } satisfies LawyerDirectoryResponse)
        .mockResolvedValueOnce({
          lawyers: [profile({ id: "p2-0", displayName: "Maître Suivant" })],
          pagination: { page: 2, pageSize: 2, total: 3, hasMore: false },
          sectorLabel: "Barreau de Paris",
          barAssociation: "Paris",
          isDemo: false,
          officialSource: null,
        } satisfies LawyerDirectoryResponse);
      render(
        <QueryClientProvider client={new QueryClient()}>
          <LawyerDirectoryPage />
        </QueryClientProvider>,
      );

      const button = await screen.findByRole("button", { name: "Voir les avocats suivants" });
      expect(screen.getByRole("status").textContent).toBe("3 avocats, 2 affichés");
      button.click();

      expect(await screen.findByText("Maître Suivant")).toBeTruthy();
      expect(screen.getByText("Maître Premier 0")).toBeTruthy();
      expect(mocks.fetchLawyerDirectory).toHaveBeenLastCalledWith({ bar: "Paris", page: 2 });
      expect(screen.queryByRole("button", { name: "Voir les avocats suivants" })).toBeNull();
      expect(screen.getByRole("status").textContent).toBe("3 avocats");
    });
  });
});
