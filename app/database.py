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
        # Detectar si hay una cuenta reemplazada para 4x1000 en este extracto
        cur.execute(
            """SELECT puc_account, puc_name, category FROM fynconta.bank_movements
               WHERE statement_id=%s AND (description ILIKE '%%4x1000%%' OR description ILIKE '%%gmf%%' OR description ILIKE '%%gravamen%%')
                 AND puc_account != '' AND puc_account != '530515'
               LIMIT 1""",
            (statement_id,),
        )
        custom_gmf_row = cur.fetchone()
        custom_gmf_account = custom_gmf_row["puc_account"] if custom_gmf_row else None
        custom_gmf_name = custom_gmf_row["puc_name"] if custom_gmf_row else None

        cur.execute(
            """SELECT s.bank,bm.id,bm.description,bm.debit_amount,bm.status,bm.puc_account
               FROM fynconta.bank_statements s JOIN fynconta.bank_movements bm ON bm.statement_id=s.id
               WHERE s.owner_id=%s AND s.id=%s ORDER BY bm.line_number""",
            (owner_id, statement_id),
        )
        rows = cur.fetchall()
        if not rows:
            cur.execute("SELECT 1 FROM fynconta.bank_statements WHERE owner_id=%s AND id=%s", (owner_id, statement_id))
            if not cur.fetchone():
                return None
        updated_count = 0
        for row in rows:
            # Respetar movimientos ya conciliados por el usuario
            if row["status"] == "conciliado":
                continue

            direction = "debito" if row["debit_amount"] > 0 else "credito"
            suggestion = classify_transaction(row["description"], direction)
            code = suggestion.get("code") or ""
            name = suggestion.get("name") or ""
            category = suggestion.get("category") or "Por clasificar"

            # Si es 4x1000 y el usuario definió una cuenta de reemplazo (ej. 530550)
            if (code == "530515" or "4x1000" in row["description"].lower() or "gmf" in row["description"].lower()) and custom_gmf_account:
                code = custom_gmf_account
                name = custom_gmf_name or name

            third_party = resolve_third_party(row["description"], direction, code, row["bank"])
            status = "clasificado" if code else "pendiente"
            cur.execute(
                """UPDATE fynconta.bank_movements SET puc_account=%s,puc_name=%s,category=%s,confidence=%s,
                          third_party_name=%s,third_party_id=%s,status=%s,notes=%s WHERE id=%s""",
                (code, name, category,
                 round(suggestion.get("confidence", 0) * 100, 2), third_party["name"], third_party["id"],
                 status, suggestion.get("review_reason") or "", row["id"]),
            )
            updated_count += 1
        _refresh_statement_status(cur, statement_id)
        return {"updated": updated_count}


def bulk_change_account(owner_id, statement_id: int, *, source_account: str, target_account: str,
                        target_name: str = "", target_category: str = "",
                        third_party_name: str = "", third_party_id: str = "",
                        mark_as_reconciled: bool = True):
    """Change all movements with source_account to target_account, optionally updating third party and status."""
    source_account = (source_account or "").strip()
    target_account = (target_account or "").strip()
    if not target_account:
        raise ValueError("Debes indicar la cuenta contable de destino.")

    is_unclassified = (
        not source_account
        or source_account in {"__EMPTY__", "0", "por_clasificar", "Por clasificar"}
        or "clasificar" in source_account.lower()
    )

    is_gmf_rule = (
        source_account in {"530515", "4x1000", "gmf"}
        or "4x1000" in source_account.lower()
        or "gmf" in source_account.lower()
    )

    target = PUC_BY_CODE.get(target_account)
    account_name = target_name.strip() or (target["name"] if target else f"Cuenta {target_account}")
    category_name = target_category.strip() or (target.get("category", "Personalizada") if target else "Personalizada")

    with connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
        # 1. Registrar o actualizar cuenta destino en fynconta.chart_accounts de forma segura
        if not target:
            try:
                cur.execute(
                    """SELECT code, name, COALESCE(category_code, 'Personalizada') AS category
                       FROM fynconta.chart_accounts WHERE owner_id=%s AND code=%s AND active=true""",
                    (owner_id, target_account),
                )
                custom = cur.fetchone()
                if custom:
                    target = dict(custom)
                else:
                    cur.execute(
                        """INSERT INTO fynconta.chart_accounts(owner_id, code, name, category_code, active)
                           VALUES (%s, %s, %s, %s, true)
                           ON CONFLICT (owner_id, code) DO UPDATE
                           SET name=EXCLUDED.name, category_code=EXCLUDED.category_code, active=true
                           RETURNING code, name, category_code AS category""",
                        (owner_id, target_account, account_name, category_name),
                    )
                    inserted = cur.fetchone()
                    target = dict(inserted) if inserted else {"code": target_account, "name": account_name, "category": category_name}
            except Exception:
                conn.rollback()
                target = {"code": target_account, "name": account_name, "category": category_name}

        # 2. Verificar pertenencia del extracto al usuario
        cur.execute("SELECT id, bank FROM fynconta.bank_statements WHERE owner_id=%s AND id=%s", (owner_id, statement_id))
        stmt_row = cur.fetchone()
        if not stmt_row:
            return None
        bank_key = stmt_row.get("bank", "")

        # 3. Construir actualización dinámica
        params = [
            target_account,
            target.get("name", account_name),
            target.get("category", category_name),
            "conciliado" if mark_as_reconciled else "clasificado",
        ]

        # Tercero
        tp_name_clause = "bm.third_party_name"
        tp_id_clause = "bm.third_party_id"
        if third_party_name.strip():
            tp_name_clause = "%s"
            params.append(third_party_name.strip()[:220])
        elif is_gmf_rule and not third_party_name.strip():
            # Para 4x1000, si no se especificó tercero, asignar automáticamente el Banco titular
            from .classification import BANK_NITS
            b_nit = BANK_NITS.get(bank_key.lower(), "")
            if b_nit:
                tp_name_clause = "%s"
                params.append(bank_key.title())
                tp_id_clause = "%s"
                params.append(b_nit)

        if third_party_id.strip() and tp_id_clause != "%s":
            tp_id_clause = "%s"
            params.append(third_party_id.strip()[:30])

        params.append(statement_id)

        # 4. Condición WHERE precisa y tolerante
        if is_unclassified:
            where_sql = """WHERE bm.statement_id=%s AND (
                bm.puc_account IS NULL
                OR TRIM(bm.puc_account) = ''
                OR bm.puc_account = 'Por clasificar'
                OR bm.status = 'pendiente'
            )"""
        elif is_gmf_rule:
            # Reclasificar 530515 y cualquier partida que corresponda al 4x1000
            where_sql = """WHERE bm.statement_id=%s AND (
                TRIM(bm.puc_account) = TRIM(%s)
                OR bm.puc_account = '530515'
                OR bm.description ILIKE '%%4x1000%%'
                OR bm.description ILIKE '%%4 x 1000%%'
                OR bm.description ILIKE '%%gmf%%'
                OR bm.description ILIKE '%%gravamen%%'
                OR bm.description ILIKE '%%impuesto decreto%%'
            )"""
            params.append(source_account)
        else:
            where_sql = "WHERE bm.statement_id=%s AND (TRIM(bm.puc_account) = TRIM(%s) OR bm.puc_account = %s)"
            params.extend([source_account, source_account])

        update_sql = f"""UPDATE fynconta.bank_movements bm
            SET puc_account=%s, puc_name=%s, category=%s, confidence=100,
                status=%s, notes='',
                third_party_name={tp_name_clause},
                third_party_id={tp_id_clause}
            {where_sql}"""

        cur.execute(update_sql, params)
        updated = cur.rowcount
        _refresh_statement_status(cur, statement_id)

    return {
        "updated": updated,
        "source_account": source_account,
        "target_account": target_account,
        "target_name": target.get("name", account_name),
        "status": "conciliado" if mark_as_reconciled else "clasificado",
    }


def bulk_change_third_party(owner_id, statement_id: int, *, source_name: str, source_nit: str,
                            target_name: str, target_nit: str, apply_to_all: bool = False):
    """Replace the NIT/name of every movement matching the selected third party."""
    source_name = (source_name or "").strip()
    source_nit = (source_nit or "").strip()
    target_name = (target_name or "").strip()
    target_nit = (target_nit or "").strip()

    if not target_nit:
        raise ValueError("Debes indicar el NIT correcto.")
    if len(re.sub(r"\D", "", target_nit)) < 5:
        raise ValueError("El NIT correcto debe tener al menos 5 dígitos.")
    if len(target_nit) > 30:
        raise ValueError("El NIT correcto es demasiado largo.")
    if not source_name and not source_nit:
        raise ValueError("Selecciona el tercero que quieres corregir.")
    if source_name.lower() == target_name.lower() and source_nit == target_nit:
        raise ValueError("El NIT y el nombre son iguales a los actuales.")

    with connect() as conn, conn.cursor() as cur:
        cur.execute(
            "SELECT 1 FROM fynconta.bank_statements WHERE owner_id=%s AND id=%s",
            (owner_id, statement_id),
        )
        if not cur.fetchone():
            return None

        filters = []
        params: list = []
        if apply_to_all:
            filters.append("s.owner_id=%s")
            params.append(owner_id)
        else:
            filters.append("s.owner_id=%s AND s.id=%s")
            params.extend([owner_id, statement_id])

        if source_nit in {"", "__EMPTY__"}:
            filters.append("(bm.third_party_id IS NULL OR TRIM(bm.third_party_id) = '')")
        else:
            filters.append("TRIM(bm.third_party_id) = TRIM(%s)")
            params.append(source_nit)

        if source_name:
            filters.append("LOWER(TRIM(bm.third_party_name)) = LOWER(TRIM(%s))")
            params.append(source_name)

        assignments = ["third_party_id = %s"]
        update_params: list = [target_nit]
        if target_name:
            assignments.append("third_party_name = %s")
            update_params.append(target_name[:220])

        cur.execute(
            f"""UPDATE fynconta.bank_movements bm
                SET {', '.join(assignments)}
                FROM fynconta.bank_statements s
                WHERE bm.statement_id = s.id AND {' AND '.join(filters)}""",
            [*update_params, *params],
        )
        updated = cur.rowcount

        if target_name:
            cur.execute(
                """INSERT INTO fynconta.third_parties
                       (owner_id, identification_type, identification_number, legal_name, role, active)
                   VALUES (%s, 'NIT', %s, %s, 'other', true)
                   ON CONFLICT (owner_id, identification_type, identification_number)
                   DO UPDATE SET legal_name = EXCLUDED.legal_name, active = true""",
                (owner_id, target_nit, target_name[:220]),
            )

    return {
        "updated": updated,
        "source_name": source_name,
        "source_nit": source_nit,
        "target_name": target_name,
        "target_nit": target_nit,
        "apply_to_all": apply_to_all,
    }


def search_third_parties(owner_id, query: str):
    """Search third parties by NIT/cédula or name across third_parties table, merchants list, and movements."""
    query = (query or "").strip().lower()
    if not query or len(query) < 2:
        return []

    results = []
    seen = set()

    # 1. Search in static MERCHANTS
    from .classification import MERCHANTS, BANK_NITS
    for keywords, nit, name in MERCHANTS:
        if query in nit.lower() or query in name.lower() or any(query in kw.lower() for kw in keywords):
            key = (nit, name)
            if key not in seen:
                seen.add(key)
                results.append({"identification_number": nit, "legal_name": name, "identification_type": "NIT", "role": "supplier"})

    for bname, bnit in BANK_NITS.items():
        if query in bnit.lower() or query in bname.lower():
            key = (bnit, bname.title())
            if key not in seen:
                seen.add(key)
                results.append({"identification_number": bnit, "legal_name": bname.title(), "identification_type": "NIT", "role": "bank"})

    # 2. Search in third_parties table and previous movements
    with connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute(
            """SELECT identification_type, identification_number, legal_name, role
               FROM fynconta.third_parties
               WHERE owner_id=%s AND active=true
                 AND (identification_number ILIKE %s OR legal_name ILIKE %s)
               ORDER BY legal_name LIMIT 20""",
            (owner_id, f"%{query}%", f"%{query}%"),
        )
        for row in cur.fetchall():
            key = (row["identification_number"], row["legal_name"])
            if key not in seen:
                seen.add(key)
                results.append(dict(row))

        # 3. Search in movements table for already used third parties
        cur.execute(
            """SELECT DISTINCT third_party_id AS identification_number, third_party_name AS legal_name
               FROM fynconta.bank_movements bm
               JOIN fynconta.bank_statements bs ON bs.id = bm.statement_id
               WHERE bs.owner_id = %s
                 AND (third_party_id ILIKE %s OR third_party_name ILIKE %s)
                 AND third_party_id != '' AND third_party_name != ''
               LIMIT 20""",
            (owner_id, f"%{query}%", f"%{query}%"),
        )
        for row in cur.fetchall():
            key = (row["identification_number"], row["legal_name"])
            if key not in seen:
                seen.add(key)
                results.append({
                    "identification_number": row["identification_number"],
                    "legal_name": row["legal_name"],
                    "identification_type": "CC/NIT",
                    "role": "other",
                })

    return results[:25]
