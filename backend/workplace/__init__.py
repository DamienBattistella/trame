"""Intégrations Microsoft 365 & Workplace (SharePoint, OneDrive/Word, Clarity PPM).

Portage Python de l'implémentation Dedalus-ERP-PAS/dedalus-mcp, réutilisant les
cookies de session Entra déjà présents dans Trame (appairage Linux MCP ou session
locale). Aucun secret n'est journalisé ni renvoyé aux clients MCP.
"""

from workplace.session import WorkplaceError, WorkplaceSession, assert_allowed_url
from workplace.sharepoint import SharePointClient, build_kql_query
from workplace.onedrive import OneDriveClient, normalize_onedrive_path
from workplace.clarity import (
    ClarityClient,
    FR_PUBLIC_HOLIDAYS,
    build_clarity_actuals_payload,
    compute_missing_clarity_periods,
    escape_clarity_filter_value,
    parse_clarity_period_label,
    round_half_hour,
)

__all__ = [
    "WorkplaceError",
    "WorkplaceSession",
    "assert_allowed_url",
    "SharePointClient",
    "build_kql_query",
    "OneDriveClient",
    "normalize_onedrive_path",
    "ClarityClient",
    "FR_PUBLIC_HOLIDAYS",
    "build_clarity_actuals_payload",
    "compute_missing_clarity_periods",
    "escape_clarity_filter_value",
    "parse_clarity_period_label",
    "round_half_hour",
]
