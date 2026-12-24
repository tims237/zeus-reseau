"""B12 Carte : préparer les équipements pour leur placement sur la carte."""

from briques.b12_carte.equipements import placer_equipements
from briques.b12_carte.grille import placer_sites
from briques.b12_carte.placement import SITE_INCONNU, regrouper_par_site
from briques.b12_carte.profondeur import calculer_profondeurs

__all__ = [
    "SITE_INCONNU",
    "calculer_profondeurs",
    "placer_equipements",
    "placer_sites",
    "regrouper_par_site",
]
