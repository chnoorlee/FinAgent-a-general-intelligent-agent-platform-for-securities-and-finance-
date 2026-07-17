from __future__ import annotations

import ast
import hashlib
from pathlib import Path
from typing import Any

ALLOWED_IMPORTS = {"pandas", "numpy", "math", "statistics", "finagent.sandbox_api"}
BANNED_CALLS = {"open", "eval", "exec", "compile", "__import__", "input"}


def validate_code(source: str) -> str:
    tree = ast.parse(source)
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name not in ALLOWED_IMPORTS:
                    raise PermissionError(f"sandbox import rejected: {alias.name}")
        if isinstance(node, ast.ImportFrom):
            module = node.module or ""
            if module not in ALLOWED_IMPORTS:
                raise PermissionError(f"sandbox import rejected: {module}")
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Name)
            and node.func.id in BANNED_CALLS
        ):
            raise PermissionError(f"sandbox call rejected: {node.func.id}")
        if isinstance(node, ast.Attribute) and node.attr.startswith("__"):
            raise PermissionError("dunder attribute access rejected")
    return hashlib.sha256(source.encode()).hexdigest()


class DockerSandbox:
    def __init__(
        self, image: str = "python:3.12-slim", timeout_seconds: int = 600, memory: str = "4g"
    ):
        self.image = image
        self.timeout_seconds = timeout_seconds
        self.memory = memory

    def security_options(self) -> dict[str, Any]:
        return {
            "network_disabled": True,
            "read_only": True,
            "mem_limit": self.memory,
            "pids_limit": 128,
            "cap_drop": ["ALL"],
            "security_opt": ["no-new-privileges"],
            "tmpfs": {"/tmp": "rw,noexec,nosuid,size=256m"},
        }

    def run(self, source: str, data_dir: str | Path) -> dict[str, Any]:
        code_hash = validate_code(source)
        import docker

        client = docker.from_env()
        container = client.containers.run(
            self.image,
            ["python", "-c", source],
            volumes={str(Path(data_dir).resolve()): {"bind": "/data", "mode": "ro"}},
            detach=True,
            **self.security_options(),
        )
        try:
            result = container.wait(timeout=self.timeout_seconds)
            output = container.logs(stdout=True, stderr=True).decode(errors="replace")
            return {"code_hash": code_hash, "status_code": result["StatusCode"], "output": output}
        finally:
            container.remove(force=True)
