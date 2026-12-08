/**
 * محرك بوابة الكنترول الدقيق:
 * 1) حزمة الدرجات المعتمدة المرسلة من بوابة التقارير (ControlDispatchPackage)
 * 2) قراءة ملف الكنترول الأصلي (.xlsx / .xls / .csv) واكتشاف صف العناوين والأعمدة المدمجة والمعادلات
 * 3) مطابقة الأسماء العربية عالية الدقة (مع توحيد الأسماء المركبة ومنع التداخل بين الأسماء المتشابهة)
 * 4) حقن الدرجات في الخانات المحددة داخل ملف الكنترول الأصلي مع الحفاظ الكامل على التنسيقات والمعادلات
 */

import { formatStudentCode } from "@/lib/students/codeHelper";

export type RoundingMode = "integer" | "half" | "decimal" | "none";

export interface DispatchedGradeField {
  key: string;
  label: string;
  shortLabel: string;
  maxScore: number;
}

export interface DispatchedStudentRecord {
  studentId: string;
  studentCode: string;
  fullName: string;
  section: string;
  isDeprived: boolean;
  isIncomplete: boolean;
  statusLabel: string;
  scores: Record<string, number>;
}

export interface ControlDispatchPackage {
  version: 1;
  courseId: string;
  courseName: string;
  academicYear: string;
  sentAt: string;
  sentBy: string;
  selectedSections: string[];
  roundingMethod: RoundingMode;
  mergeAttendance: boolean;
  maxTotalScore: number;
  availableFields: DispatchedGradeField[];
  students: DispatchedStudentRecord[];
}

export interface ParsedSheetColumn {
  colNumber: number; // 1-based Excel column index
  colLetter: string; // A, B, C...
  headerText: string; // Combined parent + subheader if merged
  sampleValues: string[]; // First 3 non-empty values below header
  hasFormulas: boolean; // Warning guard if column contains Excel formulas (=SUM...)
  formulaExample?: string;
}

export interface ParsedSheetRow {
  excelRowNumber: number; // 1-based Excel row index
  cells: Record<number, string>; // colNumber -> display text
  formulas: Record<number, string>; // colNumber -> formula string if present
}

export interface ParsedSheetInfo {
  name: string;
  index: number;
  totalRows: number;
  maxCols: number;
  suggestedHeaderRow: number;
  suggestedNameCol: number | null;
  suggestedCodeCol: number | null;
  rawPreviewRows: Record<number, Record<number, string>>; // first 30 rows for header row switching
  allRows: ParsedSheetRow[];
}

export interface ParsedControlWorkbook {
  fileName: string;
  fileType: "xlsx" | "xls" | "csv";
  originalBuffer: ArrayBuffer; // Normalized to valid .xlsx buffer if input was .xls/.csv
  sheets: ParsedSheetInfo[];
}

export type MatchConfidenceStatus =
  | "exact_code"
  | "exact"
  | "exact_lineage"
  | "review"
  | "manual"
  | "unmatched";

export interface MatchedControlRow {
  excelRowNumber: number;
  controlIndexLabel: string;
  controlNameRaw: string;
  controlCodeRaw: string;
  controlCanonicalName: string;
  rowKind: "student" | "non_student";
  nonStudentReason?: string;
  status: MatchConfidenceStatus;
  confidence: number; // 0 - 100
  matchedStudentId: string | null;
  reviewConfirmed: boolean;
  matchReason: string;
  manualScoreOverrides?: Record<string, number>; // fieldKey -> overridden score if edited
}

export interface ColumnGradeMapping {
  id: string;
  sourceFieldKey: string; // key from DispatchedGradeField
  targetColNumber: number | null; // 1-based column in uploaded sheet
}

// ============================================================================
// 1. Arabic Canonical Name Normalization & Compound Name Fusion
// ============================================================================

const COMPOUND_SECOND_ALLAH_FIRST_WORDS = new Set([
  "منه",
  "هبه",
  "ايه",
  "نعمه",
  "رحمه",
  "امه",
  "ام",
  "جاد",
  "عطا",
  "عطيه",
  "فرج",
  "فتح",
  "نصر",
  "سعد",
  "رزق",
  "عوض",
  "خلف",
  "حسب",
  "فضل",
  "صنع",
  "عز",
  "نور",
  "سيف",
  "فيض",
  "شكر",
  "حمد",
  "لطف",
]);

export function normalizeArabicToken(rawToken: string): string {
  if (!rawToken) return "";
  let t = rawToken
    // Remove invisible BiDi / zero-width / BOM
    .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u00A0]/g, "")
    // Remove Arabic tashkeel / harakat / Quranic marks / tatweel
    .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g, "")
    // Unify Alef variants
    .replace(/[أإآٱ]/g, "ا")
    // Ta Marbuta -> Ha
    .replace(/ة/g, "ه")
    // Alef Maqsura & Ya Hamza -> Ya
    .replace(/[ىئ]/g, "ي")
    // Waw Hamza -> Waw
    .replace(/ؤ/g, "و")
    // Keep only Arabic/Latin letters
    .replace(/[^ء-يa-zA-Z]/g, "")
    .toLowerCase()
    .trim();

  // Normalize trailing double Ya (e.g. محيي / محيى -> محي, يحيى / يحيي -> يحي)
  if (t.length > 3 && t.endsWith("يي")) {
    t = t.slice(0, -1);
  }
  // Normalize رؤوف -> رووف -> روف
  t = t.replace(/رووف/g, "روف");

  return t;
}

export function canonicalizeArabicName(rawName: string): {
  canonicalFull: string;
  tokens: string[];
} {
  if (!rawName) return { canonicalFull: "", tokens: [] };

  // Strip parenthetical annotations like (تخلفات) [محول] and leading digits/numbering
  const cleaned = String(rawName)
    .replace(/\([^)]*\)/g, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/^[0-9٠-٩\s.\-_/#*]+/, " ")
    .replace(/[،,;:/\\\-_]+/g, " ")
    .trim();

  const rawParts = cleaned
    .split(/\s+/)
    .map(normalizeArabicToken)
    .filter((w) => w.length > 0 && w !== "بن" && w !== "بنت");

  // Fuse compound Egyptian/Arabic names deterministically
  const fused: string[] = [];
  let i = 0;
  while (i < rawParts.length) {
    const cur = rawParts[i];
    const next = i + 1 < rawParts.length ? rawParts[i + 1] : null;

    // 1. عبد + ال... أو عبد + الله (عبد الرحمن -> عبدالرحمن، عبد الله -> عبدالله)
    if (cur === "عبد" && next && (next.startsWith("ال") || next === "الله" || next === "ربه")) {
      fused.push(cur + next);
      i += 2;
      continue;
    }

    // 2. ابو / ابي + الاسم التالي (ابو بكر -> ابوبكر، ابو الحسن -> ابوالحسن، ابو الوفا -> ابوالوفا)
    if ((cur === "ابو" || cur === "ابي") && next) {
      fused.push("ابو" + next);
      i += 2;
      continue;
    }

    // 3. ... + الدين (عز الدين -> عزالدين، نور الدين -> نورالدين، محي الدين -> محيالدين)
    if (next === "الدين" && cur.length >= 2) {
      fused.push(cur + "الدين");
      i += 2;
      continue;
    }

    // 4. ... + الله للأسماء المركبة الشائعة (منة الله، هبة الله، جاد الله، عطا الله، خلف الله، فرج الله...)
    if (next === "الله" && COMPOUND_SECOND_ALLAH_FIRST_WORDS.has(cur)) {
      fused.push(cur + "الله");
      i += 2;
      continue;
    }

    // 5. ام + كلثوم / الخير / السعد / هاشم
    if (cur === "ام" && next) {
      fused.push(cur + next);
      i += 2;
      continue;
    }

    // Also normalize already-fused ابي... -> ابو... if applicable
    if (cur.startsWith("ابي") && cur.length > 5 && cur.slice(3, 5) === "ال") {
      fused.push("ابو" + cur.slice(3));
      i += 1;
      continue;
    }

    fused.push(cur);
    i += 1;
  }

  return {
    canonicalFull: fused.join(" "),
    tokens: fused,
  };
}

function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  const dp = Array.from({ length: a.length + 1 }, (_, idx) => idx);
  for (let j = 1; j <= b.length; j++) {
    let prev = dp[0];
    dp[0] = j;
    for (let i = 1; i <= a.length; i++) {
      const temp = dp[i];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i] = Math.min(dp[i] + 1, dp[i - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[a.length];
}

// Detect footer / summary / repeated-header rows in official control sheets
const NON_STUDENT_KEYWORDS = [
  "اسم الطالب",
  "الاسم",
  "رقم الجلوس",
  "الإجمالي",
  "الاجمالي",
  "المجموع الكلي",
  "نسبة النجاح",
  "نسبه النجاح",
  "عدد الطلاب",
  "عدد الحاضرين",
  "عدد الغائبين",
  "رئيس الكنترول",
  "أستاذ المادة",
  "استاذ الماده",
  "أستاذ المقرر",
  "استاذ المقرر",
  "عميد الكلية",
  "عميد الكليه",
  "وكيل الكلية",
  "رئيس القسم",
  "توقيع",
  "يعتمد",
  "ملاحظات",
];

function classifyControlRow(rawName: string): {
  isStudent: boolean;
  reason?: string;
} {
  const trimmed = (rawName || "").trim();
  if (!trimmed) return { isStudent: false, reason: "صف فارغ" };

  // Pure numbers or symbols are not student names
  if (/^[0-9٠-٩\s.\-_/%+=:]+$/.test(trimmed)) {
    return { isStudent: false, reason: "خلية رقمية / غير نصية" };
  }

  const normCheck = trimmed
    .replace(/[\u064B-\u065F\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .trim();

  for (const kw of NON_STUDENT_KEYWORDS) {
    const normKw = kw.replace(/[أإآ]/g, "ا");
    if (normCheck === normKw || normCheck.startsWith(normKw + " ") || normCheck.startsWith(normKw + ":")) {
      return { isStudent: false, reason: "عنوان أو تذييل جدول" };
    }
  }

  if (/^(سكشن|مجموعه|مجموعة|الفرقه|الفرقة)\s*[0-9٠-٩(]/i.test(normCheck)) {
    return { isStudent: false, reason: "عنوان فاصل للسكشن" };
  }

  const { tokens } = canonicalizeArabicName(trimmed);
  if (tokens.length < 2) {
    return { isStudent: false, reason: "أقل من اسمين" };
  }

  return { isStudent: true };
}

// ============================================================================
// 2. Multi-Tier Zero-Collision Matching Algorithm
// ============================================================================

export function matchControlSheetRows(
  sheetRows: ParsedSheetRow[],
  headerRowNumber: number,
  nameColNumber: number,
  codeColNumber: number | null,
  dispatchedStudents: DispatchedStudentRecord[]
): MatchedControlRow[] {
  // Pre-index dispatched students
  const preparedStudents = dispatchedStudents.map((s) => {
    const { canonicalFull, tokens } = canonicalizeArabicName(s.fullName);
    const normCode = s.studentCode ? formatStudentCode(s.studentCode) : "";
    return {
      record: s,
      canonicalFull,
      tokens,
      normCode,
    };
  });

  // Only inspect rows strictly BELOW the selected header row
  const candidateRows = sheetRows.filter((r) => r.excelRowNumber > headerRowNumber);

  // Prepare initial structures
  const results: MatchedControlRow[] = candidateRows.map((r) => {
    const rawName = (r.cells[nameColNumber] || "").trim();
    const rawCode = codeColNumber ? (r.cells[codeColNumber] || "").trim() : "";
    const indexCell = (r.cells[1] || "").trim();
    const rowCheck = classifyControlRow(rawName);
    const { canonicalFull } = canonicalizeArabicName(rawName);

    return {
      excelRowNumber: r.excelRowNumber,
      controlIndexLabel: indexCell,
      controlNameRaw: rawName,
      controlCodeRaw: rawCode,
      controlCanonicalName: canonicalFull,
      rowKind: rowCheck.isStudent ? "student" : "non_student",
      nonStudentReason: rowCheck.reason,
      status: "unmatched",
      confidence: 0,
      matchedStudentId: null,
      reviewConfirmed: false,
      matchReason: rowCheck.isStudent ? "لم يُعثر على اسم مطابق" : rowCheck.reason || "",
    };
  });

  const claimedStudentIds = new Set<string>();
  const studentRows = results.filter((r) => r.rowKind === "student");

  // --- PASS 1: Exact Student Code Match (when optional code column is provided) ---
  if (codeColNumber) {
    studentRows.forEach((row) => {
      if (!row.controlCodeRaw) return;
      const cCode = formatStudentCode(row.controlCodeRaw);
      if (!cCode) return;

      const codeMatches = preparedStudents.filter(
        (ps) => !claimedStudentIds.has(ps.record.studentId) && ps.normCode && ps.normCode === cCode
      );

      if (codeMatches.length === 1) {
        const candidate = codeMatches[0];
        const rowTokens = canonicalizeArabicName(row.controlNameRaw).tokens;
        // Safety check: verify at least first name or 2 tokens align so a seat-number column isn't confused with student_code!
        const firstTokenAligned =
          rowTokens.length > 0 &&
          candidate.tokens.length > 0 &&
          levenshteinDistance(rowTokens[0], candidate.tokens[0]) <= 1;

        if (firstTokenAligned) {
          claimedStudentIds.add(candidate.record.studentId);
          row.matchedStudentId = candidate.record.studentId;
          row.status = "exact_code";
          row.confidence = 100;
          row.reviewConfirmed = true;
          row.matchReason = "مطابقة مؤكدة بالكود والاسم";
        }
      }
    });
  }

  // --- PASS 2: Exact Full Canonical Name Match (100% unique) ---
  studentRows.forEach((row) => {
    if (row.matchedStudentId || !row.controlCanonicalName) return;

    const exactMatches = preparedStudents.filter(
      (ps) =>
        !claimedStudentIds.has(ps.record.studentId) &&
        ps.canonicalFull === row.controlCanonicalName
    );

    // Also check if another unmatched control row has the exact same canonical name
    const duplicateInControl =
      studentRows.filter(
        (other) => !other.matchedStudentId && other.controlCanonicalName === row.controlCanonicalName
      ).length > 1;

    if (exactMatches.length === 1 && !duplicateInControl) {
      const target = exactMatches[0];
      claimedStudentIds.add(target.record.studentId);
      row.matchedStudentId = target.record.studentId;
      row.status = "exact";
      row.confidence = 100;
      row.reviewConfirmed = true;
      row.matchReason = "مطابقة تامة للاسم";
    }
  });

  // --- PASS 3: Strict Lineage Prefix Match (e.g. 4-name DB vs 5-name Official Sheet, >= 3 tokens, 100% unique in BOTH lists) ---
  const remainingControlTokensMap = new Map<MatchedControlRow, string[]>();
  studentRows.forEach((row) => {
    if (!row.matchedStudentId) {
      remainingControlTokensMap.set(row, canonicalizeArabicName(row.controlNameRaw).tokens);
    }
  });

  studentRows.forEach((row) => {
    if (row.matchedStudentId) return;
    const rowTokens = remainingControlTokensMap.get(row) || [];
    if (rowTokens.length < 3) return;

    const prefixCandidates = preparedStudents.filter((ps) => {
      if (claimedStudentIds.has(ps.record.studentId)) return false;
      if (ps.tokens.length < 3) return false;
      const minLen = Math.min(rowTokens.length, ps.tokens.length);
      if (minLen < 3) return false;
      for (let k = 0; k < minLen; k++) {
        if (rowTokens[k] !== ps.tokens[k]) return false;
      }
      return true;
    });

    if (prefixCandidates.length === 1) {
      const candidate = prefixCandidates[0];
      const sharedLen = Math.min(rowTokens.length, candidate.tokens.length);

      // Bidirectional uniqueness guard: ensure NO other unclaimed control row also matches candidate on `sharedLen` tokens
      const otherControlCollision = studentRows.some((other) => {
        if (other === row || other.matchedStudentId) return false;
        const oTokens = remainingControlTokensMap.get(other) || [];
        if (oTokens.length < sharedLen) return false;
        for (let k = 0; k < sharedLen; k++) {
          if (oTokens[k] !== candidate.tokens[k]) return false;
        }
        return true;
      });

      if (!otherControlCollision) {
        claimedStudentIds.add(candidate.record.studentId);
        row.matchedStudentId = candidate.record.studentId;
        // 4+ identical tokens is 98% rock-solid; 3 identical unique tokens is 94%
        if (sharedLen >= 4) {
          row.status = "exact_lineage";
          row.confidence = 98;
          row.reviewConfirmed = true;
          row.matchReason = `مطابقة رباعية تامة (${sharedLen} أسماء متطابقة)`;
        } else {
          row.status = "review";
          row.confidence = 93;
          row.reviewConfirmed = false;
          row.matchReason = "مطابقة ثلاثية (تحتاج نقرة تأكيد)";
        }
      }
    }
  });

  // --- PASS 4: High-Precision Typo / Orthographic Fuzzy Match (Flagged as 'review' for explicit confirmation) ---
  studentRows.forEach((row) => {
    if (row.matchedStudentId) return;
    const rowTokens = canonicalizeArabicName(row.controlNameRaw).tokens;
    if (rowTokens.length < 3) return;

    let bestCandidate: (typeof preparedStudents)[number] | null = null;
    let bestScore = 0;
    let secondBestScore = 0;

    for (const ps of preparedStudents) {
      if (claimedStudentIds.has(ps.record.studentId)) continue;
      if (ps.tokens.length < 3) continue;

      const minLen = Math.min(rowTokens.length, ps.tokens.length);
      // First name (given name) must be identical or at most 1 edit away
      const firstDist = levenshteinDistance(rowTokens[0], ps.tokens[0]);
      if (firstDist > 1) continue;

      let totalDist = 0;
      let exactTokenMatches = 0;
      let maxSingleTokenDist = 0;

      for (let k = 0; k < minLen; k++) {
        const d = levenshteinDistance(rowTokens[k], ps.tokens[k]);
        totalDist += d;
        if (d === 0) exactTokenMatches++;
        if (d > maxSingleTokenDist) maxSingleTokenDist = d;
      }

      // Strict acceptance: at most 2 character edits total across minLen>=3 tokens, and at least (minLen - 1) exact tokens
      if (totalDist <= 2 && maxSingleTokenDist <= 2 && exactTokenMatches >= minLen - 1) {
        const totalChars = rowTokens.slice(0, minLen).join("").length || 1;
        const sim = Math.round(((totalChars - totalDist) / totalChars) * 100);
        if (sim > bestScore) {
          secondBestScore = bestScore;
          bestScore = sim;
          bestCandidate = ps;
        } else if (sim > secondBestScore) {
          secondBestScore = sim;
        }
      }
    }

    // Require clear margin over any second candidate so ambiguous names are never auto-suggested blindly
    if (bestCandidate && bestScore >= 86 && bestScore - secondBestScore >= 4) {
      claimedStudentIds.add(bestCandidate.record.studentId);
      row.matchedStudentId = bestCandidate.record.studentId;
      row.status = "review";
      row.confidence = Math.min(92, bestScore);
      row.reviewConfirmed = false;
      row.matchReason = "تشابه إملائي قوي — يرجى التأكيد";
    }
  });

  return results;
}

// ============================================================================
// 3. Reading Official Control Workbook (.xlsx / .xls / .csv) & Column Extraction
// ============================================================================

export function excelColNumberToLetter(colNum: number): string {
  let n = colNum;
  let letter = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    letter = String.fromCharCode(65 + rem) + letter;
    n = Math.floor((n - 1) / 26);
  }
  return letter || "A";
}

function extractExcelCellText(cell: any): { text: string; formula?: string } {
  if (!cell || cell.value === null || cell.value === undefined) {
    return { text: "" };
  }
  const val = cell.value;
  if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
    return { text: String(val).trim() };
  }
  if (val instanceof Date) {
    return { text: val.toISOString().split("T")[0] };
  }
  if (typeof val === "object") {
    // Formula cell: { formula: 'SUM(E8:G8)', result: 35 }
    if ("formula" in val || "sharedFormula" in val) {
      const fStr = val.formula ? `=${val.formula}` : "=FORMULA";
      const resText =
        val.result !== undefined && val.result !== null && typeof val.result !== "object"
          ? String(val.result).trim()
          : "";
      return { text: resText, formula: fStr };
    }
    // RichText cell: { richText: [{ text: '...' }] }
    if (Array.isArray(val.richText)) {
      return {
        text: val.richText
          .map((rt: any) => rt?.text || "")
          .join("")
          .trim(),
      };
    }
    if ("text" in val && typeof val.text === "string") {
      return { text: val.text.trim() };
    }
  }
  return { text: String(val).trim() };
}

export async function parseUploadedControlFile(file: File): Promise<ParsedControlWorkbook> {
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  const ExcelJSImport = await import("exceljs");
  const ExcelJS = (ExcelJSImport as any).default || ExcelJSImport;

  let normalizedBuffer: ArrayBuffer;
  let fileType: "xlsx" | "xls" | "csv" = "xlsx";

  if (ext === "csv") {
    fileType = "csv";
    const text = await file.text();
    const Papa = (await import("papaparse")).default;
    const parsed = Papa.parse<string[]>(text, { skipEmptyLines: false });
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("كشف الكنترول", { views: [{ rightToLeft: true }] });
    (parsed.data || []).forEach((rowArr) => {
      if (Array.isArray(rowArr)) ws.addRow(rowArr);
    });
    const out = await wb.xlsx.writeBuffer();
    normalizedBuffer = out instanceof ArrayBuffer ? out : out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
  } else if (ext === "xls") {
    fileType = "xls";
    const rawBuf = await file.arrayBuffer();
    const XLSX = await import("xlsx");
    const legacyWb = XLSX.read(rawBuf, { type: "array" });
    // Convert via SheetJS to clean OOXML .xlsx ArrayBuffer so ExcelJS handles everything uniformly!
    const xlsxArray: ArrayBuffer = XLSX.write(legacyWb, { bookType: "xlsx", type: "array" });
    normalizedBuffer = xlsxArray;
  } else {
    fileType = "xlsx";
    normalizedBuffer = await file.arrayBuffer();
  }

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(normalizedBuffer);

  const sheets: ParsedSheetInfo[] = [];

  workbook.worksheets.forEach((ws: any, idx: number) => {
    if (ws.state === "veryHidden") return;

    const totalRows = ws.rowCount || 0;
    let maxCols = Math.min(Math.max(ws.columnCount || 0, 1), 80);

    const allRows: ParsedSheetRow[] = [];
    const rawPreviewRows: Record<number, Record<number, string>> = {};

    for (let rNum = 1; rNum <= totalRows; rNum++) {
      const row = ws.getRow(rNum);
      const cells: Record<number, string> = {};
      const formulas: Record<number, string> = {};
      let hasAnyValue = false;

      const rowMaxCol = Math.min(Math.max(row.cellCount || 0, maxCols), 80);
      if (rowMaxCol > maxCols) maxCols = rowMaxCol;

      for (let cNum = 1; cNum <= rowMaxCol; cNum++) {
        const cell = row.getCell(cNum);
        // If merged, read master value for header detection, while preserving column position
        const targetCell = cell.isMerged && cell.master ? cell.master : cell;
        const { text, formula } = extractExcelCellText(targetCell);
        if (text) {
          cells[cNum] = text;
          hasAnyValue = true;
        }
        const ownFormula = extractExcelCellText(cell).formula;
        if (ownFormula) {
          formulas[cNum] = ownFormula;
          hasAnyValue = true;
        }
      }

      if (rNum <= 30) {
        rawPreviewRows[rNum] = cells;
      }
      if (hasAnyValue) {
        allRows.push({ excelRowNumber: rNum, cells, formulas });
      }
    }

    if (allRows.length === 0) return;

    // Auto-detect Header Row (scan first 25 rows for highest header keyword score)
    const suggestedHeaderRow = detectBestHeaderRow(rawPreviewRows, maxCols);
    const cols = buildColumnsForHeaderRow(allRows, rawPreviewRows, suggestedHeaderRow, maxCols);
    const { nameCol, codeCol } = detectLikelyNameAndCodeColumns(cols, allRows, suggestedHeaderRow);

    sheets.push({
      name: ws.name || `ورقة ${idx + 1}`,
      index: idx,
      totalRows,
      maxCols,
      suggestedHeaderRow,
      suggestedNameCol: nameCol,
      suggestedCodeCol: codeCol,
      rawPreviewRows,
      allRows,
    });
  });

  if (sheets.length === 0) {
    throw new Error("لم يتم العثور على أي بيانات مقروءة داخل الملف المرفوع.");
  }

  return {
    fileName: file.name,
    fileType,
    originalBuffer: normalizedBuffer,
    sheets,
  };
}

function detectBestHeaderRow(
  previewRows: Record<number, Record<number, string>>,
  maxCols: number
): number {
  let bestRow = 1;
  let bestScore = -1;

  const HEADER_KEYWORDS = [
    { kw: "اسم الطالب", weight: 12 },
    { kw: "الاسم", weight: 9 },
    { kw: "أسم الطالب", weight: 12 },
    { kw: "اسم", weight: 5 },
    { kw: "رقم الجلوس", weight: 8 },
    { kw: "كود الطالب", weight: 8 },
    { kw: "الكود", weight: 6 },
    { kw: "مسلسل", weight: 5 },
    { kw: "اعمال السنه", weight: 9 },
    { kw: "أعمال السنة", weight: 9 },
    { kw: "اعمال سنة", weight: 8 },
    { kw: "العملي", weight: 5 },
    { kw: "التحريري", weight: 5 },
    { kw: "المجموع", weight: 5 },
    { kw: "السكشن", weight: 5 },
  ];

  for (let r = 1; r <= 25; r++) {
    const cells = previewRows[r];
    if (!cells) continue;
    const distinctValues = new Set<string>();
    let score = 0;

    for (let c = 1; c <= maxCols; c++) {
      const val = (cells[c] || "").trim();
      if (!val) continue;
      distinctValues.add(val);

      const normVal = val.replace(/[أإآ]/g, "ا").replace(/ة/g, "ه");
      if (normVal === "م" || normVal === "#") score += 4;

      for (const hk of HEADER_KEYWORDS) {
        const normKw = hk.kw.replace(/[أإآ]/g, "ا").replace(/ة/g, "ه");
        if (normVal.includes(normKw)) {
          score += hk.weight;
        }
      }
    }

    // Bonus for having multiple distinct non-empty columns (typical table header vs single merged banner)
    score += Math.min(distinctValues.size, 10) * 1.5;

    // Prefer the sub-header row in 2-level merged headers if row r+1 also has strong subheaders (like أعمال السنة | تحريري)
    if (score > bestScore) {
      bestScore = score;
      bestRow = r;
    } else if (score >= bestScore - 3 && score >= 10 && r === bestRow + 1) {
      // Subheader row right below main header row!
      bestRow = r;
    }
  }

  return bestRow;
}

export function buildColumnsForHeaderRow(
  allRows: ParsedSheetRow[],
  previewRows: Record<number, Record<number, string>>,
  headerRowNumber: number,
  maxCols: number
): ParsedSheetColumn[] {
  const headerCells = previewRows[headerRowNumber] || {};
  const parentCells = headerRowNumber > 1 ? previewRows[headerRowNumber - 1] || {} : {};
  const dataRows = allRows.filter((r) => r.excelRowNumber > headerRowNumber);

  const cols: ParsedSheetColumn[] = [];

  for (let c = 1; c <= maxCols; c++) {
    const hText = (headerCells[c] || "").trim();
    const pText = (parentCells[c] || "").trim();

    // Check if column has any content in header or data rows
    const sampleValues: string[] = [];
    let hasFormulas = false;
    let formulaExample: string | undefined;
    let nonEmptyCount = 0;

    for (const dr of dataRows) {
      if (dr.formulas[c]) {
        hasFormulas = true;
        if (!formulaExample) formulaExample = dr.formulas[c];
      }
      const v = (dr.cells[c] || "").trim();
      if (v) {
        nonEmptyCount++;
        if (sampleValues.length < 3) sampleValues.push(v);
      }
    }

    if (!hText && !pText && nonEmptyCount === 0 && !hasFormulas) {
      continue;
    }

    // Combine parent merged group header + subheader cleanly if different and parent isn't a huge full-sheet banner
    let combinedHeader = hText;
    if (pText && pText !== hText) {
      // Check how many columns share pText (if > 8 cols, it's probably a sheet title banner, not a subject group)
      let pSpan = 0;
      for (let k = 1; k <= maxCols; k++) {
        if ((parentCells[k] || "").trim() === pText) pSpan++;
      }
      if (pSpan <= 8) {
        combinedHeader = hText ? `${pText} — ${hText}` : pText;
      }
    }

    const colLetter = excelColNumberToLetter(c);
    cols.push({
      colNumber: c,
      colLetter,
      headerText: combinedHeader || `عمود ${colLetter}`,
      sampleValues,
      hasFormulas,
      formulaExample,
    });
  }

  return cols;
}

export function detectLikelyNameAndCodeColumns(
  columns: ParsedSheetColumn[],
  allRows: ParsedSheetRow[],
  headerRowNumber: number
): { nameCol: number | null; codeCol: number | null } {
  let bestNameCol: number | null = null;
  let bestNameScore = -1;

  let bestCodeCol: number | null = null;
  let bestCodeScore = -1;

  const dataRows = allRows.filter((r) => r.excelRowNumber > headerRowNumber).slice(0, 25);

  for (const col of columns) {
    const hNorm = col.headerText.replace(/[أإآ]/g, "ا").replace(/ة/g, "ه");
    let nameScore = 0;
    let codeScore = 0;

    if (hNorm.includes("اسم الطالب") || hNorm === "الاسم" || hNorm.endsWith("— الاسم")) {
      nameScore += 30;
    } else if (hNorm.includes("اسم")) {
      nameScore += 18;
    }

    if (hNorm.includes("كود الطالب") || hNorm === "الكود" || hNorm === "كود") {
      codeScore += 30;
    }

    // Inspect sample data cells to confirm Arabic multi-word student names!
    for (const dr of dataRows) {
      const cellVal = (dr.cells[col.colNumber] || "").trim();
      if (!cellVal) continue;
      const { tokens } = canonicalizeArabicName(cellVal);
      if (tokens.length >= 3) nameScore += 4;
      else if (tokens.length === 2) nameScore += 1;
    }

    if (nameScore > bestNameScore && nameScore >= 12) {
      bestNameScore = nameScore;
      bestNameCol = col.colNumber;
    }
    if (codeScore > bestCodeScore && codeScore >= 20) {
      bestCodeScore = codeScore;
      bestCodeCol = col.colNumber;
    }
  }

  return { nameCol: bestNameCol, codeCol: bestCodeCol };
}

// ============================================================================
// 4. In-Place Grade Injection into the Original Uploaded Workbook
// ============================================================================

export interface InjectControlWorkbookOptions {
  originalBuffer: ArrayBuffer;
  originalFileName: string;
  sheetIndex: number;
  matchedRows: MatchedControlRow[];
  dispatchedStudents: DispatchedStudentRecord[];
  mappings: ColumnGradeMapping[];
  includeUnconfirmedReviews: boolean;
  unmatchedPolicy: "leave_unchanged" | "write_zero";
}

export async function injectGradesAndDownloadWorkbook(
  opts: InjectControlWorkbookOptions
): Promise<{ writtenRowsCount: number; writtenCellsCount: number; outputFileName: string }> {
  const validMappings = opts.mappings.filter(
    (m) => m.sourceFieldKey && m.targetColNumber && m.targetColNumber > 0
  );
  if (validMappings.length === 0) {
    throw new Error("يرجى اختيار عمود واحد على الأقل في ملف الكنترول لإنزال الدرجات فيه.");
  }

  const ExcelJSImport = await import("exceljs");
  const ExcelJS = (ExcelJSImport as any).default || ExcelJSImport;

  // Clone buffer so originalBuffer in React state stays 100% pristine for re-runs
  const clonedBuffer = opts.originalBuffer.slice(0);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(clonedBuffer);

  // Ensure Excel writes <calcPr fullCalcOnLoad="1"/> into xl/workbook.xml
  if (!workbook.calcProperties) {
    workbook.calcProperties = {};
  }
  workbook.calcProperties.fullCalcOnLoad = true;

  const ws = workbook.worksheets[opts.sheetIndex];
  if (!ws) {
    throw new Error("تعذر الوصول إلى ورقة العمل المحددة داخل ملف الكنترول.");
  }

  const clearStaleFormulaCacheInSheet = (sheet: any) => {
    sheet.eachRow({ includeEmpty: false }, (r: any) => {
      r.eachCell({ includeEmpty: false }, (c: any) => {
        if (c.value && typeof c.value === "object" && ("formula" in c.value || "sharedFormula" in c.value)) {
          const nextFormulaVal = { ...c.value };
          delete nextFormulaVal.result;
          c.value = nextFormulaVal;
        }
      });
    });
  };

  const studentById = new Map<string, DispatchedStudentRecord>();
  opts.dispatchedStudents.forEach((s) => studentById.set(s.studentId, s));

  let writtenRowsCount = 0;
  let writtenCellsCount = 0;

  for (const row of opts.matchedRows) {
    if (row.rowKind !== "student") continue;

    const isApprovedMatch =
      Boolean(row.matchedStudentId) &&
      (row.status === "exact" ||
        row.status === "exact_code" ||
        row.status === "exact_lineage" ||
        row.status === "manual" ||
        (row.status === "review" && (row.reviewConfirmed || opts.includeUnconfirmedReviews)));

    if (isApprovedMatch && row.matchedStudentId) {
      const studentRec = studentById.get(row.matchedStudentId);
      if (!studentRec) continue;

      const excelRow = ws.getRow(row.excelRowNumber);
      let rowTouched = false;

      for (const mapping of validMappings) {
        const colNum = mapping.targetColNumber!;
        const overrideScore = row.manualScoreOverrides?.[mapping.sourceFieldKey];
        const rawScore =
          overrideScore !== undefined
            ? overrideScore
            : studentRec.scores[mapping.sourceFieldKey];

        if (rawScore === undefined || rawScore === null || Number.isNaN(Number(rawScore))) {
          continue;
        }

        const cell = excelRow.getCell(colNum);
        const writeCell = cell.isMerged && cell.master ? cell.master : cell;
        writeCell.value = Number(rawScore);
        writtenCellsCount++;
        rowTouched = true;
      }

      if (rowTouched) writtenRowsCount++;
    } else if (opts.unmatchedPolicy === "write_zero") {
      const excelRow = ws.getRow(row.excelRowNumber);
      for (const mapping of validMappings) {
        const colNum = mapping.targetColNumber!;
        const cell = excelRow.getCell(colNum);
        const writeCell = cell.isMerged && cell.master ? cell.master : cell;
        writeCell.value = 0;
        writtenCellsCount++;
      }
      writtenRowsCount++;
    }
  }

  // Clear any stale cached formula values (<v>) across the worksheet so Excel Protected View / Mobile / Calc immediately compute fresh totals!
  if (writtenCellsCount > 0) {
    clearStaleFormulaCacheInSheet(ws);
  }

  const outBuffer = await workbook.xlsx.writeBuffer();
  const baseName = opts.originalFileName.replace(/\.(xlsx|xls|csv)$/i, "").trim();
  const outputFileName = `${baseName}_مرصود.xlsx`;

  if (typeof window !== "undefined") {
    const blob = new Blob([outBuffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = outputFileName;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      if (document.body.contains(a)) document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 1500);
  }

  return { writtenRowsCount, writtenCellsCount, outputFileName };
}
