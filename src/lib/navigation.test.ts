import { describe, expect, it } from "vitest";
import {
  ACCOUNT_LINKS,
  accountLinksFor,
  ariaCurrent,
  currentItem,
  isAdminPath,
  isCatalogueReturn,
  isCurrentPath,
  loginPathWithRedirect,
  linkPrefetch,
  loginReason,
  pathWithSearch,
  safeSalesReturnTo,
  saleDetailPath,
  salesCompareHref,
  salesReturnHref,
  salesReturnLabel,
  personalTab,
  searchParamsToRecord,
  SITE_SECTIONS,
  sectionPaths,
} from "./navigation";
import { PREPARATION_PATH } from "./auction-preparation";
import { OBSERVATORY_PATH } from "./observatory";
import { HOSTILE_LOCAL_LOOKING_PATHS } from "@/test/open-redirect-cases";
import { COMPARE_SALE_PARAM } from "./search/sale-comparison";
import { validateSalesSearch } from "./search/search-url-state";

describe("isCatalogueReturn", () => {
  it("reconnaît une recherche du catalogue, avec ou sans critères, et rien d'autre", () => {
    expect(isCatalogueReturn("/sales")).toBe(true);
    expect(isCatalogueReturn("/sales?city=Lyon&map=true")).toBe(true);
    expect(isCatalogueReturn("/favoris")).toBe(false);
    expect(isCatalogueReturn("/sales/abc")).toBe(false);
    expect(isCatalogueReturn("/salesx")).toBe(false);
    expect(isCatalogueReturn(undefined)).toBe(false);
  });
});

describe("salesCompareHref", () => {
  const id = "52d72de3-d795-492e-be50-58eb72d2eb47";

  it("ouvre le catalogue avec la vente dans la comparaison, en gardant les critères d'origine", () => {
    expect(salesCompareHref("/sales?city=Lyon&page=2", id)).toBe(
      `/sales?city=Lyon&page=2&${COMPARE_SALE_PARAM}=${id}#sale-card-${id}`,
    );
    expect(salesCompareHref(undefined, id)).toBe(`/sales?comparer=${id}#sale-card-${id}`);
    // Un « ? » non encodé dans une valeur reste dans la valeur, le critère n'est pas perdu.
    expect(salesCompareHref("/sales?city=a?b", id)).toBe(
      `/sales?city=a%3Fb&comparer=${id}#sale-card-${id}`,
    );
  });

  it("revient au catalogue sans critères quand on vient d'ailleurs ou d'une origine refusée", () => {
    expect(salesCompareHref("/favoris", id)).toBe(`/sales?comparer=${id}#sale-card-${id}`);
    expect(salesCompareHref("https://example.test/sales", id)).toBe(
      `/sales?comparer=${id}#sale-card-${id}`,
    );
  });
});

describe("salesReturnHref", () => {
  it("ramène à la recherche d'origine, sur la carte de la vente", () => {
    expect(salesReturnHref("/sales?city=Lyon&page=2", "abc-123")).toBe(
      "/sales?city=Lyon&page=2#sale-card-abc-123",
    );
    expect(salesReturnHref(undefined, "abc-123")).toBe("/sales#sale-card-abc-123");
    expect(salesReturnHref(null, "abc-123")).toBe("/sales#sale-card-abc-123");
  });

  it("ramène à la page d'origine acceptée hors catalogue, sans ancre de carte", () => {
    expect(salesReturnHref("/favoris", "abc")).toBe("/favoris");
    expect(salesReturnHref("/tribunaux/justice-tj-1-93", "abc")).toBe("/tribunaux/justice-tj-1-93");
    expect(salesReturnHref("/audiences-a-venir", "abc")).toBe("/audiences-a-venir");
    expect(salesReturnHref("/ventes-encheres-immobilieres/gironde", "abc")).toBe(
      "/ventes-encheres-immobilieres/gironde",
    );
    expect(salesReturnHref("/compte/ventes-debloquees", "abc")).toBe("/compte/ventes-debloquees");
  });

  it("n'ajoute pas d'ancre à une origine qui n'est pas le catalogue", () => {
    expect(salesReturnHref("/annonce-exemple", "abc")).toBe("/annonce-exemple");
    expect(salesReturnHref("https://example.test/sales", "abc")).toBe("https://example.test/sales");
  });
});

describe("safeSalesReturnTo", () => {
  it("garde la recherche du catalogue telle quelle", () => {
    expect(safeSalesReturnTo("/sales")).toBe("/sales");
    expect(safeSalesReturnTo("/sales?city=Lyon&page=2&map=true")).toBe(
      "/sales?city=Lyon&page=2&map=true",
    );
  });

  it("accepte les pages d'où l'on ouvre une fiche, sans paramètre", () => {
    for (const path of [
      "/favoris",
      "/alertes",
      "/comparaisons",
      "/audiences-a-venir",
      "/tribunaux/justice-tj-1-93",
      "/tribunaux/bobigny",
      "/ventes-encheres-immobilieres/gironde",
      "/ventes-encheres-immobilieres/cote-d-or",
      "/compte/ventes-debloquees",
      "/comparaisons/AbCdEfGhIjKlMnOpQrStUvWxYz012_-9",
    ]) {
      expect(safeSalesReturnTo(path), path).toBe(path);
    }
  });

  it("refuse tout le reste : autre page, autre origine, ancre, paramètre hors catalogue", () => {
    for (const value of [
      undefined,
      null,
      42,
      "",
      "favoris",
      "/",
      "/offres",
      "/compte",
      "/login",
      "/sales/abc",
      "/salesx",
      "/favoris/",
      "/favoris?x=1",
      "/favoris#haut",
      "/sales#sale-card-abc",
      "/tribunaux",
      "/tribunaux/",
      "/tribunaux/Bobigny",
      "/tribunaux/a/b",
      "/tribunaux/%2e%2e",
      "/tribunaux/x?utm=1",
      "/ventes-encheres-immobilieres",
      "/ventes-encheres-immobilieres/",
      "/ventes-encheres-immobilieres/Gironde",
      "/ventes-encheres-immobilieres/gironde/x",
      "/ventes-encheres-immobilieres/gironde?page=2",
      "/ventes-encheres-immobilieres/gironde#ventes",
      "/compte",
      "/compte/ventes-debloquees/",
      "/compte/ventes-debloquees?x=1",
      "/comparaisons/court",
      "/comparaisons/AbCdEfGhIjKlMnOpQrStUvWxYz012_-9x",
      "/comparaisons/AbCdEfGhIjKlMnOpQrStUvWxYz012_-.",
      "/comparaisons/AbCdEfGhIjKlMnOpQrStUvWxYz012_-9?x=1",
      "//evil.test/favoris",
      "///evil.test/sales",
      "/\\evil.test/sales",
      "https://evil.test/favoris",
      "javascript:alert(1)",
    ]) {
      expect(safeSalesReturnTo(value), String(value)).toBeUndefined();
    }
  });

  it("rend une adresse reconstruite, jamais la chaîne reçue", () => {
    // Les points de chemin sont résolus : « /tribunaux/../favoris » devient « /favoris ».
    expect(safeSalesReturnTo("/tribunaux/../favoris")).toBe("/favoris");
    expect(safeSalesReturnTo("/tribunaux/../offres")).toBeUndefined();
  });
});

describe("saleDetailPath", () => {
  it("n'ajoute l'origine qu'une fois validée, et pas pour le catalogue seul", () => {
    expect(saleDetailPath("abc")).toBe("/sales/abc");
    expect(saleDetailPath("abc", "/sales")).toBe("/sales/abc");
    expect(saleDetailPath("abc", "/favoris")).toBe("/sales/abc?from=%2Ffavoris");
    expect(saleDetailPath("abc", "/tribunaux/justice-tj-1-93")).toBe(
      "/sales/abc?from=%2Ftribunaux%2Fjustice-tj-1-93",
    );
    expect(saleDetailPath("abc", "/ventes-encheres-immobilieres/gironde")).toBe(
      "/sales/abc?from=%2Fventes-encheres-immobilieres%2Fgironde",
    );
    expect(saleDetailPath("abc", "/compte/ventes-debloquees")).toBe(
      "/sales/abc?from=%2Fcompte%2Fventes-debloquees",
    );
    expect(saleDetailPath("abc", "/comparaisons/AbCdEfGhIjKlMnOpQrStUvWxYz012_-9")).toBe(
      "/sales/abc?from=%2Fcomparaisons%2FAbCdEfGhIjKlMnOpQrStUvWxYz012_-9",
    );
    expect(saleDetailPath("abc", "/offres")).toBe("/sales/abc");
    expect(saleDetailPath("abc", "https://evil.test")).toBe("/sales/abc");
  });
});

describe("salesReturnLabel", () => {
  it("nomme la page d'origine", () => {
    expect(salesReturnLabel("/favoris")).toBe("Retour à mes favoris");
    expect(salesReturnLabel("/alertes")).toBe("Retour à mes alertes");
    expect(salesReturnLabel("/comparaisons")).toBe("Retour à mes comparaisons");
    expect(salesReturnLabel("/tribunaux/justice-tj-1-93")).toBe("Retour au tribunal");
    expect(salesReturnLabel("/audiences-a-venir")).toBe("Retour aux audiences");
    expect(salesReturnLabel("/ventes-encheres-immobilieres/gironde")).toBe(
      "Retour aux ventes du département",
    );
    expect(salesReturnLabel("/compte/ventes-debloquees")).toBe("Retour à mes ventes débloquées");
    expect(salesReturnLabel("/comparaisons/AbCdEfGhIjKlMnOpQrStUvWxYz012_-9")).toBe(
      "Retour à la comparaison",
    );
    expect(salesReturnLabel("/sales?city=Lyon&map=true")).toBe("Retour à la carte");
    expect(salesReturnLabel("/sales?map=1")).toBe("Retour à la carte");
  });

  it("garde « Retour aux ventes » pour le catalogue, une origine absente ou refusée", () => {
    expect(salesReturnLabel("/sales")).toBe("Retour aux ventes");
    expect(salesReturnLabel("/sales?city=Lyon&map=false")).toBe("Retour aux ventes");
    expect(salesReturnLabel(undefined)).toBe("Retour aux ventes");
    expect(salesReturnLabel(null)).toBe("Retour aux ventes");
    expect(salesReturnLabel("/offres")).toBe("Retour aux ventes");
    expect(salesReturnLabel("https://evil.test/favoris")).toBe("Retour aux ventes");
  });
});

describe("loginPathWithRedirect", () => {
  it("ramène la personne sur sa recherche après la connexion", () => {
    expect(loginPathWithRedirect("/sales?city=Bordeaux&maxPrice=150000")).toBe(
      "/login?redirect=%2Fsales%3Fcity%3DBordeaux%26maxPrice%3D150000&mode=investor",
    );
  });

  it("ouvre « Créer un compte » par défaut et transmet le motif", () => {
    expect(loginPathWithRedirect("/sales", { reason: "alerte" })).toBe(
      "/login?redirect=%2Fsales&mode=investor&reason=alerte",
    );
    expect(loginPathWithRedirect("/sales/abc", { reason: "favori" })).toContain("reason=favori");
  });

  it("laisse choisir le mode ; « login » ne l'écrit pas dans l'adresse", () => {
    expect(loginPathWithRedirect("/sales", { mode: "login" })).toBe("/login?redirect=%2Fsales");
    expect(loginPathWithRedirect("/sales", { mode: "professional" })).toBe(
      "/login?redirect=%2Fsales&mode=professional",
    );
  });

  // Le refus des adresses extérieures, piégées ou vers `/login` se fait à la lecture, par `/login`
  // (RÈGLE LIÉE) : il est vérifié de bout en bout dans `src/app/login/login-page.test.tsx`.
  it("sans adresse de retour, garde le mode et le motif", () => {
    expect(loginPathWithRedirect(null)).toBe("/login?mode=investor");
    expect(loginPathWithRedirect("")).toBe("/login?mode=investor");
    expect(loginPathWithRedirect(undefined, { reason: "export" })).toBe(
      "/login?mode=investor&reason=export",
    );
  });
});

describe("safeSalesReturnTo et les chemins qui mènent ailleurs une fois normalisés", () => {
  it.each(HOSTILE_LOCAL_LOOKING_PATHS)("refuse %j", (path) => {
    expect(safeSalesReturnTo(path)).toBeUndefined();
  });

  it("refuse une adresse illisible sans lever (la fiche ne plante pas)", () => {
    expect(safeSalesReturnTo("//[")).toBeUndefined();
    expect(safeSalesReturnTo("//%5B")).toBeUndefined();
  });
});

describe("login from a sale page", () => {
  it("garde la fiche (et l'ancre) à retrouver, avec le motif « fiche »", () => {
    expect(loginPathWithRedirect("/sales/abc?from=%2Fsales#proofs", { reason: "fiche" })).toBe(
      "/login?redirect=%2Fsales%2Fabc%3Ffrom%3D%252Fsales%23proofs&mode=investor&reason=fiche",
    );
    expect(loginPathWithRedirect("/sales/abc", { mode: "login", reason: "fiche" })).toBe(
      "/login?redirect=%2Fsales%2Fabc&reason=fiche",
    );
  });
});

describe("loginReason", () => {
  it("ne garde que les motifs connus", () => {
    expect(loginReason("alerte")).toBe("alerte");
    expect(loginReason("offre")).toBe("offre");
    expect(loginReason("fiche")).toBe("fiche");
    expect(loginReason("mes-favoris")).toBe("mes-favoris");
    expect(loginReason("mes-alertes")).toBe("mes-alertes");
    expect(loginReason("simulateur")).toBe("simulateur");
    expect(loginReason("renoncer")).toBe("renoncer");
    expect(loginReason("<script>")).toBeUndefined();
    expect(loginReason(undefined)).toBeUndefined();
  });
});

describe("accountLinksFor", () => {
  const labels = (hasAnalysisAccess: boolean | undefined) =>
    accountLinksFor(hasAnalysisAccess).map((link) => link.label);

  it("ajoute « Mes ventes débloquées » aux seuls comptes sans l'offre Analyse", () => {
    expect(labels(false)).toEqual([
      "Mes favoris",
      "Mes alertes",
      "Mes ventes débloquées",
      "Mes comparaisons",
      "Mon compte",
    ]);
    expect(labels(true)).toEqual(["Mes favoris", "Mes alertes", "Mes comparaisons", "Mon compte"]);
  });

  it("n'affiche rien de propre à l'une ou l'autre offre tant que l'offre est inconnue", () => {
    expect(labels(undefined)).toEqual(labels(true));
  });

  it("ne laisse fuir aucun indicateur interne dans les liens rendus", () => {
    for (const link of accountLinksFor(false)) {
      expect(Object.keys(link).sort()).toEqual(["href", "label"]);
    }
    expect(
      accountLinksFor(false).find((link) => link.label === "Mes ventes débloquées")?.href,
    ).toBe("/compte/ventes-debloquees");
  });
});

describe("SITE_SECTIONS", () => {
  it("garde les quatre rubriques de l'en-tête, dans l'ordre, chacune vers sa page", () => {
    expect(SITE_SECTIONS.map((section) => [section.label, section.links[0].href])).toEqual([
      ["Chercher", "/sales"],
      ["Préparer une enchère", PREPARATION_PATH],
      ["Marché", OBSERVATORY_PATH],
      ["Offres", "/offres"],
    ]);
  });

  it("garde l'accès à chaque page de l'ancien en-tête et du menu « Aide »", () => {
    const hrefs = SITE_SECTIONS.flatMap((section) => section.links.map((link) => link.href));
    for (const href of [
      "/sales",
      "/tribunaux",
      "/avocats",
      "/ressources",
      "/offres",
      "/comment-ca-marche",
    ]) {
      expect(hrefs, href).toContain(href);
    }
    // Une page n'appartient qu'à une rubrique.
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });
});

describe("pathWithSearch", () => {
  it("laisse l’adresse intacte sans paramètre renseigné", () => {
    expect(pathWithSearch("/sales")).toBe("/sales");
    expect(pathWithSearch("/sales", { saleType: undefined, from: null, q: "" })).toBe("/sales");
  });

  it("encode les valeurs et ignore les paramètres vides", () => {
    expect(
      pathWithSearch("/login", { mode: "investor", redirect: "/sales?city=Aix en Provence" }),
    ).toBe("/login?mode=investor&redirect=%2Fsales%3Fcity%3DAix+en+Provence");
    expect(pathWithSearch("/sales", { page: 2, saleType: undefined })).toBe("/sales?page=2");
  });
});

describe("searchParamsToRecord", () => {
  it("garde les zéros initiaux des codes géographiques pendant que le validateur convertit les nombres", () => {
    const record = searchParamsToRecord(
      new URLSearchParams("q=06000&department=01&page=2&maxPrice=150000"),
    );
    expect(record).toEqual({ q: "06000", department: "01", page: "2", maxPrice: "150000" });
    expect(validateSalesSearch(record)).toMatchObject({
      query: "06000",
      department: "01",
      page: 2,
      maxPrice: 150000,
    });
  });

  it("retient la dernière valeur d'un paramètre répété, comme les pages serveur", () => {
    expect(searchParamsToRecord(new URLSearchParams("city=Lyon&city=Nice"))).toEqual({
      city: "Nice",
    });
  });
});

describe("linkPrefetch", () => {
  it("désactive le préchargement des pages rendues à la demande, ancre comprise", () => {
    expect(linkPrefetch("/sales")).toBe(false);
    expect(linkPrefetch("/annonce-exemple")).toBe(false);
    expect(linkPrefetch("/sales#carte")).toBe(false);
  });

  it("ne précharge pas /login, qui chargerait le client Supabase sur chaque page", () => {
    expect(linkPrefetch("/login")).toBe(false);
  });

  it("laisse le comportement par défaut aux pages préfabriquées, juridiques comprises, et aux fiches", () => {
    expect(linkPrefetch("/offres")).toBeUndefined();
    expect(linkPrefetch("/ressources")).toBeUndefined();
    expect(linkPrefetch("/sales/abc")).toBeUndefined();
    // Elles ne préchargent plus l'image des nuages (retirée) : rien ne justifie de les exclure.
    expect(linkPrefetch("/legal")).toBeUndefined();
    expect(linkPrefetch("/conditions-generales")).toBeUndefined();
    expect(linkPrefetch("/privacy#cookies")).toBeUndefined();
  });
});

// Déplacé depuis `src/components/site-header-shared.test.ts` (aucun cas retiré).
/** Rubrique de l'en-tête marquée comme courante sur `pathname` (`SectionNav`). */
function currentSection(pathname: string | null): string | undefined {
  return currentItem(pathname, SITE_SECTIONS, sectionPaths)?.label;
}

describe("isCurrentPath (page marquée comme courante)", () => {
  it("marque l'entrée sur sa page et sur ses sous-pages", () => {
    expect(isCurrentPath("/sales", "/sales")).toBe(true);
    expect(isCurrentPath("/sales/abc", "/sales")).toBe(true);
    expect(isCurrentPath("/tribunaux/tribunal-judiciaire-bobigny", "/tribunaux")).toBe(true);
    expect(isCurrentPath("/salesx", "/sales")).toBe(false);
    expect(isCurrentPath(null, "/sales")).toBe(false);
  });
});

describe("rubrique de l'en-tête marquée comme courante", () => {
  it("marque « Chercher » sur les ventes, les pages par département, les tribunaux et les audiences", () => {
    for (const pathname of [
      "/sales",
      "/sales/abc",
      "/ventes-encheres-immobilieres",
      "/ventes-encheres-immobilieres/gironde",
      "/tribunaux/tribunal-judiciaire-bobigny",
      "/audiences-a-venir",
    ]) {
      expect(currentSection(pathname), pathname).toBe("Chercher");
    }
  });

  it("marque « Préparer une enchère » sur ses guides, l'annuaire des avocats et les ressources", () => {
    for (const pathname of [
      "/preparer-une-enchere",
      "/ressources/lire-le-cahier-des-conditions-de-vente",
      "/avocats",
      "/simulateur-frais-encheres",
      "/comment-ca-marche",
    ]) {
      expect(currentSection(pathname), pathname).toBe("Préparer une enchère");
    }
  });

  it("marque « Marché » sur l'observatoire et les méthodes, « Offres » sur les offres", () => {
    expect(currentSection("/observatoire-encheres-immobilieres")).toBe("Marché");
    expect(currentSection("/methode-pepites")).toBe("Marché");
    expect(currentSection("/offres")).toBe("Offres");
  });

  it("ne marque aucune rubrique hors de leurs pages", () => {
    for (const pathname of ["/", "/a-propos", "/compte", "/legal", null]) {
      expect(currentSection(pathname), String(pathname)).toBeUndefined();
    }
  });
});

describe("ariaCurrent", () => {
  it("annonce « page » sur la page exacte du lien, « true » sur une page qu'il contient", () => {
    expect(ariaCurrent("/sales", "/sales", true)).toBe("page");
    expect(ariaCurrent("/tribunaux/tj-lyon", "/tribunaux", true)).toBe("true");
    // L'annuaire est rangé dans « Préparer une enchère », qui mène à une autre page.
    expect(ariaCurrent("/avocats", "/preparer-une-enchere", true)).toBe("true");
  });

  it("n'annonce rien pour un lien que `currentItem` n'a pas désigné", () => {
    expect(ariaCurrent("/sales", "/sales", false)).toBeUndefined();
    expect(ariaCurrent(null, "/sales", false)).toBeUndefined();
  });
});

describe("isAdminPath", () => {
  it("reconnaît la console d'administration et ses pages, pas les adresses qui lui ressemblent", () => {
    expect(isAdminPath("/admin")).toBe(true);
    expect(isAdminPath("/admin/quality")).toBe(true);
    expect(isAdminPath("/administration-publique")).toBe(false);
    expect(isAdminPath("/")).toBe(false);
  });
});

describe("personalTab", () => {
  it("couvre avec « Mes ventes » toutes les pages de l'espace personnel sauf « Mon compte »", () => {
    const tab = personalTab("investor");
    expect(tab.href).toBe("/favoris");
    expect(tab.paths).toEqual(
      ACCOUNT_LINKS.filter((link) => link.label !== "Mon compte").map((link) => link.href),
    );
    expect(tab.paths).toEqual([
      "/favoris",
      "/alertes",
      "/compte/ventes-debloquees",
      "/comparaisons",
    ]);
  });
});
