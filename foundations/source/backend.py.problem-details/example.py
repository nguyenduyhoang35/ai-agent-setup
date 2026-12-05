# SPDX-License-Identifier: MIT
# From ai-agent-setup foundation impl.backend.py.problem-details 1.0.0
"""A framework-neutral handler; in FastAPI register to_problem in an exception handler instead."""
from typing import Any, Dict, Tuple

from problem_details import AppError, to_problem

USERS = {"1": {"id": "1", "name": "Ada"}}


def get_user(user_id: str) -> Dict[str, Any]:
    if not user_id.isdigit():
        raise AppError("VALIDATION_ERROR", "id must be numeric", [{"field": "id", "message": "must be numeric"}])
    user = USERS.get(user_id)
    if user is None:
        raise AppError("NOT_FOUND", "User not found")
    return user


def handle(path: str, user_id: str) -> Tuple[int, Dict[str, Any]]:
    try:
        return 200, get_user(user_id)
    except Exception as error:  # the boundary: every error becomes one envelope
        return to_problem(error, instance=path)
