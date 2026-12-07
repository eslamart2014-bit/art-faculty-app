import { generatePrintableHtml } from "@/lib/courses/pdfHelper";

export interface ExcelColumnSpec {
  header: string;
  subHeader?: string;
  key: string;
  width?: number;
  align?: "right" | "center" | "left";
  isCode?: boolean;
  isTotal?: boolean;
  numFmt?: string;
}

export interface ExcelCellStyleHint {
  bgHex?: string; // ARGB or 6-char hex without #
  fgHex?: string;
  bold?: boolean;
}

export interface StructuredReportOptions {
  filename: string;
  courseName: string;
  academicYear?: string;
  title: string;
  subtitle?: string;
  instructorName?: string;
  orientation?: "portrait" | "landscape";
  columns: ExcelColumnSpec[];
  rows: Record<string, any>[];
  cellStyles?: Record<number, Record<string, ExcelCellStyleHint>>;
  sectionRowIndices?: Record<number, string>;
}

function sanitizeFileName(raw: string, ext: string): string {
  const base = (raw || "تقرير_الكنترول")
    .replace(/\.(pdf|docx?|xlsx?|csv)$/i, "")
    .replace(/[\\/:*?"<>|]+/g, "_")
    .trim();
  return `${base || "تقرير_الكنترول"}.${ext}`;
}

function triggerBlobDownload(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    if (document.body.contains(a)) document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 1500);
}

function normalizeArgb(cssColor?: string | null, fallback = "FFFFFFFF"): string {
  if (!cssColor) return fallback;
  const c = cssColor.trim().toLowerCase();
  if (c.startsWith("#")) {
    const hex = c.slice(1);
    if (hex.length === 3) {
      return (
        "FF" +
        hex
          .split("")
          .map((ch) => ch + ch)
          .join("")
          .toUpperCase()
      );
    }
    if (hex.length === 6) return ("FF" + hex).toUpperCase();
    if (hex.length === 8) return hex.toUpperCase();
  }
  const rgbMatch = c.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
  if (rgbMatch) {
    const r = Number(rgbMatch[1]).toString(16).padStart(2, "0");
    const g = Number(rgbMatch[2]).toString(16).padStart(2, "0");
    const b = Number(rgbMatch[3]).toString(16).padStart(2, "0");
    return ("FF" + r + g + b).toUpperCase();
  }
  return fallback;
}

function extractInlineStyleProp(styleStr: string, prop: string): string | null {
  if (!styleStr) return null;
  const regex = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;!]+)`, "i");
  const m = styleStr.match(regex);
  return m ? m[1].trim() : null;
}

/**
 * تصدير رسمي بصيغة Word (.doc متوافق 100% مع Microsoft Word للطباعة والتعديل المباشر بصفحة A4 وRTL)
 */
export function downloadWordFromHtml(
  filename: string,
  courseName: string,
  title: string,
  subtitle: string,
  tableHtml: string,
  instructorName: string = "........................",
  orientation: "portrait" | "landscape" = "portrait",
  customLayout: boolean = false
) {
  if (typeof window === "undefined") return;

  const isLandscape = orientation === "landscape";
  const pageSize = isLandscape ? "29.7cm 21.0cm" : "21.0cm 29.7cm";
  const printableInner = generatePrintableHtml(
    courseName,
    title,
    subtitle,
    tableHtml,
    instructorName,
    true,
    orientation,
    customLayout
  );

  // Extract body & style for clean Word Section1 XML page layout
  const bodyMatch = printableInner.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  const styleMatch = printableInner.match(/<style[^>]*>([\s\S]*?)<\/style>/i);
  const bodyContent = bodyMatch ? bodyMatch[1] : tableHtml;
  const baseStyles = styleMatch ? styleMatch[1] : "";

  const wordDoc = `<html xmlns:o="urn:schemas-microsoft-com:office:office"
xmlns:w="urn:schemas-microsoft-com:office:word"
xmlns="http://www.w3.org/TR/REC-html40" dir="rtl" lang="ar">
<head>
<meta charset="utf-8" />
<title>${title}${courseName ? " - " + courseName : ""}</title>
<!--[if gte mso 9]>
<xml>
  <w:WordDocument>
    <w:View>Print</w:View>
    <w:Zoom>100</w:Zoom>
    <w:DoNotOptimizeForBrowser/>
  </w:WordDocument>
</xml>
<![endif]-->
<style>
  @page WordSection1 {
    size: ${pageSize};
    mso-page-orientation: ${orientation};
    margin: 1.0cm 1.0cm 1.0cm 1.0cm;
  }
  div.WordSection1 {
    page: WordSection1;
    direction: rtl;
  }
  body {
    font-family: 'Cairo', 'Segoe UI', Tahoma, Arial, sans-serif;
    direction: rtl;
    text-align: right;
    color: #000000;
    background: #ffffff;
  }
  table {
    border-collapse: collapse;
    width: 100%;
    direction: rtl;
    mso-table-dir: bidi;
  }
  th, td {
    border: 1pt solid #000000;
    padding: 5pt 4pt;
    font-family: 'Cairo', 'Segoe UI', Tahoma, Arial, sans-serif;
    font-size: 10.5pt;
    text-align: center;
    vertical-align: middle;
  }
  th {
    background-color: #e2e8f0;
    font-weight: bold;
  }
  ${baseStyles}
</style>
</head>
<body dir="rtl">
  <div class="WordSection1" dir="rtl">
    ${bodyContent}
  </div>
</body>
</html>`;

  const blob = new Blob(["\uFEFF", wordDoc], {
    type: "application/msword;charset=utf-8",
  });
  triggerBlobDownload(blob, sanitizeFileName(filename, "doc"));
}

/**
 * محرك بناء ملفات Excel حقيقية (.xlsx OOXML) عبر ExcelJS من أي جدول تقارير HTML بنفس التنسيقات والألوان والترويسة الرسمية
 */
export async function downloadExcelFromHtml(
  filename: string,
  courseName: string,
  title: string,
  subtitle: string,
  tableHtml: string,
  instructorName: string = "........................",
  orientation: "portrait" | "landscape" = "portrait"
) {
  if (typeof window === "undefined") return;

  const ExcelJSImport = await import("exceljs");
  const ExcelJS = (ExcelJSImport as any).default || ExcelJSImport;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "منظومة قسم التربية الفنية - جامعة قنا";
  workbook.created = new Date();

  const parser = new DOMParser();
  const doc = parser.parseFromString(`<div id="root">${tableHtml}</div>`, "text/html");
  const tables = Array.from(doc.querySelectorAll("table")).filter(
    (tbl) => !tbl.classList.contains("master-table")
  );

  const effectiveTables = tables.length > 0 ? tables : Array.from(doc.querySelectorAll("table"));

  // Check if tables sit inside .section-sheet blocks (per-section attendance mode)
  const sectionSheets = Array.from(doc.querySelectorAll(".section-sheet"));

  if (sectionSheets.length > 1) {
    sectionSheets.forEach((secDiv, idx) => {
      const tbl = secDiv.querySelector("table");
      if (!tbl) return;
      const badgeEl = secDiv.querySelector(".report-header span");
      const rawSheetName = (badgeEl?.textContent || `سكشن ${idx + 1}`)
        .replace(/[\\/?*[\]:]/g, " ")
        .trim()
        .slice(0, 28);
      const sheetName = rawSheetName || `ورقة ${idx + 1}`;
      buildSheetFromHtmlTable(
        workbook,
        sheetName,
        tbl,
        courseName,
        title,
        subtitle,
        instructorName,
        orientation
      );
    });
  } else {
    const mainTable = effectiveTables[0];
    buildSheetFromHtmlTable(
      workbook,
      (title || "تقرير الكنترول").replace(/[\\/?*[\]:]/g, " ").trim().slice(0, 28) || "تقرير",
      mainTable || null,
      courseName,
      title,
      subtitle,
      instructorName,
      orientation
    );
  }

  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  triggerBlobDownload(blob, sanitizeFileName(filename, "xlsx"));
}

function buildSheetFromHtmlTable(
  workbook: any,
  sheetName: string,
  tableEl: HTMLTableElement | null,
  courseName: string,
  title: string,
  subtitle: string,
  instructorName: string,
  orientation: "portrait" | "landscape"
) {
  // Ensure unique sheet name
  let finalName = sheetName;
  let suffix = 2;
  while (workbook.getWorksheet(finalName)) {
    finalName = `${sheetName.slice(0, 24)} (${suffix++})`;
  }

  // Extract rows first so we know exact column count
  const trList = tableEl ? Array.from(tableEl.querySelectorAll("tr")) : [];
  let maxCols = 4;
  trList.forEach((tr) => {
    let count = 0;
    Array.from(tr.children).forEach((cell) => {
      const span = parseInt(cell.getAttribute("colspan") || "1", 10) || 1;
      count += span;
    });
    if (count > maxCols) maxCols = count;
  });

  const ws = workbook.addWorksheet(finalName, {
    views: [{ rightToLeft: true, state: "frozen", ySplit: 6 }],
    pageSetup: {
      paperSize: 9, // A4
      orientation: orientation,
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: {
        left: 0.3,
        right: 0.3,
        top: 0.4,
        bottom: 0.4,
        header: 0.2,
        footer: 0.2,
      },
    },
  });

  addOfficialUniversityHeader(ws, maxCols, courseName, title, subtitle, instructorName);

  const colMaxChars: number[] = new Array(maxCols).fill(10);
  let headerRowsFinished = 5;

  trList.forEach((tr) => {
    const inThead = Boolean(tr.closest("thead"));
    const isSecBanner = tr.classList.contains("sec-header-row");
    const cells = Array.from(tr.children) as HTMLElement[];
    if (cells.length === 0) return;

    const excelRow = ws.addRow([]);
    let colCursor = 1;
    let maxLinesInRow = 1;

    cells.forEach((cell) => {
      const colspan = parseInt(cell.getAttribute("colspan") || "1", 10) || 1;
      const isTh = cell.tagName.toLowerCase() === "th" || inThead;

      // Preserve line breaks across inner divs / <br>
      const clone = cell.cloneNode(true) as HTMLElement;
      clone.querySelectorAll("br").forEach((br) => br.replaceWith("\n"));
      clone.querySelectorAll("div").forEach((d, idx) => {
        if (idx > 0) d.prepend("\n");
      });
      const rawText = (clone.textContent || "")
        .replace(/[ \t]+/g, " ")
        .replace(/\n\s+/g, "\n")
        .replace(/\s+\n/g, "\n")
        .trim();

      const lines = rawText.split("\n").filter(Boolean);
      if (lines.length > maxLinesInRow) maxLinesInRow = lines.length;

      const styleAttr = cell.getAttribute("style") || "";
      const trStyleAttr = tr.getAttribute("style") || "";
      const bgCss =
        extractInlineStyleProp(styleAttr, "background-color") ||
        extractInlineStyleProp(styleAttr, "background") ||
        extractInlineStyleProp(trStyleAttr, "background-color");
      const fgCss = extractInlineStyleProp(styleAttr, "color");
      const alignCss = extractInlineStyleProp(styleAttr, "text-align");

      const targetCell = excelRow.getCell(colCursor);

      // Determine proper value type: keep leading-zero student codes as string, pure scores/counts as Number
      const isLeadingZeroCode = /^0\d+$/.test(rawText);
      const isPureNumber = !isLeadingZeroCode && /^-?\d+(\.\d+)?$/.test(rawText);

      if (isPureNumber && !isTh) {
        targetCell.value = Number(rawText);
      } else {
        targetCell.value = rawText;
        if (isLeadingZeroCode) {
          targetCell.numFmt = "@";
        }
      }

      if (colspan > 1) {
        ws.mergeCells(excelRow.number, colCursor, excelRow.number, colCursor + colspan - 1);
      } else {
        const longestLine = lines.reduce((m, l) => Math.max(m, l.length), 0);
        if (colCursor - 1 < colMaxChars.length) {
          colMaxChars[colCursor - 1] = Math.max(colMaxChars[colCursor - 1], Math.min(longestLine + 4, 42));
        }
      }

      // Styling
      const fillArgb = isTh
        ? "FF1E293B"
        : isSecBanner
        ? "FF0F172A"
        : bgCss
        ? normalizeArgb(bgCss, "FFFFFFFF")
        : excelRow.number % 2 === 0
        ? "FFF8FAFC"
        : "FFFFFFFF";

      const fontArgb = isTh || isSecBanner
        ? "FFFFFFFF"
        : fgCss
        ? normalizeArgb(fgCss, "FF0F172A")
        : "FF0F172A";

      const isBold =
        isTh ||
        isSecBanner ||
        Boolean(cell.querySelector("strong, b")) ||
        /font-weight\s*:\s*(bold|[6-9]00)/i.test(styleAttr);

      for (let c = colCursor; c < colCursor + colspan; c++) {
        const cObj = excelRow.getCell(c);
        cObj.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: fillArgb },
        };
        cObj.font = {
          name: "Cairo",
          size: isTh ? 10.5 : 10.5,
          bold: isBold,
          color: { argb: fontArgb },
        };
        cObj.alignment = {
          vertical: "middle",
          horizontal:
            alignCss === "right" || isSecBanner
              ? "right"
              : alignCss === "left"
              ? "left"
              : "center",
          wrapText: true,
          readingOrder: "rtl",
        };
        cObj.border = {
          top: { style: isTh ? "medium" : "thin", color: { argb: "FF334155" } },
          bottom: { style: isTh ? "medium" : "thin", color: { argb: "FF334155" } },
          left: { style: "thin", color: { argb: "FF475569" } },
          right: { style: "thin", color: { argb: "FF475569" } },
        };
      }

      colCursor += colspan;
    });

    excelRow.height = isSecBanner ? 24 : inThead ? Math.max(28, maxLinesInRow * 16) : Math.max(22, maxLinesInRow * 15);
    if (inThead) {
      headerRowsFinished = excelRow.number;
    }
  });

  // Update frozen split to match exact end of table header
  ws.views = [{ rightToLeft: true, state: "frozen", ySplit: headerRowsFinished }];

  // Apply column widths neatly
  for (let i = 0; i < maxCols; i++) {
    const col = ws.getColumn(i + 1);
    col.width = i === 0 ? 7 : Math.max(colMaxChars[i], 11);
  }

  addOfficialSignatureFooter(ws, maxCols);
}

/**
 * تصدير مهيكل مباشر (Structured Control & Grades Sheet) لبوابة الكنترول بدقة رياضية ومعادلات وتنسيق جامعي رسمي
 */
export async function downloadStructuredExcel(opts: StructuredReportOptions) {
  if (typeof window === "undefined") return;

  const ExcelJSImport = await import("exceljs");
  const ExcelJS = (ExcelJSImport as any).default || ExcelJSImport;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "بوابة الكنترول - قسم التربية الفنية - جامعة قنا";
  workbook.created = new Date();

  const maxCols = Math.max(opts.columns.length, 4);
  const sheetTitle = (opts.title || "كشف الكنترول").replace(/[\\/?*[\]:]/g, " ").trim().slice(0, 28) || "كشف الكنترول";

  const ws = workbook.addWorksheet(sheetTitle, {
    views: [{ rightToLeft: true, state: "frozen", ySplit: 6 }],
    pageSetup: {
      paperSize: 9,
      orientation: opts.orientation || "landscape",
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 },
    },
  });

  const fullCourseLabel = opts.academicYear
    ? `${opts.courseName} — الفرقة: ${opts.academicYear}`
    : opts.courseName;

  addOfficialUniversityHeader(
    ws,
    maxCols,
    fullCourseLabel,
    opts.title,
    opts.subtitle || "",
    opts.instructorName || "........................"
  );

  // Header Row (Row 6)
  const headerTexts = opts.columns.map((c) =>
    c.subHeader ? `${c.header}\n${c.subHeader}` : c.header
  );
  const headerRow = ws.addRow(headerTexts);
  headerRow.height = opts.columns.some((c) => c.subHeader) ? 34 : 26;

  opts.columns.forEach((colSpec, idx) => {
    const cell = headerRow.getCell(idx + 1);
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: colSpec.isTotal ? "FF0F172A" : "FF1E293B" },
    };
    cell.font = {
      name: "Cairo",
      size: 10.5,
      bold: true,
      color: { argb: "FFFFFFFF" },
    };
    cell.alignment = {
      vertical: "middle",
      horizontal: colSpec.align || "center",
      wrapText: true,
      readingOrder: "rtl",
    };
    cell.border = {
      top: { style: "medium", color: { argb: "FF0F172A" } },
      bottom: { style: "medium", color: { argb: "FF0F172A" } },
      left: { style: "thin", color: { argb: "FF475569" } },
      right: { style: "thin", color: { argb: "FF475569" } },
    };
  });

  // Data Rows
  opts.rows.forEach((rowData, rIdx) => {
    const secLabel = opts.sectionRowIndices?.[rIdx];
    if (secLabel) {
      const secRow = ws.addRow([secLabel]);
      ws.mergeCells(secRow.number, 1, secRow.number, maxCols);
      secRow.height = 24;
      for (let c = 1; c <= maxCols; c++) {
        const sc = secRow.getCell(c);
        sc.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F172A" } };
        sc.font = { name: "Cairo", size: 10.5, bold: true, color: { argb: "FFFFFFFF" } };
        sc.alignment = { vertical: "middle", horizontal: "right", readingOrder: "rtl" };
        sc.border = {
          top: { style: "thin", color: { argb: "FF0F172A" } },
          bottom: { style: "thin", color: { argb: "FF0F172A" } },
          left: { style: "thin", color: { argb: "FF0F172A" } },
          right: { style: "thin", color: { argb: "FF0F172A" } },
        };
      }
    }

    const rowValues = opts.columns.map((c) => {
      const v = rowData[c.key];
      if (v === null || v === undefined) return "";
      if (c.isCode) return String(v);
      return v;
    });

    const dataRow = ws.addRow(rowValues);
    dataRow.height = 22;
    const isEven = rIdx % 2 === 1;

    opts.columns.forEach((colSpec, cIdx) => {
      const cell = dataRow.getCell(cIdx + 1);
      const customHint = opts.cellStyles?.[rIdx]?.[colSpec.key];

      if (colSpec.isCode) {
        cell.numFmt = "@";
      } else if (colSpec.numFmt && typeof cell.value === "number") {
        cell.numFmt = colSpec.numFmt;
      }

      const bgArgb = customHint?.bgHex
        ? normalizeArgb("#" + customHint.bgHex.replace(/^#/, ""))
        : colSpec.isTotal
        ? "FFE2E8F0"
        : isEven
        ? "FFF8FAFC"
        : "FFFFFFFF";

      const fgArgb = customHint?.fgHex
        ? normalizeArgb("#" + customHint.fgHex.replace(/^#/, ""))
        : "FF0F172A";

      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: bgArgb },
      };
      cell.font = {
        name: "Cairo",
        size: 10.5,
        bold: Boolean(colSpec.isTotal || customHint?.bold || colSpec.key === "full_name"),
        color: { argb: fgArgb },
      };
      cell.alignment = {
        vertical: "middle",
        horizontal: colSpec.align || "center",
        wrapText: true,
        readingOrder: "rtl",
      };
      cell.border = {
        top: { style: "thin", color: { argb: "FF64748B" } },
        bottom: { style: "thin", color: { argb: "FF64748B" } },
        left: { style: "thin", color: { argb: "FF64748B" } },
        right: { style: "thin", color: { argb: "FF64748B" } },
      };
    });
  });

  // Enable AutoFilter on the main header row if no section banner rows break the filter range
  if (!opts.sectionRowIndices || Object.keys(opts.sectionRowIndices).length === 0) {
    ws.autoFilter = {
      from: { row: 6, column: 1 },
      to: { row: 6, column: opts.columns.length },
    };
  }

  // Column widths
  opts.columns.forEach((colSpec, idx) => {
    ws.getColumn(idx + 1).width = colSpec.width || 14;
  });

  addOfficialSignatureFooter(ws, maxCols);

  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  triggerBlobDownload(blob, sanitizeFileName(opts.filename, "xlsx"));
}

function addOfficialUniversityHeader(
  ws: any,
  maxCols: number,
  courseName: string,
  title: string,
  subtitle: string,
  instructorName: string
) {
  const rightEnd = Math.max(1, Math.floor(maxCols / 3));
  const leftStart = Math.min(maxCols, maxCols - rightEnd + 1);
  const hasCenter = leftStart - rightEnd > 1;

  // Rows 1-3: Official University Header Block
  const r1 = ws.addRow([]);
  const r2 = ws.addRow([]);
  const r3 = ws.addRow([]);
  r1.height = 20;
  r2.height = 22;
  r3.height = 20;

  r1.getCell(1).value = "جامعة قنا — كلية التربية النوعية";
  r2.getCell(1).value = "قسم التربية الفنية";
  r3.getCell(1).value = courseName ? `المقرر: ${courseName}` : "كشف أكاديمي رسمي";

  if (rightEnd > 1) {
    ws.mergeCells(1, 1, 1, rightEnd);
    ws.mergeCells(2, 1, 2, rightEnd);
    ws.mergeCells(3, 1, 3, rightEnd);
  }

  if (hasCenter) {
    const cStart = rightEnd + 1;
    const cEnd = leftStart - 1;
    r1.getCell(cStart).value = title;
    ws.mergeCells(1, cStart, 2, cEnd);
    r3.getCell(cStart).value = subtitle || "";
    ws.mergeCells(3, cStart, 3, cEnd);

    r1.getCell(cStart).font = { name: "Cairo", size: 14, bold: true, color: { argb: "FF0F172A" } };
    r1.getCell(cStart).alignment = { vertical: "middle", horizontal: "center", wrapText: true, readingOrder: "rtl" };
    r3.getCell(cStart).font = { name: "Cairo", size: 9.5, bold: false, color: { argb: "FF334155" } };
    r3.getCell(cStart).alignment = { vertical: "middle", horizontal: "center", wrapText: true, readingOrder: "rtl" };
  }

  if (leftStart <= maxCols && leftStart > rightEnd) {
    r1.getCell(leftStart).value = `أستاذ المقرر: ${instructorName}`;
    r2.getCell(leftStart).value = !hasCenter ? title : (subtitle && !hasCenter ? subtitle : `تاريخ الاستخراج: ${new Date().toLocaleDateString("ar-EG")}`);
    r3.getCell(leftStart).value = hasCenter
      ? `تاريخ الاستخراج: ${new Date().toLocaleDateString("ar-EG")}`
      : subtitle || "";

    if (leftStart < maxCols) {
      ws.mergeCells(1, leftStart, 1, maxCols);
      ws.mergeCells(2, leftStart, 2, maxCols);
      ws.mergeCells(3, leftStart, 3, maxCols);
    }
  }

  for (let rowNum = 1; rowNum <= 3; rowNum++) {
    const row = ws.getRow(rowNum);
    for (let colNum = 1; colNum <= maxCols; colNum++) {
      const c = row.getCell(colNum);
      c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F5F9" } };
      if (!c.font) {
        c.font = { name: "Cairo", size: 10.5, bold: true, color: { argb: "FF0F172A" } };
      }
      if (!c.alignment) {
        c.alignment = {
          vertical: "middle",
          horizontal: colNum <= rightEnd ? "right" : colNum >= leftStart ? "left" : "center",
          wrapText: true,
          readingOrder: "rtl",
        };
      }
      if (rowNum === 3) {
        c.border = { bottom: { style: "medium", color: { argb: "FF0F172A" } } };
      }
    }
  }

  // Row 4: Title strip if narrow table (< 4 cols where center block didn't fit)
  if (!hasCenter) {
    const r4 = ws.addRow([`${title}${subtitle ? " — " + subtitle : ""}`]);
    ws.mergeCells(4, 1, 4, maxCols);
    r4.height = 24;
    r4.getCell(1).font = { name: "Cairo", size: 12, bold: true, color: { argb: "FF0F172A" } };
    r4.getCell(1).alignment = { vertical: "middle", horizontal: "center", wrapText: true, readingOrder: "rtl" };
    const r5 = ws.addRow([]);
    r5.height = 8;
  } else {
    const r4 = ws.addRow([]);
    r4.height = 6;
    const r5 = ws.addRow([]);
    r5.height = 6;
  }
}

function addOfficialSignatureFooter(ws: any, maxCols: number) {
  ws.addRow([]);
  const sigRow = ws.addRow([]);
  sigRow.height = 26;

  const third = Math.max(1, Math.floor(maxCols / 3));
  sigRow.getCell(1).value = "توقيع أستاذ المقرر: ...........................";
  if (third > 1) ws.mergeCells(sigRow.number, 1, sigRow.number, third);

  const midStart = Math.min(maxCols, third + 1);
  const midEnd = Math.min(maxCols, third * 2);
  if (midStart <= maxCols && midStart > third) {
    sigRow.getCell(midStart).value = "رئيس الكنترول / رئيس القسم: ...........................";
    if (midEnd > midStart) ws.mergeCells(sigRow.number, midStart, sigRow.number, midEnd);
  }

  const endStart = Math.min(maxCols, midEnd + 1);
  if (endStart <= maxCols && endStart > midEnd) {
    sigRow.getCell(endStart).value = "يعتمد، عميد الكلية: ...........................";
    if (maxCols > endStart) ws.mergeCells(sigRow.number, endStart, sigRow.number, maxCols);
  }

  for (let c = 1; c <= maxCols; c++) {
    const cell = sigRow.getCell(c);
    cell.font = { name: "Cairo", size: 10, bold: true, color: { argb: "FF1E293B" } };
    cell.alignment = { vertical: "middle", horizontal: "center", readingOrder: "rtl" };
  }
}
