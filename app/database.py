"""Persistence and reconciliation services for the isolated fynconta schema."""
from __future__ import annotations

import hashlib
import json
import os
import re
import unicodedata
from datetime import date, datetime, timedelta
from decimal import Decimal
from difflib import SequenceMatcher
from pathlib import Path

import psycopg2
from dotenv import load_dotenv
from psycopg2.extras import Json, RealDictCursor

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


def _float(value):
    return float(value) if value is not None else None


def create_user(email: str, password_hash: str):
    with connect() as conn, conn.cursor() as cur:
        cur.execute("INSERT INTO fynconta.users(email,password_hash) VALUES (%s,%s) RETURNING id,email", (email,password_hash))
        return cur.fetchone()


def get_user_by_email(email: str):
    with connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute("SELECT id,email,password_hash FROM fynconta.users WHERE email=%s", (email,))
        row = cur.fetchone()
        return dict(row) if row else None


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
        result = cur.fetchone()
        if result:
            statement_id, duplicate = result[0], False
            rows = []
            for index, movement in enumerate(transactions, 1):
                raw_date = movement.get("date", "")
                movement_date = parse_date(raw_date, year_hint)
                rows.append((
                    statement_id, index, raw_date, movement_date, movement.get("description", ""),
                    movement.get("branch", ""), movement.get("document", ""),
                    abs(movement.get("debit") or 0), abs(movement.get("credit") or 0),
                    movement.get("balance"), Json(movement),
                ))
            cur.executemany(
                """INSERT INTO fynconta.bank_movements
                   (statement_id,line_number,raw_date,movement_date,description,branch,document_reference,
                    debit_amount,credit_amount,balance,raw_data)
                   VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                rows,
            )
            cur.execute("INSERT INTO fynconta.reconciliations (statement_id) VALUES (%s) ON CONFLICT (statement_id) DO NOTHING", (statement_id,))
        else:
            cur.execute("SELECT id FROM fynconta.bank_statements WHERE owner_id=%s AND bank=%s AND source_sha256=%s", (owner_id, bank, pdf_hash))
            existing = cur.fetchone()
            if not existing:
                raise RuntimeError("No se pudo guardar el extracto")
            statement_id, duplicate = existing[0], True
    return {"statement_id": statement_id, "already_saved": duplicate}


def list_statements(owner_id):
    with connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute(
            """SELECT s.id,s.bank,s.source_filename,s.customer_name,s.account_number,s.account_type,
                      s.period_start,s.period_end,s.opening_balance,s.closing_balance,s.movement_count,
                      s.extraction_status,s.created_at,r.status AS reconciliation_status
               FROM fynconta.bank_statements s
               LEFT JOIN fynconta.reconciliations r ON r.statement_id=s.id
               WHERE s.owner_id=%s ORDER BY s.created_at DESC,s.id DESC""", (owner_id,)
        )
        return [dict(row) for row in cur.fetchall()]


def get_statement(statement_id: int, owner_id):
    with connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute("SELECT * FROM fynconta.bank_statements WHERE id=%s AND owner_id=%s", (statement_id, owner_id))
        statement = cur.fetchone()
        if not statement:
            return None
        cur.execute(
            """SELECT raw_date AS date,description,branch,document_reference AS document,
                      debit_amount AS debit,credit_amount AS credit,balance
               FROM fynconta.bank_movements WHERE statement_id=%s ORDER BY line_number""",
            (statement_id,),
        )
        statement = dict(statement)
        statement["transactions"] = [dict(row) for row in cur.fetchall()]
        return statement


def save_ledger_import(*, owner_id, filename, file_bytes, account_number, opening_balance, closing_balance, rows):
    dates = [row["entry_date"] for row in rows]
    start, end = (min(dates), max(dates)) if dates else (None, None)
    file_hash = hashlib.sha256(file_bytes).hexdigest()
    movement_total = sum((Decimal(row["signed_amount"]) for row in rows), Decimal("0.00")).quantize(Decimal("0.01"))
    calculated_close = (Decimal(str(opening_balance)) + movement_total).quantize(Decimal("0.01")) if opening_balance is not None else None
    rollforward_difference = (calculated_close - Decimal(str(closing_balance))).quantize(Decimal("0.01")) if calculated_close is not None and closing_balance is not None else None
    rollforward_valid = rollforward_difference is not None and abs(rollforward_difference) <= Decimal("0.01")
    import_status = "imported" if rollforward_valid else "review_required"
    with connect() as conn, conn.cursor() as cur:
        cur.execute(
            """INSERT INTO fynconta.ledger_imports
               (owner_id,source_filename,source_sha256,account_number,period_start,period_end,opening_balance,closing_balance,row_count,import_status)
               VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
               ON CONFLICT DO NOTHING RETURNING id""",
            (owner_id, filename, file_hash, account_number, start, end, opening_balance, closing_balance, len(rows), import_status),
        )
        inserted = cur.fetchone()
        if not inserted:
            cur.execute(
                """UPDATE fynconta.ledger_imports SET source_filename=%s,period_start=%s,period_end=%s,
                          opening_balance=%s,closing_balance=%s,row_count=%s,import_status=%s
                   WHERE owner_id=%s AND account_number=%s AND source_sha256=%s RETURNING id,row_count""",
                (filename, start, end, opening_balance, closing_balance, len(rows), import_status, owner_id, account_number, file_hash),
            )
            import_id, existing_count = cur.fetchone()
            return {
                "import_id": import_id, "row_count": existing_count, "period_start": start, "period_end": end,
                "already_imported": True, "movement_total": float(movement_total),
                "calculated_closing_balance": float(calculated_close) if calculated_close is not None else None,
                "declared_closing_balance": float(closing_balance) if closing_balance is not None else None,
                "rollforward_difference": float(rollforward_difference) if rollforward_difference is not None else None,
                "rollforward_valid": rollforward_valid,
            }
        import_id = inserted[0]
        cur.executemany(
            """INSERT INTO fynconta.ledger_entries
               (import_id,entry_date,description,reference,signed_amount,raw_data)
               VALUES (%s,%s,%s,%s,%s,%s)""",
            [(import_id, r["entry_date"], r["description"], r.get("reference"), r["signed_amount"], Json(r["raw_data"])) for r in rows],
        )
    return {
        "import_id": import_id, "row_count": len(rows), "period_start": start, "period_end": end,
        "already_imported": False, "movement_total": float(movement_total),
        "calculated_closing_balance": float(calculated_close) if calculated_close is not None else None,
        "declared_closing_balance": float(closing_balance) if closing_balance is not None else None,
        "rollforward_difference": float(rollforward_difference) if rollforward_difference is not None else None,
        "rollforward_valid": rollforward_valid,
    }


def _norm(value):
    value = unicodedata.normalize("NFKD", str(value or "").casefold())
    value = "".join(ch for ch in value if not unicodedata.combining(ch))
    return re.sub(r"[^a-z0-9]", "", value)


def reconcile_statement(statement_id: int, owner_id, date_tolerance_days: int = 3):
    if date_tolerance_days < 0 or date_tolerance_days > 15:
        raise ValueError("La tolerancia debe estar entre 0 y 15 días")
    with connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute(
            """SELECT s.*,r.id AS reconciliation_id FROM fynconta.bank_statements s
               JOIN fynconta.reconciliations r ON r.statement_id=s.id WHERE s.id=%s AND s.owner_id=%s FOR UPDATE OF r""",
            (statement_id, owner_id),
        )
        statement = cur.fetchone()
        if not statement:
            return None
        account = statement["account_number"]
        if not account:
            raise ValueError("El extracto no tiene número de cuenta; revisa el encabezado antes de conciliar")
        recon_id = statement["reconciliation_id"]
        import_filter = ""
        import_params = [owner_id, account]
        if statement["period_start"] and statement["period_end"]:
            import_filter = "AND period_start <= %s AND period_end >= %s"
            import_params.extend((statement["period_end"], statement["period_start"]))
        cur.execute(
            f"""SELECT id,opening_balance,closing_balance,period_start,period_end
                FROM fynconta.ledger_imports
                WHERE owner_id=%s AND account_number=%s {import_filter}
                ORDER BY created_at DESC,id DESC LIMIT 1""",
            import_params,
        )
        ledger_import = cur.fetchone()
        if not ledger_import:
            raise ValueError("No hay una importación contable de esta cuenta que cubra el período del extracto")
        import_id = ledger_import["id"]
        date_filter = ""
        ledger_params = [import_id]
        if statement["period_start"] and statement["period_end"]:
            date_filter = "AND le.entry_date BETWEEN %s - %s AND %s + %s"
            ledger_params.extend((statement["period_start"], date_tolerance_days, statement["period_end"], date_tolerance_days))
        cur.execute(
            f"""SELECT le.id,le.entry_date,le.description,le.reference,le.signed_amount,le.import_id
                FROM fynconta.ledger_entries le
                WHERE le.import_id=%s {date_filter}
                  AND NOT EXISTS (
                      SELECT 1 FROM fynconta.reconciliation_matches used
                      WHERE used.ledger_entry_id=le.id AND used.reconciliation_id<>%s
                  )
                ORDER BY le.entry_date,le.id""",
            ledger_params + [statement["reconciliation_id"]],
        )
        ledger = [dict(r) for r in cur.fetchall()]
        if not ledger:
            raise ValueError("No hay movimientos contables importados para esta cuenta y período")

        cur.execute("DELETE FROM fynconta.reconciliation_matches WHERE reconciliation_id=%s AND match_method='automatic'", (recon_id,))
        cur.execute(
            """SELECT bm.* FROM fynconta.bank_movements bm
               WHERE bm.statement_id=%s ORDER BY bm.line_number""",
            (statement_id,),
        )
        movements = [dict(r) for r in cur.fetchall()]
        cur.execute("SELECT bank_movement_id,ledger_entry_id FROM fynconta.reconciliation_matches WHERE reconciliation_id=%s", (recon_id,))
        manual = {r["bank_movement_id"]: r["ledger_entry_id"] for r in cur.fetchall()}
        used_ledger = set(manual.values())
        automatic = []
        tolerance = timedelta(days=date_tolerance_days)
        for movement in movements:
            if movement["id"] in manual:
                continue
            signed_bank = (movement["credit_amount"] - movement["debit_amount"]).quantize(Decimal("0.01"))
            bank_date = movement["movement_date"]
            bank_ref = _norm(movement["document_reference"])
            bank_desc = _norm(movement["description"])
            candidates = []
            for entry in ledger:
                if entry["id"] in used_ledger or signed_bank != Decimal(entry["signed_amount"]).quantize(Decimal("0.01")):
                    continue
                day_gap = abs((bank_date - entry["entry_date"]).days) if bank_date else 999
                if day_gap > date_tolerance_days:
                    continue
                ledger_ref = _norm(entry["reference"])
                if bank_ref and ledger_ref and bank_ref != ledger_ref:
                    continue
                ref_match = bool(bank_ref and ledger_ref and bank_ref == ledger_ref)
                desc_ratio = SequenceMatcher(None, bank_desc, _norm(entry["description"])).ratio()
                if not ref_match and desc_ratio < 0.85:
                    continue
                candidates.append(((int(ref_match), -day_gap, desc_ratio), entry))
            candidates.sort(key=lambda item: item[0], reverse=True)
            if not candidates:
                continue
            if len(candidates) > 1 and candidates[0][0] == candidates[1][0]:
                continue  # Keep ambiguous same-amount entries pending for manual review.
            best = candidates[0][1]
            cur.execute(
                """INSERT INTO fynconta.reconciliation_matches
                   (reconciliation_id,bank_movement_id,ledger_entry_id,match_method,confidence)
                   VALUES (%s,%s,%s,'automatic',%s) ON CONFLICT DO NOTHING""",
                (recon_id, movement["id"], best["id"], 1.0 if bank_ref and _norm(best["reference"]) == bank_ref else 0.9),
            )
            if cur.rowcount:
                used_ledger.add(best["id"])
                automatic.append(movement["id"])

        cur.execute("SELECT bank_movement_id,ledger_entry_id FROM fynconta.reconciliation_matches WHERE reconciliation_id=%s", (recon_id,))
        match_rows = cur.fetchall()
        matched_movements = {r["bank_movement_id"] for r in match_rows}
        matched_entries = {r["ledger_entry_id"] for r in match_rows}
        unmatched_bank = [m for m in movements if m["id"] not in matched_movements]
        unmatched_ledger = [e for e in ledger if e["id"] not in matched_entries]
        if matched_movements:
            cur.execute("DELETE FROM fynconta.adjustment_proposals WHERE reconciliation_id=%s AND status='pending' AND bank_movement_id = ANY(%s)", (recon_id, list(matched_movements)))
        for movement in unmatched_bank:
            amount = abs(float(movement["credit_amount"] - movement["debit_amount"]))
            cur.execute(
                """INSERT INTO fynconta.adjustment_proposals
                   (reconciliation_id,bank_movement_id,description,amount)
                   VALUES (%s,%s,%s,%s) ON CONFLICT (reconciliation_id,bank_movement_id) DO NOTHING""",
                (recon_id, movement["id"], movement["description"], amount),
            )

        book_close = ledger_import["closing_balance"]
        book_open = ledger_import["opening_balance"]
        ledger_period_filter = ""
        ledger_total_params = [import_id]
        if statement["period_start"] and statement["period_end"]:
            ledger_period_filter = "AND entry_date BETWEEN %s AND %s"
            ledger_total_params.extend((statement["period_start"], statement["period_end"]))
        cur.execute(
            f"""SELECT COALESCE(SUM(signed_amount),0)
                FROM fynconta.ledger_entries WHERE import_id=%s {ledger_period_filter}""",
            ledger_total_params,
        )
        book_net = Decimal(cur.fetchone()[0]).quantize(Decimal("0.01"))

        bank_open = statement["opening_balance"]
        bank_close = statement["closing_balance"]
        bank_net = sum(
            (Decimal(row["credit_amount"]) - Decimal(row["debit_amount"]) for row in movements),
            Decimal("0.00"),
        ).quantize(Decimal("0.01"))
        bank_calculated_close = (Decimal(bank_open) + bank_net).quantize(Decimal("0.01")) if bank_open is not None else None
        bank_rollforward_difference = (bank_calculated_close - Decimal(bank_close)).quantize(Decimal("0.01")) if bank_calculated_close is not None and bank_close is not None else None
        book_calculated_close = (Decimal(book_open) + book_net).quantize(Decimal("0.01")) if book_open is not None else None
        book_rollforward_difference = (book_calculated_close - Decimal(book_close)).quantize(Decimal("0.01")) if book_calculated_close is not None and book_close is not None else None
        opening_difference = (Decimal(book_open) - Decimal(bank_open)).quantize(Decimal("0.01")) if book_open is not None and bank_open is not None else None
        difference = (Decimal(bank_close) - Decimal(book_close)).quantize(Decimal("0.01")) if bank_close is not None and book_close is not None else None

        def agrees(value):
            return None if value is None else abs(value) <= Decimal("0.01")

        balance_checks = {
            "bank_rollforward_matches": agrees(bank_rollforward_difference),
            "opening_balances_match": agrees(opening_difference),
            "book_rollforward_matches": agrees(book_rollforward_difference),
            "closing_balances_match": agrees(difference),
            "all_bank_movements_matched": not unmatched_bank,
            "all_ledger_movements_matched": not unmatched_ledger,
        }
        fully_reconciled = all(value is True for value in balance_checks.values())
        has_differences = any(value is False for value in balance_checks.values())
        status = "reconciled" if fully_reconciled else ("differences" if has_differences else ("in_progress" if match_rows else "differences"))
        completed = datetime.now().astimezone() if fully_reconciled else None
        cur.execute(
            """UPDATE fynconta.reconciliations SET status=%s,book_opening_balance=%s,
               book_closing_balance=%s,bank_closing_balance=%s,difference=%s,completed_at=%s WHERE id=%s""",
            (status, book_open, book_close, bank_close, float(difference) if difference is not None else None, completed, recon_id),
        )
        cur.execute("SELECT id,description,amount,status FROM fynconta.adjustment_proposals WHERE reconciliation_id=%s ORDER BY id", (recon_id,))
        proposals = [dict(r) for r in cur.fetchall()]

        def compact(rows):
            return [{k: (float(v) if hasattr(v, "as_tuple") else v.isoformat() if isinstance(v, date) else v) for k, v in row.items() if k in {"id", "description", "reference", "signed_amount", "debit_amount", "credit_amount", "balance", "raw_date", "entry_date", "movement_date"}} for row in rows]

        return {
            "reconciliation_id": recon_id,
            "statement_id": statement_id,
            "status": status,
            "matches": len(match_rows),
            "automatic_matches_this_run": len(automatic),
            "unmatched_bank_count": len(unmatched_bank),
            "unmatched_ledger_count": len(unmatched_ledger),
            "bank_opening_balance": _float(bank_open),
            "bank_movement_total": float(bank_net),
            "bank_calculated_closing_balance": float(bank_calculated_close) if bank_calculated_close is not None else None,
            "bank_rollforward_difference": float(bank_rollforward_difference) if bank_rollforward_difference is not None else None,
            "book_opening_balance": _float(book_open),
            "book_movement_total": float(book_net),
            "book_calculated_closing_balance": float(book_calculated_close) if book_calculated_close is not None else None,
            "book_rollforward_difference": float(book_rollforward_difference) if book_rollforward_difference is not None else None,
            "bank_closing_balance": _float(bank_close),
            "book_closing_balance": _float(book_close),
            "opening_balance_difference": float(opening_difference) if opening_difference is not None else None,
            "difference": float(difference) if difference is not None else None,
            "balance_checks": balance_checks,
            "unmatched_bank": compact(unmatched_bank),
            "unmatched_ledger": compact(unmatched_ledger),
            "adjustment_proposals": [{**p, "amount": _float(p["amount"])} for p in proposals],
        }


def add_manual_match(reconciliation_id: int, bank_movement_id: int, ledger_entry_id: int, owner_id):
    with connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute(
            """SELECT r.statement_id,s.account_number,bm.credit_amount,bm.debit_amount,
                      bm.movement_date,bm.document_reference,bm.description
               FROM fynconta.reconciliations r
               JOIN fynconta.bank_statements s ON s.id=r.statement_id
               JOIN fynconta.bank_movements bm ON bm.statement_id=s.id
               WHERE r.id=%s AND bm.id=%s AND s.owner_id=%s""",
            (reconciliation_id, bank_movement_id, owner_id),
        )
        bank_row = cur.fetchone()
        if not bank_row:
            raise ValueError("El movimiento bancario no pertenece a esta conciliación")
        cur.execute(
            """SELECT le.signed_amount,le.entry_date,le.reference,le.description,li.account_number FROM fynconta.ledger_entries le
               JOIN fynconta.ledger_imports li ON li.id=le.import_id WHERE le.id=%s AND li.owner_id=%s""",
            (ledger_entry_id, owner_id),
        )
        ledger_row = cur.fetchone()
        if not ledger_row:
            raise ValueError("No se encontró el movimiento contable seleccionado")
        if bank_row["account_number"] != ledger_row["account_number"]:
            raise ValueError("Los movimientos no pertenecen al mismo número de cuenta")
        signed_bank = (bank_row["credit_amount"] - bank_row["debit_amount"]).quantize(Decimal("0.01"))
        signed_book = Decimal(ledger_row["signed_amount"]).quantize(Decimal("0.01"))
        if signed_bank != signed_book:
            raise ValueError("Los valores no coinciden. Para conciliar deben tener el mismo valor neto exacto")
        if bank_row["movement_date"] and abs((bank_row["movement_date"] - ledger_row["entry_date"]).days) > 3:
            raise ValueError("Las fechas superan la tolerancia de 3 días")
        bank_ref = _norm(bank_row["document_reference"])
        ledger_ref = _norm(ledger_row["reference"])
        if bank_ref and ledger_ref and bank_ref != ledger_ref:
            raise ValueError("Las referencias son diferentes; revisa el documento antes de conciliar")
        cur.execute(
            """INSERT INTO fynconta.reconciliation_matches
               (reconciliation_id,bank_movement_id,ledger_entry_id,match_method,confidence)
               VALUES (%s,%s,%s,'manual',1.0)""",
            (reconciliation_id, bank_movement_id, ledger_entry_id),
        )
        cur.execute("DELETE FROM fynconta.adjustment_proposals WHERE reconciliation_id=%s AND bank_movement_id=%s AND status='pending'", (reconciliation_id,bank_movement_id))
        return bank_row["statement_id"]
