"""CSV import validation for internal accounting movements."""
from __future__ import annotations

import csv
import io
import re
import unicodedata
from datetime import datetime
from decimal import Decimal, InvalidOperation


def _key(value: str) -> str:
    value = unicodedata.normalize("NFKD", value.strip().casefold())
    value = "".join(char for char in value if not unicodedata.combining(char))
    return re.sub(r"[^a-z0-9]", "", value)


def parse_amount(value: str | None) -> Decimal:
    if value is None or not str(value).strip():
        return Decimal("0.00")
    text = str(value).strip().replace("COP", "").replace("cop", "").replace("$", "").replace(" ", "")
    negative = text.startswith("(") and text.endswith(")")
    text = text.strip("()")
    if "," in text and "." in text:
        # The right-most separator is treated as the decimal separator.
        decimal_sep = "," if text.rfind(",") > text.rfind(".") else "."
        thousands_sep = "." if decimal_sep == "," else ","
        text = text.replace(thousands_sep, "").replace(decimal_sep, ".")
    elif "," in text:
        last = text.rsplit(",", 1)[1]
        text = text.replace(",", "." if len(last) in (1, 2) else "")
    try:
        value_decimal = Decimal(text)
    except InvalidOperation as exc:
        raise ValueError(f"Importe no válido: {value}") from exc
    if negative:
        value_decimal = -abs(value_decimal)
    return value_decimal.quantize(Decimal("0.01"))


def _date(value: str, year_hint: int | None = None):
    text = (value or "").strip()
    for fmt in ("%Y-%m-%d", "%Y/%m/%d", "%d/%m/%Y", "%d-%m-%Y", "%d.%m.%Y"):
        try:
            return datetime.strptime(text, fmt).date()
        except ValueError:
            pass
    if year_hint is not None:
        for fmt in ("%d/%m", "%d-%m", "%d.%m"):
            try:
                parsed = datetime.strptime(text, fmt)
                return parsed.replace(year=year_hint).date()
            except ValueError:
                pass
    raise ValueError(f"Fecha no válida: {value}")


def parse_ledger_csv(data: bytes, year_hint: int | None = None):
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = data.decode("cp1252")
    sample = text[:4096]
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=",;\t|")
    except csv.Error:
        dialect = csv.excel
    reader = csv.DictReader(io.StringIO(text), dialect=dialect)
    if not reader.fieldnames:
        raise ValueError("El CSV debe incluir encabezados de columnas")
    names = {_key(name): name for name in reader.fieldnames if name}

    def find(*aliases):
        return next((names[_key(alias)] for alias in aliases if _key(alias) in names), None)

    date_col = find("fecha", "fecha movimiento", "fecha operacion", "date")
    description_col = find("descripcion", "concepto", "detalle", "description", "beneficiario")
    reference_col = find("referencia", "documento", "dcto", "comprobante", "reference", "id transaccion")
    amount_col = find("monto", "valor", "importe", "amount", "neto")
    debit_col = find("debito", "debitos", "cargo", "cargos", "retiro", "egreso")
    credit_col = find("credito", "creditos", "abono", "abonos", "ingreso")
    type_col = find("tipo", "naturaleza", "movimiento")
    if not date_col or not description_col or not (amount_col or debit_col or credit_col):
        raise ValueError("El CSV necesita Fecha, Descripción/Concepto y Valor/Importe o columnas Débito/Crédito")

    rows = []
    for line, raw in enumerate(reader, start=2):
        if not any(str(value or "").strip() for value in raw.values()):
            continue
        try:
            entry_date = _date(raw.get(date_col, ""), year_hint)
            description = str(raw.get(description_col, "")).strip()
            if not description:
                raise ValueError("descripción vacía")
            if debit_col or credit_col:
                debit = abs(parse_amount(raw.get(debit_col))) if debit_col else Decimal("0")
                credit = abs(parse_amount(raw.get(credit_col))) if credit_col else Decimal("0")
                signed = credit - debit
            else:
                signed = parse_amount(raw.get(amount_col))
                kind = str(raw.get(type_col, "")).casefold() if type_col else ""
                if any(word in kind for word in ("debito", "cargo", "retiro", "egreso")):
                    signed = -abs(signed)
                elif any(word in kind for word in ("credito", "abono", "ingreso")):
                    signed = abs(signed)
            reference = str(raw.get(reference_col, "")).strip() if reference_col else ""
            rows.append({
                "entry_date": entry_date,
                "description": description,
                "reference": reference or None,
                "signed_amount": signed,
                "raw_data": {str(k): str(v or "") for k, v in raw.items()},
            })
        except ValueError as exc:
            raise ValueError(f"Fila {line}: {exc}") from exc
    if not rows:
        raise ValueError("El CSV no contiene movimientos")
    return rows
