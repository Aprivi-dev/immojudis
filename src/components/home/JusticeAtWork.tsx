"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import { usePrefersReducedMotion } from "@/hooks/use-media-query";
import { homePaintingUrl } from "./home-paintings";
import scenes from "./HomeScenes.module.css";

/**
 * La Justice tape sur son clavier et cligne des yeux : deux petites images animées posées sur la
 * peinture fixe. Chargées une fois la page prête, et jamais quand le visiteur réduit les animations.
 */
export function JusticeAtWork() {
  const reducedMotion = usePrefersReducedMotion();
  const [pageLoaded, setPageLoaded] = useState(false);
  useEffect(() => {
    const onLoad = () => setPageLoaded(true);
    if (document.readyState === "complete") onLoad();
    else window.addEventListener("load", onLoad);
    return () => window.removeEventListener("load", onLoad);
  }, []);
  if (!pageLoaded || reducedMotion) return null;
  return (
    <>
      <span className={scenes.hands}>
        <Image src={homePaintingUrl("justice-mains")} alt="" fill unoptimized />
      </span>
      <span className={scenes.eyes}>
        <Image src={homePaintingUrl("justice-yeux")} alt="" fill unoptimized />
      </span>
    </>
  );
}
