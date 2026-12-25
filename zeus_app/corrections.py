"""Les corrections manuelles d'emplacement : prioritaires sur la lecture automatique (B13).

Quand le sysLocation d'un équipement est faux ou absent, on peut dire à la main où il est.
La correction (clé = nom de l'équipement) est réappliquée par-dessus CHAQUE photo : elle
survit donc à une nouvelle analyse.

Persistance (pas de base de données avant la phase 3) : un petit fichier JSON, si on donne
son chemin (variable ZEUS_CORRECTIONS). Écriture atomique : on écrit un fichier temporaire
dans le même dossier, puis on le renomme, donc le fichier n'est jamais à moitié écrit.
Sans chemin, les corrections ne vivent qu'en mémoire et sont perdues au redémarrage.
"""

import json
import logging
import os
import tempfile
import unicodedata
from pathlib import Path
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator

from zeus_core.modeles import Emplacement, EtatReseau

journal = logging.getLogger("zeus_app.corrections")

LONGUEUR_MAX = 40  # un nom de site, de salle ou de baie n'a pas besoin de plus
CHAMPS = ("site", "batiment", "etage", "salle", "baie", "position_u")


class CorrectionEmplacement(BaseModel):
    """Ce que la page envoie : un emplacement complet, validé strictement."""

    model_config = ConfigDict(extra="forbid")  # un champ inconnu est une erreur, pas ignoré

    site: str = Field(min_length=1, max_length=LONGUEUR_MAX)
    batiment: str | None = Field(default=None, max_length=LONGUEUR_MAX)
    etage: int | None = Field(default=None, ge=0, le=200)
    salle: str | None = Field(default=None, max_length=LONGUEUR_MAX)
    baie: str | None = Field(default=None, max_length=LONGUEUR_MAX)
    position_u: int | None = Field(default=None, ge=1, le=60)
    creer_site: bool = False  # la page l'envoie après confirmation si le site n'existe pas encore

    @field_validator("site", "batiment", "salle", "baie", mode="before")
    @classmethod
    def _nettoyer(cls, valeur: Any) -> Any:
        """Enlève les espaces autour, refuse les caractères de contrôle ; vide -> None."""
        if not isinstance(valeur, str):
            return valeur
        if any(unicodedata.category(c).startswith("C") for c in valeur):
            raise ValueError("caractères de contrôle interdits")
        valeur = valeur.strip()
        return valeur or None

    def emplacement(self) -> Emplacement:
        """La valeur rangée : sans le drapeau creer_site, qui ne concerne que la requête."""
        return Emplacement.model_validate(self.model_dump(exclude={"creer_site"}))


class Corrections:
    """Le registre des corrections, en mémoire, avec un fichier JSON facultatif."""

    def __init__(self, chemin: Path | None = None) -> None:
        self.chemin = chemin
        self.valeurs: dict[str, Emplacement] = {}
        if chemin is not None:
            self._relire()

    @property
    def persistantes(self) -> bool:
        """Vrai si les corrections survivent à un redémarrage."""
        return self.chemin is not None

    def _relire(self) -> None:
        assert self.chemin is not None
        if not self.chemin.exists():
            return
        try:
            brut = json.loads(self.chemin.read_text(encoding="utf-8"))
            self.valeurs = {
                nom: Emplacement.model_validate(v) for nom, v in brut["corrections"].items()
            }
        except (ValueError, KeyError, TypeError, AttributeError):
            # Fichier illisible : on le met de côté (pour ne rien perdre) et on repart à vide.
            journal.exception("Fichier de corrections illisible : %s", self.chemin)
            self.valeurs = {}
            self.chemin.replace(self.chemin.with_suffix(self.chemin.suffix + ".corrompu"))

    def _ecrire(self) -> None:
        if self.chemin is None:
            return
        contenu = json.dumps(
            {"version": 1, "corrections": {n: v.model_dump() for n, v in self.valeurs.items()}},
            ensure_ascii=False,
            indent=2,
        )
        self.chemin.parent.mkdir(parents=True, exist_ok=True)
        # Même dossier que la cible : os.replace est alors atomique (tout ou rien).
        fd, temporaire = tempfile.mkstemp(dir=self.chemin.parent, suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fichier:
                fichier.write(contenu)
                fichier.flush()
                os.fsync(fichier.fileno())
            os.replace(temporaire, self.chemin)
        except BaseException:
            Path(temporaire).unlink(missing_ok=True)
            raise

    def corriger(self, nom: str, emplacement: Emplacement) -> None:
        """Enregistre (ou remplace) la correction d'un équipement."""
        ancienne = self.valeurs.get(nom)
        self.valeurs[nom] = emplacement
        try:
            self._ecrire()
        except BaseException:
            # Le fichier n'a pas pu être écrit : on n'affiche pas une correction qu'on perdrait.
            if ancienne is None:
                del self.valeurs[nom]
            else:
                self.valeurs[nom] = ancienne
            raise

    def retirer(self, nom: str) -> None:
        """Revient à la valeur automatique (sans effet s'il n'y avait pas de correction)."""
        ancienne = self.valeurs.pop(nom, None)
        if ancienne is None:
            return
        try:
            self._ecrire()
        except BaseException:
            self.valeurs[nom] = ancienne
            raise

    def appliquer(self, photo: EtatReseau) -> EtatReseau:
        """Une copie de la photo où les équipements corrigés ont leur emplacement corrigé."""
        if not self.valeurs:
            return photo
        equipements = [
            e.model_copy(update={"emplacement": self.valeurs[e.id]}) if e.id in self.valeurs else e
            for e in photo.equipements
        ]
        return photo.model_copy(update={"equipements": equipements})
