"""Bank movement classification rules mirrored from Cifra's bank workflow."""
from __future__ import annotations

import re
import unicodedata

PUC_ACCOUNTS = [
    {"code": "110505", "name": "Caja general", "category": "Efectivo"},
    {"code": "111005", "name": "Bancos - Cuenta corriente", "category": "Bancos"},
    {"code": "111010", "name": "Bancos - Cuenta de ahorros", "category": "Bancos"},
    {"code": "130505", "name": "Clientes - Cuentas por cobrar", "category": "Clientes"},
    {"code": "143501", "name": "Mercancías no fabricadas por la empresa", "category": "Inventarios"},
    {"code": "143505", "name": "Materia prima", "category": "Inventarios"},
    {"code": "220505", "name": "Proveedores nacionales", "category": "Proveedores"},
    {"code": "231005", "name": "Obligaciones financieras - Bancos nacionales", "category": "Obligaciones financieras"},
    {"code": "236540", "name": "Retención en la fuente por pagar", "category": "Retenciones"},
    {"code": "236805", "name": "ReteICA por pagar", "category": "Retenciones"},
    {"code": "240801", "name": "IVA descontable", "category": "Impuestos descontables"},
    {"code": "413505", "name": "Comercio al por mayor y al por menor", "category": "Ingresos"},
    {"code": "410505", "name": "Servicios - Ingresos", "category": "Ingresos"},
    {"code": "421005", "name": "Rendimientos financieros", "category": "Rendimientos"},
    {"code": "510506", "name": "Sueldos y salarios", "category": "Nómina"},
    {"code": "511005", "name": "Honorarios", "category": "Honorarios"},
    {"code": "511505", "name": "Impuestos", "category": "Impuestos"},
    {"code": "512010", "name": "Arrendamientos", "category": "Arrendamientos"},
    {"code": "513505", "name": "Servicios", "category": "Servicios"},
    {"code": "513510", "name": "Servicios públicos", "category": "Servicios públicos"},
    {"code": "519505", "name": "Gastos diversos", "category": "Gastos diversos"},
    {"code": "519535", "name": "Combustible", "category": "Combustible"},
    {"code": "519540", "name": "Transporte", "category": "Transporte"},
    {"code": "519565", "name": "Parqueadero", "category": "Parqueadero"},
    {"code": "519595", "name": "Compras", "category": "Compras"},
    {"code": "530505", "name": "Comisiones y gastos bancarios", "category": "Gastos bancarios"},
    {"code": "530515", "name": "Gravamen a los movimientos financieros (4x1000)", "category": "Gastos bancarios"},
]
PUC_BY_CODE = {account["code"]: account for account in PUC_ACCOUNTS}

BANK_NITS = {
    "bbva": "860003020", "bancolombia": "890903938", "davivienda": "860034313",
    "banco de bogota": "860002964", "banco popular": "860007738", "banco av villas": "860035827",
    "banco agrario": "800037800", "scotiabank colpatria": "860005216", "banco caja social": "860007335",
    "nequi": "901437179", "daviplata": "901180045", "lulo bank": "901480424",
}

BANK_RULES = [
    (("uber", "didi", "cabify", "indrive", "in driver", "taxi"), "519540"),
    (("terpel", "primax", "biomax", "esso", "gasolina", "combustible", "eds"), "519535"),
    (("parqueadero", "parking"), "519565"),
    (("4x1000", "4 x 1000", "gmf", "gravamen", "impuesto decreto", "decreto"), "530515"),
    (("comision", "cuota de manejo", "cuota manejo", "iva por comision", "costo transaccion"), "530505"),
    (("compra pos", "homecenter", "bold", "mcdonald", "supermercado", "mercado", "restaurante"), "519595"),
    (("pago pse", "cargo domi", "domiciliacion"), "519505"),
]

MERCHANTS = [
    (("uber", "uber rides", "uber eats"), "901174983", "Uber Portier Colombia S.A.S."),
    (("didi", "dlo*didi"), "901267499", "DiDi Mobility Colombia S.A.S."),
    (("cabify",), "900599026", "Maxi Mobility Colombia S.A.S."),
    (("indrive", "indriver"), "901512345", "InDrive Colombia S.A.S."),
    (("terpel",), "860005571", "Organización Terpel S.A."),
    (("primax", "esso", "mobil"), "860002554", "Primax Colombia S.A.S."),
    (("biomax", "brio"), "830137025", "Biomax Biocombustibles S.A."),
    (("texaco", "chevron"), "860002554", "Chevron Petroleum Company"),
    (("central parking", "parking plus"), "830026362", "Central Parking System Colombia S.A.S."),
    (("aparcar",), "830095819", "Red de Parqueaderos Aparcar S.A.S."),
    (("rappi",), "900843820", "Rappi S.A.S."),
    (("mcdonald", "arcos dorados"), "800250001", "Arcos Dorados Colombia S.A.S."),
    (("frisby",), "891409249", "Frisby S.A."),
    (("crepes",), "860002888", "Crepes & Waffles S.A."),
    (("bold",), "901297598", "Bold CF S.A.S."),
    (("wompi",), "901345999", "Wompi Colombia S.A.S."),
    (("payu", "payulatam"), "900474149", "PayU Colombia S.A.S."),
    (("mercadopago", "mercado pago", "mercadolibre", "mercado libre"), "830067306", "MercadoLibre Colombia LTDA"),
    (("ach colombia", "pse ach", "ach cenit"), "830037246", "ACH Colombia S.A."),
    (("claro", "comcel", "telmex"), "800153993", "Comunicación Celular S.A. - Comcel"),
    (("tigo", "colombia movil"), "830114921", "Colombia Móvil S.A. E.S.P."),
    (("movistar", "telefonica"), "830122366", "Colombia Telecomunicaciones S.A. BIC"),
    (("etb",), "899999115", "Empresa de Telecomunicaciones de Bogotá S.A. ESP"),
    (("wom", "partners telecom"), "901357630", "Partners Telecom Colombia S.A.S."),
    (("google",), "900407722", "Google Colombia S.A.S."),
    (("microsoft", "azure", "msft"), "800176889", "Microsoft Colombia S.A.S."),
    (("apple.com", "apple store", "itunes"), "901170725", "Apple Colombia S.A.S."),
    (("amazon web services", "aws cloud"), "901046777", "Amazon Web Services Colombia S.A.S."),
    (("homecenter", "sodimac", "constructor"), "800242106", "Sodimac Colombia S.A."),
    (("falabella",), "900017449", "Falabella de Colombia S.A."),
    (("exito", "carulla", "surtimax"), "890900608", "Almacenes Éxito S.A."),
    (("alkosto", "ktronix", "corbeta"), "890900943", "Colombiana de Comercio S.A. - Corbeta"),
    (("tiendas d1", "d1 sas", "koba colombia"), "900276962", "Koba Colombia S.A.S. - D1"),
    (("tiendas ara", "jeronimo martins"), "900454376", "Jerónimo Martins Colombia S.A.S."),
    (("olimpica",), "890107487", "Supertiendas y Droguerías Olímpica S.A."),
    (("panamericana",), "860017772", "Panamericana Librería y Papelería S.A."),
    (("epm", "empresas publicas de medellin"), "890904996", "Empresas Públicas de Medellín E.S.P."),
    (("enel", "codensa"), "860064117", "Enel Colombia S.A. ESP"),
    (("acueducto", "eaab"), "899999094", "Empresa de Acueducto y Alcantarillado de Bogotá ESP"),
    (("vanti", "gas natural", "gasoriente"), "800007813", "Vanti S.A. ESP"),
    (("celsia",), "890300623", "Celsia Colombia S.A. E.S.P."),
    (("dian", "muisca"), "800197268", "Dirección de Impuestos y Aduanas Nacionales - DIAN"),
    (("secretaria de hacienda", "sdh bogota"), "899999061", "Secretaría Distrital de Hacienda"),
]


def normalize(value: str) -> str:
    value = unicodedata.normalize("NFD", value or "")
    return "".join(char for char in value if unicodedata.category(char) != "Mn").lower()


def _match_debit_rule(text: str):
    for keywords, code in BANK_RULES:
        if any(keyword in text for keyword in keywords):
            account = PUC_BY_CODE[code]
            return {"code": code, "name": account["name"], "category": account["category"], "confidence": 0.9}
    return None


def classify_transaction(description: str, direction: str) -> dict:
    text = normalize(description)
    if direction == "credito":
        if re.search(r"rendimiento|intereses?", text):
            account = PUC_BY_CODE["421005"]
            return {"code": account["code"], "name": account["name"], "category": account["category"], "confidence": 0.85}
        if re.search(r"\b(reverso|anulacion|anu\.?|nota credito)\b", text):
            underlying = _match_debit_rule(re.sub(r"\b(reverso|anulacion|anu\.?|nota credito)\b", "", text))
            if underlying:
                return {**underlying, "confidence": 0.7, "review_reason": "Reverso: contrapartida del cargo original."}
        account = PUC_BY_CODE["130505"]
        return {"code": account["code"], "name": account["name"], "category": account["category"], "confidence": 0.6,
                "review_reason": "Contrapartida sugerida: Clientes. Confirma la cuenta de ingreso."}
    rule = _match_debit_rule(text)
    return rule or {"code": None, "name": None, "category": "Por clasificar", "confidence": 0,
                    "review_reason": "Movimiento pendiente de clasificar."}


def _clean_description(raw: str) -> str:
    text = (raw or "").strip()
    for pattern in (
        r"^compra\s+pos\s+(?:asc\s+|int\s+)?", r"^pago\s+(?:pse\s+|internet\s+|factura\s+|servicio\s+|nomina\s+)?",
        r"^transferencia\s+(?:a\s+|recibida\s+de\s+|enviada\s+a\s+)?", r"^transf\s+(?:a\s+|de\s+)?",
        r"^cargo\s+(?:domi\s+|pos\s+|automatico\s+)?", r"^abono\s+(?:domi\s+|por\s+)?",
        r"^retiro\s+(?:cajero\s+|oficina\s+)?", r"^consignacion\s+(?:nacional\s+|en\s+efectivo\s+)?",
        r"^pago\s+de\s+intereses\s*",
    ):
        text = re.sub(pattern, "", text, flags=re.I)
    text = re.sub(r"(?:\s*[-.:#*]\s*|\s+)\d{4,}\s*$", "", text).strip()
    return text or raw


def _extract_nit(description: str) -> str | None:
    for pattern in (
        r"\b(?:nit|n\.?i\.?t\.?|c\.?c\.?|cc|c[ée]dula)\s*[:\-.]?\s*(\d[\d.\-\s]{5,})",
        r"\bdomi\.?\s*[:\-]?\s*(\d[\d.\-\s]{5,})",
        r"(?:abono|abono\s+domi|cargo|cargo\s+domi)\s+[a-z.\s]{0,24}?(\d{8,12})\b",
    ):
        match = re.search(pattern, description, flags=re.I)
        if match:
            digits = re.sub(r"\D", "", match.group(1))
            if len(digits) >= 6:
                return digits
    return None


def resolve_third_party(description: str, direction: str, account_code: str | None, bank_name: str) -> dict:
    bank_key = normalize(bank_name).strip()
    bank_nit = next((nit for name, nit in BANK_NITS.items() if name in bank_key), "")
    if account_code in {"530505", "530515"} or (direction == "credito" and re.search(r"rendimiento|intereses?", description, re.I)):
        return {"name": bank_name, "id": bank_nit}
    clean = normalize(description)
    for keywords, nit, name in MERCHANTS:
        if any(normalize(keyword) in clean for keyword in keywords):
            return {"name": name, "id": nit}
    nit = _extract_nit(description)
    cleaned_name = _clean_description(description)[:160]
    if nit:
        return {"name": cleaned_name, "id": nit}
    if direction == "debito":
        return {"name": cleaned_name or "Proveedores Varios", "id": "222222222222"}
    return {"name": cleaned_name, "id": ""}
