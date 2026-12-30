"use client";

import Link from "next/link";
import { useAuth } from "@/hooks/use-auth";
import { useLaunchOffer } from "@/hooks/use-launch-offer";
import { HOME_TRIAL_NOTE } from "@/lib/launch-offer";
import { loginPathWithRedirect } from "@/lib/navigation";
import { trackProductEvent } from "@/lib/product-events";
import styles from "./HomePage.module.css";

/** Vers le catalogue, sans compte. */
export function HomeBrowseLink({ className, children }: { className: string; children: string }) {
  return (
    <Link
      href="/sales"
      prefetch={false}
      className={className}
      onClick={() => trackProductEvent("home_cta_clicked", { target: "browse" })}
    >
      {children}
    </Link>
  );
}

/** Vers l'inscription ; rien pour un compte connecté. Le rendu serveur est celui du visiteur. */
export function HomeSignupLink({ className, children }: { className: string; children: string }) {
  const { user } = useAuth();
  if (user) return null;
  return (
    <Link
      href={loginPathWithRedirect(undefined)}
      prefetch={false}
      className={className}
      onClick={() => trackProductEvent("home_cta_clicked", { target: "signup" })}
    >
      {children}
    </Link>
  );
}

/**
 * Les deux actions du premier écran : le catalogue d'abord, l'inscription à côté. L'essai, quand il
 * est ouvert, est annoncé dessous ; ses règles complètes sont dans la carte Analyse des offres.
 */
export function HomeHeroActions() {
  const { user } = useAuth();
  const trialOpen = useLaunchOffer().active;
  return (
    <>
      <div className={styles.actions}>
        <HomeBrowseLink className={styles.button}>Explorer les ventes</HomeBrowseLink>
        <HomeSignupLink className={styles.buttonOutline}>Créer mon compte</HomeSignupLink>
      </div>
      {trialOpen && !user ? <p className={styles.note}>{HOME_TRIAL_NOTE}</p> : null}
    </>
  );
}
