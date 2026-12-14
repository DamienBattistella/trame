"""Find Trame Linux MCP endpoints reachable from the desktop."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection, HTTPException
from ipaddress import ip_address, ip_network
import json
import os
from pathlib import Path
import shutil
import subprocess
from typing import TypedDict

from winproc import _creationflags


TAILSCALE_IPV4 = ip_network("100.64.0.0/10")
# The existing default pairing server can also be reached via a subnet router.
SUBNET_SERVER = ("LS002279", "10.89.13.57")
MCP_PORT = 8732


class DiscoveredServer(TypedDict):
    name: str
    url: str


def _tailscale_status() -> dict:
    command = shutil.which("tailscale")
    if os.name == "nt":
        installed = Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Tailscale" / "tailscale.exe"
        if installed.is_file():
            command = str(installed)
    if not command:
        return {}
    try:
        result = subprocess.check_output(
            [command, "status", "--json"],
            stderr=subprocess.DEVNULL,
            timeout=3,
            creationflags=_creationflags(),
        )
        status = json.loads(result)
    except (OSError, subprocess.SubprocessError, ValueError):
        return {}
    return status if isinstance(status, dict) else {}


def _probe(ip: str) -> bool:
    # Connect directly to the candidate, without a system HTTP proxy or redirects.
    connection = HTTPConnection(ip, MCP_PORT, timeout=1)
    try:
        connection.request("GET", "/health")
        response = connection.getresponse()
        if response.status != 200:
            return False
        body = json.loads(response.read(16384))
        return isinstance(body, dict) and body.get("ok") is True and body.get("mode") == "linux-mcp"
    except (OSError, HTTPException, ValueError):
        return False
    finally:
        connection.close()


def discover_servers() -> list[DiscoveredServer]:
    status = _tailscale_status()
    if status.get("BackendState") != "Running":
        return []
    candidates: dict[str, str] = {}
    for peer in (status.get("Peer") or {}).values():
        if not peer.get("Online"):
            continue
        for address in peer.get("TailscaleIPs") or []:
            try:
                ip = ip_address(address)
            except ValueError:
                continue
            if ip in TAILSCALE_IPV4:
                candidates[str(ip)] = (peer.get("HostName") or str(ip))[:80]
                break
    fallback_name, fallback_ip = SUBNET_SERVER
    candidates.setdefault(fallback_ip, fallback_name)

    found: list[DiscoveredServer] = []
    with ThreadPoolExecutor(max_workers=24) as pool:
        for (ip, name), reachable in zip(candidates.items(), pool.map(_probe, candidates)):
            if not reachable:
                continue
            if ip == fallback_ip and any(server["name"].casefold() == name.casefold() for server in found):
                continue
            found.append({"name": name, "url": f"http://{ip}:{MCP_PORT}"})
    return sorted(found, key=lambda server: server["name"].casefold())
