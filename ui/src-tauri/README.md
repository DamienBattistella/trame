# Trame — empaquetage Tauri

Enveloppe desktop de Trame : fenêtre **sans cadre** (`decorations: false`, barre
de titre custom côté React) + backend Python lancé en **sidecar** au démarrage.

> À builder sur un poste Windows (Rust requis). La CI le fait à chaque release :
> `.github/workflows/build.yml` est la référence des commandes ci-dessous.

## Prérequis (poste Windows)
- **Rust** : https://rustup.rs
- **Tauri CLI** : `npm i -D @tauri-apps/cli` (déjà dans `package.json`)
- **PyInstaller** : `pip install pyinstaller` (dans le venv du backend)
- Prérequis système Tauri v2 pour Windows (WebView2 est déjà présent sur Win 10/11).

## 1. Construire le sidecar backend (PyInstaller)
Le backend devient un exécutable unique, nommé avec le **target triple**, placé
dans `src-tauri/binaries/`.

```powershell
cd backend
.\.venv\Scripts\activate
pip install -r requirements.txt pyinstaller
pyinstaller --onefile --name trame-backend `
  --collect-submodules uvicorn `
  --hidden-import uvicorn.loops.auto `
  --hidden-import uvicorn.protocols.http.auto `
  --hidden-import uvicorn.protocols.websockets.auto `
  --hidden-import uvicorn.lifespan.on `
  --collect-all uiautomation `
  --collect-submodules opentelemetry `
  --copy-metadata opentelemetry-api `
  --copy-metadata opentelemetry-sdk `
  --copy-metadata opentelemetry-exporter-otlp-proto-http `
  --collect-submodules comtypes `
  --collect-submodules msal `
  --add-data "..\config.json;." `
  --add-data "..\SOUL.md;." `
  --add-data "..\ENTOURAGE.json;." `
  run.py
# Tauri attend le suffixe du triple cible :
copy dist\trame-backend.exe ..\ui\src-tauri\binaries\trame-backend-x86_64-pc-windows-msvc.exe
```
(Récupérer le triple avec `rustc -Vv | findstr host`.)

Le backend sert son API sur `127.0.0.1:8731` ; l'UI s'y connecte déjà (voir
`ui/src/api.ts`). Les données vivent dans `%APPDATA%\Trame` (variable
`TRAME_HOME` pour un autre dossier) ; `config.json`, `SOUL.md` et
`ENTOURAGE.json` sont embarqués par `--add-data` et copiés là au premier
lancement (détail dans `backend/config.py`, `_seed`).

## 2. Icônes
Génère tout le jeu d'icônes depuis l'image source fournie :
```powershell
cd ui
npm run tauri icon src-tauri/icons/source.png
```

## 3. Lancer / builder
```powershell
cd ui
npm run tauri dev     # dev : Vite + fenêtre native sans cadre + sidecar
npm run tauri build   # installeur NSIS (-setup.exe)
```

## Notes
- `app.withGlobalTauri: true` expose `window.__TAURI__` : les boutons
  réduire/agrandir/fermer de la barre de titre (`src/App.tsx → WindowControls`)
  pilotent la vraie fenêtre.
- `decorations: false` : pas de cadre OS, la barre de titre custom est draggable
  via `data-tauri-drag-region`.
- Permissions dans `capabilities/` : `default.json` (contrôles fenêtre + sidecar),
  `teams-web.json` et `outlook-web.json` (fenêtres web intégrées).
- Le cerveau `claude -p` suppose `claude` connecté (OAuth Ultra) sur le poste.
