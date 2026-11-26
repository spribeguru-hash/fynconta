"use client";

import ExcelJS from "exceljs";
import { FormEvent, useEffect, useMemo, useState } from "react";
import { AlertTriangle, ArrowDownToLine, ArrowRightLeft, Check, CheckCircle2, ChevronDown, CircleAlert, FileSpreadsheet, Filter, LoaderCircle, Plus, RotateCcw, Search, Settings, Sparkles, Trash2, UserCheck, Users } from "lucide-react";
import { apiError, refreshSavedStatement } from "@/lib/statement-workflow-api";
import { PUC_ACCOUNTS } from "@/lib/statement-types-data";
import type { ExtractResult, Movement } from "@/lib/statement-types";

type Props = { result: ExtractResult; onRefresh: (result: ExtractResult) => void };
type Target = "aliaddo" | "siigo" | "worldoffice" | "helisa" | "universal";
type PucAccount = { code: string; name: string; category: string; active: boolean; custom: boolean };
type StatementThirdParty = { name: string; nit: string; count: number };
const thirdPartyKey = (party: { name: string; nit: string }) => JSON.stringify([party.name, party.nit]);

const software: Array<{ id: Target; name: string; description: string }> = [
  { id: "aliaddo", name: "ALIADDO", description: "Plantilla de asientos CI / CE" },
  { id: "siigo", name: "Siigo Nube", description: "Comprobantes contables" },
  { id: "worldoffice", name: "World Office", description: "Movimientos y terceros" },
  { id: "helisa", name: "Helisa", description: "Asientos contables" },
  { id: "universal", name: "Excel universal", description: "Libro diario con partida doble" },
];
const bankAccountOptions = [
  ["111005", "111005 · Bancos - Cuenta corriente general"],
  ["111010", "111010 · Bancos - Cuenta de ahorros general"],
  ["11100102", "11100102 · BBVA Cuenta Corriente"],
  ["11100501", "11100501 · Bancolombia Corriente"],
  ["11101001", "11101001 · Bancolombia Ahorros"],
  ["11100502", "11100502 · Banco Davivienda"],
  ["11100503", "11100503 · Banco de Bogotá"],
];
const bankNits: Record<string, string> = { bbva: "860003020", bancolombia: "890903938", nequi: "901437179" };
const bankNames: Record<string, string> = { bbva: "BBVA", bancolombia: "Bancolombia", nequi: "Nequi" };
const cents = (value: string | number | null | undefined) => Math.round((Number(value) || 0) * 100);
const money = (value: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
const formatDate = (value: string | null | undefined, periodStart?: string, periodEnd?: string) => {
  const raw = (value ?? "").trim();
  const iso = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) return `${iso[3].padStart(2, "0")}/${iso[2].padStart(2, "0")}/${iso[1]}`;

  const local = raw.match(/^(\d{1,2})[/.\-](\d{1,2})(?:[/.\-](\d{2,4}))?$/);
  if (!local) return "";
  const day = Number(local[1]);
  const month = Number(local[2]);
  let year = local[3] ? Number(local[3]) : Number((periodStart ?? periodEnd ?? "").match(/(?:^|\D)(\d{4})(?:\D|$)/)?.[1]);
  if (year > 0 && year < 100) year += year < 50 ? 2000 : 1900;
  const startYear = Number((periodStart ?? "").match(/(?:^|\D)(\d{4})(?:\D|$)/)?.[1]);
  const endYear = Number((periodEnd ?? "").match(/(?:^|\D)(\d{4})(?:\D|$)/)?.[1]);
  const startText = periodStart ?? "";
  const startMonth = Number(startText.match(/^\d{4}[-/](\d{1,2})[-/]/)?.[1] ?? startText.match(/^\d{1,2}[-/](\d{1,2})[-/]\d{4}$/)?.[1]);
  if (!local[3] && startYear && endYear > startYear && month < startMonth) year = endYear;
  if (!year || month < 1 || month > 12 || day < 1 || day > new Date(year, month, 0).getDate()) return "";
  return `${String(day).padStart(2, "0")}/${String(month).padStart(2, "0")}/${year}`;
};

export const formatIsoDate = (value: string | null | undefined, periodStart?: string, periodEnd?: string) => {
  const raw = (value ?? "").trim();
  const iso = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (iso) return `${iso[1]}-${iso[2].padStart(2, "0")}-${iso[3].padStart(2, "0")}`;

  const local = raw.match(/^(\d{1,2})[/.\-](\d{1,2})(?:[/.\-](\d{2,4}))?$/);
  if (!local) return "";
  const day = Number(local[1]);
  const month = Number(local[2]);
  let year = local[3] ? Number(local[3]) : Number((periodStart ?? periodEnd ?? "").match(/(?:^|\D)(\d{4})(?:\D|$)/)?.[1]);
  if (year > 0 && year < 100) year += year < 50 ? 2000 : 1900;
  const startYear = Number((periodStart ?? "").match(/(?:^|\D)(\d{4})(?:\D|$)/)?.[1]);
  const endYear = Number((periodEnd ?? "").match(/(?:^|\D)(\d{4})(?:\D|$)/)?.[1]);
  const startText = periodStart ?? "";
  const startMonth = Number(startText.match(/^\d{4}[-/](\d{1,2})[-/]/)?.[1] ?? startText.match(/^\d{1,2}[-/](\d{1,2})[-/]\d{4}$/)?.[1]);
  if (!local[3] && startYear && endYear > startYear && month < startMonth) year = endYear;
  if (!year || month < 1 || month > 12 || day < 1 || day > new Date(year, month, 0).getDate()) return "";
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
};

export const cleanNit = (val: string | null | undefined, stripDv = true) => {
  if (!val) return "";
  const trimmed = val.trim();
  if (stripDv && trimmed.includes("-")) {
    const parts = trimmed.split("-");
    return parts[0].replace(/[^\d]/g, "");
  }
  return trimmed.replace(/[^\d]/g, "");
};

export const isAuxiliaryAccount = (code: string | null | undefined) => {
  if (!code) return false;
  return code.replace(/\D/g, "").length >= 6;
};

export type AliaddoConfig = {
  egresoCode: string;
  ingresoCode: string;
  costCenter: string;
  stripDv: boolean;
};

type Reconciliation = { expected: number; closing: number; difference: number; status: "cuadra" | "diferencia" | "incompleto"; movementDifference: number };
function computeReconciliation(result: ExtractResult): Reconciliation {
  const summary = result.summary;
  const opening = cents(summary["saldo anterior"]);
  let credits = cents(summary["total abonos"]);
  const interest = cents(summary["intereses recibidos"]);
  let debits = cents(summary["total cargos"]);
  const iva = cents(summary.iva);
  const gmf = cents(summary.gmf);
  const withholding = cents(summary.retenciones);
  const closing = cents(summary["saldo actual"]);
  const movementCredits = result.transactions.reduce((sum, row) => sum + cents(row.credit), 0);
  const movementDebits = result.transactions.reduce((sum, row) => sum + cents(row.debit), 0);
  if (credits === 0 && movementCredits > 0) credits = movementCredits;
  if (debits === 0 && movementDebits > 0) debits = movementDebits;
  let expected = opening + credits + interest - debits - iva - gmf - withholding;
  let difference = expected - closing;
  if (difference !== 0 && (iva > 0 || gmf > 0 || withholding > 0)) {
    const alternate = opening + credits + interest - debits;
    if (Math.abs(alternate - closing) < Math.abs(difference)) {
      expected = alternate;
      difference = alternate - closing;
    }
  }
  const hasData = opening !== 0 || closing !== 0;
  return {
    expected,
    closing,
    difference,
    status: hasData ? difference === 0 ? "cuadra" : "diferencia" : "incompleto",
    movementDifference: movementCredits - movementDebits - (closing - opening),
  };
}

type Line = { code: string; name: string; nit: string; thirdParty: string; description: string; debit: number; credit: number };
type Voucher = { number: number; type: "CI" | "CE"; date: string; description: string; lines: Line[] };
function buildVouchers(rows: Movement[], result: ExtractResult, bankCode: string, accounts: PucAccount[]) {
  const sorted = [...rows].sort((a, b) => (a.date || "").localeCompare(b.date || "") || (a.document || "").localeCompare(b.document || "") || (a.id ?? 0) - (b.id ?? 0));
  const vouchers: Voucher[] = [];
  const excluded: Array<{ description: string; reason: string }> = [];
  let number = 0;
  const bankName = bankNames[result.bank] ?? result.bank;
  const account = accounts.find((item) => item.code === bankCode);
  const bankAccountName = account?.name ?? `Banco ${bankName}`;
  for (const row of sorted) {
    const debit = cents(row.debit);
    const credit = cents(row.credit);
    const amount = debit || credit;
    if (amount <= 0) { excluded.push({ description: row.description, reason: "Sin importe." }); continue; }
    const code = (row.puc_account ?? "").trim();
    if (!code) { excluded.push({ description: row.description, reason: "Sin cuenta contable asignada." }); continue; }
    const counterpart = accounts.find((item) => item.code === code);
    const counterpartName = row.puc_name || counterpart?.name || `Cuenta ${code}`;
    number += 1;
    const description = (row.description || "Movimiento bancario").slice(0, 160);
    const bankLine = { code: bankCode, name: bankAccountName, nit: bankNits[result.bank] ?? "", thirdParty: bankName, description };
    const counterpartLine = { code, name: counterpartName, nit: row.third_party_id || "", thirdParty: row.third_party_name || "", description };
    vouchers.push({
      number, type: debit > 0 ? "CE" : "CI", date: row.date, description,
      lines: debit > 0
        ? [{ ...counterpartLine, debit, credit: 0 }, { ...bankLine, debit: 0, credit: debit }]
        : [{ ...bankLine, debit: credit, credit: 0 }, { ...counterpartLine, debit: 0, credit }],
    });
  }
  return { vouchers, excluded };
}

function downloadBlob(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 500);
}

function exportRawCsv(result: ExtractResult) {
  const headers = ["Fecha", "Descripción", "Sucursal", "Documento", "Débito", "Crédito", "Saldo", "Cuenta PUC", "Tercero", "Estado"];
  const rows = result.transactions.map((row) => [row.date, row.description, row.branch ?? "", row.document ?? "", row.debit ? -Math.abs(row.debit) : 0, row.credit ? Math.abs(row.credit) : 0, row.balance ?? "", row.puc_account ?? "", row.third_party_name ?? "", row.status ?? ""]);
  const csv = [headers, ...rows].map((row) => row.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(",")).join("\r\n");
  downloadBlob("fynconta-movimientos.csv", new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" }));
}

async function exportRawXlsx(result: ExtractResult) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "FynConta";
  const sheet = wb.addWorksheet("Movimientos", { views: [{ state: "frozen", ySplit: 1 }] });
  sheet.addRow(["Fecha", "Descripción", "Sucursal", "Documento", "Débito", "Crédito", "Saldo", "Cuenta PUC", "Nombre cuenta", "Tercero", "NIT / Identificación", "Categoría", "Estado"]);
  [14, 48, 22, 18, 16, 16, 16, 16, 34, 32, 20, 24, 16].forEach((width, index) => { sheet.getColumn(index + 1).width = width; });
  for (const row of result.transactions) sheet.addRow([row.date, row.description, row.branch ?? "", row.document ?? "", row.debit ? -Math.abs(row.debit) : 0, row.credit ? Math.abs(row.credit) : 0, row.balance ?? "", row.puc_account ?? "", row.puc_name ?? "", row.third_party_name ?? "", row.third_party_id ?? "", row.category ?? "", row.status ?? ""]);
  setHeader(sheet, "FF176B50");
  sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  for (let row = 2; row <= sheet.rowCount; row++) for (const column of [5, 6, 7]) sheet.getCell(row, column).numFmt = '"$" #,##0.00;[Red]-"$" #,##0.00;–';
  const buffer = await wb.xlsx.writeBuffer();
  downloadBlob("fynconta-movimientos.xlsx", new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
}

function setHeader(sheet: ExcelJS.Worksheet, color = "FFDCFCE7") {
  const row = sheet.getRow(1);
  row.font = { bold: true, color: { argb: "FF17251F" } };
  row.eachCell((cell) => { cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: color } }; });
  row.height = 22;
}

async function createWorkbook(result: ExtractResult, vouchers: Voucher[], target: Target, aliaddoConfig?: AliaddoConfig) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "FynConta";
  const sheet = wb.addWorksheet(target === "siigo" ? "Comprobantes" : target === "worldoffice" ? "Movimientos" : target === "universal" ? "Libro Diario" : "Asientos", { views: [{ state: "frozen", ySplit: 1 }] });
  const voucherDate = (value: string) => formatDate(value, result.header.period_start, result.header.period_end);
  if (target === "siigo") {
    sheet.addRow(["Código comprobante", "Consecutivo", "Fecha elaboración", "Sigla moneda", "Tasa de cambio", "Código cuenta contable", "Identificación tercero", "Sucursal", "Descripción", "Débito", "Crédito"]);
    [18, 14, 16, 12, 14, 20, 22, 10, 36, 16, 16].forEach((width, index) => { sheet.getColumn(index + 1).width = width; });
    for (const voucher of vouchers) for (const line of voucher.lines) sheet.addRow([voucher.type === "CI" ? "RC" : "CE", voucher.number, voucherDate(voucher.date), "COP", 1, line.code, line.nit || "222222222222", "0", line.description.slice(0, 100), line.debit ? line.debit / 100 : 0, line.credit ? line.credit / 100 : 0]);
  } else if (target === "worldoffice") {
    sheet.addRow(["Documento", "Consecutivo", "Fecha", "Código Cuenta", "Identificación Tercero", "Nombre Tercero", "Centro Costos", "Débito", "Crédito", "Concepto"]);
    [14, 14, 14, 18, 20, 30, 16, 16, 16, 40].forEach((width, index) => { sheet.getColumn(index + 1).width = width; });
    for (const voucher of vouchers) for (const line of voucher.lines) sheet.addRow([voucher.type, voucher.number, voucherDate(voucher.date), line.code, line.nit, line.thirdParty, "Oficina Principal", line.debit ? line.debit / 100 : "", line.credit ? line.credit / 100 : "", line.description]);
  } else if (target === "helisa") {
    sheet.addRow(["Documento", "Número", "Fecha", "Cuenta Contable", "NIT / Cédula", "Nombre Contacto", "Débito", "Crédito", "Detalle"]);
    [14, 12, 14, 18, 20, 28, 16, 16, 42].forEach((width, index) => { sheet.getColumn(index + 1).width = width; });
    for (const voucher of vouchers) for (const line of voucher.lines) sheet.addRow([voucher.type, voucher.number, voucherDate(voucher.date), line.code, line.nit, line.thirdParty, line.debit ? line.debit / 100 : 0, line.credit ? line.credit / 100 : 0, line.description]);
  } else if (target === "universal") {
    sheet.addRow(["Consecutivo", "Tipo Comprobante", "Fecha", "Código PUC", "Nombre Cuenta PUC", "NIT Tercero", "Razón Social Tercero", "Débito (COP)", "Crédito (COP)", "Concepto / Descripción", "Centro de Costo"]);
    [14, 18, 14, 16, 28, 20, 30, 18, 18, 38, 18].forEach((width, index) => { sheet.getColumn(index + 1).width = width; });
    for (const voucher of vouchers) for (const line of voucher.lines) sheet.addRow([voucher.number, voucher.type === "CI" ? "Comprobante de Ingreso (CI)" : "Comprobante de Egreso (CE)", voucherDate(voucher.date), line.code, line.name, line.nit, line.thirdParty, line.debit ? line.debit / 100 : 0, line.credit ? line.credit / 100 : 0, line.description, "Oficina Principal"]);
  } else {
    // Plantilla ALIADDO: Estricta en partida doble, fechas YYYY-MM-DD y valores limpios
    const egreso = aliaddoConfig?.egresoCode?.trim() || "CE";
    const ingreso = aliaddoConfig?.ingresoCode?.trim() || "CI";
    const costCenter = aliaddoConfig?.costCenter?.trim() || "Oficina Principal";
    const stripDv = aliaddoConfig?.stripDv !== false;

    sheet.addRow(["Tipo documento", "Consecutivo", "Fecha", "Fecha vencimiento", "Codigo cuenta", "Identificación del contacto", "Centro costo", "Debito", "Credito", "Base", "Descripcion", "Descripcion movimiento"]);
    [14, 12, 14, 16, 16, 22, 20, 16, 16, 12, 32, 36].forEach((width, index) => { sheet.getColumn(index + 1).width = width; });
    for (const voucher of vouchers) {
      const docType = voucher.type === "CE" ? egreso : ingreso;
      const isoDate = formatIsoDate(voucher.date, result.header.period_start, result.header.period_end);
      for (const line of voucher.lines) {
        const contactNit = cleanNit(line.nit, stripDv);
        const debitVal = line.debit > 0 ? Number((line.debit / 100).toFixed(2)) : "";
        const creditVal = line.credit > 0 ? Number((line.credit / 100).toFixed(2)) : "";
        sheet.addRow([
          docType,
          voucher.number,
          isoDate,
          isoDate,
          line.code,
          contactNit,
          costCenter,
          debitVal,
          creditVal,
          "",
          line.description,
          voucher.description,
        ]);
      }
    }
  }
  setHeader(sheet, target === "siigo" ? "FFE0F2FE" : target === "worldoffice" ? "FFF3E8FF" : target === "helisa" ? "FFFEF3C7" : "FFDCFCE7");
  if (target === "aliaddo") {
    // Formato numérico limpio para Aliaddo sin símbolos de moneda
    for (let row = 2; row <= sheet.rowCount; row++) {
      sheet.getCell(row, 8).numFmt = "0.00;[Red]-0.00;–";
      sheet.getCell(row, 9).numFmt = "0.00;[Red]-0.00;–";
    }
  } else {
    const moneyColumns = target === "siigo" ? [10, 11] : target === "worldoffice" ? [8, 9] : target === "helisa" ? [7, 8] : target === "universal" ? [8, 9] : [8, 9];
    for (let row = 2; row <= sheet.rowCount; row++) for (const column of moneyColumns) sheet.getCell(row, column).numFmt = "#,##0.00;[Red]-#,##0.00;–";
  }

  const summary = wb.addWorksheet(target === "aliaddo" ? "Resumen" : "Resumen Extracto");
  summary.getColumn(1).width = 55;
  summary.getColumn(2).width = 24;
  summary.addRow(["Resumen bancario y verificación", ""]).font = { bold: true, size: 13 };
  const summaryRows: Array<[string, string | number, boolean?]> = [
    ["Banco", bankNames[result.bank] ?? result.bank],
    ["Número de cuenta", result.header.account ?? "—"],
    ["Titular", result.header.customer ?? "—"],
    ["Periodo", `${result.header.period_start ?? "—"} al ${result.header.period_end ?? "—"}`],
    ["Saldo anterior", result.summary["saldo anterior"] ?? 0, true],
    ["Total abonos", result.summary["total abonos"] ?? 0, true],
    ["Intereses recibidos", result.summary["intereses recibidos"] ?? 0, true],
    ["Total cargos", result.summary["total cargos"] ?? 0, true],
    ["IVA", result.summary.iva ?? 0, true],
    ["GMF / 4x1000", result.summary.gmf ?? 0, true],
    ["Retenciones", result.summary.retenciones ?? 0, true],
    ["Saldo final", result.summary["saldo actual"] ?? 0, true],
  ];
  for (const [label, value, isMoney] of summaryRows) {
    const row = summary.addRow([label, value]);
    if (isMoney) row.getCell(2).numFmt = "#,##0.00";
  }
  const reconciliation = computeReconciliation(result);
  summary.addRow([]);
  const calculated = summary.addRow(["Saldo calculado según resumen", reconciliation.expected / 100]);
  calculated.getCell(2).numFmt = "#,##0.00";
  const diff = summary.addRow(["Diferencia frente al saldo final", reconciliation.difference / 100]);
  diff.getCell(2).numFmt = "#,##0.00";
  diff.getCell(2).font = { bold: true, color: { argb: reconciliation.difference === 0 ? "FF168457" : "FFB54137" } };
  summary.addRow(["Movimientos del archivo", result.transactions.length]);
  summary.addRow(["Comprobantes exportados", vouchers.length]);
  summary.addRow(["Movimientos excluidos", Math.max(0, result.transactions.length - vouchers.length)]);
  const buffer = await wb.xlsx.writeBuffer();
  return new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

export type AliaddoIssue = { type: "error" | "warning" | "success"; title: string; message: string };

function validateAliaddoExport(
  vouchers: Voucher[],
  result: ExtractResult,
  bankCode: string
): { isReady: boolean; hasErrors: boolean; issues: AliaddoIssue[] } {
  const issues: AliaddoIssue[] = [];
  let hasErrors = false;

  // 1. Regla de Oro: Partida Doble
  let unbalancedCount = 0;
  for (const v of vouchers) {
    const totalDebit = v.lines.reduce((s, l) => s + l.debit, 0);
    const totalCredit = v.lines.reduce((s, l) => s + l.credit, 0);
    if (totalDebit !== totalCredit) {
      unbalancedCount++;
    }
  }
  if (unbalancedCount > 0) {
    hasErrors = true;
    issues.push({
      type: "error",
      title: "Partida Doble Desbalanceada",
      message: `Hay ${unbalancedCount} comprobante(s) con diferencia entre Débitos y Créditos. Aliaddo rechaza el bloque completo si no cuadra al centavo exacto.`,
    });
  } else {
    issues.push({
      type: "success",
      title: "Partida Doble",
      message: "Débitos y Créditos balanceados al centavo en el 100% de los comprobantes.",
    });
  }

  // 2. Cuentas Contables (PUC): Solo auxiliares de último nivel (>= 6 dígitos)
  const nonAuxiliaryCodes = new Set<string>();
  if (!isAuxiliaryAccount(bankCode)) {
    nonAuxiliaryCodes.add(bankCode);
  }
  for (const v of vouchers) {
    for (const l of v.lines) {
      if (!isAuxiliaryAccount(l.code)) {
        nonAuxiliaryCodes.add(l.code);
      }
    }
  }
  if (nonAuxiliaryCodes.size > 0) {
    hasErrors = true;
    issues.push({
      type: "error",
      title: "Cuentas no auxiliares",
      message: `Cuentas detectadas con menos de 6 dígitos: [${Array.from(nonAuxiliaryCodes).join(", ")}]. Aliaddo rechaza cuentas de grupo o mayor; solo permite cuentas de movimiento de último nivel.`,
    });
  } else {
    issues.push({
      type: "success",
      title: "Cuentas Auxiliares (PUC)",
      message: "Todas las cuentas contables asignadas tienen 6 o más dígitos.",
    });
  }

  // 3. Terceros (NIT / Cédula)
  let missingNitLines = 0;
  for (const v of vouchers) {
    for (const l of v.lines) {
      if (!cleanNit(l.nit)) {
        missingNitLines++;
      }
    }
  }
  if (missingNitLines > 0) {
    issues.push({
      type: "warning",
      title: "Identificación de Terceros pendiente",
      message: `Hay ${missingNitLines} línea(s) sin NIT o cédula asignada. El número de identificación debe existir previamente creado en el maestro de terceros de Aliaddo para que no falle la importación.`,
    });
  } else {
    issues.push({
      type: "success",
      title: "Terceros con NIT / Cédula",
      message: "Todas las líneas de banco y contrapartida cuentan con identificación asignada.",
    });
  }

  // 4. Fechas YYYY-MM-DD
  let invalidDateCount = 0;
  for (const v of vouchers) {
    const d = formatIsoDate(v.date, result.header.period_start, result.header.period_end);
    if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) {
      invalidDateCount++;
    }
  }
  if (invalidDateCount > 0) {
    hasErrors = true;
    issues.push({
      type: "error",
      title: "Formato de fechas",
      message: `Hay ${invalidDateCount} comprobante(s) con fechas inválidas. Aliaddo exige estrictamente formato YYYY-MM-DD.`,
    });
  } else {
    issues.push({
      type: "success",
      title: "Formato de fechas",
      message: "Todas las fechas estructuradas estrictamente en formato YYYY-MM-DD.",
    });
  }

  return { isReady: !hasErrors, hasErrors, issues };
}

export function StatementWorkflow({ result, onRefresh }: Props) {
  const reconciliation = useMemo(() => computeReconciliation(result), [result]);
  const [target, setTarget] = useState<Target>("aliaddo");
  const [bankCode, setBankCode] = useState(result.bank === "bbva" ? "11100102" : "111005");
  const [customBankCode, setCustomBankCode] = useState("");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [accounts, setAccounts] = useState<PucAccount[]>(PUC_ACCOUNTS.map((account) => ({ ...account, active: true, custom: false })));
  const [customAccounts, setCustomAccounts] = useState<PucAccount[]>([]);
  const [accountEditorOpen, setAccountEditorOpen] = useState(false);
  const [accountCode, setAccountCode] = useState("");
  const [accountName, setAccountName] = useState("");
  const [accountCategory, setAccountCategory] = useState("");
  const [accountBusy, setAccountBusy] = useState(false);
  const [accountError, setAccountError] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const statementId = result.persistence?.statement_id ?? result.statement_id;
  const activeBankCode = customBankCode.trim() || bankCode;

  // Estados para parametrización y validación técnica de Aliaddo
  const [aliaddoEgresoCode, setAliaddoEgresoCode] = useState("CE");
  const [aliaddoIngresoCode, setAliaddoIngresoCode] = useState("CI");
  const [aliaddoCostCenter, setAliaddoCostCenter] = useState("Oficina Principal");
  const [aliaddoStripDv, setAliaddoStripDv] = useState(true);
  const [aliaddoConfigOpen, setAliaddoConfigOpen] = useState(false);

  // Estados para el cambio masivo de cuentas y búsqueda de terceros
  const [sourceAccountFilter, setSourceAccountFilter] = useState("");
  const [targetAccount, setTargetAccount] = useState("");
  const [targetAccountName, setTargetAccountName] = useState("");
  const [partySearch, setPartySearch] = useState("");
  const [partyResults, setPartyResults] = useState<Array<{ identification_number: string; legal_name: string; identification_type?: string }>>([]);
  const [selectedPartyName, setSelectedPartyName] = useState("");
  const [selectedPartyId, setSelectedPartyId] = useState("");
  const [partyDropdownOpen, setPartyDropdownOpen] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkError, setBulkError] = useState("");
  const [bulkSuccess, setBulkSuccess] = useState("");
  const [filterTableByAccount, setFilterTableByAccount] = useState(false);

  // Estados para el reemplazo masivo de NIT / tercero
  const [thirdPartySourceKey, setThirdPartySourceKey] = useState("");
  const [thirdPartyTargetNit, setThirdPartyTargetNit] = useState("");
  const [thirdPartyTargetName, setThirdPartyTargetName] = useState("");
  const [thirdPartyApplyAll, setThirdPartyApplyAll] = useState(false);
  const [thirdPartyBusy, setThirdPartyBusy] = useState(false);
  const [thirdPartyError, setThirdPartyError] = useState("");
  const [thirdPartySuccess, setThirdPartySuccess] = useState("");

  // Cuentas presentes en el extracto actual con su conteo de movimientos
  const accountsInStatement = useMemo(() => {
    const counts = new Map<string, { code: string; name: string; count: number }>();
    let unclassifiedCount = 0;

    for (const row of result.transactions) {
      const code = (row.puc_account || "").trim();
      if (!code || code === "Por clasificar") {
        unclassifiedCount += 1;
      } else {
        const item = counts.get(code);
        if (item) {
          item.count += 1;
        } else {
          counts.set(code, {
            code,
            name: row.puc_name || accounts.find((a) => a.code === code)?.name || `Cuenta ${code}`,
            count: 1,
          });
        }
      }
    }

    const list = Array.from(counts.values()).sort((a, b) => b.count - a.count);
    if (unclassifiedCount > 0) {
      list.unshift({
        code: "__EMPTY__",
        name: "⚠️ Partidas por clasificar (sin cuenta)",
        count: unclassifiedCount,
      });
    }
    return list;
  }, [result.transactions, accounts]);

  // Terceros presentes en el extracto actual (nombre + NIT + conteo)
  const thirdPartiesInStatement = useMemo(() => {
    const counts = new Map<string, StatementThirdParty>();
    for (const row of result.transactions) {
      const name = (row.third_party_name || "").trim();
      const nit = (row.third_party_id || "").trim();
      if (!name && !nit) continue;
      const key = thirdPartyKey({ name, nit });
      const item = counts.get(key);
      if (item) item.count += 1;
      else counts.set(key, { name, nit, count: 1 });
    }
    return Array.from(counts.values()).sort((a, b) => b.count - a.count || (a.name || "").localeCompare(b.name || ""));
  }, [result.transactions]);

  const selectedThirdParty = useMemo(
    () => thirdPartiesInStatement.find((party) => thirdPartyKey(party) === thirdPartySourceKey) ?? null,
    [thirdPartiesInStatement, thirdPartySourceKey],
  );

  // Movimientos que coinciden con la cuenta de origen a filtrar
  const matchingMovementsCount = useMemo(() => {
    const src = sourceAccountFilter.trim();
    if (!src) return 0;
    const isUnclassified = src === "__EMPTY__" || src.toLowerCase().includes("clasificar");
    const is4x1000 = src === "530515" || src.toLowerCase().includes("4x1000") || src.toLowerCase().includes("gmf");
    return result.transactions.filter((row) => {
      const code = (row.puc_account || "").trim();
      const desc = (row.description || "").toLowerCase();
      if (isUnclassified) return !code || code === "Por clasificar";
      if (is4x1000) return code === src || code === "530515" || desc.includes("4x1000") || desc.includes("gmf");
      return code === src;
    }).length;
  }, [result.transactions, sourceAccountFilter]);

  const plan = useMemo(() => buildVouchers(result.transactions, result, activeBankCode, accounts), [result, activeBankCode, accounts]);

  // Validación técnica para Aliaddo (Partida doble, cuentas auxiliares, NIT y fechas)
  const aliaddoValidation = useMemo(() => {
    return validateAliaddoExport(plan.vouchers, result, activeBankCode);
  }, [plan.vouchers, result, activeBankCode]);

  const filtered = useMemo(() => {
    let list = result.transactions;
    if (filterTableByAccount && sourceAccountFilter.trim()) {
      const src = sourceAccountFilter.trim();
      const isUnclassified = src === "__EMPTY__" || src.toLowerCase().includes("clasificar");
      const is4x1000 = src === "530515" || src.toLowerCase().includes("4x1000") || src.toLowerCase().includes("gmf");

      list = list.filter((row) => {
        const code = (row.puc_account || "").trim();
        const desc = (row.description || "").toLowerCase();
        if (isUnclassified) return !code || code === "Por clasificar";
        if (is4x1000) return code === src || code === "530515" || desc.includes("4x1000") || desc.includes("gmf");
        return code === src;
      });
    }
    const normalized = query.trim().toLocaleLowerCase("es");
    return normalized ? list.filter((row) => Object.values(row).join(" ").toLocaleLowerCase("es").includes(normalized)) : list;
  }, [result.transactions, query, filterTableByAccount, sourceAccountFilter]);
  const pageSize = 15;
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const shown = filtered.slice((page - 1) * pageSize, page * pageSize);

  useEffect(() => {
    let active = true;
    fetch("/api/accounts", { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.detail ?? "No se pudieron cargar las cuentas PUC.");
        if (active) {
          setAccounts(data.accounts ?? []);
          setCustomAccounts(data.custom_accounts ?? []);
        }
      })
      .catch((error) => { if (active) setAccountError(error instanceof Error ? error.message : "No se pudieron cargar las cuentas PUC."); });
    return () => { active = false; };
  }, []);

  async function savePucAccount(event?: FormEvent<HTMLFormElement>, existing?: PucAccount) {
    event?.preventDefault();
    const code = existing?.code ?? accountCode;
    const name = existing?.name ?? accountName;
    const category = existing?.category ?? accountCategory;
    setAccountBusy(true); setAccountError("");
    try {
      const response = await fetch("/api/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, name, category }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? "No se pudo guardar la cuenta PUC.");
      const account = data.account as PucAccount;
      setAccounts((current) => [...current.filter((item) => item.code !== account.code), account].sort((a, b) => a.code.localeCompare(b.code)));
      setCustomAccounts((current) => [...current.filter((item) => item.code !== account.code), account].sort((a, b) => a.code.localeCompare(b.code)));
      setAccountCode(""); setAccountName(""); setAccountCategory("");
      setMessage(`La cuenta ${account.code} quedó disponible en el desplegable.`);
    } catch (error) { setAccountError(error instanceof Error ? error.message : "No se pudo guardar la cuenta PUC."); }
    finally { setAccountBusy(false); }
  }

  async function deactivatePucAccount(account: PucAccount) {
    setAccountBusy(true); setAccountError("");
    try {
      const response = await fetch(`/api/accounts/${encodeURIComponent(account.code)}`, { method: "DELETE" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? "No se pudo quitar la cuenta PUC.");
      const inactive = { ...account, active: false };
      setAccounts((current) => current.map((item) => item.code === account.code ? inactive : item));
      setCustomAccounts((current) => current.map((item) => item.code === account.code ? inactive : item));
      setMessage(`La cuenta ${account.code} se quitó de las opciones nuevas; los movimientos anteriores conservan su cuenta.`);
    } catch (error) { setAccountError(error instanceof Error ? error.message : "No se pudo quitar la cuenta PUC."); }
    finally { setAccountBusy(false); }
  }

  async function refresh() {
    if (!statementId) return;
    onRefresh(await refreshSavedStatement(statementId));
  }

  async function postAction(path: string, label: string) {
    if (!statementId) return;
    setBusy(label); setMessage("");
    try {
      const response = await fetch(path, { method: "POST" });
      if (!response.ok) throw new Error(await apiError(response));
      const data = await response.json();
      await refresh();
      setMessage(label === "reconcile" ? `${data.movements_reconciled ?? 0} movimientos marcados como conciliados.` : `${data.updated ?? 0} movimientos revisados y reclasificados.`);
    } catch (error) { setMessage(error instanceof Error ? error.message : "No se pudo actualizar el extracto."); }
    finally { setBusy(""); }
  }

  async function setStatus(row: Movement) {
    if (!statementId || !row.id) return;
    const next = row.status === "conciliado" ? "clasificado" : "conciliado";
    setBusy(`status-${row.id}`); setMessage("");
    try {
      const response = await fetch(`/api/statements/${statementId}/movements/${row.id}/status`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: next }) });
      if (!response.ok) throw new Error(await apiError(response));
      await refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "No se pudo actualizar el movimiento."); }
    finally { setBusy(""); }
  }

  async function updatePuc(row: Movement, accountCode: string) {
    const code = accountCode.trim();
    // 1. Agregar a accounts si es nueva
    if (code && !accounts.some((a) => a.code === code)) {
      setAccounts((prev) => [
        ...prev,
        { code, name: `Cuenta ${code}`, category: "Personalizada", active: true, custom: true },
      ].sort((a, b) => a.code.localeCompare(b.code)));
    }

    // 2. Actualización optimista inmediata en memoria
    const accObj = accounts.find((a) => a.code === code);
    const newTx = result.transactions.map((tx) => {
      if (tx === row || (tx.id && row.id && tx.id === row.id)) {
        return {
          ...tx,
          puc_account: code,
          puc_name: accObj?.name || tx.puc_name || `Cuenta ${code}`,
          category: accObj?.category || tx.category || "Personalizada",
          status: "clasificado" as const,
        };
      }
      return tx;
    });
    onRefresh({ ...result, transactions: newTx });

    if (!statementId || !row.id) return;
    setBusy(`puc-${row.id}`); setMessage("");
    try {
      const response = await fetch(`/api/statements/${statementId}/movements/${row.id}/classification`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ account_code: code }) });
      if (!response.ok) throw new Error(await apiError(response));
    } catch (error) { setMessage(error instanceof Error ? error.message : "No se pudo actualizar la cuenta PUC."); }
    finally { setBusy(""); }
  }

  async function saveThirdParty(event: FormEvent<HTMLFormElement>, row: Movement) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const pName = String(form.get("name") ?? "");
    const pId = String(form.get("identification") ?? "");

    // Actualización inmediata en memoria
    const newTx = result.transactions.map((tx) => {
      if (tx === row || (tx.id && row.id && tx.id === row.id)) {
        return { ...tx, third_party_name: pName, third_party_id: pId };
      }
      return tx;
    });
    onRefresh({ ...result, transactions: newTx });

    if (!statementId || !row.id) return;
    setBusy(`party-${row.id}`); setMessage("");
    try {
      const response = await fetch(`/api/statements/${statementId}/movements/${row.id}/third-party`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: pName, identification: pId }) });
      if (!response.ok) throw new Error(await apiError(response));
    } catch (error) { setMessage(error instanceof Error ? error.message : "No se pudo guardar el tercero."); }
    finally { setBusy(""); }
  }

  async function handlePartySearch(queryText: string) {
    setPartySearch(queryText);
    setSelectedPartyId(queryText);
    if (queryText.trim().length >= 2) {
      try {
        const res = await fetch(`/api/third-parties?q=${encodeURIComponent(queryText.trim())}`);
        if (res.ok) {
          const data = await res.json();
          setPartyResults(data.results || []);
          setPartyDropdownOpen(true);
        }
      } catch {
        const fallback = result.transactions
          .filter((tx) => (tx.third_party_id && tx.third_party_id.includes(queryText)) || (tx.third_party_name && tx.third_party_name.toLowerCase().includes(queryText.toLowerCase())))
          .map((tx) => ({ identification_number: tx.third_party_id || "", legal_name: tx.third_party_name || "", identification_type: "NIT" }));
        setPartyResults(fallback);
        setPartyDropdownOpen(true);
      }
    } else {
      setPartyResults([]);
      setPartyDropdownOpen(false);
    }
  }

  function selectParty(party: { identification_number: string; legal_name: string }) {
    setSelectedPartyId(party.identification_number);
    setSelectedPartyName(party.legal_name);
    setPartySearch(`${party.legal_name} (${party.identification_number})`);
    setPartyDropdownOpen(false);
  }

  async function executeBulkChange() {
    const src = sourceAccountFilter.trim();
    const dst = targetAccount.trim();
    if (!dst) {
      setBulkError("Por favor ingresa la cuenta contable correcta (ejemplo: 530550 o 280505).");
      return;
    }

    setBulkBusy(true);
    setBulkError("");
    setBulkSuccess("");

    const isUnclassified = !src || src === "__EMPTY__" || src.toLowerCase().includes("clasificar");
    const is4x1000 = src === "530515" || src.toLowerCase().includes("4x1000") || src.toLowerCase().includes("gmf");
    const targetObj = accounts.find((a) => a.code === dst);
    const resolvedTargetName = targetAccountName.trim() || targetObj?.name || `Cuenta ${dst}`;
    const resolvedCategory = targetObj?.category || "Personalizada";

    // 1. Asegurar que la cuenta destino exista en accounts
    if (!accounts.some((a) => a.code === dst)) {
      setAccounts((prev) => [
        ...prev,
        {
          code: dst,
          name: resolvedTargetName,
          category: resolvedCategory,
          active: true,
          custom: true,
        },
      ].sort((a, b) => a.code.localeCompare(b.code)));
    }

    // 2. Actualización optimista inmediata en memoria de todos los movimientos afectados
    let updatedCount = 0;
    const newTransactions = result.transactions.map((tx) => {
      const code = (tx.puc_account || "").trim();
      const desc = (tx.description || "").toLowerCase();
      let matches = false;

      if (isUnclassified) {
        matches = !code || code === "Por clasificar";
      } else if (is4x1000) {
        matches = code === src || code === "530515" || desc.includes("4x1000") || desc.includes("4 x 1000") || desc.includes("gmf") || desc.includes("gravamen");
      } else {
        matches = code === src;
      }

      if (matches) {
        updatedCount += 1;
        const defaultPartyName = is4x1000 ? (bankNames[result.bank] ?? result.bank) : tx.third_party_name;
        const defaultPartyId = is4x1000 ? (bankNits[result.bank] ?? "") : tx.third_party_id;

        return {
          ...tx,
          puc_account: dst,
          puc_name: resolvedTargetName,
          category: resolvedCategory,
          third_party_name: selectedPartyName.trim() || defaultPartyName || "",
          third_party_id: selectedPartyId.trim() || defaultPartyId || "",
          status: "conciliado" as const, // Conciliar partidas automáticamente
        };
      }
      return tx;
    });

    // Refrescar estado en React de inmediato
    onRefresh({ ...result, transactions: newTransactions });

    // 3. Persistir en backend
    if (statementId) {
      try {
        const response = await fetch(`/api/statements/${statementId}/bulk-account-change`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            source_account: src,
            target_account: dst,
            target_name: resolvedTargetName,
            target_category: resolvedCategory,
            third_party_name: selectedPartyName.trim(),
            third_party_id: selectedPartyId.trim(),
            mark_as_reconciled: true,
          }),
        });
        if (!response.ok) {
          console.warn("Error en persistencia backend:", await apiError(response));
        }
      } catch (err) {
        console.warn("Fallo de conexión con backend:", err);
      }
    }

    const sourceLabel = isUnclassified ? "partidas por clasificar" : `cuenta ${src || "seleccionada"}`;
    setBulkSuccess(`¡Cambios realizados con éxito! Se actualizaron ${updatedCount} partida(s) de ${sourceLabel} a la cuenta ${dst} y quedaron conciliadas.`);
    setMessage(`Se actualizaron ${updatedCount} movimiento(s) a la cuenta ${dst}.`);

    // 4. Limpiar campos para permitir el siguiente cambio sin interferencias (ej. de 130505 a 280505)
    setSourceAccountFilter("");
    setTargetAccount("");
    setTargetAccountName("");
    setSelectedPartyName("");
    setSelectedPartyId("");
    setPartySearch("");
    setBulkBusy(false);
  }

  function selectThirdPartySource(key: string) {
    setThirdPartySourceKey(key);
    const party = thirdPartiesInStatement.find((item) => thirdPartyKey(item) === key);
    setThirdPartyTargetName(party?.name ?? "");
    setThirdPartyTargetNit("");
    setThirdPartyError("");
    setThirdPartySuccess("");
  }

  async function executeThirdPartyChange() {
    const party = selectedThirdParty;
    if (!party) {
      setThirdPartyError("Selecciona el tercero que quieres corregir.");
      return;
    }

    const targetNit = thirdPartyTargetNit.trim();
    const targetName = thirdPartyTargetName.trim() || party.name;
    if (!targetNit) {
      setThirdPartyError("Ingresa el NIT correcto de Aliaddo.");
      return;
    }
    if (targetNit.replace(/\D/g, "").length < 5) {
      setThirdPartyError("El NIT correcto debe tener al menos 5 dígitos.");
      return;
    }
    if (targetNit === party.nit && targetName === party.name) {
      setThirdPartyError("El NIT y el nombre no cambiaron.");
      return;
    }
    if (!statementId) {
      setThirdPartyError("Guarda el extracto antes de cambiar el NIT.");
      return;
    }

    setThirdPartyBusy(true);
    setThirdPartyError("");
    setThirdPartySuccess("");

    const normalize = (value: string | undefined) => (value || "").trim().toLowerCase();
    const newTx = result.transactions.map((tx) => {
      const matches = normalize(tx.third_party_name) === normalize(party.name)
        && (tx.third_party_id || "").trim() === party.nit;
      return matches ? { ...tx, third_party_id: targetNit, third_party_name: targetName } : tx;
    });
    onRefresh({ ...result, transactions: newTx });

    try {
      const response = await fetch(`/api/statements/${statementId}/bulk-third-party-change`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source_name: party.name,
          source_nit: party.nit,
          target_name: targetName,
          target_nit: targetNit,
          apply_to_all: thirdPartyApplyAll,
        }),
      });
      if (!response.ok) throw new Error(await apiError(response));
      const data = await response.json();
      setThirdPartySuccess(`Se cambió el NIT de ${data.updated ?? party.count} movimiento(s)${thirdPartyApplyAll ? " en todos tus extractos" : ""}.`);
      setThirdPartySourceKey("");
      setThirdPartyTargetNit("");
      setThirdPartyTargetName("");
    } catch (error) {
      onRefresh(result);
      setThirdPartyError(error instanceof Error ? error.message : "No se pudo cambiar el NIT.");
    } finally {
      setThirdPartyBusy(false);
    }
  }

  async function exportExcel() {
    if (target === "aliaddo" && aliaddoValidation.hasErrors) {
      const errorMsg = aliaddoValidation.issues.filter((i) => i.type === "error").map((i) => i.message).join(" ");
      setMessage(`No se puede exportar a Aliaddo: ${errorMsg}`);
      return;
    }
    setBusy("export"); setMessage("");
    try {
      const blob = await createWorkbook(result, plan.vouchers, target, {
        egresoCode: aliaddoEgresoCode,
        ingresoCode: aliaddoIngresoCode,
        costCenter: aliaddoCostCenter,
        stripDv: aliaddoStripDv,
      });
      const base = result.filename.replace(/\.pdf$/i, "").replace(/[^\w-]+/g, "-") || "extracto";
      const softwareName = target === "worldoffice" ? "WorldOffice" : target === "universal" ? "Universal" : target.toUpperCase();
      downloadBlob(`FynConta_${softwareName}_${base}.xlsx`, blob);
    } catch (error) { setMessage(error instanceof Error ? error.message : "No se pudo crear el archivo Excel."); }
    finally { setBusy(""); }
  }

  const statusClass = reconciliation.status === "cuadra" ? "border-positive/20 bg-positive/10 text-positive" : reconciliation.status === "diferencia" ? "border-negative/20 bg-negative/10 text-negative" : "border-warning/20 bg-warning/10 text-warning";

  return <div className="mb-4 space-y-3">
    <section className="app-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="text-[13px] font-bold text-foreground">Verificación del saldo</h2><p className="mt-1 text-[10px] text-muted">Compara los valores del resumen del banco y la suma de movimientos detectados.</p></div>
        <span className={`rounded-full border px-3 py-1.5 text-[10px] font-bold ${statusClass}`}>{reconciliation.status === "cuadra" ? "Cuadra" : reconciliation.status === "diferencia" ? "Diferencia" : "Datos incompletos"}</span>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] font-medium tabular-nums text-muted"><span>{money(cents(result.summary["saldo anterior"]) / 100)}</span><span>+ abonos {money(cents(result.summary["total abonos"]) / 100)}</span><span>+ intereses {money(cents(result.summary["intereses recibidos"]) / 100)}</span><span>− cargos {money(cents(result.summary["total cargos"]) / 100)}</span><span>− IVA {money(cents(result.summary.iva) / 100)}</span><span>− GMF {money(cents(result.summary.gmf) / 100)}</span><span>− retenciones {money(cents(result.summary.retenciones) / 100)}</span><b>= {money(reconciliation.expected / 100)}</b></div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[10px] text-muted"><span>Saldo reportado: <b>{money(reconciliation.closing / 100)}</b></span><span>Diferencia: <b className={reconciliation.difference === 0 ? "text-positive" : "text-negative"}>{money(reconciliation.difference / 100)}</b></span><span>Diferencia movimientos vs. saldos: <b>{money(reconciliation.movementDifference / 100)}</b></span></div>
    </section>

    <section className="app-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-[13px] font-bold text-foreground">Clasificación y conciliación</h2><p className="mt-1 text-[10px] text-muted">Las cuentas sugeridas se pueden corregir antes de exportar. “Conciliar todo” marca los movimientos como revisados.</p></div><div className="flex flex-wrap gap-2">
        <button onClick={() => { setAccountEditorOpen((open) => !open); setAccountError(""); }} className="app-button-secondary h-9 px-3 text-[10px]"><Plus size={13}/> Agregar cuenta</button>
        <button onClick={() => void postAction(`/api/statements/${statementId}/reclassify`, "reclassify")} disabled={!statementId || Boolean(busy)} className="app-button-secondary h-9 px-3 text-[10px] disabled:opacity-45"><Sparkles size={13}/> {busy === "reclassify" ? "Clasificando…" : "Reclasificar"}</button>
        <button
          onClick={() => {
            const newTx = result.transactions.map((tx) => ({ ...tx, status: "conciliado" as const }));
            onRefresh({ ...result, transactions: newTx });
            setMessage("Todas las partidas han sido conciliadas.");
            if (statementId) {
              void postAction(`/api/statements/${statementId}/reconcile-all`, "reconcile");
            }
          }}
          disabled={Boolean(busy)}
          className="app-button-primary h-9 px-3 text-[10px] disabled:opacity-45"
        >
          <Check size={13}/> {busy === "reconcile" ? "Procesando…" : "Conciliar todo"}
        </button>
      </div></div>
      {accountEditorOpen && <div className="app-card-raised mt-4 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="text-[12px] font-bold text-foreground">Cuentas personalizadas</h3><p className="mt-1 text-[10px] text-muted">La cuenta se guarda en tu usuario y queda lista para clasificar movimientos.</p></div></div>
        <form onSubmit={(event) => void savePucAccount(event)} className="mt-3 grid gap-2 sm:grid-cols-[150px_minmax(180px,1fr)_minmax(150px,.8fr)_auto] sm:items-end">
          <label><span className="mb-1 block text-[9px] font-bold uppercase tracking-wide text-dim">Código PUC</span><input required inputMode="numeric" pattern="[0-9]{4,16}" maxLength={16} value={accountCode} onChange={(event) => setAccountCode(event.target.value.replace(/\D/g, ""))} placeholder="Ej. 514005" className="app-field h-9 px-3 text-[11px]" /></label>
          <label><span className="mb-1 block text-[9px] font-bold uppercase tracking-wide text-dim">Nombre de la cuenta</span><input required minLength={2} maxLength={160} value={accountName} onChange={(event) => setAccountName(event.target.value)} placeholder="Ej. Mantenimiento y reparaciones" className="app-field h-9 px-3 text-[11px]" /></label>
          <label><span className="mb-1 block text-[9px] font-bold uppercase tracking-wide text-dim">Categoría</span><input required minLength={2} maxLength={80} value={accountCategory} onChange={(event) => setAccountCategory(event.target.value)} placeholder="Ej. Mantenimiento" className="app-field h-9 px-3 text-[11px]" /></label>
          <button type="submit" disabled={accountBusy} className="app-button-primary h-9 px-3 text-[10px] disabled:opacity-50">{accountBusy ? "Guardando…" : "Guardar cuenta"}</button>
        </form>
        {accountError && <div role="alert" className="mt-3 rounded-lg border border-negative/20 bg-negative/10 px-3 py-2 text-[10px] text-negative">{accountError}</div>}
        {customAccounts.length > 0 && <div className="mt-4 border-t border-white/[0.06] pt-3"><p className="mb-2 text-[9px] font-bold uppercase tracking-wide text-dim">Cuentas agregadas por ti</p><div className="space-y-1.5">{customAccounts.map((account) => <div key={account.code} className="flex flex-wrap items-center gap-2 rounded-lg bg-surface px-3 py-2"><span className="text-[10px] font-bold tabular-nums text-accent">{account.code}</span><span className="min-w-0 flex-1 text-[10px] text-foreground">{account.name}</span><span className="text-[9px] text-muted">{account.category}</span><button type="button" disabled={accountBusy} onClick={() => account.active ? void deactivatePucAccount(account) : void savePucAccount(undefined, account)} className="app-button-secondary h-7 min-h-7 px-2 text-[9px] disabled:opacity-50">{account.active ? <><Trash2 size={11}/> Quitar</> : "Restaurar"}</button></div>)}</div></div>}
      </div>}
      <div className="mt-3 grid gap-2 sm:grid-cols-[minmax(180px,1fr)_minmax(180px,1fr)_auto] sm:items-end">
        <label><span className="mb-1 block text-[9px] font-bold uppercase tracking-wide text-dim">Formato de Excel</span><span className="relative block"><select value={target} onChange={(event) => setTarget(event.target.value as Target)} className="h-9 w-full appearance-none rounded-lg border border-white/[0.10] bg-surface px-3 pr-8 text-[10px] font-semibold text-foreground">{software.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.description}</option>)}</select><ChevronDown size={13} className="pointer-events-none absolute right-3 top-3 text-dim"/></span></label>
        <label><span className="mb-1 block text-[9px] font-bold uppercase tracking-wide text-dim">Cuenta PUC bancaria</span><input value={customBankCode || bankCode} onChange={(event) => setCustomBankCode(event.target.value)} list="bank-puc-options" className="h-9 w-full rounded-lg border border-white/[0.10] px-3 text-[10px] font-semibold text-foreground"/><datalist id="bank-puc-options">{bankAccountOptions.map(([code, label]) => <option key={code} value={code}>{label}</option>)}</datalist></label>
        <button onClick={() => void exportExcel()} disabled={plan.vouchers.length === 0 || Boolean(busy) || (target === "aliaddo" && aliaddoValidation.hasErrors)} className="app-button-primary h-9 px-3 text-[10px] disabled:opacity-45"><ArrowDownToLine size={13}/>{busy === "export" ? "Creando…" : `Exportar ${plan.vouchers.length} asientos (.xlsx)`}</button>
      </div>

      {target === "aliaddo" && (
        <div className="mt-3 rounded-xl border border-[#176b50]/30 bg-[#12241c]/50 p-3.5 text-[10px]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-2.5">
            <div className="flex items-center gap-2">
              <span className={`grid size-6 place-items-center rounded-md ${aliaddoValidation.isReady ? "bg-positive/20 text-positive" : "bg-warning/20 text-warning"}`}>
                {aliaddoValidation.isReady ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
              </span>
              <div>
                <span className="font-bold text-foreground">Reglas técnicas para Aliaddo (Validación previa)</span>
                <span className="ml-2 text-[9px] text-muted">Partida doble, cuentas auxiliares, NITs y fechas YYYY-MM-DD</span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setAliaddoConfigOpen((o) => !o)}
              className="inline-flex items-center gap-1 rounded-md border border-white/[0.10] bg-surface px-2 py-1 text-[9px] font-semibold text-muted hover:text-foreground"
            >
              <Settings size={11} /> {aliaddoConfigOpen ? "Ocultar parámetros" : "Parametrizar comprobantes"}
            </button>
          </div>

          {aliaddoConfigOpen && (
            <div className="mt-2.5 grid gap-2.5 border-b border-white/[0.06] pb-3 sm:grid-cols-4">
              <label>
                <span className="mb-1 block text-[9px] font-bold text-dim uppercase">Cód. Egreso (Aliaddo)</span>
                <input
                  value={aliaddoEgresoCode}
                  onChange={(e) => setAliaddoEgresoCode(e.target.value.toUpperCase())}
                  placeholder="CE"
                  maxLength={10}
                  className="app-field h-7 w-full px-2 text-[10px] font-mono font-bold text-foreground"
                />
              </label>
              <label>
                <span className="mb-1 block text-[9px] font-bold text-dim uppercase">Cód. Ingreso (Aliaddo)</span>
                <input
                  value={aliaddoIngresoCode}
                  onChange={(e) => setAliaddoIngresoCode(e.target.value.toUpperCase())}
                  placeholder="CI"
                  maxLength={10}
                  className="app-field h-7 w-full px-2 text-[10px] font-mono font-bold text-foreground"
                />
              </label>
              <label>
                <span className="mb-1 block text-[9px] font-bold text-dim uppercase">Centro de Costo</span>
                <input
                  value={aliaddoCostCenter}
                  onChange={(e) => setAliaddoCostCenter(e.target.value)}
                  placeholder="Oficina Principal"
                  className="app-field h-7 w-full px-2 text-[10px] text-foreground"
                />
              </label>
              <label className="flex items-center gap-2 pt-4">
                <input
                  type="checkbox"
                  checked={aliaddoStripDv}
                  onChange={(e) => setAliaddoStripDv(e.target.checked)}
                  className="size-3.5 rounded border-white/20 accent-[#176b50]"
                />
                <span className="text-[9px] text-muted">Limpiar NIT sin DV (ej. 900123456)</span>
              </label>
            </div>
          )}

          <div className="mt-2.5 space-y-1.5">
            {aliaddoValidation.issues.map((issue, idx) => (
              <div
                key={idx}
                className={`flex items-start gap-2 rounded-lg px-2.5 py-1.5 ${
                  issue.type === "error"
                    ? "border border-negative/20 bg-negative/10 text-negative"
                    : issue.type === "warning"
                    ? "border border-warning/20 bg-warning/10 text-warning"
                    : "border border-positive/10 bg-positive/5 text-positive"
                }`}
              >
                <span className="mt-0.5 shrink-0">
                  {issue.type === "error" ? (
                    <CircleAlert size={12} />
                  ) : issue.type === "warning" ? (
                    <AlertTriangle size={12} />
                  ) : (
                    <Check size={12} />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <span className="font-bold">{issue.title}: </span>
                  <span>{issue.message}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="mt-2 flex flex-wrap gap-3 text-[9px] text-muted"><span>{plan.vouchers.length} comprobantes listos</span><span>{plan.excluded.length} movimientos excluidos (sin cuenta PUC o valor)</span><span>Débitos y créditos por comprobante balanceados: sí</span></div>
      {plan.excluded.length > 0 && <details className="mt-2 rounded-lg border border-warning/20 bg-warning/10 px-3 py-2 text-[9px] text-warning"><summary className="cursor-pointer font-semibold">Ver movimientos que no se exportarán</summary><div className="mt-2 max-h-28 overflow-auto">{plan.excluded.slice(0, 100).map((item, index) => <div key={`${item.description}-${index}`} className="flex justify-between gap-3 border-t border-warning/20 py-1"><span className="truncate">{item.description || "Sin descripción"}</span><span className="shrink-0">{item.reason}</span></div>)}{plan.excluded.length > 100 && <p>…y {plan.excluded.length - 100} más.</p>}</div></details>}
      {message && <div className="mt-2 flex items-center gap-2 rounded-lg bg-raised px-3 py-2 text-[10px] text-muted"><CircleAlert size={13}/>{message}</div>}
    </section>

    {/* Sección de cambio de cuentas contables y búsqueda de terceros para exportación */}
    <section className="app-card border-accent/30 bg-raised/40 p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-3">
        <div className="flex items-center gap-2">
          <div className="grid size-7 place-items-center rounded-lg bg-accent/20 text-accent">
            <ArrowRightLeft size={15} />
          </div>
          <div>
            <h2 className="text-[13px] font-bold text-foreground">Reemplazo de cuentas y asignación de tercero</h2>
            <p className="text-[10px] text-muted">Filtra una cuenta contable a modificar, asigna la cuenta correcta y asocia el tercero con su NIT o cédula para el Excel.</p>
          </div>
        </div>
        {matchingMovementsCount > 0 && (
          <span className="rounded-full bg-accent/15 px-2.5 py-1 text-[10px] font-bold text-accent">
            {matchingMovementsCount} movimiento{matchingMovementsCount === 1 ? "" : "s"} para modificar
          </span>
        )}
      </div>

      <div className="mt-4 grid gap-3.5 lg:grid-cols-3">
        {/* 1. Filtrar por cuentas a cambiar */}
        <div className="space-y-1.5">
          <label className="block text-[10px] font-bold uppercase tracking-wide text-dim">
            1. Cuenta a filtrar (Origen)
          </label>
          <div className="relative">
            <input
              value={sourceAccountFilter}
              onChange={(e) => {
                setSourceAccountFilter(e.target.value.trim());
                setBulkSuccess("");
                setBulkError("");
              }}
              placeholder="Ej. 530515"
              list="source-accounts-list"
              className="app-field h-9 w-full px-3 text-[11px] font-semibold text-foreground focus:border-accent"
            />
            <datalist id="source-accounts-list">
              {accountsInStatement.map((acc) => (
                <option key={acc.code} value={acc.code === "__EMPTY__" ? "Por clasificar" : acc.code}>
                  {acc.name} ({acc.count} movimientos)
                </option>
              ))}
            </datalist>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            {accountsInStatement.some((a) => a.code === "__EMPTY__") && (
              <button
                type="button"
                onClick={() => {
                  setSourceAccountFilter("__EMPTY__");
                  setBulkSuccess("");
                  setBulkError("");
                }}
                className="rounded bg-warning/15 px-1.5 py-0.5 text-[9px] font-bold text-warning hover:bg-warning/25"
              >
                Sin clasificar ({accountsInStatement.find((a) => a.code === "__EMPTY__")?.count})
              </button>
            )}
            {accountsInStatement.some((a) => a.code === "530515" || a.name.includes("4x1000")) && (
              <button
                type="button"
                onClick={() => {
                  setSourceAccountFilter("530515");
                  setBulkSuccess("");
                  setBulkError("");
                }}
                className="rounded bg-accent/15 px-1.5 py-0.5 text-[9px] font-bold text-accent hover:bg-accent/25"
              >
                4x1000 / GMF
              </button>
            )}
          </div>
          <div className="flex items-center justify-between pt-1">
            <span className="text-[9px] text-dim">
              {matchingMovementsCount > 0 ? `${matchingMovementsCount} coincidencia(s)` : "Escribe o elige del extracto"}
            </span>
            {sourceAccountFilter && (
              <button
                type="button"
                onClick={() => setFilterTableByAccount((v) => !v)}
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[9px] font-semibold transition ${
                  filterTableByAccount
                    ? "bg-accent/20 text-accent"
                    : "bg-surface text-muted hover:text-foreground"
                }`}
              >
                <Filter size={10} />
                {filterTableByAccount ? "Filtro activo en tabla" : "Filtrar tabla"}
              </button>
            )}
          </div>
        </div>

        {/* 2. En un espacio colocar la cuenta contable correcta */}
        <div className="space-y-1.5">
          <label className="block text-[10px] font-bold uppercase tracking-wide text-dim">
            2. Cuenta contable correcta (Destino)
          </label>
          <div className="relative">
            <input
              value={targetAccount}
              onChange={(e) => {
                const val = e.target.value.trim();
                setTargetAccount(val);
                const found = accounts.find((a) => a.code === val);
                if (found) {
                  setTargetAccountName(found.name);
                }
              }}
              placeholder="Ej. 530550"
              list="all-puc-list"
              className="app-field h-9 w-full px-3 text-[11px] font-semibold text-foreground focus:border-accent"
            />
            <datalist id="all-puc-list">
              {accounts.map((acc) => (
                <option key={acc.code} value={acc.code}>
                  {acc.code} · {acc.name}
                </option>
              ))}
            </datalist>
          </div>
          <input
            value={targetAccountName}
            onChange={(e) => setTargetAccountName(e.target.value)}
            placeholder="Nombre de la cuenta destino (opcional)"
            className="app-field h-7 w-full px-2 text-[10px] text-muted placeholder:text-dim"
          />
        </div>

        {/* 4. Realizar la búsqueda del tercero con el respectivo nit o cédula */}
        <div className="space-y-1.5">
          <label className="block text-[10px] font-bold uppercase tracking-wide text-dim">
            3. Búsqueda de tercero (NIT o Cédula)
          </label>
          <div className="relative">
            <div className="relative">
              <Search size={13} className="absolute left-2.5 top-2.5 text-dim" />
              <input
                value={partySearch}
                onChange={(e) => void handlePartySearch(e.target.value)}
                onFocus={() => {
                  if (partyResults.length > 0) setPartyDropdownOpen(true);
                }}
                placeholder="Buscar por NIT, Cédula o Razón Social..."
                className="app-field h-9 w-full pl-8 pr-3 text-[11px] focus:border-accent"
              />
            </div>
            {partyDropdownOpen && partyResults.length > 0 && (
              <div className="absolute z-20 mt-1 max-h-48 w-full overflow-auto rounded-lg border border-white/[0.12] bg-[#141b18] p-1 shadow-2xl backdrop-blur-md">
                {partyResults.map((p, idx) => (
                  <button
                    key={`${p.identification_number}-${idx}`}
                    type="button"
                    onClick={() => selectParty(p)}
                    className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[10px] hover:bg-white/[0.08]"
                  >
                    <span className="truncate font-semibold text-foreground">{p.legal_name}</span>
                    <span className="shrink-0 font-mono text-[9px] font-bold text-accent">
                      {p.identification_number}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <input
              value={selectedPartyId}
              onChange={(e) => setSelectedPartyId(e.target.value)}
              placeholder="NIT / Cédula"
              className="app-field h-7 px-2 text-[10px] font-mono text-accent"
            />
            <input
              value={selectedPartyName}
              onChange={(e) => setSelectedPartyName(e.target.value)}
              placeholder="Razón Social / Nombre"
              className="app-field h-7 px-2 text-[10px] text-foreground"
            />
          </div>
        </div>
      </div>

      {/* 3. Colocar el botón que diga realizar cambios */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] pt-3">
        <div className="text-[10px] text-muted">
          {sourceAccountFilter && targetAccount ? (
            <span>
              Se cambiará la cuenta <strong className="text-foreground">{sourceAccountFilter}</strong> por{" "}
              <strong className="text-accent">{targetAccount}</strong>
              {selectedPartyId ? ` con tercero NIT ${selectedPartyId}` : ""}
            </span>
          ) : (
            <span>Ingresa la cuenta a filtrar y la cuenta destino para habilitar la actualización.</span>
          )}
        </div>
        <button
          type="button"
          onClick={() => void executeBulkChange()}
          disabled={bulkBusy || !sourceAccountFilter.trim() || !targetAccount.trim()}
          className="app-button-primary h-9 px-4 text-[11px] font-bold shadow-md disabled:cursor-not-allowed disabled:opacity-45"
        >
          {bulkBusy ? (
            <>
              <LoaderCircle size={14} className="animate-spin" /> Procesando…
            </>
          ) : (
            <>
              <Check size={14} /> Realizar cambios
            </>
          )}
        </button>
      </div>

      {bulkError && (
        <div className="mt-3 flex items-center gap-2 rounded-lg border border-negative/20 bg-negative/10 px-3 py-2 text-[10px] font-medium text-negative">
          <CircleAlert size={13} /> {bulkError}
        </div>
      )}

      {bulkSuccess && (
        <div className="mt-3 flex items-center gap-2 rounded-lg border border-positive/20 bg-positive/10 px-3 py-2 text-[10px] font-medium text-positive">
          <Check size={13} /> {bulkSuccess}
        </div>
      )}
    </section>

    <section className="app-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <div className="grid size-7 place-items-center rounded-lg bg-accent/20 text-accent">
            <UserCheck size={15} />
          </div>
          <div>
            <h2 className="text-[13px] font-bold text-foreground">Reemplazo de NIT / tercero</h2>
            <p className="mt-1 text-[10px] text-muted">Cambia el NIT que asignó la app por el NIT real que está creado en Aliaddo. Se actualizan todos los movimientos de ese tercero.</p>
          </div>
        </div>
        {selectedThirdParty && (
          <span className="rounded-full bg-accent/15 px-2.5 py-1 text-[10px] font-bold text-accent">
            {selectedThirdParty.count} movimiento{selectedThirdParty.count === 1 ? "" : "s"}
          </span>
        )}
      </div>

      {thirdPartiesInStatement.length === 0 ? (
        <p className="mt-4 rounded-lg border border-white/[0.08] bg-surface px-3 py-2 text-[10px] text-muted">Este extracto no tiene terceros con nombre o NIT para reemplazar.</p>
      ) : (
        <>
          <div className="mt-4 grid gap-3.5 lg:grid-cols-3">
            <div className="space-y-1.5">
              <label className="block text-[10px] font-bold uppercase tracking-wide text-dim">1. Tercero actual (NIT que puso la app)</label>
              <select
                value={thirdPartySourceKey}
                onChange={(event) => selectThirdPartySource(event.target.value)}
                className="app-field h-9 w-full px-3 text-[11px] font-semibold text-foreground focus:border-accent"
              >
                <option value="">Selecciona un tercero…</option>
                {thirdPartiesInStatement.map((party) => (
                  <option key={thirdPartyKey(party)} value={thirdPartyKey(party)}>
                    {party.name || "(Sin nombre)"} — {party.nit || "Sin NIT"} ({party.count})
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="block text-[10px] font-bold uppercase tracking-wide text-dim">2. NIT correcto (Aliaddo)</label>
              <input
                value={thirdPartyTargetNit}
                onChange={(event) => {
                  setThirdPartyTargetNit(event.target.value);
                  setThirdPartyError("");
                  setThirdPartySuccess("");
                }}
                placeholder="Ej. 900123456"
                maxLength={30}
                inputMode="numeric"
                className="app-field h-9 w-full px-3 font-mono text-[11px] font-semibold text-accent focus:border-accent"
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-[10px] font-bold uppercase tracking-wide text-dim">3. Nombre en Aliaddo (opcional)</label>
              <input
                value={thirdPartyTargetName}
                onChange={(event) => {
                  setThirdPartyTargetName(event.target.value);
                  setThirdPartyError("");
                  setThirdPartySuccess("");
                }}
                placeholder="Razón social"
                maxLength={220}
                className="app-field h-9 w-full px-3 text-[11px] text-foreground focus:border-accent"
              />
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] pt-3">
            <label className="flex items-center gap-2 text-[10px] text-muted">
              <input
                type="checkbox"
                checked={thirdPartyApplyAll}
                onChange={(event) => setThirdPartyApplyAll(event.target.checked)}
                className="size-3.5 rounded border-white/20 accent-[#176b50]"
              />
              Aplicar también a todos mis extractos
            </label>
            <button
              type="button"
              onClick={() => void executeThirdPartyChange()}
              disabled={thirdPartyBusy || !selectedThirdParty || !thirdPartyTargetNit.trim() || !statementId}
              className="app-button-primary h-9 px-4 text-[11px] font-bold shadow-md disabled:cursor-not-allowed disabled:opacity-45"
            >
              {thirdPartyBusy ? (
                <>
                  <LoaderCircle size={14} className="animate-spin" /> Cambiando…
                </>
              ) : (
                <>
                  <Check size={14} /> Cambiar NIT
                </>
              )}
            </button>
          </div>
        </>
      )}

      {thirdPartyError && (
        <div className="mt-3 flex items-center gap-2 rounded-lg border border-negative/20 bg-negative/10 px-3 py-2 text-[10px] font-medium text-negative">
          <CircleAlert size={13} /> {thirdPartyError}
        </div>
      )}

      {thirdPartySuccess && (
        <div className="mt-3 flex items-center gap-2 rounded-lg border border-positive/20 bg-positive/10 px-3 py-2 text-[10px] font-medium text-positive">
          <Check size={13} /> {thirdPartySuccess}
        </div>
      )}
    </section>

    <section id="movimientos" className="overflow-hidden app-card">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] bg-raised px-4 py-3"><div><h2 className="text-[13px] font-bold text-foreground">Movimientos clasificados</h2><p className="mt-1 text-[10px] text-muted">{result.transactions.filter((row) => row.status === "conciliado").length} de {result.transactions.length} conciliados · cambia la cuenta PUC y el tercero antes de exportar.</p></div><div className="flex flex-wrap gap-2"><label className="relative"><Search size={13} className="absolute left-2.5 top-2.5 text-dim"/><input value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} placeholder="Buscar movimiento" className="h-8 w-48 rounded-lg border border-white/[0.08] bg-surface pl-8 pr-2 text-[9px] outline-none focus:border-[#8ebca3]"/></label><button onClick={() => exportRawCsv(result)} className="flex h-8 items-center gap-1 rounded-lg border border-white/[0.10] px-2.5 text-[9px] font-semibold text-muted"><ArrowDownToLine size={12}/>CSV</button><button onClick={() => void exportRawXlsx(result)} className="flex h-8 items-center gap-1 rounded-lg border border-white/[0.10] px-2.5 text-[9px] font-semibold text-muted"><FileSpreadsheet size={12}/>Excel detallado</button></div></div>
      <div className="overflow-x-auto"><table className="app-table min-w-[1180px]"><thead><tr className="bg-raised text-[9px] font-bold uppercase tracking-wide text-dim"><th className="px-3 py-2">Fecha / descripción</th><th className="px-3 py-2 text-right">Débito</th><th className="px-3 py-2 text-right">Crédito</th><th className="px-3 py-2">Cuenta PUC</th><th className="px-3 py-2">Tercero</th><th className="px-3 py-2">Estado</th><th className="px-3 py-2">Acción</th></tr></thead><tbody className="divide-y divide-white/[0.05]">
        {shown.map((row, index) => <tr key={row.id ?? `${row.date}-${row.description}-${index}`} className="align-top even:bg-raised"><td className="max-w-[330px] px-3 py-2.5"><div className="text-[9px] text-dim">{row.date}</div><div className="mt-0.5 truncate text-[10px] font-semibold text-foreground" title={row.description}>{row.description}</div><div className="text-[8px] text-dim">{row.category} · confianza {row.confidence ?? 0}%{row.document ? ` · Ref. ${row.document}` : ""}</div></td><td className="px-3 py-2.5 text-right text-[10px] tabular-nums text-negative">{row.debit ? money(Math.abs(row.debit)) : "—"}</td><td className="px-3 py-2.5 text-right text-[10px] tabular-nums text-positive">{row.credit ? money(Math.abs(row.credit)) : "—"}</td>
          <td className="px-3 py-2">
            <select
              disabled={Boolean(busy)}
              value={row.puc_account ?? ""}
              onChange={(event) => void updatePuc(row, event.target.value)}
              className="h-8 max-w-[240px] rounded-md border border-white/[0.10] bg-surface px-2 text-[9px] font-medium"
            >
              <option value="">Por clasificar</option>
              {row.puc_account && !accounts.some((account) => account.code === row.puc_account) && (
                <option value={row.puc_account}>
                  {row.puc_account} · {row.puc_name || `Cuenta ${row.puc_account}`}
                </option>
              )}
              {accounts.map((account) => (
                <option key={account.code} value={account.code} disabled={account.custom && !account.active}>
                  {account.code} · {account.name}{account.custom && !account.active ? " · Inactiva" : ""}
                </option>
              ))}
            </select>
            {row.notes && <div className="mt-1 max-w-[230px] text-[8px] text-warning">{row.notes}</div>}
          </td>
          <td className="min-w-[220px] px-3 py-2"><details><summary className="max-w-[210px] cursor-pointer truncate text-[9px] text-muted" title={`${row.third_party_name || "Sin nombre"} · ${row.third_party_id || "Sin NIT"}`}>{row.third_party_name || "Sin nombre"}{row.third_party_id ? ` · ${row.third_party_id}` : " · Sin NIT"}</summary><form onSubmit={(event) => void saveThirdParty(event, row)} className="mt-1 space-y-1"><input name="name" defaultValue={row.third_party_name ?? ""} placeholder="Nombre / razón social" className="h-7 w-full rounded border border-white/[0.10] px-2 text-[9px]"/><input name="identification" defaultValue={row.third_party_id ?? ""} placeholder="NIT / identificación" className="h-7 w-full rounded border border-white/[0.10] px-2 text-[9px]"/><button disabled={Boolean(busy)} className="app-button-primary min-h-7 rounded-lg px-2 text-[8px]">Guardar tercero</button></form></details></td>
          <td className="px-3 py-2"><span className={`rounded-full px-2 py-1 text-[8px] font-bold ${row.status === "conciliado" ? "bg-accent/10 text-accent" : row.status === "clasificado" ? "bg-info/10 text-info" : "bg-warning/10 text-warning"}`}>{row.status === "conciliado" ? "Conciliado" : row.status === "clasificado" ? "Clasificado" : "Pendiente"}</span></td>
          <td className="px-3 py-2"><button onClick={() => void setStatus(row)} disabled={Boolean(busy)} className="app-button-secondary h-7 min-h-7 px-2 text-[8px] disabled:opacity-45">{busy === `status-${row.id}` ? <LoaderCircle size={11} className="animate-spin"/> : row.status === "conciliado" ? <RotateCcw size={11}/> : <Check size={11}/>} {row.status === "conciliado" ? "Reabrir" : "Conciliar"}</button></td>
        </tr>)}
      </tbody></table></div>
      <div className="flex items-center justify-between border-t border-white/[0.06] px-4 py-2.5"><span className="text-[9px] text-dim">{filtered.length ? `Mostrando ${((page - 1) * pageSize) + 1}–${Math.min(page * pageSize, filtered.length)} de ${filtered.length}` : "0 resultados"}</span><div className="flex items-center gap-2"><button onClick={() => setPage(Math.max(1, page - 1))} disabled={page <= 1} className="rounded-md border border-white/[0.08] px-2 py-1 text-[9px] disabled:opacity-35">Anterior</button><span className="min-w-8 text-center text-[9px] font-semibold text-muted">{page} / {pageCount}</span><button onClick={() => setPage(Math.min(pageCount, page + 1))} disabled={page >= pageCount} className="rounded-md border border-white/[0.08] px-2 py-1 text-[9px] disabled:opacity-35">Siguiente</button></div></div>
    </section>
  </div>;
}
