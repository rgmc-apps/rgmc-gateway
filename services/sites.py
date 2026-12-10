import time
import logging
from urllib.parse import urlparse

import requests as http_requests

from config import SUPABASE_URL, SUPABASE_SERVICE_KEY, SITES_FALLBACK
from services.supabase import supabase_req

logger = logging.getLogger(__name__)


def favicon_url(url: str | None, size: int = 32) -> str | None:
    """Derives a favicon image URL from a system's primary URL's hostname."""
    if not url:
        return None
    host = urlparse(url).hostname
    if not host:
        return None
    return f"https://www.google.com/s2/favicons?sz={size}&domain={host}"


# Many systems use internal/vanity URLs (e.g. "*.cloud.run") that Google's
# favicon service can never crawl, so for those we bundle a real icon pulled
# from the system's own local codebase instead. Falls back to favicon_url()
# for everything else.
LOCAL_SYSTEM_ICONS = {
    "travel-expense":         "system-icons/travel-expense.svg",
    "creatives":              "system-icons/creatives.ico",
    "production":             "system-icons/production.png",
    "sbic-inventory-pick":    "system-icons/sbic-inventory-pick.png",
    "sbic-manual-trigger":    "system-icons/sbic-manual-trigger.png",
    "sbic-invoice-separator": "system-icons/sbic-invoice-separator.png",
    "rgmc-gateway":           "logo.png",
}


def system_icon_url(system_id: str | None, primary_url: str | None) -> str | None:
    """Prefers a bundled local icon for the system, falling back to favicon_url()."""
    if system_id and system_id in LOCAL_SYSTEM_ICONS:
        return f"/static/{LOCAL_SYSTEM_ICONS[system_id]}"
    return favicon_url(primary_url)


# Proof-of-concept hover preview: a handful of hand-captured screenshots of a
# system's main pages (login, dashboard, etc.), shown on hover in the helpdesk
# system picker. Bundled locally for the same reason icons are — most of these
# systems require login or are internal-only, so a live iframe preview isn't
# reliable.
LOCAL_SYSTEM_PREVIEWS = {
    "rgmc-gateway": [
        "system-previews/rgmc-gateway/dashboard.jpg",
        "system-previews/rgmc-gateway/admin.jpg",
        "system-previews/rgmc-gateway/developer-board.jpg",
        "system-previews/rgmc-gateway/workspace.jpg",
        "system-previews/rgmc-gateway/issues.jpg",
    ],
    "rgmc-gcp-api":           ["system-previews/rgmc-gcp-api/swagger.jpg"],
    "rgmc-inventory-api-2":   ["system-previews/rgmc-inventory-api-2/swagger.jpg"],
    "sbic-inventory-pick":    ["system-previews/sbic-inventory-pick/login.jpg"],
    "sbic-manual-trigger":    ["system-previews/sbic-manual-trigger/dashboard.jpg"],
    "sbic-po-uploader":       ["system-previews/sbic-po-uploader/upload.jpg"],
    "sbic-invoice-separator": ["system-previews/sbic-invoice-separator/upload.jpg"],
    "sbic-ra-upload":         ["system-previews/sbic-ra-upload/upload.jpg"],
    "travel-expense":         ["system-previews/travel-expense/login.jpg"],
    "production":             ["system-previews/production/login.jpg"],
    "garment-attributes":     ["system-previews/garment-attributes/home.jpg"],
    "rgmc-consignment-app":   ["system-previews/rgmc-consignment-app/splash.jpg"],
    # All Microsoft Dynamics NAV sites render the same generic sign-in page —
    # one shared screenshot instead of ten identical copies.
    "keywestone":             ["system-previews/nav-sites/login.jpg"],
    "nav-keywest":            ["system-previews/nav-sites/login.jpg"],
    "nav-alvita-prod":        ["system-previews/nav-sites/login.jpg"],
    "nav-covent-runway-prod": ["system-previews/nav-sites/login.jpg"],
    "nav-lgap-prod":          ["system-previews/nav-sites/login.jpg"],
    "nav-manila-taste":       ["system-previews/nav-sites/login.jpg"],
    "nav-richfield-live":     ["system-previews/nav-sites/login.jpg"],
    "nav-other-comp-prod":    ["system-previews/nav-sites/login.jpg"],
    "nav-suncoast-prod":      ["system-previews/nav-sites/login.jpg"],
    "nav-usgi-prod-live":     ["system-previews/nav-sites/login.jpg"],
    "nav-usgi-lgap-uat":      ["system-previews/nav-sites/login.jpg"],
}


def system_preview_urls(system_id: str | None) -> list[str]:
    paths = LOCAL_SYSTEM_PREVIEWS.get(system_id or "", [])
    return [f"/static/{p}" for p in paths]


def site_icon_url(site: dict) -> str | None:
    return system_icon_url(site.get("id"), site.get("primary_url"))


class SystemNotFoundError(Exception):
    pass


def ping_system_by_id(system_id: str) -> dict:
    """Checks a system's configured URL for reachability. Raises SystemNotFoundError if unknown."""
    rows = supabase_req("GET", "/systems", params={"id": f"eq.{system_id}", "select": "id,name,primary_url,backup_url"})
    if not rows:
        raise SystemNotFoundError(system_id)

    system = rows[0]
    url = system.get("primary_url") or system.get("backup_url")
    if not url:
        return {"id": system_id, "name": system.get("name"), "status": "no_url", "error": "No URL configured"}

    t0 = time.monotonic()
    try:
        resp = http_requests.head(url, timeout=8, allow_redirects=True)
        if resp.status_code == 405:
            resp = http_requests.get(url, timeout=8, allow_redirects=True, stream=True)
        latency_ms = round((time.monotonic() - t0) * 1000)
        status = "ok" if resp.status_code < 500 else "error"
        return {
            "id":          system_id,
            "name":        system.get("name"),
            "url":         url,
            "status":      status,
            "http_status": resp.status_code,
            "latency_ms":  latency_ms,
        }
    except http_requests.Timeout:
        latency_ms = round((time.monotonic() - t0) * 1000)
        return {"id": system_id, "name": system.get("name"), "url": url, "status": "timeout", "latency_ms": latency_ms}
    except Exception as exc:
        latency_ms = round((time.monotonic() - t0) * 1000)
        return {"id": system_id, "name": system.get("name"), "url": url, "status": "down", "latency_ms": latency_ms, "error": str(exc)}

_sites_cache: list | None = None
_sites_cache_ts: float = 0.0
_SITES_CACHE_TTL = 300  # seconds


def get_sites() -> list:
    global _sites_cache, _sites_cache_ts
    now = time.time()
    if _sites_cache is not None and (now - _sites_cache_ts) < _SITES_CACHE_TTL:
        return _sites_cache
    if SUPABASE_URL and SUPABASE_SERVICE_KEY:
        try:
            rows = supabase_req("GET", "/systems", params={
                "select":     "id,name,category,primary_url,primary_label,backup_url,backup_label,is_windows_based,windows_launcher_url,windows_manifest_url,is_task,is_wip",
                "is_visible": "eq.true",
                "order":      "sort_order.asc,name.asc",
            })
            if rows:
                _sites_cache = rows
                _sites_cache_ts = now
                return _sites_cache
        except Exception as exc:
            logger.warning("Failed to load sites from DB, using fallback: %s", exc)
    _sites_cache = SITES_FALLBACK
    _sites_cache_ts = now
    return _sites_cache


def _invalidate_sites_cache():
    global _sites_cache
    _sites_cache = None
