from __future__ import annotations

import asyncio
import hashlib
import json
import os
import sys
import threading
import time
from pathlib import Path
from typing import TYPE_CHECKING, Any, Optional

if TYPE_CHECKING:
    from playwright.async_api import BrowserContext, Page

TEAMS_URL = "https://teams.cloud.microsoft/"
OUTLOOK_URL = "https://outlook.office.com/mail/"
DEFAULT_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0"
)


def _find_chromium_executable() -> Optional[str]:
    env_bin = os.environ.get("TRAME_CHROMIUM_BIN")
    if env_bin and Path(env_bin).exists():
        return env_bin
    cache_root = Path.home() / ".cache" / "ms-playwright"
    if cache_root.exists():
        candidates = sorted(cache_root.glob("chromium-*/chrome-linux64/chrome"), reverse=True)
        if candidates:
            return str(candidates[0])
    return None


def _bridge_fingerprint(script_text: str) -> str:
    return hashlib.sha256(script_text.encode("utf-8")).hexdigest()[:12]


def _tauri_shim_js() -> str:
    return """
(() => {
  if (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.__trameLinuxShim) return;
  const invoke = async (cmd, args) => {
    if (cmd === "teams_bridge_reply" && typeof window.__trameLinuxTeamsReply === "function") {
      return await window.__trameLinuxTeamsReply(args && args.payload);
    }
    if (cmd === "outlook_bridge_reply" && typeof window.__trameLinuxOutlookReply === "function") {
      return await window.__trameLinuxOutlookReply(args && args.payload);
    }
    if (cmd === "teams_type_trusted" && typeof window.__trameLinuxTypeTrusted === "function") {
      return await window.__trameLinuxTypeTrusted(args && args.text);
    }
    return null;
  };
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    value: Object.freeze({ invoke, __trameLinuxShim: true }),
    writable: false,
    configurable: true,
  });
})();
"""


# Relance d'une page dont le processus de rendu est mort (souvent tué par manque de mémoire) :
# l'attente double à chaque plantage rapproché, pour ne pas relancer en boucle.
REVIVE_FIRST_S = 2.0
REVIVE_MAX_S = 300.0
REVIVE_WINDOW_S = 900.0


def _is_crash(exc: BaseException) -> bool:
    text = str(exc).lower()
    return any(mark in text for mark in ("target crashed", "page crashed", "target closed", "has been closed"))


class LinuxHeadlessBridge:
    """Pilote Chromium headless persistant pour faire tourner teams-bridge.js et
    outlook-bridge.js sur un serveur Linux sans interface graphique."""

    def __init__(
        self,
        watcher: Any,
        profile_dir: Path,
        repo_root: Path,
        initial_session: Optional[dict[str, Any]] = None,
    ) -> None:
        self.watcher = watcher
        self.profile_dir = Path(profile_dir)
        self.repo_root = Path(repo_root)
        self._initial_session = initial_session
        self._thread: Optional[threading.Thread] = None
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._stop_event: Optional[asyncio.Event] = None
        self._context: Optional[BrowserContext] = None
        self._teams_page: Optional[Page] = None
        self._outlook_page: Optional[Page] = None
        self._bridge_scripts: dict[str, tuple[str, ...]] = {}
        # Pages plantées ("teams", "outlook"), jusqu'à leur relance, et dates des plantages récents.
        self._down: set[str] = set()
        self._crashes: dict[str, list[float]] = {"teams": [], "outlook": []}
        self._revivals: set[asyncio.Task] = set()
        self._ready = threading.Event()
        self._status_lock = threading.Lock()
        self._status: dict[str, Any] = {
            "running": False,
            "teamsUrl": "",
            "outlookUrl": "",
            "teamsAuthenticated": False,
            "outlookAuthenticated": False,
            "lastError": None,
            "lastSessionImport": None,
            "teamsCrashed": False,
            "outlookCrashed": False,
            "crashes": 0,
        }

    def _teams_bridge_driver(self) -> Any:
        return getattr(self.watcher.driver, "inner", self.watcher.driver)

    def _set_status(self, **kwargs: Any) -> None:
        with self._status_lock:
            self._status.update(kwargs)

    def status(self) -> dict[str, Any]:
        with self._status_lock:
            return dict(self._status)

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._thread = threading.Thread(target=self._run_thread, name="trame-linux-browser", daemon=True)
        self._thread.start()
        self._ready.wait(timeout=30.0)

    def stop(self) -> None:
        if self._loop and self._stop_event:
            self._loop.call_soon_threadsafe(self._stop_event.set)
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=10.0)

    def apply_session_bundle(self, bundle: dict[str, Any]) -> dict[str, Any]:
        """Injecte les cookies et le stockage web importés depuis Windows dans le
        profil Chromium persistant puis recharge Teams et Outlook."""
        if not self._loop or not self._ready.is_set():
            return {"reloaded": False, "reason": "browser_not_ready"}
        fut = asyncio.run_coroutine_threadsafe(self._apply_session_async(bundle), self._loop)
        try:
            return fut.result(timeout=45.0)
        except Exception as exc:
            self._set_status(lastError=str(exc))
            return {"reloaded": False, "error": str(exc)}

    def _run_thread(self) -> None:
        self._loop = asyncio.new_event_loop()
        asyncio.set_event_loop(self._loop)
        try:
            self._loop.run_until_complete(self._main())
        except Exception as exc:
            self._set_status(running=False, lastError=str(exc))
            print(f"[trame-linux] erreur navigateur headless : {exc!r}", file=sys.stderr)
        finally:
            self._ready.set()
            self._loop.close()

    async def _main(self) -> None:
        self._stop_event = asyncio.Event()
        self.profile_dir.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(self.profile_dir, 0o700)
        except OSError:
            pass

        teams_js = (self.repo_root / "ui" / "src-tauri" / "teams-bridge.js").read_text(encoding="utf-8")
        outlook_js = (self.repo_root / "ui" / "src-tauri" / "outlook-bridge.js").read_text(encoding="utf-8")
        fp = _bridge_fingerprint(teams_js)
        os.environ["TRAME_BRIDGE"] = fp

        user_agent = (
            (self._initial_session or {}).get("userAgent")
            or os.environ.get("TRAME_LINUX_UA")
            or DEFAULT_USER_AGENT
        )
        executable = _find_chromium_executable()

        from playwright.async_api import async_playwright

        async with async_playwright() as pw:
            launch_kwargs: dict[str, Any] = {
                "headless": True,
                "user_agent": user_agent,
                "viewport": {"width": 1280, "height": 800},
                "args": [
                    "--disable-blink-features=AutomationControlled",
                    "--no-first-run",
                    "--disable-dev-shm-usage",
                ],
            }
            if executable:
                launch_kwargs["executable_path"] = executable

            self._context = await pw.chromium.launch_persistent_context(
                str(self.profile_dir), **launch_kwargs
            )
            await self._context.add_init_script(_tauri_shim_js())

            self._teams_page = self._context.pages[0] if self._context.pages else await self._context.new_page()
            self._outlook_page = await self._context.new_page()

            self._bridge_scripts = {"teams": (teams_js, fp), "outlook": (outlook_js,)}
            await self._wire("teams", self._teams_page)
            await self._wire("outlook", self._outlook_page)

            if self._initial_session:
                await self._apply_session_async(self._initial_session)
            else:
                await self._navigate_both()

            self._set_status(running=True, lastError=None)
            self._ready.set()

            tasks = [
                asyncio.create_task(self._pump_teams()),
                asyncio.create_task(self._pump_outlook()),
                asyncio.create_task(self._monitor_status()),
            ]
            await self._stop_event.wait()
            tasks += list(self._revivals)
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            await self._context.close()
            self._set_status(running=False)

    async def _wire(self, kind: str, page: Page) -> None:
        page.on("crash", lambda _page=None: self._page_crashed(kind, page))
        wire = self._wire_teams_page if kind == "teams" else self._wire_outlook_page
        await wire(page, *self._bridge_scripts[kind])

    def _page_crashed(self, kind: str, page: Any) -> None:
        """Le processus de rendu d'une page est mort : elle ne répondra plus jamais. Teams
        n'est plus annoncé prêt (les envois attendent dans la file) et la page est relancée."""
        if kind in self._down or page is not getattr(self, f"_{kind}_page"):
            return
        now = time.monotonic()
        recent = [at for at in self._crashes[kind] if now - at < REVIVE_WINDOW_S]
        self._crashes[kind] = [*recent, now]
        self._down.add(kind)
        self._set_status(**{f"{kind}Crashed": True, f"{kind}Authenticated": False},
                         crashes=self.status()["crashes"] + 1, lastError=f"{kind} : la page a planté, relance en cours")
        print(f"[trame-linux] la page {kind} a planté, relance", file=sys.stderr)
        task = asyncio.get_running_loop().create_task(self._revive(kind, len(recent)))
        self._revivals.add(task)
        task.add_done_callback(self._revivals.discard)

    async def _revive(self, kind: str, attempt: int) -> None:
        """Remplace la page plantée par une neuve : le profil persistant garde la session."""
        if kind == "teams":
            await asyncio.to_thread(self.watcher.teams_ready, False)
        while True:
            await asyncio.sleep(min(REVIVE_MAX_S, REVIVE_FIRST_S * 2 ** min(attempt, 10)))
            attempt += 1
            fresh: Any = None
            try:
                fresh = await self._context.new_page()
                await self._wire(kind, fresh)
                await fresh.goto(TEAMS_URL if kind == "teams" else OUTLOOK_URL,
                                 wait_until="domcontentloaded", timeout=30000)
            except Exception as exc:
                self._set_status(lastError=f"{kind} : relance échouée ({exc})")
                await self._close_quietly(fresh)
                continue
            old = getattr(self, f"_{kind}_page")
            setattr(self, f"_{kind}_page", fresh)
            self._down.discard(kind)
            self._set_status(**{f"{kind}Crashed": False}, lastError=None)
            await self._close_quietly(old)
            await self._refresh_page_status()
            return

    @staticmethod
    async def _close_quietly(page: Any) -> None:
        if page is None:
            return
        try:
            await asyncio.wait_for(page.close(), timeout=5.0)
        except Exception:
            pass

    async def _wire_teams_page(self, page: Page, teams_js: str, fp: str) -> None:
        bridge_driver = self._teams_bridge_driver()

        async def on_teams_reply(payload: Any) -> None:
            if not isinstance(payload, dict):
                return
            bridge_driver.deliver(
                payload.get("id"),
                bool(payload.get("ok")),
                payload.get("result"),
                payload.get("error"),
            )

        async def on_type_trusted(text: str) -> None:
            if text:
                await page.keyboard.insert_text(str(text))

        await page.expose_function("__trameLinuxTeamsReply", on_teams_reply)
        await page.expose_function("__trameLinuxTypeTrusted", on_type_trusted)
        await page.add_init_script(f"globalThis.__trameBridge={json.dumps(fp)};\n{teams_js}")

    async def _wire_outlook_page(self, page: Page, outlook_js: str) -> None:
        async def on_outlook_reply(payload: Any) -> None:
            if not isinstance(payload, dict):
                return
            kind = payload.get("kind")
            if kind == "op":
                self.watcher.outlook_mail.deliver(
                    payload.get("id"),
                    bool(payload.get("ok")),
                    payload.get("result"),
                    payload.get("error"),
                )
            elif kind in ("capture", "probe", "shape", "selftest"):
                self.watcher.record_outlook_capture(payload)

        await page.expose_function("__trameLinuxOutlookReply", on_outlook_reply)
        await page.add_init_script(outlook_js)

    async def _navigate_both(self) -> None:
        if self._teams_page:
            try:
                await self._teams_page.goto(TEAMS_URL, wait_until="domcontentloaded", timeout=30000)
            except Exception as exc:
                self._set_status(lastError=f"teams goto: {exc}")
        if self._outlook_page:
            try:
                await self._outlook_page.goto(OUTLOOK_URL, wait_until="domcontentloaded", timeout=30000)
            except Exception as exc:
                self._set_status(lastError=f"outlook goto: {exc}")
        await self._refresh_page_status()

    async def _apply_session_async(self, bundle: dict[str, Any]) -> dict[str, Any]:
        assert self._context is not None
        cookies = bundle.get("cookies") or []
        added_cookies = 0
        if cookies:
            try:
                await self._context.add_cookies(cookies)
                added_cookies = len(cookies)
            except Exception:
                # Fallback cookie par cookie si un cookie est mal formé
                for cookie in cookies:
                    try:
                        await self._context.add_cookies([cookie])
                        added_cookies += 1
                    except Exception:
                        continue

        origins = bundle.get("origins") or []
        applied_origins = 0
        if origins:
            seeder = await self._context.new_page()
            try:
                for entry in origins:
                    origin = entry.get("origin") or ""
                    if not origin.startswith("https://"):
                        continue
                    try:
                        await seeder.goto(origin, wait_until="domcontentloaded", timeout=15000)
                        ls = entry.get("localStorage") or []
                        ss = entry.get("sessionStorage") or []
                        await seeder.evaluate(
                            """([ls, ss]) => {
                                for (const item of ls) {
                                    try { localStorage.setItem(item.name, item.value); } catch {}
                                }
                                for (const item of ss) {
                                    try { sessionStorage.setItem(item.name, item.value); } catch {}
                                }
                            }""",
                            [ls, ss],
                        )
                        applied_origins += 1
                    except Exception:
                        continue
            finally:
                await seeder.close()

        await self._navigate_both()
        self._set_status(lastSessionImport=time.time(), lastError=None)
        status = self.status()
        return {
            "reloaded": True,
            "cookiesApplied": added_cookies,
            "originsApplied": applied_origins,
            "teamsUrl": status["teamsUrl"],
            "outlookUrl": status["outlookUrl"],
            "teamsAuthenticated": status["teamsAuthenticated"],
            "outlookAuthenticated": status["outlookAuthenticated"],
        }

    async def _refresh_page_status(self) -> None:
        t_url = self._teams_page.url if self._teams_page else ""
        o_url = self._outlook_page.url if self._outlook_page else ""
        # Une page plantée garde son adresse : elle n'est pas connectée pour autant.
        t_auth = bool("teams" not in self._down and t_url.startswith("https://teams.") and "login.microsoftonline.com" not in t_url)
        o_auth = bool(
            "outlook" not in self._down
            and ("outlook.office" in o_url or "outlook.cloud.microsoft" in o_url)
            and "login.microsoftonline.com" not in o_url
        )
        self._set_status(
            teamsUrl=t_url,
            outlookUrl=o_url,
            teamsAuthenticated=t_auth,
            outlookAuthenticated=o_auth,
        )
        if not t_auth:
            if getattr(self.watcher.state, "selftest_ok", False):
                self.watcher.teams_ready(False)
            return
        if not getattr(self.watcher.state, "selftest_ok", False):
            asyncio.create_task(asyncio.to_thread(self.watcher.teams_ready, True))
        elif not self.watcher.state.watchlist and not getattr(self, "_syncing_watchlist", False):
            self._syncing_watchlist = True
            asyncio.create_task(self._sync_watchlist_once())

    async def _sync_watchlist_once(self) -> None:
        try:
            await asyncio.to_thread(self.watcher._read_conversations, self.watcher.driver.list_conversations)
        except Exception:
            pass
        finally:
            self._syncing_watchlist = False

    async def _monitor_status(self) -> None:
        while self._stop_event and not self._stop_event.is_set():
            await self._refresh_page_status()
            await asyncio.sleep(5.0)

    async def _pump_teams(self) -> None:
        bridge_driver = self._teams_bridge_driver()
        while self._stop_event and not self._stop_event.is_set():
            if "teams" in self._down:
                # Rien n'est pris tant que la page est morte : le relais passe pour coupé et les envois attendent.
                await asyncio.sleep(0.5)
                continue
            cmds = await asyncio.to_thread(bridge_driver.next_commands, 1.0, 4)
            if not cmds or not self._teams_page:
                continue
            page = self._teams_page
            for cmd in cmds:
                try:
                    await page.evaluate(
                        "(cmd) => { if (window.__trame && window.__trame.run) window.__trame.run(cmd); }",
                        cmd,
                    )
                except Exception as exc:
                    bridge_driver.deliver(cmd.get("id"), False, None, str(exc))
                    if _is_crash(exc):
                        self._page_crashed("teams", page)

    async def _pump_outlook(self) -> None:
        while self._stop_event and not self._stop_event.is_set():
            if "outlook" in self._down:
                # Rien n'est pris tant que la page est morte : le relais passe pour coupé et les envois attendent.
                await asyncio.sleep(0.5)
                continue
            cmds = await asyncio.to_thread(self.watcher.outlook_mail.next_commands, 1.0, 4)
            if not cmds or not self._outlook_page:
                continue
            page = self._outlook_page
            for cmd in cmds:
                try:
                    await page.evaluate(
                        "(cmd) => { if (window.__trameOutlookRun) window.__trameOutlookRun(cmd); }",
                        cmd,
                    )
                except Exception as exc:
                    self.watcher.outlook_mail.deliver(cmd.get("id"), False, None, str(exc))
                    if _is_crash(exc):
                        self._page_crashed("outlook", page)
