from __future__ import annotations

import ipaddress
import json
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Iterator

from ._models import Approval, AuditEvent, Run, ToolDescriptor

MAX_RESPONSE = 32 * 1024 * 1024


class ForgeError(Exception):
    """An error that the harness reported, or a failure to reach it."""

    def __init__(self, code: str, message: str, *, status: int | None = None, retryable: bool = False) -> None:
        super().__init__(message)
        self.code = code
        self.status = status
        self.retryable = retryable


class RunFailed(ForgeError):
    """A run ended without an answer. ``run`` has the details."""

    def __init__(self, run: Run) -> None:
        error = run.error or {}
        super().__init__(error.get("code", run.status.upper()), error.get("message", f"The run was {run.status}."))
        self.run = run


class _NoRedirects(urllib.request.HTTPRedirectHandler):
    """A redirect could carry the token to another server, so none is followed."""

    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        return None


def _is_loopback(host: str) -> bool:
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


class ForgeClient:
    """Starts runs and reads their results.

    ``token`` comes from ``npm run admin -- create-token``. A token cannot decide approvals: only
    people who signed in can.
    """

    def __init__(self, base_url: str, token: str, *, timeout: float = 30.0) -> None:
        url = urllib.parse.urlsplit(base_url)
        if url.scheme not in ("http", "https") or not url.hostname or url.username or url.password:
            raise ValueError("base_url must be an http or https address without a username.")
        if url.scheme == "http" and not _is_loopback(url.hostname):
            raise ValueError("Use https for a harness on another computer, because the token would be readable on the way.")
        self._base = base_url.rstrip("/")
        self._token = token
        self._timeout = timeout
        # Proxies are for the internet. A local harness must not be reached through one.
        handlers: list[Any] = [_NoRedirects()]
        if _is_loopback(url.hostname):
            handlers.append(urllib.request.ProxyHandler({}))
        self._opener = urllib.request.build_opener(*handlers)

    def __repr__(self) -> str:
        return f"ForgeClient({self._base!r})"

    def _call(self, method: str, path: str, body: Any = None, query: dict[str, Any] | None = None) -> Any:
        url = self._base + path
        if query:
            url += "?" + urllib.parse.urlencode({key: value for key, value in query.items() if value is not None})
        headers = {"Authorization": f"Bearer {self._token}", "Accept": "application/json"}
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        request = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with self._opener.open(request, timeout=self._timeout) as response:
                raw = response.read(MAX_RESPONSE + 1)
        except urllib.error.HTTPError as error:
            with error:
                raise self._reported(error) from None
        except (urllib.error.URLError, TimeoutError, ConnectionError) as error:
            raise ForgeError("UNREACHABLE", f"Cannot reach the harness at {self._base}.", retryable=True) from error
        if len(raw) > MAX_RESPONSE:
            raise ForgeError("RESPONSE_TOO_LARGE", "The response is too large.")
        try:
            return json.loads(raw) if raw else None
        except ValueError:
            raise ForgeError("BAD_RESPONSE", "The harness did not answer with JSON.") from None

    @staticmethod
    def _reported(error: urllib.error.HTTPError) -> ForgeError:
        try:
            details = json.loads(error.read(65_536))["error"]
            return ForgeError(details["code"], details["message"], status=error.code, retryable=bool(details.get("retryable")))
        except (ValueError, KeyError, TypeError):
            return ForgeError("HTTP_ERROR", f"The harness answered with status {error.code}.", status=error.code)

    @staticmethod
    def _id(value: str) -> str:
        return urllib.parse.quote(value, safe="")

    def start_run(self, goal: str, *, model: str | None = None, idempotency_key: str | None = None) -> Run:
        """Start a run. With a key, calling again returns the same run instead of a second one."""
        body = {"goal": goal, "model": model, "idempotencyKey": idempotency_key}
        return Run.from_json(self._call("POST", "/api/runs", {key: value for key, value in body.items() if value is not None}))

    def run(self, run_id: str) -> Run:
        return Run.from_json(self._call("GET", f"/api/runs/{self._id(run_id)}"))

    def runs(self, *, limit: int = 50) -> list[Run]:
        return [Run.from_json(item) for item in self._call("GET", "/api/runs", query={"limit": limit})["runs"]]

    def cancel(self, run_id: str) -> Run:
        return Run.from_json(self._call("POST", f"/api/runs/{self._id(run_id)}/cancel", {}))

    def watch(self, run_id: str, *, timeout: float = 600.0, interval: float = 0.5) -> Iterator[Run]:
        """Yield the run each time its status or step count changes, until it ends."""
        deadline = time.monotonic() + timeout
        seen: tuple[str, int] | None = None
        while True:
            run = self.run(run_id)
            if (run.status, run.steps) != seen:
                seen = (run.status, run.steps)
                yield run
            if run.ended:
                return
            if time.monotonic() >= deadline:
                raise ForgeError("TIMEOUT", f"The run is still {run.status}. It goes on without this client.", retryable=True)
            time.sleep(interval)

    def result(self, run_id: str, *, timeout: float = 600.0) -> str:
        """Wait for the answer. Raises RunFailed if there is none."""
        run = None
        for run in self.watch(run_id, timeout=timeout):
            pass
        assert run is not None
        if run.status != "succeeded" or run.answer is None:
            raise RunFailed(run)
        return run.answer

    def tools(self) -> list[ToolDescriptor]:
        return [ToolDescriptor.from_json(item) for item in self._call("GET", "/api/tools")["tools"]]

    def approvals(self, *, status: str | None = None, limit: int = 50) -> list[Approval]:
        return [Approval.from_json(item) for item in self._call("GET", "/api/approvals", query={"status": status, "limit": limit})["approvals"]]

    def audit(self, *, correlation_id: str | None = None, action: str | None = None, limit: int = 200) -> Iterator[AuditEvent]:
        """All matching events, newest first, fetched page by page. Needs ``audit:read``."""
        cursor = None
        while True:
            page = self._call("GET", "/api/audit", query={"correlationId": correlation_id, "action": action, "limit": limit, "cursor": cursor})
            yield from (AuditEvent.from_json(item) for item in page["events"])
            cursor = page.get("next")
            if cursor is None:
                return
