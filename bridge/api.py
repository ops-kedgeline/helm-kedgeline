"""The server routes a phone needs."""
import http.client
import json
import urllib.error
import urllib.request


class Unavailable(Exception):
    """Network trouble, a 5xx or a token that is not accepted (yet): try again."""


class Refused(Exception):
    """The server said no to an event: sending it again won't help."""


class Api:
    def __init__(self, url: str, token: str) -> None:
        self._url = url.rstrip("/")
        self._token = token

    def next_card(self, wait: int) -> dict | None:
        reply = self._request("GET", f"/v1/device/next?wait={wait}", timeout=wait + 10)
        return reply and reply["card"]

    def event(self, event: dict) -> dict:
        return self._request("POST", "/v1/device/events", event)

    def glance(self, event_id: str, seen: list[str]) -> dict:
        return self._request("POST", "/v1/device/glance", {"event_id": event_id, "seen": seen})

    def info_bar(self, battery: int) -> dict:
        return self._request("POST", "/v1/device/info-bar", {"battery": battery})

    def _request(self, method: str, path: str, body: dict | None = None, timeout: int = 15):
        request = urllib.request.Request(
            self._url + path,
            method=method,
            data=None if body is None else json.dumps(body).encode(),
            headers={"Authorization": f"Bearer {self._token}", "Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                data = response.read()
                return json.loads(data) if data else None
        except urllib.error.HTTPError as error:
            with error:
                final = method == "POST" and error.code < 500 and error.code not in (401, 408, 429)
                kind = Refused if final else Unavailable
                detail = error.read(300).decode(errors="replace")
            raise kind(f"{method} {path}: {error.code} {detail}") from None
        except (OSError, http.client.HTTPException, ValueError) as error:
            raise Unavailable(f"{method} {path}: {error}") from None
