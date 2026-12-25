"""Le suivi d'une analyse du réseau : quelles phases sont faites, et ce qu'elles ont trouvé.

Les phases sont les VRAIES étapes du pipeline (collecter() puis la corrélation et la carte).
Rien n'est estimé : une phase passe à « fait » seulement quand elle est vraiment terminée, et
son détail ne contient que ce qu'elle a trouvé. Pas de pourcentage inventé.
"""

import threading
from typing import Literal

from pydantic import BaseModel

from zeus_core.modeles import EtatReseau, Lien, Releve

# (identifiant, libellé affiché) dans l'ordre où le pipeline les exécute.
PHASES: list[tuple[str, str]] = [
    ("decouverte", "Découverte des équipements (SNMP)"),
    ("liens", "Câbles entre équipements (LLDP)"),
    ("releves", "État des ports, CPU et latence"),
    ("correlation", "Recherche des pannes"),
    ("carte", "Construction de la carte"),
]


class PhaseAnalyse(BaseModel):
    """Une phase de l'analyse."""

    id: str
    libelle: str
    etat: Literal["attente", "en_cours", "fait"] = "attente"
    detail: str | None = None  # ce que la phase a trouvé, une fois faite


class EtatAnalyse(BaseModel):
    """Ce que la page affiche pendant et après une analyse."""

    en_cours: bool = False
    terminee: bool = False  # au moins une analyse a abouti
    erreur: str | None = None  # la raison, en clair, de la dernière analyse ratée
    # « Terminée, partielle » : l'analyse a abouti mais son résultat n'est pas sûr. On ne dit
    # jamais « terminée » tout court dans ce cas : la page affiche les raisons et « Réessayer ».
    partielle: bool = False
    muets: list[str] = []  # les équipements qui n'ont pas répondu (nom ou adresse)
    problemes: list[str] = []  # chaque raison, en clair
    phases: list[PhaseAnalyse]


class SuiviAnalyse:
    """L'état de l'analyse. Les phases sont notées depuis un fil à part : d'où le verrou."""

    def __init__(self) -> None:
        self._verrou = threading.Lock()
        self._en_cours = False
        self._terminee = False
        self._erreur: str | None = None
        self._muets: list[str] = []
        self._problemes: list[str] = []
        self._phases = self._phases_vierges()

    @staticmethod
    def _phases_vierges() -> list[PhaseAnalyse]:
        return [PhaseAnalyse(id=i, libelle=libelle) for i, libelle in PHASES]

    @property
    def en_cours(self) -> bool:
        """Vrai tant qu'une analyse tourne."""
        with self._verrou:
            return self._en_cours

    def demarrer(self) -> bool:
        """Démarre une analyse ; False si une autre tourne déjà (pas de double lancement)."""
        with self._verrou:
            if self._en_cours:
                return False
            self._en_cours = True
            self._erreur = None
            self._muets = []
            self._problemes = []
            self._phases = self._phases_vierges()
            return True

    def progression(self, phase: str, etat: str, detail: str | None = None) -> None:
        """Note qu'une phase commence (« debut ») ou se termine (« fin »)."""
        with self._verrou:
            for p in self._phases:
                if p.id == phase:
                    p.etat = "en_cours" if etat == "debut" else "fait"
                    if etat == "fin":
                        p.detail = detail

    def terminer(self, muets: list[str] | None = None, problemes: list[str] | None = None) -> None:
        """L'analyse a abouti. Avec des problèmes, elle est « partielle » : à signaler."""
        with self._verrou:
            self._en_cours = False
            self._terminee = True
            self._muets = list(muets or [])
            self._problemes = list(problemes or [])

    def echouer(self, raison: str) -> None:
        """L'analyse a échoué : on garde la raison, en clair."""
        with self._verrou:
            self._en_cours = False
            self._erreur = raison

    def etat(self) -> EtatAnalyse:
        """Une copie de l'état, à envoyer à la page."""
        with self._verrou:
            return EtatAnalyse(
                en_cours=self._en_cours,
                terminee=self._terminee,
                erreur=self._erreur,
                partielle=bool(self._problemes),
                muets=list(self._muets),
                problemes=list(self._problemes),
                phases=[p.model_copy() for p in self._phases],
            )


def evaluer_analyse(
    avant: EtatReseau | None, apres: EtatReseau, cables_connus: list[Lien] | None = None
) -> tuple[list[str], list[str]]:
    """Dit si le résultat d'une analyse est sûr : renvoie (muets, problèmes), vides si tout va bien.

    On ne devine rien : chaque problème est un fait vérifiable sur les deux photos.
    - un équipement trouvé ne répond plus au relevé, ou n'a pas répondu alors qu'il était
      là à la photo précédente ;
    - un câble vu avant a disparu alors que ses deux équipements répondent et qu'un de ses
      ports est encore actif (un port tombé = câble vraiment coupé, ce n'est pas un doute) ;
    - un équipement n'a aucun voisin LLDP alors que d'autres en ont (ou aucun câble du tout),
      sauf si son câble est déjà connu : s'il a disparu, c'est un câble coupé, signalé à part.
    """
    muets: list[str] = []
    problemes: list[str] = []
    releves = {r.equipement_id: r for r in apres.releves}

    for r in apres.releves:
        if not r.repond:
            muets.append(r.equipement_id)
            problemes.append(f"{r.equipement_id} a été trouvé mais ne répond plus au relevé")
    if avant is not None:
        presents = {e.id for e in apres.equipements}
        for e in avant.equipements:
            if e.id not in presents:
                muets.append(e.id)
                problemes.append(
                    f"{e.id} ({e.ip}) était là à l'analyse précédente et ne répond plus"
                )
        problemes += _cables_perdus(avant.liens, apres, releves)

    if len(apres.equipements) > 1:
        if not apres.liens:
            problemes.append("Aucun câble LLDP trouvé entre les équipements")
        else:
            tous = [*apres.liens, *(cables_connus or [])]
            branches = {n for lien in tous for n in (lien.equipement_a, lien.equipement_b)}
            for e in apres.equipements:
                if e.id not in branches and e.id not in muets:
                    problemes.append(f"{e.id} n'a aucun voisin LLDP alors que d'autres en ont")
    return muets, problemes


def _cables_perdus(anciens: list[Lien], apres: EtatReseau, releves: dict[str, Releve]) -> list[str]:
    """Les câbles disparus sans raison visible : LLDP se tait alors que les ports sont actifs."""
    cables = {
        frozenset(((li.equipement_a, li.interface_a), (li.equipement_b, li.interface_b)))
        for li in apres.liens
    }
    problemes: list[str] = []
    for lien in anciens:
        bouts = ((lien.equipement_a, lien.interface_a), (lien.equipement_b, lien.interface_b))
        if frozenset(bouts) in cables:
            continue
        releve_a, releve_b = releves.get(bouts[0][0]), releves.get(bouts[1][0])
        if releve_a is None or releve_b is None or not (releve_a.repond and releve_b.repond):
            continue  # un bout est muet : c'est déjà signalé ailleurs
        actifs = (releve_a.interfaces.get(bouts[0][1]) is True) or (
            releve_b.interfaces.get(bouts[1][1]) is True
        )
        if actifs:
            problemes.append(
                f"Le câble {bouts[0][0]} {bouts[0][1]} ↔ {bouts[1][0]} {bouts[1][1]} n'est plus vu "
                "par LLDP alors que son port est actif"
            )
    return problemes
