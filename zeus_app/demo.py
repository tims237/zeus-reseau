"""Démonstration : la carte sans réseau, sans SNMP, sans variable d'environnement.

Lancer :  uvicorn zeus_app.demo:app
Puis ouvrir http://127.0.0.1:8000/ dans un navigateur.

Le réseau est inventé et gardé en mémoire : trois sites (DC, LIL, PAR), dix équipements,
neuf câbles. Une borne est en panne (ap-lil-02) et un switch est lent (sw-par), pour voir
les trois couleurs de la carte.
"""

from datetime import datetime
from ipaddress import IPv4Address

from zeus_app.api import Memoire, creer_api
from zeus_core.modeles import (
    Emplacement,
    Equipement,
    EtatReseau,
    Incident,
    Lien,
    Releve,
    TypeEquipement,
)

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

_PANNE = "ap-lil-02"  # hors ligne
_LENT = "sw-par"  # CPU et latence au-dessus des seuils


def _photo() -> EtatReseau:
    """La photo inventée du réseau, à l'heure actuelle."""
    maintenant = datetime.now()
    equipements = [
        Equipement(
            id=nom,
            ip=IPv4Address(f"10.0.0.{numero}"),
            type=type_,
            modele=modele,
            emplacement=Emplacement(
                site=site, batiment=batiment, etage=etage, salle=salle, baie=baie, position_u=u
            ),
        )
        for numero, (nom, type_, modele, site, batiment, etage, salle, baie, u) in enumerate(
            _EQUIPEMENTS, start=1
        )
    ]
    liens = [
        Lien(equipement_a=a, interface_a=pa, equipement_b=b, interface_b=pb)
        for a, pa, b, pb in _CABLES
    ]
    releves = [
        Releve(
            equipement_id=nom,
            horodatage=maintenant,
            repond=nom != _PANNE,
            cpu=92.0 if nom == _LENT else 20.0,
            latence_ms=150.0 if nom == _LENT else 8.0,
        )
        for nom, *_ in _EQUIPEMENTS
    ]
    return EtatReseau(horodatage=maintenant, equipements=equipements, liens=liens, releves=releves)


def _memoire_de_demo() -> Memoire:
    """Une mémoire qui connaît déjà les deux incidents ouverts de la démonstration."""
    memoire = Memoire(RACINE)
    ouvert_le = datetime.now()
    memoire.incidents = {
        f"equipement:{_PANNE}": Incident(
            id=f"equipement:{_PANNE}",
            equipement_id=_PANNE,
            gravite="down",
            ouvert_le=ouvert_le,
            categorie="equipement",
            titre=f"{_PANNE} ne répond plus",
            equipements_touches=[_PANNE],
        ),
        f"lenteur:{_LENT}": Incident(
            id=f"lenteur:{_LENT}",
            equipement_id=_LENT,
            gravite="lent",
            ouvert_le=ouvert_le,
            categorie="lenteur",
            titre=f"{_LENT} est lent",
            equipements_touches=[_LENT],
        ),
    }
    return memoire


app = creer_api(_photo, racine=RACINE, intervalle_s=60, memoire=_memoire_de_demo())
