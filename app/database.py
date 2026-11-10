"""Database access for accounts and extracted bank statements."""
from __future__ import annotations

import hashlib
import os
import re
from datetime import date, datetime
from pathlib import Path

import psycopg2
from dotenv import load_dotenv
from psycopg2.extras import Json, RealDictCursor

from .classification import PUC_ACCOUNTS, PUC_BY_CODE, classify_transaction, resolve_third_party

ROOT = Path(__file__).resolve().parent.parent


def connect():
    load_dotenv(ROOT / ".env")
    url = os.getenv("DATABASE_URL")
    if not url:
        raise RuntimeError("DATABASE_URL no está configurada en .env")
    return psycopg2.connect(
        url,
        sslmode=os.getenv("DATABASE_SSLMODE", "require"),
        connect_timeout=int(os.getenv("DATABASE_CONNECT_TIMEOUT", "5")),
    )


def parse_date(value: str | None, year_hint: int | None = None) -> date | None:
    if not value:
        return None
    value = value.strip()
    for fmt in ("%Y-%m-%d", "%Y/%m/%d", "%d/%m/%Y", "%d-%m-%Y", "%d/%m", "%d-%m"):
        try:
            parsed = datetime.strptime(value, fmt)
            return parsed.date() if "%Y" in fmt else date(year_hint or date.today().year, parsed.month, parsed.day)
        except ValueError:
            continue
    return None


def create_user(email: str, password_hash: str):
    with connect() as conn, conn.cursor() as cur:
        cur.execute(
            "INSERT INTO fynconta.users(email,password_hash) VALUES (%s,%s) RETURNING id,email",
            (email, password_hash),
        )
        return cur.fetchone()


def get_user_by_email(email: str):
    with connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute("SELECT id,email,password_hash FROM fynconta.users WHERE email=%s", (email,))
        row = cur.fetchone()
        return dict(row) if row else None


def list_puc_accounts(owner_id: int):
    accounts = [
        {**account, "active": True, "custom": False}
        for account in PUC_ACCOUNTS
    ]
    known_codes = {account["code"] for account in accounts}
    with connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute(
            """SELECT code,name,COALESCE(category_code,'Personalizada') AS category,active
               FROM fynconta.chart_accounts WHERE owner_id=%s ORDER BY code""",
            (owner_id,),
        )
        for row in cur.fetchall():
            account = dict(row)
            if account["code"] not in known_codes:
                accounts.append({**account, "custom": True})
    return sorted(accounts, key=lambda account: account["code"])


def list_custom_puc_accounts(owner_id: int):
    with connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute(
            """SELECT code,name,COALESCE(category_code,'Personalizada') AS category,active
               FROM fynconta.chart_accounts WHERE owner_id=%s ORDER BY code""",
            (owner_id,),
        )
        return [dict(row) for row in cur.fetchall()]


def save_custom_puc_account(owner_id: int, code: str, name: str, category: str):
    code, name, category = code.strip(), name.strip(), category.strip()
    if not re.fullmatch(r"\d{4,16}", code):
        raise ValueError("El código debe contener entre 4 y 16 dígitos.")
    if code in PUC_BY_CODE:
        raise ValueError("Ese código ya está incluido en el catálogo base.")
    if not 2 <= len(name) <= 160:
        raise ValueError("El nombre debe tener entre 2 y 160 caracteres.")
    if not 2 <= len(category) <= 80:
        raise ValueError("La categoría debe tener entre 2 y 80 caracteres.")
    with connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute(
            """INSERT INTO fynconta.chart_accounts(owner_id,code,name,category_code,active)
               VALUES (%s,%s,%s,%s,true)
               ON CONFLICT (owner_id,code) DO UPDATE
               SET name=EXCLUDED.name,category_code=EXCLUDED.category_code,active=true
               RETURNING code,name,category_code AS category,active""",
            (owner_id, code, name, category),
        )
        return dict(cur.fetchone())


def deactivate_custom_puc_account(owner_id: int, code: str):
    with connect() as conn, conn.cursor() as cur:
        cur.execute(
            "UPDATE fynconta.chart_accounts SET active=false WHERE owner_id=%s AND code=%s AND active=true",
            (owner_id, code),
        )
        return cur.rowcount > 0


def save_statement(*, owner_id, bank, filename, pdf_bytes, pages, transactions, summary, header, presentation, verification):
    pdf_hash = hashlib.sha256(pdf_bytes).hexdigest()
    start = parse_date(header.get("period_start"))
    end = parse_date(header.get("period_end"))
    year_hint = (start or end).year if (start or end) else None
    with connect() as conn, conn.cursor() as cur:
        cur.execute(
            """INSERT INTO fynconta.bank_statements
               (owner_id,bank,source_filename,source_sha256,customer_name,account_number,account_type,branch,
                period_start,period_end,opening_balance,total_credits,total_debits,closing_balance,
                page_count,movement_count,summary,header,presentation,verification,extraction_status)
               VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
               ON CONFLICT DO NOTHING RETURNING id""",
            (
                owner_id, bank, filename, pdf_hash, header.get("customer"), header.get("account"),
                header.get("account_type"), header.get("branch"), start, end,
                summary.get("saldo anterior"), summary.get("total abonos"), summary.get("total cargos"),
                summary.get("saldo actual"), pages, len(transactions), Json(summary), Json(header),
                Json(presentation), Json(verification), verification.get("status", "review"),
            ),
        )
        inserted = cur.fetchone()
        if inserted:
            statement_id, duplicate = inserted[0], False
            rows = []
            for index, movement in enumerate(transactions, 1):
                raw_date = movement.get("date", "")
                direction = "debito" if float(movement.get("debit") or 0) > 0 else "credito"
                suggestion = classify_transaction(movement.get("description", ""), direction)
                third_party = resolve_third_party(
                    movement.get("description", ""), direction, suggestion.get("code"), header.get("bank_name", bank)
                )
                rows.append((
                    statement_id, index, raw_date, parse_date(raw_date, year_hint), movement.get("description", ""),
                    movement.get("branch", ""), movement.get("document", ""),
                    abs(movement.get("debit") or 0), abs(movement.get("credit") or 0),
                    movement.get("balance"), Json(movement), suggestion.get("code") or "", suggestion.get("name") or "",
                    suggestion.get("category") or "Por clasificar", round(suggestion.get("confidence", 0) * 100, 2),
                    third_party["name"], third_party["id"],
                    "clasificado" if suggestion.get("code") else "pendiente", suggestion.get("review_reason") or "",
                ))
            cur.executemany(
                """INSERT INTO fynconta.bank_movements
                   (statement_id,line_number,raw_date,movement_date,description,branch,document_reference,
                    debit_amount,credit_amount,balance,raw_data,puc_account,puc_name,category,confidence,
                    third_party_name,third_party_id,status,notes)
                   VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                rows,
            )
        else:
            cur.execute(
                "SELECT id FROM fynconta.bank_statements WHERE owner_id=%s AND bank=%s AND source_sha256=%s",
                (owner_id, bank, pdf_hash),
            )
            existing = cur.fetchone()
            if not existing:
                raise RuntimeError("No se pudo guardar el extracto")
            statement_id, duplicate = existing[0], True
    return {"statement_id": statement_id, "already_saved": duplicate}


def list_statements(owner_id):
    with connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute(
            """SELECT s.id,s.bank,s.source_filename,s.customer_name,s.account_number,s.account_type,
                      s.period_start,s.period_end,s.opening_balance,s.total_credits,s.total_debits,
                      s.closing_balance,s.movement_count,s.extraction_status,s.status,s.created_at,
                      count(bm.id) FILTER (WHERE bm.status='conciliado') AS reconciled_count,
                      count(bm.id) FILTER (WHERE bm.status='clasificado') AS classified_count,
                      count(bm.id) FILTER (WHERE bm.status='pendiente') AS pending_count
               FROM fynconta.bank_statements s
               LEFT JOIN fynconta.bank_movements bm ON bm.statement_id=s.id
               WHERE s.owner_id=%s GROUP BY s.id ORDER BY s.created_at DESC,s.id DESC""",
            (owner_id,),
        )
        return [dict(row) for row in cur.fetchall()]


def get_statement(statement_id: int, owner_id):
    with connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute("SELECT * FROM fynconta.bank_statements WHERE id=%s AND owner_id=%s", (statement_id, owner_id))
        statement = cur.fetchone()
        if not statement:
            return None
        cur.execute(
            """SELECT id,line_number,raw_date AS date,description,branch,document_reference AS document,
                      debit_amount AS debit,credit_amount AS credit,balance,puc_account,puc_name,category,
                      confidence,third_party_name,third_party_id,status,notes
               FROM fynconta.bank_movements WHERE statement_id=%s ORDER BY line_number""",
            (statement_id,),
        )
        result = dict(statement)
        result["transactions"] = [dict(row) for row in cur.fetchall()]
        return result


def update_movement_classification(owner_id, statement_id: int, movement_id: int, *, account_code: str,
                                   third_party_name: str | None = None, third_party_id: str | None = None):
    account = PUC_BY_CODE.get(account_code)
    with connect() as conn, conn.cursor() as cur:
        if not account:
            cur.execute(
                """SELECT code,name,COALESCE(category_code,'Personalizada')
                   FROM fynconta.chart_accounts WHERE owner_id=%s AND code=%s AND active=true""",
                (owner_id, account_code),
            )
            custom = cur.fetchone()
            if not custom:
                raise ValueError("La cuenta PUC no es válida o está inactiva.")
            account = {"code": custom[0], "name": custom[1], "category": custom[2]}
        cur.execute(
            """UPDATE fynconta.bank_movements bm SET puc_account=%s,puc_name=%s,category=%s,confidence=100,
                      status='clasificado',third_party_name=COALESCE(%s,bm.third_party_name),
                      third_party_id=COALESCE(%s,bm.third_party_id),notes=''
               FROM fynconta.bank_statements s
               WHERE bm.statement_id=s.id AND s.owner_id=%s AND s.id=%s AND bm.id=%s""",
            (account_code, account["name"], account["category"], third_party_name, third_party_id,
             owner_id, statement_id, movement_id),
        )
        if not cur.rowcount:
            raise ValueError("Movimiento no encontrado.")
        _refresh_statement_status(cur, statement_id)


def update_movement_third_party(owner_id, statement_id: int, movement_id: int, name: str, identification: str):
    with connect() as conn, conn.cursor() as cur:
        cur.execute(
            """UPDATE fynconta.bank_movements bm SET third_party_name=%s,third_party_id=%s
               FROM fynconta.bank_statements s
               WHERE bm.statement_id=s.id AND s.owner_id=%s AND s.id=%s AND bm.id=%s""",
            (name.strip()[:220], identification.strip()[:30], owner_id, statement_id, movement_id),
        )
        if not cur.rowcount:
            raise ValueError("Movimiento no encontrado.")


def _refresh_statement_status(cur, statement_id: int):
    cur.execute(
        """SELECT count(*) AS total,
                  count(*) FILTER (WHERE status='conciliado') AS reconciled,
                  count(*) FILTER (WHERE status IN ('clasificado','conciliado')) AS classified
           FROM fynconta.bank_movements WHERE statement_id=%s""",
        (statement_id,),
    )
    total, reconciled, classified = cur.fetchone()
    status = "conciliado" if total and reconciled == total else "en_proceso" if classified else "procesado"
    cur.execute("UPDATE fynconta.bank_statements SET status=%s WHERE id=%s", (status, statement_id))


def set_movement_status(owner_id, statement_id: int, movement_id: int, status: str):
    if status not in {"pendiente", "clasificado", "conciliado"}:
        raise ValueError("Estado de movimiento no válido.")
    with connect() as conn, conn.cursor() as cur:
        cur.execute(
            """UPDATE fynconta.bank_movements bm SET status=%s
               FROM fynconta.bank_statements s
               WHERE bm.statement_id=s.id AND s.owner_id=%s AND s.id=%s AND bm.id=%s""",
            (status, owner_id, statement_id, movement_id),
        )
        if not cur.rowcount:
            raise ValueError("Movimiento no encontrado.")
        _refresh_statement_status(cur, statement_id)


def reconcile_all_movements(owner_id, statement_id: int):
    with connect() as conn, conn.cursor() as cur:
        cur.execute("SELECT id FROM fynconta.bank_statements WHERE owner_id=%s AND id=%s", (owner_id, statement_id))
        if not cur.fetchone():
            return None
        cur.execute("UPDATE fynconta.bank_movements SET status='conciliado' WHERE statement_id=%s", (statement_id,))
        count = cur.rowcount
        cur.execute("UPDATE fynconta.bank_statements SET status='conciliado' WHERE id=%s", (statement_id,))
        return {"status": "conciliado", "movements_reconciled": count}


def reclassify_statement(owner_id, statement_id: int):
    with connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute(
            """SELECT s.bank,bm.id,bm.description,bm.debit_amount,bm.status
               FROM fynconta.bank_statements s JOIN fynconta.bank_movements bm ON bm.statement_id=s.id
               WHERE s.owner_id=%s AND s.id=%s ORDER BY bm.line_number""",
            (owner_id, statement_id),
        )
        rows = cur.fetchall()
        if not rows:
            cur.execute("SELECT 1 FROM fynconta.bank_statements WHERE owner_id=%s AND id=%s", (owner_id, statement_id))
            if not cur.fetchone():
                return None
        for row in rows:
            direction = "debito" if row["debit_amount"] > 0 else "credito"
            suggestion = classify_transaction(row["description"], direction)
            third_party = resolve_third_party(row["description"], direction, suggestion.get("code"), row["bank"])
            status = "conciliado" if row["status"] == "conciliado" else "clasificado" if suggestion.get("code") else "pendiente"
            cur.execute(
                """UPDATE fynconta.bank_movements SET puc_account=%s,puc_name=%s,category=%s,confidence=%s,
                          third_party_name=%s,third_party_id=%s,status=%s,notes=%s WHERE id=%s""",
                (suggestion.get("code") or "", suggestion.get("name") or "", suggestion.get("category") or "Por clasificar",
                 round(suggestion.get("confidence", 0) * 100, 2), third_party["name"], third_party["id"],
                 status, suggestion.get("review_reason") or "", row["id"]),
            )
        _refresh_statement_status(cur, statement_id)
        return {"updated": len(rows)}
