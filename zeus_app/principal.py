"""Le point de départ de ZeusRéseau : l'API branchée sur le vrai réseau.

Lancer :  ZEUS_COMMUNAUTE=public uvicorn zeus_app.principal:app
La communauté SNMP est un mot de passe : elle vient d'une variable d'environnement,
jamais du code.
"""

import os
from datetime import datetime
from pathlib import Path

from sondes.sonde_snmp import SondeSNMP
from zeus_app.api import Memoire, creer_api
from zeus_app.collecte import Progression, collecter
from zeus_app.corrections import Corrections
from zeus_core.modeles import EtatReseau

PLAGE = os.environ.get("ZEUS_PLAGE", "172.20.20.0/28")  # la plage du labo, par défaut
RACINE = os.environ.get("ZEUS_RACINE", "rt-dc")  # le routeur central, par défaut celui du labo
COMMUNAUTE = os.environ.get("ZEUS_COMMUNAUTE")
if not COMMUNAUTE:
    raise SystemExit("Indique la communauté SNMP : ZEUS_COMMUNAUTE=public uvicorn ...")

# Fichier JSON des corrections d'emplacement (facultatif) ; sans lui, perdues au redémarrage.
_CHEMIN_CORRECTIONS = os.environ.get("ZEUS_CORRECTIONS")
corrections = Corrections(Path(_CHEMIN_CORRECTIONS) if _CHEMIN_CORRECTIONS else None)

sonde = SondeSNMP(communaute=COMMUNAUTE, delai_s=0.5)


def prendre_photo() -> EtatReseau:
    """Une photo du réseau, à l'heure actuelle."""
    return collecter(PLAGE, sonde, datetime.now())


def prendre_photo_suivie(progression: Progression) -> EtatReseau:
    """Pareil, en notant les phases réelles pour la page (bouton « Analyser le réseau »)."""
    return collecter(PLAGE, sonde, datetime.now(), progression)


# La carte reste vide tant que l'utilisateur n'a pas cliqué sur « Analyser le réseau ».
app = creer_api(
    prendre_photo,
    memoire=Memoire(RACINE, corrections),
    racine=RACINE,
    intervalle_s=60,
    analyse_manuelle=True,
    prendre_photo_suivie=prendre_photo_suivie,
)
