// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildLandProjectAnalyses } from "@/lib/land-project-analysis";
import { extractLandRulesFromPages } from "@/lib/land-rule-extraction";
import type {
  LandPlanningResult,
  LandReport,
  LandRisksResult,
  LandRulesResult,
  LandSourceCheck,
  LandSourceStatus,
} from "@/lib/land-report-types";
import * as queryKeys from "@/lib/query-keys";
import { rectangle } from "@/test/land-report-fixtures";
import { LandPotentialPanel } from "./LandPotentialPanel";

const mocks = vi.hoisted(() => ({
  fetchReport: vi.fn(),
  downloadReport: vi.fn(),
}));

vi.mock("@/lib/land-report-client", () => ({
  fetchSaleLandReport: mocks.fetchReport,
  downloadSaleLandReport: mocks.downloadReport,
}));

vi.mock("./LandParcelDiagram", () => ({
  LandParcelDiagram: () => <div data-testid="land-parcel-diagram" />,
}));

const SOURCE_URL = "https://data.geopf.fr/annexes/gpu/saint-quentin-reglement.pdf";
const SALE_ID = "sale-land-17-roland-garros";

function sourceCheck(key: string, status: LandSourceStatus, message = ""): LandSourceCheck {
  return {
    key,
    label: key === "rules" ? "Règlement PLU" : "Cadastre et zonage",
    status,
    scope: "document",
    sourceUrl: SOURCE_URL,
    checkedAt: "2026-10-02T12:00:00.000Z",
    message: message || undefined,
    version: "200071892_PLUi_20260520",
  };
}

const planning: LandPlanningResult = {
  locationStatus: "references_matched",
  coordinates: { longitude: 3.287, latitude: 49.84 },
  codeInsee: "02691",
  references: { cited: 1, found: 1 },
  parcels: [
    {
      id: "02691000CT0190",
      codeInsee: "02691",
      section: "CT",
      number: "0190",
      prefix: "000",
      city: "Saint-Quentin",
      surfaceM2: 698,
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [3.286, 49.84],
            [3.287, 49.84],
            [3.287, 49.841],
            [3.286, 49.841],
            [3.286, 49.84],
          ],
        ],
      },
      match: "document_reference",
      sourceUrl: "https://cadastre.data.gouv.fr/",
    },
  ],
  zones: [
    {
      id: "zone-uca2",
      label: "UCa2",
      description: "Zone urbaine identifiée par intersection du contour cadastral.",
      type: "U",
      documentId: "plui-saint-quentin",
      documentName: "PLUi de Saint-Quentin · règlement",
      parcelIds: ["02691000CT0190"],
      regulationUrl: SOURCE_URL,
      startPage: 73,
    },
  ],
  documents: [
    {
      id: "plui-saint-quentin",
      name: "200071892_reglement_20260520.pdf",
      type: "PLUi",
      title: "PLUi de Saint-Quentin",
      legalStatus: "APPROVED",
      effectiveStatus: "En vigueur",
      publicationDate: "2026-06-18",
      updatedAt: "2026-06-18",
      sourceUrl: "https://www.geoportail-urbanisme.gouv.fr/document/by-id/plui-saint-quentin",
      files: [{ name: "Règlement", url: SOURCE_URL }],
      downloadable: true,
    },
  ],
  constraints: [
    {
      id: "sup-pm1",
      kind: "servitude",
      label: "PM1 · PPR inondations",
      typeCode: "PM1",
      layer: "SUP",
      parcelIds: ["02691000CT0190"],
      documentId: "ppr-somme",
      detail: "Enveloppe des zonages réglementaires.",
      isEnvelope: true,
    },
  ],
  checks: [sourceCheck("planning", "available")],
  warnings: [],
  completeCoverage: true,
};

const risks: LandRisksResult = {
  findings: [],
  checks: [sourceCheck("risks", "not_checked", "Synthèse ponctuelle indisponible dans ce test.")],
  warnings: ["La synthèse ponctuelle n'établit pas l'absence de risque."],
};

const extractedRules = extractLandRulesFromPages({
  documentId: "plui-saint-quentin",
  documentName: "200071892_reglement_20260520.pdf",
  sourceUrl: SOURCE_URL,
  targetZoneLabels: ["UCa2"],
  pages: [
    {
      page: 77,
      text: [
        "Article UC3 : Volumétrie et implantation des constructions",
        "3.1.2 Disposition générale - L'emprise au sol maximale des constructions ne peut excéder 60% de la surface du terrain.",
        "3.2.1 Dispositions générales - Dans les secteurs UC1 et UC2 : hauteur 9 mètres. Dans les secteurs UCa1 et UCa2 : la hauteur maximale peut atteindre R+4 sous réserve des conditions du règlement.",
      ].join("\n"),
    },
    {
      page: 78,
      text: [
        "3.3.3.2 Dispositions applicables aux zones UC2, UCa2 et UCb2.",
        "Les extensions et annexes sont encadrées par les conditions de l'article.",
      ].join("\n"),
    },
    {
      page: 80,
      text: "Dispositions applicables au secteur UCb2 : la hauteur maximale est limitée à R+1.",
    },
    {
      page: 86,
      text: "Stationnement des constructions en zone UCa2 : les conditions de stationnement sont celles de l'article.",
    },
  ],
  totalPages: 370,
  coverageComplete: false,
  checkedAt: "2026-10-02T12:00:00.000Z",
  version: "200071892_PLUi_20260520",
});

function makeReport(overrides: Partial<LandRulesResult> = {}): LandReport {
  const rules: LandRulesResult = {
    ...extractedRules,
    ...overrides,
    rules: overrides.rules ?? extractedRules.rules,
    checks: overrides.checks ?? [sourceCheck("rules", "partial")],
    warnings: overrides.warnings ?? extractedRules.warnings,
  };
  const report: Omit<LandReport, "projects"> = {
    version: "land-report-v1.1",
    generatedAt: "2026-10-02T12:00:00.000Z",
    planning,
    risks,
    rules,
  };
  return { ...report, projects: buildLandProjectAnalyses(report) };
}

function renderPanel(
  props: Partial<React.ComponentProps<typeof LandPotentialPanel>> = {},
  queryClient = new QueryClient(),
) {
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <LandPotentialPanel
          saleId={SALE_ID}
          enabled
          initialReport={makeReport()}
          propertyFamily="house"
          landSurfaceM2={null}
          {...props}
        />
      </QueryClientProvider>,
    ),
  };
}

describe("LandPotentialPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.fetchReport.mockResolvedValue(makeReport());
    mocks.downloadReport.mockResolvedValue(undefined);
  });

  afterEach(cleanup);

  it("affiche les preuves des pages 77–86 sans attribuer la règle UCb2 à UCa2", () => {
    expect(extractedRules.rules.every((rule) => !rule.text.includes("secteur UCb2"))).toBe(true);
    expect(
      extractedRules.rules.some(
        (rule) => rule.text.includes("UCa1") && rule.zoneLabels.includes("UCa2"),
      ),
    ).toBe(true);

    renderPanel();

    expect(screen.getAllByText(/60%/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/sous réserve des conditions du règlement/).length).toBeGreaterThan(
      0,
    );
    expect(screen.getAllByText("Page PDF 77").length).toBeGreaterThan(0);
    expect(screen.queryByText(/secteur UCb2/)).toBeNull();

    fireEvent.change(screen.getByLabelText("Votre projet"), { target: { value: "height" } });
    expect(screen.getAllByText(/UCa1 et UCa2/).length).toBeGreaterThan(0);
    expect(screen.getByText(/ne vaut ni droit disponible ni autorisation/)).toBeTruthy();
  });

  it("ne relance les sources officielles que pour l'offre Analyse, la vente débloquée lit le dossier", () => {
    const subscriber = renderPanel();
    expect(screen.getByRole("button", { name: "Actualiser les sources" })).toBeTruthy();
    subscriber.unmount();

    renderPanel({ refreshEnabled: false });
    expect(screen.getByRole("button", { name: "Exporter le dossier PDF" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Actualiser les sources" })).toBeNull();
  });

  it("confronte la zone citée au rapport officiel", () => {
    renderPanel({ listingZone: "UCa2*L12" });
    expect(
      screen.getByText(/Zone citée dans l’annonce : UCa2\*L12 · concorde avec le zonage officiel/),
    ).toBeTruthy();
    cleanup();
    renderPanel({ listingZone: "UB" });
    expect(screen.getByText(/diffère du zonage officiel/)).toBeTruthy();
    // Le zonage se vérifie en mairie (certificat d'urbanisme), pas dans le cahier des conditions de vente.
    expect(
      screen.getByText(/à vérifier auprès de la mairie \(certificat d’urbanisme\)/),
    ).toBeTruthy();
    expect(screen.queryByText(/à vérifier dans le cahier des conditions de vente/)).toBeNull();
  });

  it("ne laisse pas croire que le cahier des conditions de vente contient par la loi le zonage ou les risques", () => {
    const { container } = renderPanel();
    const disclaimer = container.querySelector("p[class*='disclaimer']")?.textContent ?? "";
    expect(disclaimer).toContain("En saisie immobilière");
    expect(disclaimer).toContain("art. R. 322-10 du Code des procédures civiles d’exécution");
    expect(disclaimer).toContain("Pour les autres ventes, lisez le cahier des charges");
    expect(disclaimer).toContain("le zonage d’urbanisme ne figure pas dans cette liste");
    expect(disclaimer).toContain("auprès de la mairie (certificat d’urbanisme)");
    expect(disclaimer).not.toMatch(
      /confirmez le\s+zonage, les servitudes et les risques dans le cahier/,
    );
  });

  it("rend la couverture partielle et les limites des sources dans le panneau", () => {
    renderPanel();

    fireEvent.click(screen.getByText("Sources, dates et limites"));

    expect(screen.getByText(/Vérification partielle/)).toBeTruthy();
    expect(screen.getByText(/Extraction partielle/)).toBeTruthy();
    expect(screen.getByText(/Aucun constat exploitable/)).toBeTruthy();
    expect(screen.getByText(/enveloppe repérée/i)).toBeTruthy();
  });

  it("distingue une source indisponible d'une couche vide", () => {
    const unavailable = makeReport({
      rules: [],
      checks: [sourceCheck("rules", "unavailable", "Le règlement n'a pas pu être consulté.")],
      warnings: ["La lecture du règlement n'a pas pu aboutir."],
      completeCoverage: false,
    });
    const { unmount } = renderPanel({ initialReport: unavailable });
    expect(screen.getByText(/1 source indisponible/)).toBeTruthy();
    fireEvent.click(screen.getByText("Sources, dates et limites"));
    expect(screen.getByText(/Source indisponible/)).toBeTruthy();
    expect(screen.getByText("Le règlement n'a pas pu être consulté.")).toBeTruthy();
    unmount();

    const empty = makeReport({
      rules: [],
      checks: [
        sourceCheck("rules", "empty", "La couche consultée ne contient aucun enregistrement."),
      ],
      warnings: [],
      completeCoverage: false,
    });
    renderPanel({ initialReport: empty });
    expect(screen.queryByText(/source indisponible/iu)).toBeNull();
    fireEvent.click(screen.getByText("Sources, dates et limites"));
    expect(screen.getByText(/Aucun enregistrement dans cette couche/)).toBeTruthy();
    // La raison n'est dite qu'une fois (résumé) : le bloc des règles ne la répète pas.
    expect(screen.getAllByText(/Aucun article de la zone n’a pu être extrait/).length).toBe(1);
    expect(screen.queryByLabelText("Votre projet")).toBeNull();
  });

  it("ne propose que les projets éclairés par un article lu", () => {
    renderPanel();

    const select = screen.getByLabelText("Votre projet") as HTMLSelectElement;
    const offered = [...select.options].map((option) => option.value);
    expect(offered.length).toBeGreaterThan(0);
    expect(screen.queryByText(/informations insuffisantes/)).toBeNull();
    fireEvent.change(select, { target: { value: offered.at(-1) } });
    expect(select.value).toBe(offered.at(-1));
    fireEvent.click(screen.getByText("Points à vérifier avant ce projet"));
    expect(screen.getAllByRole("listitem").length).toBeGreaterThan(0);
  });

  it("résume le dossier en quelques lignes et replie le détail", () => {
    const { container } = renderPanel({ listingZone: "UB" });

    const summary = screen.getByText("Zonage").closest("dl");
    expect(summary?.textContent).toContain("Zone UCa2");
    expect(summary?.textContent).toContain("L’annonce cite la zone UB : à vérifier");
    expect(summary?.textContent).toMatch(/\d+ extraits? lus? dans le règlement/);
    expect(summary?.textContent).toContain("1 servitude ou prescription");
    expect(summary?.textContent).toContain("Aucun constat retourné");
    expect(
      screen.queryByRole("heading", { name: "Quel projet envisager sur ce bien ?" }),
    ).toBeNull();

    const blocks = [...container.querySelectorAll("details")];
    expect(blocks.length).toBeGreaterThan(0);
    expect(blocks.every((block) => !block.open)).toBe(true);
    expect(screen.getByText(/Servitudes et prescriptions \(1\)/)).toBeTruthy();
    expect(screen.getAllByText(/sans valeur juridique/)).toHaveLength(1);
  });

  it("n’écrit jamais « Aucune repérée » quand les servitudes n’ont pas été vérifiées", () => {
    const withoutConstraints = {
      ...makeReport(),
      planning: {
        ...planning,
        constraints: [],
        checks: [{ ...sourceCheck("planning", "unavailable"), key: "planning" }],
      },
    };
    const { container } = renderPanel({ initialReport: withoutConstraints });
    const summary = screen.getByText("Servitudes").closest("div");
    expect(summary?.textContent).toContain("Non vérifiées");
    expect(container.textContent).not.toContain("Aucune repérée");
    expect(container.textContent).not.toContain("Aucune servitude ni prescription repérée");
    expect(container.textContent).toContain("Cela ne prouve pas qu’il n’y en a pas");
    cleanup();

    const read = {
      ...withoutConstraints,
      planning: {
        ...withoutConstraints.planning,
        checks: [{ ...sourceCheck("gpu.info-surf", "empty"), key: "gpu.info-surf" }],
      },
    };
    renderPanel({ initialReport: read });
    expect(screen.getByText("Servitudes").closest("div")?.textContent).toContain(
      "Aucune repérée dans les couches consultées",
    );
  });

  it("date la consultation des sources et explique le jargon", () => {
    const { container } = renderPanel();
    expect(container.textContent).toContain("Sources consultées le");
    expect(container.textContent).not.toContain("Vérifié le");
    expect(container.textContent).toContain("Géoportail de l’urbanisme (GPU)");
    expect(container.textContent).toContain("OAP (orientations d’aménagement");
  });

  it("garde une structure de titres sous le h3 de son bloc et aucun landmark dans les détails", () => {
    const withRisk = makeReport();
    withRisk.risks = {
      ...risks,
      findings: [
        {
          id: "rga-1",
          category: "clay",
          label: "Argiles",
          scope: "parcel",
          status: "mapped",
          level: "3",
          description: "Exposition.",
          consequences: ["Vérifier l’étude géotechnique."],
          regulatory: false,
          sourceUrl: "https://www.georisques.gouv.fr/api/v2/rga",
          sourceLabel: "RGA",
          checkedAt: "2026-10-02T12:00:00.000Z",
          sourceUpdatedAt: null,
          vintage: null,
          parcelIds: [],
          distanceM: null,
          precision: "parcelle",
        },
      ],
    };
    const { container } = renderPanel({ initialReport: withRisk });
    expect(container.querySelector("h6")).toBeNull();
    expect(container.querySelector("h3")).toBeNull();
    expect(container.querySelector("h4")?.textContent).toBe("Argiles");
    expect(container.querySelector("h5")?.textContent).toBe("Conséquences à vérifier");
    expect(container.textContent).toContain("année des données : non renseignée");
    expect(container.querySelectorAll("details section")).toHaveLength(0);
  });

  it("annonce l’arrivée du rapport dans une région de statut toujours montée", async () => {
    renderPanel({ initialReport: undefined });
    const status = screen.getByRole("status");
    expect(status.textContent).not.toContain("prêt");
    await waitFor(() => expect(status.textContent).toContain("Le dossier PLU et risques est prêt"));
    expect(screen.getByRole("status")).toBe(status);
  });

  it("n’annonce pas « environ 15 secondes » avant le début de la consultation", async () => {
    mocks.fetchReport.mockReturnValue(new Promise(() => undefined));
    const observe = vi.fn();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe = observe;
        disconnect = vi.fn();
      },
    );
    try {
      renderPanel({ initialReport: undefined });
      expect(mocks.fetchReport).not.toHaveBeenCalled();
      expect(screen.queryByText(/environ 15 secondes/)).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
    cleanup();
    renderPanel({ initialReport: undefined });
    expect(await screen.findByText(/environ 15 secondes/)).toBeTruthy();
  });

  it("signale l’ouverture dans un nouvel onglet pour les lecteurs d’écran", () => {
    renderPanel();
    fireEvent.click(screen.getByText("Parcelles et zonage"));
    const link = screen.getByRole("link", { name: /Lire le règlement/ });
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.textContent).toContain("(nouvel onglet)");
  });

  it("n’affiche pas le code brut d’une contrainte", () => {
    const report = makeReport();
    const [constraint] = report.planning.constraints;
    report.planning = {
      ...report.planning,
      constraints: [{ ...constraint!, label: "Espace boisé classé", typeCode: "01-00" }],
    };
    renderPanel({ initialReport: report });
    expect(screen.getByText("Espace boisé classé")).toBeTruthy();
    expect(document.body.textContent).not.toContain("01-00");
  });

  it("sans parcelle ni position, dit que le zonage n’est pas recherché et que les risques sont communaux", () => {
    const report = makeReport();
    expect(document.body.textContent).not.toContain("toute la commune");
    report.planning = { ...report.planning, parcels: [], zones: [], coordinates: null };
    renderPanel({ initialReport: report });
    expect(document.body.textContent).toContain("Zonage non recherché");
    expect(document.body.textContent).toContain("Risques recensés pour toute la commune");
    expect(document.body.textContent).not.toContain("Aucun zonage n’a été identifié");
  });

  it("laisse l’identité de la parcelle au bloc « La parcelle » de la fiche", () => {
    const { container } = renderPanel({ listingZone: "UB" });
    expect(screen.queryByText("Parcelle")).toBeNull();
    expect(container.textContent).not.toContain("Parcelle identifiée");
    expect(container.textContent).not.toContain("Terrain en zone urbaine");
  });

  it("zone de l'annonce sur une petite partie du terrain : à vérifier, ni « concorde » ni « diffère »", () => {
    const report = makeReport();
    const [zone] = report.planning.zones;
    report.planning = {
      ...report.planning,
      parcels: [{ ...report.planning.parcels[0]!, geometry: rectangle(2, 48, 2.001, 48.001) }],
      zones: [
        { ...zone!, id: "ub", label: "UB", geometry: rectangle(2, 48, 2.00095, 48.001) },
        {
          ...zone!,
          id: "n",
          label: "N",
          type: "N",
          geometry: rectangle(2.00095, 48, 2.001, 48.001),
        },
      ],
    };
    const { container } = renderPanel({ initialReport: report, listingZone: "N" });
    expect(container.textContent).toContain("L’annonce cite la zone N : à vérifier");
    expect(container.textContent).toContain("N · repérée, mais sur une petite partie du terrain");
    expect(container.textContent).not.toMatch(/concorde avec|diffère du/);
  });

  it("zone voisine qui touche seulement la limite : absente du résumé, de la liste et du plan", () => {
    const report = makeReport();
    const geometry = rectangle(2, 48, 2.001, 48.001);
    const nextDoor = rectangle(2.001, 48, 2.002, 48.001);
    const [zone] = report.planning.zones;
    report.planning = {
      ...report.planning,
      parcels: [{ ...report.planning.parcels[0]!, geometry }],
      zones: [
        { ...zone!, id: "ub", label: "UB", geometry },
        { ...zone!, id: "nx", label: "Nx", type: "N", geometry: nextDoor },
      ],
    };
    const { container } = renderPanel({ initialReport: report });
    expect(container.textContent).toContain("Zone UB");
    expect(container.textContent).not.toContain("Nx");
  });

  it("parcelle incertaine : le dit avant le zonage", () => {
    const report = makeReport();
    report.planning = {
      ...report.planning,
      references: { cited: 0, found: 0 },
      parcels: [{ ...report.planning.parcels[0]!, match: "address_point", surfaceM2: 640 }],
    };
    const { container } = renderPanel({ initialReport: report, landSurfaceM2: 4_000 });
    const text = container.textContent!;
    expect(text).toContain("sa surface ne correspond pas à celle de l’annonce");
    expect(text.indexOf("sa surface ne correspond pas")).toBeLessThan(text.indexOf("Zonage"));
    cleanup();
    // La surface d'un appartement ne contredit pas celle du terrain.
    renderPanel({ initialReport: report, landSurfaceM2: 4_000, propertyFamily: "apartment" });
    expect(document.body.textContent).not.toContain("sa surface ne correspond pas");
  });

  it("relance un résumé en échec quand le dossier s'ouvre", async () => {
    const readSummary = vi.fn().mockRejectedValueOnce(new Error("panne")).mockResolvedValue(null);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const observer = new QueryObserver(queryClient, {
      queryKey: queryKeys.landSummary(SALE_ID, "analysis", "compte"),
      queryFn: readSummary,
    });
    const stop = observer.subscribe(() => undefined);
    await waitFor(() => expect(observer.getCurrentResult().isError).toBe(true));
    renderPanel({ initialReport: undefined }, queryClient);
    await waitFor(() => expect(readSummary).toHaveBeenCalledTimes(2));
    stop();
  });

  it("« Actualiser les sources » fait relire le résumé de la parcelle, la première lecture non", async () => {
    const { queryClient } = renderPanel({ initialReport: undefined });
    queryClient.setQueryData(queryKeys.landSummary(SALE_ID, "analysis", "compte"), null);
    const stale = () =>
      queryClient.getQueryState(queryKeys.landSummary(SALE_ID, "analysis", "compte"))
        ?.isInvalidated;
    const refresh = await screen.findByRole("button", { name: "Actualiser les sources" });
    expect(stale()).toBe(false);
    fireEvent.click(refresh);
    await waitFor(() => expect(stale()).toBe(true));
    expect(mocks.fetchReport).toHaveBeenLastCalledWith(SALE_ID, true);
  });

  it("lit le rapport sans attendre de clic et propose de réessayer en cas d’échec", async () => {
    mocks.fetchReport.mockRejectedValueOnce(new Error("Service PLU temporairement indisponible"));
    renderPanel({ initialReport: undefined });

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Service PLU temporairement indisponible",
    );
    expect(mocks.fetchReport).toHaveBeenCalledTimes(1);
    expect(mocks.fetchReport).toHaveBeenCalledWith(SALE_ID, false);
    expect(screen.queryByText(/Aucun enregistrement dans cette couche/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(await screen.findByRole("button", { name: "Exporter le dossier PDF" })).toBeTruthy();
    expect(mocks.fetchReport).toHaveBeenCalledTimes(2);
  });

  it("partage le rapport avec le plan cadastral", async () => {
    const onReport = vi.fn();
    renderPanel({ initialReport: undefined, onReport });
    await waitFor(() =>
      expect(onReport).toHaveBeenLastCalledWith(
        expect.objectContaining({ planning: expect.anything() }),
      ),
    );
  });

  it("déclenche l'export du dossier pour un membre premium", async () => {
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "Exporter le dossier PDF" }));
    await waitFor(() => expect(mocks.downloadReport).toHaveBeenCalledWith(SALE_ID));
  });

  it("affiche l'upsell sans appeler les sources lorsque le panneau est verrouillé", () => {
    renderPanel({ initialReport: undefined, enabled: false });

    expect(screen.getByText(/L’offre Analyse donne accès/)).toBeTruthy();
    expect(
      screen.getByRole("link", { name: /Découvrir l’offre Analyse/ }).getAttribute("href"),
    ).toBe(`/offres?retour=${encodeURIComponent(`/sales/${SALE_ID}`)}`);
    expect(screen.queryByRole("button", { name: /Consulter le PLU/ })).toBeNull();
    expect(mocks.fetchReport).not.toHaveBeenCalled();
  });
});
