"""Regroupement des équipements par site."""

from zeus_core.modeles import Equipement

SITE_INCONNU = "inconnu"


def regrouper_par_site(equipements: list[Equipement]) -> dict[str, list[Equipement]]:
    """Regroupe les équipements par site en conservant leur ordre."""
    groupes: dict[str, list[Equipement]] = {}
    for equipement in equipements:
        # Sans emplacement connu, l'équipement reste visible dans le groupe « inconnu ».
        site = equipement.emplacement.site if equipement.emplacement is not None else SITE_INCONNU
        groupes.setdefault(site, []).append(equipement)
    return groupes
