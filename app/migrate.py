"""Small, transactional SQL migration runner for the FynConta PostgreSQL schema.

Usage from the project root:
    python -m app.migrate upgrade
    python -m app.migrate status
"""
from __future__ import annotations

import argparse
import os
from pathlib import Path

import psycopg2
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
MIGRATIONS = [
    ("0001_initial", ROOT / "database" / "schema.sql"),
    ("0002_reconciliation_data", ROOT / "database" / "0002_reconciliation_data.sql"),
    ("0003_user_accounts", ROOT / "database" / "0003_user_accounts.sql"),
    ("0004_accounting_engine", ROOT / "database" / "0004_accounting_engine.sql"),
    ("0005_chart_account_details", ROOT / "database" / "0005_chart_account_details.sql"),
    ("0006_bank_review_and_classification", ROOT / "database" / "0006_bank_review_and_classification.sql"),
]


def connect():
    load_dotenv(ROOT / ".env")
    url = os.getenv("DATABASE_URL")
    if not url:
        raise RuntimeError("Falta DATABASE_URL en el archivo .env")
    return psycopg2.connect(
        url,
        sslmode=os.getenv("DATABASE_SSLMODE", "require"),
        connect_timeout=int(os.getenv("DATABASE_CONNECT_TIMEOUT", "5")),
    )


def ensure_history(cursor) -> None:
    cursor.execute("CREATE SCHEMA IF NOT EXISTS fynconta")
    cursor.execute(
        """CREATE TABLE IF NOT EXISTS fynconta.schema_migrations (
               version VARCHAR(80) PRIMARY KEY,
               applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
           )"""
    )


def status() -> None:
    with connect() as connection:
        with connection.cursor() as cursor:
            cursor.execute("SELECT current_database(), current_user")
            database, user = cursor.fetchone()
            cursor.execute("SELECT to_regclass('fynconta.schema_migrations')")
            history_exists = cursor.fetchone()[0] is not None
            if history_exists:
                cursor.execute("SELECT version FROM fynconta.schema_migrations ORDER BY version")
                applied = {row[0] for row in cursor.fetchall()}
            else:
                applied = set()
    print(f"Base de datos: {database}; usuario: {user}")
    for version, _ in MIGRATIONS:
        print(f"{version}: {'aplicada' if version in applied else 'pendiente'}")


def upgrade() -> None:
    with connect() as connection:
        with connection.cursor() as cursor:
            ensure_history(cursor)
            cursor.execute("SELECT version FROM fynconta.schema_migrations")
            applied = {row[0] for row in cursor.fetchall()}
            for version, path in MIGRATIONS:
                if version in applied:
                    print(f"{version}: ya estaba aplicada")
                    continue
                sql = path.read_text(encoding="utf-8")
                cursor.execute(sql)
                cursor.execute(
                    "INSERT INTO fynconta.schema_migrations (version) VALUES (%s)",
                    (version,),
                )
                print(f"{version}: aplicada")
    print("Migraciones completadas correctamente.")


def main() -> None:
    parser = argparse.ArgumentParser(description="Migraciones PostgreSQL de FynConta")
    parser.add_argument("command", choices=("upgrade", "status"))
    command = parser.parse_args().command
    try:
        upgrade() if command == "upgrade" else status()
    except (psycopg2.Error, OSError, RuntimeError) as exc:
        # Never include the connection URL in an error shown in the console.
        message = str(exc).split("DETAIL:")[0].strip().splitlines()[0]
        raise SystemExit(
            f"Migración no completada: {message}\n"
            "Comprueba que el VPN esté apagado, que Render acepte la conexión externa "
            "y que DATABASE_URL esté configurada en .env. No se confirmó ninguna migración."
        ) from None


if __name__ == "__main__":
    main()
