"""Tests de la page web de la carte (servie par l'API) et de la démonstration."""

from fastapi.testclient import TestClient

from zeus_app import demo
from zeus_app.api import DOSSIER_WEB


def test_la_racine_sert_la_page_html() -> None:
    with TestClient(demo.app) as client:
        reponse = client.get("/")
    assert reponse.status_code == 200
    assert reponse.headers["content-type"].startswith("text/html")
    assert "ZeusRéseau" in reponse.text


def test_les_fichiers_de_la_page_sont_servis() -> None:
    with TestClient(demo.app) as client:
        for chemin, type_attendu in [
            ("/carte.js", "javascript"),
            ("/comparaison.js", "javascript"),
            ("/style.css", "css"),
        ]:
            reponse = client.get(chemin)
            assert reponse.status_code == 200, chemin
            assert type_attendu in reponse.headers["content-type"], chemin


def test_les_routes_de_l_api_ne_sont_pas_masquees_par_la_page() -> None:
    with TestClient(demo.app) as client:
        etat = client.get("/etat")
        carte = client.get("/carte")
        fiche = client.get("/equipements/rt-dc")
        inconnu = client.get("/equipements/nexiste-pas")
    assert etat.status_code == 200
    assert etat.headers["content-type"].startswith("application/json")
    assert carte.status_code == 200
    assert carte.headers["content-type"].startswith("application/json")
    assert fiche.json()["id"] == "rt-dc"
    assert inconnu.status_code == 404  # la route répond, ce n'est pas un fichier introuvable


def test_un_fichier_inexistant_donne_404() -> None:
    with TestClient(demo.app) as client:
        assert client.get("/nexiste-pas.js").status_code == 404


def test_la_demo_a_trois_sites_un_equipement_down_et_un_lent() -> None:
    with TestClient(demo.app) as client:
        carte = client.get("/carte").json()
    assert {site["nom"] for site in carte["sites"]} == {"DC", "LIL", "PAR"}
    etats = {e["id"]: e["etat"] for site in carte["sites"] for e in site["equipements"]}
    assert etats["ap-lil-02"] == "down"
    assert etats["sw-par"] == "lent"
    assert etats["rt-dc"] == "ok"
    assert len(carte["liens"]) == 9


def test_les_incidents_de_la_demo_restent_ouverts() -> None:
    # La photo de démonstration est cohérente avec ses incidents : rien ne les ferme.
    with TestClient(demo.app) as client:
        client.get("/carte")
        ouverts = {incident["id"] for incident in client.get("/incidents").json()}
        fermes = client.get("/incidents/historique").json()
    assert ouverts == {"equipement:ap-lil-02", "lenteur:sw-par"}
    assert fermes == []


def test_la_page_n_utilise_jamais_innerhtml() -> None:
    # Sécurité (XSS) : les données de l'API ne doivent entrer dans la page que par
    # textContent ou setAttribute, jamais par innerHTML ou équivalent.
    interdits = ["innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval("]
    for fichier in DOSSIER_WEB.glob("*.js"):
        texte = fichier.read_text(encoding="utf-8")
        for interdit in interdits:
            assert interdit not in texte, f"{fichier.name} contient {interdit}"
