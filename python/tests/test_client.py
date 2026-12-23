import json
import threading
import unittest
from dataclasses import MISSING, fields
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from forge_client import Approval, AuditEvent, ForgeClient, ForgeError, Run, RunFailed, ToolDescriptor
from forge_client._models import camel

CONTRACTS = Path(__file__).parents[2] / "contracts"
RUN = {"id": "run_1", "ownerId": "u", "goal": "g", "model": "m", "status": "queued", "steps": 0, "correlationId": "c", "createdAt": "t", "answer": None, "error": None, "finishedAt": None}


class ContractTests(unittest.TestCase):
    """The models must match the schemas that the TypeScript packages generate."""

    def test_models_match_the_schemas(self) -> None:
        for model, name in ((Approval, "approval"), (AuditEvent, "audit-event"), (ToolDescriptor, "tool-descriptor")):
            with self.subTest(name):
                schema = json.loads((CONTRACTS / f"{name}.schema.json").read_text(encoding="utf-8"))
                self.assertEqual({camel(field.name) for field in fields(model)}, set(schema["properties"]))
                self.assertEqual({camel(field.name) for field in fields(model) if field.default is MISSING}, set(schema["required"]))

    def test_unknown_fields_are_ignored_and_missing_ones_are_not(self) -> None:
        self.assertEqual(Run.from_json({**RUN, "new": 1}).owner_id, "u")
        with self.assertRaisesRegex(ValueError, "ownerId"):
            Run.from_json({key: value for key, value in RUN.items() if key != "ownerId"})


class ClientTests(unittest.TestCase):
    def setUp(self) -> None:
        test = self
        test.requests = []
        test.replies = []

        class Handler(BaseHTTPRequestHandler):
            def handle_any(self) -> None:
                body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
                test.requests.append((self.command, self.path, dict(self.headers), json.loads(body) if body else None))
                status, reply, headers = (*test.replies.pop(0), {})[:3]
                data = reply if isinstance(reply, bytes) else json.dumps(reply).encode()
                self.send_response(status)
                for key, value in headers.items():
                    self.send_header(key, value)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            do_GET = do_POST = handle_any

            def log_message(self, *args: object) -> None:
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.url = f"http://127.0.0.1:{server.server_port}"
        self.client = ForgeClient(self.url, "secret-token")

    def test_a_run_from_start_to_answer(self) -> None:
        self.replies += [(202, RUN), (200, {**RUN, "status": "running"}), (200, {**RUN, "status": "succeeded", "steps": 1, "answer": "42"})]
        run = self.client.start_run("g", idempotency_key="k")
        self.assertEqual(self.client.result(run.id), "42")
        method, path, headers, body = self.requests[0]
        self.assertEqual((method, path, body), ("POST", "/api/runs", {"goal": "g", "idempotencyKey": "k"}))
        self.assertEqual(headers["Authorization"], "Bearer secret-token")

    def test_failures_keep_their_code(self) -> None:
        self.replies += [(403, {"error": {"code": "FORBIDDEN", "message": "Not allowed.", "retryable": False}}), (500, b"<html>"), (200, b"nonsense")]
        for code in ("FORBIDDEN", "HTTP_ERROR", "BAD_RESPONSE"):
            with self.assertRaises(ForgeError) as caught:
                self.client.run("x")
            self.assertEqual(caught.exception.code, code)
        self.replies.append((200, {**RUN, "status": "failed", "error": {"code": "STEP_LIMIT", "message": "Too long."}}))
        with self.assertRaises(RunFailed) as failed:
            self.client.result("run_1")
        self.assertEqual((failed.exception.code, failed.exception.run.status), ("STEP_LIMIT", "failed"))

    def test_audit_follows_pages(self) -> None:
        event = {"id": "a", "at": "t", "actor": {}, "action": "x.y", "outcome": "success", "correlationId": "c", "metadata": {}}
        self.replies += [(200, {"events": [event], "next": "7"}), (200, {"events": [{**event, "id": "b"}]})]
        self.assertEqual([item.id for item in self.client.audit(correlation_id="c")], ["a", "b"])
        self.assertIn("cursor=7", self.requests[1][1])

    def test_ids_cannot_change_the_path(self) -> None:
        self.replies.append((404, {"error": {"code": "NOT_FOUND", "message": "Nothing here."}}))
        with self.assertRaises(ForgeError):
            self.client.run("../audit?x=1")
        self.assertEqual(self.requests[0][1], "/api/runs/..%2Faudit%3Fx%3D1")

    def test_the_token_stays_with_its_server(self) -> None:
        self.replies.append((302, b"", {"Location": f"{self.url}/elsewhere"}))
        with self.assertRaises(ForgeError):
            self.client.run("x")
        self.assertEqual(len(self.requests), 1, "the redirect was not followed")
        self.assertNotIn("secret-token", repr(self.client))
        for bad in ("http://harness.example.com", "ftp://127.0.0.1", "https://user:pass@harness.example.com", "nonsense"):
            with self.assertRaises(ValueError):
                ForgeClient(bad, "t")

    def test_an_unreachable_harness(self) -> None:
        with self.assertRaises(ForgeError) as caught:
            ForgeClient("http://127.0.0.1:9", "t").runs()
        self.assertEqual((caught.exception.code, caught.exception.retryable), ("UNREACHABLE", True))


if __name__ == "__main__":
    unittest.main()
