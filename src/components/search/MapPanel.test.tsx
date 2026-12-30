// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MapPanel, type MapPanelProps } from "./MapPanel";
import type { AuctionSale } from "@/lib/types";

const mocks = vi.hoisted(() => ({
  token: "test-token",
  throws: false,
  importFails: false,
  fitBounds: vi.fn(),
  handlers: new Map<string, (event?: unknown) => void>(),
  remove: vi.fn(),
  addTo: vi.fn(),
  setData: vi.fn(),
  setHtml: vi.fn(),
  easeTo: vi.fn(),
  flyTo: vi.fn(),
  jumpTo: vi.fn(),
  zoomIn: vi.fn(),
  zoomOut: vi.fn(),
  popupOpen: true,
  popupOptions: [] as Array<Record<string, unknown>>,
  setLngLat: vi.fn(),
  clusterFeature: {
    geometry: { type: "Point", coordinates: [2.35, 48.85] },
    properties: { cluster_id: 1 } as Record<string, unknown>,
  },
  clusterLeaves: [] as Array<{ properties: Record<string, unknown> }>,
  mapOptions: [] as Array<Record<string, unknown>>,
  canvas: null as HTMLCanvasElement | null,
}));
vi.mock("@/lib/mapbox", () => ({
  getMapboxAccessToken: () => mocks.token,
  disableMapboxTelemetry: vi.fn(),
  getMapboxStyleUrl: () => "test-style",
  MAPBOX_ATTRIBUTION: "Mapbox",
  MAPBOX_COPYRIGHT_URL: "https://www.mapbox.com/about/maps/",
  mapboxSatelliteImageUrl: vi.fn(),
  mapboxLocaleFr: (title: string) => ({
    "AttributionControl.ToggleAttribution": "Afficher ou masquer les crédits de la carte",
    "Map.Title": title,
    "NavigationControl.ZoomIn": "Zoomer",
  }),
}));
vi.mock("mapbox-gl", () => {
  // Comme Mapbox, un déplacement demandé par le code émet movestart, zoomstart, zoomend puis moveend,
  // avec les données d'événement reçues en second argument (`eventData`) : un `originalEvent` n'y
  // figure que si l'appelant le transmet.
  const fireEvents = (types: string[], eventData: Record<string, unknown> = {}) => {
    for (const type of types) mocks.handlers.get(type)?.({ type, ...eventData });
  };
  const fireCameraMove = (eventData?: Record<string, unknown>) =>
    fireEvents(["movestart", "zoomstart", "zoomend", "moveend"], eventData);
  const WINDOW_RESIZE_EVENTS = ["resize", "orientationchange", "fullscreenchange"];
  const runtime = {
    Map: class {
      canvas = document.createElement("canvas");
      // Sauf `trackResize: false`, Mapbox suit les changements de taille de la fenêtre et appelle
      // `this.resize({ originalEvent: event })`, qui émet movestart et moveend avec cet événement.
      onWindowResize = (event: Event) =>
        fireEvents(["movestart", "resize", "moveend"], { originalEvent: event });
      constructor(options: Record<string, unknown>) {
        mocks.mapOptions.push(options);
        mocks.canvas = this.canvas;
        if (mocks.throws) throw new Error("WebGL unavailable");
        // Comme Mapbox pour une carte interactive : le canevas est dans le conteneur, focalisable.
        this.canvas.tabIndex = 0;
        (options.container as HTMLElement).append(this.canvas);
        if (options.trackResize !== false) {
          for (const type of WINDOW_RESIZE_EVENTS)
            window.addEventListener(type, this.onWindowResize);
        }
      }
      on(event: string, layerOrCallback: unknown, maybeCallback?: unknown) {
        const callback = typeof layerOrCallback === "function" ? layerOrCallback : maybeCallback;
        const key = typeof layerOrCallback === "string" ? `${event}:${layerOrCallback}` : event;
        if (typeof callback === "function")
          mocks.handlers.set(key, callback as (event?: unknown) => void);
      }
      getCanvas() {
        return this.canvas;
      }
      getSource() {
        return {
          setData: mocks.setData,
          getClusterExpansionZoom: (_id: number, done: (error: null, zoom: number) => void) =>
            done(null, 9),
          getClusterLeaves: (
            _id: number,
            limit: number,
            _offset: number,
            done: (error: null, leaves: unknown[]) => void,
          ) => done(null, mocks.clusterLeaves.slice(0, limit)),
        };
      }
      getLayer() {
        return undefined;
      }
      queryRenderedFeatures() {
        return [mocks.clusterFeature];
      }
      getBounds() {
        return null;
      }
      getZoom() {
        return 6;
      }
      zoomIn(_options?: unknown, eventData?: Record<string, unknown>) {
        mocks.zoomIn();
        fireCameraMove(eventData);
      }
      zoomOut(_options?: unknown, eventData?: Record<string, unknown>) {
        mocks.zoomOut();
        fireCameraMove(eventData);
      }
      fitBounds(bounds: unknown, options?: unknown, eventData?: Record<string, unknown>) {
        mocks.fitBounds(bounds, options);
        fireCameraMove(eventData);
      }
      easeTo(options: unknown, eventData?: Record<string, unknown>) {
        mocks.easeTo(options);
        fireCameraMove(eventData);
      }
      flyTo(options: unknown, eventData?: Record<string, unknown>) {
        mocks.flyTo(options);
        fireCameraMove(eventData);
      }
      jumpTo(options: unknown, eventData?: Record<string, unknown>) {
        mocks.jumpTo(options);
        fireCameraMove(eventData);
      }
      resize() {}
      remove() {
        for (const type of WINDOW_RESIZE_EVENTS) {
          window.removeEventListener(type, this.onWindowResize);
        }
        mocks.remove();
      }
    },
    LngLatBounds: class {
      points: unknown[] = [];
      extend(point: unknown) {
        this.points.push(point);
        return this;
      }
    },
    Popup: class {
      content: ChildNode | null = null;
      closeListeners: Array<() => void> = [];
      constructor(options: Record<string, unknown>) {
        mocks.popupOptions.push(options);
      }
      setLngLat(lngLat: unknown) {
        mocks.setLngLat(lngLat);
        return this;
      }
      setHTML(html: string) {
        mocks.setHtml(html);
        return this;
      }
      // Comme Mapbox, le contenu entre dans le document : la liste se lit et se parcourt au clavier.
      setDOMContent(node: ChildNode) {
        this.content = node;
        document.body.append(node);
        return this;
      }
      once(type: string, listener: () => void) {
        if (type === "close") this.closeListeners.push(listener);
        return this;
      }
      addTo() {
        mocks.addTo();
        mocks.popupOpen = true;
        return this;
      }
      remove() {
        mocks.popupOpen = false;
        this.content?.remove();
        for (const listener of this.closeListeners.splice(0)) listener();
      }
      isOpen() {
        return mocks.popupOpen;
      }
    },
  };
  return {
    // Un téléchargement qui échoue (réseau coupé) : la lecture de `default` lève, comme `import()` rejeté.
    get default() {
      if (mocks.importFails) throw new Error("Loading chunk failed");
      return runtime;
    },
  };
});
beforeEach(() => {
  vi.useFakeTimers();
  mocks.token = "test-token";
  mocks.throws = false;
  mocks.importFails = false;
  mocks.handlers.clear();
  mocks.popupOpen = true;
  mocks.clusterFeature = {
    geometry: { type: "Point", coordinates: [2.35, 48.85] },
    properties: { cluster_id: 1 },
  };
  mocks.clusterLeaves = [];
  mocks.mapOptions.length = 0;
  mocks.popupOptions.length = 0;
  vi.clearAllMocks();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mapElement(props: Partial<MapPanelProps> = {}) {
  return (
    <MapPanel
      sales={[]}
      preview
      showDpeLegend={false}
      hoveredSaleId={null}
      selectedSaleId={null}
      isLoading={false}
      searchAsMove={false}
      onHover={vi.fn()}
      onSelect={vi.fn()}
      onDeselect={vi.fn()}
      onViewportChange={vi.fn()}
      onSearchAsMoveChange={vi.fn()}
      {...props}
    />
  );
}

async function showMap(props: Partial<MapPanelProps> = {}) {
  const view = render(mapElement(props));
  // Mapbox est chargé à la demande (import dynamique) : on laisse la promesse se résoudre.
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  return view;
}

describe("public map resilience", () => {
  it("keeps popup facts public and never presents missing analysis as low risk", async () => {
    const sale = {
      id: "preview",
      title: "Private source title",
      city: "Bordeaux",
      property_type: "apartment",
      latitude: 44.84,
      longitude: -0.58,
      starting_price_eur: 90000,
      app_surface_m2: 60,
      investment_score: 85,
      media: [],
    } as unknown as AuctionSale;
    await showMap({ sales: [sale], selectedSaleId: sale.id });
    act(() => mocks.handlers.get("load")?.());
    const html = mocks.setHtml.mock.calls.at(-1)?.[0];
    expect(html).toContain("Appartement de 60 m² à Bordeaux");
    expect(html).toContain("Position approximative");
    expect(html).toContain("Score d’investissement : ");
    expect(html).toContain("Risques : ");
    expect(html).toContain("Offre Analyse");
    expect(html).toContain("<svg");
    expect(html).not.toContain("Faible");
    expect(html).not.toContain("85");
    expect(html).not.toContain("Private source title");
  });
  it("n'invente pas de prix au m² sur la surface présumée d'un studio (D17)", async () => {
    const studio = {
      id: "studio",
      title: "Studio",
      city: "Bordeaux",
      property_type: "studio",
      latitude: 44.84,
      longitude: -0.58,
      starting_price_eur: 100_000,
      app_surface_m2: null,
      media: [],
    } as unknown as AuctionSale;
    await showMap({ sales: [studio], selectedSaleId: studio.id });
    act(() => mocks.handlers.get("load")?.());
    const html = mocks.setHtml.mock.calls.at(-1)?.[0] ?? "";
    // 20 m² présumés : affichés comme tels, sans les 5 000 €/m² qui en sortiraient.
    expect(html).toMatch(/20\sm²\sestimés/);
    expect(html).not.toMatch(/5\s?000\s€\/m²/);
    expect(html).toContain("<span>—</span>");
  });

  it("sends « Voir la fiche » to the sale with the current search and map=true", async () => {
    window.history.pushState({}, "", "/sales?city=Lyon&page=2#sale-card-x");
    const sale = {
      id: "popup-from",
      city: "Lyon",
      property_type: "apartment",
      latitude: 45.76,
      longitude: 4.83,
      starting_price_eur: 80_000,
      media: [],
    } as unknown as AuctionSale;
    await showMap({ sales: [sale], selectedSaleId: sale.id });
    act(() => mocks.handlers.get("load")?.());
    const html = mocks.setHtml.mock.calls.at(-1)?.[0] as string;
    const hrefs = [...html.matchAll(/href="([^"]+)"/g)]
      .map((match) => match[1])
      .filter((href) => href.startsWith("/sales/"));
    // Le titre et « Voir la fiche » ; le lien d'aide de l'indice va ailleurs.
    expect(hrefs).toHaveLength(2);
    for (const href of hrefs) {
      const url = new URL(href.replaceAll("&amp;", "&"), "http://localhost");
      expect(url.pathname).toBe("/sales/popup-from");
      expect(url.searchParams.get("from")).toBe("/sales?city=Lyon&page=2&map=true");
    }
    window.history.pushState({}, "", "/");
  });

  it("shows a starting price of 0 as not communicated in the popup", async () => {
    const sale = {
      id: "zero-price",
      city: "Lille",
      property_type: "apartment",
      latitude: 50.63,
      longitude: 3.06,
      starting_price_eur: 0,
      app_surface_m2: 50,
      media: [],
    } as unknown as AuctionSale;
    await showMap({ sales: [sale], selectedSaleId: sale.id });
    act(() => mocks.handlers.get("load")?.());
    const html = mocks.setHtml.mock.calls.at(-1)?.[0] as string;
    expect(html).toContain("Prix non communiqué");
    expect(html).not.toMatch(/popup-price">\s*0/);
  });
  it("says what is missing for a subscriber instead of « À auditer »", async () => {
    const sale = {
      id: "unscored",
      city: "Lyon",
      property_type: "apartment",
      latitude: 45.76,
      longitude: 4.83,
      starting_price_eur: 80_000,
      app_surface_m2: 50,
      investment_score: null,
      risks: null,
      media: [],
    } as unknown as AuctionSale;
    await showMap({ sales: [sale], preview: false, showDpeLegend: true, selectedSaleId: sale.id });
    act(() => mocks.handlers.get("load")?.());
    const html = mocks.setHtml.mock.calls.at(-1)?.[0] as string;
    expect(html).toContain("Score d’investissement : non calculé");
    // L'indice a son lien d'aide, nommé, vers l'explication du classement.
    expect(html).toContain('href="/classement-des-annonces"');
    expect(html).toContain("Comment est calculé le score d’investissement");
    expect(html).not.toContain("Score :");
    expect(html).toContain("Risques : à vérifier dans les pièces");
    expect(html).not.toContain("Offre Analyse");
    expect(html).not.toContain("À auditer");
  });
  it("calls the risks of a sale « risques signalés », never « alertes » (which are saved searches)", async () => {
    const base = {
      city: "Lyon",
      property_type: "apartment",
      latitude: 45.76,
      longitude: 4.83,
      starting_price_eur: 80_000,
      app_surface_m2: 50,
      media: [],
    };
    const two = { ...base, id: "two-risks", risks: ["Occupation", "Servitude"] };
    await showMap({
      sales: [two as unknown as AuctionSale],
      preview: false,
      showDpeLegend: true,
      selectedSaleId: two.id,
    });
    act(() => mocks.handlers.get("load")?.());
    const html = mocks.setHtml.mock.calls.at(-1)?.[0] as string;
    expect(html).toContain("Risques : 2 risques signalés");
    expect(html).not.toMatch(/alerte/i);
    cleanup();

    const one = { ...base, id: "one-risk", risks: ["Occupation"] };
    await showMap({
      sales: [one as unknown as AuctionSale],
      preview: false,
      showDpeLegend: true,
      selectedSaleId: one.id,
    });
    act(() => mocks.handlers.get("load")?.());
    expect(mocks.setHtml.mock.calls.at(-1)?.[0]).toContain("Risques : 1 risque signalé");
  });
  it("masks an authenticated popup value when the review projection is blocked", async () => {
    const sale = {
      id: "guarded",
      title: "Maison privée à Bordeaux",
      city: "Bordeaux",
      property_type: "house",
      latitude: 44.84,
      longitude: -0.58,
      starting_price_eur: 90_000,
      app_surface_m2: 60,
      source_blocks: { dpe_classe: "D" },
      media: [],
    } as unknown as AuctionSale;
    await showMap({
      sales: [sale],
      preview: false,
      showDpeLegend: true,
      selectedSaleId: sale.id,
      aiReviewStatus: "ready",
      aiReviewBySaleId: {
        [sale.id]: [
          {
            auction_sale_id: sale.id,
            field_key: "sale.starting_price_eur",
            review_state: "unresolved",
            citation_status: "not_required",
            is_publishable: false,
            source_name: "AGRASC",
            source_url: "https://example.test/source/1",
          },
        ],
      },
    });
    act(() => mocks.handlers.get("load")?.());
    const html = mocks.setHtml.mock.calls.at(-1)?.[0] as string;
    expect(html).toContain("Prix non communiqué");
    expect(html).toContain("Maison de 60 m² à Bordeaux");
    expect(html).not.toContain("90 000");
    expect(html).not.toContain("Maison privée à Bordeaux");
  });
  it("aperçu public : la relecture ne vide rien de la bulle", async () => {
    const sale = {
      id: "public",
      city: "Bordeaux",
      property_type: "house",
      latitude: 44.84,
      longitude: -0.58,
      starting_price_eur: 90_000,
      app_surface_m2: 60,
      media: [],
    } as unknown as AuctionSale;
    await showMap({
      sales: [sale],
      preview: true,
      selectedSaleId: sale.id,
      aiReviewStatus: "ready",
      aiReviewBySaleId: {
        [sale.id]: [
          {
            auction_sale_id: sale.id,
            field_key: "sale.starting_price_eur",
            review_state: "unresolved",
            citation_status: "not_required",
            is_publishable: false,
            source_name: "AGRASC",
            source_url: "https://example.test/source/1",
          },
        ],
      },
    });
    act(() => mocks.handlers.get("load")?.());
    expect(mocks.setHtml.mock.calls.at(-1)?.[0]).toMatch(/90\s000/);
  });
  // Une commune retenue retire aussi la position : la vente n'a alors ni point ni bulle.
  it.each([
    ["property.habitable_surface_m2", /45\s?m²/, "Appartement à Lormont"],
    ["property.property_type", /Appartement/, "Type de bien à confirmer à Lormont"],
    ["sale.starting_price_eur", /92\s?000/, "Appartement de 45 m² à Lormont"],
  ] as const)(
    "titre la bulle comme la liste, sans le champ retenu (%s)",
    async (field, value, expected) => {
      const sale = {
        id: "held",
        title: "Appartement 45 m²",
        city: "Lormont",
        property_type: "apartment",
        latitude: 44.86,
        longitude: -0.52,
        starting_price_eur: 92_000,
        app_surface_m2: 45,
        habitable_surface_m2: 45,
        media: [],
      } as unknown as AuctionSale;
      await showMap({
        sales: [sale],
        preview: false,
        showDpeLegend: true,
        selectedSaleId: sale.id,
        aiReviewStatus: "ready",
        aiReviewBySaleId: {
          [sale.id]: [
            {
              auction_sale_id: sale.id,
              field_key: field,
              review_state: "unresolved",
              citation_status: "not_required",
              is_publishable: false,
              source_name: "AGRASC",
              source_url: "https://example.test/source/1",
            },
          ],
        },
      });
      act(() => mocks.handlers.get("load")?.());
      const html = mocks.setHtml.mock.calls.at(-1)?.[0] as string;
      expect(html).toContain(`>${expected}</a>`);
      expect(html).not.toMatch(value);
    },
  );
  it("ne déduit rien du titre stocké quand le type est retenu (ni studio, ni surface estimée)", async () => {
    const sale = {
      id: "type-held",
      title: "Studio",
      city: "Lormont",
      property_type: "apartment",
      latitude: 44.86,
      longitude: -0.52,
      starting_price_eur: 60_000,
      app_surface_m2: null,
      media: [],
    } as unknown as AuctionSale;
    await showMap({
      sales: [sale],
      preview: false,
      showDpeLegend: true,
      selectedSaleId: sale.id,
      aiReviewStatus: "ready",
      aiReviewBySaleId: {
        [sale.id]: [
          {
            auction_sale_id: sale.id,
            field_key: "property.property_type",
            review_state: "unresolved",
            citation_status: "not_required",
            is_publishable: false,
            source_name: "AGRASC",
            source_url: "https://example.test/source/1",
          },
        ],
      },
    });
    act(() => mocks.handlers.get("load")?.());
    const html = mocks.setHtml.mock.calls.at(-1)?.[0] as string;
    expect(html).toContain(">Type de bien à confirmer à Lormont</a>");
    expect(html).not.toMatch(/studio|estimés/i);
  });
  it("ne présume aucune surface quand la surface est retenue (appartement d'une pièce)", async () => {
    const sale = {
      id: "t1-held",
      title: "Appartement T1",
      city: "Lormont",
      property_type: "apartment",
      latitude: 44.86,
      longitude: -0.52,
      starting_price_eur: 60_000,
      app_surface_m2: null,
      habitable_surface_m2: 19,
      rooms_count: 1,
      media: [],
    } as unknown as AuctionSale;
    await showMap({
      sales: [sale],
      preview: false,
      showDpeLegend: true,
      selectedSaleId: sale.id,
      aiReviewStatus: "ready",
      aiReviewBySaleId: {
        [sale.id]: [
          {
            auction_sale_id: sale.id,
            field_key: "property.habitable_surface_m2",
            review_state: "unresolved",
            citation_status: "not_required",
            is_publishable: false,
            source_name: "AGRASC",
            source_url: "https://example.test/source/1",
          },
        ],
      },
    });
    act(() => mocks.handlers.get("load")?.());
    const html = mocks.setHtml.mock.calls.at(-1)?.[0] as string;
    expect(html).toContain(">Appartement à Lormont</a>");
    expect(html).not.toMatch(/estimés|19\s?m²|20\s?m²/);
  });
  it("ne reprend pas le titre stocké d'un bien commercial dans la bulle", async () => {
    const sale = {
      id: "local",
      title: "Local commercial loué au 12 rue Secrète",
      city: "Lyon",
      property_type: "commercial",
      latitude: 45.76,
      longitude: 4.83,
      starting_price_eur: 150_000,
      app_surface_m2: 120,
      media: [],
    } as unknown as AuctionSale;
    await showMap({ sales: [sale], preview: false, showDpeLegend: true, selectedSaleId: sale.id });
    act(() => mocks.handlers.get("load")?.());
    const html = mocks.setHtml.mock.calls.at(-1)?.[0] as string;
    expect(html).toContain(">Local commercial de 120 m² à Lyon</a>");
    expect(html).not.toMatch(/rue Secrète|loué/);
  });
  it("distinguishes a search without results from sales without a position", async () => {
    const empty = "Aucune vente ne correspond à cette recherche.";
    const unlocated = /Aucune coordonnée disponible/;
    const view = await showMap({ emptyReason: "noResults" });
    act(() => mocks.handlers.get("load")?.());
    expect(screen.getByText(empty)).toBeTruthy();
    expect(screen.queryByText(unlocated)).toBeNull();

    view.rerender(mapElement({ emptyReason: "unlocated" }));
    expect(screen.getByText(unlocated)).toBeTruthy();
    expect(screen.queryByText(empty)).toBeNull();

    view.rerender(mapElement({ emptyReason: null }));
    expect(screen.queryByText(unlocated)).toBeNull();
    expect(screen.queryByText(empty)).toBeNull();
  });
  it("announces an update only while it shows the points of a previous search", async () => {
    const view = await showMap({ showsPreviousSearch: true, emptyReason: "unlocated" });
    act(() => mocks.handlers.get("load")?.());
    expect(screen.getByRole("status").textContent).toBe("Mise à jour de la carte");
    // Les points de la nouvelle recherche ne sont pas connus : rien n'est dit de leur absence.
    expect(screen.queryByText(/Aucune (vente|coordonnée)/)).toBeNull();

    view.rerender(mapElement({ isLoading: true }));
    expect(screen.getByRole("status").textContent).toBe("Chargement de la carte");
    view.rerender(mapElement());
    expect(screen.queryByRole("status")).toBeNull();
  });
  it("replaces a stalled loading state after 12 seconds and recovers on a late load", async () => {
    await showMap();
    expect(screen.getByText("Chargement de la carte")).toBeTruthy();
    // Annoncé aux lecteurs d'écran : un état de chargement, pas du décor.
    expect(screen.getByRole("status").textContent).toBe("Chargement de la carte");
    act(() => vi.advanceTimersByTime(12000));
    expect(screen.queryByText("Chargement de la carte")).toBeNull();
    expect(screen.getByText(/annonces restent accessibles dans la liste/)).toBeTruthy();
    act(() => mocks.handlers.get("load")?.());
    expect(screen.queryByText(/annonces restent accessibles dans la liste/)).toBeNull();
    expect(screen.getByText(/Positions approximatives/)).toBeTruthy();
    expect(screen.queryByText("DPE")).toBeNull();
  });
  it("reads the map style from getMapboxStyleUrl instead of a hard-coded style", async () => {
    await showMap();
    expect(mocks.mapOptions[0].style).toBe("test-style");
  });
  it("blocks the map on a Mapbox error before load only, not on a later tile error", async () => {
    await showMap();
    act(() => mocks.handlers.get("error")?.({ error: { message: "style introuvable" } }));
    expect(screen.getByText(/annonces restent accessibles dans la liste/)).toBeTruthy();
    act(() => mocks.handlers.get("load")?.());
    expect(screen.queryByText(/annonces restent accessibles dans la liste/)).toBeNull();
    act(() => mocks.handlers.get("error")?.({ error: { message: "tuile 429" } }));
    expect(screen.queryByText(/annonces restent accessibles dans la liste/)).toBeNull();
    expect(screen.queryByRole("heading", { name: "Carte indisponible" })).toBeNull();
  });
  it("shows a visible legend and keeps a single attribution (Mapbox's own control)", async () => {
    const sale = {
      id: "legend",
      city: "Lyon",
      property_type: "apartment",
      latitude: 45.76,
      longitude: 4.83,
      media: [],
    } as unknown as AuctionSale;
    await showMap({ sales: [sale], preview: false });
    act(() => mocks.handlers.get("load")?.());
    const legend = screen.getByRole("list", { name: "Légende de la carte" });
    // Maquette /sales validée : vente, vente survolée, regroupement (et la position approximative).
    expect([...legend.querySelectorAll("li")].map((item) => item.textContent)).toEqual([
      "Vente",
      "Survolée",
      "Regroupement",
      "Position approximative",
    ]);
    // L'encart blanc du bas porte aussi la case « Rechercher en déplaçant la carte ».
    const panel = screen.getByTestId("map-legend-panel");
    expect(panel.contains(legend)).toBe(true);
    expect(
      within(panel).getByRole("button", { name: "Rechercher en déplaçant la carte" }),
    ).toBeTruthy();
    expect(mocks.mapOptions[0].attributionControl).toBe(true);
    expect(screen.queryByRole("link", { name: /Mapbox/ })).toBeNull();
  });
  it("says in the popup when the point is the centre of the commune or a doubtful point", async () => {
    const base = {
      city: "Lyon",
      property_type: "apartment",
      latitude: 45.76,
      longitude: 4.83,
      starting_price_eur: 80_000,
      media: [],
    };
    const centre = { ...base, id: "centre", location_precision: "municipality", quality_flags: [] };
    await showMap({
      sales: [centre as unknown as AuctionSale],
      preview: false,
      selectedSaleId: "centre",
    });
    act(() => mocks.handlers.get("load")?.());
    expect(mocks.setHtml.mock.calls.at(-1)?.[0]).toContain(
      "Centre de la commune, position approximative",
    );
    cleanup();

    const doubtful = {
      ...base,
      id: "doubtful",
      location_precision: "address",
      quality_flags: ["unverified_source_coordinates"],
    };
    await showMap({
      sales: [doubtful as unknown as AuctionSale],
      preview: false,
      selectedSaleId: "doubtful",
    });
    act(() => mocks.handlers.get("load")?.());
    const html = mocks.setHtml.mock.calls.at(-1)?.[0] as string;
    expect(html).toContain("Position approximative");
    expect(html).not.toContain("Centre de la commune");
    cleanup();

    const exact = { ...base, id: "exact", location_precision: "address", quality_flags: [] };
    await showMap({
      sales: [exact as unknown as AuctionSale],
      preview: false,
      selectedSaleId: "exact",
    });
    act(() => mocks.handlers.get("load")?.());
    expect(mocks.setHtml.mock.calls.at(-1)?.[0]).not.toContain("approximative");
    expect(mocks.setHtml.mock.calls.at(-1)?.[0]).not.toContain("Précision non vérifiée");
    cleanup();

    const unknown = { ...base, id: "unknown", location_precision: null, quality_flags: [] };
    await showMap({
      sales: [unknown as unknown as AuctionSale],
      preview: false,
      selectedSaleId: "unknown",
    });
    act(() => mocks.handlers.get("load")?.());
    expect(mocks.setHtml.mock.calls.at(-1)?.[0]).toContain("Précision non vérifiée");
    cleanup();

    // Colonne non lue (balayage des filtres avancés) : aucune mention.
    const unread: Record<string, unknown> = { ...base, id: "unread", quality_flags: [] };
    delete unread.location_precision;
    await showMap({
      sales: [unread as unknown as AuctionSale],
      preview: false,
      selectedSaleId: "unread",
    });
    act(() => mocks.handlers.get("load")?.());
    expect(mocks.setHtml.mock.calls.at(-1)?.[0]).not.toContain("Précision non vérifiée");
    expect(mocks.setHtml.mock.calls.at(-1)?.[0]).not.toContain("approximative");
  });
  it("starts Mapbox without label fades or repeated world copies", async () => {
    await showMap();
    expect(mocks.mapOptions).toHaveLength(1);
    expect(mocks.mapOptions[0]).toMatchObject({ fadeDuration: 0, renderWorldCopies: false });
  });
  it("passes a French locale for Mapbox's own strings (canvas title, attribution, zoom)", async () => {
    await showMap();
    const locale = mocks.mapOptions[0].locale as Record<string, string>;
    expect(locale["Map.Title"]).toBe("Carte interactive des annonces");
    expect(locale["AttributionControl.ToggleAttribution"]).toMatch(/crédits/);
    expect(locale["NavigationControl.ZoomIn"]).toBe("Zoomer");
    expect(mocks.mapOptions[0].language).toBe("fr");
  });
  it("only uses locale keys that mapbox-gl knows", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync("node_modules/mapbox-gl/dist/mapbox-gl-dev.js", "utf8");
    await showMap();
    for (const key of Object.keys(mocks.mapOptions[0].locale as object)) {
      expect(source, key).toContain(`"${key}"`);
    }
  });
  it("clears the load timer on unmount", async () => {
    const view = await showMap();
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
    expect(mocks.remove).toHaveBeenCalledOnce();
  });
  it("keeps a helpful fallback when no token is configured", async () => {
    mocks.token = "";
    await showMap();
    expect(screen.getByText(/continuer à consulter les annonces dans la liste/)).toBeTruthy();
    expect(screen.queryByText("Chargement de la carte")).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    expect(screen.getByRole("heading", { name: "Carte indisponible" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Voir la liste" }).getAttribute("href")).toBe(
      "#sales-results",
    );
  });
  it("lets the list be shown from the fallback", async () => {
    mocks.token = "";
    const onShowList = vi.fn();
    await showMap({ onShowList });
    fireEvent.click(screen.getByRole("link", { name: "Voir la liste" }));
    expect(onShowList).toHaveBeenCalledTimes(1);
  });
  it("exposes the map container as a labelled region", async () => {
    await showMap();
    expect(screen.getByRole("region", { name: /Carte/ })).toBeTruthy();
  });
  it("names the move toggle « Rechercher en déplaçant la carte »", async () => {
    const sale = {
      id: "movable",
      city: "Lyon",
      property_type: "apartment",
      latitude: 45.76,
      longitude: 4.83,
      media: [],
    } as unknown as AuctionSale;
    await showMap({ sales: [sale], preview: false });
    act(() => mocks.handlers.get("load")?.());
    const toggle = screen.getByRole("button", { name: "Rechercher en déplaçant la carte" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    cleanup();
    await showMap({ sales: [sale], preview: false, searchAsMove: true });
    act(() => mocks.handlers.get("load")?.());
    // Libellé fixe : l'état passe par aria-pressed, pas par un second texte.
    const active = screen.getByRole("button", { name: "Rechercher en déplaçant la carte" });
    expect(active.getAttribute("aria-pressed")).toBe("true");
  });
  it("gives the follow-the-map button a 44 px target that may wrap", async () => {
    const sale = {
      id: "follow",
      city: "Lyon",
      property_type: "apartment",
      latitude: 45.76,
      longitude: 4.83,
      media: [],
    } as unknown as AuctionSale;
    await showMap({ sales: [sale], preview: false });
    act(() => mocks.handlers.get("load")?.());
    const toggle = screen.getByRole("button", { name: "Rechercher en déplaçant la carte" });
    expect(toggle.className).toContain("min-h-11");
    expect(toggle.className).not.toMatch(/(^|\s)h-10(\s|$)/);
    expect(toggle.className).toContain("leading-tight");
    expect(toggle.className).not.toContain("whitespace-nowrap");
  });
  it("names the map region « Carte des ventes »", async () => {
    await showMap();
    expect(screen.getByRole("region", { name: "Carte des ventes" })).toBeTruthy();
  });
  it("says how many points are shown when the display cap hides some", async () => {
    const sale = {
      id: "capped",
      city: "Lyon",
      property_type: "apartment",
      latitude: 45.76,
      longitude: 4.83,
      media: [],
    } as unknown as AuctionSale;
    await showMap({ sales: [sale], mappablePointsTotal: 1200 });
    expect(
      screen.getByText(
        /1 ventes affichées sur 1\s?200 : précisez vos filtres ou activez « Rechercher en déplaçant la carte »/,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/zoomez pour affiner/)).toBeNull();
  });
  it("does not crash the search page when WebGL cannot start", async () => {
    mocks.throws = true;
    await showMap();
    expect(screen.getByText(/annonces restent accessibles dans la liste/)).toBeTruthy();
    expect(screen.queryByText("Chargement de la carte")).toBeNull();
  });

  it("shows the exact official contour returned for the selected geographic label", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              boundary: {
                type: "FeatureCollection",
                features: [],
                label: "Bordeaux",
                level: "commune",
                bbox: [-0.7, 44.8, -0.5, 44.95],
                sourceUrl: "https://www.data.gouv.fr/datasets/contours-administratifs",
              },
            }),
            { status: 200 },
          ),
      ),
    );

    await showMap({ geographicLabel: "Bordeaux" });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByTestId("map-boundary-label")).toBeTruthy();
    expect(screen.getByText(/Bordeaux/)).toBeTruthy();
    expect(screen.getByText(/source officielle/).getAttribute("href")).toBe(
      "https://www.data.gouv.fr/datasets/contours-administratifs",
    );
  });

  it("offers an explicit viewport search after a manual map movement", async () => {
    const onSearchViewport = vi.fn();
    const sale = {
      id: "mapped",
      title: "Bien à Bordeaux",
      city: "Bordeaux",
      property_type: "apartment",
      latitude: 44.84,
      longitude: -0.58,
      starting_price_eur: 90_000,
      media: [],
    } as unknown as AuctionSale;

    await showMap({
      preview: false,
      showDpeLegend: true,
      sales: [sale],
      onSearchViewport,
    });
    act(() => mocks.handlers.get("load")?.());

    // Le simulacre émet movestart puis moveend, comme Mapbox à la fin du zoom.
    fireEvent.click(screen.getByRole("button", { name: "Zoomer" }));
    expect(mocks.zoomIn).toHaveBeenCalledOnce();

    const searchButton = screen.getByTestId("search-map-viewport");
    expect(searchButton.textContent).toContain("Rechercher dans cette zone");
    fireEvent.click(searchButton);
    expect(onSearchViewport).toHaveBeenCalledOnce();
    expect(screen.queryByTestId("search-map-viewport")).toBeNull();
  });

  it("updates the selected popup in place when its authenticated detail arrives", async () => {
    const sale = {
      id: "detail-sale",
      title: "Annonce légère",
      city: "Bordeaux",
      property_type: "apartment",
      latitude: 44.84,
      longitude: -0.58,
      starting_price_eur: 90_000,
      media: [],
    } as unknown as AuctionSale;
    const detail = {
      ...sale,
      title: "Maison détaillée",
      property_type: "house",
      source_blocks: { dpe_classe: "D" },
    } as unknown as AuctionSale;

    const view = await showMap({
      sales: [sale],
      preview: false,
      showDpeLegend: true,
      selectedSaleId: sale.id,
      selectedSaleDetailLoading: true,
    });
    act(() => mocks.handlers.get("load")?.());
    const easeCallsBeforeDetail = mocks.easeTo.mock.calls.length;
    const htmlWhileLoading = mocks.setHtml.mock.calls.at(-1)?.[0] as string;
    expect(htmlWhileLoading).toContain("Chargement des informations complémentaires");

    act(() => {
      view.rerender(
        mapElement({
          sales: [sale],
          preview: false,
          showDpeLegend: true,
          selectedSaleId: sale.id,
          selectedSaleDetail: detail,
          selectedSaleDetailLoading: false,
        }),
      );
    });

    expect(mocks.easeTo.mock.calls.length).toBe(easeCallsBeforeDetail);
    // Le titre court de la fiche détaillée (une maison), pas celui de la ligne de carte.
    expect(mocks.setHtml.mock.calls.at(-1)?.[0]).toContain("Maison à Bordeaux");
  });

  it("reopens the same cached detailed popup after the user closes it", async () => {
    const sale = {
      id: "cached-sale",
      title: "Annonce légère",
      city: "Bordeaux",
      property_type: "apartment",
      latitude: 44.84,
      longitude: -0.58,
      starting_price_eur: 90_000,
      media: [],
    } as unknown as AuctionSale;
    const detail = {
      ...sale,
      title: "Maison détaillée en cache",
      property_type: "house",
    } as unknown as AuctionSale;

    await showMap({
      sales: [sale],
      preview: false,
      showDpeLegend: true,
      selectedSaleId: sale.id,
      selectedSaleDetail: detail,
    });
    act(() => mocks.handlers.get("load")?.());
    const addCallsBeforeReopen = mocks.addTo.mock.calls.length;
    mocks.popupOpen = false;

    act(() => {
      mocks.handlers.get("click:immojudis-sales-hit")?.({
        features: [{ properties: { saleId: sale.id } }],
        preventDefault: vi.fn(),
      });
    });

    expect(mocks.addTo.mock.calls.length).toBe(addCallsBeforeReopen + 1);
    expect(mocks.setHtml.mock.calls.at(-1)?.[0]).toContain("Maison à Bordeaux");
  });

  it("ignores a late detail response after the selected popup was closed", async () => {
    const firstSale = {
      id: "first-sale",
      title: "Première annonce",
      city: "Bordeaux",
      property_type: "apartment",
      latitude: 44.84,
      longitude: -0.58,
      starting_price_eur: 90_000,
      media: [],
    } as unknown as AuctionSale;
    const staleDetail = {
      ...firstSale,
      title: "Détail d’un autre compte",
    } as unknown as AuctionSale;

    const view = await showMap({
      sales: [firstSale],
      preview: false,
      showDpeLegend: true,
      selectedSaleId: firstSale.id,
      selectedSaleDetailLoading: true,
    });
    act(() => mocks.handlers.get("load")?.());
    mocks.popupOpen = false;
    const setHtmlCallsBeforeLateResponse = mocks.setHtml.mock.calls.length;
    const addCallsBeforeLateResponse = mocks.addTo.mock.calls.length;
    const easeCallsBeforeLateResponse = mocks.easeTo.mock.calls.length;

    act(() => {
      view.rerender(
        mapElement({
          sales: [firstSale],
          preview: false,
          showDpeLegend: true,
          selectedSaleId: firstSale.id,
          selectedSaleDetail: staleDetail,
          selectedSaleDetailLoading: false,
        }),
      );
    });

    expect(mocks.popupOpen).toBe(false);
    expect(mocks.setHtml.mock.calls.length).toBe(setHtmlCallsBeforeLateResponse);
    expect(mocks.addTo.mock.calls.length).toBe(addCallsBeforeLateResponse);
    expect(mocks.easeTo.mock.calls.length).toBe(easeCallsBeforeLateResponse);
  });
});

describe("démarrage de la carte : échec, délai et nouvel essai", () => {
  it("arme le délai dès le démarrage de l'effet, avant même la fin du téléchargement de Mapbox", async () => {
    render(mapElement());
    // Aucune promesse résolue encore : le minuteur court déjà.
    expect(vi.getTimerCount()).toBe(1);
    act(() => {
      vi.advanceTimersByTime(12_000);
    });
    expect(screen.getByText(/La carte n’a pas pu charger/)).toBeTruthy();
  });

  it("dit que le téléchargement a échoué, sans roue qui tourne, et propose « Réessayer »", async () => {
    mocks.importFails = true;
    await showMap();
    expect(screen.getByText(/La carte n’a pas pu charger/)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Carte indisponible" })).toBeTruthy();
    expect(screen.queryByText("Chargement de la carte")).toBeNull();
    expect(screen.getByRole("button", { name: "Réessayer" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Voir la liste" })).toBeTruthy();
    // Le délai de 12 s est arrêté : il n'écrase pas le message.
    expect(vi.getTimerCount()).toBe(0);
  });

  it("« Réessayer » relance le téléchargement et démarre la carte quand le réseau est revenu", async () => {
    mocks.importFails = true;
    await showMap();
    expect(mocks.mapOptions).toHaveLength(0);

    mocks.importFails = false;
    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.mapOptions).toHaveLength(1);
    expect(screen.queryByText(/La carte n’a pas pu charger/)).toBeNull();
    act(() => mocks.handlers.get("load")?.());
    expect(screen.queryByRole("heading", { name: "Carte indisponible" })).toBeNull();
  });

  it("propose « Réessayer » aussi quand le chargement dépasse 12 s, mais pas sans jeton", async () => {
    await showMap();
    act(() => {
      vi.advanceTimersByTime(12_000);
    });
    expect(screen.getByRole("button", { name: "Réessayer" })).toBeTruthy();
    cleanup();

    mocks.token = "";
    await showMap();
    expect(screen.queryByRole("button", { name: "Réessayer" })).toBeNull();
  });
});

describe("cadrage de départ : la zone de l'adresse l'emporte sur la France", () => {
  const viewport = { north: 45.9, south: 45.6, east: 5.1, west: 4.6 };

  it("cadre la carte sur la zone de l'adresse, sans animation, au premier chargement", async () => {
    await showMap({ initialViewport: viewport });
    act(() => mocks.handlers.get("load")?.());
    expect(mocks.fitBounds).toHaveBeenCalledTimes(1);
    expect(mocks.fitBounds).toHaveBeenCalledWith(
      [
        [4.6, 45.6],
        [5.1, 45.9],
      ],
      expect.objectContaining({ duration: 0, padding: 0 }),
    );
  });

  it("sans zone dans l'adresse, cadre la France comme avant", async () => {
    await showMap();
    act(() => mocks.handlers.get("load")?.());
    expect(mocks.fitBounds).toHaveBeenCalledWith(
      [
        [-5.6, 41],
        [9.7, 51.5],
      ],
      expect.objectContaining({ duration: 0 }),
    );
  });

  it("ne recadre pas sur la France ni sur le centre du lieu une fois la zone restaurée", async () => {
    const view = await showMap({ initialViewport: viewport, geographicLabel: "Lyon" });
    act(() => mocks.handlers.get("load")?.());
    mocks.fitBounds.mockClear();
    mocks.easeTo.mockClear();
    act(() => {
      view.rerender(
        mapElement({
          initialViewport: viewport,
          geographicLabel: "Lyon",
          locationCenter: { lat: 45.76, lng: 4.83, zoom: 10 },
        }),
      );
    });
    expect(mocks.fitBounds).not.toHaveBeenCalled();
    expect(mocks.easeTo).not.toHaveBeenCalled();
  });

  it("recadre sur un nouveau lieu quand la personne en choisit un autre", async () => {
    const view = await showMap({ initialViewport: viewport, geographicLabel: "Lyon" });
    act(() => mocks.handlers.get("load")?.());
    mocks.easeTo.mockClear();
    act(() => {
      view.rerender(
        mapElement({
          initialViewport: viewport,
          geographicLabel: "Pau",
          locationCenter: { lat: 43.3, lng: -0.37, zoom: 10 },
        }),
      );
    });
    expect(mocks.easeTo).toHaveBeenCalledTimes(1);
  });

  it("n'annonce pas le cadrage de départ comme un déplacement (l'adresse n'est pas réécrite)", async () => {
    const onViewportChange = vi.fn();
    await showMap({ initialViewport: viewport, onViewportChange, searchAsMove: true });
    // Redimensionnement avant le chargement : la carte est encore à son cadrage par défaut.
    act(() => mocks.handlers.get("moveend")?.());
    act(() => mocks.handlers.get("load")?.());
    expect(onViewportChange).toHaveBeenCalled();
    for (const [change] of onViewportChange.mock.calls) {
      expect(change.initial).toBe(true);
    }

    onViewportChange.mockClear();
    act(() => mocks.handlers.get("moveend")?.());
    expect(onViewportChange).toHaveBeenCalledTimes(1);
    expect(onViewportChange.mock.calls[0][0].initial).toBe(false);
  });
});

describe("cadrage sur le lieu cherché : point géocodé et contour officiel", () => {
  type Bbox = [number, number, number, number];
  const FRANCE = [
    [-5.6, 41],
    [9.7, 51.5],
  ];
  const SAINT_DENIS = { lat: -20.88, lng: 55.45, zoom: 10 };
  const SAINT_DENIS_BBOX: Bbox = [55.38, -21.0, 55.53, -20.86];
  const PAU = { lat: 43.3, lng: -0.37, zoom: 10 };
  const PAU_BBOX: Bbox = [-0.4, 43.28, -0.29, 43.36];

  let answerBoundary: Map<string, (bbox: Bbox | null) => void>;

  beforeEach(() => {
    answerBoundary = new Map();
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        const label = new URL(url, "http://localhost").searchParams.get("label") ?? "";
        return new Promise<Response>((resolve) => {
          answerBoundary.set(label, (bbox) => {
            const boundary = bbox && {
              type: "FeatureCollection",
              features: [],
              label,
              level: "commune",
              bbox,
              sourceUrl: "https://example.test/contours",
            };
            resolve(new Response(JSON.stringify({ boundary }), { status: 200 }));
          });
        });
      }),
    );
  });

  /** Carte chargée sur un lieu dont ni le point ni le contour ne sont encore arrivés. */
  async function searchPlace(geographicLabel: string) {
    let props: Partial<MapPanelProps> = { geographicLabel, locationCenter: null };
    const view = await showMap(props);
    act(() => mocks.handlers.get("load")?.());
    clearCamera();
    return {
      update(next: Partial<MapPanelProps>) {
        props = { ...props, ...next };
        act(() => view.rerender(mapElement(props)));
      },
      async receiveBoundary(label: string, bbox: Bbox | null) {
        await act(async () => {
          answerBoundary.get(label)?.(bbox);
          for (let tick = 0; tick < 10; tick += 1) await Promise.resolve();
        });
      },
    };
  }

  function clearCamera() {
    mocks.fitBounds.mockClear();
    mocks.easeTo.mockClear();
  }

  /** Dernière position demandée à la carte : une emprise ou un centre. */
  function lastCamera() {
    const moves = [
      ...mocks.fitBounds.mock.calls.map(([bounds], index) => ({
        order: mocks.fitBounds.mock.invocationCallOrder[index],
        target: bounds as unknown,
      })),
      ...mocks.easeTo.mock.calls.map(([options], index) => ({
        order: mocks.easeTo.mock.invocationCallOrder[index],
        target: (options as { center: unknown }).center,
      })),
    ].sort((a, b) => a.order - b.order);
    return moves.at(-1)?.target;
  }

  it("centre la carte sur un lieu d'outre-mer sans contour, à un zoom que la carte permet", async () => {
    const map = await searchPlace("Saint-Denis de La Réunion");
    await map.receiveBoundary("Saint-Denis de La Réunion", null);
    map.update({ locationCenter: SAINT_DENIS });
    expect(lastCamera()).toEqual([55.45, -20.88]);
    expect(mocks.fitBounds).not.toHaveBeenCalled();
    expect(mocks.mapOptions[0]).not.toHaveProperty("maxBounds");
    expect(mocks.mapOptions[0].minZoom).toBeLessThanOrEqual(6);
  });

  it.each([
    ["Saint-Denis de La Réunion", SAINT_DENIS, SAINT_DENIS_BBOX],
    ["Pau", PAU, PAU_BBOX],
  ])("%s : finit sur le contour, quel que soit l'ordre d'arrivée", async (label, point, bbox) => {
    const pointFirst = await searchPlace(label);
    pointFirst.update({ locationCenter: point });
    await pointFirst.receiveBoundary(label, bbox);
    expect(lastCamera()).toEqual(bbox);
    cleanup();

    const boundaryFirst = await searchPlace(label);
    await boundaryFirst.receiveBoundary(label, bbox);
    boundaryFirst.update({ locationCenter: point });
    expect(lastCamera()).toEqual(bbox);
    expect(mocks.easeTo).not.toHaveBeenCalled();
  });

  it("au changement de lieu, l'ancien contour ne cadre rien et ne retient pas le nouveau point", async () => {
    const map = await searchPlace("Pau");
    await map.receiveBoundary("Pau", PAU_BBOX);
    map.update({ locationCenter: PAU });
    clearCamera();

    map.update({ geographicLabel: "Saint-Denis de La Réunion" });
    expect(lastCamera()).toBeUndefined();
    expect(screen.queryByTestId("map-boundary-label")).toBeNull();
    map.update({ locationCenter: SAINT_DENIS });
    expect(lastCamera()).toEqual([55.45, -20.88]);
    await map.receiveBoundary("Saint-Denis de La Réunion", SAINT_DENIS_BBOX);
    expect(lastCamera()).toEqual(SAINT_DENIS_BBOX);
  });

  it("lieu effacé : revient à la France, puis se cadre sur le lieu suivant", async () => {
    const map = await searchPlace("Pau");
    map.update({ locationCenter: PAU });
    await map.receiveBoundary("Pau", PAU_BBOX);
    map.update({ geographicLabel: "" });
    map.update({ locationCenter: null });
    expect(lastCamera()).toEqual(FRANCE);
    map.update({ geographicLabel: "Saint-Denis de La Réunion" });
    map.update({ locationCenter: SAINT_DENIS });
    expect(lastCamera()).toEqual([55.45, -20.88]);
  });

  it("un point hors de France cadre toujours la France", async () => {
    const map = await searchPlace("Alger");
    map.update({ locationCenter: { lat: 36.75, lng: 3.06, zoom: 10 } });
    expect(lastCamera()).toEqual(FRANCE);
    expect(mocks.easeTo).not.toHaveBeenCalled();
  });
});

describe("regroupements et légende", () => {
  it("replie la légende derrière un bouton « Légende » de 44 px, fermée par défaut", async () => {
    await showMap();
    const button = screen.getByRole("button", { name: /Légende/ });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.className).toContain("min-h-11");
    const list = screen.getByRole("list", { name: "Légende de la carte" });
    expect(button.getAttribute("aria-controls")).toBe(list.id);
    // Fermée sur mobile (masquée par `hidden`), toujours visible dès `sm`.
    expect(list.className).toContain("hidden");
    expect(list.className).toContain("sm:flex");
    expect(button.className).toContain("sm:hidden");

    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(list.className).not.toMatch(/(^|\s)hidden(\s|$)/);
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });
});

describe("la carte ne bouge que sous les gestes de la personne", () => {
  const sale = {
    id: "vente-1",
    city: "Bordeaux",
    property_type: "apartment",
    latitude: 44.84,
    longitude: -0.58,
    starting_price_eur: 90_000,
    media: [],
  } as unknown as AuctionSale;

  async function showInteractiveMap(props: Partial<MapPanelProps> = {}) {
    const onViewportChange = vi.fn();
    const onSelect = vi.fn();
    const base = {
      sales: [sale],
      preview: false,
      showDpeLegend: true,
      onSearchViewport: vi.fn(),
      onViewportChange,
      onSelect,
      ...props,
    };
    const view = await showMap(base);
    act(() => mocks.handlers.get("load")?.());
    onViewportChange.mockClear();
    mocks.easeTo.mockClear();
    mocks.flyTo.mockClear();
    mocks.jumpTo.mockClear();
    mocks.fitBounds.mockClear();
    mocks.addTo.mockClear();
    const select = (selectedSaleId: string | null) =>
      act(() => view.rerender(mapElement({ ...base, selectedSaleId })));
    return { view, onViewportChange, onSelect, select };
  }

  // Séquences d'événements que Mapbox émet pour un geste : `originalEvent` est l'événement du DOM.
  function fireGesture(originalEvent: Event, types: string[]) {
    act(() => {
      for (const type of ["movestart", ...types, "moveend"]) {
        mocks.handlers.get(type)?.({ type, originalEvent });
      }
    });
  }

  function expectNoCameraMove() {
    expect(mocks.easeTo).not.toHaveBeenCalled();
    expect(mocks.flyTo).not.toHaveBeenCalled();
    expect(mocks.jumpTo).not.toHaveBeenCalled();
    expect(mocks.fitBounds).not.toHaveBeenCalled();
  }

  it("au clic sur une vente, ouvre une seule fenêtre sur place sans déplacer la carte", async () => {
    const { onViewportChange, onSelect, select } = await showInteractiveMap({ searchAsMove: true });
    const canvas = mocks.canvas!;
    fireEvent.pointerDown(canvas);
    act(() => {
      mocks.handlers.get("click:immojudis-sales-hit")?.({
        features: [{ properties: { saleId: sale.id } }],
        preventDefault: vi.fn(),
        originalEvent: new MouseEvent("click"),
      });
    });
    expect(onSelect).toHaveBeenCalledWith(sale.id);
    select(sale.id);

    expectNoCameraMove();
    expect(mocks.addTo).toHaveBeenCalledTimes(1);
    expect(onViewportChange).not.toHaveBeenCalled();
    expect(screen.queryByTestId("search-map-viewport")).toBeNull();
  });

  it("une vente choisie dans la liste ouvre sa fenêtre sans déplacer la carte", async () => {
    const { onViewportChange, select } = await showInteractiveMap();
    select(sale.id);
    expectNoCameraMove();
    expect(mocks.addTo).toHaveBeenCalledTimes(1);
    expect(onViewportChange).not.toHaveBeenCalled();
    expect(screen.queryByTestId("search-map-viewport")).toBeNull();
  });

  it("un glissement propose « Rechercher dans cette zone » et émet le déplacement", async () => {
    const { onViewportChange } = await showInteractiveMap();
    fireGesture(new MouseEvent("mousemove"), ["dragstart", "dragend"]);
    expect(screen.getByTestId("search-map-viewport")).toBeTruthy();
    expect(onViewportChange).toHaveBeenCalledTimes(1);
    expect(onViewportChange.mock.calls[0][0].initial).toBe(false);
  });

  it("un zoom à la molette, au double-clic ou au clavier compte comme un geste", async () => {
    for (const originalEvent of [
      new WheelEvent("wheel"),
      new MouseEvent("dblclick"),
      new KeyboardEvent("keydown", { key: "+" }),
    ]) {
      await showInteractiveMap();
      fireGesture(originalEvent, ["zoomstart", "zoomend"]);
      expect(screen.getByTestId("search-map-viewport"), originalEvent.type).toBeTruthy();
      cleanup();
    }
  });

  it("un défilement au clavier (flèches : ni dragstart ni zoomstart) compte comme un geste", async () => {
    await showInteractiveMap();
    fireGesture(new KeyboardEvent("keydown", { key: "ArrowLeft" }), []);
    expect(screen.getByTestId("search-map-viewport")).toBeTruthy();
  });

  it("un zoom fait par le code (nouveau lieu, contour) ne compte pas comme un geste", async () => {
    const { view, onViewportChange } = await showInteractiveMap({ geographicLabel: "Lyon" });
    act(() => {
      view.rerender(
        mapElement({
          sales: [sale],
          preview: false,
          onSearchViewport: vi.fn(),
          onViewportChange,
          geographicLabel: "Pau",
          locationCenter: { lat: 43.3, lng: -0.37, zoom: 10 },
        }),
      );
    });
    expect(mocks.easeTo).toHaveBeenCalled();
    expect(screen.queryByTestId("search-map-viewport")).toBeNull();
  });

  it("un simple appui sans déplacement ne compte pas, même avant un déplacement du code", async () => {
    const { view, onViewportChange } = await showInteractiveMap({ geographicLabel: "Lyon" });
    const canvas = mocks.canvas!;
    fireEvent.pointerDown(canvas);
    fireEvent.pointerUp(canvas);
    fireEvent.wheel(canvas);
    fireEvent.touchStart(canvas);
    act(() => {
      view.rerender(
        mapElement({
          sales: [sale],
          preview: false,
          onSearchViewport: vi.fn(),
          onViewportChange,
          geographicLabel: "Pau",
          locationCenter: { lat: 43.3, lng: -0.37, zoom: 10 },
        }),
      );
    });
    expect(screen.queryByTestId("search-map-viewport")).toBeNull();
  });

  it("le clic sur un regroupement reste un geste : il zoome et propose la recherche", async () => {
    await showInteractiveMap();
    act(() => {
      mocks.handlers.get("click:immojudis-sales-clusters")?.({
        point: { x: 10, y: 20 },
        originalEvent: new MouseEvent("click"),
      });
    });
    expect(mocks.easeTo).toHaveBeenCalledOnce();
    expect(screen.getByTestId("search-map-viewport")).toBeTruthy();
  });

  it("« Centrer sur les ventes » : la métropole d'abord, sinon l'outre-mer, sinon la France", async () => {
    const saleAt = (id: string, latitude: number, longitude: number) =>
      ({ ...sale, id, latitude, longitude }) as AuctionSale;
    const saintDenis = saleAt("saint-denis", -20.88, 55.45);
    const saintPierre = saleAt("saint-pierre", -21.34, 55.48);
    const frameSales = async (sales: AuctionSale[]) => {
      cleanup();
      await showInteractiveMap({ sales });
      fireEvent.click(screen.getByRole("button", { name: "Centrer sur les ventes" }));
    };

    await frameSales([saintDenis, saintPierre]);
    expect(mocks.fitBounds.mock.calls.map(([bounds]) => bounds)).toEqual([
      {
        points: [
          [55.45, -20.88],
          [55.48, -21.34],
        ],
      },
    ]);

    await frameSales([saintDenis, sale]);
    expect(mocks.easeTo).toHaveBeenCalledWith(expect.objectContaining({ center: [-0.58, 44.84] }));
    expect(mocks.fitBounds).not.toHaveBeenCalled();

    await frameSales([saleAt("alger", 36.75, 3.06)]);
    expect(mocks.fitBounds.mock.calls.map(([bounds]) => bounds)).toEqual([
      [
        [-5.6, 41],
        [9.7, 51.5],
      ],
    ]);
  });

  it("chaque bouton qui déplace la carte compte comme un geste et propose la recherche", async () => {
    for (const label of ["Zoomer", "Dézoomer", "Centrer sur les ventes", "France entière"]) {
      await showInteractiveMap();
      fireEvent.click(screen.getByRole("button", { name: label }));
      expect(screen.queryByTestId("search-map-viewport"), label).toBeTruthy();
      cleanup();
    }
  });

  it("le recadrage sur un nouveau contour n'est animé qu'après un geste, pas après un choix de vente", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const label = new URL(url, "http://localhost").searchParams.get("label");
        const boundary = {
          type: "FeatureCollection",
          features: [],
          label,
          level: "commune",
          bbox: [-0.7, 44.8, -0.5, 44.95],
          sourceUrl: "https://example.test/contours",
        };
        return new Response(JSON.stringify({ boundary }), { status: 200 });
      }),
    );
    const props = { sales: [sale], preview: false };
    const { view } = await showInteractiveMap({ geographicLabel: "Lyon" });
    const fitOnNewLabel = async (geographicLabel: string) => {
      mocks.fitBounds.mockClear();
      act(() => view.rerender(mapElement({ ...props, geographicLabel, selectedSaleId: sale.id })));
      await act(async () => {
        for (let tick = 0; tick < 10; tick += 1) await Promise.resolve();
      });
      return mocks.fitBounds.mock.calls.at(-1)?.[1];
    };

    act(() =>
      view.rerender(mapElement({ ...props, geographicLabel: "Lyon", selectedSaleId: sale.id })),
    );
    expect(await fitOnNewLabel("Pau")).toMatchObject({ duration: 0 });

    fireEvent.click(screen.getByRole("button", { name: "Zoomer" }));
    expect(await fitOnNewLabel("Bordeaux")).toMatchObject({ duration: 420 });
  });

  it("tourner le téléphone ou redimensionner la fenêtre ne compte pas comme un geste", async () => {
    const { onViewportChange } = await showInteractiveMap();
    expect(mocks.mapOptions[0].trackResize).toBe(false);
    act(() => {
      for (const type of ["resize", "orientationchange", "fullscreenchange"]) {
        window.dispatchEvent(new Event(type));
      }
    });
    expect(screen.queryByTestId("search-map-viewport")).toBeNull();
    expect(onViewportChange).not.toHaveBeenCalled();
  });

  it("désactive le zoom par cadre (Maj + glisser), qui n'a pas d'événement d'origine", async () => {
    await showInteractiveMap();
    expect(mocks.mapOptions[0].boxZoom).toBe(false);
  });

  it("ferme la fenêtre quand la vente choisie n'est plus sur la carte", async () => {
    const { select } = await showInteractiveMap();
    select(sale.id);
    expect(mocks.popupOpen).toBe(true);
    select(null);
    expect(mocks.popupOpen).toBe(false);

    select(sale.id);
    expect(mocks.popupOpen).toBe(true);
    select("vente-sans-position");
    expect(mocks.popupOpen).toBe(false);
  });

  it("n'écoute plus zoomend : chaque déplacement n'est émis qu'une fois, sur moveend", async () => {
    const { onViewportChange } = await showInteractiveMap();
    fireGesture(new WheelEvent("wheel"), ["zoomstart", "zoomend"]);
    expect(onViewportChange).toHaveBeenCalledTimes(1);
  });
});

describe("plusieurs ventes à un même point (décision 60)", () => {
  const at = { latitude: 45.764043, longitude: 4.835659 };
  const base = { city: "Lyon", media: [], ...at };
  const stacked = [
    {
      ...base,
      id: "pile-a",
      title: "Titre de la source A",
      property_type: "apartment",
      starting_price_eur: 80_000,
      app_surface_m2: 42,
      sale_date: "2027-01-12",
      investment_score: 85,
      risks: ["Occupation"],
    },
    {
      ...base,
      id: "pile-b",
      property_type: "house",
      starting_price_eur: 150_000,
      app_surface_m2: 95,
      sale_date: "2027-02-03",
    },
    { ...base, id: "pile-c", property_type: "parking", starting_price_eur: 9_000 },
  ] as unknown as AuctionSale[];

  async function showStackMap(props: Partial<MapPanelProps> = {}) {
    const onSelect = vi.fn();
    const onDeselect = vi.fn();
    const base = { sales: stacked, preview: false, showDpeLegend: true, onSelect, onDeselect };
    const view = await showMap({ ...base, ...props });
    act(() => mocks.handlers.get("load")?.());
    mocks.setHtml.mockClear();
    mocks.setLngLat.mockClear();
    const rerender = (next: Partial<MapPanelProps>) =>
      act(() => view.rerender(mapElement({ ...base, ...props, ...next })));
    return { view, onSelect, onDeselect, rerender };
  }

  // La cible de clic ne dessine que la vente de rang 0 de chaque pile : c'est elle que Mapbox rend.
  function clickPoint(...saleIds: string[]) {
    act(() => {
      mocks.handlers.get("click:immojudis-sales-hit")?.({
        features: saleIds.map((saleId) => ({ properties: { saleId } })),
        preventDefault: vi.fn(),
      });
    });
  }

  const stackList = () => screen.queryByRole("list", { name: /^\d+ ventes / });
  const rowLinks = () => within(stackList()!).getAllByRole("link") as HTMLAnchorElement[];
  const linkedSaleIds = () => rowLinks().map((link) => new URL(link.href).pathname.split("/")[2]);

  it("ouvre la liste des ventes du point : titre, une ligne et un vrai lien par vente", async () => {
    window.history.pushState({}, "", "/sales?city=Lyon");
    const { onSelect, onDeselect } = await showStackMap();
    clickPoint("pile-a");

    const list = stackList()!;
    expect(list.tagName).toBe("UL");
    expect(screen.getByText("3 ventes à cet endroit")).toBeTruthy();
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    expect(linkedSaleIds()).toEqual(["pile-a", "pile-b", "pile-c"]);
    for (const link of rowLinks()) {
      expect(new URL(link.href).searchParams.get("from")).toBe("/sales?city=Lyon&map=true");
    }
    const [first, second, third] = rowLinks().map((link) => link.textContent);
    expect(first).toMatch(/80\s000\s€/);
    expect(first).toContain("Appartement · 42\u00a0m² · 12 janvier 2027");
    expect(second).toContain("Maison · 95\u00a0m² · 3 février 2027");
    expect(third).toContain("Garage / Parking");
    // Nom accessible : le prix et les faits ne sont pas collés.
    expect(first).toMatch(/€, Appartement/);
    expect(screen.queryByText(/Positions approximatives/)).toBeNull();
    // Focus sur la première ligne ; pas de fiche dans la bulle, pas de sélection.
    expect(document.activeElement).toBe(rowLinks()[0]);
    expect(mocks.setHtml).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
    expect(onDeselect).toHaveBeenCalledOnce();
    expect(mocks.setLngLat).toHaveBeenCalledWith([at.longitude, at.latitude]);
    window.history.pushState({}, "", "/");
  });

  it("une seule vente sous le pointeur, même rendue deux fois : sa bulle, comme avant", async () => {
    const alone = { ...stacked[1], latitude: 45.75, longitude: 4.85 } as AuctionSale;
    const { onSelect, onDeselect } = await showStackMap({ sales: [stacked[0], alone] });
    clickPoint("pile-b", "pile-b");
    expect(stackList()).toBeNull();
    expect(onSelect).toHaveBeenCalledWith("pile-b");
    expect(onDeselect).not.toHaveBeenCalled();
    expect(mocks.setHtml.mock.calls.at(-1)?.[0]).toContain("Voir la fiche");
  });

  it("des disques voisins qui se chevauchent ouvrent la liste « autour de ce point »", async () => {
    const neighbour = { ...stacked[1], latitude: 45.7641, longitude: 4.8357 } as AuctionSale;
    await showStackMap({ sales: [stacked[0], neighbour] });
    clickPoint("pile-a", "pile-b");
    expect(screen.getByText("2 ventes autour de ce point")).toBeTruthy();
    expect(linkedSaleIds()).toEqual(["pile-a", "pile-b"]);
    cleanup();

    // Deux centres de commune touchés : ce n'est pas « le » centre de la commune.
    const centres = [stacked[0], neighbour].map((sale) => ({
      ...sale,
      location_precision: "municipality",
    }));
    await showStackMap({ sales: centres });
    clickPoint("pile-a", "pile-b");
    expect(screen.getByText("2 ventes autour de ce point")).toBeTruthy();
  });

  it("dit « au centre de la commune » quand c'est le cas de toutes, jamais dans l'aperçu", async () => {
    const centre = stacked.map((sale) => ({ ...sale, location_precision: "municipality" }));
    await showStackMap({ sales: centre });
    clickPoint("pile-a");
    expect(screen.getByText("3 ventes au centre de la commune")).toBeTruthy();
    cleanup();

    const mixed = centre.map((sale, index) =>
      index === 2 ? { ...sale, location_precision: "address" } : sale,
    );
    await showStackMap({ sales: mixed });
    clickPoint("pile-a");
    expect(screen.getByText("3 ventes à cet endroit")).toBeTruthy();
    cleanup();

    await showStackMap({ sales: centre, preview: true, showDpeLegend: false });
    clickPoint("pile-a");
    expect(screen.getByText("3 ventes dans ce secteur")).toBeTruthy();
  });

  it("aperçu sans compte : « dans ce secteur », positions approximatives, légende du secteur", async () => {
    await showStackMap({ preview: true, showDpeLegend: false });
    clickPoint("pile-a");
    expect(screen.getByText("3 ventes dans ce secteur")).toBeTruthy();
    expect(
      screen.getByText("Positions approximatives · fiches complètes avec un compte gratuit"),
    ).toBeTruthy();
    const legend = screen.getByRole("list", { name: "Légende de la carte" });
    expect(legend.textContent).toContain("Plusieurs ventes dans un même secteur");
    expect(legend.textContent).not.toContain("au même endroit");
  });

  it("signale une pépite dans sa ligne, et sa mention d'inondation, comme la bulle d'une vente", async () => {
    await showStackMap({
      pepiteSaleIds: new Set(["pile-b"]),
      pepiteExposedSaleIds: new Set(["pile-b"]),
    });
    clickPoint("pile-b");
    // La pépite est la vente dessinée de la pile (rang 0) : elle ouvre la liste.
    expect(linkedSaleIds()).toEqual(["pile-b", "pile-a", "pile-c"]);
    const [pepite, other] = rowLinks().map((link) => link.textContent ?? "");
    expect(pepite).toContain("Pépite · Maison · 95\u00a0m²");
    expect(pepite).toContain("plan de prévention des risques d’inondation");
    expect(other).not.toMatch(/Pépite|inondation/);
  });

  it("aperçu sans compte : les lignes ne montrent que ce que montre déjà la bulle d'aperçu", async () => {
    await showStackMap({ preview: true, showDpeLegend: false });
    clickPoint("pile-a");
    const text = stackList()!.textContent ?? "";
    expect(text).toMatch(/80\s000\s€/);
    expect(text).not.toContain("Titre de la source A");
    expect(text).not.toMatch(/Indice|Risques|85|Occupation|DPE/);
    expect(text).not.toMatch(/même adresse|conseil|recommand|garanti|décote|bonne affaire/i);
  });

  it("laisse hors de la liste une vente dont la commune est bloquée, masque un prix bloqué", async () => {
    const blocked = (saleId: string, fieldKey: string) => ({
      auction_sale_id: saleId,
      field_key: fieldKey,
      review_state: "unresolved",
      citation_status: "not_required",
      is_publishable: false,
      source_name: "AGRASC",
      source_url: "https://example.test/source/1",
    });
    await showStackMap({
      aiReviewStatus: "ready",
      aiReviewBySaleId: {
        "pile-a": [blocked("pile-a", "sale.starting_price_eur")],
        "pile-b": [blocked("pile-b", "property.city")],
      } as unknown as MapPanelProps["aiReviewBySaleId"],
    });
    clickPoint("pile-a", "pile-b", "pile-c");
    expect(screen.getByText("2 ventes à cet endroit")).toBeTruthy();
    expect(linkedSaleIds()).toEqual(["pile-a", "pile-c"]);
    expect(rowLinks()[0].textContent).toContain("Prix non communiqué");
    expect(stackList()!.textContent).not.toMatch(/80\s000/);
  });

  it("prend les lignes de carte, jamais la fiche détaillée de la vente sélectionnée", async () => {
    const detail = { ...stacked[0], starting_price_eur: 99_999, property_type: "house" };
    await showStackMap({
      selectedSaleId: "pile-a",
      selectedSaleDetail: detail as AuctionSale,
    });
    mocks.setLngLat.mockClear();
    clickPoint("pile-a");
    expect(rowLinks()[0].textContent).toMatch(/80\s000\s€/);
    expect(stackList()!.textContent).not.toMatch(/99\s999/);
    expect(mocks.setLngLat).toHaveBeenCalledWith([at.longitude, at.latitude]);
  });

  it("Échap dans la liste la referme et rend le focus à la carte ; ailleurs, rien", async () => {
    await showStackMap();
    clickPoint("pile-a");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(stackList()).not.toBeNull();
    fireEvent.keyDown(rowLinks()[1], { key: "Escape" });
    expect(stackList()).toBeNull();
    expect(mocks.popupOpen).toBe(false);
    expect(document.activeElement).toBe(mocks.canvas);
  });

  it("un regroupement dont toutes les ventes sont au même point ouvre la liste sans zoomer", async () => {
    await showStackMap();
    mocks.clusterFeature = {
      geometry: { type: "Point", coordinates: [at.longitude, at.latitude] },
      properties: { cluster_id: 4, point_count: 3, stackMax: 3 },
    };
    mocks.clusterLeaves = [{ properties: { saleId: "pile-b" } }];
    mocks.easeTo.mockClear();
    act(() => {
      mocks.handlers.get("click:immojudis-sales-clusters")?.({
        point: { x: 10, y: 20 },
        originalEvent: new MouseEvent("click"),
      });
    });
    expect(linkedSaleIds()).toEqual(["pile-a", "pile-b", "pile-c"]);
    expect(mocks.easeTo).not.toHaveBeenCalled();
  });

  it("reste ouverte quand on lui repasse les mêmes ventes (nouveau tableau, nouvelles lignes)", async () => {
    const { view } = await showStackMap({ preview: true, showDpeLegend: false });
    clickPoint("pile-a");
    const rerender = (sales: AuctionSale[]) =>
      act(() =>
        view.rerender(
          mapElement({ sales, preview: true, showDpeLegend: false, hoveredSaleId: null }),
        ),
      );
    rerender([...stacked]);
    rerender(stacked.map((sale) => ({ ...sale })));
    expect(stackList()).not.toBeNull();
    expect(linkedSaleIds()).toEqual(["pile-a", "pile-b", "pile-c"]);
  });

  it("se redessine quand un prix est masqué après coup, et se ferme s'il ne reste qu'une vente", async () => {
    const { rerender } = await showStackMap();
    clickPoint("pile-a");
    rowLinks()[1].focus();
    rerender({
      aiReviewStatus: "ready",
      aiReviewBySaleId: {
        "pile-a": [
          {
            auction_sale_id: "pile-a",
            field_key: "sale.starting_price_eur",
            review_state: "unresolved",
            citation_status: "not_required",
            is_publishable: false,
            source_name: "AGRASC",
            source_url: "https://example.test/source/1",
          },
        ],
      } as unknown as MapPanelProps["aiReviewBySaleId"],
    });
    expect(rowLinks()[0].textContent).toContain("Prix non communiqué");
    // Redessinée sans perdre la ligne qui avait le focus.
    expect(document.activeElement).toBe(rowLinks()[1]);

    rerender({ sales: stacked.slice(0, 2) });
    expect(screen.getByText("2 ventes à cet endroit")).toBeTruthy();
    rerender({ sales: stacked.slice(0, 1) });
    expect(stackList()).toBeNull();
    expect(mocks.popupOpen).toBe(false);
  });

  it("après la liste, choisir dans les résultats une vente de la pile ouvre sa bulle", async () => {
    const { rerender, onDeselect } = await showStackMap({ selectedSaleId: "pile-a" });
    clickPoint("pile-a");
    expect(onDeselect).toHaveBeenCalledOnce();
    rerender({ selectedSaleId: null });
    expect(stackList()).not.toBeNull();
    rerender({ selectedSaleId: "pile-a" });
    expect(stackList()).toBeNull();
    expect(mocks.setHtml.mock.calls.at(-1)?.[0]).toContain("Voir la fiche");
  });

  it("ajoute à la légende « Plusieurs ventes au même endroit » quand un point en cache plusieurs", async () => {
    await showStackMap();
    const legend = screen.getByRole("list", { name: "Légende de la carte" });
    expect([...legend.querySelectorAll("li")].map((item) => item.textContent)).toContain(
      "Plusieurs ventes au même endroit",
    );
  });
});

describe("la croix de la fenêtre reste atteignable sur téléphone", () => {
  const css = readFileSync(join(process.cwd(), "src/styles.css"), "utf8");

  /** Déclarations de la règle de `src/styles.css` dont le sélecteur est exactement `selector`. */
  function rule(selector: string): Record<string, string> {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const body = css.match(new RegExp(`^${escaped} \\{([^}]*)\\}`, "m"))?.[1];
    if (body == null) throw new Error(`Règle ${selector} introuvable`);
    return Object.fromEntries(
      body
        .split(";")
        .map((declaration) => declaration.split(":").map((part) => part.trim()))
        .filter(([name, value]) => name && value),
    );
  }

  /** La couche Tailwind (`z-30`…) d'une liste de classes, 0 sans couche. */
  function layer(classes: string): number {
    return Number(classes.match(/(?:^|\s)z-(\d+)(?:\s|$)/)?.[1] ?? 0);
  }

  /** Une longueur en px : `1rem`, `calc(-1 * 1rem)`, avec les variables lues dans `scope`. */
  function px(value: string, scope: Record<string, string> = {}): number {
    const resolved = value.replace(/var\((--[\w-]+)\)/g, (_match, name: string) => scope[name]);
    const product = resolved.match(/^calc\((-?[\d.]+) \* (-?[\d.]+)rem\)$/);
    if (product) return Number(product[1]) * Number(product[2]) * 16;
    const length = resolved.match(/^(-?[\d.]+)rem$/);
    if (!length) throw new Error(`Longueur non lue : ${value}`);
    return Number(length[1]) * 16;
  }

  it("la fenêtre ouverte passe au-dessus de chaque bouton flottant de la carte", async () => {
    const sale = {
      id: "au-bord",
      city: "Lyon",
      property_type: "apartment",
      latitude: 45.76,
      longitude: 4.83,
      media: [],
    } as unknown as AuctionSale;
    const props = { sales: [sale], preview: false, onSearchViewport: vi.fn() };
    const { rerender } = await showMap(props);
    act(() => mocks.handlers.get("load")?.());
    rerender(mapElement({ ...props, selectedSaleId: sale.id }));
    expect(mocks.addTo).toHaveBeenCalledTimes(1);
    const popupClasses = String(mocks.popupOptions.at(-1)?.className);
    expect(popupClasses.split(" ")).toContain("immo-mapbox-popup");

    const map = screen.getByRole("region", { name: "Carte des ventes" });
    const floating = [...map.parentElement!.children].filter((child) => child !== map);
    // Commandes de zoom, « Centrer sur les ventes » / « Voir la France », coin haut gauche, légende.
    expect(floating.length).toBeGreaterThanOrEqual(4);
    const popupLayer = layer(popupClasses);
    for (const element of floating) expect(popupLayer).toBeGreaterThan(layer(element.className));
  });

  it("la croix garde une cible de 44 px que le bord de la fenêtre ne coupe pas", () => {
    const popup = rule(".immo-mapbox-popup");
    const content = rule(".immo-mapbox-popup .mapboxgl-popup-content");
    const button = rule(".immo-mapbox-popup .mapboxgl-popup-close-button");
    const target = rule(".immo-mapbox-popup .mapboxgl-popup-close-button::after");
    // La fenêtre coupe ce qui dépasse : la cible doit tenir dedans, depuis le coin haut droit.
    expect(content.overflow).toBe("hidden");
    expect(target.position).toBe("absolute");
    expect(px(target.width, popup)).toBeGreaterThanOrEqual(44);
    expect(px(target.height, popup)).toBeGreaterThanOrEqual(44);
    for (const side of ["top", "right"] as const) {
      expect(px(button[side], popup) + px(target[side], popup)).toBeGreaterThanOrEqual(0);
    }
  });
});
