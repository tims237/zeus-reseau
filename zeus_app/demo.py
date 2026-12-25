"""Démonstration : un FAUX réseau, analysé par le VRAI pipeline, sans SNMP ni configuration.

Lancer :  uvicorn zeus_app.demo:app
Puis ouvrir http://127.0.0.1:8000/ et cliquer sur « Analyser le réseau ».

Rien n'est préchargé : la carte est vide tant qu'on n'a pas lancé l'analyse. L'analyse exécute
le vrai collecteur (B1, B13, B2, B3), puis la vraie corrélation des pannes et le vrai calcul de la
carte, mais la « sonde » est fausse : elle répond comme un petit réseau inventé (trois sites DC, LIL
et PAR, dix équipements, neuf câbles). Seules les réponses du réseau sont inventées.
Dans ce faux réseau : une borne ne répond plus (ap-lil-02), un switch est lent (sw-par) et un port
est tombé sur rt-lil (e1-2, un câble connu) ; rt-lil a un emplacement complet (étage, baie, U).
"""

from datetime import datetime

from fastapi import Depends, FastAPI, HTTPException

from zeus_app.api import creer_api, exiger_action_locale
from zeus_app.collecte import Progression, collecter
from zeus_core.modeles import EtatReseau, TypeEquipement

RACINE = "rt-dc"

# (id, type, modèle, site, bâtiment, étage, salle, baie, position en U)
_EQUIPEMENTS = [
    ("rt-dc", TypeEquipement.ROUTEUR, "SR Linux 7220", "DC", "A", 0, "SalleServeur", "B01", 40),
    ("sw-dc", TypeEquipement.SWITCH, "SR Linux 7220", "DC", "A", 0, "SalleServeur", "B01", 38),
    ("srv-dc", TypeEquipement.SERVEUR, "Dell R750", "DC", "A", 0, "SalleServeur", "B02", 10),
    (
        "rt-lil",
        TypeEquipement.ROUTEUR,
        "SR Linux 7220",
        "LIL",
        "B",
        1,
        "Local technique",
        "B01",
        20,
    ),
    ("sw-lil", TypeEquipement.SWITCH, "SR Linux 7220", "LIL", "B", 1, "Local technique", "B01", 18),
    (
        "ap-lil-01",
        TypeEquipement.BORNE_WIFI,
        "Aruba AP-515",
        "LIL",
        "B",
        1,
        "Open space",
        None,
        None,
    ),
    (
        "ap-lil-02",
        TypeEquipement.BORNE_WIFI,
        "Aruba AP-515",
        "LIL",
        "B",
        2,
        "Open space",
        None,
        None,
    ),
    (
        "rt-par",
        TypeEquipement.ROUTEUR,
        "SR Linux 7220",
        "PAR",
        "C",
        0,
        "Local technique",
        "B01",
        20,
    ),
    ("sw-par", TypeEquipement.SWITCH, "SR Linux 7220", "PAR", "C", 0, "Local technique", "B01", 18),
    ("cam-par-01", TypeEquipement.CAMERA, "Axis P3245", "PAR", "C", 0, "Accueil", None, None),
]

# (équipement A, port A, équipement B, port B)
_CABLES = [
    ("rt-dc", "e1-1", "rt-lil", "e1-1"),
    ("rt-dc", "e1-2", "rt-par", "e1-1"),
    ("rt-dc", "e1-3", "sw-dc", "e1-1"),
    ("sw-dc", "e1-2", "srv-dc", "eth0"),
    ("rt-lil", "e1-2", "sw-lil", "e1-1"),
    ("sw-lil", "e1-2", "ap-lil-01", "eth0"),
    ("sw-lil", "e1-3", "ap-lil-02", "eth0"),
    ("rt-par", "e1-2", "sw-par", "e1-1"),
    ("sw-par", "e1-2", "cam-par-01", "eth0"),
]

_PANNE = "ap-lil-02"  # ne répond plus (SNMP muet)
_LENT = "sw-par"  # CPU et latence au-dessus des seuils
_PORT_EQUIPEMENT = "rt-lil"
_PORT = "e1-2"  # port tombé, bout d'un câble connu
_CABLE_SCENARIO = ("rt-dc", "e1-2", "rt-par", "e1-1")  # le câble que le scénario coupe
_MUET_SCENARIO = "cam-par-01"  # l'équipement qui, au scénario « partielle », ne répond plus

PLAGE = "10.0.0.0/24"

# Ce que dit sysDescr : B1 en tire le type (mots-clés) et le modèle.
_DESCRIPTION = {
    TypeEquipement.ROUTEUR: "Router ",
    TypeEquipement.SWITCH: "Switch ",
    TypeEquipement.SERVEUR: "ESXi ",
    TypeEquipement.BORNE_WIFI: "Access point ",
    TypeEquipement.CAMERA: "Camera ",
}


class SondeDemo:
    """Une fausse sonde : répond comme un petit réseau inventé, avec l'interface de la vraie.

    B1 lui donne des IP ; B2 et B3 des noms (le carnet d'adresses fait le lien).
    """

    def __init__(self) -> None:
        self.adresses: dict[str, str] = {}
        self._par_ip = {f"10.0.0.{n}": e for n, e in enumerate(_EQUIPEMENTS, start=1)}
        # Scénarios de la démonstration (voir /demo/scenario) : DÉMO seulement, simulés.
        self.cable_coupe = False
        self.decouverte_muette: set[str] = set()  # des noms qui ne répondent plus du tout

    # Pour B1
    def ping(self, ip: str) -> bool:
        equipement = self._par_ip.get(ip)
        return equipement is not None and equipement[0] not in self.decouverte_muette

    def lire_sysinfo(self, ip: str) -> dict[str, str] | None:
        equipement = self._par_ip.get(ip)
        if equipement is None:
            return None
        nom, type_, modele, site, batiment, etage, salle, baie, u = equipement
        morceaux = [site, batiment, "RDC" if etage == 0 else f"E{etage}", salle]
        if baie is not None and u is not None:
            morceaux += [baie, f"U{u}"]
        return {
            "sysName": nom,
            "sysDescr": _DESCRIPTION[type_] + modele,
            "sysLocation": "/".join(morceaux),
        }

    # Pour B2 et B3
    def voisins_lldp(self, equipement: str) -> list[dict[str, str]]:
        voisins = []
        for a, pa, b, pb in _CABLES:
            if self.cable_coupe and (a, pa, b, pb) == _CABLE_SCENARIO:
                continue  # LLDP ne voit plus ce câble
            if a == equipement:
                voisins.append({"port_local": pa, "voisin": b, "port_voisin": pb})
            elif b == equipement:
                voisins.append({"port_local": pb, "voisin": a, "port_voisin": pa})
        return voisins

    def etat_interfaces(self, equipement: str) -> dict[str, bool] | None:
        if equipement == _PANNE:
            return None  # ne répond plus en SNMP
        ports = {}
        for a, pa, b, pb in _CABLES:
            if equipement in (a, b):
                coupe = self.cable_coupe and (a, pa, b, pb) == _CABLE_SCENARIO
                ports[pa if a == equipement else pb] = not coupe  # câble coupé : port tombé
        if equipement == _PORT_EQUIPEMENT:
            ports[_PORT] = False  # le port tombé
        return ports

    def cpu(self, equipement: str) -> float | None:
        return 92.0 if equipement == _LENT else 20.0

    def latence_ms(self, equipement: str) -> float | None:
        return 150.0 if equipement == _LENT else 8.0


_sonde = SondeDemo()


def _photo() -> EtatReseau:
    """Le vrai collecteur, sur la fausse sonde."""
    return collecter(PLAGE, _sonde, datetime.now())


def _photo_suivie(progression: Progression) -> EtatReseau:
    """Pareil, en notant les phases réelles au fur et à mesure."""
    return collecter(PLAGE, _sonde, datetime.now(), progression)


def _scenarios(app: FastAPI) -> None:
    """Routes de DÉMONSTRATION : simulent une coupure ou un équipement muet. Absentes en vrai."""

    @app.post("/demo/scenario/{nom}", dependencies=[Depends(exiger_action_locale)])
    def scenario(nom: str) -> dict[str, str]:
        if nom == "cable-coupe":
            _sonde.cable_coupe = True
        elif nom == "cable-retabli":
            _sonde.cable_coupe = False
        elif nom == "partielle":
            _sonde.decouverte_muette = {_MUET_SCENARIO}
        elif nom == "complete":
            _sonde.decouverte_muette = set()
        else:
            raise HTTPException(status_code=404, detail="Scénario inconnu")
        return {"scenario": nom}


app = creer_api(
    _photo,
    racine=RACINE,
    intervalle_s=60,
    demo=True,
    analyse_manuelle=True,
    prendre_photo_suivie=_photo_suivie,
    routes_en_plus=_scenarios,
)
