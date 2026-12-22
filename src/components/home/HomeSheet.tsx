import Image from "next/image";
import type { Ref } from "react";
import { homePaintingUrl, type HomePaintingName } from "./home-paintings";
import scenes from "./HomeScenes.module.css";
import { approach } from "./scene-motion";

/**
 * Les peintures qui bougent image par image : une planche où les vues sont rangées en lignes, dont le
 * cadre n'en montre qu'une.
 */
export const HOME_SHEETS = {
  /** La balance : son plateau penche d'un côté, puis de l'autre. */
  balance: { columns: 5, views: 20, width: 2960, height: 2696 },
  /** La salle d'audience lève les yeux. */
  audience: { columns: 3, views: 9, width: 2400, height: 2400 },
  /** La main avance la clé. */
  cle: { columns: 4, views: 14, width: 3520, height: 2568 },
} as const satisfies Partial<
  Record<HomePaintingName, { columns: number; views: number; width: number; height: number }>
>;

export type HomeSheetName = keyof typeof HOME_SHEETS;

function viewTransform(name: HomeSheetName, view: number): string {
  const { columns, views } = HOME_SHEETS[name];
  const shown = Math.min(views - 1, Math.max(0, Math.round(view)));
  const rows = Math.ceil(views / columns);
  return `translate(${(-(shown % columns) * 100) / columns}%, ${(-Math.floor(shown / columns) * 100) / rows}%)`;
}

/** Fait voir une autre vue de la planche. */
export function showView(sheet: HTMLElement, name: HomeSheetName, view: number): void {
  const transform = viewTransform(name, view);
  if (sheet.style.transform !== transform) sheet.style.transform = transform;
}

/**
 * Fait passer la planche d'une vue à l'autre, en `time` ms environ (0 : d'un coup). La fonction rendue
 * dessine une image vers la vue `target`, et rend `true` tant qu'elle n'y est pas.
 */
export function sheetPlayer(name: HomeSheetName, time: number) {
  let view = 0;
  return (sheet: HTMLElement | null, target: number, elapsed: number): boolean => {
    if (!sheet) return false;
    view = time ? approach(view, target, elapsed, time, 0.02) : target;
    showView(sheet, name, view);
    return view !== target;
  };
}

/** La planche, à poser dans un cadre au format d'une vue. Sans script, elle reste sur `view`. */
export function HomeSheet({
  name,
  view = 0,
  ref,
}: {
  name: HomeSheetName;
  view?: number;
  ref?: Ref<HTMLImageElement>;
}) {
  const { columns, width, height } = HOME_SHEETS[name];
  return (
    <Image
      ref={ref}
      src={homePaintingUrl(name)}
      alt=""
      width={width}
      height={height}
      // Une planche réduite par l'optimiseur montrerait des vues floues : elle est déjà à sa taille.
      unoptimized
      className={scenes.sheet}
      style={{ width: `${columns * 100}%`, transform: viewTransform(name, view) }}
    />
  );
}
