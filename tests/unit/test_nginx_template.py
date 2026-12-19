"""Edge nginx (cti.conf.template): `/api/` ke `api`, kecuali route milik web."""

import re
from pathlib import Path

TEMPLATE = Path(__file__).parents[2] / "docker/nginx/templates/cti.conf.template"

# Route /api/* yang dimiliki web (apps/web/src/app/api/): harus tetap ke web.
WEB_LOCATIONS = ("/api/proxy/", "~ ^/api/auth/(login|logout|me)$")


def _locations() -> dict[str, str]:
    """Peta `modifier + path` location -> isi blok (tanpa komentar); blok tidak bersarang."""
    text = re.sub(r"#.*", "", TEMPLATE.read_text())
    return {
        re.sub(r"\s+", " ", m.group(1)): m.group(2)
        for m in re.finditer(r"location\s+((?:[=~]\s+)?[^\s{]+)\s*\{([^}]*)\}", text)
    }


def test_nginx_api_routing() -> None:
    locs = _locations()
    to_api = {p for p, body in locs.items() if "http://api:8000" in body}
    assert to_api == {"/taxii2/", "/api/v2/", "/api/"}
    for path in WEB_LOCATIONS:
        assert "http://web:3000" in locs[path], path
    # /api/auth/init (setup awal) tidak boleh terjangkau dari luar
    assert "return 404" in locs["= /api/auth/init"]


def test_api_locations_keep_forwarded_headers_and_dynamic_resolve() -> None:
    locs = _locations()
    for path in ("/taxii2/", "/api/v2/", "/api/"):
        body = locs[path]
        # variabel + proxy_pass $var: nginx resolve ulang `api` (sama seperti `web`)
        assert "set $cti_api http://api:8000;" in body
        assert "proxy_pass $cti_api;" in body
        assert "X-Forwarded-For $proxy_add_x_forwarded_for" in body
        assert "Host $http_host" in body
        assert "X-Forwarded-Proto $scheme" in body


def test_web_api_locations_keep_forwarded_headers() -> None:
    locs = _locations()
    for path in WEB_LOCATIONS:
        body = locs[path]
        assert "set $cti_web http://web:3000;" in body
        assert "proxy_pass $cti_web;" in body
        assert "X-Forwarded-For $proxy_add_x_forwarded_for" in body
