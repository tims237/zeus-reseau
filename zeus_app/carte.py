"""Construction de la carte du réseau, et mémoire de ses positions.

Seul zeus_app assemble les briques : ici, B12 (le placement) et les incidents (les couleurs).
La page web ne calcule rien : elle dessine la Carte que ce module fabrique.
"""

from dataclasses import dataclass, field
from typing import Literal

from briques.b12_carte import (
    SITE_INCONNU,
    calculer_profondeurs,
    placer_equipements,
    placer_sites,
    regrouper_par_site,
)
from zeus_core.modeles import (
    Carte,
    Equipement,
    EquipementSurCarte,
    EtatReseau,
    Incident,
    Position,
    SiteSurCarte,
)


@dataclass
class PositionsMemorisees:
    """Les cases déjà données, gardées d'une photo à l'autre.

    C'est la mémoire qui rend la carte stable : un site ou un équipement qui a une case
    la garde, même si un autre arrive ou disparaît. Vide au départ.
    """

    sites: dict[str, Position] = field(default_factory=dict)  # nom du site -> sa case
    equipements: dict[str, Position] = field(default_factory=dict)  # id -> sa case dans son site
    site_de: dict[str, str] = field(default_factory=dict)  # id -> le site où sa case a été donnée


def _etat(equipement_id: str, incidents: list[Incident]) -> Literal["ok", "lent", "down"]:
    """La couleur d'un équipement, d'après les incidents OUVERTS qui le touchent."""
    gravites = {
        incident.gravite
        for incident in incidents
        if incident.clos_le is None and equipement_id in incident.equipements_touches
    }
    if "down" in gravites:  # « down » l'emporte sur « lent »
        return "down"
    if "lent" in gravites:
        return "lent"
    return "ok"


def _site_de_la_racine(equipements: list[Equipement], racine: str) -> str | None:
    """Le site de l'équipement racine ; None si la racine n'est pas sur la photo."""
    for equipement in equipements:
        if equipement.id == racine:
            # Sans emplacement, la racine est rangée dans le site « inconnu ».
            return equipement.emplacement.site if equipement.emplacement else SITE_INCONNU
    return None


def construire_carte(
    photo: EtatReseau,
    racine: str,
    incidents: list[Incident],
    positions: PositionsMemorisees,
) -> Carte:
    """Fabrique la carte : chaque site et chaque équipement a une case et une couleur.

    « positions » est mise à jour : c'est elle qui garde les cases d'un appel à l'autre.
    Avec la même photo et la même mémoire, on obtient toujours la même carte.
    """
    sites = regrouper_par_site(photo.equipements)  # nom du site -> ses équipements
    positions.sites = placer_sites(
        list(sites), _site_de_la_racine(photo.equipements, racine), positions.sites
    )
    # Un équipement qui a changé de site (correction d'emplacement) perd sa case : elle venait de
    # la grille de l'ancien site. Les autres équipements gardent la leur : rien d'autre ne bouge.
    for nom, equipements in sites.items():
        for e in equipements:
            if positions.site_de.get(e.id, nom) != nom:
                positions.equipements.pop(e.id, None)
            positions.site_de[e.id] = nom
    profondeurs = calculer_profondeurs(racine, photo.liens)

    sites_sur_carte: list[SiteSurCarte] = []
    for nom, equipements in sites.items():
        # Seules les cases des équipements de CE site comptent : chaque site a sa propre grille.
        deja = {
            e.id: positions.equipements[e.id] for e in equipements if e.id in positions.equipements
        }
        cases = placer_equipements(equipements, profondeurs, deja)
        positions.equipements.update(cases)
        sites_sur_carte.append(
            SiteSurCarte(
                nom=nom,
                position=positions.sites[nom],
                equipements=[
                    EquipementSurCarte(
                        id=e.id, type=e.type, position=cases[e.id], etat=_etat(e.id, incidents)
                    )
                    for e in sorted(equipements, key=lambda e: e.id)
                ],
            )
        )

    # Un ordre fixe, pour que la carte soit identique d'un appel à l'autre.
    sites_sur_carte.sort(key=lambda s: (s.position.ligne, s.position.colonne, s.nom))
    return Carte(horodatage=photo.horodatage, sites=sites_sur_carte, liens=photo.liens)
