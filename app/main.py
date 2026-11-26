from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import time

import psycopg2
import pymupdf
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel

from . import database
from .classification import classify_transaction, resolve_third_party
from .parsers import PARSERS, metadata, statement_presentation

app = FastAPI(title="FynConta", version="1.0.0", description="Extracción de extractos bancarios")


@app.middleware("http")
async def protect_backend(request: Request, call_next):
    if request.url.path == "/health":
        return await call_next(request)
    expected = os.getenv("FYNCONTA_BACKEND_TOKEN")
    if expected:
        supplied = request.headers.get("authorization", "")
        if not hmac.compare_digest(supplied, f"Bearer {expected}"):
            return Response("Autenticación requerida", status_code=401)
    elif os.getenv("RENDER"):
        return Response("Backend authentication is not configured", status_code=503)
    if request.url.path not in {"/auth/register", "/auth/login"}:
        user_id = request.headers.get("x-fynconta-user-id", "")
        if not user_id.isdigit() or int(user_id) < 1:
            return Response("Inicio de sesión requerido", status_code=401)
        request.state.user_id = int(user_id)
    return await call_next(request)


def _session_secret() -> str:
    return os.getenv("FYNCONTA_SESSION_SECRET") or os.getenv("FYNCONTA_BACKEND_TOKEN") or ""


def _issue_session(user_id: int, email: str) -> str:
    secret = _session_secret()
    if not secret:
        raise HTTPException(503, "Autenticación no configurada")
    payload = base64.urlsafe_b64encode(
        json.dumps({"sub": user_id, "email": email, "exp": int(time.time()) + 7 * 86400}, separators=(",", ":")).encode()
    ).decode().rstrip("=")
    signature = base64.urlsafe_b64encode(hmac.new(secret.encode(), payload.encode(), hashlib.sha256).digest()).decode().rstrip("=")
    return f"{payload}.{signature}"


def _password_hash(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 310_000)
    return "pbkdf2_sha256$310000$" + base64.urlsafe_b64encode(salt).decode() + "$" + base64.urlsafe_b64encode(digest).decode()


def _password_valid(password: str, stored: str) -> bool:
    try:
        kind, iterations, salt, expected = stored.split("$")
        actual = hashlib.pbkdf2_hmac("sha256", password.encode(), base64.urlsafe_b64decode(salt), int(iterations))
        return kind == "pbkdf2_sha256" and hmac.compare_digest(base64.urlsafe_b64encode(actual).decode(), expected)
    except (ValueError, TypeError):
        return False


class AuthPayload(BaseModel):
    email: str
    password: str


class MovementClassificationPayload(BaseModel):
    account_code: str


class PucAccountPayload(BaseModel):
    code: str
    name: str
    category: str


class MovementThirdPartyPayload(BaseModel):
    name: str = ""
    identification: str = ""


class MovementStatusPayload(BaseModel):
    status: str


class BulkAccountChangePayload(BaseModel):
    source_account: str
    target_account: str
    target_name: str = ""
    target_category: str = ""
    third_party_name: str = ""
    third_party_id: str = ""
    mark_as_reconciled: bool = True


class BulkThirdPartyChangePayload(BaseModel):
    source_name: str = ""
    source_nit: str = ""
    target_name: str = ""
    target_nit: str
    apply_to_all: bool = False


@app.post("/auth/register")
def register(payload: AuthPayload):
    email = payload.email.strip().lower()
    if len(email) > 254 or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email):
        raise HTTPException(422, "Ingresa un correo válido")
    if len(payload.password) < 10 or len(payload.password) > 128:
        raise HTTPException(422, "La contraseña debe tener entre 10 y 128 caracteres")
    try:
        user_id, saved_email = database.create_user(email, _password_hash(payload.password))
    except psycopg2.errors.UniqueViolation:
        raise HTTPException(409, "Ya existe una cuenta con este correo") from None
    return {"token": _issue_session(user_id, saved_email), "user": {"id": user_id, "email": saved_email}}


@app.post("/auth/login")
def login(payload: AuthPayload):
    user = database.get_user_by_email(payload.email.strip().lower())
    if not user or not _password_valid(payload.password, user["password_hash"]):
        raise HTTPException(401, "Correo o contraseña incorrectos")
    return {"token": _issue_session(user["id"], user["email"]), "user": {"id": user["id"], "email": user["email"]}}


@app.post("/upload")
async def upload(request: Request, file: UploadFile = File(...), bank: str = Form(...)):
    if bank not in PARSERS:
        raise HTTPException(400, "Banco no válido")
    if not file.filename or not file.filename.lower().endswith(".pdf"):
        raise HTTPException(400, "Selecciona un archivo PDF")
    data = await file.read()
    if len(data) > 25 * 1024 * 1024:
        raise HTTPException(413, "El archivo supera 25 MB")
    try:
        doc = pymupdf.open(stream=data, filetype="pdf")
        if doc.is_encrypted:
            raise ValueError("PDF protegido con contraseña")
        tx, summary = PARSERS[bank](doc)
        header = metadata(doc, bank)
        presentation = statement_presentation(doc, bank, header, summary)
        text = "".join(page.get_text() for page in doc)
        if not tx and len(text.strip()) < 100:
            raise ValueError("No se encontró texto seleccionable. Este PDF requiere OCR.")

        opening = summary.get("saldo anterior")
        closing = summary.get("saldo actual")
        movement_net = round(sum(item.get("credit", 0) - item.get("debit", 0) for item in tx), 2)
        expected_net = round(closing - opening, 2) if opening is not None and closing is not None else None
        flow_difference = round(movement_net - expected_net, 2) if expected_net is not None else None
        page_count = sum(bool(page.get_text().strip()) for page in doc)
        required_header = {
            "bancolombia": ["customer", "account", "account_type", "period_start", "period_end", "branch"],
            "nequi": ["customer", "account", "account_type", "period_start", "period_end"],
            "bbva": ["customer", "account", "account_type", "period_start", "period_end", "branch"],
        }[bank]
        missing_header = [key for key in required_header if not header.get(key)]
        required_summary = ["saldo anterior", "total abonos", "total cargos", "saldo actual"]
        summary_complete = all(key in summary for key in required_summary)
        chronological = tx[::-1] if bank == "nequi" else tx
        sequence_match = bool(chronological and opening is not None)
        previous = opening
        for movement in chronological:
            current = movement.get("balance")
            if current is None or previous is None:
                sequence_match = False
                break
            expected_balance = round(previous + movement.get("credit", 0) - movement.get("debit", 0), 2)
            if abs(expected_balance - current) > 0.02:
                sequence_match = False
                break
            previous = current
        ending_balance = chronological[-1].get("balance") if chronological else None
        ending_match = ending_balance is not None and closing is not None and abs(ending_balance - closing) <= 0.02

        expected_count = None
        count_match = True
        if bank == "bbva":
            counts = [int(row["count"]) for row in presentation["summary_rows"] if row.get("count", "").isdigit()]
            expected_count = sum(counts) if counts else None
            count_match = expected_count is not None and expected_count == len(tx)
        totals_match = True
        if bank in {"bancolombia", "nequi"}:
            debit_total = round(sum(item.get("debit", 0) for item in tx), 2)
            credit_total = round(sum(item.get("credit", 0) for item in tx), 2)
            totals_match = (
                abs(debit_total - summary.get("total cargos", float("inf"))) <= 0.02
                and abs(credit_total - summary.get("total abonos", float("inf"))) <= 0.02
            )
        checks = {
            "all_pages_have_text": page_count == len(doc),
            "header_complete": not missing_header,
            "summary_complete": summary_complete,
            "movement_count_complete": count_match,
            "movement_sequence_matches_balances": sequence_match,
            "movement_totals_match_statement": totals_match,
            "ending_balance_matches_statement": ending_match,
            "net_change_matches_statement": flow_difference is not None and abs(flow_difference) <= 0.02,
        }
        complete = bool(tx) and all(checks.values())
        verification = {
            "status": "extraccion_completa" if complete else "revisar_extraccion",
            "complete": complete,
            "checks": checks,
            "movement_count": len(tx),
            "expected_movement_count": expected_count,
            "pages_with_text": page_count,
            "total_pages": len(doc),
            "summary_fields_found": len(summary),
            "summary_fields_expected": 4,
            "missing_header_fields": missing_header,
            "ending_balance_extracted": ending_balance,
            "ending_balance_statement": closing,
            "net_change_difference": flow_difference,
        }
        persistence = {"status": "not_saved", "reason": "No se pudo conectar con PostgreSQL."}
        try:
            saved = database.save_statement(
                owner_id=request.state.user_id,
                bank=bank,
                filename=file.filename,
                pdf_bytes=data,
                pages=len(doc),
                transactions=tx,
                summary=summary,
                header=header,
                presentation=presentation,
                verification=verification,
            )
            persistence = {
                "status": "saved",
                "detail": "Extracto guardado." if not saved["already_saved"] else "Este mismo PDF ya estaba guardado.",
                **saved,
            }
        except (psycopg2.Error, RuntimeError, OSError) as db_error:
            persistence = {"status": "not_saved", "reason": str(db_error).splitlines()[0][:240]}
        enriched_transactions = []
        for movement in tx:
            direction = "debito" if float(movement.get("debit") or 0) > 0 else "credito"
            suggestion = classify_transaction(movement.get("description", ""), direction)
            third_party = resolve_third_party(movement.get("description", ""), direction, suggestion.get("code"), bank)
            enriched_transactions.append({
                **movement,
                "puc_account": suggestion.get("code") or "",
                "puc_name": suggestion.get("name") or "",
                "category": suggestion.get("category") or "Por clasificar",
                "confidence": round(suggestion.get("confidence", 0) * 100, 2),
                "third_party_name": third_party["name"],
                "third_party_id": third_party["id"],
                "status": "clasificado" if suggestion.get("code") else "pendiente",
                "notes": suggestion.get("review_reason") or "",
            })
        return {
            "bank": bank,
            "filename": file.filename,
            "pages": len(doc),
            "transactions": enriched_transactions,
            "summary": summary,
            "header": header,
            "presentation": presentation,
            "count": len(tx),
            "coverage": {"text_pages": page_count, "total_pages": len(doc), "status": "text" if text.strip() else "none"},
            "verification": verification,
            "persistence": persistence,
        }
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(422, f"No se pudo procesar el PDF: {error}") from error


@app.get("/statements")
def statements(request: Request):
    try:
        return {"statements": database.list_statements(request.state.user_id)}
    except (psycopg2.Error, RuntimeError, OSError) as error:
        raise HTTPException(503, "No se pudo consultar PostgreSQL: " + str(error).splitlines()[0][:180]) from error


@app.get("/accounts")
def puc_accounts(request: Request):
    try:
        owner_id = request.state.user_id
        return {
            "accounts": database.list_puc_accounts(owner_id),
            "custom_accounts": database.list_custom_puc_accounts(owner_id),
        }
    except (psycopg2.Error, RuntimeError, OSError) as error:
        raise HTTPException(503, "No se pudieron consultar las cuentas PUC.") from error


@app.post("/accounts")
def add_puc_account(payload: PucAccountPayload, request: Request):
    try:
        account = database.save_custom_puc_account(
            request.state.user_id, payload.code, payload.name, payload.category
        )
        return {"account": {**account, "custom": True}}
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    except (psycopg2.Error, RuntimeError, OSError) as error:
        raise HTTPException(503, "No se pudo guardar la cuenta PUC.") from error


@app.delete("/accounts/{account_code}")
def remove_puc_account(account_code: str, request: Request):
    try:
        if not database.deactivate_custom_puc_account(request.state.user_id, account_code):
            raise HTTPException(404, "No se encontró una cuenta personalizada activa con ese código.")
        return {"status": "inactive", "account_code": account_code}
    except (psycopg2.Error, RuntimeError, OSError) as error:
        raise HTTPException(503, "No se pudo quitar la cuenta PUC.") from error


@app.get("/statements/{statement_id}")
def statement(statement_id: int, request: Request):
    try:
        item = database.get_statement(statement_id, request.state.user_id)
    except (psycopg2.Error, RuntimeError, OSError) as error:
        raise HTTPException(503, "No se pudo consultar PostgreSQL: " + str(error).splitlines()[0][:180]) from error
    if item is None:
        raise HTTPException(404, "Extracto no encontrado")
    return {
        "statement_id": item["id"],
        "bank": item["bank"],
        "filename": item["source_filename"],
        "pages": item["page_count"],
        "count": item["movement_count"],
        "transactions": item["transactions"],
        "summary": item["summary"],
        "header": item["header"],
        "presentation": item["presentation"],
        "verification": item["verification"],
        "persistence": {"status": "saved", "statement_id": item["id"]},
    }


@app.put("/statements/{statement_id}/movements/{movement_id}/classification")
def update_movement_classification(statement_id: int, movement_id: int, payload: MovementClassificationPayload, request: Request):
    try:
        database.update_movement_classification(
            request.state.user_id, statement_id, movement_id, account_code=payload.account_code
        )
        return {"status": "saved", "account_code": payload.account_code}
    except ValueError as error:
        raise HTTPException(404 if str(error) == "Movimiento no encontrado." else 422, str(error)) from error
    except (psycopg2.Error, RuntimeError, OSError) as error:
        raise HTTPException(503, "No se pudo actualizar la clasificación.") from error


@app.put("/statements/{statement_id}/movements/{movement_id}/third-party")
def update_movement_third_party(statement_id: int, movement_id: int, payload: MovementThirdPartyPayload, request: Request):
    try:
        database.update_movement_third_party(
            request.state.user_id, statement_id, movement_id, payload.name, payload.identification
        )
        return {"status": "saved"}
    except ValueError as error:
        raise HTTPException(404, str(error)) from error
    except (psycopg2.Error, RuntimeError, OSError) as error:
        raise HTTPException(503, "No se pudo actualizar el tercero.") from error


@app.post("/statements/{statement_id}/movements/{movement_id}/status")
def update_movement_status(statement_id: int, movement_id: int, payload: MovementStatusPayload, request: Request):
    try:
        database.set_movement_status(request.state.user_id, statement_id, movement_id, payload.status)
        return {"status": payload.status}
    except ValueError as error:
        raise HTTPException(422 if str(error) == "Estado de movimiento no válido." else 404, str(error)) from error
    except (psycopg2.Error, RuntimeError, OSError) as error:
        raise HTTPException(503, "No se pudo actualizar el estado del movimiento.") from error


@app.post("/statements/{statement_id}/reconcile-all")
def reconcile_all_statement_movements(statement_id: int, request: Request):
    try:
        result = database.reconcile_all_movements(request.state.user_id, statement_id)
    except (psycopg2.Error, RuntimeError, OSError) as error:
        raise HTTPException(503, "No se pudieron marcar los movimientos.") from error
    if result is None:
        raise HTTPException(404, "Extracto no encontrado")
    return result


@app.post("/statements/{statement_id}/bulk-account-change")
def bulk_account_change(statement_id: int, payload: BulkAccountChangePayload, request: Request):
    try:
        result = database.bulk_change_account(
            request.state.user_id,
            statement_id,
            source_account=payload.source_account,
            target_account=payload.target_account,
            target_name=payload.target_name,
            target_category=payload.target_category,
            third_party_name=payload.third_party_name,
            third_party_id=payload.third_party_id,
            mark_as_reconciled=payload.mark_as_reconciled,
        )
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    except (psycopg2.Error, RuntimeError, OSError) as error:
        raise HTTPException(503, "No se pudieron actualizar los movimientos.") from error
    if result is None:
        raise HTTPException(404, "Extracto no encontrado")
    return result


@app.post("/statements/{statement_id}/bulk-third-party-change")
def bulk_third_party_change(statement_id: int, payload: BulkThirdPartyChangePayload, request: Request):
    try:
        result = database.bulk_change_third_party(
            request.state.user_id,
            statement_id,
            source_name=payload.source_name,
            source_nit=payload.source_nit,
            target_name=payload.target_name,
            target_nit=payload.target_nit,
            apply_to_all=payload.apply_to_all,
        )
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    except (psycopg2.Error, RuntimeError, OSError) as error:
        raise HTTPException(503, "No se pudo actualizar el NIT del tercero.") from error
    if result is None:
        raise HTTPException(404, "Extracto no encontrado")
    return result


@app.get("/statements/{statement_id}/account-summary")
def account_summary(statement_id: int, request: Request):
    try:
        result = database.get_account_summary(request.state.user_id, statement_id)
    except (psycopg2.Error, RuntimeError, OSError) as error:
        raise HTTPException(503, "No se pudieron consultar las cuentas del extracto.") from error
    if result is None:
        raise HTTPException(404, "Extracto no encontrado")
    return result


@app.get("/third-parties/search")
def search_third_parties(request: Request, q: str = ""):
    try:
        results = database.search_third_parties(request.state.user_id, q.strip())
        return {"results": results}
    except (psycopg2.Error, RuntimeError, OSError) as error:
        raise HTTPException(503, "No se pudieron buscar terceros.") from error


@app.post("/statements/{statement_id}/reclassify")
def reclassify_statement(statement_id: int, request: Request):
    try:
        result = database.reclassify_statement(request.state.user_id, statement_id)
    except (psycopg2.Error, RuntimeError, OSError) as error:
        raise HTTPException(503, "No se pudieron volver a clasificar los movimientos.") from error
    if result is None:
        raise HTTPException(404, "Extracto no encontrado")
    return result


@app.get("/health")
def health():
    return {"status": "ok"}
