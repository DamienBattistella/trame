"""Who is calling the engine, and where the local network can reach it.

The engine is loopback-only unless the user opens the MCP server to the local network
(Réglages › MCP). Then it listens on every interface, and the caller's address decides
what it may reach: this machine keeps the whole API, a private address gets /mcp only."""
from __future__ import annotations
import ipaddress
import socket
from typing import Optional, Union

IPAddress = Union[ipaddress.IPv4Address, ipaddress.IPv6Address]

# RFC 1918, link-local, the CGNAT range (Tailscale addresses) and their IPv6 counterparts.
# ipaddress.is_private is too wide: it also covers documentation and benchmark ranges.
LAN_NETWORKS = tuple(ipaddress.ip_network(n) for n in (
    "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16", "100.64.0.0/10",
    "fc00::/7", "fe80::/10",
))


def remote_ip(scope: dict) -> Optional[IPAddress]:
    """Address of a caller on another machine; None when the call comes from this one.
    A peer that is not an IP address only exists with in-process transports (tests):
    uvicorn always reports the TCP peer."""
    client = scope.get("client")
    if not client:
        return None
    try:
        ip = ipaddress.ip_address(str(client[0]).split("%", 1)[0])
    except ValueError:
        return None
    ip = getattr(ip, "ipv4_mapped", None) or ip
    return None if ip.is_loopback else ip


def is_lan(ip: IPAddress) -> bool:
    return any(ip in net for net in LAN_NETWORKS)


def addresses() -> list[str]:
    """This machine's private IPv4 addresses, the one of the default route first."""
    found: list[str] = []
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("10.255.255.255", 1))  # UDP: picks the route, sends nothing
            found.append(s.getsockname()[0])
    except OSError:
        pass
    try:
        found += socket.gethostbyname_ex(socket.gethostname())[2]
    except OSError:
        pass
    out: list[str] = []
    for a in found:
        try:
            ip = ipaddress.ip_address(a)
        except ValueError:
            continue
        if a not in out and not ip.is_loopback and is_lan(ip):
            out.append(a)
    return out


def bind_host(cfg: dict) -> str:
    """Every interface only when the MCP server is on and opened to the local network."""
    mcp = cfg.get("mcp") or {}
    return "0.0.0.0" if mcp.get("enabled") and mcp.get("lan") else "127.0.0.1"
