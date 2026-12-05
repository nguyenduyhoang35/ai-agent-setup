# SPDX-License-Identifier: MIT
# From ai-agent-setup foundation impl.backend.py.problem-details 1.0.0 (https://github.com/nguyenduyhoang35/ai-agent-setup)
"""Application errors and RFC 9457 problem details, framework-free (FastAPI, Flask, Django adapters are one function)."""
from __future__ import annotations

import logging
import uuid
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

ERROR_STATUS: Dict[str, int] = {
    "VALIDATION_ERROR": 422,
    "BAD_REQUEST": 400,
    "UNAUTHENTICATED": 401,
    "FORBIDDEN": 403,
    "NOT_FOUND": 404,
    "CONFLICT": 409,
    "RATE_LIMITED": 429,
    "INTERNAL_ERROR": 500,
}

PROBLEM_CONTENT_TYPE = "application/problem+json"


@dataclass
class AppError(Exception):
    """An expected, operational failure whose message is safe to show to the caller."""

    code: str
    message: str
    details: List[Dict[str, Any]] = field(default_factory=list)

    def __post_init__(self) -> None:
        if self.code not in ERROR_STATUS:
            raise ValueError(f"unknown error code {self.code!r}")
        super().__init__(self.message)

    @property
    def status(self) -> int:
        return ERROR_STATUS[self.code]


def to_problem(error: BaseException, instance: Optional[str] = None, logger: Optional[logging.Logger] = None) -> Tuple[int, Dict[str, Any]]:
    """Maps any exception to (status, problem body). Unexpected errors are logged with an id and never leak their message."""
    if isinstance(error, AppError):
        body: Dict[str, Any] = {"type": "about:blank", "title": error.code, "status": error.status, "detail": error.message, "code": error.code}
        if error.details:
            body["errors"] = error.details
    else:
        incident = uuid.uuid4().hex
        (logger or logging.getLogger(__name__)).error("unhandled_error", extra={"incident": incident}, exc_info=error)
        body = {"type": "about:blank", "title": "INTERNAL_ERROR", "status": 500, "detail": "An unexpected error occurred", "code": "INTERNAL_ERROR", "incident": incident}
    if instance:
        body["instance"] = instance
    return body["status"], body
