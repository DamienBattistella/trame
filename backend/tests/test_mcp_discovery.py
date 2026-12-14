import io
import json
from unittest.mock import Mock

import mcp_discovery as discovery


def test_discovers_tailscale_peers_and_known_subnet_server(monkeypatch):
    monkeypatch.setattr(discovery, "_tailscale_status", lambda: {
        "BackendState": "Running",
        "Peer": {
            "a": {"Online": True, "HostName": "dev", "TailscaleIPs": ["100.64.0.10"]},
            "b": {"Online": False, "TailscaleIPs": ["100.64.0.11"]},
            "c": {"Online": True, "TailscaleIPs": ["8.8.8.8"]},
            "d": {"Online": True, "TailscaleIPs": ["100.64.0.12"]},
        },
    })
    probe = Mock(side_effect=lambda ip: ip != "100.64.0.12")
    monkeypatch.setattr(discovery, "_probe", probe)

    assert discovery.discover_servers() == [
        {"name": "dev", "url": "http://100.64.0.10:8732"},
        {"name": "LS002279", "url": "http://10.89.13.57:8732"},
    ]
    assert {call.args[0] for call in probe.call_args_list} == {
        "100.64.0.10", "100.64.0.12", "10.89.13.57",
    }


def test_skips_network_probes_when_tailscale_is_unavailable(monkeypatch):
    monkeypatch.setattr(discovery, "_tailscale_status", lambda: {})
    probe = Mock()
    monkeypatch.setattr(discovery, "_probe", probe)
    assert discovery.discover_servers() == []
    probe.assert_not_called()


def test_probe_requires_trame_linux_mcp_health(monkeypatch):
    connection = Mock()
    monkeypatch.setattr(discovery, "HTTPConnection", lambda *args, **kwargs: connection)
    for status, body, expected in [
        (200, {"ok": True, "mode": "linux-mcp"}, True),
        (200, {"ok": True}, False),
        (302, {"ok": True, "mode": "linux-mcp"}, False),
    ]:
        response = io.BytesIO(json.dumps(body).encode())
        response.status = status
        connection.getresponse.return_value = response
        assert discovery._probe("100.64.0.10") is expected
        connection.request.assert_called_with("GET", "/health")


def test_desktop_api_returns_detected_servers(make_client, monkeypatch):
    import app

    candidates = [{"name": "dev", "url": "http://100.64.0.10:8732"}]
    monkeypatch.setattr(app, "discover_servers", lambda: candidates)
    client, _, _ = make_client()
    assert client.get("/api/mcp/remotes/discover").json() == {"ok": True, "servers": candidates}
