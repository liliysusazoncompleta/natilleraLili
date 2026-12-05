import XLSX from "xlsx-js-style";

const moneyFormatter = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 0 });

export function formatCopAmount(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) throw new TypeError("El valor monetario debe ser un número finito");
  return `$ ${moneyFormatter.format(Math.round(amount))}`;
}

export function formatGenerationTimestamp(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new TypeError("La fecha de generación no es válida");
  const parts = new Intl.DateTimeFormat("es-CO", {
    timeZone: "America/Bogota",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]));
  const period = values.dayPeriod.replace(/[.\s]/g, "").toUpperCase();
  return `${values.day}/${values.month}/${values.year} ${values.hour}:${values.minute} ${period}`;
}

export function createReportWorksheet({ title, columns, rows, generatedAt, generatedBy }) {
  const headingStyle = { font: { bold: true, color: { rgb: "173D2A" } } };
  const sheetRows = [
    ["AHORRO NAVIDEÑO"],
    [title],
    [],
    columns,
    ...rows,
    [],
    ["Información de Generación"],
    ["Fecha de generación:", generatedAt],
    ["Usuario que generó el reporte:", generatedBy]
  ];
  const sheet = XLSX.utils.aoa_to_sheet(sheetRows);
  const lastColumn = Math.max(columns.length - 1, 1);
  sheet["!merges"] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: lastColumn } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: lastColumn } },
    { s: { r: rows.length + 5, c: 0 }, e: { r: rows.length + 5, c: lastColumn } }
  ];
  sheet["!cols"] = columns.map((column, index) => ({
    wch: Math.min(42, Math.max(String(column).length + 2, rows.some((row) => typeof row[index] === "number") ? 20 : 18))
  }));
  sheet["!cols"][0].wch = Math.max(sheet["!cols"][0].wch, 30);

  const styleCell = (row, column, style) => {
    const address = XLSX.utils.encode_cell({ r: row, c: column });
    if (sheet[address]) sheet[address].s = { ...sheet[address].s, ...style };
  };
  for (let column = 0; column <= lastColumn; column += 1) {
    styleCell(0, column, { ...headingStyle, font: { ...headingStyle.font, sz: 16 } });
    styleCell(1, column, { ...headingStyle, font: { ...headingStyle.font, sz: 14 } });
    styleCell(3, column, { font: { bold: true }, fill: { patternType: "solid", fgColor: { rgb: "E6F0E8" } } });
    styleCell(rows.length + 5, column, { ...headingStyle, font: { ...headingStyle.font, sz: 12 } });
  }

  rows.forEach((row, rowIndex) => {
    const worksheetRow = rowIndex + 4;
    const isTotal = String(row[0] ?? "").toLocaleLowerCase("es").includes("total");
    row.forEach((value, column) => {
      if (typeof value !== "number") return;
      styleCell(worksheetRow, column, {
        numFmt: '"$" #,##0',
        alignment: { horizontal: "right" },
        ...(isTotal ? { font: { bold: true } } : {})
      });
    });
    if (isTotal) {
      row.forEach((_, column) => styleCell(worksheetRow, column, { font: { bold: true } }));
    }
  });

  return sheet;
}

export function createReportWorkbook(report) {
  const workbook = XLSX.utils.book_new();
  const sheet = createReportWorksheet(report);
  XLSX.utils.book_append_sheet(workbook, sheet, "Reporte");
  return XLSX.write(workbook, { bookType: "xlsx", type: "buffer", cellStyles: true });
}
