"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import ArrowRight from "lucide-react/dist/esm/icons/arrow-right.js";
import BriefcaseBusiness from "lucide-react/dist/esm/icons/briefcase-business.js";
import Building2 from "lucide-react/dist/esm/icons/building-2.js";
import Eye from "lucide-react/dist/esm/icons/eye.js";
import EyeOff from "lucide-react/dist/esm/icons/eye-off.js";
import FileCheck2 from "lucide-react/dist/esm/icons/file-check-2.js";
import FileSearch from "lucide-react/dist/esm/icons/file-search.js";
import FileText from "lucide-react/dist/esm/icons/file-text.js";
import LockKeyhole from "lucide-react/dist/esm/icons/lock-keyhole.js";
import Mail from "lucide-react/dist/esm/icons/mail.js";
import Scale from "lucide-react/dist/esm/icons/scale.js";
import ShieldCheck from "lucide-react/dist/esm/icons/shield-check.js";
import { Badge, buttonClasses, Card, Notice, PageTitle } from "@/components/ui/primitives";
import { AuthConnectionBanner } from "@/components/AuthConnectionBanner";
import { ByEmail } from "@/components/WithdrawalByEmail";
import { toast } from "@/lib/toast";
import { LAWYER_CONTACT_HREF, SPONSORED_LABEL } from "@/lib/lawyer-placement-label";
import { useAuth } from "@/hooks/use-auth";
import { useAnalysisCheckoutOpen } from "@/hooks/use-analysis-checkout-open";
import { useLaunchOffer } from "@/hooks/use-launch-offer";
import { useResendCooldown } from "@/hooks/use-resend-cooldown";
import { isSupabaseConfigured, supabase } from "@/integrations/supabase/client";
import { hasStoredSession } from "@/integrations/supabase/lazy";
import {
  getAccountType,
  isAdminAccount,
  PROFESSIONAL_ROLE_OPTIONS,
  type AccountType,
  type ProfessionalRole,
} from "@/lib/account";
import {
  loginPageMode,
  loginPathWithRedirect,
  loginReason,
  searchParamsToRecord,
  type LoginPageMode,
  type LoginReason,
} from "@/lib/navigation";
import { LEGAL_DOCUMENTS, publicLegalPublisher } from "@/lib/legal-documents";
import { ANALYSIS_TRIAL_DAYS, resolveAnalysisOfferLabel } from "@/lib/analysis-offer";
import { analysisSubscriptionTerms } from "@/lib/analysis-subscription-terms";
import {
  LAUNCH_OFFER_DURATION_TEXT,
  LAUNCH_OFFER_SIGNUP_LINE,
  LAUNCH_OFFER_VISITOR_TEXT,
} from "@/lib/launch-offer";
import { postAuthDestination } from "@/lib/onboarding";
import { sameSitePath } from "@/lib/same-site-path";
import { forgetSaleForSignup, rememberedSaleForSignup } from "@/lib/signup-return-sale";
import { PLAN_LIMITS } from "@/lib/plan-limits";
import { FREE_UNLOCK_TEXT, UNLOCK_HIGHLIGHTS_INLINE_TEXT } from "@/lib/sale-unlocks";
import { trackProductEvent } from "@/lib/product-events";
import { nonBreakingUnits } from "@/lib/non-breaking-units";
import {
  SIGNUP_NAME_MAX_LENGTH,
  signupRefusalMessage,
  validateSignupName,
} from "@/lib/signup-name";
import { ACCOUNT_EXISTS_MESSAGE, userMessage } from "@/lib/user-messages";

type LoginSearch = {
  redirect?: string;
  mode?: Exclude<LoginPageMode, "login">;
  reason?: LoginReason;
};

/** Keeps only a same-site `redirect` and a known `mode` from the query string. */
function parseLoginSearch(search: Record<string, unknown>): LoginSearch {
  const redirect = safeRedirect(search.redirect);
  const mode = loginPageMode(search.mode);
  const reason = loginReason(search.reason);
  return {
    ...(redirect ? { redirect } : {}),
    ...(mode !== "login" ? { mode } : {}),
    ...(reason ? { reason } : {}),
  };
}

type LoginMode = LoginPageMode;

const PASSWORD_RULE_ID = "login-password-rule";
const FORM_ERROR_ID = "login-form-error";
const FIELD_IDS = {
  first_name: "login-first-name",
  last_name: "login-last-name",
  organization: "login-organization",
  email: "login-email",
  password: "login-password",
} as const;
type InvalidField = keyof typeof FIELD_IDS;

/**
 * Phrase du bandeau : l'action qui a envoyé la personne ici, et ce que le compte gratuit change.
 * Deux états : avec l'essai à l'inscription, le nouveau compte a l'offre Analyse pendant 7 jours
 * (export compris) ; sans lui, l'export reste réservé à l'offre Analyse et le texte ne promet pas plus
 * que le produit. Le texte de connexion ne promet rien : l'essai d'un compte existant peut être fini.
 */
/**
 * `checkoutOpen` : la garde d'ouverture du paiement (`useAnalysisCheckoutOpen`). `null` tant qu'elle
 * n'est pas connue : aucun texte n'affirme alors que l'offre est fermée, ni qu'elle s'achète.
 */
function reasonCopy(
  reason: LoginReason,
  launchOffer: boolean,
  checkoutOpen: boolean | null,
): { signup: ReactNode; login: ReactNode } {
  switch (reason) {
    case "alerte":
      return {
        signup: "Créez votre compte gratuit pour enregistrer cette alerte, sans carte bancaire.",
        login: "Connectez-vous pour enregistrer cette alerte.",
      };
    case "favori":
      return {
        signup: `Créez votre compte gratuit pour garder cette vente en favori (${PLAN_LIMITS.decouverte.favoriteSales} favoris offerts).`,
        login: "Connectez-vous pour garder cette vente en favori.",
      };
    case "export":
      return launchOffer
        ? {
            signup: `Créez votre compte gratuit pour exporter ces résultats : l’export fait partie de l’offre Analyse, offerte pendant ${ANALYSIS_TRIAL_DAYS} jours à l’inscription, sans carte bancaire.`,
            login: "Connectez-vous pour exporter ces résultats.",
          }
        : {
            signup:
              "Créez votre compte gratuit, sans carte bancaire. L’export des résultats est réservé à l’offre Analyse.",
            login: "Connectez-vous. L’export des résultats est réservé à l’offre Analyse.",
          };
    case "offre":
      return launchOffer
        ? {
            signup: `Créez votre compte gratuit : il bénéficie de l’offre Analyse pendant ${ANALYSIS_TRIAL_DAYS} jours, sans carte bancaire.`,
            login: "Connectez-vous pour voir votre offre.",
          }
        : {
            signup:
              checkoutOpen === true
                ? `Créez votre compte gratuit, puis souscrivez à l’offre Analyse depuis la page Offres (${nonBreakingUnits(analysisSubscriptionTerms(resolveAnalysisOfferLabel()))}).`
                : checkoutOpen === false
                  ? "Créez votre compte gratuit. L’offre Analyse n’est pas encore ouverte à la souscription : vous pourrez demander à être prévenu de son ouverture."
                  : "Créez votre compte gratuit, sans carte bancaire, pour découvrir l’offre Analyse.",
            login: "Connectez-vous pour découvrir l'offre Analyse.",
          };
    case "ouverture":
      return {
        signup: "Créez votre compte gratuit pour être prévenu de l’ouverture de l’offre Analyse.",
        login: "Connectez-vous pour être prévenu de l’ouverture de l’offre Analyse.",
      };
    case "mes-favoris":
      return {
        signup: "Créez votre compte gratuit pour garder vos ventes en favori et les retrouver ici.",
        login: "Connectez-vous pour retrouver vos favoris.",
      };
    case "mes-alertes":
      return {
        signup: "Créez votre compte gratuit pour enregistrer vos alertes et les retrouver ici.",
        login: "Connectez-vous pour retrouver vos alertes.",
      };
    case "fiche":
      return {
        signup: launchOffer
          ? `Créez votre compte gratuit pour voir l'adresse, les photos et la fourchette de valeur de cette vente : pendant les ${ANALYSIS_TRIAL_DAYS} jours d’essai, il ouvre aussi votre plafond pour cette vente (enchère ou offre), frais estimés compris, et les analyses de l’offre Analyse (contenu selon la vente).`
          : "Créez votre compte gratuit pour voir l'adresse et les photos de cette vente. Il comprend le déblocage d’une vente, qui ouvre son analyse complète : votre plafond pour cette vente (enchère ou offre), frais estimés compris, l’estimation détaillée et les ventes comparables (contenu selon la vente).",
        login: "Connectez-vous pour consulter cette vente.",
      };
    case "exemple":
      return {
        signup: launchOffer
          ? `Créez votre compte gratuit pour faire ce calcul sur une vente réelle : il bénéficie de l’offre Analyse pendant ${ANALYSIS_TRIAL_DAYS} jours, sans carte bancaire.`
          : "Créez votre compte gratuit, sans carte bancaire, pour faire ce calcul sur une vente réelle.",
        login: "Connectez-vous pour faire ce calcul sur une vente réelle.",
      };
    case "rapport":
      return {
        signup:
          "Créez votre compte gratuit, sans carte bancaire, pour suivre des ventes et être prévenu des nouvelles annonces.",
        login: "Connectez-vous pour suivre des ventes et retrouver vos alertes.",
      };
    case "simulateur":
      return {
        signup: launchOffer
          ? `Créez votre compte gratuit pour appliquer ce calcul de frais à une vente réelle : il bénéficie de l’offre Analyse pendant ${ANALYSIS_TRIAL_DAYS} jours, sans carte bancaire.`
          : "Créez votre compte gratuit, sans carte bancaire, pour appliquer ce calcul de frais à une vente réelle.",
        login: "Connectez-vous pour appliquer ce calcul de frais à une vente réelle.",
      };
    case "renoncer": {
      const copy = (
        <>
          Connectez-vous pour renoncer au contrat : vos contrats s’affichent ensuite, avec vos
          informations déjà remplies. Vous ne pouvez pas vous connecter ? Envoyez votre rétractation{" "}
          <ByEmail email={publicLegalPublisher().contactEmail} />, avant la fin du délai de 14
          jours.
        </>
      );
      return { signup: copy, login: copy };
    }
  }
}

const modeCopy: Record<
  LoginMode,
  {
    eyebrow: string;
    title: string;
    description: string;
    submit: string;
  }
> = {
  login: {
    eyebrow: "Connexion",
    title: "Reprendre votre analyse",
    description: "Retrouvez vos annonces, favoris, alertes et calculs d'enchère plafond.",
    submit: "Se connecter",
  },
  investor: {
    eyebrow: "Compte Découverte",
    title: "Explorer gratuitement",
    // Le titre dit déjà « gratuitement » et la ligne qui suit (téléphone) « sans carte bancaire » : un
    // seul chapô, sans doublon (voir le rendu).
    description: "Compte Découverte : consultez les fiches et préparez votre première recherche.",
    submit: "Créer mon compte gratuit",
  },
  professional: {
    eyebrow: "Compte professionnel",
    title: "Référencer une vente",
    description: "Un espace B2B pour les avocats, notaires, commissaires de justice et tribunaux.",
    submit: "Demander mon accès pro",
  },
};

export function LoginPage() {
  const { user, profile, loading, authError } = useAuth();
  const launchOffer = useLaunchOffer().active;
  const checkoutOpen = useAnalysisCheckoutOpen();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const queryString = searchParams.toString();
  const [rememberedSale] = useState(rememberedSaleForSignup);
  const {
    redirect,
    mode: requestedMode,
    reason,
  } = useMemo(() => {
    const search = searchParamsToRecord(new URLSearchParams(queryString));
    // Sans paramètre `redirect` (« S'inscrire » ou « Connexion » de l'en-tête), la fiche consultée
    // dans l'onglet, validée comme lui : une adresse extérieure est refusée.
    return parseLoginSearch(
      search.redirect == null ? { ...search, redirect: rememberedSale } : search,
    );
  }, [queryString, rememberedSale]);
  const mode: LoginMode = requestedMode ?? "login";
  // Les champs ne sont pas contrôlés par React : un autoremplissage WebKit ne déclenche aucun
  // onChange (une saisie faite avant l'hydratation non plus, si la page est rendue en dynamique ;
  // prérendue en statique, son formulaire n'apparaît qu'avec React). Un champ contrôlé serait vidé
  // par le rendu suivant ou enverrait un état vide. L'envoi lit donc les champs eux-mêmes ; ces
  // états ne servent qu'à les remplir de nouveau quand le formulaire réapparaît (changement de
  // mode, retour depuis le panneau « confirmez votre adresse »). Le mot de passe, lui, n'est pas
  // conservé.
  const emailField = useRef<HTMLInputElement>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  const firstNameField = useRef<HTMLInputElement>(null);
  const lastNameField = useRef<HTMLInputElement>(null);
  const organizationField = useRef<HTMLInputElement>(null);
  const [email, setEmail] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [organizationName, setOrganizationName] = useState("");
  const [professionalRole, setProfessionalRole] = useState<ProfessionalRole>("lawyer");
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  /** Champ que l'erreur du formulaire désigne (prénom, nom, organisation). */
  const [invalidField, setInvalidField] = useState<InvalidField | null>(null);
  /**
   * Titre du panneau affiché (formulaire ou « confirmez votre adresse ») : quand l'un remplace
   * l'autre, le focus y va. Sinon il reste sur un bouton disparu et un lecteur d'écran ne sait pas
   * que la page a changé.
   */
  const panelTitleRef = useRef<HTMLHeadingElement>(null);
  const previousPending = useRef<string | null>(null);
  /** Adresse à laquelle l'email de confirmation vient d'être envoyé (compte sans session). */
  const [pendingEmail, setPendingEmail] = useState<string | null>(null);
  const [resending, setResending] = useState(false);
  const [resendNotice, setResendNotice] = useState<string | null>(null);
  /**
   * Supabase répond sans erreur à une inscription avec une adresse déjà confirmée : il renvoie
   * un utilisateur sans identité (`identities` vide) et n'envoie rien. On le dit à la personne.
   */
  const [accountExists, setAccountExists] = useState(false);
  const { secondsLeft: resendCountdown, ...resendCooldown } = useResendCooldown();
  /** Adresse d'une connexion refusée faute de confirmation (le mot de passe, lui, était le bon). */
  const [unconfirmedEmail, setUnconfirmedEmail] = useState<string | null>(null);

  /**
   * Une session était enregistrée à l'arrivée (retour de l'email de confirmation, par exemple). Lue
   * après le montage : le rendu du serveur ne la connaît pas.
   */
  const [arrivedWithSession, setArrivedWithSession] = useState(false);
  useEffect(() => setArrivedWithSession(hasStoredSession()), []);

  const copy = modeCopy[mode];
  const isSignup = mode !== "login";
  const connecting = Boolean(user) || (arrivedWithSession && loading && !pendingEmail);
  /** Compte non vérifié : pas de formulaire d'inscription à qui a peut-être déjà un compte. */
  const verificationFailed =
    arrivedWithSession && isSignup && !pendingEmail && !loading && Boolean(authError);
  const accountType: AccountType = mode === "professional" ? "b2b" : "b2c";
  const postAuthTarget = useMemo(
    () =>
      postAuthDestination({
        mode,
        redirect,
        professional: isAdminAccount(user, profile) || getAccountType(user, profile) === "b2b",
      }),
    [mode, profile, redirect, user],
  );

  useEffect(() => {
    if (user && !loading) router.push(postAuthTarget);
  }, [loading, postAuthTarget, router, user]);

  /** Switches the form mode and keeps the rest of the query string (the `redirect`). */
  function switchMode(next: LoginMode) {
    const params = new URLSearchParams(queryString);
    if (next === "login") params.delete("mode");
    else params.set("mode", next);
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname);
  }

  /** Where the confirmation link brings the person back to. */
  function signupRedirectTo(): string | undefined {
    const origin = typeof window !== "undefined" ? window.location.origin : undefined;
    const redirectPath = postAuthDestination({
      mode,
      redirect,
      professional: accountType === "b2b",
    });
    return origin ? `${origin}${redirectPath}` : undefined;
  }

  /**
   * Retour d'un compte dont la connexion attend la confirmation : la même arrivée qu'à l'inscription.
   * Son type n'est connu qu'une fois la session ouverte ; `/login` choisit alors la page (première
   * recherche, ou espace pro).
   */
  function unconfirmedRedirectTo(): string {
    return `${window.location.origin}${loginPathWithRedirect(redirect, { mode: "investor" })}`;
  }

  async function resendConfirmation(address: string, emailRedirectTo: string | undefined) {
    if (resending || resendCountdown > 0) return;
    setResending(true);
    setResendNotice(null);
    setFormError(null);
    try {
      const { error } = await supabase.auth.resend({
        type: "signup",
        email: address,
        options: { emailRedirectTo },
      });
      if (error) throw error;
      setResendNotice(`Email renvoyé à ${address}. Pensez à vérifier vos courriers indésirables.`);
    } catch (err: unknown) {
      setFormError(userMessage(err, "Impossible de renvoyer l'email pour le moment. Réessayez."));
    } finally {
      setResending(false);
      resendCooldown.start();
    }
  }

  function changeAddress() {
    setPendingEmail(null);
    setAccountExists(false);
    resendCooldown.clear();
    setResendNotice(null);
    setFormError(null);
  }

  /** Depuis le panneau « compte existant » : retour au formulaire en mode connexion. */
  function goToLogin() {
    changeAddress();
    switchMode("login");
  }

  // Le panneau « confirmez votre adresse » remplace le formulaire (et inversement au retour) : le
  // focus suit le titre du panneau affiché. Pas au premier rendu : la page garde son focus d'arrivée.
  useEffect(() => {
    const was = previousPending.current;
    previousPending.current = pendingEmail;
    if ((was === null) === (pendingEmail === null)) return;
    panelTitleRef.current?.focus();
  }, [pendingEmail]);

  /** L'erreur du formulaire vise ce champ : il est désigné, ou l'erreur est générale (identifiants). */
  function credentialError(field: "email" | "password"): boolean {
    return invalidField === field || (Boolean(formError) && invalidField === null);
  }

  /** Le champ désigné est modifié : son erreur n'a plus lieu d'être affichée. */
  function clearFieldError() {
    setInvalidField(null);
    setFormError(null);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!isSupabaseConfigured) {
      toast.error("Connexion indisponible : Supabase n'est pas configuré sur ce déploiement.");
      return;
    }

    // Une erreur de saisie se dit sur le champ (alerte du formulaire reliée au champ), pas par une
    // notification qui disparaît.
    function rejectField(field: InvalidField, message: string) {
      setInvalidField(field);
      setFormError(message);
      document.getElementById(FIELD_IDS[field])?.focus();
    }

    // Valeurs lues dans les champs (voir la déclaration des refs). Un champ absent de ce mode garde
    // la valeur conservée.
    const typedEmail = emailField.current?.value.trim() ?? "";
    const typedPassword = passwordField.current?.value ?? "";
    const typedFirstName = firstNameField.current?.value ?? firstName;
    const typedLastName = lastNameField.current?.value ?? lastName;
    const typedOrganization = organizationField.current?.value ?? organizationName;
    setEmail(typedEmail);
    setFirstName(typedFirstName);
    setLastName(typedLastName);
    setOrganizationName(typedOrganization);

    const signupName = isSignup ? validateSignupName(typedFirstName, typedLastName) : null;
    if (signupName && !signupName.ok) {
      rejectField(signupName.field, signupName.message);
      return;
    }
    if (mode === "professional" && typedOrganization.trim().length < 2) {
      rejectField("organization", "Renseignez votre cabinet, étude, office ou tribunal.");
      return;
    }
    if (!typedEmail) {
      rejectField("email", "Saisissez votre adresse email.");
      return;
    }
    if (!typedPassword) {
      rejectField("password", "Saisissez votre mot de passe.");
      return;
    }

    setFormError(null);
    setInvalidField(null);
    setUnconfirmedEmail(null);
    setResendNotice(null);
    setBusy(true);
    try {
      if (mode === "login") {
        const { error } = await supabase.auth.signInWithPassword({
          email: typedEmail,
          password: typedPassword,
        });
        if (error) {
          if (isEmailNotConfirmed(error)) setUnconfirmedEmail(typedEmail);
          throw error;
        }
        // La fiche notée a servi (la page la garde pour la redirection) : l'onglet l'oublie.
        forgetSaleForSignup();
        toast.success("Connecté");
        return;
      }

      const { data, error } = await supabase.auth.signUp({
        email: typedEmail,
        password: typedPassword,
        options: {
          emailRedirectTo: signupRedirectTo(),
          data: {
            account_type: accountType,
            full_name: signupName?.ok ? signupName.name.fullName : null,
            first_name: signupName?.ok ? signupName.name.firstName : null,
            last_name: signupName?.ok ? signupName.name.lastName : null,
            organization_name: accountType === "b2b" ? typedOrganization.trim() : null,
            professional_role: accountType === "b2b" ? professionalRole : null,
            onboarding_version:
              accountType === "b2b" ? "2026-06-split-investor-pro" : "2026-08-first-search",
            terms_version: LEGAL_DOCUMENTS.terms.version,
            privacy_version: LEGAL_DOCUMENTS.privacy.version,
            terms_accepted_at: new Date().toISOString(),
          },
        },
      });
      if (error) throw error;
      // La fiche notée est partie dans le lien de confirmation : l'onglet l'oublie.
      forgetSaleForSignup();
      // Formulaire envoyé, pas encore compte confirmé : `signup_confirmed` part à la confirmation
      // (`signup-confirmation.ts`). Une adresse déjà inscrite reçoit la même réponse « réussie » :
      // elle n'est pas comptée.
      const existingAccount = data?.session === null && isExistingAccountResponse(data);
      if (!existingAccount) trackProductEvent("signup_submitted", { entry: reason ?? "direct" });
      // Sans session, le compte attend la confirmation de l'adresse : un toast qui disparaît
      // laisserait la personne devant le même formulaire, on le remplace donc par un panneau.
      if (data?.session === null) {
        setResendNotice(null);
        setAccountExists(existingAccount);
        resendCooldown.start();
        setPendingEmail(typedEmail);
        return;
      }
      toast.success(
        accountType === "b2b"
          ? "Demande pro créée. Vous pouvez poursuivre."
          : "Compte Découverte créé. Vous pouvez poursuivre.",
      );
    } catch (err: unknown) {
      const message =
        (isSignup ? signupRefusalMessage(err) : null) ??
        userMessage(err, "Impossible de continuer. Vérifiez vos informations puis réessayez.");
      // Une seule annonce : l'alerte du formulaire (reliée aux champs), pas l'alerte et un toast.
      setFormError(message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main id="contenu" className="min-h-screen px-4 py-6 text-foreground sm:px-6 sm:py-10">
      <div className="mx-auto grid min-h-[calc(100svh-8rem)] max-w-6xl items-center gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(24rem,29rem)]">
        {mode === "professional" ? (
          // Repasse n° 35 : en mode professionnel, la colonne parle à l'avocat (dépôt, suivi,
          // annuaire), plus de l'achat aux enchères.
          <Card
            as="section"
            data-testid="login-professional-column"
            className="hidden min-h-[38rem] p-8 lg:block"
          >
            <div className="max-w-xl">
              <Badge tone="gold">
                <BriefcaseBusiness className="h-4 w-4" aria-hidden />
                Espace professionnel
              </Badge>
              <p className="mt-6 font-display text-5xl leading-tight text-foreground">
                Déposez et suivez vos ventes.
              </p>
              <p className="mt-5 max-w-md text-sm leading-relaxed text-ink-soft">
                Avocats, notaires, commissaires de justice et tribunaux transmettent une vente avec
                ses pièces : l’équipe Immojudis la vérifie avant toute mise en ligne. Le compte
                professionnel est validé avant le premier dépôt.
              </p>
              <div className="mt-10 grid gap-3">
                <FeatureLine
                  icon={FileText}
                  title="Déposer une vente"
                  text="Informations, pièces privées et demandes de visibilité, transmises pour validation."
                />
                <FeatureLine
                  icon={FileCheck2}
                  title="Suivre vos demandes"
                  text="Statut de validation, retour de l’équipe et lien vers la vente publiée, dans votre espace pro."
                />
                <FeatureLine
                  icon={Scale}
                  title="Présenter votre cabinet"
                  text={`Les avocats peuvent demander une mise en avant dans l’annuaire, signalée « ${SPONSORED_LABEL} ».`}
                >
                  <Link
                    href={LAWYER_CONTACT_HREF}
                    className="mt-1 inline-flex min-h-11 items-center text-sm font-semibold text-gold-text underline underline-offset-4"
                  >
                    Présenter mon cabinet
                  </Link>
                </FeatureLine>
              </div>
            </div>
          </Card>
        ) : (
          <Card as="section" className="hidden min-h-[38rem] p-8 lg:block">
            <div className="max-w-xl">
              <Badge tone="gold">
                <ShieldCheck className="h-4 w-4" aria-hidden />
                Accès Immojudis
              </Badge>
              <p className="mt-6 font-display text-5xl leading-tight text-foreground">
                Préparez votre achat aux enchères.
              </p>
              <p className="mt-5 max-w-md text-sm leading-relaxed text-ink-soft">
                {launchOffer ? (
                  <>
                    Découverte ouvre gratuitement le catalogue. À l’inscription, l’offre Analyse est
                    offerte pendant {ANALYSIS_TRIAL_DAYS} jours : comparables, alertes quotidiennes
                    et exports (contenu selon la vente).
                  </>
                ) : (
                  <>
                    Découverte ouvre gratuitement le catalogue, avec le déblocage d’une vente (
                    {UNLOCK_HIGHLIGHTS_INLINE_TEXT}). Analyse ouvre toutes les ventes, avec les
                    comparables, les alertes quotidiennes et les exports
                    {checkoutOpen === true
                      ? ` (${nonBreakingUnits(analysisSubscriptionTerms(resolveAnalysisOfferLabel()))}).`
                      : checkoutOpen === false
                        ? ` (tarif prévu : ${nonBreakingUnits(resolveAnalysisOfferLabel())}, pas encore souscriptible).`
                        : "."}
                  </>
                )}{" "}
                Les professionnels déposent et suivent leurs annonces dans leur espace.
              </p>
              {launchOffer ? (
                <p
                  data-testid="login-launch-offer-column"
                  className="mt-5 max-w-md rounded-lg border border-gold/25 bg-gold/10 px-4 py-3 text-sm font-medium leading-relaxed text-foreground"
                >
                  {LAUNCH_OFFER_VISITOR_TEXT}
                </p>
              ) : null}

              <div className="mt-10 grid gap-3">
                <FeatureLine
                  icon={FileSearch}
                  title="Découverte"
                  text="Explorer les annonces et les aperçus gratuitement."
                />
                <FeatureLine
                  icon={BriefcaseBusiness}
                  title="Professionnel"
                  text="Référencer une vente et structurer le dossier."
                />
              </div>
            </div>
          </Card>
        )}

        <Card as="section" className="p-5 sm:p-8">
          {connecting ? (
            <PageTitle role="status" className="text-foreground">
              Connexion en cours…
            </PageTitle>
          ) : verificationFailed ? (
            <>
              <PageTitle className="text-foreground">Connexion à vérifier</PageTitle>
              <AuthConnectionBanner
                className="mt-4"
                onReconnect={() => {
                  setArrivedWithSession(false);
                  switchMode("login");
                }}
              />
            </>
          ) : pendingEmail ? (
            <div>
              <div className="flex items-center gap-3 text-xs font-semibold text-gold-text">
                <Mail className="h-4 w-4" />
                {accountExists ? "Adresse déjà inscrite" : "Compte créé"}
              </div>
              <PageTitle
                ref={panelTitleRef}
                tabIndex={-1}
                className="mt-4 text-foreground outline-none"
              >
                {accountExists ? "Un compte existe déjà" : "Confirmez votre adresse email"}
              </PageTitle>
              <div
                role="status"
                className="mt-4 rounded-lg border border-gold/25 bg-gold/10 px-4 py-3 text-sm leading-relaxed text-foreground"
              >
                {accountExists ? (
                  <p>
                    {ACCOUNT_EXISTS_MESSAGE} Aucun email de confirmation n'a été envoyé à{" "}
                    <strong>{pendingEmail}</strong>.
                  </p>
                ) : (
                  <p>
                    Un email de confirmation a été envoyé à <strong>{pendingEmail}</strong>, cliquez
                    sur le lien pour continuer.
                  </p>
                )}
                {resendNotice ? <p className="mt-2 text-muted-foreground">{resendNotice}</p> : null}
              </div>
              <p
                data-testid="signup-help"
                className="mt-3 text-sm leading-relaxed text-muted-foreground"
              >
                Vous ne recevez rien ? Vérifiez vos courriers indésirables. Si vous avez déjà un
                compte avec cette adresse,{" "}
                <button type="button" onClick={goToLogin} className="text-foreground underline">
                  connectez-vous
                </button>{" "}
                ou{" "}
                <Link href="/mot-de-passe-oublie" className="text-foreground underline">
                  réinitialisez votre mot de passe
                </Link>
                .
              </p>
              {formError ? (
                <Notice tone="danger" role="alert" className="mt-3">
                  {formError}
                </Notice>
              ) : null}
              <div className="mt-5 flex flex-wrap gap-3">
                {accountExists ? null : (
                  <button
                    type="button"
                    onClick={() => void resendConfirmation(pendingEmail, signupRedirectTo())}
                    disabled={resending || resendCountdown > 0}
                    className={buttonClasses({ variant: "primary" })}
                  >
                    {resending
                      ? "Envoi..."
                      : resendCountdown > 0
                        ? `Renvoyer l'email (${resendCountdown} s)`
                        : "Renvoyer l'email"}
                  </button>
                )}
                <button
                  type="button"
                  onClick={changeAddress}
                  className={buttonClasses({ variant: "secondary" })}
                >
                  Changer d'adresse
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-[1fr_1fr_1.3fr] gap-1 rounded-lg border border-line bg-surface-tint p-1">
                <ModeButton active={mode === "login"} onClick={() => switchMode("login")}>
                  Se connecter
                </ModeButton>
                <ModeButton active={mode === "investor"} onClick={() => switchMode("investor")}>
                  Créer un compte
                </ModeButton>
                <ModeButton
                  active={mode === "professional"}
                  onClick={() => switchMode("professional")}
                  noWrap
                >
                  Professionnel
                </ModeButton>
              </div>

              {reason ? (
                <p
                  data-testid="login-reason"
                  className="mt-5 rounded-lg border border-gold/25 bg-gold/10 px-4 py-3 text-sm leading-relaxed text-foreground"
                >
                  {isSignup
                    ? reasonCopy(reason, launchOffer, checkoutOpen).signup
                    : reasonCopy(reason, launchOffer, checkoutOpen).login}
                </p>
              ) : null}

              {mode === "investor" ? null : (
                // L'inscription fusionne ce repère dans son chapô (« Compte Découverte : … ») : un
                // bouton de moins sous la ligne de flottaison sur un téléphone de 740 px.
                <div className="mt-6 flex items-center gap-3 text-xs font-semibold text-gold-text">
                  {mode === "professional" ? (
                    <BriefcaseBusiness className="h-4 w-4" />
                  ) : (
                    <LockKeyhole className="h-4 w-4" />
                  )}
                  {copy.eyebrow}
                </div>
              )}
              <PageTitle
                ref={panelTitleRef}
                tabIndex={-1}
                className={`${mode === "investor" ? "mt-5" : "mt-4"} text-foreground outline-none`}
              >
                {copy.title}
              </PageTitle>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                {copy.description}
                {mode === "investor" && !launchOffer ? (
                  // Sur téléphone, la ligne qui suit le dit déjà.
                  <span className="hidden lg:inline"> Sans carte bancaire.</span>
                ) : null}
              </p>
              {mode === "investor" ? (
                // The explanation column is hidden below the lg breakpoint: say the promise here.
                <div
                  data-testid="login-free-promise"
                  className="mt-1 text-sm leading-relaxed text-foreground lg:hidden"
                >
                  {launchOffer ? (
                    <p className="font-medium">{LAUNCH_OFFER_SIGNUP_LINE}</p>
                  ) : (
                    <p className="font-medium">
                      {`Gratuit : ${FREE_UNLOCK_TEXT} (${UNLOCK_HIGHLIGHTS_INLINE_TEXT}), sans carte bancaire`}
                    </p>
                  )}
                </div>
              ) : null}
              {mode === "investor" && launchOffer ? (
                <p
                  data-testid="login-launch-offer"
                  className="mt-3 hidden rounded-lg border border-gold/25 bg-gold/10 px-4 py-3 text-sm font-medium leading-relaxed text-foreground lg:block"
                >
                  {LAUNCH_OFFER_VISITOR_TEXT}
                </p>
              ) : null}

              {!isSupabaseConfigured ? (
                <div className="mt-5 rounded-lg border border-danger/30 bg-danger-tint px-4 py-3 text-sm leading-relaxed text-danger">
                  Connexion temporairement indisponible : les variables Supabase publiques ne sont
                  pas présentes dans ce build.
                </div>
              ) : null}

              <form onSubmit={submit} className="mt-5 space-y-3">
                {isSignup ? (
                  // Côte à côte dès que la largeur le permet : un champ de moins en hauteur.
                  <div className="grid gap-3 min-[360px]:grid-cols-2">
                    <label className="grid gap-2">
                      <span className="text-caption font-semibold text-muted-foreground">
                        Prénom
                      </span>
                      <input
                        id={FIELD_IDS.first_name}
                        ref={firstNameField}
                        type="text"
                        required
                        autoComplete="given-name"
                        maxLength={SIGNUP_NAME_MAX_LENGTH}
                        aria-invalid={invalidField === "first_name" ? true : undefined}
                        aria-describedby={invalidField === "first_name" ? FORM_ERROR_ID : undefined}
                        defaultValue={firstName}
                        onChange={(e) => {
                          setFirstName(e.target.value);
                          if (invalidField === "first_name") clearFieldError();
                        }}
                        className="form-input"
                      />
                    </label>
                    <label className="grid gap-2">
                      <span className="text-caption font-semibold text-muted-foreground">Nom</span>
                      <input
                        id={FIELD_IDS.last_name}
                        ref={lastNameField}
                        type="text"
                        required
                        autoComplete="family-name"
                        maxLength={SIGNUP_NAME_MAX_LENGTH}
                        aria-invalid={invalidField === "last_name" ? true : undefined}
                        aria-describedby={invalidField === "last_name" ? FORM_ERROR_ID : undefined}
                        defaultValue={lastName}
                        onChange={(e) => {
                          setLastName(e.target.value);
                          if (invalidField === "last_name") clearFieldError();
                        }}
                        className="form-input"
                      />
                    </label>
                  </div>
                ) : null}

                {mode === "professional" ? (
                  <div className="grid gap-3">
                    <label className="grid gap-2">
                      <span className="text-caption font-semibold text-muted-foreground">
                        Profil professionnel
                      </span>
                      <select
                        value={professionalRole}
                        onChange={(event) =>
                          setProfessionalRole(event.target.value as ProfessionalRole)
                        }
                        className="form-input"
                      >
                        {PROFESSIONAL_ROLE_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="grid gap-2">
                      <span className="text-caption font-semibold text-muted-foreground">
                        Organisation
                      </span>
                      <div className="relative">
                        <Building2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gold/80" />
                        <input
                          id={FIELD_IDS.organization}
                          ref={organizationField}
                          type="text"
                          required
                          autoComplete="organization"
                          placeholder="Cabinet, étude, office, tribunal..."
                          aria-invalid={invalidField === "organization" ? true : undefined}
                          aria-describedby={
                            invalidField === "organization" ? FORM_ERROR_ID : undefined
                          }
                          defaultValue={organizationName}
                          onChange={(e) => {
                            setOrganizationName(e.target.value);
                            if (invalidField === "organization") clearFieldError();
                          }}
                          className="form-input pl-10"
                        />
                      </div>
                    </label>
                    <div className="rounded-lg border border-gold/20 bg-gold/10 px-4 py-3 text-xs leading-relaxed text-gold-text">
                      L'accès pro permet de préparer une annonce. La publication et les options de
                      référencement pourront être validées séparément.
                    </div>
                  </div>
                ) : null}

                <label className="grid gap-2">
                  <span className="text-caption font-semibold text-muted-foreground">Email</span>
                  <div className="relative">
                    <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gold/80" />
                    <input
                      id={FIELD_IDS.email}
                      ref={emailField}
                      type="email"
                      autoComplete="email"
                      required
                      aria-invalid={credentialError("email") ? true : undefined}
                      aria-describedby={credentialError("email") ? FORM_ERROR_ID : undefined}
                      placeholder="vous@exemple.fr"
                      defaultValue={email}
                      onChange={(e) => {
                        setEmail(e.target.value);
                        if (invalidField === "email") clearFieldError();
                      }}
                      className="form-input pl-10"
                    />
                  </div>
                </label>
                <div className="grid gap-1.5">
                  <label className="grid gap-2">
                    <span className="text-caption font-semibold text-muted-foreground">
                      Mot de passe
                    </span>
                    <div className="relative">
                      <LockKeyhole className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gold/80" />
                      <input
                        id={FIELD_IDS.password}
                        ref={passwordField}
                        type={showPassword ? "text" : "password"}
                        autoComplete={isSignup ? "new-password" : "current-password"}
                        required
                        minLength={isSignup ? 12 : 6}
                        placeholder={isSignup ? "12 caractères minimum" : "Votre mot de passe"}
                        aria-invalid={credentialError("password") ? true : undefined}
                        aria-describedby={
                          [
                            isSignup ? PASSWORD_RULE_ID : null,
                            credentialError("password") ? FORM_ERROR_ID : null,
                          ]
                            .filter(Boolean)
                            .join(" ") || undefined
                        }
                        onChange={() => {
                          if (invalidField === "password") clearFieldError();
                        }}
                        className="form-input pl-10 pr-12"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((visible) => !visible)}
                        aria-label={
                          showPassword ? "Masquer le mot de passe" : "Afficher le mot de passe"
                        }
                        className="absolute right-0 top-1/2 inline-flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
                      >
                        {showPassword ? (
                          <EyeOff className="h-4 w-4" />
                        ) : (
                          <Eye className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  </label>
                  {isSignup ? (
                    <p
                      id={PASSWORD_RULE_ID}
                      className="text-xs leading-relaxed text-muted-foreground"
                    >
                      Au moins 12 caractères. Une phrase facile à retenir fonctionne très bien.
                    </p>
                  ) : null}
                </div>

                {!isSignup ? (
                  <div className="pb-2 text-right">
                    <Link
                      href="/mot-de-passe-oublie"
                      className="inline-flex min-h-11 items-center text-sm underline"
                    >
                      Mot de passe oublié ?
                    </Link>
                  </div>
                ) : null}
                {formError ? (
                  <Notice id={FORM_ERROR_ID} tone="danger" role="alert">
                    {formError}
                  </Notice>
                ) : null}
                {unconfirmedEmail && !isSignup ? (
                  <>
                    {resendNotice ? (
                      <p role="status" className="text-sm leading-relaxed">
                        {resendNotice}
                      </p>
                    ) : null}
                    <button
                      type="button"
                      onClick={() =>
                        void resendConfirmation(unconfirmedEmail, unconfirmedRedirectTo())
                      }
                      disabled={resending || resendCountdown > 0}
                      className={buttonClasses({ variant: "secondary", className: "w-full" })}
                    >
                      {resending
                        ? "Envoi..."
                        : resendCountdown > 0
                          ? `Renvoyer l'email de confirmation (${resendCountdown} s)`
                          : "Renvoyer l'email de confirmation"}
                    </button>
                  </>
                ) : null}
                <button
                  type="submit"
                  disabled={busy}
                  className={buttonClasses({ variant: "primary", className: "w-full" })}
                >
                  {busy ? "Chargement..." : copy.submit}
                  {!busy ? <ArrowRight className="h-4 w-4" /> : null}
                </button>
                {isSignup ? (
                  <p className="text-center text-xs leading-relaxed text-muted-foreground">
                    En cliquant sur « {copy.submit} », vous acceptez les{" "}
                    <Link href="/conditions-generales" className="underline">
                      conditions générales
                    </Link>{" "}
                    et vous reconnaissez avoir pris connaissance de la{" "}
                    <Link href="/privacy" className="underline">
                      politique de confidentialité
                    </Link>
                    .
                  </p>
                ) : null}
                {isSignup ? (
                  <p className="text-center text-xs leading-relaxed text-muted-foreground">
                    Votre prénom et votre nom servent à personnaliser votre compte et nos échanges
                    avec vous.
                  </p>
                ) : null}
                {mode === "investor" && launchOffer ? (
                  <>
                    <p
                      data-testid="login-after-trial"
                      className="text-center text-xs leading-relaxed text-muted-foreground"
                    >
                      {afterTrialLine()}
                    </p>
                    <details data-testid="login-trial-conditions" className="text-sm lg:hidden">
                      <summary className="flex min-h-11 cursor-pointer items-center justify-center font-semibold text-gold-text underline underline-offset-4">
                        Conditions de l’essai gratuit
                      </summary>
                      <p className="pb-2 leading-relaxed text-muted-foreground">
                        {LAUNCH_OFFER_DURATION_TEXT}
                      </p>
                    </details>
                  </>
                ) : null}
              </form>
            </>
          )}

          <div className="mt-6 border-t border-line-soft pt-4 text-center text-xs text-muted-foreground">
            <Link href="/" className="hover:text-foreground">
              Retour à la présentation
            </Link>
          </div>
        </Card>
      </div>
    </main>
  );
}

/** Ce qui reste du compte à la fin de l'essai : les droits de Découverte, chiffrés d'après les plans. */
function afterTrialLine(): string {
  const { watchedZones, favoriteSales } = PLAN_LIMITS.decouverte;
  const kept = [FREE_UNLOCK_TEXT];
  if (watchedZones != null) kept.push(watchedZones === 1 ? "1 alerte" : `${watchedZones} alertes`);
  if (favoriteSales != null) kept.push(`${favoriteSales} favoris`);
  const list = kept.length > 1 ? `${kept.slice(0, -1).join(", ")} et ${kept.at(-1)}` : kept[0];
  return `Après les ${ANALYSIS_TRIAL_DAYS} jours, votre compte reste gratuit en Découverte : ${list}.`;
}

/** Réponse du serveur après vérification du mot de passe : l'adresse reste à confirmer. */
function isEmailNotConfirmed(error: { code?: string; message: string }): boolean {
  return error.code === "email_not_confirmed" || /email not confirmed/i.test(error.message);
}

/** Une inscription « réussie » sans identité créée correspond à une adresse déjà inscrite. */
function isExistingAccountResponse(
  data: { user?: { identities?: unknown[] | null } | null } | null | undefined,
): boolean {
  const identities = data?.user?.identities;
  return Array.isArray(identities) && identities.length === 0;
}

/** Une page du site autre que `/login` (règle commune : `sameSitePath`), ou `undefined`. */
function safeRedirect(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  if (
    !value.startsWith("/") ||
    value.includes("\\") ||
    [...value].some((character) => character.charCodeAt(0) <= 32)
  )
    return undefined;
  const base = "http://immojudis.local";
  const path = sameSitePath(value, base);
  if (!path || new URL(path, base).pathname === "/login") return undefined;
  return path;
}

function ModeButton({
  active,
  children,
  onClick,
  noWrap = false,
}: {
  active: boolean;
  children: ReactNode;
  onClick: () => void;
  /** Le libellé tient sur une ligne : sa colonne est plus large (« Professionnel »). */
  noWrap?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`min-h-11 rounded-md px-2 py-2 text-caption font-semibold leading-tight transition sm:px-3 sm:text-sm ${
        noWrap ? "whitespace-nowrap" : ""
      } ${
        active
          ? "bg-gold text-brand-navy"
          : "text-muted-foreground hover:bg-card hover:text-foreground"
      }`}
    >
      {children}
    </button>
  );
}

function FeatureLine({
  icon: Icon,
  title,
  text,
  children,
}: {
  icon: typeof FileSearch;
  title: string;
  text: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex items-start gap-3 rounded-lg border border-line bg-surface-muted p-4">
      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-gold-text" aria-hidden />
      <div>
        <div className="text-sm font-semibold text-foreground">{title}</div>
        <p className="mt-1 text-sm leading-relaxed text-ink-soft">{text}</p>
        {children}
      </div>
    </div>
  );
}
