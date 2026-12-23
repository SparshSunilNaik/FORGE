"""Typed views of the JSON that a harness sends.

Unknown fields are ignored, so that a newer harness does not break an older client. A missing
required field is an error, because guessing would hide a mismatch.
"""

from __future__ import annotations

import re
from dataclasses import MISSING, dataclass, fields
from typing import Any, Mapping, TypeVar

T = TypeVar("T", bound="Model")


def camel(name: str) -> str:
    return re.sub(r"_([a-z])", lambda match: match[1].upper(), name)


@dataclass(frozen=True)
class Model:
    @classmethod
    def from_json(cls: type[T], data: Mapping[str, Any]) -> T:
        values = {}
        for field in fields(cls):
            key = camel(field.name)
            if key in data:
                values[field.name] = data[key]
            elif field.default is MISSING:
                raise ValueError(f"{cls.__name__} has no '{key}'. The harness may be a version that this client does not know.")
        return cls(**values)


@dataclass(frozen=True)
class Run(Model):
    id: str
    owner_id: str
    goal: str
    model: str
    #: queued, running, waiting, succeeded, failed or cancelled
    status: str
    steps: int
    correlation_id: str
    created_at: str
    answer: str | None = None
    error: Mapping[str, str] | None = None
    finished_at: str | None = None

    @property
    def ended(self) -> bool:
        return self.status in ("succeeded", "failed", "cancelled")


@dataclass(frozen=True)
class Approval(Model):
    id: str
    status: str
    requester: Mapping[str, str]
    process: Mapping[str, Any]
    action: str
    #: The arguments, with likely secrets removed.
    display: Any
    masked: bool
    digest: str
    risk: str
    correlation_id: str
    created_at: str
    expires_at: str
    resource: str | None = None
    reason: str | None = None
    decision: Mapping[str, Any] | None = None
    execution: Mapping[str, Any] | None = None


@dataclass(frozen=True)
class AuditEvent(Model):
    id: str
    at: str
    actor: Mapping[str, str]
    action: str
    outcome: str
    correlation_id: str
    metadata: Mapping[str, Any]
    resource: Mapping[str, str] | None = None
    permission: Mapping[str, str] | None = None


@dataclass(frozen=True)
class ToolDescriptor(Model):
    id: str
    description: str
    input_schema: Mapping[str, Any]
    output_schema: Mapping[str, Any]
    permissions: list[str]
    risk: str
    timeout_ms: int
    cancellable: bool
    approval: str
    origin: str
