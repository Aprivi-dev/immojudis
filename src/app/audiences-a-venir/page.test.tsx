// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dedupeHearings,
  mapHearingRows,
  windowHearings,
  type UpcomingHearingRow,
} from "@/lib/upcoming-hearings";

const mocks = vi.hoisted(() => ({
  hearings: vi.fn(),
  activity: vi.fn(),
  mustFail: vi.fn(),
  replace: vi.fn(),
  query: "",
  auth: { user: null as null | { id: string }, loading: false },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mocks.replace, push: vi.fn() }),
  usePathname: () => "/audiences-a-venir",
  useSearchParams: () => new URLSearchParams(mocks.query),
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => mocks.auth }));
// Le formulaire de création d'alerte (chargé à la demande) a ses propres tests.
vi.mock("next/dynamic", () => ({
  default: () =>
    function FormStub(props: { criteria: Record<string, unknown> }) {
      return <div data-testid="sector-alert-form" data-criteria={JSON.stringify(props.criteria)} />;
    },
}));

vi.mock("@/lib/upcoming-hearings.server", () => ({
  tryLoadUpcomingHearings: mocks.hearings,
}));
vi.mock("@/lib/runtime-phase", () => ({ isProductionRuntime: mocks.mustFail }));
vi.mock("@/lib/public-tribunal-directory.server", () => ({
  tryLoadPublicTribunalDirectory: async () => ({ status: "ok", items: [] }),
}));
vi.mock("@/lib/public-tribunal-activity.server", () => ({
  loadPublicTribunalActivity: mocks.activity,
  PUBLIC_TRIBUNAL_ACTIVITY_REVALIDATE_SECONDS: 3600,
}));

import { PUBLIC_TRIBUNAL_ACTIVITY_REVALIDATE_SECONDS } from "@/lib/public-tribunal-activity.server";
import { HearingsListing } from "./hearings-list";
import { listHearings } from "./hearings-rows";
import Page, { generateMetadata, revalidate } from "./page";

/** Mardi 20 octobre 2026, 10 h à Paris. */
const NOW = new Date("2026-10-20T08:00:00Z");

let counter = 0;
function row(overrides: Partial<UpcomingHearingRow> = {}): UpcomingHearingRow {
  counter += 1;
  return {
    id: `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`,
    sale_date: "2026-10-22T12:00:00Z",
    date_only: false,
    property_type: "apartment",
    city: "Bobigny",
    department: "93",
    tribunal_code: "bobigny",
    tribunal_name: "TJ Bobigny",
    tribunal_city: "Bobigny",
    starting_price_eur: 40_000 + counter,
    total_count: 3,
    ...overrides,
  };
}

function serve(rows: UpcomingHearingRow[], totalCount = rows.length) {
  mocks.hearings.mockResolvedValue({ status: "ok", hearings: mapHearingRows(rows), totalCount });
}

const ACTIVITY_ITEM = {
  code: "bobigny",
  name: "Bobigny",
  searchName: "TJ Bobigny",
  city: "Bobigny",
  department: "93",
  upcomingCount: 9,
  nextSaleDate: null,
  medianStartingPriceEur: null,
  houseCount: 0,
  apartmentCount: 0,
  otherCount: 0,
};

beforeEach(() => {
  counter = 0;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  process.env.SITE_URL = "https://immojudis.com";
  mocks.hearings.mockReset();
  mocks.replace.mockReset();
  mocks.query = "";
  mocks.auth = { user: null, loading: false };
  mocks.mustFail.mockReset();
  mocks.mustFail.mockReturnValue(false);
  mocks.activity.mockReset();
  mocks.activity.mockResolvedValue({ status: "ok", items: [ACTIVITY_ITEM] });
  serve([
    row(),
    row({ sale_date: "2026-10-22T08:00:00Z", city: "Pantin" }),
    row({ sale_date: "2026-11-05T12:00:00Z", tribunal_code: "paris", tribunal_name: "TJ Paris" }),
  ]);
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  delete process.env.SITE_URL;
});

describe("/audiences-a-venir : génération et indexation", () => {
  it("est rafraîchie toutes les heures", () => {
    expect(revalidate).toBe(3600);
    expect(revalidate).toBe(PUBLIC_TRIBUNAL_ACTIVITY_REVALIDATE_SECONDS);
  });

  it("est indexable avec trois audiences, avec canonical et Open Graph", async () => {
    const metadata = await generateMetadata();
    expect(metadata.robots).toBeUndefined();
    expect(metadata.title).toEqual({
      absolute: "Calendrier des ventes aux enchères immobilières au tribunal",
    });
    expect(metadata.alternates?.canonical).toBe("/audiences-a-venir");
    expect(metadata.openGraph).toMatchObject({ url: "/audiences-a-venir", siteName: "Immojudis" });
    expect(String(metadata.description)).toContain(
      "3 audiences de ventes judiciaires dans les 30 prochains jours (dont 2 dans les 7 prochains)",
    );
    expect(String(metadata.description).length).toBeLessThanOrEqual(158);
  });

  it("passe en noindex, follow sous le seuil de trois audiences, et reste servie", async () => {
    serve([row(), row({ sale_date: "2026-10-23T12:00:00Z" })]);
    const metadata = await generateMetadata();
    expect(metadata.robots).toEqual({ index: false, follow: true });
    expect(metadata.alternates?.canonical).toBe("/audiences-a-venir");
    render(await Page());
    expect(screen.getByRole("heading", { level: 1 })).toBeTruthy();
  });

  it("compte une vente publiée par deux sources une seule fois (même clé d'adresse source)", async () => {
    serve([
      row({ id: "a", starting_price_eur: 50_000, source_group: "group-1" }),
      row({ id: "b", starting_price_eur: 50_000, source_group: "group-1" }),
      row({ id: "c", starting_price_eur: 60_000 }),
    ]);
    const metadata = await generateMetadata();
    expect(String(metadata.description)).toContain("2 audiences");
    expect(metadata.robots).toEqual({ index: false, follow: true });
  });

  it("garde deux lots distincts du même tribunal, du même jour et au même prix", async () => {
    serve([
      row({ id: "a", starting_price_eur: 50_000, source_group: "group-1" }),
      row({ id: "b", starting_price_eur: 50_000, source_group: "group-2" }),
      row({ id: "c", starting_price_eur: 50_000 }),
    ]);
    const metadata = await generateMetadata();
    expect(String(metadata.description)).toContain("3 audiences");
  });

  it("répond noindex et dit l'indisponibilité quand la lecture échoue pendant le build", async () => {
    mocks.hearings.mockResolvedValue({ status: "error" });
    const metadata = await generateMetadata();
    expect(metadata.robots).toEqual({ index: false, follow: true });
    render(await Page());
    expect(
      screen.getByRole("heading", { name: "Audiences momentanément indisponibles" }),
    ).toBeTruthy();
    expect(screen.queryByText("Aucune audience à date annoncée")).toBeNull();
  });

  it("lève l'erreur à l'exécution : la dernière bonne page reste servie", async () => {
    mocks.hearings.mockResolvedValue({ status: "error" });
    mocks.mustFail.mockReturnValue(true);
    await expect(generateMetadata()).rejects.toThrow("indisponibles");
    await expect(Page()).rejects.toThrow("indisponibles");
  });
});

describe("/audiences-a-venir : contenu", () => {
  it("transmet l'origine à la fiche dans le navigateur seulement (« Retour aux audiences »)", async () => {
    render(await Page());
    const link = screen.getAllByRole("link", { name: /Pantin/ })[0]!;
    expect(link.getAttribute("href")).toBe("/sales/00000000-0000-4000-8000-000000000002");
    fireEvent.pointerEnter(link);
    expect(link.getAttribute("href")).toBe(
      "/sales/00000000-0000-4000-8000-000000000002?from=%2Faudiences-a-venir",
    );
  });

  it("groupe par fenêtre, par jour puis par tribunal, avec un lien vers chaque fiche", async () => {
    render(await Page());

    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual([
      "Calendrier des ventes aux enchères immobilières au tribunal",
    ]);
    const week = screen.getByRole("region", { name: /Dans les 7 prochains jours/ });
    expect(week.textContent).toContain("2 audiences");
    const day = within(week).getByRole("region", { name: /jeudi 22 octobre 2026/ });
    expect(within(day).getByRole("heading", { level: 4 }).textContent).toBe(
      "Tribunal judiciaire de Bobigny",
    );
    const links = within(day)
      .getAllByRole("link")
      .map((link) => link.getAttribute("href"));
    // La page du tribunal, puis les deux fiches (la plus tôt dans la journée d'abord).
    expect(links).toEqual([
      "/tribunaux/tribunal-judiciaire-bobigny",
      "/sales/00000000-0000-4000-8000-000000000002",
      "/sales/00000000-0000-4000-8000-000000000001",
    ]);
    expect(day.textContent).toContain("Pantin (93)");
    expect(day.textContent).toContain("à 10\u00a0h\u00a000");
    expect(day.textContent).toContain("Mise à prix");

    const later = screen.getByRole("region", { name: /Du 8e au 30e jour/ });
    expect(later.textContent).toContain("1 audience");
    expect(within(later).getByRole("heading", { level: 4 }).textContent).toBe(
      "Tribunal judiciaire de Paris",
    );
  });

  it("dit « aujourd'hui » et « demain » et « heure à confirmer » quand l'heure est inconnue", async () => {
    serve([
      row({ sale_date: "2026-10-19T22:00:00Z", date_only: true }),
      row({ sale_date: "2026-10-20T22:00:00Z", date_only: true }),
    ]);
    render(await Page());
    expect(
      screen.getByRole("region", { name: /mardi 20 octobre 2026 \(aujourd’hui\)/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole("region", { name: /mercredi 21 octobre 2026 \(demain\)/ }),
    ).toBeTruthy();
    expect(document.body.textContent).toContain("heure à confirmer");
    expect(document.body.textContent).not.toMatch(/ à 0 h|à 00 h/);
  });

  it("ne met « aujourd'hui » et « demain » que dans le navigateur : le HTML du serveur n'en porte pas", async () => {
    serve([
      row({ sale_date: "2026-10-19T22:00:00Z", date_only: true }),
      row({ sale_date: "2026-10-20T22:00:00Z", date_only: true }),
    ]);
    const html = renderToString(await Page());
    // La page est servie jusqu'à une heure : le jour relatif dépend de l'horloge du lecteur.
    expect(html).toContain("mardi 20 octobre 2026");
    expect(html).toContain("mercredi 21 octobre 2026");
    expect(html).not.toContain("aujourd’hui");
    expect(html).not.toContain("demain");
    expect(html).toContain('<time dateTime="2026-10-20">');
  });

  it("recalcule « aujourd'hui » avec l'horloge du lecteur, pas avec celle de la génération", async () => {
    serve([
      row({ sale_date: "2026-10-19T22:00:00Z", date_only: true }),
      row({ sale_date: "2026-10-20T22:00:00Z", date_only: true }),
    ]);
    const view = await Page();
    // Le lecteur ouvre la page le lendemain : le jour qui était « aujourd'hui » n'a plus de repère.
    vi.setSystemTime(new Date("2026-10-21T08:00:00Z"));
    render(view);
    const first = screen.getByText(/mardi 20 octobre 2026/);
    expect(first.textContent).toBe("mardi 20 octobre 2026");
    expect(screen.getByText(/mercredi 21 octobre 2026/).textContent).toBe(
      "mercredi 21 octobre 2026 (aujourd’hui)",
    );
  });

  it("tient l'introduction en une phrase, avec les termes définis, et replie la mise en garde", async () => {
    const { container } = render(await Page());
    const header = container.querySelector("header") as HTMLElement;
    const intro = header.querySelector("details")?.previousElementSibling as HTMLElement;
    expect(intro.textContent).toBe(
      "Les audiences d’adjudication des 7 puis des 30 prochains jours, avec la mise à prix de chaque bien, jour par jour et tribunal par tribunal.",
    );
    expect(within(intro).getByRole("button", { name: "Définition : adjudication" })).toBeTruthy();
    expect(within(intro).getByRole("button", { name: "Définition : mise à prix" })).toBeTruthy();
    // La mise en garde est repliée, et dit qu'une date peut changer sans prétendre qu'aucun report n'y est.
    const warning = header.querySelector("details") as HTMLDetailsElement;
    expect(warning.open).toBe(false);
    expect(warning.textContent).toContain(
      "Les ventes dont le report est connu n’y figurent pas ; une date peut encore changer.",
    );
    expect(warning.textContent).not.toContain("une vente reportée n’y est pas");
  });

  it("n'affiche aucune adresse exacte", async () => {
    mocks.hearings.mockResolvedValue({
      status: "ok",
      hearings: mapHearingRows([
        {
          ...row(),
          address: "12 rue Privée",
          latitude: 48.9,
          longitude: 2.4,
        } as UpcomingHearingRow,
      ]),
      totalCount: 1,
    });
    const { container } = render(await Page());
    expect(container.textContent).not.toContain("Privée");
    expect(container.textContent).not.toContain("48.9");
  });

  it("nomme le tribunal sans lien quand l'activité des tribunaux est indisponible", async () => {
    mocks.activity.mockResolvedValue({ status: "error" });
    render(await Page());
    const heading = screen.getAllByRole("heading", { level: 4 })[0];
    expect(heading.textContent).toBe("Tribunal judiciaire de Bobigny");
    expect(within(heading).queryByRole("link")).toBeNull();
  });

  it("dit qu'aucune audience n'est annoncée plutôt que d'afficher une page vide", async () => {
    serve([]);
    render(await Page());
    expect(screen.getByRole("heading", { name: "Aucune audience à date annoncée" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: /Dans les 7 prochains jours/ })).toBeNull();
    const metadata = await generateMetadata();
    expect(metadata.robots).toEqual({ index: false, follow: true });
    // Le mot des annonces, pas le jargon interne « date sourcée ».
    expect(String(metadata.description)).toContain("à date annoncée");
    expect(String(metadata.description)).not.toContain("sourcée");
  });

  it("signale une liste tronquée par la limite de lecture", async () => {
    serve([row(), row(), row()], 1500);
    render(await Page());
    expect(screen.getByRole("note").textContent).toContain("limitée aux premières audiences");
  });

  it("rappelle que la date vient de l'annonce, sans conseil", async () => {
    const { container } = render(await Page());
    const intro = container.querySelector("header")?.textContent ?? "";
    expect(intro).toContain("Date issue de l’annonce, à vérifier auprès de l’avocat poursuivant.");
    expect(intro).toContain("ne constitue pas un conseil juridique");
    expect(intro).not.toMatch(/investir|rentab|opportunit/i);
  });

  it("émet un fil d'Ariane", async () => {
    const { container } = render(await Page());
    const blocks = [...container.querySelectorAll('script[type="application/ld+json"]')].map(
      (script) => JSON.parse(script.textContent ?? "{}"),
    );
    const breadcrumb = blocks.find((block) => block["@type"] === "BreadcrumbList");
    expect(breadcrumb.itemListElement.map((item: { name: string }) => item.name)).toEqual([
      "Accueil",
      "Tribunaux",
      "Audiences à venir",
    ]);
    expect(breadcrumb.itemListElement.at(-1).item).toBe("https://immojudis.com/audiences-a-venir");
  });

  it("place le fil d'Ariane au-dessus du titre", async () => {
    const { container } = render(await Page());
    const trail = screen.getByRole("navigation", { name: "Fil d’Ariane" });
    const title = screen.getByRole("heading", { level: 1 });
    const position = (node: Element) => Array.from(container.querySelectorAll("*")).indexOf(node);
    expect(position(trail)).toBeLessThan(position(title));
    expect(trail.textContent).toContain("Tribunaux");
  });
});

describe("/audiences-a-venir : filtre par département et jours repliables", () => {
  const MIXED = () => [
    row({ city: "Bobigny", department: "93" }),
    row({ city: "Pantin", department: "93", sale_date: "2026-10-22T08:00:00Z" }),
    row({
      city: "Bordeaux",
      department: "33",
      tribunal_code: "bordeaux",
      tribunal_name: "TJ Bordeaux",
      sale_date: "2026-10-23T12:00:00Z",
    }),
    row({
      city: "Pau",
      department: "64",
      tribunal_code: "pau",
      tribunal_name: "TJ Pau",
      sale_date: "2026-11-05T12:00:00Z",
    }),
  ];

  it("propose la liste déroulante des seuls départements qui ont une audience, avec leur nombre", async () => {
    serve(MIXED());
    render(await Page());
    const select = screen.getByRole("combobox", { name: "Département" }) as HTMLSelectElement;
    expect(select.value).toBe("");
    const options = Array.from(select.options).map((option) => option.textContent);
    expect(options).toEqual([
      "Tous les départements",
      "Gironde (33) · 1 audience",
      "Pyrénées-Atlantiques (64) · 1 audience",
      "Seine-Saint-Denis (93) · 2 audiences",
    ]);
  });

  it("filtre sur le paramètre d'adresse, affiche le nombre et propose l'alerte du département", async () => {
    serve(MIXED());
    mocks.query = "departement=93";
    render(await Page());
    const week = screen.getByRole("region", { name: /Dans les 7 prochains jours/ });
    expect(week.textContent).toContain("2 audiences");
    expect(week.textContent).toContain("Bobigny (93)");
    expect(week.textContent).not.toContain("Bordeaux");
    expect(screen.queryByRole("region", { name: /Du 8e au 30e jour/ })).toBeNull();
    expect(screen.getByRole("status").textContent).toContain(
      "2 audiences dans le département Seine-Saint-Denis (93)",
    );
    // Alerte du département (chargée à la demande) : un visiteur passe par la connexion et retrouve ses critères.
    expect(
      (
        await screen.findByRole("link", { name: "Recevoir les nouvelles ventes de ce secteur" })
      ).getAttribute("href"),
    ).toBe("/login?redirect=%2Falertes%2Fcreer%3Fdepartment%3D93&mode=investor&reason=alerte");
    // La liste filtrée est courte : tous les jours sont dépliés.
    for (const details of document.querySelectorAll("details[open]")) {
      expect(details).toBeTruthy();
    }
  });

  it("ignore un département inconnu ou mal écrit : la liste complète", async () => {
    serve(MIXED());
    for (const query of ["departement=99", "departement=abc", "departement="]) {
      mocks.query = query;
      const { unmount } = render(await Page());
      expect(
        screen.getByRole("region", { name: /Dans les 7 prochains jours/ }).textContent,
      ).toContain("3 audiences");
      expect(
        screen.queryByRole("link", { name: "Recevoir les nouvelles ventes de ce secteur" }),
      ).toBeNull();
      unmount();
    }
  });

  it("dit qu'un département n'a pas d'audience dans la fenêtre au lieu d'une page vide", async () => {
    serve(MIXED());
    mocks.query = "departement=64";
    render(await Page());
    expect(screen.queryByRole("region", { name: /Dans les 7 prochains jours/ })).toBeNull();
    expect(screen.getByRole("region", { name: /Du 8e au 30e jour/ }).textContent).toContain(
      "Pau (64)",
    );
  });

  it("met le choix dans l'adresse, sans remonter la page, et le retire pour « Tous »", async () => {
    serve(MIXED());
    render(await Page());
    fireEvent.change(screen.getByRole("combobox", { name: "Département" }), {
      target: { value: "33" },
    });
    expect(mocks.replace).toHaveBeenLastCalledWith("/audiences-a-venir?departement=33", {
      scroll: false,
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Département" }), {
      target: { value: "" },
    });
    expect(mocks.replace).toHaveBeenLastCalledWith("/audiences-a-venir", { scroll: false });
  });

  it("sans filtre, et pour la frontière Suspense du serveur, toutes les audiences sont dans le HTML, filtre grisé avant l'hydratation", async () => {
    serve(MIXED());
    const html = renderToString(await Page());
    for (const city of ["Bobigny", "Pantin", "Bordeaux", "Pau"]) expect(html).toContain(city);
    const fallback = renderToString(
      <HearingsListing
        listing={listHearings(
          windowHearings(dedupeHearings(mapHearingRows(MIXED())), NOW),
          {},
          NOW,
        )}
        departments={[{ code: "33", label: "Gironde (33)", count: 1 }]}
        department={null}
      />,
    );
    for (const city of ["Bobigny", "Pantin", "Bordeaux", "Pau"]) expect(fallback).toContain(city);
    expect(fallback).toMatch(/<select[^>]*disabled/);
    expect(fallback).not.toContain("Recevoir les nouvelles ventes de ce secteur");
  });

  it("replie les jours : seuls les deux premiers de la semaine sont ouverts sans filtre", async () => {
    serve([
      row({ sale_date: "2026-10-20T12:00:00Z" }),
      row({ sale_date: "2026-10-21T12:00:00Z" }),
      row({ sale_date: "2026-10-22T12:00:00Z" }),
      row({ sale_date: "2026-11-05T12:00:00Z" }),
    ]);
    render(await Page());
    const details = Array.from(document.querySelectorAll("details")).filter((element) =>
      element.querySelector("h3"),
    ) as HTMLDetailsElement[];
    expect(details.map((element) => element.open)).toEqual([true, true, false, false]);
    // Fermés, ils restent dans la page, lisibles : le contenu n'est pas retiré.
    expect(details[3].textContent).toContain("Mise à prix");
  });

  it("dessine les 30 jours en points : un jour qui a des audiences mène à sa liste et l'ouvre", async () => {
    serve([
      row({ sale_date: "2026-10-20T12:00:00Z" }),
      row({ sale_date: "2026-11-05T12:00:00Z" }),
      row({ sale_date: "2026-11-05T12:00:00Z" }),
    ]);
    render(await Page());
    const calendar = screen
      .getAllByRole("list")
      .find((list) => list.tagName === "OL" && list.children.length === 30)!;
    const links = within(calendar).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("aria-label"))).toEqual([
      "mardi 20 octobre 2026 : 1 audience",
      "jeudi 5 novembre 2026 : 2 audiences",
    ]);
    expect(links[1]!.getAttribute("href")).toBe("#jour-2026-11-05");
    const day = screen
      .getByRole("region", { name: /jeudi 5 novembre 2026/ })
      .querySelector("details")!;
    expect(day.open).toBe(false);
    fireEvent.click(links[1]!);
    expect(day.open).toBe(true);
  });
});
