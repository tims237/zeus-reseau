"""Le point de départ de ZeusRéseau : l'API branchée sur le vrai réseau.

Lancer :  ZEUS_COMMUNAUTE=public uvicorn zeus_app.principal:app
La communauté SNMP est un mot de passe : elle vient d'une variable d'environnement,
jamais du code.
"""

import os
from datetime import datetime

from sondes.sonde_snmp import SondeSNMP
from zeus_app.api import creer_api
from zeus_app.collecte import Progression, collecter
from zeus_core.modeles import EtatReseau

PLAGE = os.environ.get("ZEUS_PLAGE", "172.20.20.0/28")  # la plage du labo, par défaut
RACINE = os.environ.get("ZEUS_RACINE", "rt-dc")  # le routeur central, par défaut celui du labo
COMMUNAUTE = os.environ.get("ZEUS_COMMUNAUTE")
if not COMMUNAUTE:
    raise SystemExit("Indique la communauté SNMP : ZEUS_COMMUNAUTE=public uvicorn ...")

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
    racine=RACINE,
    intervalle_s=60,
    analyse_manuelle=True,
    prendre_photo_suivie=prendre_photo_suivie,
)
