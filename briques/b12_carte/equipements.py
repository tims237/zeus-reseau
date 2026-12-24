"""Placement stable des équipements d'un site."""

from collections.abc import Iterator

from zeus_core.modeles import Equipement, Position


def _colonnes() -> Iterator[int]:
    """Produit les colonnes en s'éloignant du centre."""
    yield 0
    distance = 1
    while True:
        yield distance
        yield -distance
        distance += 1


def placer_equipements(
    equipements: list[Equipement],
    profondeurs: dict[str, int],
    deja_places: dict[str, Position] | None = None,
) -> dict[str, Position]:
    """Place les équipements d'un site en conservant toutes les positions déjà connues."""
    # Règles de stabilité :
    # - une position déjà donnée n'est jamais retirée ni recalculée, même si la profondeur
    #   de l'équipement change (câble déplacé) ou disparaît (panne) : à son retour il
    #   retrouve sa case. La stabilité passe avant l'exactitude ;
    # - la ligne des isolés est choisie une fois, au moment du placement, puis ne bouge plus ;
    #   un équipement plus profond qui arrive sur la même ligne prend une autre colonne.
    resultat = dict(deja_places or {})
    lignes = [position.ligne for position in resultat.values()]
    # Seules les profondeurs des équipements de CE site comptent (profondeurs peut en contenir
    # d'autres sites).
    lignes.extend(profondeurs[e.id] for e in equipements if e.id in profondeurs)
    derniere_ligne = max(lignes, default=-1) + 1
    nouveaux = sorted(
        (equipement for equipement in equipements if equipement.id not in resultat),
        key=lambda equipement: (profondeurs.get(equipement.id, derniere_ligne), equipement.id),
    )
    prises: dict[int, set[int]] = {}
    for position in resultat.values():
        prises.setdefault(position.ligne, set()).add(position.colonne)
    for equipement in nouveaux:
        ligne = profondeurs.get(equipement.id, derniere_ligne)
        colonnes = prises.setdefault(ligne, set())
        colonne = next(col for col in _colonnes() if col not in colonnes)
        resultat[equipement.id] = Position(colonne=colonne, ligne=ligne)
        colonnes.add(colonne)
    return resultat
