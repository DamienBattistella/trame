#!/usr/bin/env python3
"""Appairage d'une session Microsoft (Teams + Outlook) depuis Windows vers un serveur Trame Linux MCP.

Usage (sur le PC Windows, avec Python + Playwright installés, ou via `uv run --with playwright --with requests`) :
    python tools/pair_windows_session.py --server http://10.89.13.57:8732 --code ABCD-EFGH

Options :
    --cdp http://127.0.0.1:9222   Se rattache à un Edge/WebView2 déjà ouvert en remote-debugging
                                  au lieu d'ouvrir une nouvelle fenêtre Edge.
    --profile <dossier>           Dossier de profil persistant pour l'interface de connexion Windows.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

TEAMS_URL = "https://teams.cloud.microsoft/"
OUTLOOK_URL = "https://outlook.office.com/mail/"


def _collect_origin_storage(page: Any) -> dict[str, Any] | None:
    try:
        data = page.evaluate(
            """() => {
                const read = (store) => {
                    const out = [];
                    for (let i = 0; i < store.length; i++) {
                        const k = store.key(i);
                        if (k !== null) out.push({ name: k, value: store.getItem(k) || "" });
                    }
                    return out;
                };
                return {
                    origin: location.origin,
                    localStorage: read(localStorage),
                    sessionStorage: read(sessionStorage),
                };
            }"""
        )
        if isinstance(data, dict) and str(data.get("origin", "")).startswith("https://"):
            return data
    except Exception:
        return None
    return None


def capture_from_playwright(profile_dir: Path | None, cdp_url: str | None) -> dict[str, Any]:
    from playwright.sync_api import sync_playwright

    with sync_playwright() as pw:
        browser = None
        if cdp_url:
            print(f"[appairage] Connexion au navigateur existant ({cdp_url})...")
            browser = pw.chromium.connect_over_cdp(cdp_url)
            context = browser.contexts[0] if browser.contexts else browser.new_context()
            page = context.pages[0] if context.pages else context.new_page()
            ua = page.evaluate("() => navigator.userAgent")
        else:
            pdir = profile_dir or (Path.home() / ".trame-pairing-profile")
            pdir.mkdir(parents=True, exist_ok=True)
            print(f"[appairage] Ouverture d'une fenêtre Edge/Chromium (profil : {pdir})...")
            launch_kwargs: dict[str, Any] = {"headless": False}
            try:
                context = pw.chromium.launch_persistent_context(str(pdir), channel="msedge", **launch_kwargs)
            except Exception:
                context = pw.chromium.launch_persistent_context(str(pdir), **launch_kwargs)
            page = context.pages[0] if context.pages else context.new_page()
            page.goto(TEAMS_URL, wait_until="domcontentloaded")
            print("\n1. Connecte-toi à Microsoft Teams dans la fenêtre ouverte.")
            print("2. Une fois tes discussions visibles, appuie sur [Entrée] ici...")
            input()
            outlook_page = context.new_page()
            outlook_page.goto(OUTLOOK_URL, wait_until="domcontentloaded")
            print("3. Vérifie qu'Outlook Web s'ouvre (SSO automatique ou clic), puis appuie sur [Entrée] ici...")
            input()
            ua = page.evaluate("() => navigator.userAgent")

        cookies = context.cookies()
        origins: list[dict[str, Any]] = []
        seen: set[str] = set()
        for p in context.pages:
            st = _collect_origin_storage(p)
            if st and st["origin"] not in seen:
                seen.add(st["origin"])
                origins.append(st)

        if cdp_url and browser is not None:
            browser.close()
        else:
            context.close()

    return {
        "source": f"windows-{os.environ.get('COMPUTERNAME', 'pc')}",
        "userAgent": ua,
        "cookies": cookies,
        "origins": origins,
    }


def send_pairing(server_url: str, code: str, session_bundle: dict[str, Any]) -> dict[str, Any]:
    endpoint = server_url.rstrip("/") + "/api/pairing/claim"
    payload = json.dumps({"code": code, "session": session_bundle}).encode("utf-8")
    req = urllib.request.Request(
        endpoint,
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Erreur HTTP {exc.code} : {body}") from exc


def main() -> int:
    parser = argparse.ArgumentParser(description="Synchronise une session Microsoft Windows vers Trame Linux MCP.")
    parser.add_argument("--server", required=True, help="URL du serveur Trame Linux MCP (ex: http://10.89.13.57:8732)")
    parser.add_argument("--code", required=True, help="Code de liaison généré sur le serveur Linux (ex: ABCD-EFGH)")
    parser.add_argument("--cdp", default=None, help="Optionnel : URL CDP d'un Edge/WebView2 déjà ouvert")
    parser.add_argument("--profile", default=None, help="Optionnel : dossier de profil Edge/Chromium local")
    args = parser.parse_args()

    bundle = capture_from_playwright(Path(args.profile) if args.profile else None, args.cdp)
    print(
        f"[appairage] Session capturée ({len(bundle['cookies'])} cookies, {len(bundle['origins'])} origines). "
        f"Envoi vers {args.server}..."
    )
    res = send_pairing(args.server, args.code, bundle)
    print("[appairage] Réponse du serveur Linux :")
    print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
