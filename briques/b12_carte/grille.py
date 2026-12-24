"""Placement stable des sites sur la grille de la carte."""

from collections.abc import Iterator

from briques.b12_carte.placement import SITE_INCONNU
from zeus_core.modeles import Position


def _cases_candidates() -> Iterator[Position]:
    """Produit les cases par anneau, ligne puis colonne."""
    anneau = 0
    while True:
        for ligne in range(-anneau, anneau + 1):
            for colonne in range(-anneau, anneau + 1):
                if max(abs(colonne), abs(ligne)) == anneau:
                    yield Position(colonne=colonne, ligne=ligne)
        anneau += 1


def placer_sites(
    sites: list[str],
    site_racine: str | None,
    deja_places: dict[str, Position] | None = None,
) -> dict[str, Position]:
    """Place les nouveaux sites sans déplacer ceux déjà présents."""
    resultat = dict(deja_places) if deja_places is not None else {}
    cases_prises = set(resultat.values())
    candidats = iter(_cases_candidates())

    def prochaine_case() -> Position:
        for case in candidats:
            if case not in cases_prises:
                cases_prises.add(case)
                return case
        raise RuntimeError("Aucune case libre")

    nouveaux = set(sites) - resultat.keys()
    if site_racine in nouveaux:
        resultat[site_racine] = prochaine_case()
        nouveaux.remove(site_racine)
    ordonnes = sorted(nouveaux - {SITE_INCONNU})
    if SITE_INCONNU in nouveaux:
        ordonnes.append(SITE_INCONNU)
    for site in ordonnes:
        resultat[site] = prochaine_case()
    return resultat
