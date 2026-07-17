from __future__ import annotations

import argparse
import json
import subprocess
import time
import uuid
from pathlib import Path
from typing import Any

import docker
import pymysql
from pymysql.constants import CLIENT

PROJECT_ROOT = Path(__file__).resolve().parents[1]
DATABASE = "finagent_schema_test"


def _docker_cli(*args: str, check: bool = True) -> str:
    result = subprocess.run(
        ["docker", *args],
        check=False,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=120,
    )
    if check and result.returncode != 0:
        raise RuntimeError(
            f"docker {' '.join(args)} failed ({result.returncode}): {result.stderr.strip()}"
        )
    return result.stdout.strip()


def _connect(port: int, password: str, timeout_seconds: int) -> pymysql.Connection:
    deadline = time.monotonic() + timeout_seconds
    last_error: Exception | None = None
    while time.monotonic() < deadline:
        try:
            return pymysql.connect(
                host="127.0.0.1",
                port=port,
                user="root",
                password=password,
                database=DATABASE,
                charset="utf8mb4",
                autocommit=True,
                client_flag=CLIENT.MULTI_STATEMENTS,
                connect_timeout=3,
            )
        except Exception as exc:
            last_error = exc
            time.sleep(1)
    raise TimeoutError(f"MySQL did not become ready within {timeout_seconds}s") from last_error


def _apply(connection: pymysql.Connection, path: Path) -> None:
    sql = path.read_text(encoding="utf-8")
    with connection.cursor() as cursor:
        cursor.execute(sql)
        while cursor.nextset():
            pass


def _tables(connection: pymysql.Connection) -> list[dict[str, Any]]:
    with connection.cursor() as cursor:
        cursor.execute(
            """SELECT TABLE_NAME,ENGINE,TABLE_COLLATION FROM information_schema.TABLES
            WHERE TABLE_SCHEMA=%s ORDER BY TABLE_NAME""",
            (DATABASE,),
        )
        columns = [description[0].lower() for description in cursor.description]
        return [dict(zip(columns, row, strict=True)) for row in cursor.fetchall()]


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify FinAgent DDL on disposable MySQL 5.7")
    parser.add_argument("--image", default="public.ecr.aws/docker/library/mysql:5.7")
    parser.add_argument("--timeout", type=int, default=90)
    args = parser.parse_args()
    name = "finagent-mysql-schema-" + uuid.uuid4().hex[:8]
    password = "FinAgentSchemaTest_2026"
    client = None
    container = None
    evidence: dict[str, Any] = {"passed": False, "image": args.image}
    try:
        try:
            client = docker.from_env()
        except docker.errors.DockerException:
            evidence["docker_backend"] = "cli_fallback"
            _docker_cli(
                "run",
                "-d",
                "--name",
                name,
                "-e",
                f"MYSQL_ROOT_PASSWORD={password}",
                "-e",
                f"MYSQL_DATABASE={DATABASE}",
                "-P",
                args.image,
            )
            port_lines = _docker_cli("port", name, "3306/tcp").splitlines()
            if not port_lines:
                raise RuntimeError("Docker CLI did not publish the MySQL port") from None
            port = int(port_lines[0].rsplit(":", 1)[1])
        else:
            evidence["docker_backend"] = "python_sdk"
            container = client.containers.run(
                args.image,
                detach=True,
                name=name,
                environment={"MYSQL_ROOT_PASSWORD": password, "MYSQL_DATABASE": DATABASE},
                ports={"3306/tcp": None},
            )
            container.reload()
            binding = container.attrs["NetworkSettings"]["Ports"]["3306/tcp"]
            if not binding:
                raise RuntimeError("Docker did not publish the MySQL port")
            port = int(binding[0]["HostPort"])
        with _connect(port, password, args.timeout) as connection:
            _apply(connection, PROJECT_ROOT / "scripts" / "pyfinopen_agent_schema.sql")
            main_tables = _tables(connection)
            if len(main_tables) != 12:
                raise AssertionError(f"expected 12 main tables, found {len(main_tables)}")
            _apply(connection, PROJECT_ROOT / "scripts" / "pyfinopen_runtime_schema.sql")
            runtime_tables = _tables(connection)
            if len(runtime_tables) != 20:
                raise AssertionError(f"expected 20 total tables, found {len(runtime_tables)}")
            invalid = [
                row
                for row in runtime_tables
                if row["engine"] != "InnoDB"
                or not str(row["table_collation"]).startswith("utf8mb4")
            ]
            if invalid:
                raise AssertionError(f"invalid storage metadata: {invalid}")
            _apply(connection, PROJECT_ROOT / "scripts" / "pyfinopen_runtime_schema_rollback.sql")
            after_runtime_rollback = len(_tables(connection))
            _apply(connection, PROJECT_ROOT / "scripts" / "pyfinopen_agent_schema_rollback.sql")
            after_main_rollback = len(_tables(connection))
            if (after_runtime_rollback, after_main_rollback) != (12, 0):
                raise AssertionError(
                    "rollback counts must be 12 then 0, got "
                    f"{after_runtime_rollback} then {after_main_rollback}"
                )
            evidence.update(
                {
                    "passed": True,
                    "main_table_count": len(main_tables),
                    "runtime_table_count": len(runtime_tables),
                    "all_innodb_utf8mb4": True,
                    "rollback_counts": [after_runtime_rollback, after_main_rollback],
                    "tables": [row["table_name"] for row in runtime_tables],
                }
            )
    except Exception as exc:
        evidence["error"] = {"type": type(exc).__name__, "message": str(exc)}
        if container is not None:
            evidence["container_logs"] = container.logs(tail=80).decode("utf-8", errors="replace")
        elif evidence.get("docker_backend") == "cli_fallback":
            evidence["container_logs"] = _docker_cli("logs", "--tail", "80", name, check=False)
    finally:
        if container is not None:
            container.remove(force=True)
        elif evidence.get("docker_backend") == "cli_fallback":
            _docker_cli("rm", "-f", name, check=False)
    print(json.dumps(evidence, ensure_ascii=False, indent=2))
    return 0 if evidence["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
