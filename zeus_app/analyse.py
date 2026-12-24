"""Le suivi d'une analyse du réseau : quelles phases sont faites, et ce qu'elles ont trouvé.

Les phases sont les VRAIES étapes du pipeline (collecter() puis la corrélation et la carte).
Rien n'est estimé : une phase passe à « fait » seulement quand elle est vraiment terminée, et
son détail ne contient que ce qu'elle a trouvé. Pas de pourcentage inventé.
"""

import threading
from typing import Literal

from pydantic import BaseModel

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
    phases: list[PhaseAnalyse]


class SuiviAnalyse:
    """L'état de l'analyse. Les phases sont notées depuis un fil à part : d'où le verrou."""

    def __init__(self) -> None:
        self._verrou = threading.Lock()
        self._en_cours = False
        self._terminee = False
        self._erreur: str | None = None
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

    def terminer(self) -> None:
        """L'analyse a abouti."""
        with self._verrou:
            self._en_cours = False
            self._terminee = True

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
                phases=[p.model_copy() for p in self._phases],
            )
