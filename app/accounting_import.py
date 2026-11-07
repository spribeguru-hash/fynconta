"""Safe, validated reader for Aliaddo account-catalog XLSX exports."""
from __future__ import annotations

import io
import re
import unicodedata
import zipfile

from openpyxl import load_workbook


def _norm(value) -> str:
    text = unicodedata.normalize("NFKD", str(value or "").strip().casefold())
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    return re.sub(r"[^a-z0-9]", "", text)


def _text(value) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value).strip()


def _marked(value) -> bool:
    return _norm(value) in {"x", "si", "true", "1", "yes"}


def parse_chart_xlsx(data: bytes) -> list[dict]:
    if not data:
        raise ValueError("El archivo Excel está vacío")
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            entries = archive.infolist()
            if sum(item.file_size for item in entries) > 50 * 1024 * 1024:
                raise ValueError("El Excel excede el tamaño expandido permitido")
            if any(item.file_size > 1024 * 1024 and item.file_size / max(item.compress_size, 1) > 200 for item in entries):
                raise ValueError("El Excel tiene una compresión anormal y no se puede procesar")
    except zipfile.BadZipFile as exc:
        raise ValueError("El archivo no es un Excel XLSX válido") from exc

    try:
        workbook = load_workbook(io.BytesIO(data), read_only=True, data_only=True, keep_links=False)
    except Exception as exc:
        raise ValueError("No se pudo abrir el libro Excel") from exc

    aliases = {
        "category_code": {"codigocategoria", "codigodecategoria", "categoria"},
        "code": {"cuenta", "codigo", "codigocuenta", "numerocuenta"},
        "name": {"nombre", "nombrecuenta", "descripcion"},
        "nature": {"naturaleza"},
        "treasury": {"tesoreria"},
        "tax_flag": {"esparaimpuesto", "paraimpuesto", "impuesto"},
        "retention_certificate": {"paracertificadoretencion", "certificadoretencion", "retencion"},
    }
    rows: list[dict] = []
    found_header = False
    seen: set[str] = set()
    try:
        for sheet in workbook.worksheets:
            header_row = None
            columns: dict[str, int] = {}
            for row_index, values in enumerate(sheet.iter_rows(min_row=1, max_row=15, values_only=True), 1):
                candidate = {_norm(value): index for index, value in enumerate(values) if value is not None}
                resolved = {}
                for field, choices in aliases.items():
                    match = next((candidate[key] for key in choices if key in candidate), None)
                    if match is not None:
                        resolved[field] = match
                if {"code", "name"}.issubset(resolved):
                    header_row, columns = row_index, resolved
                    break
            if header_row is None:
                continue
            found_header = True
            for row_index, values in enumerate(sheet.iter_rows(min_row=header_row + 1, values_only=True), header_row + 1):
                def get(field):
                    index = columns.get(field)
                    return values[index] if index is not None and index < len(values) else None

                code = _text(get("code"))
                if not code:
                    continue
                if len(code) > 32 or not re.fullmatch(r"[A-Za-z0-9._-]+", code):
                    raise ValueError(f"Código de cuenta inválido en {sheet.title}, fila {row_index}")
                if code in seen:
                    raise ValueError(f"Código duplicado {code} en el catálogo")
                seen.add(code)
                name = _text(get("name"))
                if not name:
                    raise ValueError(f"La cuenta {code} no tiene nombre")
                nature = _text(get("nature")).upper() or None
                if nature in {"DEBITO", "DÉBITO", "DEBIT"}:
                    nature = "DB"
                elif nature in {"CREDITO", "CRÉDITO", "CREDIT"}:
                    nature = "CR"
                if nature not in {None, "DB", "CR"}:
                    raise ValueError(f"Naturaleza inválida para cuenta {code}: {nature}")
                treasury = _text(get("treasury")).upper() or None
                if treasury not in {None, "C", "P"}:
                    treasury = None
                rows.append({
                    "category_code": _text(get("category_code")) or None,
                    "code": code,
                    "name": name,
                    "nature": nature,
                    "treasury": treasury,
                    "tax_flag": _marked(get("tax_flag")),
                    "retention_certificate": _text(get("retention_certificate")) or None,
                })
                if len(rows) > 50_000:
                    raise ValueError("El catálogo excede el límite de 50.000 cuentas")
            if rows:
                break
    finally:
        workbook.close()
    if not found_header:
        raise ValueError("No encontré los encabezados Cuenta y Nombre en las primeras 15 filas")
    if not rows:
        raise ValueError("No encontré cuentas para importar")
    return rows
