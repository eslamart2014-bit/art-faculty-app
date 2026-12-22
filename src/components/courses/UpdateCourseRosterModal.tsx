"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  FileSpreadsheet,
  Link2,
  Loader2,
  RotateCcw,
  Search,
  Upload,
  Users,
  X,
} from "lucide-react";
import { staffFetch } from "@/lib/auth/staffAuthFetch";
import { syncCourseInLocalCaches } from "@/components/courses/ManageCourseSectionsModal";
import {
  buildColumnsForHeaderRow,
  detectLikelyNameAndCodeColumns,
  parseUploadedControlFile,
  type ParsedControlWorkbook,
  type ParsedSheetColumn,
} from "@/lib/courses/controlSheetEngine";
import { cleanExcelStudentName, isValidStudentHumanName } from "@/lib/courses/studentNameValidator";

interface UpdateCourseRosterModalProps {
  isOpen: boolean;
  course: any;
  onClose: () => void;
  onUpdated: (updatedCourse: any) => void;
}

interface RosterPreviewSummary {
  currentCount: number;
  excelRowsCount: number;
  matchedInCourseCount: number;
  matchedFromOutsideCount: number;
  makeupFromOtherYearsCount: number;
  toCreateCount: number;
  toExcludeCount: number;
  finalTotalCount: number;
  makeupFromOtherYearsSample: string[];
  toCreateSample: string[];
  toExcludeSample: string[];
}

function detectLikelySectionColumn(columns: ParsedSheetColumn[]): number | null {
  for (const col of columns) {
    const h = (col.headerText || "").toLowerCase();
    if (
      h.includes("سكشن") ||
      h.includes("مجموعة") ||
      h.includes("مجموعه") ||
      h.includes("فصل") ||
      h.includes("section") ||
      h === "س"
    ) {
      return col.colNumber;
    }
  }
  return null;
}

function isLikelyNonStudentName(raw: string): boolean {
  return !isValidStudentHumanName(raw);
}

export default function UpdateCourseRosterModal({
  isOpen,
  course,
  onClose,
  onUpdated,
}: UpdateCourseRosterModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [currentCount, setCurrentCount] = useState<number | null>(null);
  const [makeupCount, setMakeupCount] = useState<number>(0);
  const [newCount, setNewCount] = useState<number>(0);
  const [lastSync, setLastSync] = useState<any>(null);
  const [loadingInfo, setLoadingInfo] = useState(false);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [readingFile, setReadingFile] = useState(false);
  const [workbook, setWorkbook] = useState<ParsedControlWorkbook | null>(null);
  const [activeSheetIdx, setActiveSheetIdx] = useState<number>(0);
  const [headerRow, setHeaderRow] = useState<number>(1);

  const [nameCol, setNameCol] = useState<number | null>(null);
  const [codeCol, setCodeCol] = useState<number | null>(null);
  const [sectionCol, setSectionCol] = useState<number | null>(null);

  const [previewLoading, setPreviewLoading] = useState(false);
  const [preview, setPreview] = useState<RosterPreviewSummary | null>(null);

  const [applying, setApplying] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Reset modal state whenever opened for a course
  useEffect(() => {
    if (!isOpen || !course?.id) return;
    setSelectedFile(null);
    setWorkbook(null);
    setActiveSheetIdx(0);
    setHeaderRow(1);
    setNameCol(null);
    setCodeCol(null);
    setSectionCol(null);
    setPreview(null);
    setErrorMsg(null);
    setSuccessMsg(null);
    if (fileInputRef.current) fileInputRef.current.value = "";

    let cancelled = false;
    const fetchInfo = async () => {
      setLoadingInfo(true);
      try {
        const res = await staffFetch("/api/courses/sync-roster", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "info", course_id: course.id }),
        });
        const data = await res.json().catch(() => ({}));
        if (!cancelled && res.ok && data.success) {
          setCurrentCount(typeof data.currentCount === "number" ? data.currentCount : 0);
          setMakeupCount(typeof data.makeupCount === "number" ? data.makeupCount : 0);
          setNewCount(typeof data.newCount === "number" ? data.newCount : 0);
          setLastSync(data.lastSync || null);
        }
      } catch {
        if (!cancelled) setCurrentCount(null);
      } finally {
        if (!cancelled) setLoadingInfo(false);
      }
    };
    fetchInfo();
    return () => {
      cancelled = true;
    };
  }, [isOpen, course?.id]);

  const activeSheet = useMemo(() => {
    if (!workbook || workbook.sheets.length === 0) return null;
    return workbook.sheets[activeSheetIdx] || workbook.sheets[0];
  }, [workbook, activeSheetIdx]);

  const columns: ParsedSheetColumn[] = useMemo(() => {
    if (!activeSheet) return [];
    return buildColumnsForHeaderRow(
      activeSheet.allRows,
      activeSheet.rawPreviewRows,
      headerRow,
      activeSheet.maxCols
    );
  }, [activeSheet, headerRow]);

  // Extract rows for current column selection
  const extractedRows = useMemo(() => {
    if (!activeSheet || !nameCol) return [];
    const list: { full_name: string; student_code?: string; section?: string }[] = [];
    for (const row of activeSheet.allRows) {
      if (row.excelRowNumber <= headerRow) continue;
      const rawName = cleanExcelStudentName(String(row.cells[nameCol] || ""));
      if (isLikelyNonStudentName(rawName)) continue;
      const rawCode = codeCol ? String(row.cells[codeCol] || "").trim() : "";
      const rawSec = sectionCol ? String(row.cells[sectionCol] || "").trim() : "";
      list.push({
        full_name: rawName,
        student_code: rawCode || undefined,
        section: rawSec || undefined,
      });
    }
    return list;
  }, [activeSheet, headerRow, nameCol, codeCol, sectionCol]);

  // Auto-run preview whenever columns are selected after reading
  useEffect(() => {
    if (!isOpen || !course?.id || !workbook || !nameCol) {
      setPreview(null);
      return;
    }
    if (extractedRows.length === 0) {
      setPreview(null);
      return;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      setPreviewLoading(true);
      setErrorMsg(null);
      try {
        const res = await staffFetch("/api/courses/sync-roster", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "preview",
            course_id: course.id,
            rows: extractedRows,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!cancelled) {
          if (res.ok && data.success) {
            setPreview(data.preview);
          } else {
            setPreview(null);
            setErrorMsg(data.message || "تعذر معاينة البيانات");
          }
        }
      } catch (e: any) {
        if (!cancelled) {
          setPreview(null);
          setErrorMsg(e?.message || "حدث خطأ أثناء المعاينة");
        }
      } finally {
        if (!cancelled) setPreviewLoading(false);
      }
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isOpen, course?.id, workbook, nameCol, extractedRows]);

  if (!isOpen || !course) return null;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] || null;
    setSelectedFile(file);
    setWorkbook(null);
    setNameCol(null);
    setCodeCol(null);
    setSectionCol(null);
    setPreview(null);
    setErrorMsg(null);
    setSuccessMsg(null);
  };

  const applySheetDefaults = (wb: ParsedControlWorkbook, sheetIndex: number) => {
    const sh = wb.sheets[sheetIndex] || wb.sheets[0];
    if (!sh) return;
    const suggestedRow = sh.suggestedHeaderRow || 1;
    setActiveSheetIdx(sheetIndex);
    setHeaderRow(suggestedRow);
    const cols = buildColumnsForHeaderRow(
      sh.allRows,
      sh.rawPreviewRows,
      suggestedRow,
      sh.maxCols
    );
    const detected = detectLikelyNameAndCodeColumns(cols, sh.allRows, suggestedRow);
    setNameCol(sh.suggestedNameCol || detected.nameCol || (cols[0]?.colNumber ?? null));
    setCodeCol(sh.suggestedCodeCol || detected.codeCol || null);
    setSectionCol(detectLikelySectionColumn(cols));
  };

  const handleReadFile = async () => {
    if (!selectedFile || readingFile) return;
    setReadingFile(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    setPreview(null);
    try {
      const parsed = await parseUploadedControlFile(selectedFile);
      if (!parsed.sheets || parsed.sheets.length === 0) {
        throw new Error("الملف لا يحتوي على أي ورقة عمل صالحة");
      }
      setWorkbook(parsed);
      applySheetDefaults(parsed, 0);
    } catch (err: any) {
      setErrorMsg(err?.message || "تعذر قراءة ملف الإكسيل. تأكد من صحة صيغة الملف (.xlsx / .xls / .csv).");
    } finally {
      setReadingFile(false);
    }
  };

  const handleHeaderRowChange = (newRow: number) => {
    setHeaderRow(newRow);
    if (!activeSheet) return;
    const cols = buildColumnsForHeaderRow(
      activeSheet.allRows,
      activeSheet.rawPreviewRows,
      newRow,
      activeSheet.maxCols
    );
    const detected = detectLikelyNameAndCodeColumns(cols, activeSheet.allRows, newRow);
    setNameCol(detected.nameCol || (cols[0]?.colNumber ?? null));
    setCodeCol(detected.codeCol || null);
    setSectionCol(detectLikelySectionColumn(cols));
  };

  const handleLinkRoster = async () => {
    if (!nameCol || extractedRows.length === 0 || applying) return;
    setApplying(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await staffFetch("/api/courses/sync-roster", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "apply",
          course_id: course.id,
          file_name: selectedFile?.name || "ملف إكسيل",
          rows: extractedRows,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.message || "تعذر ربط قائمة الطلاب");
      }

      if (data.course) {
        syncCourseInLocalCaches(data.course);
        onUpdated(data.course);
      }

      const summary = data.summary || {};
      setCurrentCount(typeof summary.finalCount === "number" ? summary.finalCount : extractedRows.length);
      setMakeupCount(typeof summary.makeupCount === "number" ? summary.makeupCount : 0);
      setNewCount(typeof summary.createdCount === "number" ? summary.createdCount : 0);
      setLastSync(data.course?.custom_week_names?.__roster_sync__ || null);
      setSuccessMsg(
        `✅ تم ربط قائمة طلاب المقرر بنجاح! الإجمالي الحالي: ${summary.finalCount ?? extractedRows.length} طالب` +
          (summary.makeupCount ? ` • ${summary.makeupCount} طالب تخلفات (من فرق أخرى)` : "") +
          (summary.createdCount ? ` • ${summary.createdCount} اسم جديد بدون كود (تم إرسال إشعار للأدمن للتكويد)` : "") +
          (summary.excludedCount ? ` • استبعاد ${summary.excludedCount} من هذا المقرر فقط` : "")
      );
      setWorkbook(null);
      setSelectedFile(null);
      setPreview(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
    } catch (err: any) {
      setErrorMsg(err?.message || "حدث خطأ أثناء ربط القائمة");
    } finally {
      setApplying(false);
    }
  };

  const handleResetRoster = async () => {
    if (resetting || applying) return;
    if (!confirm("هل تريد استعادة قائمة طلاب المقرر الأصلية قبل آخر تحديث؟")) return;
    setResetting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await staffFetch("/api/courses/sync-roster", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "reset",
          course_id: course.id,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.message || "تعذر استعادة القائمة الأصلية");
      }
      if (data.course) {
        syncCourseInLocalCaches(data.course);
        onUpdated(data.course);
      }
      setCurrentCount(typeof data.currentCount === "number" ? data.currentCount : null);
      setMakeupCount(typeof data.makeupCount === "number" ? data.makeupCount : 0);
      setNewCount(typeof data.newCount === "number" ? data.newCount : 0);
      setLastSync(null);
      setSuccessMsg("✅ تمت استعادة قائمة طلاب المقرر الأصلية بنجاح.");
    } catch (err: any) {
      setErrorMsg(err?.message || "حدث خطأ أثناء الاستعادة");
    } finally {
      setResetting(false);
    }
  };

  const maxHeaderRowOptions = Math.min(12, activeSheet?.totalRows || 1);

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0, 0, 0, 0.72)",
        zIndex: 2100,
        display: "flex",
        justifyContent: "center",
        alignItems: "center",
        padding: "14px",
      }}
      onClick={() => {
        if (!applying && !readingFile && !resetting) onClose();
      }}
    >
      <div
        style={{
          background: "var(--surface)",
          width: "100%",
          maxWidth: "480px",
          maxHeight: "90vh",
          display: "flex",
          flexDirection: "column",
          borderRadius: "16px",
          border: "1px solid var(--border-light)",
          direction: "rtl",
          overflow: "hidden",
          boxSizing: "border-box",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "14px 18px",
            borderBottom: "1px solid var(--border)",
            background: "var(--bg-deep)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <FileSpreadsheet size={18} strokeWidth={1.6} color="var(--accent-ink)" />
            <div>
              <h3 style={{ margin: 0, fontSize: "15px", fontWeight: 700, color: "var(--text)" }}>
                تحديث قائمة الطلاب
              </h3>
              <div style={{ fontSize: "11.5px", color: "var(--text-secondary)", marginTop: "2px" }}>
                {course.name} • الفرقة {course.academic_year}
              </div>
            </div>
          </div>
          <button
            type="button"
            disabled={applying || readingFile || resetting}
            onClick={onClose}
            style={{
              background: "transparent",
              border: "none",
              color: "var(--text-secondary)",
              cursor: "pointer",
              padding: "4px",
              margin: 0,
              width: "auto",
              display: "inline-flex",
              alignItems: "center",
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div style={{ padding: "16px 18px", overflowY: "auto", display: "flex", flexDirection: "column", gap: "14px" }}>
          {/* 1. Current Student Count */}
          <div
            style={{
              background: "var(--bg-deep)",
              border: "1px solid var(--border)",
              borderRadius: "12px",
              padding: "12px 14px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "10px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
              <div
                style={{
                  width: "38px",
                  height: "38px",
                  borderRadius: "10px",
                  background: "rgba(59, 130, 246, 0.14)",
                  border: "1px solid rgba(59, 130, 246, 0.3)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  color: "var(--accent-ink)",
                }}
              >
                <Users size={18} strokeWidth={1.6} />
              </div>
              <div>
                <div style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
                  إجمالي الطلاب الحاليين في المقرر
                </div>
                <div className="tabular-nums" style={{ display: "flex", alignItems: "baseline", gap: "6px", flexWrap: "wrap", marginTop: "2px" }}>
                  <span style={{ fontSize: "18px", fontWeight: 700, color: "var(--text)" }}>
                    {loadingInfo ? "جاري الحساب..." : currentCount !== null ? `${currentCount} طالب` : "—"}
                  </span>
                  {!loadingInfo && currentCount !== null && (
                    <span style={{ fontSize: "11px", color: "var(--text-secondary)", fontWeight: 500 }}>
                      (جدد: <strong style={{ color: "var(--accent-ink)" }}>{newCount}</strong> • تخلفات: <strong style={{ color: "#fda4af" }}>{makeupCount}</strong>)
                    </span>
                  )}
                </div>
              </div>
            </div>

            {lastSync && (
              <button
                type="button"
                disabled={resetting || applying}
                onClick={handleResetRoster}
                title="استعادة القائمة الأصلية قبل التحديث"
                style={{
                  background: "transparent",
                  color: "var(--warning-ink)",
                  border: "1px solid rgba(245, 158, 11, 0.35)",
                  padding: "6px 10px",
                  borderRadius: "8px",
                  fontSize: "11px",
                  fontWeight: 600,
                  cursor: "pointer",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "4px",
                  margin: 0,
                  width: "auto",
                  whiteSpace: "nowrap",
                }}
              >
                <RotateCcw size={12} />
                <span>{resetting ? "جاري الاستعادة..." : "استعادة الأصل"}</span>
              </button>
            )}
          </div>

          <div
            style={{
              fontSize: "11.5px",
              color: "var(--text-secondary)",
              background: "rgba(59, 130, 246, 0.08)",
              border: "1px solid rgba(59, 130, 246, 0.2)",
              borderRadius: "9px",
              padding: "8px 11px",
              lineHeight: 1.55,
            }}
          >
            يؤثر هذا التحديث على <strong>هذا المقرر فقط</strong> (الحضور، التقييمات، التقارير، وبوابة الكنترول) دون المساس بمقررات باقي أعضاء هيئة التدريس.
          </div>

          {/* 2. Upload Excel + Read Button */}
          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.xls,.csv"
              onChange={handleFileChange}
              style={{ display: "none" }}
            />

            <button
              type="button"
              disabled={readingFile || applying}
              onClick={() => fileInputRef.current?.click()}
              style={{
                background: "var(--bg-deep)",
                color: "var(--text)",
                border: "1.5px dashed var(--border-light)",
                borderRadius: "10px",
                padding: "13px 14px",
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "8px",
                fontSize: "13px",
                fontWeight: 600,
                width: "100%",
                margin: 0,
              }}
            >
              <Upload size={16} color="var(--accent-ink)" />
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {selectedFile ? selectedFile.name : "رفع ملف إكسيل (.xlsx / .xls / .csv)"}
              </span>
            </button>

            {selectedFile && (
              <button
                type="button"
                disabled={readingFile || applying}
                onClick={handleReadFile}
                style={{
                  background: "var(--primary)",
                  color: "#ffffff",
                  border: "none",
                  borderRadius: "9px",
                  padding: "10px 14px",
                  cursor: readingFile ? "not-allowed" : "pointer",
                  opacity: readingFile ? 0.7 : 1,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: "6px",
                  fontSize: "13px",
                  fontWeight: 600,
                  width: "100%",
                  margin: 0,
                }}
              >
                {readingFile ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />}
                <span>{readingFile ? "جاري قراءة الملف..." : "قراءة"}</span>
              </button>
            )}
          </div>

          {/* 3. Column Mapping (shown after clicking قراءة) */}
          {workbook && activeSheet && (
            <div
              style={{
                background: "var(--bg-deep)",
                border: "1px solid var(--border)",
                borderRadius: "12px",
                padding: "12px 14px",
                display: "flex",
                flexDirection: "column",
                gap: "10px",
              }}
            >
              <div style={{ fontSize: "12.5px", fontWeight: 700, color: "var(--accent-ink)" }}>
                اختر الأعمدة المطلوبة للتحديث
              </div>

              {/* Optional sheet & header row selectors */}
              <div style={{ display: "grid", gridTemplateColumns: workbook.sheets.length > 1 ? "1fr 1fr" : "1fr", gap: "8px" }}>
                {workbook.sheets.length > 1 && (
                  <div>
                    <label style={{ display: "block", fontSize: "11px", color: "var(--text-secondary)", marginBottom: "4px" }}>
                      ورقة العمل
                    </label>
                    <select
                      value={activeSheetIdx}
                      onChange={(e) => applySheetDefaults(workbook, Number(e.target.value))}
                      style={{
                        width: "100%",
                        padding: "7px 8px",
                        borderRadius: "8px",
                        background: "var(--surface)",
                        color: "var(--text)",
                        border: "1px solid var(--border-light)",
                        fontSize: "12px",
                        margin: 0,
                      }}
                    >
                      {workbook.sheets.map((s, idx) => (
                        <option key={s.name} value={idx}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div>
                  <label style={{ display: "block", fontSize: "11px", color: "var(--text-secondary)", marginBottom: "4px" }}>
                    صف عناوين الأعمدة
                  </label>
                  <select
                    value={headerRow}
                    onChange={(e) => handleHeaderRowChange(Number(e.target.value))}
                    style={{
                      width: "100%",
                      padding: "7px 8px",
                      borderRadius: "8px",
                      background: "var(--surface)",
                      color: "var(--text)",
                      border: "1px solid var(--border-light)",
                      fontSize: "12px",
                      margin: 0,
                    }}
                  >
                    {Array.from({ length: maxHeaderRowOptions }, (_, i) => i + 1).map((r) => (
                      <option key={r} value={r}>
                        الصف رقم {r}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Student Name Column (Required) */}
              <div>
                <label style={{ display: "block", fontSize: "12px", fontWeight: 600, color: "var(--text)", marginBottom: "4px" }}>
                  عمود اسم الطالب <span style={{ color: "var(--error-ink)" }}>*</span>
                </label>
                <select
                  value={nameCol ?? ""}
                  onChange={(e) => setNameCol(e.target.value ? Number(e.target.value) : null)}
                  style={{
                    width: "100%",
                    padding: "8px 10px",
                    borderRadius: "8px",
                    background: "var(--surface)",
                    color: "var(--text)",
                    border: "1px solid var(--primary)",
                    fontSize: "12.5px",
                    margin: 0,
                  }}
                >
                  <option value="">— اختر عمود اسم الطالب —</option>
                  {columns.map((c) => (
                    <option key={c.colNumber} value={c.colNumber}>
                      عمود {c.colLetter}: {c.headerText || "(بدون عنوان)"}
                      {c.sampleValues[0] ? ` (مثال: ${c.sampleValues[0].slice(0, 28)})` : ""}
                    </option>
                  ))}
                </select>
              </div>

              {/* Optional Code & Section Columns */}
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                <div>
                  <label style={{ display: "block", fontSize: "11px", color: "var(--text-secondary)", marginBottom: "4px" }}>
                    عمود الكود (اختياري)
                  </label>
                  <select
                    value={codeCol ?? ""}
                    onChange={(e) => setCodeCol(e.target.value ? Number(e.target.value) : null)}
                    style={{
                      width: "100%",
                      padding: "7px 8px",
                      borderRadius: "8px",
                      background: "var(--surface)",
                      color: "var(--text)",
                      border: "1px solid var(--border-light)",
                      fontSize: "12px",
                      margin: 0,
                    }}
                  >
                    <option value="">— بدون —</option>
                    {columns.map((c) => (
                      <option key={c.colNumber} value={c.colNumber}>
                        {c.colLetter}: {c.headerText || "(بدون عنوان)"}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label style={{ display: "block", fontSize: "11px", color: "var(--text-secondary)", marginBottom: "4px" }}>
                    عمود السكشن (اختياري)
                  </label>
                  <select
                    value={sectionCol ?? ""}
                    onChange={(e) => setSectionCol(e.target.value ? Number(e.target.value) : null)}
                    style={{
                      width: "100%",
                      padding: "7px 8px",
                      borderRadius: "8px",
                      background: "var(--surface)",
                      color: "var(--text)",
                      border: "1px solid var(--border-light)",
                      fontSize: "12px",
                      margin: 0,
                    }}
                  >
                    <option value="">— بدون —</option>
                    {columns.map((c) => (
                      <option key={c.colNumber} value={c.colNumber}>
                        {c.colLetter}: {c.headerText || "(بدون عنوان)"}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Preview Box */}
              {previewLoading && (
                <div style={{ fontSize: "12px", color: "var(--text-secondary)", textAlign: "center", padding: "8px 0" }}>
                  جاري مطابقة الأسماء ومعاينة التحديث...
                </div>
              )}

              {preview && !previewLoading && (
                <div
                  style={{
                    background: "var(--surface)",
                    border: "1px solid var(--border-light)",
                    borderRadius: "10px",
                    padding: "10px 12px",
                    display: "flex",
                    flexDirection: "column",
                    gap: "6px",
                    fontSize: "12px",
                  }}
                >
                  <div style={{ fontWeight: 700, color: "var(--text)", marginBottom: "2px" }}>
                    ملخص المعاينة قبل الربط:
                  </div>
                  <div className="tabular-nums" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
                    <div style={{ color: "var(--success-ink)" }}>
                      مطابقون من الفرقة: <strong>{preview.matchedInCourseCount + Math.max(0, preview.matchedFromOutsideCount - (preview.makeupFromOtherYearsCount || 0))}</strong>
                    </div>
                    <div style={{ color: "#fda4af" }}>
                      تخلفات (من فرق أخرى): <strong>{preview.makeupFromOtherYearsCount || 0}</strong>
                    </div>
                    <div style={{ color: "var(--accent-ink)" }}>
                      جدد غير مسجلين: <strong>{preview.toCreateCount}</strong>
                    </div>
                    <div style={{ color: "var(--warning-ink)" }}>
                      مستبعدون من المقرر: <strong>{preview.toExcludeCount}</strong>
                    </div>
                  </div>
                  <div className="tabular-nums" style={{ color: "var(--text)", borderTop: "1px solid var(--border)", paddingTop: "6px", marginTop: "2px", display: "flex", alignItems: "baseline", gap: "6px", flexWrap: "wrap" }}>
                    <span>
                      الإجمالي النهائي بعد الربط: <strong>{preview.finalTotalCount} طالب</strong>
                    </span>
                    <span style={{ fontSize: "11px", color: "var(--text-secondary)" }}>
                      (جدد: <strong style={{ color: "var(--accent-ink)" }}>{preview.toCreateCount}</strong> • تخلفات: <strong style={{ color: "#fda4af" }}>{preview.makeupFromOtherYearsCount || 0}</strong>)
                    </span>
                  </div>
                  {preview.makeupFromOtherYearsSample && preview.makeupFromOtherYearsSample.length > 0 && (
                    <div style={{ fontSize: "11px", color: "#fda4af", borderTop: "1px solid var(--border)", paddingTop: "6px" }}>
                      سيُضافون في سكشن «تخلفات»: {preview.makeupFromOtherYearsSample.slice(0, 4).join("، ")}
                      {preview.makeupFromOtherYearsCount > 4 ? ` (+${preview.makeupFromOtherYearsCount - 4} آخرين)` : ""}
                    </div>
                  )}
                  {preview.toCreateSample.length > 0 && (
                    <div style={{ fontSize: "11px", color: "var(--text-muted)", borderTop: "1px solid var(--border)", paddingTop: "6px" }}>
                      أسماء جديدة ستُضاف بدون كود ويُرسل إشعار للأدمن لتكويدها: {preview.toCreateSample.slice(0, 4).join("، ")}
                      {preview.toCreateCount > 4 ? ` (+${preview.toCreateCount - 4} آخرين)` : ""}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Error / Success banners */}
          {errorMsg && (
            <div
              style={{
                background: "rgba(239, 68, 68, 0.12)",
                color: "var(--error-ink)",
                border: "1px solid rgba(239, 68, 68, 0.35)",
                borderRadius: "9px",
                padding: "9px 11px",
                fontSize: "12px",
                display: "flex",
                alignItems: "flex-start",
                gap: "7px",
              }}
            >
              <AlertCircle size={15} style={{ flexShrink: 0, marginTop: "1px" }} />
              <span>{errorMsg}</span>
            </div>
          )}

          {successMsg && (
            <div
              style={{
                background: "rgba(16, 185, 129, 0.12)",
                color: "var(--success-ink)",
                border: "1px solid rgba(16, 185, 129, 0.35)",
                borderRadius: "9px",
                padding: "9px 11px",
                fontSize: "12px",
                display: "flex",
                alignItems: "flex-start",
                gap: "7px",
              }}
            >
              <CheckCircle2 size={15} style={{ flexShrink: 0, marginTop: "1px" }} />
              <span>{successMsg}</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: workbook ? "1fr 1fr" : "1fr",
            gap: "8px",
            padding: "12px 18px",
            borderTop: "1px solid var(--border)",
            background: "var(--bg-deep)",
          }}
        >
          {workbook && (
            <button
              type="button"
              disabled={!nameCol || extractedRows.length === 0 || applying || previewLoading}
              onClick={handleLinkRoster}
              style={{
                background: "var(--success)",
                color: "#ffffff",
                border: "none",
                borderRadius: "9px",
                padding: "10px",
                fontSize: "13px",
                fontWeight: 700,
                cursor: !nameCol || extractedRows.length === 0 || applying ? "not-allowed" : "pointer",
                opacity: !nameCol || extractedRows.length === 0 || applying || previewLoading ? 0.65 : 1,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "6px",
                margin: 0,
              }}
            >
              {applying ? <Loader2 size={15} className="animate-spin" /> : <Link2 size={15} />}
              <span>{applying ? "جاري الربط..." : "ربط"}</span>
            </button>
          )}

          <button
            type="button"
            disabled={applying || readingFile || resetting}
            onClick={onClose}
            style={{
              background: "var(--surface-hover)",
              color: "var(--text-secondary)",
              border: "1px solid var(--border-light)",
              borderRadius: "9px",
              padding: "10px",
              fontSize: "13px",
              fontWeight: 600,
              cursor: "pointer",
              margin: 0,
            }}
          >
            إغلاق
          </button>
        </div>
      </div>
    </div>
  );
}
