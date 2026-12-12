"use client";

import { useEffect, useMemo, useRef, useState, use } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  Info,
  Link2,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Trash2,
  Upload,
  UserCheck,
  UserX,
} from "lucide-react";
import { supabase } from "@/lib/core/supabase";
import {
  buildColumnsForHeaderRow,
  ColumnGradeMapping,
  ControlDispatchPackage,
  detectLikelyNameAndCodeColumns,
  DispatchedStudentRecord,
  injectGradesAndDownloadWorkbook,
  matchControlSheetRows,
  MatchedControlRow,
  ParsedControlWorkbook,
  parseUploadedControlFile,
} from "@/lib/courses/controlSheetEngine";
import {
  downloadStructuredExcel,
  downloadWordFromHtml,
  ExcelColumnSpec,
} from "@/lib/courses/exportReportFiles";

export default function ControlPage({ params }: { params: Promise<{ id: string }> }) {
  const router = useRouter();
  const resolvedParams = use(params);
  const courseId = resolvedParams.id;
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [loading, setLoading] = useState(true);
  const [course, setCourse] = useState<any>(null);
  const [savedPackage, setSavedPackage] = useState<ControlDispatchPackage | null>(null);
  const [showSavedPreview, setShowSavedPreview] = useState(false);

  // Uploaded Official Control Workbook State
  const [parsingFile, setParsingFile] = useState(false);
  const [parseError, setParseError] = useState<string>("");
  const [workbookData, setWorkbookData] = useState<ParsedControlWorkbook | null>(null);
  const [selectedSheetIdx, setSelectedSheetIdx] = useState<number>(0);
  const [headerRowNumber, setHeaderRowNumber] = useState<number>(1);
  const [nameColNumber, setNameColNumber] = useState<number | null>(null);
  const [codeColNumber, setCodeColNumber] = useState<number | null>(null);

  // Grade -> Column Mappings
  const [mappings, setMappings] = useState<ColumnGradeMapping[]>([
    { id: "map_1", sourceFieldKey: "final_total", targetColNumber: null },
  ]);
  const [unmatchedPolicy, setUnmatchedPolicy] = useState<"leave_unchanged" | "write_zero">(
    "leave_unchanged"
  );

  // Matching Results & Review Table State
  const [matchedRows, setMatchedRows] = useState<MatchedControlRow[]>([]);
  const [matchSearch, setMatchSearch] = useState<string>("");
  const [matchFilter, setMatchFilter] = useState<
    "all_students" | "confirmed" | "needs_review" | "unmatched"
  >("all_students");
  const [showMissingFromSheet, setShowMissingFromSheet] = useState<boolean>(false);

  // Export State
  const [downloadingControl, setDownloadingControl] = useState(false);
  const [downloadDoneInfo, setDownloadDoneInfo] = useState<string>("");

  useEffect(() => {
    loadSavedControlPackage();
  }, [courseId]);

  const loadSavedControlPackage = async () => {
    setLoading(true);
    // Instant local cache fallback first
    if (typeof window !== "undefined") {
      try {
        const localPkg = localStorage.getItem(`control_dispatch_${courseId}`);
        if (localPkg) {
          const parsed = JSON.parse(localPkg);
          if (parsed && Array.isArray(parsed.students)) {
            setSavedPackage(parsed);
          }
        }
      } catch {}
    }

    try {
      const { data: courseData } = await supabase
        .from("courses")
        .select("*")
        .eq("id", courseId)
        .single();

      if (courseData) {
        setCourse(courseData);
        const cloudPkg = courseData.custom_week_names?.__control_dispatch__;
        if (cloudPkg && Array.isArray(cloudPkg.students)) {
          setSavedPackage(cloudPkg);
          if (typeof window !== "undefined") {
            try {
              localStorage.setItem(`control_dispatch_${courseId}`, JSON.stringify(cloudPkg));
            } catch {}
          }
        }
      }
    } catch (e) {
      console.error("Failed loading saved control package:", e);
    } finally {
      setLoading(false);
    }
  };

  // Current active sheet
  const activeSheet = useMemo(() => {
    if (!workbookData) return null;
    return workbookData.sheets[selectedSheetIdx] || workbookData.sheets[0] || null;
  }, [workbookData, selectedSheetIdx]);

  // Columns built dynamically for the active sheet & chosen header row
  const sheetColumns = useMemo(() => {
    if (!activeSheet) return [];
    return buildColumnsForHeaderRow(
      activeSheet.allRows,
      activeSheet.rawPreviewRows,
      headerRowNumber,
      activeSheet.maxCols
    );
  }, [activeSheet, headerRowNumber]);

  // Auto-detect likely target grade column (e.g. "أعمال السنة" / "اعمال السنه") when sheet loads
  const autoDetectTargetGradeCol = (
    cols: ReturnType<typeof buildColumnsForHeaderRow>,
    excludeNameCol: number | null,
    excludeCodeCol: number | null
  ): number | null => {
    for (const c of cols) {
      if (c.colNumber === excludeNameCol || c.colNumber === excludeCodeCol) continue;
      if (c.hasFormulas) continue;
      const norm = c.headerText.replace(/[أإآ]/g, "ا").replace(/ة/g, "ه");
      if (
        norm.includes("اعمال السنه") ||
        norm.includes("اعمال سنه") ||
        norm.includes("درجه اعمال")
      ) {
        return c.colNumber;
      }
    }
    return null;
  };

  const handleFileUpload = async (file: File) => {
    setParsingFile(true);
    setParseError("");
    setDownloadDoneInfo("");
    try {
      const parsed = await parseUploadedControlFile(file);
      const firstSheet = parsed.sheets[0];
      setWorkbookData(parsed);
      setSelectedSheetIdx(0);
      setHeaderRowNumber(firstSheet.suggestedHeaderRow);
      setNameColNumber(firstSheet.suggestedNameCol);
      setCodeColNumber(firstSheet.suggestedCodeCol);

      const cols = buildColumnsForHeaderRow(
        firstSheet.allRows,
        firstSheet.rawPreviewRows,
        firstSheet.suggestedHeaderRow,
        firstSheet.maxCols
      );
      const guessedTarget = autoDetectTargetGradeCol(
        cols,
        firstSheet.suggestedNameCol,
        firstSheet.suggestedCodeCol
      );

      const defaultField = savedPackage?.availableFields?.[0]?.key || "final_total";
      setMappings([{ id: "map_1", sourceFieldKey: defaultField, targetColNumber: guessedTarget }]);
    } catch (err: any) {
      console.error("Control file parse failed:", err);
      setParseError(
        err?.message ||
          "تعذر قراءة ملف الكنترول. يرجى التأكد من أن الملف بصيغة Excel (.xlsx أو .xls) أو CSV سليم."
      );
    } finally {
      setParsingFile(false);
    }
  };

  const handleSheetChange = (newIdx: number) => {
    if (!workbookData) return;
    const targetSheet = workbookData.sheets[newIdx];
    if (!targetSheet) return;
    setSelectedSheetIdx(newIdx);
    setHeaderRowNumber(targetSheet.suggestedHeaderRow);
    setNameColNumber(targetSheet.suggestedNameCol);
    setCodeColNumber(targetSheet.suggestedCodeCol);

    const cols = buildColumnsForHeaderRow(
      targetSheet.allRows,
      targetSheet.rawPreviewRows,
      targetSheet.suggestedHeaderRow,
      targetSheet.maxCols
    );
    const guessedTarget = autoDetectTargetGradeCol(
      cols,
      targetSheet.suggestedNameCol,
      targetSheet.suggestedCodeCol
    );
    setMappings((prev) =>
      prev.map((m, idx) => (idx === 0 ? { ...m, targetColNumber: guessedTarget } : { ...m, targetColNumber: null }))
    );
  };

  const handleHeaderRowChange = (newHeaderRow: number) => {
    setHeaderRowNumber(newHeaderRow);
    if (!activeSheet) return;
    const cols = buildColumnsForHeaderRow(
      activeSheet.allRows,
      activeSheet.rawPreviewRows,
      newHeaderRow,
      activeSheet.maxCols
    );
    const { nameCol, codeCol } = detectLikelyNameAndCodeColumns(
      cols,
      activeSheet.allRows,
      newHeaderRow
    );
    if (nameCol) setNameColNumber(nameCol);
    setCodeColNumber(codeCol);
  };

  // Re-run intelligent Arabic name matching whenever sheet, header row, name/code column, or savedPackage changes
  useEffect(() => {
    if (!activeSheet || !savedPackage || !nameColNumber) {
      setMatchedRows([]);
      return;
    }
    const computed = matchControlSheetRows(
      activeSheet.allRows,
      headerRowNumber,
      nameColNumber,
      codeColNumber,
      savedPackage.students
    );
    setMatchedRows(computed);
  }, [activeSheet, savedPackage, headerRowNumber, nameColNumber, codeColNumber]);

  const studentMapById = useMemo(() => {
    const map = new Map<string, DispatchedStudentRecord>();
    (savedPackage?.students || []).forEach((s) => map.set(s.studentId, s));
    return map;
  }, [savedPackage]);

  // Compute live matching statistics
  const matchStats = useMemo(() => {
    const studentRows = matchedRows.filter((r) => r.rowKind === "student");
    const confirmedRows = studentRows.filter(
      (r) =>
        r.matchedStudentId &&
        (r.status === "exact" ||
          r.status === "exact_code" ||
          r.status === "exact_lineage" ||
          r.status === "manual" ||
          (r.status === "review" && r.reviewConfirmed))
    );
    const pendingReviewRows = studentRows.filter(
      (r) => r.matchedStudentId && r.status === "review" && !r.reviewConfirmed
    );
    const unmatchedRows = studentRows.filter((r) => !r.matchedStudentId);

    const linkedIds = new Set<string>();
    studentRows.forEach((r) => {
      if (r.matchedStudentId) linkedIds.add(r.matchedStudentId);
    });

    const missingFromControlSheet = (savedPackage?.students || []).filter(
      (s) => !linkedIds.has(s.studentId)
    );

    return {
      totalControlStudents: studentRows.length,
      confirmedCount: confirmedRows.length,
      pendingReviewCount: pendingReviewRows.length,
      unmatchedCount: unmatchedRows.length,
      missingFromControlSheet,
    };
  }, [matchedRows, savedPackage]);

  // Manual Link / Confirm / Unlink handlers
  const handleManualAssignStudent = (excelRowNum: number, newStudentId: string) => {
    setMatchedRows((prev) =>
      prev.map((row) => {
        // Prevent duplicate assignment: if another row had this student manually/fuzzily, free it
        if (row.excelRowNumber !== excelRowNum && newStudentId && row.matchedStudentId === newStudentId) {
          return {
            ...row,
            matchedStudentId: null,
            status: "unmatched",
            confidence: 0,
            reviewConfirmed: false,
            matchReason: "تم نقل الربط لصف آخر يدوياً",
          };
        }
        if (row.excelRowNumber !== excelRowNum) return row;

        if (!newStudentId) {
          return {
            ...row,
            matchedStudentId: null,
            status: "unmatched",
            confidence: 0,
            reviewConfirmed: false,
            matchReason: "تم إلغاء الربط يدوياً",
          };
        }

        return {
          ...row,
          matchedStudentId: newStudentId,
          status: "manual",
          confidence: 100,
          reviewConfirmed: true,
          matchReason: "ربط يدوي معتمد",
        };
      })
    );
  };

  const handleConfirmSingleReview = (excelRowNum: number) => {
    setMatchedRows((prev) =>
      prev.map((r) =>
        r.excelRowNumber === excelRowNum
          ? { ...r, reviewConfirmed: true, matchReason: "تم تأكيد المطابقة" }
          : r
      )
    );
  };

  const handleConfirmAllReviews = () => {
    setMatchedRows((prev) =>
      prev.map((r) =>
        r.rowKind === "student" && r.status === "review" && r.matchedStudentId
          ? { ...r, reviewConfirmed: true, matchReason: "تم تأكيد المطابقة" }
          : r
      )
    );
  };

  const handleOverrideScore = (excelRowNum: number, fieldKey: string, valStr: string) => {
    const parsed = valStr.trim() === "" ? undefined : Number(valStr);
    setMatchedRows((prev) =>
      prev.map((r) => {
        if (r.excelRowNumber !== excelRowNum) return r;
        const nextOverrides = { ...(r.manualScoreOverrides || {}) };
        if (parsed === undefined || Number.isNaN(parsed)) {
          delete nextOverrides[fieldKey];
        } else {
          nextOverrides[fieldKey] = parsed;
        }
        return { ...r, manualScoreOverrides: nextOverrides };
      })
    );
  };

  // Filtered table rows for review
  const displayedMatchedRows = useMemo(() => {
    const q = matchSearch.trim().toLowerCase();
    return matchedRows
      .filter((r) => r.rowKind === "student")
      .filter((r) => {
        const isConfirmed =
          Boolean(r.matchedStudentId) &&
          (r.status !== "review" || r.reviewConfirmed);
        const isPending = Boolean(r.matchedStudentId) && r.status === "review" && !r.reviewConfirmed;
        const isUnmatched = !r.matchedStudentId;

        if (matchFilter === "confirmed" && !isConfirmed) return false;
        if (matchFilter === "needs_review" && !isPending) return false;
        if (matchFilter === "unmatched" && !isUnmatched) return false;

        if (q) {
          const matchedStu = r.matchedStudentId ? studentMapById.get(r.matchedStudentId) : null;
          const hay = `${r.controlNameRaw} ${r.controlCodeRaw} ${matchedStu?.fullName || ""} ${
            matchedStu?.studentCode || ""
          }`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
  }, [matchedRows, matchFilter, matchSearch, studentMapById]);

  // Execute injection into original Control Excel file
  const handleDownloadInjectedControlSheet = async () => {
    if (!workbookData || !savedPackage) return;

    const validMappings = mappings.filter((m) => m.sourceFieldKey && m.targetColNumber);
    if (validMappings.length === 0) {
      alert("يرجى اختيار العمود المستهدف في ملف الكنترول الأصلي (الخطوة 3) لإنزال الدرجات فيه.");
      return;
    }

    // Check if target column is accidentally the same as the student name column!
    if (validMappings.some((m) => m.targetColNumber === nameColNumber)) {
      alert("تنبيه أمان: لا يمكن إنزال الدرجات فوق عمود (اسم الطالب)! يرجى اختيار عمود الدرجة الصحيح.");
      return;
    }

    // Check if any selected target column contains formulas and confirm with user
    const formulaCols = validMappings
      .map((m) => sheetColumns.find((c) => c.colNumber === m.targetColNumber))
      .filter((c) => c?.hasFormulas);

    if (formulaCols.length > 0) {
      const names = formulaCols.map((c) => `${c!.colLetter} (${c!.headerText})`).join(" ، ");
      const proceed = window.confirm(
        `تنبيه هام:\nالعمود المختار [${names}] يحتوي على معادلات حسابية (${formulaCols[0]?.formulaExample}) في ملف الكنترول الأصلي.\nهل أنت متأكد أنك تريد الكتابة في هذا العمود؟`
      );
      if (!proceed) return;
    }

    // Check if there are unconfirmed fuzzy suggestions
    let includeUnconfirmed = false;
    if (matchStats.pendingReviewCount > 0) {
      const confirmPending = window.confirm(
        `يوجد (${matchStats.pendingReviewCount}) طالب في قائمة "تشابه إملائي يحتاج تأكيد".\nاضغط (موافق / OK) لاعتمادهم وإنزال درجاتهم، أو اضغط (إلغاء / Cancel) لمراجعتهم يدوياً أولاً.`
      );
      if (!confirmPending) {
        setMatchFilter("needs_review");
        return;
      }
      includeUnconfirmed = true;
      handleConfirmAllReviews();
    }

    setDownloadingControl(true);
    setDownloadDoneInfo("");
    try {
      const res = await injectGradesAndDownloadWorkbook({
        originalBuffer: workbookData.originalBuffer,
        originalFileName: workbookData.fileName,
        sheetIndex: selectedSheetIdx,
        matchedRows,
        dispatchedStudents: savedPackage.students,
        mappings: validMappings,
        includeUnconfirmedReviews: includeUnconfirmed,
        unmatchedPolicy,
      });

      setDownloadDoneInfo(
        `تم رصد وتنزيل الملف (${res.outputFileName}) بنجاح — تم إنزال الدرجات لعدد (${res.writtenRowsCount}) طالب بنفس تنسيقات ومعادلات ملف الكنترول الأصلي.`
      );
    } catch (err: any) {
      console.error("Failed injecting grades:", err);
      alert("حدث خطأ أثناء كتابة ملف الكنترول: " + (err?.message || ""));
    } finally {
      setDownloadingControl(false);
    }
  };

  // Export Backup / Audit Sheet of Saved Package or Matching Audit (Word / Excel)
  const handleExportSavedBackup = async (format: "excel" | "word") => {
    if (!savedPackage) return;
    const cols: ExcelColumnSpec[] = [
      { header: "م", key: "idx", width: 6, align: "center" },
      { header: "كود الطالب", key: "code", width: 14, align: "center", isCode: true },
      { header: "اسم الطالب", key: "full_name", width: 32, align: "right" },
      { header: "السكشن", key: "section", width: 10, align: "center" },
      ...savedPackage.availableFields.map((f) => ({
        header: f.shortLabel,
        subHeader: `(من ${f.maxScore})`,
        key: f.key,
        width: 15,
        align: "center" as const,
        isTotal: f.key === "final_total",
      })),
    ];

    const rows = savedPackage.students.map((s, i) => {
      const r: Record<string, any> = {
        idx: i + 1,
        code: s.studentCode || "—",
        full_name: s.fullName,
        section: s.section,
      };
      savedPackage.availableFields.forEach((f) => {
        r[f.key] = s.scores[f.key] ?? 0;
      });
      return r;
    });

    const title = "نسخة ملف الدرجات المحفوظ ببوابة الكنترول";
    const subtitle = `تاريخ الحفظ: ${new Date(savedPackage.sentAt).toLocaleString("ar-EG")} | عدد الطلاب: ${savedPackage.students.length}`;
    const filename = `${savedPackage.courseName || "مقرر"}_ملف_درجات_الكنترول_المحفوظ`;

    if (format === "excel") {
      await downloadStructuredExcel({
        filename,
        courseName: savedPackage.courseName,
        academicYear: savedPackage.academicYear,
        title,
        subtitle,
        instructorName: savedPackage.sentBy,
        orientation: "landscape",
        columns: cols,
        rows,
      });
    } else {
      const thead = `<thead><tr>${cols
        .map((c) => `<th>${c.header}${c.subHeader ? `<br/><small>${c.subHeader}</small>` : ""}</th>`)
        .join("")}</tr></thead>`;
      const tbody = `<tbody>${rows
        .map(
          (r) =>
            `<tr>${cols
              .map(
                (c) =>
                  `<td style="text-align:${c.align || "center"};${
                    c.isTotal ? "font-weight:bold;background:#f1f5f9;" : ""
                  }">${r[c.key] ?? ""}</td>`
              )
              .join("")}</tr>`
        )
        .join("")}</tbody>`;
      await downloadWordFromHtml(
        filename,
        savedPackage.courseName,
        title,
        subtitle,
        `<table>${thead}${tbody}</table>`,
        savedPackage.sentBy,
        "landscape"
      );
    }
  };

  const handleExportMatchingAuditReport = async (format: "excel" | "word") => {
    if (!savedPackage || matchedRows.length === 0) return;
    const primaryMapping = mappings[0];
    const primaryField =
      savedPackage.availableFields.find((f) => f.key === primaryMapping?.sourceFieldKey) ||
      savedPackage.availableFields[0];

    const cols: ExcelColumnSpec[] = [
      { header: "صف الإكسيل", key: "excel_row", width: 10, align: "center" },
      { header: "الاسم في ملف الكنترول الأصلي", key: "control_name", width: 32, align: "right" },
      { header: "الاسم المطابق بالمنظومة", key: "sys_name", width: 32, align: "right" },
      { header: "الكود", key: "sys_code", width: 13, align: "center", isCode: true },
      { header: "حالة المطابقة", key: "status", width: 20, align: "center" },
      {
        header: primaryField?.shortLabel || "الدرجة المرصودة",
        key: "score",
        width: 15,
        align: "center",
        isTotal: true,
      },
    ];

    const rows: Record<string, any>[] = matchedRows
      .filter((r) => r.rowKind === "student")
      .map((r) => {
        const stu = r.matchedStudentId ? studentMapById.get(r.matchedStudentId) : null;
        const fieldKey = primaryField?.key || "final_total";
        const scoreVal = stu
          ? r.manualScoreOverrides?.[fieldKey] ?? stu.scores[fieldKey] ?? ""
          : "—";
        return {
          excel_row: r.excelRowNumber,
          control_name: r.controlNameRaw,
          sys_name: stu ? stu.fullName : "غير مطابق",
          sys_code: stu?.studentCode || "—",
          status: r.matchReason,
          score: scoreVal,
        };
      });

    const title = "تقرير مراجعة مطابقة ورصد ملف الكنترول";
    const subtitle = `الملف الأصلي: ${workbookData?.fileName || ""} | مطابق: ${matchStats.confirmedCount} من ${matchStats.totalControlStudents}`;
    const filename = `${savedPackage.courseName || "مقرر"}_تقرير_مطابقة_الكنترول`;

    if (format === "excel") {
      await downloadStructuredExcel({
        filename,
        courseName: savedPackage.courseName,
        academicYear: savedPackage.academicYear,
        title,
        subtitle,
        instructorName: savedPackage.sentBy,
        orientation: "landscape",
        columns: cols,
        rows,
      });
    } else {
      const thead = `<thead><tr>${cols.map((c) => `<th>${c.header}</th>`).join("")}</tr></thead>`;
      const tbody = `<tbody>${rows
        .map(
          (r) =>
            `<tr>${cols
              .map((c) => `<td style="text-align:${c.align || "center"};">${r[c.key] ?? ""}</td>`)
              .join("")}</tr>`
        )
        .join("")}</tbody>`;
      await downloadWordFromHtml(
        filename,
        savedPackage.courseName,
        title,
        subtitle,
        `<table>${thead}${tbody}</table>`,
        savedPackage.sentBy,
        "landscape"
      );
    }
  };

  if (loading && !savedPackage && !course) {
    return (
      <div
        style={{
          display: "flex",
          justifyContent: "center",
          alignItems: "center",
          height: "100vh",
          flexDirection: "column",
          background: "var(--background)",
        }}
      >
        <div className="loader-circle" />
        <div style={{ color: "var(--text-secondary)", fontSize: "13px", marginTop: "12px" }}>
          جاري فتح بوابة الكنترول...
        </div>
      </div>
    );
  }

  const primaryFieldKey = mappings[0]?.sourceFieldKey || "final_total";

  return (
    <div
      style={{
        padding: 0,
        maxWidth: "1020px",
        margin: "0 auto",
        minHeight: "100vh",
        display: "flex",
        flexDirection: "column",
        direction: "rtl",
        background: "var(--background)",
        color: "var(--text)",
      }}
    >
      {/* Header */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          padding: "14px 20px",
          background: "var(--surface)",
          borderBottom: "1px solid var(--border)",
          gap: "12px",
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          <button
            type="button"
            className="hide-on-mobile btn-compact"
            onClick={() => router.push(`/course/${courseId}`)}
            style={{
              background: "var(--surface-hover)",
              border: "1px solid var(--border-light)",
              color: "var(--text)",
              padding: "6px 12px",
              borderRadius: "8px",
              cursor: "pointer",
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              fontSize: "13px",
              fontWeight: 500,
              margin: 0,
            }}
          >
            <ArrowRight size={15} strokeWidth={1.5} />
            <span>عودة للمقرر</span>
          </button>

          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <div
              style={{
                width: "34px",
                height: "34px",
                borderRadius: "8px",
                background: "rgba(239, 68, 68, 0.12)",
                border: "1px solid rgba(239, 68, 68, 0.28)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: "var(--error-ink)",
              }}
            >
              <Shield size={18} strokeWidth={1.5} />
            </div>
            <div>
              <h1 style={{ margin: 0, fontSize: "16px", fontWeight: 600 }}>
                بوابة الكنترول — الرصد الآلي في شيت الكنترول الأصلي
              </h1>
              <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                {course?.name || savedPackage?.courseName || ""} — الفرقة:{" "}
                {course?.academic_year || savedPackage?.academicYear || ""}
              </div>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => router.push(`/course/${courseId}/reports`)}
          style={{
            background: "var(--bg-deep)",
            color: "var(--accent-ink)",
            border: "1px solid var(--border-light)",
            padding: "7px 12px",
            borderRadius: "8px",
            fontSize: "12.5px",
            fontWeight: 600,
            cursor: "pointer",
            display: "inline-flex",
            alignItems: "center",
            gap: "6px",
            margin: 0,
          }}
        >
          <span>بوابة التقارير وتعديل الأوزان</span>
          <ArrowLeft size={14} strokeWidth={1.5} />
        </button>
      </div>

      {/* Main Workspace */}
      <div
        style={{
          padding: "20px 20px 40px 20px",
          display: "flex",
          flexDirection: "column",
          gap: "16px",
          flexGrow: 1,
        }}
      >
        {/* ================================================================
            STEP 1: SAVED GRADES FILE (SENT FROM REPORTS PORTAL)
           ================================================================ */}
        {!savedPackage ? (
          <div
            style={{
              background: "var(--surface)",
              border: "1px solid var(--border)",
              borderRadius: "14px",
              padding: "36px 24px",
              textAlign: "center",
            }}
          >
            <div
              style={{
                width: "56px",
                height: "56px",
                borderRadius: "14px",
                background: "rgba(245, 158, 11, 0.12)",
                border: "1px solid rgba(245, 158, 11, 0.3)",
                color: "var(--warning-ink)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                marginBottom: "14px",
              }}
            >
              <AlertCircle size={28} strokeWidth={1.5} />
            </div>
            <h2 style={{ margin: "0 0 8px 0", fontSize: "17px", fontWeight: 600 }}>
              لا يوجد ملف درجات مرسل لبوابة الكنترول حتى الآن
            </h2>
            <p
              style={{
                margin: "0 auto 20px auto",
                maxWidth: "520px",
                fontSize: "13.5px",
                color: "var(--text-secondary)",
                lineHeight: 1.65,
              }}
            >
              يرجى الدخول أولاً إلى <strong>بوابة التقارير &larr; تبويب التجميع وأوزان أعمال السنة</strong>، ضبط أوزان المشاريع والحضور، ثم الضغط على زر <strong>«إرسال إلى بوابة الكنترول»</strong> ليُحفظ ملف الدرجات هنا استعداداً لإنزاله في ملف الكنترول الأصلي.
            </p>
            <button
              type="button"
              onClick={() => router.push(`/course/${courseId}/reports`)}
              style={{
                background: "var(--primary)",
                color: "#ffffff",
                border: "1px solid var(--primary)",
                padding: "12px 22px",
                borderRadius: "10px",
                fontSize: "14px",
                fontWeight: 600,
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: "8px",
                margin: 0,
              }}
            >
              <span>الذهاب إلى بوابة التقارير وإرسال الدرجات</span>
              <ArrowLeft size={16} strokeWidth={1.6} />
            </button>
          </div>
        ) : (
          <>
            {/* Saved Grades Package Card */}
            <div
              style={{
                background: "var(--surface)",
                border: "1px solid rgba(16, 185, 129, 0.35)",
                borderRadius: "14px",
                padding: "16px 18px",
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "flex-start",
                  flexWrap: "wrap",
                  gap: "12px",
                }}
              >
                <div style={{ display: "flex", alignItems: "flex-start", gap: "12px" }}>
                  <div
                    style={{
                      width: "40px",
                      height: "40px",
                      borderRadius: "10px",
                      background: "rgba(16, 185, 129, 0.14)",
                      border: "1px solid rgba(16, 185, 129, 0.32)",
                      color: "var(--success-ink)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}
                  >
                    <CheckCircle2 size={21} strokeWidth={1.6} />
                  </div>
                  <div>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "8px",
                        flexWrap: "wrap",
                        marginBottom: "4px",
                      }}
                    >
                      <span style={{ fontSize: "15px", fontWeight: 700, color: "var(--text)" }}>
                        1. ملف الدرجات المحفوظ والمرسل من التقارير جاهز
                      </span>
                      <span
                        className="tabular-nums"
                        style={{
                          fontSize: "11.5px",
                          padding: "2px 8px",
                          borderRadius: "6px",
                          background: "rgba(16, 185, 129, 0.14)",
                          color: "var(--success-ink)",
                          fontWeight: 600,
                        }}
                      >
                        {savedPackage.students.length} طالب — العظمى {savedPackage.maxTotalScore} درجة
                      </span>
                    </div>
                    <div
                      className="tabular-nums"
                      style={{ fontSize: "12.5px", color: "var(--text-secondary)", lineHeight: 1.5 }}
                    >
                      آخر تحديث:{" "}
                      <strong>
                        {new Date(savedPackage.sentAt).toLocaleString("ar-EG", {
                          dateStyle: "medium",
                          timeStyle: "short",
                        })}
                      </strong>{" "}
                      &nbsp;|&nbsp; السكاشن: <strong>{savedPackage.selectedSections.join(" ، ")}</strong>{" "}
                      &nbsp;|&nbsp; متوقف على رفع ملف الكنترول الأصلي بالأسفل.
                    </div>
                  </div>
                </div>

                {/* Quick Backup Actions */}
                <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    onClick={() => setShowSavedPreview(!showSavedPreview)}
                    style={{
                      background: "var(--bg-deep)",
                      color: "var(--text)",
                      border: "1px solid var(--border-light)",
                      padding: "7px 11px",
                      borderRadius: "7px",
                      fontSize: "12px",
                      fontWeight: 500,
                      cursor: "pointer",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "5px",
                      margin: 0,
                    }}
                  >
                    <Eye size={14} strokeWidth={1.5} />
                    <span>{showSavedPreview ? "إخفاء المعاينة" : "معاينة الدرجات"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExportSavedBackup("word")}
                    style={{
                      background: "#1d4ed8",
                      color: "#fff",
                      border: "1px solid #3b82f6",
                      padding: "7px 11px",
                      borderRadius: "7px",
                      fontSize: "12px",
                      fontWeight: 600,
                      cursor: "pointer",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "5px",
                      margin: 0,
                    }}
                  >
                    <FileText size={13.5} strokeWidth={1.6} />
                    <span>Word</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExportSavedBackup("excel")}
                    style={{
                      background: "#059669",
                      color: "#fff",
                      border: "1px solid #10b981",
                      padding: "7px 11px",
                      borderRadius: "7px",
                      fontSize: "12px",
                      fontWeight: 600,
                      cursor: "pointer",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "5px",
                      margin: 0,
                    }}
                  >
                    <FileSpreadsheet size={13.5} strokeWidth={1.6} />
                    <span>Excel</span>
                  </button>
                </div>
              </div>

              {showSavedPreview && (
                <div
                  className="tabular-nums"
                  style={{
                    marginTop: "14px",
                    borderTop: "1px solid var(--border)",
                    paddingTop: "12px",
                    maxHeight: "250px",
                    overflowY: "auto",
                    overflowX: "auto",
                  }}
                >
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
                    <thead>
                      <tr style={{ background: "var(--bg-deep)", borderBottom: "1px solid var(--border)" }}>
                        <th style={{ padding: "7px", textAlign: "center" }}>#</th>
                        <th style={{ padding: "7px", textAlign: "center" }}>الكود</th>
                        <th style={{ padding: "7px", textAlign: "right" }}>اسم الطالب</th>
                        <th style={{ padding: "7px", textAlign: "center" }}>السكشن</th>
                        {savedPackage.availableFields.slice(0, 4).map((f) => (
                          <th key={f.key} style={{ padding: "7px", textAlign: "center" }}>
                            {f.shortLabel}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {savedPackage.students.map((s, idx) => (
                        <tr key={s.studentId} style={{ borderBottom: "1px solid var(--border)" }}>
                          <td style={{ padding: "6px", textAlign: "center", color: "var(--text-muted)" }}>
                            {idx + 1}
                          </td>
                          <td style={{ padding: "6px", textAlign: "center" }}>{s.studentCode || "—"}</td>
                          <td style={{ padding: "6px", textAlign: "right", fontWeight: 600 }}>
                            {s.fullName}
                          </td>
                          <td style={{ padding: "6px", textAlign: "center" }}>{s.section}</td>
                          {savedPackage.availableFields.slice(0, 4).map((f) => (
                            <td
                              key={f.key}
                              style={{
                                padding: "6px",
                                textAlign: "center",
                                fontWeight: f.key === "final_total" ? 700 : 500,
                                color: f.key === "final_total" ? "var(--accent-ink)" : "var(--text)",
                              }}
                            >
                              {s.scores[f.key] ?? 0}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* ================================================================
                STEP 2: UPLOAD OFFICIAL CONTROL EXCEL FILE
               ================================================================ */}
            <div
              style={{
                background: "var(--surface)",
                border: "1px solid var(--border)",
                borderRadius: "14px",
                padding: "18px",
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: "10px",
                  marginBottom: "12px",
                }}
              >
                <h2 style={{ margin: 0, fontSize: "15px", fontWeight: 700, display: "flex", alignItems: "center", gap: "8px" }}>
                  <Upload size={17} strokeWidth={1.6} color="var(--accent-ink)" />
                  <span>2. رفع ملف الكنترول الأصلي المستلم من الكلية</span>
                </h2>
                {workbookData && (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    style={{
                      background: "var(--bg-deep)",
                      color: "var(--accent-ink)",
                      border: "1px solid var(--border-light)",
                      padding: "6px 12px",
                      borderRadius: "7px",
                      fontSize: "12px",
                      fontWeight: 600,
                      cursor: "pointer",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "5px",
                      margin: 0,
                    }}
                  >
                    <RefreshCw size={13} strokeWidth={1.6} />
                    <span>تغيير الملف المرفوع</span>
                  </button>
                )}
              </div>

              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls,.csv"
                style={{ display: "none" }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleFileUpload(f);
                  e.target.value = "";
                }}
              />

              {!workbookData ? (
                <div
                  onClick={() => !parsingFile && fileInputRef.current?.click()}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const f = e.dataTransfer.files?.[0];
                    if (f) handleFileUpload(f);
                  }}
                  style={{
                    border: "1.5px dashed var(--border-light)",
                    background: "var(--bg-deep)",
                    borderRadius: "12px",
                    padding: "28px 18px",
                    textAlign: "center",
                    cursor: parsingFile ? "wait" : "pointer",
                  }}
                >
                  <FileSpreadsheet
                    size={32}
                    strokeWidth={1.5}
                    color="var(--success-ink)"
                    style={{ marginBottom: "10px" }}
                  />
                  <div style={{ fontSize: "14.5px", fontWeight: 600, marginBottom: "4px" }}>
                    {parsingFile
                      ? "جاري قراءة وتحليل أعمدة ملف الكنترول..."
                      : "اضغط هنا لاختيار ملف الكنترول الأصلي (أو اسحب الملف وأفلته هنا)"}
                  </div>
                  <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                    يدعم ملفات Excel الرسمية (.xlsx و .xls) وملفات (.csv) مع الحفاظ الكامل على التنسيقات والمعادلات الأصلية
                  </div>
                </div>
              ) : (
                <div
                  style={{
                    background: "var(--bg-deep)",
                    border: "1px solid var(--border)",
                    borderRadius: "10px",
                    padding: "14px",
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
                    gap: "12px",
                    alignItems: "end",
                  }}
                >
                  <div>
                    <div style={{ fontSize: "11.5px", color: "var(--text-muted)", marginBottom: "4px" }}>
                      الملف المرفوع حالياً:
                    </div>
                    <div
                      style={{
                        fontSize: "13.5px",
                        fontWeight: 600,
                        color: "var(--success-ink)",
                        display: "flex",
                        alignItems: "center",
                        gap: "6px",
                        wordBreak: "break-all",
                      }}
                    >
                      <FileSpreadsheet size={16} strokeWidth={1.6} />
                      <span>{workbookData.fileName}</span>
                    </div>
                  </div>

                  {workbookData.sheets.length > 1 && (
                    <div>
                      <label
                        style={{
                          display: "block",
                          fontSize: "12px",
                          color: "var(--text-secondary)",
                          marginBottom: "5px",
                        }}
                      >
                        ورقة العمل داخل الملف (Sheet):
                      </label>
                      <select
                        value={selectedSheetIdx}
                        onChange={(e) => handleSheetChange(Number(e.target.value))}
                        style={{
                          width: "100%",
                          padding: "8px 10px",
                          background: "var(--surface)",
                          border: "1px solid var(--border-light)",
                          borderRadius: "7px",
                          color: "var(--text)",
                          fontSize: "13px",
                          margin: 0,
                        }}
                      >
                        {workbookData.sheets.map((sh, i) => (
                          <option key={sh.name + i} value={i}>
                            {sh.name} ({sh.totalRows} صف)
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div>
                    <label
                      style={{
                        display: "block",
                        fontSize: "12px",
                        color: "var(--text-secondary)",
                        marginBottom: "5px",
                      }}
                    >
                      رقم صف عناوين الأعمدة (تم اكتشافه تلقائياً):
                    </label>
                    <select
                      value={headerRowNumber}
                      onChange={(e) => handleHeaderRowChange(Number(e.target.value))}
                      className="tabular-nums"
                      style={{
                        width: "100%",
                        padding: "8px 10px",
                        background: "var(--surface)",
                        border: "1px solid var(--border-light)",
                        borderRadius: "7px",
                        color: "var(--text)",
                        fontSize: "13px",
                        margin: 0,
                      }}
                    >
                      {Array.from({ length: Math.min(25, activeSheet?.totalRows || 25) }, (_, i) => i + 1).map(
                        (rNum) => {
                          const rowPreview = Object.values(activeSheet?.rawPreviewRows?.[rNum] || {})
                            .filter(Boolean)
                            .slice(0, 4)
                            .join(" | ");
                          return (
                            <option key={rNum} value={rNum}>
                              الصف {rNum}: {rowPreview ? rowPreview.slice(0, 55) : "(فارغ)"}
                            </option>
                          );
                        }
                      )}
                    </select>
                  </div>
                </div>
              )}

              {parseError && (
                <div
                  style={{
                    marginTop: "12px",
                    padding: "10px 12px",
                    borderRadius: "8px",
                    background: "rgba(239, 68, 68, 0.12)",
                    border: "1px solid rgba(239, 68, 68, 0.35)",
                    color: "var(--error-ink)",
                    fontSize: "13px",
                    display: "flex",
                    alignItems: "center",
                    gap: "8px",
                  }}
                >
                  <AlertTriangle size={16} strokeWidth={1.5} />
                  <span>{parseError}</span>
                </div>
              )}
            </div>

            {/* ================================================================
                STEP 3: COLUMN MAPPING (CHOOSE EXACTLY WHERE GRADES LAND)
               ================================================================ */}
            {workbookData && activeSheet && (
              <div
                style={{
                  background: "var(--surface)",
                  border: "1px solid var(--border)",
                  borderRadius: "14px",
                  padding: "18px",
                }}
              >
                <h2
                  style={{
                    margin: "0 0 6px 0",
                    fontSize: "15px",
                    fontWeight: 700,
                    display: "flex",
                    alignItems: "center",
                    gap: "8px",
                  }}
                >
                  <Link2 size={17} strokeWidth={1.6} color="var(--accent-ink)" />
                  <span>3. توصيل الأعمدة وتحديد خانة نزول الدرجة بالظبط</span>
                </h2>
                <p style={{ margin: "0 0 14px 0", fontSize: "12.5px", color: "var(--text-secondary)" }}>
                  حدد عمود اسم الطالب في ملف الكنترول، ثم اختر العمود الذي تريد إنزال الدرجة داخله (يمكنك توصيل درجة واحدة أو أكثر من درجة بأعمدة مختلفة).
                </p>

                {/* Student Name & Optional Code Column Selectors */}
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(250px, 1fr))",
                    gap: "12px",
                    marginBottom: "16px",
                    paddingBottom: "14px",
                    borderBottom: "1px solid var(--border)",
                  }}
                >
                  <div>
                    <label
                      style={{
                        display: "block",
                        fontSize: "12.5px",
                        fontWeight: 600,
                        color: "var(--text)",
                        marginBottom: "6px",
                      }}
                    >
                      عمود (اسم الطالب) في ملف الكنترول الأصلي:
                    </label>
                    <select
                      value={nameColNumber ?? ""}
                      onChange={(e) =>
                        setNameColNumber(e.target.value ? Number(e.target.value) : null)
                      }
                      style={{
                        width: "100%",
                        padding: "9px 10px",
                        background: "var(--bg-deep)",
                        border: nameColNumber
                          ? "1px solid var(--success)"
                          : "1px solid var(--error)",
                        borderRadius: "8px",
                        color: "var(--text)",
                        fontSize: "13px",
                        margin: 0,
                      }}
                    >
                      <option value="">-- اختر عمود اسم الطالب --</option>
                      {sheetColumns.map((col) => (
                        <option key={col.colNumber} value={col.colNumber}>
                          عمود [{col.colLetter}] — {col.headerText}
                          {col.sampleValues[0] ? ` (مثال: ${col.sampleValues[0].slice(0, 26)})` : ""}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label
                      style={{
                        display: "block",
                        fontSize: "12.5px",
                        fontWeight: 500,
                        color: "var(--text-secondary)",
                        marginBottom: "6px",
                      }}
                    >
                      عمود كود الطالب بملف الكنترول (اختياري — الاسم وحده يكفي):
                    </label>
                    <select
                      value={codeColNumber ?? ""}
                      onChange={(e) =>
                        setCodeColNumber(e.target.value ? Number(e.target.value) : null)
                      }
                      style={{
                        width: "100%",
                        padding: "9px 10px",
                        background: "var(--bg-deep)",
                        border: "1px solid var(--border-light)",
                        borderRadius: "8px",
                        color: "var(--text)",
                        fontSize: "13px",
                        margin: 0,
                      }}
                    >
                      <option value="">بدون عمود كود (المطابقة الذكية بالاسم)</option>
                      {sheetColumns
                        .filter((c) => c.colNumber !== nameColNumber)
                        .map((col) => (
                          <option key={col.colNumber} value={col.colNumber}>
                            عمود [{col.colLetter}] — {col.headerText}
                            {col.sampleValues[0] ? ` (مثال: ${col.sampleValues[0].slice(0, 18)})` : ""}
                          </option>
                        ))}
                    </select>
                  </div>
                </div>

                {/* Grade Source -> Target Column Connections */}
                <div style={{ display: "flex", flexDirection: "column", gap: "10px", marginBottom: "14px" }}>
                  {mappings.map((mp, idx) => {
                    const selectedTargetCol = sheetColumns.find(
                      (c) => c.colNumber === mp.targetColNumber
                    );
                    return (
                      <div
                        key={mp.id}
                        style={{
                          background: "var(--bg-deep)",
                          border: "1px solid var(--border)",
                          borderRadius: "10px",
                          padding: "12px",
                        }}
                      >
                        <div
                          style={{
                            display: "grid",
                            gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))",
                            gap: "10px",
                            alignItems: "end",
                          }}
                        >
                          <div>
                            <label
                              style={{
                                display: "block",
                                fontSize: "12px",
                                color: "var(--text-secondary)",
                                marginBottom: "5px",
                              }}
                            >
                              الدرجة المراد أخذها من ملف الدرجات المحفوظ:
                            </label>
                            <select
                              value={mp.sourceFieldKey}
                              onChange={(e) =>
                                setMappings((prev) =>
                                  prev.map((item) =>
                                    item.id === mp.id
                                      ? { ...item, sourceFieldKey: e.target.value }
                                      : item
                                  )
                                )
                              }
                              style={{
                                width: "100%",
                                padding: "9px 10px",
                                background: "var(--surface)",
                                border: "1px solid var(--border-light)",
                                borderRadius: "8px",
                                color: "var(--text)",
                                fontSize: "13px",
                                fontWeight: 600,
                                margin: 0,
                              }}
                            >
                              {savedPackage.availableFields.map((fld) => (
                                <option key={fld.key} value={fld.key}>
                                  {fld.label}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div>
                            <label
                              style={{
                                display: "block",
                                fontSize: "12px",
                                color: "var(--accent-ink)",
                                fontWeight: 600,
                                marginBottom: "5px",
                              }}
                            >
                              تنزل في أي عمود داخل ملف الكنترول الأصلي؟
                            </label>
                            <div style={{ display: "flex", gap: "8px" }}>
                              <select
                                value={mp.targetColNumber ?? ""}
                                onChange={(e) =>
                                  setMappings((prev) =>
                                    prev.map((item) =>
                                      item.id === mp.id
                                        ? {
                                            ...item,
                                            targetColNumber: e.target.value
                                              ? Number(e.target.value)
                                              : null,
                                          }
                                        : item
                                    )
                                  )
                                }
                                style={{
                                  flex: 1,
                                  padding: "9px 10px",
                                  background: "var(--surface)",
                                  border: mp.targetColNumber
                                    ? "1.5px solid var(--primary)"
                                    : "1.5px solid var(--warning)",
                                  borderRadius: "8px",
                                  color: "var(--text)",
                                  fontSize: "13px",
                                  fontWeight: 600,
                                  margin: 0,
                                }}
                              >
                                <option value="">-- اختر العمود المستهدف لإنزال الدرجة --</option>
                                {sheetColumns
                                  .filter((c) => c.colNumber !== nameColNumber)
                                  .map((col) => (
                                    <option key={col.colNumber} value={col.colNumber}>
                                      عمود [{col.colLetter}] — {col.headerText}
                                      {col.hasFormulas
                                        ? " (يحتوي على معادلة!)"
                                        : col.sampleValues[0]
                                        ? ` (قيم حالية: ${col.sampleValues[0].slice(0, 14)})`
                                        : " (فارغ وجاهز)"}
                                    </option>
                                  ))}
                              </select>

                              {idx > 0 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setMappings((prev) => prev.filter((item) => item.id !== mp.id))
                                  }
                                  title="حذف هذا التوصيل"
                                  style={{
                                    background: "rgba(239, 68, 68, 0.12)",
                                    color: "var(--error-ink)",
                                    border: "1px solid rgba(239, 68, 68, 0.3)",
                                    padding: "0 10px",
                                    borderRadius: "8px",
                                    cursor: "pointer",
                                    margin: 0,
                                  }}
                                >
                                  <Trash2 size={15} strokeWidth={1.5} />
                                </button>
                              )}
                            </div>
                          </div>
                        </div>

                        {selectedTargetCol?.hasFormulas && (
                          <div
                            style={{
                              marginTop: "8px",
                              padding: "8px 10px",
                              borderRadius: "7px",
                              background: "rgba(245, 158, 11, 0.14)",
                              border: "1px solid rgba(245, 158, 11, 0.35)",
                              color: "var(--warning-ink)",
                              fontSize: "12px",
                              display: "flex",
                              alignItems: "center",
                              gap: "6px",
                            }}
                          >
                            <AlertTriangle size={15} strokeWidth={1.6} />
                            <span>
                              تنبيه: العمود [{selectedTargetCol.colLetter} —{" "}
                              {selectedTargetCol.headerText}] يحتوي على معادلة تلقائية (
                              <code>{selectedTargetCol.formulaExample}</code>). تأكد أنك لم تختر عمود المجموع الكلي بالخطأ!
                            </span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: "10px",
                  }}
                >
                  <button
                    type="button"
                    onClick={() =>
                      setMappings((prev) => [
                        ...prev,
                        {
                          id: `map_${Date.now()}`,
                          sourceFieldKey:
                            savedPackage.availableFields[1]?.key || "projects_total",
                          targetColNumber: null,
                        },
                      ])
                    }
                    style={{
                      background: "var(--bg-deep)",
                      color: "var(--accent-ink)",
                      border: "1px solid var(--border-light)",
                      padding: "7px 12px",
                      borderRadius: "8px",
                      fontSize: "12.5px",
                      fontWeight: 600,
                      cursor: "pointer",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "5px",
                      margin: 0,
                    }}
                  >
                    <Plus size={14} strokeWidth={1.6} />
                    <span>توصيل درجة إضافية بعمود آخر (اختياري)</span>
                  </button>

                  <div style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12.5px" }}>
                    <span style={{ color: "var(--text-secondary)" }}>عند وجود اسم غير مطابق:</span>
                    <select
                      value={unmatchedPolicy}
                      onChange={(e) => setUnmatchedPolicy(e.target.value as any)}
                      style={{
                        padding: "6px 10px",
                        background: "var(--bg-deep)",
                        border: "1px solid var(--border-light)",
                        borderRadius: "7px",
                        color: "var(--text)",
                        fontSize: "12px",
                        margin: 0,
                      }}
                    >
                      <option value="leave_unchanged">ترك خانته كما هي بدون تغيير (آمن — مُوصى به)</option>
                      <option value="write_zero">كتابة صفر (0) في خانته</option>
                    </select>
                  </div>
                </div>
              </div>
            )}

            {/* ================================================================
                STEP 4: NAME MATCHING AUDIT & INTERACTIVE VERIFICATION
               ================================================================ */}
            {workbookData && activeSheet && nameColNumber && (
              <div
                style={{
                  background: "var(--surface)",
                  border: "1px solid var(--border)",
                  borderRadius: "14px",
                  padding: "18px",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: "10px",
                    marginBottom: "14px",
                  }}
                >
                  <h2
                    style={{
                      margin: 0,
                      fontSize: "15px",
                      fontWeight: 700,
                      display: "flex",
                      alignItems: "center",
                      gap: "8px",
                    }}
                  >
                    <UserCheck size={17} strokeWidth={1.6} color="var(--success-ink)" />
                    <span>4. مقارنة ومطابقة الأسماء ومراجعة الدرجات قبل التنزيل</span>
                  </h2>

                  {matchStats.pendingReviewCount > 0 && (
                    <button
                      type="button"
                      onClick={handleConfirmAllReviews}
                      style={{
                        background: "#d97706",
                        color: "#ffffff",
                        border: "1px solid #f59e0b",
                        padding: "7px 12px",
                        borderRadius: "8px",
                        fontSize: "12.5px",
                        fontWeight: 600,
                        cursor: "pointer",
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "6px",
                        margin: 0,
                      }}
                    >
                      <Check size={14} strokeWidth={1.8} />
                      <span>تأكيد جميع المقترحات الإملائية ({matchStats.pendingReviewCount})</span>
                    </button>
                  )}
                </div>

                {/* Matching KPI Summary Cards */}
                <div
                  className="tabular-nums"
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
                    gap: "10px",
                    marginBottom: "14px",
                  }}
                >
                  <div
                    onClick={() => setMatchFilter("all_students")}
                    style={{
                      background: "var(--bg-deep)",
                      border:
                        matchFilter === "all_students"
                          ? "1.5px solid var(--primary)"
                          : "1px solid var(--border)",
                      borderRadius: "10px",
                      padding: "12px",
                      cursor: "pointer",
                    }}
                  >
                    <div style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
                      إجمالي طلاب شيت الكنترول
                    </div>
                    <div style={{ fontSize: "21px", fontWeight: 700, marginTop: "4px" }}>
                      {matchStats.totalControlStudents}
                    </div>
                  </div>

                  <div
                    onClick={() => setMatchFilter("confirmed")}
                    style={{
                      background: "rgba(16, 185, 129, 0.08)",
                      border:
                        matchFilter === "confirmed"
                          ? "1.5px solid var(--success)"
                          : "1px solid rgba(16, 185, 129, 0.28)",
                      borderRadius: "10px",
                      padding: "12px",
                      cursor: "pointer",
                    }}
                  >
                    <div style={{ fontSize: "11.5px", color: "var(--success-ink)" }}>
                      مطابقة مؤكدة وجاهزة للرصد
                    </div>
                    <div
                      style={{
                        fontSize: "21px",
                        fontWeight: 700,
                        color: "var(--success-ink)",
                        marginTop: "4px",
                      }}
                    >
                      {matchStats.confirmedCount}
                    </div>
                  </div>

                  <div
                    onClick={() => setMatchFilter("needs_review")}
                    style={{
                      background: "rgba(245, 158, 11, 0.08)",
                      border:
                        matchFilter === "needs_review"
                          ? "1.5px solid var(--warning)"
                          : "1px solid rgba(245, 158, 11, 0.28)",
                      borderRadius: "10px",
                      padding: "12px",
                      cursor: "pointer",
                    }}
                  >
                    <div style={{ fontSize: "11.5px", color: "var(--warning-ink)" }}>
                      تشابه إملائي يحتاج تأكيد
                    </div>
                    <div
                      style={{
                        fontSize: "21px",
                        fontWeight: 700,
                        color: "var(--warning-ink)",
                        marginTop: "4px",
                      }}
                    >
                      {matchStats.pendingReviewCount}
                    </div>
                  </div>

                  <div
                    onClick={() => setMatchFilter("unmatched")}
                    style={{
                      background: "rgba(239, 68, 68, 0.08)",
                      border:
                        matchFilter === "unmatched"
                          ? "1.5px solid var(--error)"
                          : "1px solid rgba(239, 68, 68, 0.28)",
                      borderRadius: "10px",
                      padding: "12px",
                      cursor: "pointer",
                    }}
                  >
                    <div style={{ fontSize: "11.5px", color: "var(--error-ink)" }}>
                      غير مطابق (يمكن ربطه يدوياً)
                    </div>
                    <div
                      style={{
                        fontSize: "21px",
                        fontWeight: 700,
                        color: "var(--error-ink)",
                        marginTop: "4px",
                      }}
                    >
                      {matchStats.unmatchedCount}
                    </div>
                  </div>
                </div>

                {/* Reverse Check: Students in Saved Grades who did NOT appear in the uploaded Control Sheet */}
                {matchStats.missingFromControlSheet.length > 0 && (
                  <div
                    style={{
                      marginBottom: "14px",
                      background: "rgba(56, 189, 248, 0.08)",
                      border: "1px solid rgba(56, 189, 248, 0.28)",
                      borderRadius: "10px",
                      padding: "10px 14px",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: "8px",
                        fontSize: "12.5px",
                      }}
                    >
                      <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", color: "var(--accent-ink)", fontWeight: 600 }}>
                        <Info size={15} strokeWidth={1.6} />
                        <span>
                          ملاحظة: يوجد ({matchStats.missingFromControlSheet.length}) طالب في ملف درجات المنظومة غير موجودين في شيت الكنترول المرفوع حالياً.
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowMissingFromSheet(!showMissingFromSheet)}
                        style={{
                          background: "transparent",
                          color: "var(--accent-ink)",
                          border: "1px solid rgba(56, 189, 248, 0.35)",
                          padding: "4px 10px",
                          borderRadius: "6px",
                          fontSize: "11.5px",
                          cursor: "pointer",
                          margin: 0,
                        }}
                      >
                        {showMissingFromSheet ? "إخفاء الأسماء" : "عرض الأسماء"}
                      </button>
                    </div>

                    {showMissingFromSheet && (
                      <div
                        className="tabular-nums"
                        style={{
                          marginTop: "10px",
                          paddingTop: "8px",
                          borderTop: "1px solid rgba(56, 189, 248, 0.2)",
                          display: "flex",
                          flexWrap: "wrap",
                          gap: "6px",
                          maxHeight: "130px",
                          overflowY: "auto",
                        }}
                      >
                        {matchStats.missingFromControlSheet.map((stu) => (
                          <span
                            key={stu.studentId}
                            style={{
                              fontSize: "11.5px",
                              padding: "3px 8px",
                              borderRadius: "6px",
                              background: "var(--bg-deep)",
                              border: "1px solid var(--border)",
                            }}
                          >
                            {stu.fullName} (س{stu.section} — درجة: {stu.scores[primaryFieldKey] ?? 0})
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Search Input */}
                <div style={{ position: "relative", marginBottom: "12px" }}>
                  <Search
                    size={15}
                    strokeWidth={1.5}
                    style={{
                      position: "absolute",
                      right: "11px",
                      top: "50%",
                      transform: "translateY(-50%)",
                      color: "var(--text-muted)",
                    }}
                  />
                  <input
                    type="text"
                    value={matchSearch}
                    onChange={(e) => setMatchSearch(e.target.value)}
                    placeholder="ابحث باسم الطالب في ملف الكنترول أو المنظومة..."
                    style={{
                      width: "100%",
                      padding: "9px 34px 9px 12px",
                      background: "var(--bg-deep)",
                      border: "1px solid var(--border-light)",
                      borderRadius: "8px",
                      color: "var(--text)",
                      fontSize: "13px",
                      boxSizing: "border-box",
                      margin: 0,
                    }}
                  />
                </div>

                {/* Interactive Matching Table */}
                <div
                  className="tabular-nums"
                  style={{
                    border: "1px solid var(--border)",
                    borderRadius: "10px",
                    overflowX: "auto",
                    maxHeight: "460px",
                    overflowY: "auto",
                  }}
                >
                  <table
                    style={{
                      width: "100%",
                      borderCollapse: "collapse",
                      fontSize: "12.5px",
                      minWidth: "740px",
                    }}
                  >
                    <thead>
                      <tr
                        style={{
                          background: "var(--bg-deep)",
                          borderBottom: "1px solid var(--border)",
                          position: "sticky",
                          top: 0,
                          zIndex: 2,
                        }}
                      >
                        <th style={{ padding: "10px 8px", textAlign: "center", width: "62px" }}>
                          صف الشيت
                        </th>
                        <th style={{ padding: "10px 10px", textAlign: "right", width: "32%" }}>
                          الاسم في ملف الكنترول الأصلي
                        </th>
                        <th style={{ padding: "10px 10px", textAlign: "right", width: "36%" }}>
                          الطالب المطابق من ملف الدرجات (إمكانية التعديل اليدوي)
                        </th>
                        <th style={{ padding: "10px 8px", textAlign: "center", width: "135px" }}>
                          حالة المطابقة
                        </th>
                        <th
                          style={{
                            padding: "10px 10px",
                            textAlign: "center",
                            width: "110px",
                            color: "var(--accent-ink)",
                          }}
                        >
                          الدرجة للرصد
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {displayedMatchedRows.length === 0 ? (
                        <tr>
                          <td
                            colSpan={5}
                            style={{
                              padding: "24px",
                              textAlign: "center",
                              color: "var(--text-muted)",
                            }}
                          >
                            لا توجد صفوف في هذا التصنيف.
                          </td>
                        </tr>
                      ) : (
                        displayedMatchedRows.map((row) => {
                          const matchedStu = row.matchedStudentId
                            ? studentMapById.get(row.matchedStudentId)
                            : null;
                          const isPendingReview =
                            Boolean(row.matchedStudentId) &&
                            row.status === "review" &&
                            !row.reviewConfirmed;
                          const isUnmatched = !row.matchedStudentId;

                          const effectiveScore = matchedStu
                            ? row.manualScoreOverrides?.[primaryFieldKey] ??
                              matchedStu.scores[primaryFieldKey] ??
                              0
                            : "";

                          return (
                            <tr
                              key={row.excelRowNumber}
                              style={{
                                borderBottom: "1px solid var(--border)",
                                background: isUnmatched
                                  ? "rgba(239, 68, 68, 0.05)"
                                  : isPendingReview
                                  ? "rgba(245, 158, 11, 0.06)"
                                  : "transparent",
                              }}
                            >
                              <td
                                style={{
                                  padding: "8px",
                                  textAlign: "center",
                                  color: "var(--text-muted)",
                                  fontWeight: 600,
                                }}
                              >
                                {row.excelRowNumber}
                              </td>

                              <td style={{ padding: "8px 10px", textAlign: "right", fontWeight: 600 }}>
                                <div>{row.controlNameRaw}</div>
                                {row.controlCodeRaw && (
                                  <div style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                                    كود بالشيت: {row.controlCodeRaw}
                                  </div>
                                )}
                              </td>

                              <td style={{ padding: "8px 10px", textAlign: "right" }}>
                                <select
                                  value={row.matchedStudentId || ""}
                                  onChange={(e) =>
                                    handleManualAssignStudent(row.excelRowNumber, e.target.value)
                                  }
                                  style={{
                                    width: "100%",
                                    padding: "6px 8px",
                                    background: "var(--bg-deep)",
                                    border: isUnmatched
                                      ? "1px solid rgba(239, 68, 68, 0.45)"
                                      : isPendingReview
                                      ? "1px solid rgba(245, 158, 11, 0.5)"
                                      : "1px solid var(--border-light)",
                                    borderRadius: "7px",
                                    color: "var(--text)",
                                    fontSize: "12px",
                                    margin: 0,
                                  }}
                                >
                                  <option value="">-- غير مربوط (اختر طالباً للربط اليدوي) --</option>
                                  {savedPackage.students.map((s) => (
                                    <option key={s.studentId} value={s.studentId}>
                                      {s.fullName} (س{s.section} | درجة:{" "}
                                      {s.scores[primaryFieldKey] ?? 0})
                                    </option>
                                  ))}
                                </select>
                              </td>

                              <td style={{ padding: "8px", textAlign: "center" }}>
                                {isUnmatched ? (
                                  <span
                                    style={{
                                      display: "inline-flex",
                                      alignItems: "center",
                                      gap: "4px",
                                      fontSize: "11px",
                                      padding: "3px 8px",
                                      borderRadius: "6px",
                                      background: "rgba(239, 68, 68, 0.14)",
                                      color: "var(--error-ink)",
                                      fontWeight: 600,
                                    }}
                                  >
                                    <UserX size={12} strokeWidth={1.6} />
                                    <span>غير مطابق</span>
                                  </span>
                                ) : isPendingReview ? (
                                  <button
                                    type="button"
                                    onClick={() => handleConfirmSingleReview(row.excelRowNumber)}
                                    style={{
                                      background: "#d97706",
                                      color: "#fff",
                                      border: "none",
                                      padding: "4px 9px",
                                      borderRadius: "6px",
                                      fontSize: "11px",
                                      fontWeight: 600,
                                      cursor: "pointer",
                                      display: "inline-flex",
                                      alignItems: "center",
                                      gap: "4px",
                                      margin: 0,
                                    }}
                                  >
                                    <Check size={12} strokeWidth={1.8} />
                                    <span>تأكيد المقترح</span>
                                  </button>
                                ) : (
                                  <span
                                    style={{
                                      display: "inline-flex",
                                      alignItems: "center",
                                      gap: "4px",
                                      fontSize: "11px",
                                      padding: "3px 8px",
                                      borderRadius: "6px",
                                      background: "rgba(16, 185, 129, 0.14)",
                                      color: "var(--success-ink)",
                                      fontWeight: 600,
                                    }}
                                  >
                                    <Check size={12} strokeWidth={1.8} />
                                    <span>{row.status === "manual" ? "ربط يدوي" : "مطابق مؤكد"}</span>
                                  </span>
                                )}
                              </td>

                              <td style={{ padding: "8px 10px", textAlign: "center" }}>
                                {matchedStu ? (
                                  <input
                                    type="number"
                                    step="0.5"
                                    value={effectiveScore}
                                    onChange={(e) =>
                                      handleOverrideScore(
                                        row.excelRowNumber,
                                        primaryFieldKey,
                                        e.target.value
                                      )
                                    }
                                    title="يمكنك تعديل الدرجة يدوياً لهذا الطالب قبل التنزيل إن رغبت"
                                    style={{
                                      width: "74px",
                                      padding: "5px 6px",
                                      background: "var(--bg-deep)",
                                      border: "1px solid var(--border-light)",
                                      borderRadius: "6px",
                                      color: "var(--accent-ink)",
                                      fontWeight: 700,
                                      fontSize: "13px",
                                      textAlign: "center",
                                      margin: 0,
                                    }}
                                  />
                                ) : (
                                  <span style={{ color: "var(--text-muted)" }}>
                                    {unmatchedPolicy === "write_zero" ? "0" : "تُترك فارغة"}
                                  </span>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* ================================================================
                STEP 5: DOWNLOAD POPULATED OFFICIAL CONTROL WORKBOOK
               ================================================================ */}
            {workbookData && activeSheet && nameColNumber && (
              <div
                style={{
                  background: "var(--surface)",
                  border: "1.5px solid rgba(16, 185, 129, 0.42)",
                  borderRadius: "14px",
                  padding: "20px",
                }}
              >
                <div style={{ marginBottom: "14px" }}>
                  <h2
                    style={{
                      margin: "0 0 4px 0",
                      fontSize: "15.5px",
                      fontWeight: 700,
                      color: "var(--text)",
                    }}
                  >
                    5. تنزيل ملف الكنترول الأصلي بعد رصد وإنزال الدرجات
                  </h2>
                  <p style={{ margin: 0, fontSize: "12.5px", color: "var(--text-secondary)" }}>
                    سيتم كتابة درجة كل طالب في الخانة التي اخترتها داخل نفس ملف الكنترول الأصلي، مع الاحتفاظ الكامل بجميع الشعارات والترويسات والأعمدة ومعادلات الجمع التلقائية (<code>=SUM</code>) دون أي مساس بها.
                  </p>
                </div>

                {downloadDoneInfo && (
                  <div
                    style={{
                      marginBottom: "14px",
                      padding: "12px 14px",
                      borderRadius: "10px",
                      background: "rgba(16, 185, 129, 0.14)",
                      border: "1px solid rgba(16, 185, 129, 0.35)",
                      color: "var(--success-ink)",
                      fontSize: "13px",
                      fontWeight: 600,
                      display: "flex",
                      alignItems: "center",
                      gap: "8px",
                    }}
                  >
                    <CheckCircle2 size={18} strokeWidth={1.6} />
                    <span>{downloadDoneInfo}</span>
                  </div>
                )}

                <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                  <button
                    type="button"
                    onClick={handleDownloadInjectedControlSheet}
                    disabled={downloadingControl}
                    style={{
                      width: "100%",
                      background: "#059669",
                      color: "#ffffff",
                      border: "1px solid #10b981",
                      padding: "15px 18px",
                      borderRadius: "11px",
                      fontSize: "15px",
                      fontWeight: 700,
                      cursor: downloadingControl ? "wait" : "pointer",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: "9px",
                      margin: 0,
                    }}
                  >
                    <Download size={19} strokeWidth={1.8} />
                    <span>
                      {downloadingControl
                        ? "جاري رصد الدرجات وتجهيز ملف الكنترول الأصلي..."
                        : `تنزيل ملف الكنترول الأصلي مرصوداً بالدرجات (.xlsx)`}
                    </span>
                  </button>

                  {/* Optional Matching Audit Sheet in Word & Excel */}
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                      gap: "8px",
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => handleExportMatchingAuditReport("word")}
                      style={{
                        background: "var(--bg-deep)",
                        color: "var(--text)",
                        border: "1px solid var(--border-light)",
                        padding: "10px 12px",
                        borderRadius: "9px",
                        fontSize: "12.5px",
                        fontWeight: 600,
                        cursor: "pointer",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: "6px",
                        margin: 0,
                      }}
                    >
                      <FileText size={15} strokeWidth={1.5} color="#3b82f6" />
                      <span>تحميل محضر مراجعة المطابقة (Word)</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleExportMatchingAuditReport("excel")}
                      style={{
                        background: "var(--bg-deep)",
                        color: "var(--text)",
                        border: "1px solid var(--border-light)",
                        padding: "10px 12px",
                        borderRadius: "9px",
                        fontSize: "12.5px",
                        fontWeight: 600,
                        cursor: "pointer",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: "6px",
                        margin: 0,
                      }}
                    >
                      <FileSpreadsheet size={15} strokeWidth={1.5} color="#10b981" />
                      <span>تحميل محضر مراجعة المطابقة (Excel)</span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
