"""Persistence and reconciliation services for the isolated fynconta schema."""
from __future__ import annotations

import hashlib
import json
import os
import re
import unicodedata
from datetime import date, datetime, timedelta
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


def save_statement(*, bank, filename, pdf_bytes, pages, transactions, summary, header, presentation, verification):
    pdf_hash = hashlib.sha256(pdf_bytes).hexdigest()
    start = parse_date(header.get("period_start"))
    end = parse_date(header.get("period_end"))
    year_hint = (start or end).year if (start or end) else None
    with connect() as conn, conn.cursor() as cur:
        cur.execute(
            """INSERT INTO fynconta.bank_statements
               (bank,source_filename,source_sha256,customer_name,account_number,account_type,branch,
                period_start,period_end,opening_balance,total_credits,total_debits,closing_balance,
                page_count,movement_count,summary,header,presentation,verification,extraction_status)
               VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
               ON CONFLICT (bank,source_sha256) DO NOTHING RETURNING id""",
            (
                bank, filename, pdf_hash, header.get("customer"), header.get("account"),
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
            cur.execute("SELECT id FROM fynconta.bank_statements WHERE bank=%s AND source_sha256=%s", (bank, pdf_hash))
            statement_id, duplicate = cur.fetchone()[0], True
    return {"statement_id": statement_id, "already_saved": duplicate}


def list_statements():
    with connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute(
            """SELECT s.id,s.bank,s.source_filename,s.customer_name,s.account_number,s.account_type,
                      s.period_start,s.period_end,s.opening_balance,s.closing_balance,s.movement_count,
                      s.extraction_status,s.created_at,r.status AS reconciliation_status
               FROM fynconta.bank_statements s
               LEFT JOIN fynconta.reconciliations r ON r.statement_id=s.id
               ORDER BY s.created_at DESC,s.id DESC"""
        )
        return [dict(row) for row in cur.fetchall()]


def get_statement(statement_id: int):
    with connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute("SELECT * FROM fynconta.bank_statements WHERE id=%s", (statement_id,))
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


def save_ledger_import(*, filename, file_bytes, account_number, opening_balance, closing_balance, rows):
    dates = [row["entry_date"] for row in rows]
    start, end = (min(dates), max(dates)) if dates else (None, None)
    file_hash = hashlib.sha256(file_bytes).hexdigest()
    with connect() as conn, conn.cursor() as cur:
        cur.execute(
            """INSERT INTO fynconta.ledger_imports
               (source_filename,source_sha256,account_number,period_start,period_end,opening_balance,closing_balance,row_count)
               VALUES (%s,%s,%s,%s,%s,%s,%s,%s)
               ON CONFLICT (account_number,source_sha256) DO NOTHING RETURNING id""",
            (filename, file_hash, account_number, start, end, opening_balance, closing_balance, len(rows)),
        )
        inserted = cur.fetchone()
        if not inserted:
            cur.execute("SELECT id,row_count FROM fynconta.ledger_imports WHERE account_number=%s AND source_sha256=%s", (account_number,file_hash))
            import_id, existing_count = cur.fetchone()
            return {"import_id": import_id, "row_count": existing_count, "period_start": start, "period_end": end, "already_imported": True}
        import_id = inserted[0]
        cur.executemany(
            """INSERT INTO fynconta.ledger_entries
               (import_id,entry_date,description,reference,signed_amount,raw_data)
               VALUES (%s,%s,%s,%s,%s,%s)""",
            [(import_id, r["entry_date"], r["description"], r.get("reference"), r["signed_amount"], Json(r["raw_data"])) for r in rows],
        )
    return {"import_id": import_id, "row_count": len(rows), "period_start": start, "period_end": end, "already_imported": False}


def _norm(value):
    value = unicodedata.normalize("NFKD", str(value or "").casefold())
    value = "".join(ch for ch in value if not unicodedata.combining(ch))
    return re.sub(r"[^a-z0-9]", "", value)


def reconcile_statement(statement_id: int, date_tolerance_days: int = 3):
    if date_tolerance_days < 0 or date_tolerance_days > 15:
        raise ValueError("La tolerancia debe estar entre 0 y 15 días")
    with connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute(
            """SELECT s.*,r.id AS reconciliation_id FROM fynconta.bank_statements s
               JOIN fynconta.reconciliations r ON r.statement_id=s.id WHERE s.id=%s FOR UPDATE OF r""",
            (statement_id,),
        )
        statement = cur.fetchone()
        if not statement:
            return None
        account = statement["account_number"]
        if not account:
            raise ValueError("El extracto no tiene número de cuenta; revisa el encabezado antes de conciliar")
        recon_id = statement["reconciliation_id"]
        date_filter = ""
        query_params = [account]
        if statement["period_start"] and statement["period_end"]:
            date_filter = "AND le.entry_date BETWEEN %s - %s AND %s + %s"
            query_params.extend((statement["period_start"], date_tolerance_days, statement["period_end"], date_tolerance_days))
        query_params.append(statement["reconciliation_id"])
        cur.execute(
            f"""SELECT le.id,le.entry_date,le.description,le.reference,le.signed_amount,
                       li.id AS import_id
                FROM fynconta.ledger_entries le JOIN fynconta.ledger_imports li ON li.id=le.import_id
                WHERE li.account_number=%s {date_filter}
                  AND NOT EXISTS (
                      SELECT 1 FROM fynconta.reconciliation_matches used
                      WHERE used.ledger_entry_id=le.id AND used.reconciliation_id<>%s
                  )
                ORDER BY le.entry_date,le.id""",
            query_params,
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
            signed_bank = round(float(movement["credit_amount"] - movement["debit_amount"]), 2)
            bank_date = movement["movement_date"]
            bank_ref = _norm(movement["document_reference"])
            bank_desc = _norm(movement["description"])
            candidates = []
            for entry in ledger:
                if entry["id"] in used_ledger or abs(signed_bank - float(entry["signed_amount"])) > 0.02:
                    continue
                day_gap = abs((bank_date - entry["entry_date"]).days) if bank_date else 999
                if day_gap > date_tolerance_days:
                    continue
                ledger_ref = _norm(entry["reference"])
                if bank_ref and ledger_ref and bank_ref != ledger_ref:
                    continue
                ref_match = bool(bank_ref and ledger_ref and bank_ref == ledger_ref)
                desc_ratio = SequenceMatcher(None, bank_desc, _norm(entry["description"])).ratio()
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

        balance_filter = ""
        balance_params = [account]
        if statement["period_start"] and statement["period_end"]:
            balance_filter = "AND period_start <= %s AND period_end >= %s"
            balance_params.extend((statement["period_end"], statement["period_start"]))
        cur.execute(
            f"""SELECT closing_balance,opening_balance FROM fynconta.ledger_imports
                WHERE account_number=%s AND closing_balance IS NOT NULL {balance_filter}
                ORDER BY created_at DESC,id DESC LIMIT 1""",
            balance_params,
        )
        book = cur.fetchone()
        book_close = book["closing_balance"] if book else None
        book_open = book["opening_balance"] if book else None
        bank_close = statement["closing_balance"]
        difference = round(float(bank_close - book_close), 2) if bank_close is not None and book_close is not None else None
        status = "reconciled" if not unmatched_bank and not unmatched_ledger and difference is not None and abs(difference) <= 0.02 else ("in_progress" if match_rows else "differences")
        completed = datetime.now().astimezone() if status == "reconciled" else None
        cur.execute(
            """UPDATE fynconta.reconciliations SET status=%s,book_opening_balance=%s,
               book_closing_balance=%s,bank_closing_balance=%s,difference=%s,completed_at=%s WHERE id=%s""",
            (status, book_open, book_close, bank_close, difference, completed, recon_id),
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
            "bank_closing_balance": _float(bank_close),
            "book_closing_balance": _float(book_close),
            "difference": difference,
            "unmatched_bank": compact(unmatched_bank),
            "unmatched_ledger": compact(unmatched_ledger),
            "adjustment_proposals": [{**p, "amount": _float(p["amount"])} for p in proposals],
        }


def add_manual_match(reconciliation_id: int, bank_movement_id: int, ledger_entry_id: int):
    with connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute(
            """SELECT r.statement_id,s.account_number,bm.credit_amount,bm.debit_amount
               FROM fynconta.reconciliations r
               JOIN fynconta.bank_statements s ON s.id=r.statement_id
               JOIN fynconta.bank_movements bm ON bm.statement_id=s.id
               WHERE r.id=%s AND bm.id=%s""",
            (reconciliation_id, bank_movement_id),
        )
        bank_row = cur.fetchone()
        if not bank_row:
            raise ValueError("El movimiento bancario no pertenece a esta conciliación")
        cur.execute(
            """SELECT le.signed_amount,li.account_number FROM fynconta.ledger_entries le
               JOIN fynconta.ledger_imports li ON li.id=le.import_id WHERE le.id=%s""",
            (ledger_entry_id,),
        )
        ledger_row = cur.fetchone()
        if not ledger_row:
            raise ValueError("No se encontró el movimiento contable seleccionado")
        if bank_row["account_number"] != ledger_row["account_number"]:
            raise ValueError("Los movimientos no pertenecen al mismo número de cuenta")
        signed_bank = round(float(bank_row["credit_amount"] - bank_row["debit_amount"]), 2)
        if abs(signed_bank - float(ledger_row["signed_amount"])) > 0.02:
            raise ValueError("Los valores no coinciden. Para conciliar deben tener el mismo valor neto")
        cur.execute(
            """INSERT INTO fynconta.reconciliation_matches
               (reconciliation_id,bank_movement_id,ledger_entry_id,match_method,confidence)
               VALUES (%s,%s,%s,'manual',1.0)""",
            (reconciliation_id, bank_movement_id, ledger_entry_id),
        )
        cur.execute("DELETE FROM fynconta.adjustment_proposals WHERE reconciliation_id=%s AND bank_movement_id=%s AND status='pending'", (reconciliation_id,bank_movement_id))
        return bank_row["statement_id"]
