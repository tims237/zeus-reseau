"""Calcul des profondeurs des équipements dans les liens."""

from collections import deque

from zeus_core.modeles import Lien


def calculer_profondeurs(racine: str, liens: list[Lien]) -> dict[str, int]:
    """Calcule les profondeurs accessibles depuis la racine."""
    voisins: dict[str, set[str]] = {}
    for lien in liens:
        voisins.setdefault(lien.equipement_a, set()).add(lien.equipement_b)
        voisins.setdefault(lien.equipement_b, set()).add(lien.equipement_a)
    profondeurs = {racine: 0}
    file = deque([racine])
    while file:
        courant = file.popleft()
        for voisin in voisins.get(courant, set()):
            if voisin not in profondeurs:
                profondeurs[voisin] = profondeurs[courant] + 1
                file.append(voisin)
    return profondeurs
