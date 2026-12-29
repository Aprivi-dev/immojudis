#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Observatoire des adjudications immobilières - programme de calcul unique.

Ce programme part des fichiers publics d'origine et écrit `resultats.json` et les CSV publiés.
Aucun chiffre n'est recopié d'un document antérieur.

Usage
    python observatoire.py telecharger DOSSIER_SOURCES     (environ 1,2 Go, bibliothèque standard)
    python observatoire.py calculer DOSSIER_SOURCES DOSSIER_RESULTATS [DOSSIER_CACHE]

Python 3.10 ou plus, numpy et scipy. Compter 8 Go de mémoire.

Sources (Licence Ouverte 2.0)
    dvfplus/   DVF+ open data (Cerema, d'après DGFiP), diffusion Opendatasoft : actes publiés au
               fichier immobilier jusqu'au 31/12/2025. Une ligne par mutation.
    geo/       DVF géolocalisées (Etalab, d'après DGFiP), une ligne par local, lot ou parcelle. Édition
               du 20/10/2026 (actes publiés jusqu'au 30/06/2026) pour les mutations depuis juillet 2021 ;
               diffusion Opendatasoft de l'édition précédente pour le premier semestre 2021.
               Un fichier Etalab absent du dossier est lu en flux depuis data.gouv.fr, sans être enregistré.
    tribunaux/ Résultats de ventes relevés auprès des tribunaux (Enchères Publiques, data.gouv.fr) :
               contrôle externe des dates et de la couverture. Aucun prix n'y figure.
    dgfip/     Demandes de valeurs foncières (DGFiP), édition du 12/10/2026 : actes publiés jusqu'au
               30/06/2026. Mutations du 01/07/2021 au 30/06/2026.

Règle de comptage (la même partout) : une adjudication = une mutation au sens de DVF+, c'est-à-dire un
acte. Les dispositions d'un même acte sont réunies et leurs prix additionnés. Des lots vendus le même jour
par des actes distincts comptent autant de fois. La date est celle de l'adjudication, pas de sa publication.
"""
import collections, csv, datetime as dt, gzip, hashlib, io, json, math, os, re, sys, time, urllib.parse
import unicodedata, urllib.request, zipfile, zoneinfo

GRAINE = 20270101                    # tirages reproductibles
ANNEES = list(range(2014, 2026))     # 2025 est calculée mais traitée à part (année incomplète)
ANNEES_PRIX = list(range(2014, 2025))
ETAT = {**{y: "complète" for y in range(2014, 2024)}, 2024: "provisoire, quasi complète", 2025: "incomplète, ne pas comparer"}
BORNE_PM2 = (200.0, 30000.0)         # €/m², mêmes bornes pour adjudications et ventes ordinaires
SURFACE_MIN, PRIX_MIN = 9.0, 1000.0
MIN_REF = 10                         # ventes de référence au minimum
MIN_PUB = 30                         # effectif minimal de tout prix ou rapport publié (les comptages n'ont pas de seuil)
MIN_EVOL = 100                       # ventes minimales par période pour publier une évolution départementale
FIN_TRIBUNAUX = "2024-09-30"         # la liste extérieure s'arrête au 15/10/2024 : dernier mois complet
BASCULE = "2021-07-01"               # début des fichiers DGFiP d'octobre 2026

ODS = "https://public.opendatasoft.com/api/explore/v2.1/catalog/datasets/"
JEU_DVFPLUS = "buildingref-france-demande-de-valeurs-foncieres-par-mutation-millesime"
JEU_GEO = "buildingref-france-demande-de-valeurs-foncieres-geolocalisee-millesime"
DGFIP = "https://static.data.gouv.fr/resources/demandes-de-valeurs-foncieres/20261012-"
FICHIERS_DGFIP = {
    "valeursfoncieres-2021-s2.txt.zip": "171609", "valeursfoncieres-2022.txt.zip": "171615",
    "valeursfoncieres-2023.txt.zip": "171627", "valeursfoncieres-2024.txt.zip": "171636",
    "valeursfoncieres-2025.txt.zip": "171642", "valeursfoncieres-2026-s1.txt.zip": "171648"}
ETALAB = "https://static.data.gouv.fr/resources/demandes-de-valeurs-foncieres-geolocalisees/20261020-"
FICHIERS_ETALAB = {"full-2021-s2.csv.gz": "113024", "full-2022.csv.gz": "114218", "full-2023.csv.gz": "114336",
                   "full-2024.csv.gz": "114532", "full-2025.csv.gz": "114721", "full-2026-s1.csv.gz": "114825"}
GEO_S1 = "ods_2021-s1.csv.gz"
TRIBUNAUX = ("https://static.data.gouv.fr/resources/distribution-des-prix-de-vente-des-biens-immobiliers-"
             "des-tribunaux-judiciaires-francais/20241016-133322/resultats-vente-2006-2024.csv")
# Départements d'un seul tribunal judiciaire, avec au moins 200 résultats relevés de 2014 à 2024
TRIBUNAL_UNIQUE = {"BOBIGNY": "93", "CRETEIL": "94", "EVRY": "91", "NANTERRE": "92", "VERSAILLES": "78", "PERPIGNAN": "66", "PARIS": "75"}
COL_MONO = ("idmutation,libnatmut,datemut,dep_code,l_codinsee,valeurfonc,nbdispo,nblot,nbpar,nblocmut,"
            "nblocmai,nblocapt,nblocdep,nblocact,sbati,sterr")

REGIONS = {
    "Île-de-France": "75 77 78 91 92 93 94 95", "Provence-Alpes-Côte d'Azur": "04 05 06 13 83 84",
    "Occitanie": "09 11 12 30 31 32 34 46 48 65 66 81 82",
    "Auvergne-Rhône-Alpes": "01 03 07 15 26 38 42 43 63 69 73 74",
    "Nouvelle-Aquitaine": "16 17 19 23 24 33 40 47 64 79 86 87", "Hauts-de-France": "02 59 60 62 80",
    "Bourgogne-Franche-Comté": "21 25 39 58 70 71 89 90", "Centre-Val de Loire": "18 28 36 37 41 45",
    "Normandie": "14 27 50 61 76", "Grand Est hors Alsace et Moselle": "08 10 51 52 54 55 88",
    "Pays de la Loire": "44 49 53 72 85", "Bretagne": "22 29 35 56",
    "Outre-mer hors Mayotte": "971 972 973 974", "Corse": "2A 2B"}
REGION = {d: r for r, l in REGIONS.items() for d in l.split()}

R = {}          # tous les résultats
TESTS = []      # contrôles automatiques


def test(nom, ok, detail=""):
    TESTS.append({"test": nom, "ok": bool(ok), "detail": str(detail)})
    print(("  ok   " if ok else "  ECHEC ") + nom + (" : " + str(detail) if detail != "" else ""), flush=True)


# ------------------------------------------------------------------------------------------------
# Téléchargement
# ------------------------------------------------------------------------------------------------
def telecharger(src):
    def prendre(url, chemin, gz=False):
        if os.path.exists(chemin):
            return
        os.makedirs(os.path.dirname(chemin), exist_ok=True)
        print("->", chemin, flush=True)
        for essai in range(5):
            try:
                with urllib.request.urlopen(url, timeout=900) as r, open(chemin + ".part", "wb") as f:
                    attendu, lu = r.headers.get("Content-Length"), 0
                    sortie = gzip.GzipFile(fileobj=f, mode="wb") if gz else f
                    while bloc := r.read(1 << 20):
                        sortie.write(bloc); lu += len(bloc)
                    if gz:
                        sortie.close()
                if attendu and int(attendu) != lu:
                    raise OSError(f"fichier incomplet : {lu} octets sur {attendu}")
                return os.replace(chemin + ".part", chemin)
            except OSError as e:
                print("   nouvel essai :", e, flush=True); time.sleep(5 * (essai + 1))
        raise SystemExit("échec du téléchargement : " + url)

    def ods(jeu, fmt, **p):
        return ODS + jeu + "/exports/" + fmt + "?" + urllib.parse.urlencode(p)

    for nom, heure in FICHIERS_DGFIP.items():
        prendre(DGFIP + heure + "/" + nom, f"{src}/dgfip/{nom}")
    prendre(ods(JEU_DVFPLUS, "csv", where='libnatmut="Adjudication"', delimiter=";", with_bom="true"),
            f"{src}/dvfplus/adjudications.csv")
    prendre(ods(JEU_DVFPLUS, "json", select="count(*) as n", group_by="anneemut,moismut,libnatmut"),
            f"{src}/dvfplus/mutations_mois_nature.json")
    prendre(TRIBUNAUX, f"{src}/tribunaux/resultats-vente-2006-2024.csv")
    for a in ANNEES:
        prendre(ods(JEU_DVFPLUS, "csv", select=COL_MONO, delimiter=";", with_bom="true",
                    where=f"nblocmai+nblocapt=1 and anneemut=date'{a}'"),
                f"{src}/dvfplus/mono_{a}.csv.gz", gz=True)
    prendre(ods(JEU_GEO, "csv", delimiter=";", with_bom="true",
                select="id_mutation,date_mutation,numero_disposition,nature_mutation,valeur_fonciere,adresse_numero,com_code,"
                       "id_parcelle,lot1_numero,code_type_local,surface_reelle_bati,nombre_pieces_principales,longitude,latitude",
                where="date_mutation>=date'2021-01-01' and date_mutation<=date'2021-06-30' and "
                      'nature_mutation in ("Vente","Adjudication")'), f"{src}/geo/{GEO_S1}", gz=True)
    for nom, heure in FICHIERS_ETALAB.items():
        prendre(ETALAB + heure + "/" + nom, f"{src}/geo/{nom}")
    compter_api(src)


class Flux(io.RawIOBase):
    """Fichier Etalab, local ou distant, lu une seule fois ; son empreinte est calculée au passage."""
    def __init__(self, src, nom):
        c = f"{src}/geo/{nom}"
        self.f = open(c, "rb") if os.path.exists(c) else urllib.request.urlopen(ETALAB + FICHIERS_ETALAB[nom] + "/" + nom, timeout=900)
        self.h = hashlib.sha256()

    def readable(self):
        return True

    def readinto(self, b):
        x = self.f.read(len(b)); self.h.update(x); b[:len(x)] = x
        return len(x)


def compter_api(src):
    """Nombre de lignes attendu dans chaque export Opendatasoft : un export interrompu ne signale pas d'erreur."""
    def n(jeu, where):
        with urllib.request.urlopen(ODS + jeu + "/records?" + urllib.parse.urlencode(dict(limit=1, where=where)), timeout=300) as r:
            return json.load(r)["total_count"]
    c = {f"dvfplus/mono_{a}.csv.gz": n(JEU_DVFPLUS, f"nblocmai+nblocapt=1 and anneemut=date'{a}'") for a in ANNEES}
    c[f"geo/{GEO_S1}"] = n(JEU_GEO, "date_mutation>=date'2021-01-01' and date_mutation<=date'2021-06-30' and "
                                    'nature_mutation in ("Vente","Adjudication")')
    with open(f"{src}/lignes_attendues.json", "w") as f:
        json.dump(c, f, indent=1)


def empreinte(chemin):
    h = hashlib.sha256()
    with open(chemin, "rb") as f:
        while bloc := f.read(1 << 20):
            h.update(bloc)
    return h.hexdigest()


# ------------------------------------------------------------------------------------------------
# Lecture des adjudications
# ------------------------------------------------------------------------------------------------
def lire_dvfplus(src):
    """Adjudications de DVF+ : une ligne par mutation."""
    sortie = []
    with open(f"{src}/dvfplus/adjudications.csv", encoding="utf-8-sig", newline="") as f:
        for r in csv.DictReader(f, delimiter=";"):
            sortie.append(dict(
                date=r["datemut"], dep=r["dep_code"].zfill(2), prix=float(r["valeurfonc"]) if r["valeurfonc"] else None,
                # la diffusion perd parfois le zéro initial (département 6, commune 6088) : on le rétablit
                dispo=int(r["nbdispo"]), com=[c.zfill(5) for c in r["l_codinsee"].split(",")], par=frozenset(r["l_idpar"].split(",")),
                mai=int(r["nblocmai"]), apt=int(r["nblocapt"]), act=int(r["nblocact"]), dpd=int(r["nblocdep"]),
                bati=int(r["nblocmut"]) > 0 or r["codtypbien"].startswith("1")))
    return sortie


def lire_dgfip(src):
    """Fichiers bruts DGFiP : reconstitue les mutations de DVF+ sans la référence d'acte, qui n'est pas publiée.

    1. lignes voisines de même date, département, prix et disposition : même disposition ;
    2. dispositions de numéros différents, à la suite, même date et même département : même acte, prix additionnés ;
    3. blocs séparés de même date, département, prix et disposition portant sur une même parcelle : même acte.
    Rend les adjudications et le nombre de mutations de toute nature par mois et nature (règle 1 et 2).
    """
    adj, total, noms = [], collections.Counter(), {}
    for nom in FICHIERS_DGFIP:
        z = zipfile.ZipFile(f"{src}/dgfip/{nom}")
        blocs, prec, vus = [], None, set()
        with z.open(z.namelist()[0]) as f:
            entete = f.readline().decode("utf-8-sig").rstrip("\r\n").split("|")
            i = {k: n for n, k in enumerate(entete)}
            cD, cN, cV, cO, cE = (i[k] for k in ("Date mutation", "Nature mutation", "Valeur fonciere",
                                                 "No disposition", "Code departement"))
            cC, cP, cS, cL, cT, cM = (i[k] for k in ("Code commune", "Prefixe de section", "Section", "No plan",
                                                 "Code type local", "Commune"))
            for n, brut in enumerate(f):
                p = brut.split(b"|")
                acte = (p[cD], p[cE], p[cN])
                cle = (p[cO], p[cV])
                if acte != prec or (p[cO] in vus and (p[cO], p[cV]) != dern):
                    # nouvel acte : autre date, département ou nature, ou numéro de disposition déjà vu à un autre prix
                    d = p[cD].decode()
                    total[(d[6:] + "-" + d[3:5], p[cN].decode())] += 1
                    vus, nouveau = set(), True
                else:
                    nouveau = False
                prec, dern = acte, cle
                vus.add(p[cO])
                noms[(p[cE], p[cM])] = p[cC]
                if p[cN] != b"Adjudication":
                    continue
                q = [x.decode() for x in p]
                dep = q[cE].zfill(2)
                com = dep + q[cC].zfill(5 - len(dep))
                par = com + (q[cP] or "000").zfill(3) + q[cS].zfill(2) + q[cL].zfill(4)
                prix = float(q[cV].replace(",", ".")) if q[cV] else None
                if nouveau or not blocs:
                    d = q[cD]
                    blocs.append(dict(date=d[6:] + "-" + d[3:5] + "-" + d[:2], dep=dep, disp={}, par=set(), com=set(),
                                      types=collections.Counter()))
                b = blocs[-1]
                b["disp"][q[cO]] = prix
                b["par"].add(par)
                b["com"].add(com)
                b["types"][q[cT].strip() or "0"] += 1
        # règle 3 : blocs disjoints d'un même acte
        index = {}
        for b in blocs:
            cle = (b["date"], b["dep"], tuple(sorted(b["disp"].items())))
            for autre in index.setdefault(cle, []):
                if autre["par"] & b["par"]:
                    autre["par"] |= b["par"]; autre["com"] |= b["com"]; autre["types"] += b["types"]
                    break
            else:
                index[cle].append(b)
        for l in index.values():
            for b in l:
                v = [x for x in b["disp"].values() if x is not None]
                t = b["types"]
                adj.append(dict(date=b["date"], dep=b["dep"], prix=round(sum(v), 2) if v else None, dispo=len(b["disp"]),
                                com=sorted(b["com"]), par=frozenset(b["par"]), types=dict(t)))
        print("  lu", nom, len(blocs), "blocs", flush=True)
    return adj, total, noms


def apparier(dgfip, dvfplus):
    """Marque chaque adjudication DGFiP déjà présente dans DVF+ (même jour, département et parcelle)."""
    jour = collections.defaultdict(list)
    for k, a in enumerate(dvfplus):
        jour[(a["date"], a["dep"])].append(k)
    couverts = set()
    for g in dgfip:
        m = [k for k in jour.get((g["date"], g["dep"]), []) if dvfplus[k]["par"] & g["par"]]
        exact = [k for k in m if dvfplus[k]["prix"] == g["prix"]]
        g["deja"] = (exact or m or [None])[0]
        couverts.update(m)
    return couverts


# ------------------------------------------------------------------------------------------------
# Outils statistiques
# ------------------------------------------------------------------------------------------------
def q3(v):
    import numpy as np
    return [float(x) for x in np.percentile(np.asarray(v, float), [25, 50, 75])]


def ic_grappes(v, grappes, n=1000, quantile=0.5):
    """Intervalle à 95 % d'une médiane : tirage avec remise des communes entières (bootstrap par grappes)."""
    import numpy as np
    rng = np.random.default_rng(GRAINE)
    v = np.asarray(v, float)
    o = np.argsort(v)
    _, g = np.unique(np.asarray(grappes), return_inverse=True)
    v, g = v[o], g[o]
    k = g.max() + 1
    s = []
    for _ in range(n):
        w = np.bincount(rng.integers(0, k, k), minlength=k)[g]
        c = np.cumsum(w)
        s.append(v[np.searchsorted(c, quantile * c[-1])] if c[-1] else np.nan)
    return [float(x) for x in np.nanpercentile(s, [2.5, 97.5])]


def ecart_ic(r1, c1, r2, c2, n=1000):
    """Différence de médianes (groupe 2 moins groupe 1) et intervalle à 95 %, communes entières tirées avec remise."""
    import numpy as np
    rng = np.random.default_rng(GRAINE)
    r = np.r_[r1, r2]; b = np.r_[np.zeros(len(r1), bool), np.ones(len(r2), bool)]
    _, g = np.unique(np.r_[c1, c2], return_inverse=True)
    o = np.argsort(r); r, b, g = r[o], b[o], g[o]; k = g.max() + 1; s = []
    for _ in range(n):
        w = np.bincount(rng.integers(0, k, k), minlength=k)[g]
        m = [r[np.searchsorted(c, c[-1] / 2)] for c in (np.cumsum(w * ~b), np.cumsum(w * b))]
        s.append(m[1] - m[0])
    return dict(ecart=float(np.median(r2) - np.median(r1)), ic=[float(x) for x in np.percentile(s, [2.5, 97.5])])


def part_ic(k, n):
    """Part et intervalle de Wilson à 95 %."""
    p, z = k / n, 1.96
    c = (p + z * z / (2 * n)) / (1 + z * z / n)
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n)
    return dict(n=n, part=p, ic=[c - h, c + h])


def evolution(n1, n2, phi):
    """Évolution en % et intervalle à 95 % : comptages de Poisson surdispersés (phi)."""
    if min(n1, n2) == 0:
        return None
    se = math.sqrt(phi * (1 / n1 + 1 / n2))
    l = math.log(n2 / n1)
    return dict(pct=100 * (n2 / n1 - 1), ic=[100 * (math.exp(l - 1.96 * se) - 1), 100 * (math.exp(l + 1.96 * se) - 1)])


def ecrire(chemin, entete, lignes):
    with open(chemin, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(entete)
        w.writerows([["" if x is None else (round(x, 4) if isinstance(x, float) else x) for x in l] for l in lignes])


# ------------------------------------------------------------------------------------------------
# 1 et 2. Volumes, retard de publication, série de référence
# ------------------------------------------------------------------------------------------------
def volumes(src, out):
    import numpy as np
    print("Volumes", flush=True)
    A = lire_dvfplus(src)
    G, total_dgfip, noms = lire_dgfip(src)
    couverts = apparier(G, A)
    recouvre = [k for k, a in enumerate(A) if a["date"] >= BASCULE]
    apparies = [g for g in G if g["deja"] is not None]
    nouveaux = [g for g in G if g["deja"] is None and g["date"] < "2026"]
    R["raccord"] = dict(dvfplus_depuis_bascule=len(recouvre), retrouvees=len(set(recouvre) & couverts),
                        dgfip_appariees=len(apparies), dgfip_nouvelles_avant_2026=len(nouveaux),
                        prix_identiques=sum(A[g["deja"]]["prix"] == g["prix"] for g in apparies))
    test("toutes les adjudications DVF+ depuis juillet 2021 sont dans l'édition d'octobre (99,5 % au moins)",
         len(set(recouvre) & couverts) >= 0.995 * len(recouvre), R["raccord"])
    test("la règle reconstituée compte comme DVF+ (écart de 0,5 % au plus)",
         abs(len(apparies) / len(recouvre) - 1) <= 0.005, f"{len(apparies)} contre {len(recouvre)}")

    # Série de référence : DVF+ jusqu'au 30/06/2021, puis DVF+ complété par les actes publiés depuis
    # (édition d'octobre). On ajoute aux mutations DVF+ les seules adjudications nouvelles : aucune rupture de règle.
    ref = [dict(a, ajout=False) for a in A] + [dict(g, ajout=True) for g in nouveaux]
    for a in ref:
        t = a.get("types")
        if t is not None:     # même classement pour les deux sources, d'après les types de locaux
            a.update(mai=t.get("1", 0), apt=t.get("2", 0), dpd=t.get("3", 0), act=t.get("4", 0),
                     bati=any(k != "0" for k in t))
    an = lambda a: int(a["date"][:4])
    parmois = collections.Counter(a["date"][:7] for a in ref)
    pardep = collections.Counter((a["dep"], an(a)) for a in ref)
    deps = sorted({a["dep"] for a in ref})
    test("97 départements, sans Alsace, Moselle ni Mayotte", len(deps) == 97 and not {"57", "67", "68", "976"} & set(deps), len(deps))

    # Ensemble des mutations
    ens = collections.Counter(); ens_nat = collections.Counter()
    for r in json.load(open(f"{src}/dvfplus/mutations_mois_nature.json")):
        y = int(str(r["anneemut"])[:4]); ens[y] += r["n"]; ens_nat[(y, int(r["moismut"]), r["libnatmut"])] += r["n"]
    dg = collections.Counter(); dgm = collections.Counter()
    for (m, nat), n in total_dgfip.items():
        dg[int(m[:4])] += n; dgm[(int(m[:4]), int(m[5:7]), nat)] += n
    R["ensemble_mutations"] = {y: dict(dvfplus=ens[y], dgfip_octobre=dg.get(y)) for y in ANNEES}

    ann = {}
    for y in ANNEES:
        L = [a for a in ref if an(a) == y]
        v = [a["prix"] for a in L if a["prix"]]
        ann[y] = dict(adjudications=len(L), dont_ajout_octobre=sum(a["ajout"] for a in L), dvfplus=sum(not a["ajout"] for a in L),
                      prix_absent_ou_nul=len(L) - len(v), montant=sum(v), quartiles=q3(v),
                      montant_1pct_plus_chers=sum(sorted(v, reverse=True)[:len(v) // 100]) / sum(v),
                      ensemble=ens[y], part_pct=100 * sum(not a["ajout"] for a in L) / ens[y],
                      moins_1000=sum(0 < x < 1000 for x in v), plusieurs_dispositions=sum(a["dispo"] > 1 for a in L),
                      dispositions=sum(a["dispo"] for a in L))
    R["volumes_annee"] = {y: x if y != 2025 else {k: x[k] for k in ("adjudications", "dont_ajout_octobre", "dvfplus")} for y, x in ann.items()}
    test("somme des mois = somme des départements = total", sum(parmois.values()) == sum(pardep.values()) == len(ref), len(ref))
    test("DVF+ 2014-2025 : total de l'API retrouvé", all(ann[y]["dvfplus"] == sum(n for (yy, _, t), n in ens_nat.items() if yy == y and t == "Adjudication") for y in ANNEES))
    test("aucune part hors de 0,1-0,6 %", all(0.1 < ann[y]["part_pct"] < 0.6 for y in ANNEES_PRIX))

    # Un export interrompu ne signale pas d'erreur : lignes comparées au nombre donné par l'API
    for nom, attendu in json.load(open(f"{src}/lignes_attendues.json")).items():
        with gzip.open(f"{src}/{nom}", "rt", encoding="utf-8-sig", newline="") as f:
            n = sum(1 for _ in csv.reader(f, delimiter=";")) - 1
        test(f"{nom} : complet", n == attendu, f"{n} lignes, {attendu} attendues")
    test("département et code commune concordent", all(a["dep"] in {c[:3] if c[:2] == "97" else c[:2] for c in a["com"]} for a in A))

    # Retard observé : actes publiés entre le 31/12/2025 et le 30/06/2026, par trimestre d'adjudication
    ret = []
    tr = lambda d: (int(d[:4]), (int(d[5:7]) - 1) // 3 + 1)
    avant = collections.Counter(tr(a["date"]) for a in A); plus = collections.Counter(tr(g["date"]) for g in nouveaux)
    ventes = lambda c, y, q: sum(n for (yy, m, t), n in c.items() if yy == y and (m - 1) // 3 + 1 == q and t == "Vente")
    for y in range(2021, 2026):
        for q in range(1, 5):
            if (y, q) < (2021, 3):
                continue
            a0, a1 = avant[(y, q)], plus[(y, q)]
            ret.append(dict(annee=y, trimestre=q, avant=a0, ajoutees=a1, facteur=(a0 + a1) / a0 if a0 else None,
                            ventes_ordinaires_facteur=ventes(dgm, y, q) / ventes(ens_nat, y, q),
                            anciennete_trimestres=(2025 - y) * 4 + 4 - q))
    R["retard"] = ret

    # Projection : méthode « chain ladder » par trimestre. f(a) = croissance en six mois à l'ancienneté a.
    f = {r["anciennete_trimestres"]: (r["avant"], r["ajoutees"]) for r in ret}
    def facteur(a, tirage=None):
        # moyenne de trois trimestres voisins au-delà d'un an, où les effectifs ajoutés sont faibles
        ks = [k for k in ((a - 1, a, a + 1) if a >= 5 else (a,)) if k in f]
        if not ks:
            return 1.0
        n0 = sum(f[k][0] for k in ks); n1 = sum(f[k][1] for k in ks)
        return 1 + (tirage(n1) if tirage else n1) / n0
    def projeter(y, tirage=None):
        s = 0
        for q in range(1, 5):
            a = (2025 - y) * 4 + 4 - q
            n = avant[(y, q)] + plus[(y, q)]
            k = a + 2                       # l'édition d'octobre a vieilli de deux trimestres
            while k <= 18:
                n *= facteur(k, tirage); k += 2
            s += n
        return s
    rng = np.random.default_rng(GRAINE)
    R["projection"] = {}
    for y in (2022, 2023, 2024, 2025):
        tir = lambda n: rng.poisson(max(n, 0.5) * rng.gamma(16, 1 / 16))   # aléa de comptage et 25 % d'instabilité du rythme
        s = sorted(projeter(y, tir) + 0 for _ in range(2000))
        R["projection"][y] = dict(observe=ann[y]["adjudications"], projete=projeter(y), ic95=[s[50], s[1949]])

    # Dispersion entre années voisines, pour les intervalles d'évolution
    chi = n = 0
    for y1, y2 in ((2014, 2015), (2022, 2023)):
        p = ann[y1]["adjudications"] / (ann[y1]["adjudications"] + ann[y2]["adjudications"])
        for d in deps:
            t = pardep[(d, y1)] + pardep[(d, y2)]
            if t >= 10:
                chi += (pardep[(d, y1)] - t * p) ** 2 / (t * p * (1 - p)); n += 1
    phi = R["dispersion"] = chi / n
    N = lambda *ys: sum(ann[y]["adjudications"] for y in ys)
    # Dispersion nationale : les mois varient ensemble. On l'estime sur 2014-2019, autour d'une année stable.
    base = [ann[y]["adjudications"] for y in range(2014, 2020)]
    m = sum(base) / 6
    phiN = R["dispersion_nationale"] = sum((b - m) ** 2 for b in base) / 5 / m
    R["evolutions"] = {"2014-2023": evolution(N(2014), N(2023), phiN), "2014-2024": evolution(N(2014), N(2024), phiN),
                       "2014_15-2022_23": evolution(N(2014, 2015), N(2022, 2023), phiN),
                       "2014_15-2023_24": evolution(N(2014, 2015), N(2023, 2024), phiN),
                       "2016-2024": evolution(N(2016), N(2024), phiN), "2014-2019": evolution(N(2014), N(2019), phiN),
                       "2019-2023": evolution(N(2019), N(2023), phiN), "2019-2024": evolution(N(2019), N(2024), phiN),
                       "2022-2024": evolution(N(2022), N(2024), phiN), "2023-2024": evolution(N(2023), N(2024), phiN),
                       "2014_19-2022_24": dict(pct=100 * (N(2022, 2023, 2024) / 3 / (N(*range(2014, 2020)) / 6) - 1)),
                       "ensemble_2014-2023": 100 * (ens[2023] / ens[2014] - 1), "ensemble_2014-2024": 100 * (ens[2024] / ens[2014] - 1)}

    # Règles de comptage concurrentes
    L = [a for a in A if a["date"][:4] in ("2022", "2023")]
    R["sensibilite_comptage"] = dict(
        actes=len(L), dispositions=sum(a["dispo"] for a in L),
        communes=sum(len(a["com"]) for a in L), parcelles=sum(len(a["par"]) for a in L),
        jour_departement_prix_uniques=len({(a["date"], a["dep"], a["prix"]) for a in L}),
        logements=sum(a["mai"] + a["apt"] for a in L))

    # Type de bien
    def typ(a):
        if a["act"]: return "local d'activité, seul ou avec logement"
        if a["mai"] + a["apt"] > 1: return "plusieurs logements"
        if a["mai"]: return "une maison"
        if a["apt"]: return "un appartement"
        if a["dpd"]: return "dépendance seule"
        return "terrain ou bâti non décrit"
    types = ["une maison", "un appartement", "plusieurs logements", "local d'activité, seul ou avec logement", "dépendance seule", "terrain ou bâti non décrit"]
    R["types"] = {}
    for y in ANNEES_PRIX:
        c = collections.defaultdict(list)
        for a in A:                    # DVF+ seul : la description des locaux y est homogène
            if a["date"][:4] == str(y): c[typ(a)].append(a["prix"])
        R["types"][y] = {}
        for t in types:
            v = [x for x in c[t] if x]
            R["types"][y][t] = dict(n=len(c[t]), n_prix=len(v), quartiles=q3(v) if len(v) >= MIN_PUB else None)
    test("somme des types = total DVF+", all(sum(x["n"] for x in R["types"][y].values()) == ann[y]["dvfplus"] for y in ANNEES_PRIX))

    # Concentration
    T = [a for a in ref if "2022" <= a["date"][:4] <= "2024"]
    cd = collections.Counter(a["dep"] for a in T); cc = collections.Counter(a["com"][0] for a in T)
    s = [n for _, n in cd.most_common()]
    R["concentration"] = dict(n=len(T), part_10_premiers_departements=sum(s[:10]) / len(T), departements_pour_moitie=int(np.searchsorted(np.cumsum(s), len(T) / 2)) + 1,
                              dix_premiers=cd.most_common(10), communes_avec_une_vente=len(cc))
    # Calendrier
    c19 = [a for a in A if a["date"][:4] in map(str, (2014, 2015, 2016, 2017, 2018, 2019, 2021, 2022, 2023, 2024))]
    R["calendrier"] = dict(par_mois={m: sum(int(a["date"][5:7]) == m for a in c19) / len(c19) for m in range(1, 13)},
                           par_jour_semaine={j: sum(dt.date.fromisoformat(a["date"]).weekday() == k for a in A) / len(A)
                                             for k, j in enumerate("lundi mardi mercredi jeudi vendredi samedi dimanche".split())})

    R["etat_annees"] = ETAT
    R["une_vente_sur"] = {y: ens[y] / ann[y]["dvfplus"] for y in ANNEES_PRIX}
    c = lambda y, x: x if y != 2025 else None          # 2025 : seul le comptage est donné, avec son état
    ecrire(f"{out}/volumes_annee.csv", ["annee", "etat", "adjudications", "dont_publiees_au_1er_semestre_2026", "montant_eur", "prix_q1_eur", "prix_median_eur", "prix_q3_eur", "ensemble_mutations_dvfplus", "part_adjudications_dvfplus_pct", "une_mutation_sur"],
           [[y, ETAT[y], ann[y]["adjudications"], ann[y]["dont_ajout_octobre"], c(y, round(ann[y]["montant"])), *[c(y, round(x)) for x in ann[y]["quartiles"]], c(y, ens[y]), c(y, round(ann[y]["part_pct"], 3)), c(y, round(ens[y] / ann[y]["dvfplus"]))] for y in ANNEES])
    ecrire(f"{out}/volumes_mois.csv", ["mois", "adjudications"], sorted(x for x in parmois.items() if x[0] < "2025"))
    ecrire(f"{out}/volumes_trimestre.csv", ["annee", "trimestre", "etat", "adjudications"], [[y, q, ETAT[y], sum(parmois[f"{y}-{m:02d}"] for m in range(3 * q - 2, 3 * q + 1))] for y in ANNEES for q in range(1, 5)])
    ecrire(f"{out}/volumes_trimestre_retard.csv", ["annee", "trimestre", "etat", "publiees_au_31_12_2025", "ajoutees_au_30_06_2026", "facteur", "facteur_ventes_ordinaires"],
           [[r["annee"], r["trimestre"], ETAT[r["annee"]], r["avant"], r["ajoutees"], r["facteur"], r["ventes_ordinaires_facteur"]] for r in ret])
    ecrire(f"{out}/volumes_departement_annee.csv", ["departement", *ANNEES_PRIX], [[d, *[pardep[(d, y)] for y in ANNEES_PRIX]] for d in deps])
    ecrire(f"{out}/volumes_region_annee.csv", ["region", *ANNEES_PRIX], [[r, *[sum(pardep[(d, y)] for d in l.split()) for y in ANNEES_PRIX]] for r, l in REGIONS.items()])
    ecrire(f"{out}/types_annee.csv", ["annee", "type", "adjudications", "prix_q1_eur", "prix_median_eur", "prix_q3_eur"], [[y, t, x["n"], *(x["quartiles"] or [None] * 3)] for y in ANNEES_PRIX for t, x in R["types"][y].items()])
    test("somme des régions = total", sum(pardep[(d, y)] for l in REGIONS.values() for d in l.split() for y in ANNEES) == len(ref))

    # Évolution par département : seuil de 100 ventes par période pour publier un pourcentage
    P1, P2 = (2014, 2015), (2023, 2024)
    lig = []
    for d in deps:
        n1, n2 = (sum(pardep[(d, y)] for y in P) for P in (P1, P2))
        e = evolution(n1, n2, phi) if min(n1, n2) >= MIN_EVOL else None
        lig.append([d, REGION[d], n1 / 2, n2 / 2, *([e["pct"], *e["ic"]] if e else [None] * 3),
                    "" if e else f"moins de {MIN_EVOL} ventes sur 2014-2015 ou sur 2023-2024"])
    test("évolution départementale : pourcentage si et seulement si 100 ventes par période", all((l[4] is not None) == (min(l[2], l[3]) * 2 >= MIN_EVOL) == (l[7] == "") for l in lig), sum(l[4] is not None for l in lig))
    tribunaux(src, out, A, ref, noms)
    periodes(parmois)
    ecrire(f"{out}/evolution_departement.csv", ["departement", "region", "moyenne_2014_2015", "moyenne_2023_2024", "evolution_pct", "ic95_bas", "ic95_haut", "raison_absence"], lig)
    R["evolution_departement"] = {l[0]: l[2:] for l in lig}
    return A


def tribunaux(src, out, A, ref, noms):
    """Contrôle externe : ventes devant un tribunal relevées par un tiers, retrouvées ou non dans DVF+."""
    norme = lambda s: re.sub(r"\bSAINT(E?)\b", r"ST\1", re.sub(r"[^A-Z0-9]+", " ", unicodedata.normalize("NFD", s.replace("œ", "oe").replace("Œ", "OE")).encode("ascii", "ignore").decode().upper()).strip())
    code = {}
    for (d, n), c in noms.items():
        d, c = d.decode().zfill(2), c.decode(); code[(d, norme(n.decode()))] = d + c.zfill(5 - len(d))
    ventes, jours, perdus = [], collections.defaultdict(collections.Counter), 0
    with open(f"{src}/tribunaux/resultats-vente-2006-2024.csv", encoding="utf-8-sig", newline="") as f:
        for r in csv.DictReader(f):
            org = norme(r["Organisateur_nom"])
            if "TRIBUNAL" not in org: continue
            j = dt.datetime.fromisoformat(r["Date de vente"].replace("Z", "+00:00")).astimezone(zoneinfo.ZoneInfo("Europe/Paris")).date()
            if not "2014" <= j.isoformat() <= FIN_TRIBUNAUX: continue
            for t, d in TRIBUNAL_UNIQUE.items():
                if t in org: jours[d][j.weekday()] += 1
            m = re.search(r"(\d{5}) ([^,]+)$", r["Adresse"].replace(", France", ""))
            cp, n = (m[1], norme(m[2])) if m else ("", "")
            dep = cp[:3] if cp[:2] == "97" else ("2A" if cp < "20200" else "2B") if cp[:2] == "20" else cp[:2]
            if dep in ("57", "67", "68"): continue
            if dep == "75": k = "751" + cp[3:]
            elif n.startswith("LYON") and cp[:4] == "6900": k = "6938" + cp[4]
            elif n.startswith("MARSEILLE") and cp[:3] == "130": k = "132" + cp[3:]
            else: k = code.get((dep, n))
            if k: ventes.append((j, k, org, (k, norme(r["Adresse"]), r["Categorie"])))
            else: perdus += 1
    dvf = {(a["date"], c) for a in ref for c in a["com"]}
    vu = lambda L, s: sum(((j + dt.timedelta(s)).isoformat(), k) in dvf for j, k, *_ in L)
    an = {y: [v for v in ventes if v[0].year == y] for y in ANNEES_PRIX}
    R["controle_tribunaux"] = dict(derniere_date=FIN_TRIBUNAUX, relevees=len(ventes), commune_non_reconnue=perdus, retrouvees=part_ic(vu(ventes, 0), len(ventes)),
                                   hasard_un_jour_apres=vu(ventes, 1) / len(ventes), hasard_sept_jours_apres=vu(ventes, 7) / len(ventes),)
    couverture(ventes, dvf, {y: sum(a["date"][:4] == str(y) for a in ref) for y in ANNEES_PRIX})
    # jour d'audience : dans les départements d'un seul tribunal, part des adjudications tombant ce jour-là
    det, tot = {}, collections.Counter()
    for d, c in jours.items():
        w, n = c.most_common(1)[0]
        L = [a for a in A if a["dep"] == d and a["date"] <= FIN_TRIBUNAUX]; k = 0
        for a in L:
            m = dt.date.fromisoformat(a["date"]).weekday() == w; k += m; tot[(int(a["date"][:4]), m)] += 1
        det[d] = dict(jour="lundi mardi mercredi jeudi vendredi samedi dimanche".split()[w], releves=sum(c.values()), part_releves_ce_jour=n / sum(c.values()), dvf=part_ic(k, len(L)))
    J, H = (sum(n for (y, m), n in tot.items() if m == b) for b in (True, False))
    R["jour_audience"] = dict(departements=det, ensemble=part_ic(J, J + H), plafond_hors_tribunal_si_uniforme=1.25 * H / (J + H),
                              par_annee={y: part_ic(tot[(y, True)], tot[(y, True)] + tot[(y, False)]) for y in ANNEES_PRIX})
    ecrire(f"{out}/controle_tribunaux_annee.csv", ["annee", "mois_couverts", "ventes_relevees_par_un_tiers", "part_retrouvee_dans_dvf", "ic95_bas", "ic95_haut", "part_remise_en_vente", "part_retrouvee_hors_remises_en_vente", "hors_remises_ic95_bas", "hors_remises_ic95_haut", "part_au_jour_d_audience_7_departements"], [[y, "janvier-septembre" if y == 2024 else "janvier-décembre", x["n"], x["part"], *x["ic"], x["remises_en_vente"], x["hors_remises"], *x["hors_remises_ic"], R["jour_audience"]["par_annee"][y]["part"]] for y, x in R["couverture"]["par_annee"].items()])
    test("les ventes relevées au tribunal se retrouvent dans DVF bien au-delà du hasard", R["controle_tribunaux"]["retrouvees"]["part"] > .7 and R["controle_tribunaux"]["hasard_un_jour_apres"] < .02)


def couverture(ventes, dvf, vol):
    """Part des ventes relevées au tribunal retrouvées dans la série : son évolution vient-elle de la base ou de la liste ?

    Une vente dont l'adresse revient dans la liste sous 400 jours (surenchère, réitération, report) est dite remise en
    vente : la première adjudication a pu être anéantie. Intervalles : audiences entières (tribunal et jour) tirées avec remise.
    Les reculs « corrigés » supposent que toute la variation du taux vient de la base ; les reculs bruts, qu'elle vient de la liste.
    """
    import numpy as np
    rng = np.random.default_rng(GRAINE)
    dates = collections.defaultdict(list)
    for v in ventes: dates[v[3]].append(v[0])
    E = [(j.year, org, j, (j.isoformat(), k) in dvf, any(0 < (z - j).days <= 400 for z in dates[cle])) for j, k, org, cle in ventes]
    def audiences(L):
        d = collections.defaultdict(lambda: [0, 0])
        for _, org, j, vu, _ in L: d[(org, j)][0] += vu; d[(org, j)][1] += 1
        return np.array(list(d.values()), float)
    def taux(v, tirage=False):
        q = (v[rng.integers(0, len(v), len(v))] if tirage else v).sum(0); return q[0] / q[1]
    ic = lambda s: [float(x) for x in np.percentile(s, [2.5, 97.5])]
    par, khi = {}, {}
    for y in ANNEES_PRIX:
        L = [e for e in E if e[0] == y]; H = [e for e in L if not e[4]]; a, h = audiences(L), audiences(H)
        par[y] = dict(n=len(L), part=taux(a), ic=ic([taux(a, True) for _ in range(1000)]), remises_en_vente=1 - len(H) / len(L),
                      n_hors_remises=len(H), hors_remises=taux(h), hors_remises_ic=ic([taux(h, True) for _ in range(1000)]))
    # la variation d'une année à l'autre dépasse-t-elle le hasard ?
    from scipy.stats import chi2
    for nom, t, c in (("toutes", "part", "ic"), ("hors_remises", "hors_remises", "hors_remises_ic")):
        w = {y: (3.92 / (x[c][1] - x[c][0])) ** 2 for y, x in par.items()}; m = sum(w[y] * par[y][t] for y in par) / sum(w.values())
        khi[nom] = float(chi2.sf(sum(w[y] * (par[y][t] - m) ** 2 for y in par), len(par) - 1))
    recul = {}
    for y1, y2 in (((2014,), (2019,)), ((2019,), (2023,)), ((2014,), (2023,)), ((2014, 2015), (2018, 2019)), ((2018, 2019), (2022, 2023)), ((2014, 2015), (2022, 2023))):
        brut = sum(vol[y] for y in y2) / len(y2) / (sum(vol[y] for y in y1) / len(y1)); x = dict(brut_pct=100 * (brut - 1))
        for nom, hors, constants in (("toutes", False, False), ("tribunaux_constants", False, True), ("hors_remises", True, False), ("hors_remises_tribunaux_constants", True, True)):
            P = [[e for e in E if e[0] in ys and not (hors and e[4])] for ys in (y1, y2)]
            if constants:      # tribunaux d'au moins dix ventes dans chaque période, même poids aux deux dates
                c1, c2 = (collections.Counter(e[1] for e in q) for q in P); poids = {t: c1[t] + c2[t] for t in c1 if min(c1[t], c2[t]) >= 10}
            else: poids = {None: 1}
            G = [{t: audiences([e for e in q if t is None or e[1] == t]) for t in poids} for q in P]
            f = lambda g, tir=False: sum(p * taux(g[t], tir) for t, p in poids.items()) / sum(poids.values())
            b = np.array([(f(G[0], True), f(G[1], True)) for _ in range(1000)]); r1, r2 = f(G[0]), f(G[1])
            x[nom] = dict(tribunaux=len(poids) if constants else None, taux=[r1, r2], ecart_ic=ic(b[:, 1] - b[:, 0]), recul_corrige_pct=100 * (brut * r1 / r2 - 1), ic=ic(100 * (brut * b[:, 0] / b[:, 1] - 1)))
        recul["-".join(map(str, y1)) + " a " + "-".join(map(str, y2))] = x
    R["couverture"] = dict(par_annee=par, p_variation_due_au_hasard=khi, recul=recul)


def periodes(parmois):
    """Comptages de périodes citées dans le texte."""
    N = lambda a, b: sum(n for m, n in parmois.items() if a <= m <= b)
    R["periodes"] = dict(annee_2019=N("2019-01", "2019-12"), juillet_2020_juin_2021=N("2020-07", "2021-06"),
                         S2_2019=N("2019-07", "2019-12"), S2_2021=N("2021-07", "2021-12"))


# ------------------------------------------------------------------------------------------------
# 3 à 5. Prix au m² adjugé rapporté au prix local
# ------------------------------------------------------------------------------------------------
def charger_mono(src, y, cache):
    """DVF+, mutations d'un seul logement sans local d'activité, ventes ordinaires et adjudications."""
    import numpy as np
    c = f"{cache}/mono_{y}.npz" if cache else None
    if c and os.path.exists(c):
        z = np.load(c); return {k: z[k] for k in z.files}
    adj, com, typ, pm, s, prix, mois, dpd = [], [], [], [], [], [], [], []
    with gzip.open(f"{src}/dvfplus/mono_{y}.csv.gz", "rt", encoding="utf-8-sig", newline="") as f:
        rd = csv.reader(f, delimiter=";"); i = {k: n for n, k in enumerate(next(rd))}
        for r in rd:
            nat = r[i["libnatmut"]]
            if nat not in ("Vente", "Adjudication") or r[i["nblocact"]] != "0": continue
            c1 = r[i["l_codinsee"]]
            if not c1 or "," in c1 or not r[i["valeurfonc"]] or not r[i["sbati"]]: continue
            v, u = float(r[i["valeurfonc"]]), float(r[i["sbati"]])
            if v < PRIX_MIN or u < SURFACE_MIN: continue
            adj.append(nat[0] == "A"); com.append(c1); typ.append(r[i["nblocmai"]] == "1"); pm.append(v / u); s.append(u); prix.append(v)
            mois.append(int(r[i["datemut"]][5:7])); dpd.append(r[i["nblocdep"]] != "0")
    d = dict(adj=np.array(adj), com=np.array(com, "U5"), maison=np.array(typ), pm=np.array(pm), surf=np.array(s), prix=np.array(prix), mois=np.array(mois, "i1"), dep=np.array(dpd))
    if c: np.savez(c, **d)
    return d


def rapport_commune(src, out, cache):
    import numpy as np
    print("Rapport au prix de la commune", flush=True)
    tout, XX, XY, garde = [], np.zeros((2, 2)), np.zeros(2), []
    res, profil = {}, {}
    for y in ANNEES_PRIX:
        d = charger_mono(src, y, cache)
        ok = (d["pm"] >= BORNE_PM2[0]) & (d["pm"] <= BORNE_PM2[1])
        A, V = d["adj"] & ok, ~d["adj"] & ok
        cle = np.char.add(d["com"], np.where(d["maison"], "M", "A"))
        u, g = np.unique(cle, return_inverse=True)
        # médiane des ventes ordinaires par commune et type
        idx = np.where(V)[0]; o = idx[np.lexsort((d["pm"][idx], g[idx]))]
        n = np.bincount(g[o], minlength=len(u)); deb = np.cumsum(n) - n
        med = np.full(len(u), np.nan)
        k = np.where(n >= MIN_REF)[0]
        med[k] = (d["pm"][o[deb[k] + (n[k] - 1) // 2]] + d["pm"][o[deb[k] + n[k] // 2]]) / 2
        a = np.where(A & (n[g] >= MIN_REF))[0]
        r = d["pm"][a] / med[g[a]]
        # sans borner les adjudications, pour mesurer l'effet de la borne
        a2 = np.where(d["adj"] & (n[g] >= MIN_REF))[0]; r2 = d["pm"][a2] / med[g[a2]]
        dep = np.array([c[:3] if c[:2] == "97" else c[:2] for c in d["com"][a]])
        mai = d["maison"][a]
        res[y] = dict(adjudications_un_logement=int(d["adj"].sum()), hors_bornes=int((d["adj"] & ~ok).sum()), comparees=len(a), ventes_reference=int(V.sum()),
                      quartiles=q3(r), ic=ic_grappes(r, d["com"][a]), sous_50=float((r < .5).mean()), egal_ou_plus=float((r >= 1).mean()), sans_bornes=float(np.median(r2)),
                      maison=dict(n=int(mai.sum()), mediane=float(np.median(r[mai])), ic=ic_grappes(r[mai], d["com"][a][mai])),
                      appartement=dict(n=int((~mai).sum()), mediane=float(np.median(r[~mai])), ic=ic_grappes(r[~mai], d["com"][a][~mai])))
        tout.append(dict(y=np.full(len(a), y), r=r, com=d["com"][a], dep=dep, mai=mai, ref=med[g[a]], prix=d["prix"][a], surf=d["surf"][a], pm=d["pm"][a]))
        # régression log(prix au m²) ~ adjudication + log(surface), effet fixe commune x type x année
        m = ok; gm = g[m]; cnt = np.bincount(gm, minlength=len(u)).astype(float); cnt[cnt == 0] = 1
        dem = lambda z: z - (np.bincount(gm, z, minlength=len(u)) / cnt)[gm]
        Y = dem(np.log(d["pm"][m])); X = np.c_[dem(d["adj"][m].astype(float)), dem(np.log(d["surf"][m]))]
        xx, xy = X.T @ X, X.T @ Y
        def grappes(X, Y, b, c, xx):
            e = (Y - X @ b)[:, None] * X; uc, gc = np.unique(c, return_inverse=True)
            S = np.c_[np.bincount(gc, e[:, 0]), np.bincount(gc, e[:, 1])]
            return uc, S
        b = np.linalg.solve(xx, xy); uc, S = grappes(X, Y, b, d["com"][m], xx)
        se = math.sqrt((np.linalg.inv(xx) @ (S.T @ S) @ np.linalg.inv(xx))[0, 0] * len(uc) / (len(uc) - 1))
        res[y]["regression"] = dict(n=int(m.sum()), effet_pct=100 * (math.exp(b[0]) - 1), ic=[100 * (math.exp(b[0] + s * 1.96 * se) - 1) for s in (-1, 1)])
        if y in ANNEES_PRIX:
            XX += xx; XY += xy; garde.append((X.astype("f4"), Y.astype("f4"), d["com"][m]))
        # profil des biens
        profil[y] = {}
        for nom, t in (("maison", d["maison"]), ("appartement", ~d["maison"])):
            for qui, z in (("adjuge", d["adj"]), ("ordinaire", ~d["adj"])):
                w = z & t
                profil[y][f"{nom}_{qui}"] = dict(n=int(w.sum()), surface=q3(d["surf"][w]), prix=q3(d["prix"][w]), prix_m2=q3(d["pm"][w]), avec_dependance=float(d["dep"][w].mean()))
        profil[y]["part_maisons_adjuge"] = float(d["maison"][d["adj"]].mean()); profil[y]["part_maisons_ordinaire"] = float(d["maison"][~d["adj"]].mean())
        print(" ", y, len(a), "comparées", flush=True)
    # régression groupée 2014-2024, erreurs groupées par commune
    b = np.linalg.solve(XX, XY); S = collections.defaultdict(lambda: np.zeros(2))
    for X, Y, c in garde:
        e = (Y - X @ b)[:, None] * X; uc, gc = np.unique(c, return_inverse=True)
        s0, s1 = np.bincount(gc, e[:, 0]), np.bincount(gc, e[:, 1])
        for k, x in enumerate(uc): S[x] += (s0[k], s1[k])
    M = np.array(list(S.values())); inv = np.linalg.inv(XX); se = math.sqrt((inv @ (M.T @ M) @ inv)[0, 0] * len(M) / (len(M) - 1))
    R["regression_2014_2024"] = dict(n=sum(len(x[1]) for x in garde), effet_pct=100 * (math.exp(b[0]) - 1), ic=[100 * (math.exp(b[0] + s * 1.96 * se) - 1) for s in (-1, 1)])
    garde.clear()
    R["rapport_commune"] = res; R["profil"] = profil
    T = {k: np.concatenate([t[k] for t in tout]) for k in tout[0]}
    p = T["y"] <= 2024
    R["rapport_commune_2014_2024"] = dict(n=int(p.sum()), quartiles=q3(T["r"][p]), ic=ic_grappes(T["r"][p], T["com"][p]), sous_50=part_ic(int((T["r"][p] < .5).sum()), int(p.sum())), egal_ou_plus=part_ic(int((T["r"][p] >= 1).sum()), int(p.sum())))
    def ecart(y1, y2):
        a, b = T["y"] == y1, T["y"] == y2
        return ecart_ic(T["r"][a], T["com"][a], T["r"][b], T["com"][b])
    R["ecarts_annees"] = {f"{a}-{b}": ecart(a, b) for a, b in ((2014, 2024), (2017, 2021), (2021, 2023), (2023, 2024), (2019, 2021))}
    # niveau de prix local : quartiles de communes-types de l'année, pour neutraliser la hausse des prix
    niv = {}
    for nom, ys in (("2014-2024", range(2014, 2025)), ("2014-2019", range(2014, 2020)), ("2021-2024", range(2021, 2025))):
        z = np.isin(T["y"], list(ys)); niv[nom] = []
        for lo, hi in ((0, 1000), (1000, 1500), (1500, 2000), (2000, 3000), (3000, 4000), (4000, 6000), (6000, 1e9)):
            w = z & (T["ref"] >= lo) & (T["ref"] < hi)
            niv[nom].append(dict(de=lo, a=None if hi > 1e8 else hi, n=int(w.sum()), quartiles=q3(T["r"][w]), ic=ic_grappes(T["r"][w], T["com"][w]), sous_50=float((T["r"][w] < .5).mean())))
    R["niveau_prix_commune"] = niv
    ecrire(f"{out}/rapport_commune_annee.csv", ["annee", "etat", "adjudications_comparees", "q1", "mediane", "q3", "ic95_bas", "ic95_haut", "mediane_maisons", "mediane_appartements", "part_sous_50pct", "part_100pct_ou_plus", "regression_ecart_pct", "regression_ic95_bas", "regression_ic95_haut", "ventes_de_reference"],
           [[y, ETAT[y], x["comparees"], *x["quartiles"], *x["ic"], x["maison"]["mediane"], x["appartement"]["mediane"], x["sous_50"], x["egal_ou_plus"], x["regression"]["effet_pct"], *x["regression"]["ic"], x["ventes_reference"]] for y, x in res.items()])
    ecrire(f"{out}/profil_logements_annee.csv", ["annee", "bien", "effectif", "surface_mediane_m2", "prix_median_eur", "prix_m2_median_eur", "part_avec_dependance"],
           [[y, k, x["n"], x["surface"][1], x["prix"][1], x["prix_m2"][1], x["avec_dependance"]] for y, d in profil.items() for k, x in d.items() if isinstance(x, dict)])
    test("rapports médians entre 0,5 et 0,8 chaque année", all(.5 < x["quartiles"][1] < .8 for x in res.values()))
    test("quartiles ordonnés et médiane dans son intervalle", all(x["quartiles"][0] < x["ic"][0] <= x["quartiles"][1] <= x["ic"][1] < x["quartiles"][2] for x in res.values()))


def charger_geo(src, cache):
    """DVF géolocalisées : une ligne par mutation d'un seul logement, sans local d'activité."""
    import numpy as np
    c = f"{cache}/geo.npz" if cache else None
    if c and os.path.exists(c):
        R["sources_geo"] = json.load(open(f"{cache}/geo.json")); z = np.load(c); return {k: z[k] for k in z.files}
    L = []
    def finir(lig):
        r0 = lig[0]
        if r0[1] not in ("Vente", "Adjudication") or not r0[2]: return
        loc, dpd, par = {}, False, set()
        for r in lig:
            par.add(r[4])
            if r[3] in ("1", "2"): loc[(r[3], r[5].split(".")[0], r[4], r[6], r[7])] = r
            elif r[3] == "3": dpd = True
            elif r[3] == "4": return
        if len(loc) != 1: return
        r = next(iter(loc.values()))
        if not r[5]: return
        s = float(r[5]); v = sum({x[12]: float(x[2] or 0) for x in lig}.values())     # prix de toutes les dispositions
        if s < SURFACE_MIN or v < PRIX_MIN: return
        L.append((r0[1][0] == "A", dt.date.fromisoformat(r0[0]).toordinal(), r[8], r[3] == "1", s, float(r[9] or 0), v, float(r[10] or "nan"), float(r[11] or "nan"), dpd, r[4], r[6], len(par)))
    empreintes = {}
    for nom in (GEO_S1, *FICHIERS_ETALAB):
        if nom == "full-2026-s1.csv.gz": continue      # aucune mutation de 2026 n'est utilisée dans les comparaisons
        flux = Flux(src, nom)
        with io.TextIOWrapper(gzip.GzipFile(fileobj=io.BufferedReader(flux, 1 << 20)), encoding="utf-8-sig", newline="") as f:
            rd = csv.reader(f, delimiter=";" if nom == GEO_S1 else ","); i = {k: n for n, k in enumerate(next(rd))}
            K = [i[k] for k in ("date_mutation", "nature_mutation", "valeur_fonciere", "code_type_local", "id_parcelle", "surface_reelle_bati", "lot1_numero", "adresse_numero", "com_code" if nom == GEO_S1 else "code_commune", "nombre_pieces_principales", "longitude", "latitude", "numero_disposition")]
            grp = collections.defaultdict(list); kid, kn = i["id_mutation"], i["nature_mutation"]; n = 0
            for r in rd:
                n += 1
                if r[kn] in ("Vente", "Adjudication"):
                    g = grp[r[kid]]; x = tuple(sys.intern(r[k]) for k in K)
                    if x not in g: g.append(x)
        for lig in grp.values(): finir(lig)
        empreintes[nom] = dict(sha256=flux.h.hexdigest(), lignes=n); print("  geo", nom, n, "lignes", len(L), "logements", flush=True); del grp
    if cache: json.dump(empreintes, open(f"{cache}/geo.json", "w"))
    R["sources_geo"] = empreintes
    z = list(zip(*L)); del L
    d = dict(adj=np.array(z[0]), jour=np.array(z[1], "i4"), com=np.array(z[2], "U5"), maison=np.array(z[3]), surf=np.array(z[4]), pieces=np.array(z[5], "i2"), prix=np.array(z[6]), lon=np.array(z[7]), lat=np.array(z[8]), dep=np.array(z[9]), par=np.array(z[10], "U14"), lot=np.array(z[11], "U8"), npar=np.array(z[12], "i4"))
    if c: np.savez(c, **d)
    return d


def rapport_voisins(src, out, cache):
    import numpy as np
    from scipy.spatial import cKDTree
    print("Rapport au prix des ventes voisines", flush=True)
    d = charger_geo(src, cache)
    pm = d["prix"] / d["surf"]; an = np.array([dt.date.fromordinal(int(j)).year for j in range(d["jour"].min(), d["jour"].max() + 1)])[d["jour"] - d["jour"].min()]
    ok = (pm >= BORNE_PM2[0]) & (pm <= BORNE_PM2[1]) & ~np.isnan(d["lon"]) & ~np.isnan(d["lat"])
    la, lo = np.radians(d["lat"]), np.radians(d["lon"])
    XYZ = 6371.0 * np.c_[np.cos(la) * np.cos(lo), np.cos(la) * np.sin(lo), np.sin(la)]   # corde ~ distance à 2 km près du millimètre
    R["voisins_effectifs"] = {int(y): dict(un_logement=int((d["adj"] & (an == y)).sum()), localisees_dans_bornes=int((d["adj"] & ok & (an == y)).sum())) for y in range(2021, 2025)}
    lignes = []
    for t in (True, False):
        v = np.where(ok & ~d["adj"] & (d["maison"] == t))[0]; arbre = cKDTree(XYZ[v]); a = np.where(ok & d["adj"] & (d["maison"] == t))[0]
        for i0 in range(0, len(a), 200):
            for i, vois in zip(a[i0:i0 + 200], arbre.query_ball_point(XYZ[a[i0:i0 + 200]], 2.0)):
                w = v[np.array(vois, int)]
                w = w[(np.abs(d["jour"][w] - d["jour"][i]) <= 365) & (np.abs(d["surf"][w] - d["surf"][i]) <= .4 * d["surf"][i])]
                dist = np.linalg.norm(XYZ[w] - XYZ[i], axis=1); x = [i]
                for ray in (.5, 1., 2.):
                    z = w[dist <= ray]; x += [len(z), float(np.median(pm[z])) if len(z) >= MIN_REF else np.nan]
                z = w[(dist <= 1) & (d["dep"][w] == d["dep"][i])]; x.append(float(np.median(pm[z])) if len(z) >= MIN_REF else np.nan)
                lignes.append(x)
    Z = np.array(lignes); i = Z[:, 0].astype(int); y = an[i]; p = y <= 2024
    com = d["com"][i]; dep = np.array([c[:3] if c[:2] == "97" else c[:2] for c in com]); mai = d["maison"][i]
    def resume(r, w):
        w = w & ~np.isnan(r); n = int(w.sum())
        return dict(n=n, quartiles=q3(r[w]), ic=ic_grappes(r[w], com[w]), sous_50=part_ic(int((r[w] < .5).sum()), n), egal_ou_plus=part_ic(int((r[w] >= 1).sum()), n), sous_tiers=float((r[w] < 1 / 3).mean()))
    r5, r1, r2, rd = pm[i] / Z[:, 2], pm[i] / Z[:, 4], pm[i] / Z[:, 6], pm[i] / Z[:, 7]
    V = R["rapport_voisins"] = {"1km": resume(r1, p), "500m": resume(r5, p), "2km": resume(r2, p), "1km_meme_dependance": resume(rd, p),
        "maison": resume(r1, p & mai), "appartement": resume(r1, p & ~mai), "par_annee": {int(k): resume(r1, y == k) for k in range(2021, 2025)}}
    # mêmes adjudications aux trois rayons : l'écart ne vient plus de l'échantillon
    c = p & ~np.isnan(r5) & ~np.isnan(r1) & ~np.isnan(r2)
    V["memes_biens_trois_rayons"] = dict(n=int(c.sum()), r500=float(np.median(r5[c])), r1000=float(np.median(r1[c])), r2000=float(np.median(r2[c])))
    b0, b1 = (~np.isnan(r1) & np.isin(y, k) for k in ((2021, 2022), (2023, 2024)))
    V["2021_22-2023_24"] = dict(ecart_ic(r1[b0], com[b0], r1[b1], com[b1]), medianes=[float(np.median(r1[b0])), float(np.median(r1[b1]))], n=[int(b0.sum()), int(b1.sum())])
    V["paris-france"] = ecart_ic(r1[p & ~np.isnan(r1) & (dep != "75")], com[p & ~np.isnan(r1) & (dep != "75")], r1[p & ~np.isnan(r1) & (dep == "75")], com[p & ~np.isnan(r1) & (dep == "75")])
    ref = Z[:, 4]; V["niveau_prix"] = []; V["niveau_prix_type"] = {}
    tr = ((0, 1500), (1500, 3000), (3000, 5000), (5000, 1e9))
    for a, b in tr:
        w = p & (ref >= a) & (ref < b); V["niveau_prix"].append(dict(de=a, a=None if b > 1e8 else b, **resume(r1, w)))
    for nom, m in (("maison", mai), ("appartement", ~mai)):
        V["niveau_prix_type"][nom] = [dict(de=a, n=int((p & m & (ref >= a) & (ref < b)).sum()), mediane=float(np.median(r1[p & m & (ref >= a) & (ref < b)]))) for a, b in tr]
    # le gradient existe-t-il à l'intérieur des départements ? pente dans chaque département, puis moyenne
    w = p & ~np.isnan(r1); lx, ly = np.log(ref[w]), np.log(r1[w]); ud, g = np.unique(dep[w], return_inverse=True); n = np.bincount(g)
    dx, dy = lx - (np.bincount(g, lx) / n)[g], ly - (np.bincount(g, ly) / n)[g]; b = float(dx @ dy / (dx @ dx)); e = np.bincount(g, dx * (dy - b * dx)); se = math.sqrt((e ** 2).sum()) / (dx @ dx)
    V["pente_intra_departement"] = dict(elasticite=b, ic=[b - 1.96 * se, b + 1.96 * se], n=int(w.sum()))
    D = {k: resume(r1, p & (dep == k)) for k in ud if (p & (dep == k) & ~np.isnan(r1)).sum() >= MIN_PUB}
    V["departements"] = D
    ecrire(f"{out}/rapport_departement.csv", ["departement", "adjudications_comparees_2021_2024", "q1", "mediane", "q3", "ic95_bas", "ic95_haut", "part_sous_50pct", "part_100pct_ou_plus", "effectif_moins_de_100"], [[k, x["n"], *x["quartiles"], *x["ic"], x["sous_50"]["part"], x["egal_ou_plus"]["part"], "oui" if x["n"] < 100 else "non"] for k, x in D.items()])
    ecrire(f"{out}/rapport_niveau_prix.csv", ["prix_voisin_min_eur_m2", "prix_voisin_max_eur_m2", "adjudications", "q1", "mediane", "q3", "ic95_bas", "ic95_haut"], [[x["de"], x["a"], x["n"], *x["quartiles"], *x["ic"]] for x in V["niveau_prix"]])
    test("effectifs croissants avec le rayon", V["500m"]["n"] < V["1km"]["n"] < V["2km"]["n"], [V[k]["n"] for k in ("500m", "1km", "2km")])
    test("rapports des départements entre 0,3 et 1", all(.3 < x["quartiles"][1] < 1 for x in D.values()), len(D))
    # pièces
    R["pieces"] = {}
    for nom, m in (("maison", d["maison"]), ("appartement", ~d["maison"])):
        for qui, q in (("adjuge", d["adj"]), ("ordinaire", ~d["adj"])):
            w = m & q & (an <= 2024) & (d["pieces"] > 0); n = int(w.sum())
            R["pieces"][f"{nom}_{qui}"] = dict(n=n, **{str(k): float((d["pieces"][w] == k).mean()) for k in range(1, 5)}, **{"5_ou_plus": float((d["pieces"][w] >= 5).mean())})
    reventes(d, an, pm, ok, XYZ, out)


def reventes(d, an, pm, ok, XYZ, out):
    """Même logement vendu deux fois : même parcelle, même type, même surface et, en copropriété, même premier lot."""
    import numpy as np
    print("Reventes", flush=True)
    fin = dt.date(2025, 12, 31).toordinal()         # au-delà, les ventes ordinaires ne sont pas toutes publiées
    H = 730                                          # 24 mois de recul pour chaque adjudication
    w = np.where((d["npar"] == 1) & (d["maison"] | (d["lot"] != "")))[0]
    cle = collections.defaultdict(list)
    for i in w[np.argsort(d["jour"][w], kind="stable")]:
        cle[(d["par"][i], bool(d["maison"][i]), float(d["surf"][i]), "" if d["maison"][i] else d["lot"][i])].append(i)
    # prix de la commune : médiane des ventes ordinaires, même type et même année, dix ventes au moins
    v = np.where(ok & ~d["adj"])[0]
    codes = np.char.add(np.char.add(d["com"], np.where(d["maison"], "M", "A")), an.astype("U4"))
    u, g = np.unique(codes, return_inverse=True); o = v[np.lexsort((pm[v], g[v]))]
    n = np.bincount(g[o], minlength=len(u)); deb = np.cumsum(n) - n; med = np.full(len(u), np.nan); q = np.where(n >= MIN_REF)[0]
    med[q] = pm[o[deb[q] + n[q] // 2]]; local = pm / med[g]
    paires = {"adjuge": [], "ordinaire": [], "ordinaire_sous_65pct": []}; base = collections.Counter()
    for l in cle.values():
        for a, i in enumerate(l):
            if d["jour"][i] > fin - H: continue
            qui = ["adjuge"] if d["adj"][i] else ["ordinaire"] + (["ordinaire_sous_65pct"] if local[i] < .65 else [])
            for x in qui: base[x] += 1; base[(x, int(an[i]))] += 1
            suite = next((k for k in l[a + 1:] if d["jour"][k] != d["jour"][i]), None)
            if suite is not None and d["jour"][suite] - d["jour"][i] <= H and not d["adj"][suite]:
                for x in qui: paires[x].append((i, suite))
    res = {}
    for x, p in paires.items():
        i, k = np.array(p).T; j = d["jour"][k] - d["jour"][i]
        res[x] = dict(nombre_revendus=len(p), revendus_24_mois=part_ic(len(p), base[x]), revendus_12_mois=float((j <= 365).sum() / base[x]),
                      par_annee_achat={y: part_ic(int((an[i] == y).sum()), base[(x, y)]) for y in (2021, 2022, 2023)}, jours=q3(j))
        if x != "ordinaire":      # niveau par rapport à la commune, à l'achat puis à la revente, sur les mêmes logements
            z = ~np.isnan(local[i]) & ~np.isnan(local[k]); c = d["com"][i][z]; a, b = local[i][z], local[k][z]
            res[x]["niveau_commune"] = dict(n=int(z.sum()), achat=float(np.median(a)), achat_ic=ic_grappes(a, c), revente=float(np.median(b)), revente_ic=ic_grappes(b, c))
    R["reventes"] = res
    ecrire(f"{out}/reventes.csv", ["groupe", "logements_suivis", "revendus_24_mois", "part_revendue", "ic95_bas", "ic95_haut", "delai_median_jours", "logements_compares_a_la_commune", "niveau_achat", "niveau_achat_ic95_bas", "niveau_achat_ic95_haut", "niveau_revente", "niveau_revente_ic95_bas", "niveau_revente_ic95_haut"],
           [[x, r["revendus_24_mois"]["n"], r["nombre_revendus"], r["revendus_24_mois"]["part"], *r["revendus_24_mois"]["ic"], r["jours"][1],
             *((lambda m: [m["n"], m["achat"], *m["achat_ic"], m["revente"], *m["revente_ic"]])(r["niveau_commune"]) if "niveau_commune" in r else [None] * 7)] for x, r in res.items()])
    test("reventes : effectif suffisant", res["adjuge"]["nombre_revendus"] > 1000)


# ------------------------------------------------------------------------------------------------
def controler_publication(out):
    """Relit ce qui sera publié : seuil de 30 ventes, 2025 absente des ventilations."""
    faibles = []
    def parcourir(x, chemin):
        if isinstance(x, dict):
            if any(x.get(k) is not None for k in ("quartiles", "mediane", "prix", "achat", "ecart")):
                n = x.get("n_prix", x.get("n", x.get("comparees", x.get("adjudications"))))
                if n is not None and (min(n) if isinstance(n, list) else n) < MIN_PUB: faibles.append(chemin)
            for k, v in x.items(): parcourir(v, f"{chemin}/{k}")
        elif isinstance(x, list):
            for k, v in enumerate(x): parcourir(v, f"{chemin}/{k}")
    parcourir(R, "")
    test("resultats.json : aucun prix ni rapport sous 30 ventes", not faibles, ", ".join(faibles))
    lire = lambda f: list(csv.DictReader(open(f"{out}/{f}.csv", encoding="utf-8")))
    effectif = {"types_annee": "adjudications", "profil_logements_annee": "effectif", "rapport_departement": "adjudications_comparees_2021_2024",
                "rapport_niveau_prix": "adjudications", "rapport_commune_annee": "adjudications_comparees", "volumes_annee": "adjudications"}
    faibles = [(f, i) for f, c in effectif.items() for i, l in enumerate(lire(f)) if int(l[c]) < MIN_PUB and any(v for k, v in l.items() if k.startswith(("prix_q", "prix_med", "prix_m2", "q1", "med", "q3")))]
    test("CSV : aucun prix ni rapport sous 30 ventes", not faibles, faibles or "")
    ventil = ["volumes_departement_annee", "volumes_region_annee", "types_annee", "profil_logements_annee", "volumes_mois", "rapport_commune_annee"]
    test("2025 absente des ventilations", not any("2025" in l or str(l.get("annee", l.get("mois", "")))[:4] == "2025" for f in ventil for l in lire(f)))
    test("2025 signalée incomplète dans les séries nationales", all("incomplète" in l["etat"] for f in ("volumes_annee", "volumes_trimestre", "volumes_trimestre_retard") for l in lire(f) if l["annee"] == "2025"))
    prix_2025 = []
    def chercher(x, chemin, dans):
        if isinstance(x, dict):
            for k, v in x.items():
                d = dans or str(k) == "2025"
                if d and re.search("prix|montant|quartile|mediane|part|rapport|regression|ic$|surface", str(k)): prix_2025.append(f"{chemin}/{k}")
                chercher(v, f"{chemin}/{k}", d)
    chercher(R, "", False)
    test("resultats.json : 2025 sans prix, montant, part ni rapport", not prix_2025, ", ".join(prix_2025))
    test("trimestres = années", all(sum(int(l["adjudications"]) for l in lire("volumes_trimestre") if l["annee"] == a["annee"]) == int(a["adjudications"]) for a in lire("volumes_annee")))
    test("aucun rapport prix de revente / prix d'achat", not re.search("rapport_prix|revente_sur|moins_cher", json.dumps(R["reventes"]) + open(f"{out}/reventes.csv").read()))


# ------------------------------------------------------------------------------------------------
def calculer(src, out, cache=None):
    os.makedirs(out, exist_ok=True)
    if cache: os.makedirs(cache, exist_ok=True)
    R["sources"] = {f"{d}/{f}": empreinte(f"{src}/{d}/{f}") for d in ("dgfip", "dvfplus", "tribunaux") for f in sorted(os.listdir(f"{src}/{d}")) if f.endswith((".zip", ".csv", ".gz", ".json"))}
    volumes(src, out)
    sauver(out)
    rapport_commune(src, out, cache)
    sauver(out)
    rapport_voisins(src, out, cache)
    controler_publication(out)
    sauver(out)
    rates = [t for t in TESTS if not t["ok"]]
    print(f"{len(TESTS)} contrôles, {len(rates)} en échec")
    sys.exit(1 if rates else 0)


def sauver(out):
    R["tests"] = TESTS
    with open(f"{out}/resultats.json", "w", encoding="utf-8") as f:
        json.dump(R, f, ensure_ascii=False, indent=1, default=float)


if __name__ == "__main__":
    if len(sys.argv) >= 3 and sys.argv[1] == "telecharger":
        telecharger(sys.argv[2])
    elif len(sys.argv) >= 4 and sys.argv[1] == "calculer":
        calculer(*sys.argv[2:5])
    else:
        sys.exit(__doc__)
