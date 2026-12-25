"""Tests de la page web de la carte (servie par l'API) et de la démonstration."""

import shutil
import subprocess
import time

import pytest
from fastapi.testclient import TestClient

from zeus_app import demo
from zeus_app.api import DOSSIER_WEB

ACTION = {"X-Zeus-Action": "1"}  # en-tête exigé par les routes POST


def analyser_la_demo(client: TestClient) -> None:
    """Lance l'analyse de la démo (la carte est vide avant) et attend qu'elle soit finie."""
    client.post("/analyse", headers=ACTION)  # 409 si une autre tourne déjà : sans importance
    for _ in range(200):
        if not client.get("/analyse/etat").json()["en_cours"]:
            return
        time.sleep(0.05)
    raise AssertionError("l'analyse de la démo ne se termine pas")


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
        analyser_la_demo(client)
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
        analyser_la_demo(client)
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
        analyser_la_demo(client)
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
        # clair, sombre automatique, sombre choisi à la main
        assert css.count(f"{variable}:") == 3, variable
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


def test_la_page_a_le_fil_d_ariane_et_la_descente() -> None:
    html = (DOSSIER_WEB / "index.html").read_text(encoding="utf-8")
    assert 'id="fil-ariane"' in html
    monde = (DOSSIER_WEB / "monde3d.js").read_text(encoding="utf-8")
    assert "descendre" in monde  # la descente jusqu'au port vit dans la scène de la carte


def test_les_etapes_de_descente_sautent_une_donnee_absente() -> None:
    node = shutil.which("node")
    if node is None:
        pytest.skip("node n'est pas installé")
    script = """
import { etapesDescente, filAriane, dureeTotale } from './zeus_app/web/etapes.js';
const complet = { site: 'LIL', batiment: 'B', etage: 1, baie: 'B01', position_u: 20 };
const types = (e, i) => etapesDescente(e, i).map((x) => x.type).join(',');
const port = { interface: 'e1-2' };
if (types(complet, port) !== 'campus,etage,baie,equipement,port') throw new Error('complet');
if (types(complet, null) !== 'campus,etage,baie,equipement') throw new Error('sans port');
if (types({ site: 'LIL', etage: 2 }, port) !== 'campus,etage') throw new Error('sans U');
if (types({ site: 'LIL' }, null) !== 'campus') throw new Error('site seul');
if (etapesDescente(null, null).length !== 0) throw new Error('inconnu');
const e = etapesDescente(complet, port);
if (filAriane('rt-lil', e, 0).join('>') !== 'Réseau>Site LIL') throw new Error('fil initial');
const final = filAriane('rt-lil', e, dureeTotale(e)).join('>');
if (final !== 'Réseau>Site LIL>Étage 1>Baie B01>rt-lil') throw new Error('fil final');
"""
    resultat = subprocess.run(
        [node, "--input-type=module", "-e", script],
        cwd=DOSSIER_WEB.parents[1],
        capture_output=True,
        text=True,
        check=False,
    )
    assert resultat.returncode == 0, resultat.stderr


def test_la_page_a_recherche_dock_et_theme_manuel() -> None:
    html = (DOSSIER_WEB / "index.html").read_text(encoding="utf-8")
    for identifiant in ["champ-recherche", "dock", "theme", "dock-panneau"]:
        assert f'id="{identifiant}"' in html
    assert "disabled" in html.split('id="dock"')[1].split("</div>")[0]  # Conseiller grisé
    css = (DOSSIER_WEB / "style.css").read_text(encoding="utf-8")
    assert 'data-theme="dark"' in css
    assert 'data-theme="light"' in css


def test_la_recherche_trouve_par_nom_ip_et_site() -> None:
    node = shutil.which("node")
    if node is None:
        pytest.skip("node n'est pas installé")
    script = """
import { chercher } from './zeus_app/web/recherche.js';
const carte = { sites: [
  { nom: 'LIL', equipements: [
    { id: 'rt-lil', type: 'routeur' }, { id: 'sw-lil', type: 'switch' }] },
  { nom: 'PAR', equipements: [{ id: 'rt-par', type: 'routeur' }] },
] };
const ips = { 'rt-lil': '10.0.0.4' };
const ids = (q) => chercher(q, carte, ips).equipements.map((e) => e.id).join(',');
if (ids('10.0.0.4') !== 'rt-lil') throw new Error('ip');
if (ids('ROUTEUR') !== 'rt-lil,rt-par') throw new Error('type');
if (ids('lil') !== 'rt-lil,sw-lil') throw new Error('site et nom');
if (chercher('par', carte, ips).sites.join() !== 'PAR') throw new Error('site');
if (ids('') !== '' || ids('zzz') !== '') throw new Error('vide');
"""
    resultat = subprocess.run(
        [node, "--input-type=module", "-e", script],
        cwd=DOSSIER_WEB.parents[1],
        capture_output=True,
        text=True,
        check=False,
    )
    assert resultat.returncode == 0, resultat.stderr


def test_le_decor_anime_n_existe_que_dans_la_demo() -> None:
    # Points sur les liens et camionnettes : inventés, donc jamais avec de vraies données.
    web = {f.name: f.read_text(encoding="utf-8") for f in DOSSIER_WEB.glob("*.js")}
    importeurs = [nom for nom, texte in web.items() if "demo3d.js" in texte]
    assert importeurs == ["carte.js"]  # seul carte.js le charge...
    carte = web["carte.js"]
    garde = carte.split("import('./demo3d.js')")[0]
    assert "/mode" in garde.split("async function brancherDemo")[1]  # ...après avoir lu /mode
    assert ".demo !== true" in garde  # et seulement si le serveur dit « demo : true »
    html = (DOSSIER_WEB / "index.html").read_text(encoding="utf-8")
    assert 'id="badge-demo"' in html
    assert "DÉMO" in html  # le libellé affiché en permanence
    assert "badge-demo').hidden = false" in carte  # montré dès que le décor est branché


def test_la_demo_est_vide_avant_l_analyse_puis_construite_par_le_vrai_pipeline() -> None:
    with TestClient(demo.app) as client:
        avant = client.get("/analyse/etat").json()
        analyser_la_demo(client)
        etat = client.get("/analyse/etat").json()
    assert len(avant["phases"]) == 5  # les cinq phases existent avant même le premier clic
    details = {p["id"]: p["detail"] for p in etat["phases"]}
    assert details["decouverte"] == "10 équipement(s) trouvé(s)"
    assert details["liens"] == "9 câble(s) trouvé(s)"
    assert details["correlation"] == "3 incident(s) ouvert(s)"
    assert details["carte"] == "3 site(s), 9 câble(s)"


def test_la_page_propose_analyser_et_envoyer_un_informaticien() -> None:
    web = DOSSIER_WEB
    html = (web / "index.html").read_text(encoding="utf-8")
    carte = (web / "carte.js").read_text(encoding="utf-8")
    for identifiant in ("vide", "analyser", "analyser-grand", "phases", "informaticien"):
        assert f'id="{identifiant}"' in html
    assert "Aucun réseau analysé" in html
    # Les POST envoient l'en-tête exigé par l'API ; le libellé honnête est affiché tel quel.
    assert "X-Zeus-Action" in carte
    assert "L'envoi de notifications arrivera en phase 3." in carte
    # Avant la première analyse, la page ne demande pas /carte (elle répondrait 503).
    assert "pret = false" in carte
    # La camionnette d'intervention n'existe que dans le décor de démonstration.
    assert "envoyerCamionnette" in (web / "demo3d.js").read_text(encoding="utf-8")
    assert "envoyerCamionnette" not in (web / "monde3d.js").read_text(encoding="utf-8")


def test_la_fiche_propose_de_corriger_l_emplacement() -> None:
    html = (DOSSIER_WEB / "index.html").read_text(encoding="utf-8")
    carte = (DOSSIER_WEB / "carte.js").read_text(encoding="utf-8")
    for identifiant in (
        "bloc-emplacement",
        "corriger-emplacement",
        "form-emplacement",
        "revenir-auto",
    ):
        assert f'id="{identifiant}"' in html
    assert "X-Zeus-Action" in carte  # les PUT et DELETE envoient l'en-tête exigé
    assert "Corrections perdues au redémarrage" in carte  # la page dit la vérité sur la persistance
    assert "pastille-corrige" in carte  # et non « pastille », déjà prise par la carte 3D


def test_la_page_a_le_bandeau_d_analyse_partielle_et_le_bouton_reessayer() -> None:
    html = (DOSSIER_WEB / "index.html").read_text(encoding="utf-8")
    js = (DOSSIER_WEB / "carte.js").read_text(encoding="utf-8")
    assert 'id="bandeau-partiel"' in html and 'role="alert"' in html
    assert 'id="reessayer"' in html and ">Réessayer<" in html
    assert "Analyse partielle :" in js and "n'ont pas répondu" in js
    assert "cable-coupe" in js  # le câble coupé reste dessiné, en rouge pointillé


def test_les_scenarios_de_la_demo_simulent_une_coupure_et_une_analyse_partielle() -> None:
    with TestClient(demo.app) as client:
        analyser_la_demo(client)
        assert client.post("/demo/scenario/cable-coupe", headers=ACTION).status_code == 200
        analyser_la_demo(client)
        ids = [i["id"] for i in client.get("/incidents").json()]
        liens = {(lien["equipement_a"], lien["etat"]) for lien in client.get("/liens").json()}
        client.post("/demo/scenario/cable-retabli", headers=ACTION)
        client.post("/demo/scenario/inexistant", headers=ACTION)
    assert "cable:rt-dc/e1-2~rt-par/e1-1" in ids
    assert ("rt-dc", "coupe") in liens
