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
from psycopg2.extras import Json, RealDictCursor, execute_values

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


def accounting_config(owner_id):
    with connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute("SELECT code,name,category_code,nature,treasury,tax_flag,retention_certificate,active FROM fynconta.chart_accounts WHERE owner_id=%s ORDER BY code", (owner_id,))
        accounts = [dict(r) for r in cur.fetchall()]
        cur.execute("SELECT id,identification_type,identification_number,legal_name,role,is_preliminary,is_generic,active FROM fynconta.third_parties WHERE owner_id=%s ORDER BY legal_name", (owner_id,))
        parties = [dict(r) for r in cur.fetchall()]
        cur.execute("""SELECT b.id,b.account_number,b.bank_name,b.bank_account_code,b.bank_third_party_id,t.legal_name AS bank_third_party
                       FROM fynconta.bank_account_configs b LEFT JOIN fynconta.third_parties t ON t.id=b.bank_third_party_id
                       WHERE b.owner_id=%s ORDER BY b.account_number""", (owner_id,))
        bank_accounts = [dict(r) for r in cur.fetchall()]
        cur.execute("SELECT id,account_number,phrase,flow,document_type,counterpart_account_code,third_party_strategy,auto_post,active,priority FROM fynconta.posting_rules WHERE owner_id=%s ORDER BY priority,id", (owner_id,))
        rules = [dict(r) for r in cur.fetchall()]
        return {"accounts": accounts, "third_parties": parties, "bank_accounts": bank_accounts, "rules": rules}


def save_chart_account(owner_id, code, name, category_code=None, nature=None, treasury=None, tax_flag=False, retention_certificate=None):
    with connect() as conn, conn.cursor() as cur:
        cur.execute("""INSERT INTO fynconta.chart_accounts(owner_id,code,name,category_code,nature,treasury,tax_flag,retention_certificate)
                       VALUES (%s,%s,%s,%s,%s,%s,%s,%s)
                       ON CONFLICT(owner_id,code) DO UPDATE SET name=EXCLUDED.name,category_code=EXCLUDED.category_code,
                       nature=EXCLUDED.nature,treasury=EXCLUDED.treasury,tax_flag=EXCLUDED.tax_flag,
                       retention_certificate=EXCLUDED.retention_certificate,active=true""",
                    (owner_id,code.strip(),name.strip(),category_code,nature,treasury,tax_flag,retention_certificate))


def update_chart_account(owner_id, code, *, name, category_code, nature, treasury, tax_flag, retention_certificate, active):
    with connect() as conn, conn.cursor() as cur:
        cur.execute("""UPDATE fynconta.chart_accounts SET name=%s,category_code=%s,nature=%s,treasury=%s,tax_flag=%s,
                       retention_certificate=%s,active=%s WHERE owner_id=%s AND code=%s""",
                    (name.strip(),category_code,nature,treasury,tax_flag,retention_certificate,active,owner_id,code))
        if not cur.rowcount: raise ValueError("No se encontró esa cuenta PUC para este usuario")


def import_chart_accounts(owner_id, rows):
    with connect() as conn, conn.cursor() as cur:
        values = [(owner_id,r["code"],r["name"],r.get("category_code"),r.get("nature"),r.get("treasury"),r.get("tax_flag",False),r.get("retention_certificate")) for r in rows]
        execute_values(cur,"""INSERT INTO fynconta.chart_accounts(owner_id,code,name,category_code,nature,treasury,tax_flag,retention_certificate)
                       VALUES %s ON CONFLICT(owner_id,code) DO UPDATE SET name=EXCLUDED.name,category_code=EXCLUDED.category_code,
                       nature=EXCLUDED.nature,treasury=EXCLUDED.treasury,tax_flag=EXCLUDED.tax_flag,
                       retention_certificate=EXCLUDED.retention_certificate,active=true""",values,page_size=500)
    return {"imported_count":len(rows),"updated_or_created_count":len(rows)}


def save_third_party(owner_id, identification_type, identification_number, legal_name, role, is_generic=False):
    with connect() as conn, conn.cursor() as cur:
        cur.execute("""INSERT INTO fynconta.third_parties(owner_id,identification_type,identification_number,legal_name,role,is_generic)
                       VALUES (%s,%s,%s,%s,%s,%s) ON CONFLICT(owner_id,identification_type,identification_number)
                       DO UPDATE SET legal_name=EXCLUDED.legal_name,role=EXCLUDED.role,is_preliminary=false,is_generic=EXCLUDED.is_generic,active=true""",
                    (owner_id,identification_type.strip(),identification_number.strip(),legal_name.strip(),role,is_generic))


def save_bank_account_config(owner_id, account_number, bank_name, bank_account_code, bank_third_party_id):
    with connect() as conn, conn.cursor() as cur:
        cur.execute("SELECT 1 FROM fynconta.chart_accounts WHERE owner_id=%s AND code=%s AND active", (owner_id,bank_account_code))
        if not cur.fetchone(): raise ValueError("La cuenta contable de bancos debe existir en el PUC del cliente")
        if bank_third_party_id:
            cur.execute("SELECT 1 FROM fynconta.third_parties WHERE owner_id=%s AND id=%s AND role='bank' AND active", (owner_id,bank_third_party_id))
            if not cur.fetchone(): raise ValueError("El tercero del banco no existe para este usuario")
        cur.execute("""INSERT INTO fynconta.bank_account_configs(owner_id,account_number,bank_name,bank_account_code,bank_third_party_id)
                       VALUES (%s,%s,%s,%s,%s) ON CONFLICT(owner_id,account_number) DO UPDATE SET bank_name=EXCLUDED.bank_name,
                       bank_account_code=EXCLUDED.bank_account_code,bank_third_party_id=EXCLUDED.bank_third_party_id,active=true""",
                    (owner_id,account_number.strip(),bank_name.strip(),bank_account_code.strip(),bank_third_party_id))


def save_posting_rule(owner_id, account_number, phrase, flow, document_type, counterpart_account_code, third_party_strategy, auto_post, priority):
    expected_type = "CE" if flow == "debit" else "CI"
    if document_type != expected_type: raise ValueError("Los cargos deben generar CE y los abonos deben generar CI")
    if (flow == "debit" and third_party_strategy == "generic_customer") or (flow == "credit" and third_party_strategy == "generic_supplier"):
        raise ValueError("El tipo de tercero genérico no corresponde al sentido del movimiento")
    with connect() as conn, conn.cursor() as cur:
        cur.execute("SELECT 1 FROM fynconta.bank_account_configs WHERE owner_id=%s AND account_number=%s AND active", (owner_id,account_number))
        if not cur.fetchone(): raise ValueError("Configura primero la cuenta bancaria contable")
        cur.execute("SELECT 1 FROM fynconta.chart_accounts WHERE owner_id=%s AND code=%s AND active", (owner_id,counterpart_account_code))
        if not cur.fetchone(): raise ValueError("La cuenta contraparte debe existir en el catálogo PUC")
        if auto_post and third_party_strategy == "bank":
            cur.execute("SELECT 1 FROM fynconta.bank_account_configs WHERE owner_id=%s AND account_number=%s AND bank_third_party_id IS NOT NULL AND active", (owner_id,account_number))
            if not cur.fetchone(): raise ValueError("Asocia el tercero banco para auto contabilizar con tercero obligatorio")
        if auto_post and third_party_strategy in {"generic_supplier","generic_customer"}:
            role = "supplier" if third_party_strategy == "generic_supplier" else "customer"
            cur.execute("SELECT 1 FROM fynconta.third_parties WHERE owner_id=%s AND role=%s AND is_generic AND active", (owner_id,role))
            if not cur.fetchone(): raise ValueError("Crea primero el tercero genérico obligatorio")
        cur.execute("""INSERT INTO fynconta.posting_rules(owner_id,account_number,phrase,flow,document_type,counterpart_account_code,
                       third_party_strategy,auto_post,priority) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                    (owner_id,account_number.strip(),phrase.strip(),flow,document_type,counterpart_account_code.strip(),third_party_strategy,auto_post,priority))


def toggle_posting_rule(owner_id, rule_id, active, auto_post):
    with connect() as conn, conn.cursor() as cur:
        cur.execute("UPDATE fynconta.posting_rules SET active=%s,auto_post=%s WHERE owner_id=%s AND id=%s", (active,auto_post,owner_id,rule_id))
        if not cur.rowcount: raise ValueError("No se encontró la regla para este usuario")


def _post_adjustment(cur, owner_id, proposal_id, *, automatic=True):
    cur.execute("""SELECT ap.id,ap.status,bm.id AS movement_id,bm.movement_date,bm.raw_date,bm.description,bm.debit_amount,bm.credit_amount,
                       s.account_number,s.bank,s.verification
                   FROM fynconta.adjustment_proposals ap JOIN fynconta.reconciliations r ON r.id=ap.reconciliation_id
                   JOIN fynconta.bank_statements s ON s.id=r.statement_id JOIN fynconta.bank_movements bm ON bm.id=ap.bank_movement_id
                   WHERE ap.id=%s AND s.owner_id=%s FOR UPDATE OF ap""", (proposal_id,owner_id))
    proposal = cur.fetchone()
    if not proposal: raise ValueError("La propuesta no pertenece a esta cuenta")
    def finish(result):
        cur.execute("UPDATE fynconta.adjustment_proposals SET posting_status=%s WHERE id=%s", (result["status"],proposal_id))
        return result
    if proposal["status"] == "posted": return finish({"status":"posted","already_posted":True})
    if proposal["status"] == "rejected": raise ValueError("Esta propuesta fue rechazada y no puede contabilizarse")
    if proposal["verification"].get("status") != "extraccion_completa": return finish({"status":"pending_extraction_review"})
    debit = Decimal(proposal["debit_amount"]).quantize(Decimal("0.01"))
    credit = Decimal(proposal["credit_amount"]).quantize(Decimal("0.01"))
    flow = "debit" if debit > 0 else "credit"
    if debit > 0 and credit > 0: raise ValueError("El movimiento tiene débito y crédito simultáneos; requiere revisión")
    if debit == 0 and credit == 0: return finish({"status":"pending_zero_amount"})
    description_key = _norm(proposal["description"])
    cur.execute("""SELECT id,phrase,document_type,counterpart_account_code,third_party_strategy,auto_post,priority
                   FROM fynconta.posting_rules WHERE owner_id=%s AND account_number=%s AND flow=%s AND active
                   ORDER BY priority,id""", (owner_id,proposal["account_number"],flow))
    rules = [r for r in cur.fetchall() if _norm(r["phrase"]) in description_key]
    if not rules: return finish({"status":"pending_rule"})
    if len(rules) > 1 and rules[0]["priority"] == rules[1]["priority"]:
        return finish({"status":"ambiguous_rule"})
    rule = rules[0]
    if automatic and not rule["auto_post"]: return finish({"status":"pending_approval","rule_id":rule["id"]})
    cur.execute("""SELECT bank_account_code,bank_third_party_id FROM fynconta.bank_account_configs
                   WHERE owner_id=%s AND account_number=%s AND active""", (owner_id,proposal["account_number"]))
    bank_config = cur.fetchone()
    if not bank_config: return finish({"status":"pending_bank_account"})
    cur.execute("SELECT 1 FROM fynconta.chart_accounts WHERE owner_id=%s AND code=%s AND active", (owner_id,rule["counterpart_account_code"]))
    if not cur.fetchone(): return finish({"status":"pending_account"})

    strategy = rule["third_party_strategy"]
    party_id = None
    if strategy == "bank":
        party_id = bank_config["bank_third_party_id"]
    elif strategy in {"generic_supplier","generic_customer"}:
        role = "supplier" if strategy == "generic_supplier" else "customer"
        cur.execute("SELECT id FROM fynconta.third_parties WHERE owner_id=%s AND role=%s AND is_generic AND active ORDER BY id LIMIT 1", (owner_id,role))
        found = cur.fetchone(); party_id = found["id"] if found else None
    elif strategy == "nit_or_preliminary":
        match = re.search(r"(?i)\b(NIT|CC|C\.?C\.?|C[ÉE]DULA)\s*(?:N[Oº.]?\s*)?[:#-]?\s*([0-9][0-9.\-]{5,17})", proposal["description"])
        if match:
            id_type = "CC" if "C" in match.group(1).upper() else "NIT"
            identifier = re.sub(r"\\D", "", match.group(2))
            cur.execute("SELECT id FROM fynconta.third_parties WHERE owner_id=%s AND regexp_replace(identification_number,'[^0-9]','','g')=%s ORDER BY is_preliminary,id LIMIT 1", (owner_id,identifier))
            found = cur.fetchone()
            if found: party_id = found["id"]
            else:
                cur.execute("INSERT INTO fynconta.third_parties(owner_id,identification_type,identification_number,legal_name,role,is_preliminary) VALUES (%s,%s,%s,%s,%s,true) RETURNING id",
                            (owner_id,id_type,identifier,f"Tercero pendiente {identifier}","customer" if flow == "credit" else "supplier"))
                party_id = cur.fetchone()["id"]
    if not party_id: return finish({"status":"pending_third_party"})

    amount = (debit + credit).quantize(Decimal("0.01"))
    doc_type = rule["document_type"]
    doc_number = f"FYN-{doc_type}-{proposal_id}"
    doc_date = proposal["movement_date"]
    if not doc_date: return finish({"status":"pending_date"})
    cur.execute("""INSERT INTO fynconta.accounting_documents(owner_id,proposal_id,bank_movement_id,document_type,document_number,
                   document_date,description,third_party_id,amount)
                   VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id""",
                (owner_id,proposal_id,proposal["movement_id"],doc_type,doc_number,doc_date,proposal["description"],party_id,amount))
    document_id = cur.fetchone()["id"]
    bank_code = bank_config["bank_account_code"]
    counterpart = rule["counterpart_account_code"]
    if flow == "debit":
        lines = [(counterpart,amount,Decimal("0")),(bank_code,Decimal("0"),amount)]
    else:
        lines = [(bank_code,amount,Decimal("0")),(counterpart,Decimal("0"),amount)]
    cur.executemany("INSERT INTO fynconta.accounting_lines(document_id,line_number,account_code,third_party_id,debit,credit,description) VALUES (%s,%s,%s,%s,%s,%s,%s)",
                    [(document_id,i,code,party_id,dr,cr,proposal["description"]) for i,(code,dr,cr) in enumerate(lines,1)])
    if sum(line[1] for line in lines) != sum(line[2] for line in lines): raise RuntimeError("Asiento desbalanceado; transacción cancelada")
    cur.execute("UPDATE fynconta.adjustment_proposals SET status='posted',posting_status='posted',reviewed_at=now() WHERE id=%s", (proposal_id,))
    return {"status":"posted","document_id":document_id,"document_number":doc_number,"document_type":doc_type,"amount":float(amount)}


def post_adjustment(owner_id, proposal_id):
    with connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
        result = _post_adjustment(cur,owner_id,proposal_id,automatic=False)
        cur.execute("SELECT r.statement_id FROM fynconta.adjustment_proposals ap JOIN fynconta.reconciliations r ON r.id=ap.reconciliation_id WHERE ap.id=%s", (proposal_id,))
        row = cur.fetchone()
        if row: result["statement_id"] = row["statement_id"]
        return result


def post_pending_adjustments(owner_id, statement_id):
    """Post every eligible, not-yet-posted adjustment for one owned statement.

    Calling this bulk operation is an explicit user approval; each proposal still
    passes through the same rule, account, third-party, date and balance checks.
    Invalid/incomplete proposals remain pending with a posting_status reason.
    """
    with connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute(
            """SELECT r.id AS reconciliation_id,s.verification,s.account_number
               FROM fynconta.bank_statements s
               JOIN fynconta.reconciliations r ON r.statement_id=s.id
               WHERE s.owner_id=%s AND s.id=%s FOR UPDATE OF r""",
            (owner_id, statement_id),
        )
        statement = cur.fetchone()
        if not statement:
            raise ValueError("Extracto no encontrado")
        cur.execute(
            """SELECT id,description,debit_amount,credit_amount FROM fynconta.bank_movements
               WHERE statement_id=%s ORDER BY line_number""",
            (statement_id,),
        )
        movements = cur.fetchall()
        for movement in movements:
            amount = abs(Decimal(movement["credit_amount"]) - Decimal(movement["debit_amount"])).quantize(Decimal("0.01"))
            cur.execute(
                """INSERT INTO fynconta.adjustment_proposals(reconciliation_id,bank_movement_id,description,amount)
                   VALUES (%s,%s,%s,%s) ON CONFLICT (reconciliation_id,bank_movement_id) DO NOTHING""",
                (statement["reconciliation_id"],movement["id"],movement["description"],amount),
            )
        cur.execute(
            """SELECT ap.id FROM fynconta.adjustment_proposals ap
               JOIN fynconta.reconciliations r ON r.id=ap.reconciliation_id
               JOIN fynconta.bank_statements s ON s.id=r.statement_id
               WHERE s.owner_id=%s AND s.id=%s AND ap.status IN ('pending','approved')
               ORDER BY ap.id FOR UPDATE OF ap""",
            (owner_id, statement_id),
        )
        proposal_ids = [row["id"] for row in cur.fetchall()]
        results = []
        for proposal_id in proposal_ids:
            result = _post_adjustment(cur, owner_id, proposal_id, automatic=False)
            results.append({"proposal_id": proposal_id, **result})
        return {
            "generated": sum(item["status"] == "posted" and not item.get("already_posted") for item in results),
            "pending": sum(item["status"] != "posted" for item in results),
            "processed": len(movements),
            "details": results,
        }


def reconcile_all_movements(owner_id, statement_id):
    """Mark every movement from an owned statement as reconciled (Cifra-style)."""
    with connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute(
            """SELECT r.id,s.opening_balance,s.closing_balance FROM fynconta.reconciliations r
               JOIN fynconta.bank_statements s ON s.id=r.statement_id
               WHERE s.owner_id=%s AND s.id=%s FOR UPDATE OF r""",
            (owner_id, statement_id),
        )
        row = cur.fetchone()
        if not row:
            return None
        cur.execute(
            """SELECT COUNT(*) AS count,COALESCE(SUM(credit_amount-debit_amount),0) AS net
               FROM fynconta.bank_movements WHERE statement_id=%s""",
            (statement_id,),
        )
        movement_totals = cur.fetchone()
        movement_count = movement_totals["count"]
        calculated_closing = None
        difference = None
        if row["opening_balance"] is not None and row["closing_balance"] is not None:
            calculated_closing = (Decimal(row["opening_balance"]) + Decimal(movement_totals["net"])).quantize(Decimal("0.01"))
            difference = (calculated_closing - Decimal(row["closing_balance"])).quantize(Decimal("0.01"))
        reconciled = difference is not None and abs(difference) <= Decimal("0.01")
        cur.execute(
            """UPDATE fynconta.reconciliations SET status=%s,bank_closing_balance=%s,
               completed_at=%s WHERE id=%s""",
            ("reconciled" if reconciled else "in_progress",row["closing_balance"],datetime.now().astimezone() if reconciled else None,row["id"]),
        )
        return {
            "status":"reconciled" if reconciled else "in_progress",
            "statement_id":statement_id,
            "movements_reconciled":movement_count,
            "opening_balance":float(row["opening_balance"]),
            "movement_net":float(movement_totals["net"]),
            "calculated_closing_balance":float(calculated_closing) if calculated_closing is not None else None,
            "closing_balance":float(row["closing_balance"]) if row["closing_balance"] is not None else None,
            "difference":float(difference) if difference is not None else None,
        }


def accounting_documents(owner_id):
    with connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute("""SELECT d.id,d.document_number,d.document_type,d.document_date,d.description,d.amount,d.status,
                       p.legal_name AS third_party,p.identification_number,
                       COALESCE(json_agg(json_build_object('account_code',l.account_code,'debit',l.debit,'credit',l.credit)
                         ORDER BY l.line_number) FILTER (WHERE l.id IS NOT NULL),'[]') AS lines
                   FROM fynconta.accounting_documents d JOIN fynconta.third_parties p ON p.id=d.third_party_id
                   LEFT JOIN fynconta.accounting_lines l ON l.document_id=d.id
                   WHERE d.owner_id=%s GROUP BY d.id,p.legal_name,p.identification_number ORDER BY d.document_date DESC,d.id DESC LIMIT 500""", (owner_id,))
        return [dict(r) for r in cur.fetchall()]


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
        # An already-posted bank adjustment must not be silently matched to an
        # imported book row: that would count the same movement twice. Keep it
        # visible as an exception until the posting is explicitly reversed.
        cur.execute(
            """SELECT DISTINCT d.bank_movement_id
               FROM fynconta.accounting_documents d
               JOIN fynconta.adjustment_proposals ap ON ap.id=d.proposal_id
               WHERE ap.reconciliation_id=%s AND d.owner_id=%s AND d.status='posted'""",
            (recon_id, owner_id),
        )
        already_posted_movements = {r["bank_movement_id"] for r in cur.fetchall()}
        used_ledger = set(manual.values())
        automatic = []
        tolerance = timedelta(days=date_tolerance_days)
        for movement in movements:
            if movement["id"] in manual or movement["id"] in already_posted_movements:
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
            cur.execute("SELECT id FROM fynconta.adjustment_proposals WHERE reconciliation_id=%s AND bank_movement_id=%s", (recon_id,movement["id"]))
            proposal_id = cur.fetchone()[0]
            _post_adjustment(cur, owner_id, proposal_id, automatic=True)

        cur.execute("""SELECT d.bank_movement_id,COALESCE(SUM(CASE WHEN d.document_type='CI' THEN d.amount ELSE -d.amount END),0) AS net,
                       COUNT(*) AS document_count
                   FROM fynconta.accounting_documents d JOIN fynconta.adjustment_proposals ap ON ap.id=d.proposal_id
                   WHERE ap.reconciliation_id=%s AND d.owner_id=%s AND d.status='posted'
                   GROUP BY d.bank_movement_id""", (recon_id,owner_id))
        posted_rows = cur.fetchall()
        posted_movement_ids = {r["bank_movement_id"] for r in posted_rows}
        posted_net = sum((Decimal(r["net"]) for r in posted_rows), Decimal("0.00")).quantize(Decimal("0.01"))
        unmatched_bank = [m for m in unmatched_bank if m["id"] not in posted_movement_ids]

        book_close = (Decimal(ledger_import["closing_balance"]) + posted_net).quantize(Decimal("0.01")) if ledger_import["closing_balance"] is not None else None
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
        book_net = (Decimal(cur.fetchone()[0]) + posted_net).quantize(Decimal("0.01"))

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
        cur.execute("""SELECT ap.id,ap.description,ap.amount,ap.status,ap.posting_status,d.document_number AS accounting_document_number,d.document_type
                       FROM fynconta.adjustment_proposals ap LEFT JOIN fynconta.accounting_documents d ON d.proposal_id=ap.id
                       WHERE ap.reconciliation_id=%s ORDER BY ap.id""", (recon_id,))
        proposals = [dict(r) for r in cur.fetchall()]
        cur.execute(
            """SELECT bm.id AS bank_movement_id,bm.movement_date AS bank_date,bm.description AS bank_description,
                      bm.document_reference AS bank_reference,bm.debit_amount,bm.credit_amount,
                      le.entry_date AS book_date,le.description AS book_description,le.reference AS book_reference,
                      le.signed_amount,rm.match_method,rm.confidence
               FROM fynconta.reconciliation_matches rm
               JOIN fynconta.bank_movements bm ON bm.id=rm.bank_movement_id
               JOIN fynconta.ledger_entries le ON le.id=rm.ledger_entry_id
               WHERE rm.reconciliation_id=%s
               ORDER BY bm.movement_date,bm.line_number""",
            (recon_id,),
        )
        matched_pairs = [
            {
                **dict(row),
                **{
                    key: value.isoformat() if isinstance(value, date) else float(value) if hasattr(value, "as_tuple") else value
                    for key, value in row.items()
                    if key in {"bank_date", "book_date", "debit_amount", "credit_amount", "signed_amount", "confidence"}
                },
            }
            for row in cur.fetchall()
        ]

        def compact(rows):
            return [{k: (float(v) if hasattr(v, "as_tuple") else v.isoformat() if isinstance(v, date) else v) for k, v in row.items() if k in {"id", "description", "reference", "signed_amount", "debit_amount", "credit_amount", "balance", "raw_date", "entry_date", "movement_date"}} for row in rows]

        return {
            "reconciliation_id": recon_id,
            "statement_id": statement_id,
            "status": status,
            "matches": len(match_rows) + len(posted_rows),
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
            "matched_pairs": matched_pairs,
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
            """SELECT 1 FROM fynconta.accounting_documents
               WHERE bank_movement_id=%s AND owner_id=%s AND status='posted' LIMIT 1""",
            (bank_movement_id, owner_id),
        )
        if cur.fetchone():
            raise ValueError("Este movimiento ya tiene un asiento contabilizado; reversa ese asiento antes de cruzarlo con otro registro contable")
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
