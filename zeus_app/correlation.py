"""La corrélation : transformer des événements en incidents, un par vraie panne.

Une seule panne fait souvent plusieurs événements. Un câble coupé donne deux port_down,
un sur chaque bout ; un routeur mort rend injoignable tout ce qui est derrière lui.
Sans corrélation, l'admin reçoit une alerte par symptôme et cherche la cause tout seul.

correler() applique quatre règles, du plus gros au plus petit :
1. équipement hors ligne : on cherche la cause, et tout ce qui est coupé derrière elle ;
2. câble coupé : LLDP ne voit plus un câble connu, ou ses deux bouts sont tombés ; les ports
   tombés de ses extrémités deviennent ses symptômes, pas des incidents à part ;
3. port seul : un port tombé qui n'entre dans aucune règle au-dessus ;
4. lenteur : CPU ou latence trop haut (gravité « lent », pas « down »).
Chaque règle saute ce que les règles précédentes ont déjà expliqué : si rt-lil est mort,
ses câbles sont forcément tombés aussi, inutile d'ouvrir un incident par câble.

Les retours à la normale (port_up, joignable) ne créent pas d'incident : ils serviront
plus tard à fermer les incidents, après la vérification (phase 3).

La corrélation utilise B2 (equipements_injoignables) et les événements de B3 : elle
n'est donc pas une brique, mais une partie du chef d'orchestre, zeus_app.
"""

from datetime import datetime

from briques.b02_topologie import equipements_injoignables
from zeus_core.modeles import Evenement, Incident, Lien


def correler(
    evenements: list[Evenement],
    liens: list[Lien],
    racine: str,
    heure: datetime | None = None,
) -> list[Incident]:
    """Regroupe les événements d'une même panne en un seul incident.

    racine : l'équipement d'où part la supervision, en général le routeur du datacenter.
    C'est depuis lui qu'on regarde qui est « derrière » qui.
    heure : l'heure de la photo, pour dater un câble coupé qu'aucun événement n'a daté
    (LLDP ne voit plus le câble, mais aucun port n'a changé d'état dans cette photo).
    """
    incidents: list[Incident] = []
    # Les câbles « coupés » (vus avant, plus vus maintenant) ne relient plus rien : seuls les
    # câbles vivants servent à savoir ce qui est derrière quoi. Les coupés servent à la règle 2.
    coupes = [lien for lien in liens if lien.etat == "coupe"]
    liens = [lien for lien in liens if lien.etat == "ok"]

    # --- Règle 1 : équipements hors ligne ---------------------------------------------
    hors_ligne = {e.equipement_id for e in evenements if e.nature == "injoignable"}
    couverts: set[str] = set()  # les équipements déjà expliqués par un incident
    for cause in sorted(_causes(hors_ligne, liens, racine)):
        # Tout ce qui est coupé de la racine si la cause tombe : ses conséquences.
        derriere = sorted(equipements_injoignables(racine, liens, {cause}))
        touches = [cause, *derriere]
        couverts.update(touches)
        titre = f"{cause} hors ligne"
        if derriere:
            titre += f", {len(derriere)} équipement(s) coupé(s) derrière lui : " + ", ".join(
                derriere
            )
        incidents.append(
            Incident(
                id=f"equipement:{cause}",
                equipement_id=cause,
                gravite="down",
                ouvert_le=_premiere_heure(evenements, touches),
                categorie="equipement",
                titre=titre,
                equipements_touches=touches,
            )
        )

    # Les ports tombés qui restent à expliquer : (équipement, port) -> événement.
    ports_tombes = {
        (e.equipement_id, e.interface): e
        for e in evenements
        if e.nature == "port_down"
        and e.interface is not None
        and e.equipement_id not in couverts  # un équipement mort a forcément ses ports down
        and _autre_bout(e.equipement_id, e.interface, liens) not in couverts
        # ↑ le port de rt-dc vers un rt-lil mort est un symptôme de la panne de rt-lil
    }

    # --- Règle 2 : câbles coupés ------------------------------------------------------
    # Un câble est coupé si LLDP ne le voit plus (lien « coupe »), ou si ses deux bouts sont
    # tombés alors qu'on le voit encore. Dans les deux cas : UN incident, et les ports tombés
    # de ses bouts en sont les symptômes (retirés des ports seuls : pas comptés deux fois).
    for lien in [*liens, *coupes]:
        bout_a = (lien.equipement_a, lien.interface_a)
        bout_b = (lien.equipement_b, lien.interface_b)
        coupe = lien.etat == "coupe"
        if coupe and (lien.equipement_a in couverts or lien.equipement_b in couverts):
            continue  # un bout est hors ligne : c'est la panne de l'équipement qui l'explique
        if not coupe and not (bout_a in ports_tombes and bout_b in ports_tombes):
            continue
        a, b = sorted([bout_a, bout_b])  # trié : le même câble a toujours le même id
        evenements_bouts = [ports_tombes.pop(bout, None) for bout in (a, b)]  # expliqués
        vus = [e for e in evenements_bouts if e is not None]
        ports_expliques = [f"Port {e.interface} de {e.equipement_id} tombé" for e in vus]
        incidents.append(
            Incident(
                id=f"cable:{a[0]}/{a[1]}~{b[0]}/{b[1]}",
                equipement_id=a[0],
                interface=a[1],
                gravite="down",
                ouvert_le=min(
                    (e.horodatage for e in vus), default=heure or _maintenant(evenements)
                ),
                categorie="cable",
                titre=f"Câble coupé : {a[0]} {a[1]} ↔ {b[0]} {b[1]}",
                equipements_touches=[a[0], b[0]],
                symptomes=ports_expliques,
            )
        )

    # --- Règle 3 : ports seuls --------------------------------------------------------
    # Ce qui reste : l'autre bout n'est pas tombé, ou on ne connaît pas le câble.
    for (equipement, port), evenement in sorted(ports_tombes.items()):
        incidents.append(
            Incident(
                id=f"port:{equipement}/{port}",
                equipement_id=equipement,
                interface=port,
                gravite="down",
                ouvert_le=evenement.horodatage,
                categorie="port",
                titre=f"Port {port} de {equipement} tombé",
                equipements_touches=[equipement],
            )
        )

    # --- Règle 4 : lenteurs -----------------------------------------------------------
    # Un équipement mort ne peut pas être « lent » : on saute les équipements couverts.
    lents: dict[str, list[Evenement]] = {}
    for e in evenements:
        if e.nature in ("cpu_eleve", "latence_elevee") and e.equipement_id not in couverts:
            lents.setdefault(e.equipement_id, []).append(e)  # crée la liste si besoin
    for equipement, symptomes in sorted(lents.items()):
        # CPU et latence trop hauts en même temps : un seul incident, qui cite les deux.
        details = ", ".join(_detail_lenteur(s) for s in symptomes)
        incidents.append(
            Incident(
                id=f"lenteur:{equipement}",
                equipement_id=equipement,
                gravite="lent",
                ouvert_le=min(s.horodatage for s in symptomes),
                categorie="lenteur",
                titre=f"{equipement} lent ({details})",
                equipements_touches=[equipement],
            )
        )

    return incidents


def _causes(hors_ligne: set[str], liens: list[Lien], racine: str) -> set[str]:
    """Parmi les équipements hors ligne, garde ceux qui ne sont derrière aucun autre.

    sw-lil est derrière rt-lil : si rt-lil est hors ligne, sw-lil n'est qu'une conséquence.
    rt-lil n'est derrière aucun équipement hors ligne : c'est la cause.
    """
    consequences = set()
    for autre in hors_ligne:
        consequences |= equipements_injoignables(racine, liens, {autre})
    return hors_ligne - consequences


def _maintenant(evenements: list[Evenement]) -> datetime:
    """L'heure de la photo : celle du dernier événement, ou l'heure actuelle sans événement."""
    return max((e.horodatage for e in evenements), default=datetime.now())


def _autre_bout(equipement: str, port: str, liens: list[Lien]) -> str | None:
    """L'équipement à l'autre bout du câble branché sur ce port, s'il est connu."""
    for lien in liens:
        if (lien.equipement_a, lien.interface_a) == (equipement, port):
            return lien.equipement_b
        if (lien.equipement_b, lien.interface_b) == (equipement, port):
            return lien.equipement_a
    return None


def _premiere_heure(evenements: list[Evenement], equipements: list[str]) -> datetime:
    """L'heure du premier événement de ces équipements : le début de la panne."""
    return min(e.horodatage for e in evenements if e.equipement_id in equipements)


def _detail_lenteur(evenement: Evenement) -> str:
    """« latence 545.1 ms » ou « CPU 92.0 % », pour le titre de l'incident."""
    if evenement.nature == "cpu_eleve":
        return f"CPU {evenement.valeur} %"
    return f"latence {evenement.valeur} ms"
