"""B12 Carte : préparer les équipements pour leur placement sur la carte."""

from briques.b12_carte.grille import placer_sites
from briques.b12_carte.placement import SITE_INCONNU, regrouper_par_site

__all__ = ["SITE_INCONNU", "placer_sites", "regrouper_par_site"]
