import { describe, expect, it } from "vitest";
import { PREPARATION_PATH } from "./auction-preparation";
import {
  currentItem,
  navigationAudience,
  personalTab,
  type NavigationAudience,
} from "./navigation";
import { siteTabs } from "./site-tabs";

describe("siteTabs (barre d'onglets mobile)", () => {
  const labels = (audience: NavigationAudience) => siteTabs(audience).map((tab) => tab.label);

  it("donne quatre onglets selon le compte", () => {
    expect(labels("visitor")).toEqual(["Chercher", "Préparer", "Offres", "Connexion"]);
    expect(labels("investor")).toEqual(["Chercher", "Mes ventes", "Préparer", "Compte"]);
    expect(labels("professional")).toEqual(["Chercher", "Mes publications", "Annuaire", "Compte"]);
  });

  it("mène « Mes ventes » aux favoris, en attendant l'espace dédié, et « Préparer » à sa page", () => {
    const tabs = siteTabs("investor");
    expect(tabs.find((tab) => tab.label === "Mes ventes")?.href).toBe("/favoris");
    expect(tabs.find((tab) => tab.label === "Préparer")?.href).toBe(PREPARATION_PATH);
    expect(siteTabs("visitor").find((tab) => tab.label === "Connexion")?.href).toBe("/login");
  });

  it("marque un seul onglet, le plus précis, sur chaque page", () => {
    const current = (audience: NavigationAudience, pathname: string) =>
      currentItem(pathname, siteTabs(audience), (tab) => tab.paths)?.label;
    expect(current("investor", "/compte/ventes-debloquees")).toBe("Mes ventes");
    expect(current("investor", "/compte")).toBe("Compte");
    expect(current("investor", "/alertes/creer")).toBe("Mes ventes");
    expect(current("investor", "/tribunaux/tj-lyon")).toBe("Chercher");
    expect(current("investor", "/ressources/lire-le-cahier")).toBe("Préparer");
    expect(current("visitor", "/observatoire-encheres-immobilieres")).toBeUndefined();
    expect(current("professional", "/avocats")).toBe("Annuaire");
    expect(current("professional", "/espace-pro")).toBe("Mes publications");
  });

  it("reconnaît le compte professionnel ; un visiteur n'a pas de raccourci personnel", () => {
    expect(navigationAudience(false, "b2b")).toBe("visitor");
    expect(navigationAudience(true, "b2c")).toBe("investor");
    expect(navigationAudience(true, "b2b")).toBe("professional");
    expect(personalTab("professional").href).toBe("/espace-pro");
  });
});
