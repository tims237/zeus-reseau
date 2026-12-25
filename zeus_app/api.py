"""B11 API : donner la photo du réseau à qui la demande.

L'API ne parle jamais au réseau. Elle garde en mémoire la dernière photo prise par le
collecteur, et la renvoie instantanément. Une tâche de fond reprend une photo à
intervalle régulier.

À chaque nouvelle photo, la mémoire :
1. la compare à la précédente (B3), et corrèle les événements en incidents ;
2. range les nouveaux incidents dans un registre : une panne y reste tant qu'elle n'est
   pas résolue, même si plus rien ne change entre deux photos ;
3. vérifie, pour chaque incident ouvert, si la nouvelle photo montre la panne réparée ;
   si oui, elle le ferme (clos_le) et le range dans l'historique.

La route /carte calcule les positions de la carte (zeus_app/carte.py). La mémoire garde les
cases déjà données, pour qu'un site ou un équipement ne change pas de place d'une photo à l'autre.

La page web de la carte (dossier web/) est servie à la racine « / », après toutes les routes.
"""

import asyncio
import logging
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path
from typing import Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Response
from fastapi.staticfiles import StaticFiles

from briques.b03_supervision import comparer, etat_initial, verifier_seuils
from zeus_app.analyse import EtatAnalyse, SuiviAnalyse, evaluer_analyse
from zeus_app.carte import PositionsMemorisees, construire_carte
from zeus_app.collecte import Progression
from zeus_app.corrections import CHAMPS, CorrectionEmplacement, Corrections
from zeus_app.correlation import correler
from zeus_core.modeles import (
    Carte,
    EmplacementDetaille,
    Equipement,
    EtatReseau,
    Incident,
    Intervention,
    Lien,
)

journal = logging.getLogger("zeus_app.api")

# Les fichiers de la page web (HTML, CSS, JavaScript), à côté de ce module.
DOSSIER_WEB = Path(__file__).parent / "web"

SEUIL_CPU = 85  # en %, les mêmes seuils pour ouvrir et pour fermer un incident « lent »
SEUIL_LATENCE_MS = 120
MAX_LIENS_PAR_EQUIPEMENT = (
    256  # et par équipement : un seul voisin bavard ne prend pas toute la place
)
MAX_LIENS_CONNUS = 2000  # plafond de câbles gardés en mémoire : un LLDP fou ne la remplit pas


class Memoire:
    """Garde la dernière photo du réseau, les incidents ouverts, et l'historique."""

    def __init__(self, racine: str, corrections: Corrections | None = None) -> None:
        self.racine = racine  # l'équipement d'où part la supervision, pour la corrélation
        self.corrections = corrections or Corrections()  # sans fichier : mémoire seulement
        self.brute: EtatReseau | None = None  # la dernière photo AVANT les corrections
        self.derniere: EtatReseau | None = None  # None tant qu'aucune photo n'a réussi
        # Tous les câbles déjà vus par LLDP (clé : les deux bouts, sans ordre). Un câble de
        # cette liste que LLDP ne voit plus est « coupé » : il reste sur la carte, en rouge.
        self.liens_connus: dict[frozenset[tuple[str, str]], Lien] = {}
        # Le registre : identifiant de l'incident -> incident. Un dictionnaire, pour
        # retrouver tout de suite si une panne est déjà notée.
        self.incidents: dict[str, Incident] = {}
        self.historique: list[Incident] = []  # les incidents fermés, du plus ancien au plus récent
        # Les demandes d'informaticien : id de l'incident -> intervention (une par incident).
        self.interventions: dict[str, Intervention] = {}
        # Les cases déjà données aux sites et aux équipements : elles rendent la carte stable.
        self.positions = PositionsMemorisees()

    def recevoir(self, nouvelle: EtatReseau) -> None:
        """Range une nouvelle photo, et met à jour le registre des incidents."""
        self.brute = nouvelle
        nouvelle = self.corrections.appliquer(nouvelle)  # les corrections à la main passent devant
        nouvelle, liens_a_correler = self._garder_les_cables(nouvelle)
        if self.derniere is None:
            # Première photo : rien à comparer, on ne retient que les indices solides (voir B3).
            evenements = etat_initial(nouvelle.releves, nouvelle.liens) + verifier_seuils(
                nouvelle.releves, SEUIL_CPU, SEUIL_LATENCE_MS
            )
            for incident in correler(
                evenements, liens_a_correler, self.racine, nouvelle.horodatage
            ):
                self._ouvrir(incident)
        else:
            # Les événements : ce qui a changé depuis la photo précédente, et ce qui
            # dépasse un seuil sur la nouvelle.
            evenements = comparer(self.derniere.releves, nouvelle.releves) + verifier_seuils(
                nouvelle.releves, SEUIL_CPU, SEUIL_LATENCE_MS
            )
            for incident in correler(
                evenements, liens_a_correler, self.racine, nouvelle.horodatage
            ):
                # Déjà dans le registre (même id) : on garde l'ancien, et son heure
                # d'ouverture. Sinon, on l'ajoute.
                self._ouvrir(incident)

        # Les pannes réparées : on regarde l'ÉTAT de la nouvelle photo, et pas seulement les
        # événements « port_up » ou « joignable », qu'on aurait pu rater (redémarrage…).
        # list(...) : on fait une copie, car on retire des incidents pendant la boucle.
        for identifiant, incident in list(self.incidents.items()):
            if est_resolu(incident, nouvelle):
                ferme = incident.model_copy(update={"clos_le": nouvelle.horodatage})
                self.historique.append(ferme)
                demande = self.interventions.get(identifiant)
                if demande is not None:  # la panne est réglée : la demande est close
                    self.interventions[identifiant] = demande.model_copy(update={"statut": "close"})
                del self.incidents[identifiant]
        # Limite connue : on ferme dès la première photo en bon état. Plus tard (phase 3),
        # on attendra plusieurs photos de suite, et la vérification avant clôture.

        self.derniere = nouvelle

    def _garder_les_cables(self, photo: EtatReseau) -> tuple[EtatReseau, list[Lien]]:
        """Retient les câbles vus, et marque « coupé » ceux que LLDP ne voit plus.

        Renvoie la photo avec ses câbles coupés (pour la carte) et la liste à donner à la
        corrélation : les câbles vivants, plus les coupés dont les deux bouts répondent. Si un
        bout est muet, c'est la panne de l'équipement qui explique, pas un incident de câble.
        """
        vus = {_cle_lien(lien) for lien in photo.liens}
        ports_lus = {(r.equipement_id, p) for r in photo.releves for p in r.interfaces}
        for lien in photo.liens:
            bouts = {(lien.equipement_a, lien.interface_a), (lien.equipement_b, lien.interface_b)}
            # On ne retient qu'un câble crédible : ses deux ports existent vraiment chez leurs
            # équipements (lus par SNMP), ce qui écarte un voisin LLDP inventé ou mal écrit.
            if not bouts <= ports_lus:
                continue
            if lien.equipement_a == lien.equipement_b:
                continue  # un câble d'un équipement à lui-même : pas crédible
            cle = _cle_lien(lien)
            # D'abord on vérifie que le nouveau câble sera retenu (plafonds) : on n'oublie un
            # ancien câble qu'ensuite, et jamais un câble que cette même photo voit encore.
            anciennes = [c for c in self.liens_connus if c & bouts and c != cle and c not in vus]
            deja = sum(
                1
                for c in self.liens_connus
                if c != cle
                and c not in anciennes
                and {e for e, _ in c} & {lien.equipement_a, lien.equipement_b}
            )
            if cle not in self.liens_connus and (
                len(self.liens_connus) - len(anciennes) >= MAX_LIENS_CONNUS
                or deja >= MAX_LIENS_PAR_EQUIPEMENT
            ):
                journal.warning("Trop de câbles mémorisés : un nouveau câble n'est pas retenu")
                continue
            for ancienne in anciennes:  # un port n'a qu'un voisin : le nouveau remplace l'ancien
                journal.warning("Un port a changé de voisin : l'ancien câble est oublié")
                del self.liens_connus[ancienne]
            self.liens_connus[cle] = lien
        presents = {e.id for e in photo.equipements} | {r.equipement_id for r in photo.releves}
        repondent = {r.equipement_id for r in photo.releves if r.repond}
        coupes = [
            lien.model_copy(update={"etat": "coupe"})
            for cle, lien in self.liens_connus.items()
            if cle not in vus
            and lien.equipement_a in presents  # un bout absent de la photo ne peut pas se dessiner
            and lien.equipement_b in presents
        ]
        a_correler = [
            *photo.liens,
            *(c for c in coupes if {c.equipement_a, c.equipement_b} <= repondent),
        ]
        return photo.model_copy(update={"liens": [*photo.liens, *coupes]}), a_correler

    def _ouvrir(self, incident: Incident) -> None:
        """Ajoute l'incident au registre (sans toucher à un incident déjà ouvert).

        Un câble coupé absorbe les incidents de port déjà ouverts à ses deux bouts : ils
        deviennent ses symptômes, et ne sont plus comptés à part.
        """
        if incident.id in self.incidents:
            return
        if incident.categorie == "cable" and incident.interface is not None:
            bouts = [(incident.equipement_id, incident.interface)]
            for lien in self.liens_connus.values():
                if f"cable:{_nom(lien)}" == incident.id:  # le câble, avec ses deux bouts
                    bouts = [
                        (lien.equipement_a, lien.interface_a),
                        (lien.equipement_b, lien.interface_b),
                    ]
            symptomes = list(incident.symptomes)
            for equipement, port in bouts:
                absorbe = self.incidents.pop(f"port:{equipement}/{port}", None)
                if absorbe is not None and absorbe.titre not in symptomes:
                    symptomes.append(absorbe.titre)
            incident = incident.model_copy(update={"symptomes": symptomes})
        self.incidents[incident.id] = incident


def _cle_lien(lien: Lien) -> frozenset[tuple[str, str]]:
    """Identifie un câble par ses deux bouts, quel que soit le sens dans lequel LLDP le lit."""
    return frozenset(((lien.equipement_a, lien.interface_a), (lien.equipement_b, lien.interface_b)))


def _nom(lien: Lien) -> str:
    """Le nom d'incident d'un câble : « a/p~b/p », les deux bouts triés comme dans B4."""
    a, b = sorted([(lien.equipement_a, lien.interface_a), (lien.equipement_b, lien.interface_b)])
    return f"{a[0]}/{a[1]}~{b[0]}/{b[1]}"


def reappliquer_corrections(memoire: Memoire) -> None:
    """Après une correction : refait la photo courante à partir de la photo brute."""
    base = memoire.brute or memoire.derniere
    if base is not None:
        corrigee = memoire.corrections.appliquer(base)
        memoire.derniere, _ = memoire._garder_les_cables(corrigee)  # sans perdre les câbles coupés


def est_resolu(incident: Incident, photo: EtatReseau) -> bool:
    """Vrai si la photo montre que la cause de l'incident a disparu."""
    releves = {r.equipement_id: r for r in photo.releves}  # pour retrouver vite un relevé
    releve = releves.get(incident.equipement_id)
    if releve is None:
        return False  # l'équipement n'est même pas sur la photo : on ne peut rien affirmer

    if incident.categorie == "equipement":
        return releve.repond  # la cause répond de nouveau

    if incident.categorie == "port":
        return releve.interfaces.get(incident.interface or "") is True

    if incident.categorie == "cable":
        # Le câble doit être de nouveau vu par LLDP (état « ok », pas « coupé ») et ses deux
        # bouts revenus. Si la photo ne le montre que coupé, ou pas du tout : on garde ouvert.
        for lien in photo.liens:
            if lien.etat != "ok" or f"cable:{_nom(lien)}" != incident.id:
                continue
            a = releves.get(lien.equipement_a)
            b = releves.get(lien.equipement_b)
            return (
                a is not None
                and b is not None
                and a.interfaces.get(lien.interface_a) is True
                and b.interfaces.get(lien.interface_b) is True
            )
        return False

    if incident.categorie == "lenteur":
        cpu_ok = releve.cpu is None or releve.cpu <= SEUIL_CPU
        latence_ok = releve.latence_ms is None or releve.latence_ms <= SEUIL_LATENCE_MS
        return releve.repond and cpu_ok and latence_ok

    return False  # incident créé à la main (sans catégorie) : on ne le ferme jamais tout seul


def exiger_action_locale(x_zeus_action: str | None = Header(default=None)) -> None:
    """Protège les routes qui modifient quelque chose (POST) contre un autre site.

    La page envoie l'en-tête « X-Zeus-Action ». Un autre site ne peut pas l'ajouter sans
    autorisation (CORS), que cette API ne donne à personne : sa requête est donc refusée.
    Ce n'est pas une authentification (l'API n'en a pas encore, voir les limites de B11).
    """
    if x_zeus_action != "1":
        raise HTTPException(status_code=403, detail="En-tête X-Zeus-Action manquant")


def creer_api(
    prendre_photo: Callable[[], EtatReseau],
    racine: str = "rt-dc",
    intervalle_s: float = 60,
    memoire: Memoire | None = None,
    demo: bool = False,
    analyse_manuelle: bool = False,
    prendre_photo_suivie: Callable[[Progression], EtatReseau] | None = None,
    routes_en_plus: Callable[[FastAPI], None] | None = None,
) -> FastAPI:
    """Fabrique l'API, avec la fonction qui prend une photo et l'intervalle entre deux photos.

    On reçoit la fonction plutôt que de l'écrire ici : les tests donnent une fausse photo,
    la vraie application donne collecter() avec la vraie sonde SNMP.
    « memoire » sert aux tests : ils peuvent donner une mémoire déjà remplie.
    « demo » vaut True seulement pour la démonstration : la page n'ajoute ses décors animés
    (points sur les liens, camionnettes) que dans ce cas, jamais avec de vraies données.
    « analyse_manuelle » : aucune photo au démarrage, la carte reste vide (503) jusqu'à ce que
    l'utilisateur lance POST /analyse. « prendre_photo_suivie » est comme prendre_photo mais note
    ses phases réelles au fur et à mesure (sinon l'analyse n'a qu'une phase de collecte).
    « routes_en_plus » : ajoute des routes avant le dossier web (la démonstration y met ses
    scénarios de panne simulée).
    """
    if memoire is None:
        memoire = Memoire(racine)

    suivi = SuiviAnalyse()
    verrou = (
        asyncio.Lock()
    )  # une seule photo à la fois : l'analyse et la boucle de fond s'attendent

    async def photographier() -> None:
        # collecter() est lent et utilise asyncio.run (la sonde SNMP) : on le lance dans
        # un fil à part, pour ne pas bloquer l'API pendant qu'elle répond aux visiteurs.
        try:
            async with verrou:
                nouvelle = await asyncio.to_thread(prendre_photo)
                memoire.recevoir(nouvelle)
        except Exception:
            # La collecte a échoué : on le note dans le journal du serveur, et on garde
            # l'ancienne photo. Son heure dira à la carte qu'elle vieillit.
            journal.exception("La photo du réseau a échoué")

    async def photographier_en_boucle() -> None:
        while True:
            await asyncio.sleep(intervalle_s)
            if memoire.derniere is not None:  # avant la première analyse, on n'invente rien
                await photographier()

    @asynccontextmanager
    async def cycle_de_vie(_: FastAPI) -> AsyncIterator[None]:
        if not analyse_manuelle:
            await photographier()  # une première photo au démarrage
        tache = asyncio.create_task(photographier_en_boucle())
        yield  # l'API tourne et répond aux visiteurs
        tache.cancel()  # à l'arrêt, on arrête aussi la boucle

    app = FastAPI(title="ZeusRéseau", lifespan=cycle_de_vie)

    def photo() -> EtatReseau:
        if memoire.derniere is None:
            # 503 : « service indisponible », il faut réessayer plus tard
            raise HTTPException(status_code=503, detail="Pas encore de photo du réseau")
        return memoire.derniere

    @app.get("/mode")
    def lire_mode() -> dict[str, bool]:
        """Dit si l'application tourne en démonstration, et si la carte attend une analyse."""
        return {"demo": demo, "analyse_manuelle": analyse_manuelle}

    async def analyser() -> None:
        """Une passe complète : collecte, corrélation des pannes, carte. Les phases sont notées."""
        try:
            async with verrou:
                if prendre_photo_suivie is not None:
                    nouvelle = await asyncio.to_thread(prendre_photo_suivie, suivi.progression)
                else:
                    suivi.progression("decouverte", "debut", None)
                    nouvelle = await asyncio.to_thread(prendre_photo)
                    suivi.progression(
                        "decouverte", "fin", f"{len(nouvelle.equipements)} équipement(s)"
                    )
                if not nouvelle.equipements:
                    suivi.echouer(
                        "Aucun équipement n'a répondu : vérifie la plage, la communauté SNMP "
                        "et que le réseau est joignable."
                    )
                    return
                # Le résultat est-il sûr ? On compare à la photo précédente AVANT de la remplacer.
                muets, problemes = evaluer_analyse(
                    memoire.brute, nouvelle, list(memoire.liens_connus.values())
                )
                suivi.progression("correlation", "debut", None)
                memoire.recevoir(nouvelle)
                suivi.progression(
                    "correlation", "fin", f"{len(memoire.incidents)} incident(s) ouvert(s)"
                )
                suivi.progression("carte", "debut", None)
                carte = construire_carte(
                    memoire.derniere or nouvelle,  # avec les câbles coupés gardés en mémoire
                    memoire.racine,
                    list(memoire.incidents.values()),
                    memoire.positions,
                )
                suivi.progression(
                    "carte",
                    "fin",
                    f"{len(carte.sites)} site(s), {len(carte.liens)} câble(s)",
                )
            suivi.terminer(muets, problemes)
        except Exception:
            journal.exception("L'analyse du réseau a échoué")  # le détail reste dans le journal
            suivi.echouer(
                "L'analyse a échoué : le réseau n'a pas répondu comme prévu. "
                "Vérifie la plage, la communauté SNMP et la connexion."
            )

    taches: set[asyncio.Task[None]] = set()  # garde une référence : sinon la tâche peut disparaître

    @app.post("/analyse", status_code=202, dependencies=[Depends(exiger_action_locale)])
    async def lancer_analyse() -> EtatAnalyse:
        """Lance UNE analyse du réseau en arrière-plan ; 409 si une analyse tourne déjà."""
        if not suivi.demarrer():
            raise HTTPException(status_code=409, detail="Une analyse est déjà en cours")
        tache = asyncio.create_task(analyser())
        taches.add(tache)
        tache.add_done_callback(taches.discard)
        return suivi.etat()

    @app.get("/analyse/etat")
    def lire_etat_analyse() -> EtatAnalyse:
        """L'avancement de l'analyse : les phases faites, leur résultat, l'erreur éventuelle."""
        return suivi.etat()

    @app.get("/etat")
    def lire_etat() -> EtatReseau:
        """La photo complète du réseau."""
        return photo()

    @app.get("/equipements")
    def lire_equipements() -> list[Equipement]:
        """Les équipements de la dernière photo."""
        return photo().equipements

    @app.get("/liens")
    def lire_liens() -> list[Lien]:
        """Les câbles de la dernière photo."""
        return photo().liens

    @app.get("/incidents")
    def lire_incidents() -> list[Incident]:
        """Les incidents ouverts, du plus ancien au plus récent."""
        # Une liste vide est une bonne nouvelle : aucune panne en cours.
        return sorted(memoire.incidents.values(), key=lambda incident: incident.ouvert_le)

    @app.get("/incidents/historique")
    def lire_historique() -> list[Incident]:
        """Les incidents fermés, du plus récent au plus ancien."""
        return list(reversed(memoire.historique))

    @app.get("/carte")
    def lire_carte() -> Carte:
        """La carte : les sites et leurs équipements, avec leur case et leur état."""
        return construire_carte(
            photo(), memoire.racine, list(memoire.incidents.values()), memoire.positions
        )

    @app.post(
        "/incidents/{incident_id:path}/intervention",
        dependencies=[Depends(exiger_action_locale)],
    )
    def demander_une_intervention(incident_id: str, reponse: Response) -> Intervention:
        """Enregistre la demande d'envoyer un informaticien pour cet incident (une seule à la fois).

        Rien n'est envoyé à personne : les notifications arriveront avec la phase 3.
        """
        incident = memoire.incidents.get(incident_id)
        if incident is None:
            raise HTTPException(status_code=404, detail=f"Incident ouvert inconnu : {incident_id}")
        existante = memoire.interventions.get(incident_id)
        if existante is not None and existante.statut == "demandee":
            return existante  # pas de doublon : on renvoie la demande déjà faite (200)
        equipement = next((e for e in photo().equipements if e.id == incident.equipement_id), None)
        lieu = equipement.emplacement if equipement else None
        demande = Intervention(
            incident_id=incident_id,
            equipement_id=incident.equipement_id,
            site=lieu.site if lieu else None,
            batiment=lieu.batiment if lieu else None,
            etage=lieu.etage if lieu else None,
            salle=lieu.salle if lieu else None,
            baie=lieu.baie if lieu else None,
            position_u=lieu.position_u if lieu else None,
            interface=incident.interface,
            motif=incident.titre or incident.id,
            demandee_le=datetime.now(),
        )
        memoire.interventions[incident_id] = demande
        reponse.status_code = 201
        return demande

    @app.get("/interventions")
    def lire_interventions() -> list[Intervention]:
        """Les demandes d'informaticien, de la plus récente à la plus ancienne."""
        return sorted(memoire.interventions.values(), key=lambda i: i.demandee_le, reverse=True)

    @app.get("/equipements/{nom}")
    def lire_un_equipement(nom: str) -> Equipement:
        """La fiche d'un seul équipement, par son nom."""
        for equipement in photo().equipements:
            if equipement.id == nom:
                return equipement
        # Aucun équipement de ce nom dans la photo : 404, « introuvable »
        raise HTTPException(status_code=404, detail=f"Équipement inconnu : {nom}")

    def detail_emplacement(nom: str) -> EmplacementDetaille:
        actuelle = photo()
        equipement = next((e for e in actuelle.equipements if e.id == nom), None)
        if equipement is None:
            raise HTTPException(status_code=404, detail=f"Équipement inconnu : {nom}")
        brute = memoire.brute or actuelle
        auto = next((e.emplacement for e in brute.equipements if e.id == nom), None)
        corrige = nom in memoire.corrections.valeurs
        origine: dict[str, Literal["automatique", "corrigé à la main"]] = {
            champ: "corrigé à la main" if corrige else "automatique" for champ in CHAMPS
        }
        return EmplacementDetaille(
            equipement_id=nom,
            emplacement=equipement.emplacement,
            automatique=auto,
            corrige=corrige,
            origine=origine,
            persistant=memoire.corrections.persistantes,
            sites_connus=sorted(
                {e.emplacement.site for e in actuelle.equipements if e.emplacement}
            ),
        )

    @app.get("/equipements/{nom}/emplacement")
    def lire_emplacement(nom: str) -> EmplacementDetaille:
        """L'emplacement d'un équipement, avec l'origine de chaque valeur."""
        return detail_emplacement(nom)

    @app.put("/equipements/{nom}/emplacement", dependencies=[Depends(exiger_action_locale)])
    def corriger_emplacement(nom: str, correction: CorrectionEmplacement) -> EmplacementDetaille:
        """Corrige à la main l'emplacement (prioritaire sur la lecture automatique).

        Un site qui n'existe pas encore est refusé (409), sauf si « creer_site » est vrai :
        la page le demande après confirmation de l'utilisateur.
        """
        actuel = detail_emplacement(nom)  # 404 si l'équipement est inconnu
        if correction.site not in actuel.sites_connus and not correction.creer_site:
            raise HTTPException(
                status_code=409,
                detail=f"Le site « {correction.site} » n'existe pas encore : confirme sa création.",
            )
        try:
            memoire.corrections.corriger(nom, correction.emplacement())
        except OSError as erreur:
            journal.exception("Écriture des corrections impossible")
            raise HTTPException(
                status_code=500, detail="Le fichier des corrections n'a pas pu être écrit."
            ) from erreur
        reappliquer_corrections(memoire)
        return detail_emplacement(nom)

    @app.delete("/equipements/{nom}/emplacement", dependencies=[Depends(exiger_action_locale)])
    def revenir_a_l_automatique(nom: str) -> EmplacementDetaille:
        """Supprime la correction : l'emplacement lu automatiquement revient."""
        detail_emplacement(nom)  # 404 si inconnu
        try:
            memoire.corrections.retirer(nom)
        except OSError as erreur:
            journal.exception("Écriture des corrections impossible")
            raise HTTPException(
                status_code=500, detail="Le fichier des corrections n'a pas pu être écrit."
            ) from erreur
        reappliquer_corrections(memoire)
        return detail_emplacement(nom)

    # La page web de la carte : ces fichiers sont servis tels quels (« / » donne index.html).
    if routes_en_plus is not None:
        routes_en_plus(app)
    # Le mount vient APRÈS toutes les routes : une route déclarée avant gagne toujours,
    # sinon /etat, /carte… seraient avalés par les fichiers statiques.
    app.mount("/", StaticFiles(directory=DOSSIER_WEB, html=True), name="web")

    return app
