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
            ("/camera.js", "javascript"),
            ("/monde3d.js", "javascript"),
            ("/iso.js", "javascript"),
            ("/vitesse.js", "javascript"),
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
    assert ouverts == {"equipement:ap-lil-02", "lenteur:sw-par", "port:rt-lil/e1-2"}
    assert fermes == []


def test_les_fichiers_de_la_localisation_3d_sont_servis() -> None:
    with TestClient(demo.app) as client:
        for chemin in [
            "/localisation.js",
            "/etapes.js",
            "/vendor/three.module.min.js",
            "/vendor/three.core.min.js",
        ]:
            reponse = client.get(chemin)
            assert reponse.status_code == 200, chemin
            assert "javascript" in reponse.headers["content-type"], chemin
        licence = client.get("/vendor/LICENSE-three.txt")
    assert licence.status_code == 200
    assert "MIT License" in licence.text
    assert "0.188.0" in licence.text  # la version épinglée est notée


def test_three_est_importe_depuis_vendor_et_jamais_depuis_un_cdn() -> None:
    for fichier in DOSSIER_WEB.glob("*.js"):
        texte = fichier.read_text(encoding="utf-8")
        assert "http://" not in texte.replace("http://www.w3.org/2000/svg", ""), fichier.name
        assert "https://" not in texte, fichier.name
    # Les deux fichiers de Three.js se trouvent bien l'un l'autre.
    module = (DOSSIER_WEB / "vendor" / "three.module.min.js").read_text(encoding="utf-8")
    assert 'from"./three.core.min.js"' in module
    assert 'from"./three.core.js"' not in module


def test_le_dossier_vendor_est_dans_le_paquet() -> None:
    from pathlib import Path

    pyproject = (Path(__file__).parent.parent / "pyproject.toml").read_text(encoding="utf-8")
    assert '"web/vendor/*"' in pyproject
    assert '"web/vendor/fonts/*"' in pyproject


def test_la_police_sora_est_servie_depuis_le_projet() -> None:
    with TestClient(demo.app) as client:
        for poids in ("400", "600", "700"):
            police = client.get(f"/vendor/fonts/sora-latin-{poids}-normal.woff2")
            assert police.status_code == 200, poids
            assert police.content[:4] == b"wOF2", poids  # le début d'un vrai fichier woff2
        licence = client.get("/vendor/fonts/LICENSE-sora.txt")
    assert licence.status_code == 200
    assert "SIL Open Font License" in licence.text
    css = (DOSSIER_WEB / "style.css").read_text(encoding="utf-8")
    assert "https://" not in css and "http://" not in css  # aucune police ni image venue d'ailleurs
    assert "font-display: swap" in css
    assert "prefers-color-scheme: dark" in css


def test_la_page_a_la_barre_les_compteurs_et_les_boutons_de_zoom() -> None:
    with TestClient(demo.app) as client:
        page = client.get("/").text
    for identifiant in [
        "direct",
        "kpi-equipements",
        "kpi-hors-ligne",
        "kpi-lents",
        "kpi-sites",
        "monde",
        "zoom-plus",
        "zoom-moins",
        "zoom-maison",
    ]:
        assert f'id="{identifiant}"' in page, identifiant


def test_la_page_a_la_carte_3d_et_garde_la_carte_svg_en_secours() -> None:
    with TestClient(demo.app) as client:
        page = client.get("/").text
    for identifiant in ["scene-monde", "etiquettes3d", "retour-reseau", "vitesse-carte", "carte"]:
        assert f'id="{identifiant}"' in page, identifiant
    # La carte SVG n'est pas supprimée : elle sert de secours sans WebGL.
    assert "brancherCamera" in (DOSSIER_WEB / "carte.js").read_text(encoding="utf-8")


def test_le_decor_3d_a_sa_palette_claire_et_sombre_et_ses_pastilles() -> None:
    css = (DOSSIER_WEB / "style.css").read_text(encoding="utf-8")
    for variable in ["--ground", "--plot-edge", "--roof", "--wall", "--wan", "--wan-edge"]:
        assert css.count(f"{variable}:") == 2, variable  # une fois en clair, une fois en sombre
    assert ".pastille" in css


def test_la_carte_3d_ne_montre_ni_trafic_ni_technicien_inventes() -> None:
    # L'API n'a aucune donnée de trafic ni d'intervention : rien ne doit circuler sur la carte.
    texte = (DOSSIER_WEB / "monde3d.js").read_text(encoding="utf-8").lower()
    for interdit in ["camionnette", "technicien", "trafic", "circul"]:
        for ligne in texte.splitlines():
            if interdit in ligne:
                assert ligne.lstrip().startswith("//"), ligne  # seulement dans un commentaire


def test_la_carte_3d_importe_three_depuis_vendor() -> None:
    texte = (DOSSIER_WEB / "monde3d.js").read_text(encoding="utf-8")
    assert "from './vendor/three.module.min.js'" in texte


def test_la_demo_a_un_equipement_a_l_emplacement_complet_et_un_incident_avec_port() -> None:
    with TestClient(demo.app) as client:
        fiche = client.get("/equipements/rt-lil").json()
        incidents = client.get("/incidents").json()
    emplacement = fiche["emplacement"]
    for champ in ["site", "batiment", "etage", "salle", "baie", "position_u"]:
        assert emplacement[champ] is not None, champ
    incident = next(i for i in incidents if i["equipement_id"] == "rt-lil")
    assert incident["interface"] == "e1-2"
    assert incident["clos_le"] is None


def test_la_page_n_utilise_jamais_innerhtml() -> None:
    # Sécurité (XSS) : les données de l'API ne doivent entrer dans la page que par
    # textContent ou setAttribute, jamais par innerHTML ou équivalent.
    interdits = ["innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval("]
    for fichier in DOSSIER_WEB.glob("*.js"):
        texte = fichier.read_text(encoding="utf-8")
        for interdit in interdits:
            assert interdit not in texte, f"{fichier.name} contient {interdit}"
