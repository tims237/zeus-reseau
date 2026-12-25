"""Modèles partagés par toutes les briques de ZeusRéseau.

Chaque classe décrit une donnée qui circule entre les briques. Pydantic vérifie
ces données au moment où on les crée : une valeur interdite lève une ValidationError.
"""

from datetime import datetime  # pour les dates et heures (ouverture d'un incident)
from enum import StrEnum  # pour les listes fermées de choix
from ipaddress import IPv4Address  # type qui vérifie qu'une adresse IP est valide
from typing import Literal  # pour une petite liste de valeurs autorisées

from pydantic import BaseModel, ConfigDict, Field


class Emplacement(BaseModel):
    """Où se trouve physiquement un équipement."""

    site: str  # obligatoire : pas de valeur par défaut
    batiment: str | None = None  # facultatif : vaut None (rien) si on ne le donne pas
    # 0 (le RDC) à 200 : le texte vient de l'équipement, une borne évite un étage absurde
    # (la page 3D dessinerait autant d'étages).
    etage: int | None = Field(default=None, ge=0, le=200)
    salle: str | None = None  # facultatif : la salle, par exemple "SalleServeur"
    baie: str | None = None
    position_u: int | None = Field(default=None, ge=1, le=60)  # entre 1 et 60


class EmplacementDetaille(BaseModel):
    """L'emplacement d'un équipement et l'origine de chaque valeur (pour la fiche)."""

    equipement_id: str
    emplacement: Emplacement | None = None  # la valeur retenue (corrigée si elle existe)
    automatique: Emplacement | None = None  # ce que la lecture automatique (sysLocation) a donné
    corrige: bool = False  # vrai si une correction manuelle est appliquée
    origine: dict[str, Literal["automatique", "corrigé à la main"]] = Field(default_factory=dict)
    persistant: bool = False  # faux : les corrections seront perdues au redémarrage
    sites_connus: list[str] = Field(default_factory=list)  # les sites existants, pour la page


class Position(BaseModel):
    """Une case sur la grille de la carte ; (0, 0) est le centre."""

    # frozen=True : une position ne change plus une fois créée. Elle est donc
    # hachable (utilisable comme clé) et on ne peut pas la déplacer par erreur.
    model_config = ConfigDict(frozen=True)

    colonne: int  # vers la droite si positif, vers la gauche si négatif
    ligne: int  # vers le bas si positif, vers le haut si négatif


class TypeEquipement(StrEnum):
    """Les familles d'équipements que ZeusRéseau sait afficher.

    Une liste fermée : écrire TypeEquipement.SWITCH évite les fautes comme "swich".
    """

    ROUTEUR = "routeur"
    SWITCH = "switch"
    PARE_FEU = "pare-feu"
    SERVEUR = "serveur"
    BORNE_WIFI = "borne-wifi"
    CAMERA = "camera"
    INCONNU = "inconnu"


class Interface(BaseModel):
    """Un port d'un équipement, par exemple Gi1/0/12."""

    nom: str
    est_up: bool = False  # True si le port est actif, False sinon


class Equipement(BaseModel):
    """Un équipement découvert sur le réseau."""

    id: str  # obligatoire : son nom, par exemple "SW-LIL-02"
    ip: IPv4Address  # obligatoire, et forcément une IP valide
    type: TypeEquipement = TypeEquipement.INCONNU  # la famille, inconnue au départ
    modele: str | None = None  # le produit précis, par exemple "Cisco Catalyst 9200"
    emplacement: Emplacement | None = None  # un modèle dans un modèle
    # Le sysLocation tel que l'équipement l'a dit, sans le décoder ("LIL/BatA/E2").
    # B1 le garde ; c'est zeus_app qui le confie à B13 pour remplir emplacement.
    sys_location: str | None = None
    interfaces: list[Interface] = Field(default_factory=list)  # ses ports, vide au départ


class Lien(BaseModel):
    """Un câble entre deux ports, vu par LLDP ou CDP.

    On note seulement les noms des équipements, pas leurs fiches complètes :
    chaque fiche existe une seule fois ailleurs, comme dans un carnet d'adresses.
    """

    equipement_a: str  # un bout du câble : l'équipement…
    interface_a: str  # … et son port
    equipement_b: str  # l'autre bout du câble
    interface_b: str
    # « coupe » : le câble était vu avant et ne l'est plus. On le garde sur la carte (en
    # rouge pointillé) au lieu de le faire disparaître : une coupure doit se VOIR.
    etat: Literal["ok", "coupe"] = "ok"


class Incident(BaseModel):
    """Une panne détectée, close seulement après vérification."""

    id: str
    equipement_id: str  # le nom de l'équipement en panne
    interface: str | None = None  # le port concerné, s'il y en a un
    gravite: Literal["down", "lent"]  # seulement ces deux valeurs sont acceptées
    ouvert_le: datetime  # obligatoire : sans date, impossible de mesurer la durée
    clos_le: datetime | None = None  # vide tant que la panne n'est pas résolue

    # Ajoutés pour la corrélation (plusieurs événements -> un seul incident) :
    categorie: (
        Literal[
            "equipement",  # un équipement ne répond plus (et tout ce qui est derrière lui)
            "cable",  # les deux bouts d'un même câble sont tombés
            "port",  # un port seul est tombé
            "lenteur",  # CPU ou latence au-dessus du seuil
        ]
        | None
    ) = None  # None : incident créé à la main, sans passer par la corrélation
    titre: str = ""  # la phrase lue par l'admin, par exemple « Câble coupé entre … »
    equipements_touches: list[str] = Field(default_factory=list)  # la cause d'abord
    # Ce que l'incident explique : par exemple les deux ports tombés d'un câble coupé.
    # Ils sont notés ici, pas ouverts comme incidents à part : une panne, un incident.
    symptomes: list[str] = Field(default_factory=list)

    @property
    def est_ouvert(self) -> bool:
        """Vrai tant que l'incident n'a pas été clos.

        @property permet d'écrire inc.est_ouvert sans parenthèses, comme un champ,
        mais la valeur est recalculée à chaque lecture à partir de clos_le.
        """
        return self.clos_le is None


class Intervention(BaseModel):
    """Une demande d'envoyer un informaticien sur place, pour résoudre un incident.

    Elle est seulement ENREGISTRÉE : aucune notification n'est envoyée tant que les alertes
    (phase 3) n'existent pas.
    """

    incident_id: str
    equipement_id: str
    # Où aller : recopié de l'emplacement de l'équipement au moment de la demande.
    site: str | None = None
    batiment: str | None = None
    etage: int | None = None
    salle: str | None = None
    baie: str | None = None
    position_u: int | None = None
    interface: str | None = None  # le port en cause, s'il y en a un
    motif: str  # la phrase de l'incident, par exemple « Port e1-2 de rt-lil tombé »
    demandee_le: datetime
    statut: Literal["demandee", "close"] = "demandee"  # « close » quand l'incident est résolu


class Releve(BaseModel):
    """Les « constantes » d'un équipement à un instant donné, prises par B3 Supervision."""

    equipement_id: str
    horodatage: datetime  # le moment du relevé
    repond: bool  # False si l'équipement n'a pas répondu du tout
    interfaces: dict[str, bool] = Field(default_factory=dict)  # nom du port -> up (True) ou down
    cpu: float | None = Field(default=None, ge=0, le=100)  # en pourcentage, si connu
    latence_ms: float | None = Field(default=None, ge=0)  # temps de réponse, si connu


class Evenement(BaseModel):
    """Un changement ou un dépassement repéré par B3, qui pourra devenir un Incident."""

    equipement_id: str
    interface: str | None = None  # le port concerné, s'il y en a un
    nature: Literal[
        "port_down",  # un port est tombé
        "port_up",  # un port est revenu
        "injoignable",  # l'équipement ne répond plus
        "joignable",  # l'équipement répond de nouveau
        "cpu_eleve",  # le CPU dépasse le seuil
        "latence_elevee",  # la latence dépasse le seuil
    ]
    horodatage: datetime
    valeur: float | None = None  # la mesure en cause, pour cpu_eleve et latence_elevee


class EtatReseau(BaseModel):
    """La « photo » du réseau à un instant donné, prise par le collecteur.

    Une simple boîte : elle ne calcule rien, elle range ensemble ce que B1, B2 et B3
    ont trouvé. L'API l'envoie telle quelle, en JSON, à la carte et aux autres écrans.
    """

    horodatage: datetime  # obligatoire : sans l'heure, impossible de savoir si c'est périmé
    equipements: list[Equipement] = Field(default_factory=list)  # trouvés par B1
    liens: list[Lien] = Field(default_factory=list)  # trouvés par B2
    releves: list[Releve] = Field(default_factory=list)  # pris par B3


class EquipementSurCarte(BaseModel):
    """Un équipement tel que la carte le dessine : où il est, et de quelle couleur."""

    id: str  # son nom, par exemple « rt-lil »
    type: TypeEquipement  # sa famille : routeur, switch, borne wifi…
    position: Position  # sa case dans son site (ligne = profondeur dans l'arbre des câbles)
    # L'état donne la couleur : ok = vert, lent = orange, down = rouge.
    etat: Literal["ok", "lent", "down"]


class SiteSurCarte(BaseModel):
    """Un site (une ville, un bâtiment) avec ses équipements."""

    nom: str  # par exemple « LIL » ; « inconnu » pour les équipements sans emplacement
    position: Position  # sa case sur la grille de la carte ; (0, 0) = le site de la racine
    equipements: list[EquipementSurCarte]


class Carte(BaseModel):
    """Tout ce qu'il faut pour dessiner la carte, calculé côté serveur.

    La page web ne calcule aucune position : elle dessine ce que cette carte lui donne.
    """

    horodatage: datetime  # l'heure de la photo d'où vient la carte
    sites: list[SiteSurCarte]
    liens: list[Lien]  # les câbles, pour tracer les traits entre équipements
