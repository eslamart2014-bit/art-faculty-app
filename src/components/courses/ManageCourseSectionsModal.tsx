"use client";

import { useEffect, useState } from "react";
import { BookOpen, Check, Layers, Plus, Trash2, Users, X } from "lucide-react";
import { supabase } from "@/lib/core/supabase";
import { staffFetch } from "@/lib/auth/staffAuthFetch";
import { getAcademicYearVariants } from "@/lib/students/codeHelper";

interface ManageCourseSectionsModalProps {
  isOpen: boolean;
  course: any;
  onClose: () => void;
  onUpdated: (updatedCourse: any) => void;
}

function sortSectionsList(list: string[]): string[] {
  return [...list].sort((a, b) => {
    const nA = parseInt(a, 10);
    const nB = parseInt(b, 10);
    if (!isNaN(nA) && !isNaN(nB)) return nA - nB;
    if (!isNaN(nA)) return -1;
    if (!isNaN(nB)) return 1;
    return a.localeCompare(b, "ar");
  });
}

export function syncCourseInLocalCaches(updatedCourse: any) {
  if (typeof window === "undefined" || !updatedCourse?.id) return;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith("cached_courses_")) {
        const list = JSON.parse(localStorage.getItem(k) || "[]");
        if (Array.isArray(list) && list.some((c: any) => c.id === updatedCourse.id)) {
          const next = list.map((c: any) => (c.id === updatedCourse.id ? { ...c, ...updatedCourse } : c));
          localStorage.setItem(k, JSON.stringify(next));
        }
      }
    }
    const attKey = `cache_attendance_${updatedCourse.id}`;
    const attRaw = localStorage.getItem(attKey);
    if (attRaw) {
      const parsed = JSON.parse(attRaw);
      localStorage.setItem(attKey, JSON.stringify({ ...parsed, course: { ...(parsed.course || {}), ...updatedCourse } }));
    }
    const evalKey = `cache_evaluations_${updatedCourse.id}`;
    const evalRaw = localStorage.getItem(evalKey);
    if (evalRaw) {
      const parsed = JSON.parse(evalRaw);
      localStorage.setItem(evalKey, JSON.stringify({ ...parsed, course: { ...(parsed.course || {}), ...updatedCourse } }));
    }
  } catch {}
}

export default function ManageCourseSectionsModal({
  isOpen,
  course,
  onClose,
  onUpdated,
}: ManageCourseSectionsModalProps) {
  const [courseType, setCourseType] = useState<"sections" | "lectures">("sections");
  const [availableSections, setAvailableSections] = useState<string[]>([]);
  const [sectionCounts, setSectionCounts] = useState<Record<string, number>>({});
  const [selectedSections, setSelectedSections] = useState<string[]>([]);
  const [customSecInput, setCustomSecInput] = useState<string>("");
  const [loadingSections, setLoadingSections] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);

  useEffect(() => {
    if (!isOpen || !course) return;
    const initialType: "sections" | "lectures" =
      course.course_type === "lectures" ? "lectures" : "sections";
    const initialSecs: string[] = Array.isArray(course.sections)
      ? course.sections.map((s: any) => String(s).trim()).filter(Boolean)
      : [];

    setCourseType(initialType);
    setSelectedSections(sortSectionsList(Array.from(new Set(initialSecs))));
    setCustomSecInput("");
    loadYearSections(course.academic_year, initialSecs);
  }, [isOpen, course?.id]);

  const loadYearSections = async (year: string, currentAssigned: string[]) => {
    setLoadingSections(true);
    try {
      const variants = getAcademicYearVariants(year || "");
      let allRows: any[] = [];
      let from = 0;

      while (true) {
        const { data, error } = await supabase
          .from("students")
          .select("section")
          .in("academic_year", variants.length > 0 ? variants : [year])
          .eq("is_active", true)
          .range(from, from + 999);
        if (error || !data || data.length === 0) break;
        allRows = allRows.concat(data);
        if (data.length < 1000) break;
        from += 1000;
      }

      const counts: Record<string, number> = {};
      allRows.forEach((r: any) => {
        const s = String(r.section ?? "").trim();
        if (s) counts[s] = (counts[s] || 0) + 1;
      });

      const mergedSet = new Set<string>([
        ...Object.keys(counts),
        ...currentAssigned.map((s) => String(s).trim()).filter(Boolean),
      ]);

      setSectionCounts(counts);
      setAvailableSections(sortSectionsList(Array.from(mergedSet)));
    } catch {
      setAvailableSections(sortSectionsList(Array.from(new Set(currentAssigned))));
    } finally {
      setLoadingSections(false);
    }
  };

  if (!isOpen || !course) return null;

  const originalSections: string[] = Array.isArray(course.sections)
    ? course.sections.map((s: any) => String(s).trim()).filter(Boolean)
    : [];

  const toggleSection = (sec: string) => {
    setSelectedSections((prev) =>
      prev.includes(sec)
        ? prev.filter((x) => x !== sec)
        : sortSectionsList([...prev, sec])
    );
  };

  const handleAddCustomSection = () => {
    const cleaned = customSecInput.trim();
    if (!cleaned) return;
    if (!availableSections.includes(cleaned)) {
      setAvailableSections((prev) => sortSectionsList([...prev, cleaned]));
    }
    if (!selectedSections.includes(cleaned)) {
      setSelectedSections((prev) => sortSectionsList([...prev, cleaned]));
    }
    setCustomSecInput("");
  };

  const addedSections = selectedSections.filter((s) => !originalSections.includes(s));
  const removedSections = originalSections.filter((s) => !selectedSections.includes(s));

  const handleSave = async () => {
    if (courseType === "sections" && selectedSections.length === 0) {
      alert("يرجى الإبقاء على سكشن واحد على الأقل، أو تحويل نظام المقرر إلى محاضرات عامة.");
      return;
    }

    setSaving(true);
    try {
      const finalSections = courseType === "sections" ? sortSectionsList(selectedSections) : [];
      const res = await staffFetch("/api/courses/manage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_sections",
          course_id: course.id,
          course_type: courseType,
          sections: finalSections,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        alert("تعذر حفظ تعديلات السكاشن: " + (data.message || data.error || `خطأ في السيرفر (${res.status})`));
        return;
      }

      const updatedCourse = data.course || {
        ...course,
        course_type: courseType,
        sections: finalSections,
      };
      syncCourseInLocalCaches(updatedCourse);
      onUpdated(updatedCourse);
      onClose();
    } catch (err: any) {
      alert("فشل الاتصال بالسيرفر لحفظ السكاشن: " + (err?.message || "تأكد من اتصالك بالإنترنت"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0, 0, 0, 0.76)",
        zIndex: 10000,
        display: "flex",
        justifyContent: "center",
        alignItems: "center",
        padding: "16px",
        direction: "rtl",
        boxSizing: "border-box",
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "100%",
          maxWidth: "430px",
          maxHeight: "88vh",
          display: "flex",
          flexDirection: "column",
          background: "var(--surface)",
          border: "1px solid var(--border-light)",
          borderRadius: "16px",
          padding: "20px",
          boxSizing: "border-box",
        }}
      >
        {/* Header */}
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            paddingBottom: "14px",
            marginBottom: "14px",
            borderBottom: "1px solid var(--border)",
          }}
        >
          <div>
            <h3
              style={{
                margin: 0,
                fontSize: "16px",
                fontWeight: 600,
                color: "var(--text)",
                display: "flex",
                alignItems: "center",
                gap: "8px",
              }}
            >
              <Layers size={18} strokeWidth={1.5} color="var(--accent-ink)" />
              <span>إدارة السكاشن</span>
            </h3>
            <div style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "3px" }}>
              {course.name} • الفرقة {course.academic_year}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="btn-compact"
            title="إغلاق"
            style={{
              width: "30px",
              height: "30px",
              padding: 0,
              borderRadius: "8px",
              background: "var(--surface-hover)",
              border: "1px solid var(--border-light)",
              color: "var(--text-secondary)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
              margin: 0,
            }}
          >
            <X size={16} strokeWidth={1.5} />
          </button>
        </div>

        {/* Scrollable Content */}
        <div style={{ flexGrow: 1, overflowY: "auto", paddingLeft: "2px", display: "flex", flexDirection: "column", gap: "14px" }}>
          {/* Course Type Switcher */}
          <div>
            <label style={{ fontSize: "12px", fontWeight: 500, color: "var(--text-secondary)", display: "block", marginBottom: "6px" }}>
              نظام المقرر:
            </label>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
              <button
                type="button"
                onClick={() => setCourseType("sections")}
                style={{
                  padding: "9px 10px",
                  borderRadius: "8px",
                  border: courseType === "sections" ? "1.5px solid var(--primary)" : "1px solid var(--border-light)",
                  background: courseType === "sections" ? "rgba(37, 99, 235, 0.14)" : "var(--bg-deep)",
                  color: courseType === "sections" ? "var(--accent-ink)" : "var(--text-secondary)",
                  fontSize: "12.5px",
                  fontWeight: 600,
                  cursor: "pointer",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: "6px",
                  margin: 0,
                }}
              >
                <Users size={14} strokeWidth={1.5} />
                <span>سكاشن مخصصة</span>
              </button>
              <button
                type="button"
                onClick={() => setCourseType("lectures")}
                style={{
                  padding: "9px 10px",
                  borderRadius: "8px",
                  border: courseType === "lectures" ? "1.5px solid var(--success)" : "1px solid var(--border-light)",
                  background: courseType === "lectures" ? "rgba(16, 185, 129, 0.14)" : "var(--bg-deep)",
                  color: courseType === "lectures" ? "var(--success-ink)" : "var(--text-secondary)",
                  fontSize: "12.5px",
                  fontWeight: 600,
                  cursor: "pointer",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: "6px",
                  margin: 0,
                }}
              >
                <BookOpen size={14} strokeWidth={1.5} />
                <span>محاضرات (كل الفرقة)</span>
              </button>
            </div>
          </div>

          {courseType === "lectures" ? (
            <div
              style={{
                background: "var(--bg-deep)",
                border: "1px solid rgba(16, 185, 129, 0.3)",
                borderRadius: "10px",
                padding: "14px",
                fontSize: "12.5px",
                color: "var(--text-secondary)",
                lineHeight: 1.6,
              }}
            >
              في نظام <strong style={{ color: "var(--success-ink)" }}>المحاضرات العامة</strong>، يشمل المقرر جميع طلاب الفرقة ({course.academic_year}) تلقائياً بجميع سكاشنهم دون استثناء.
            </div>
          ) : (
            <>
              {/* Currently Assigned Sections List with Quick Remove */}
              <div
                style={{
                  background: "var(--bg-deep)",
                  border: "1px solid var(--border)",
                  borderRadius: "10px",
                  padding: "12px",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
                  <span style={{ fontSize: "12px", fontWeight: 600, color: "var(--text)" }}>
                    السكاشن المضافة للمقرر حالياً:
                  </span>
                  <span className="tabular-nums" style={{ fontSize: "11.5px", color: "var(--accent-ink)", fontWeight: 600 }}>
                    {selectedSections.length} سكشن
                  </span>
                </div>

                {selectedSections.length === 0 ? (
                  <div style={{ fontSize: "12px", color: "var(--error-ink)", textAlign: "center", padding: "6px 0" }}>
                    لم يتم تحديد أي سكشن — يرجى إضافة سكشن واحد على الأقل من القائمة أدناه.
                  </div>
                ) : (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                    {selectedSections.map((sec) => (
                      <div
                        key={sec}
                        className="tabular-nums"
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "6px",
                          background: "rgba(16, 185, 129, 0.14)",
                          border: "1px solid rgba(16, 185, 129, 0.4)",
                          color: "var(--text)",
                          padding: "4px 10px",
                          borderRadius: "8px",
                          fontSize: "12px",
                          fontWeight: 600,
                        }}
                      >
                        <span>سكشن {sec}</span>
                        {sectionCounts[sec] !== undefined && (
                          <span style={{ fontSize: "10.5px", color: "var(--success-ink)", fontWeight: 500 }}>
                            ({sectionCounts[sec]})
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => toggleSection(sec)}
                          title={`إزالة سكشن ${sec}`}
                          style={{
                            background: "transparent",
                            border: "none",
                            color: "var(--error-ink)",
                            cursor: "pointer",
                            padding: "2px",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            margin: 0,
                          }}
                        >
                          <Trash2 size={12} strokeWidth={1.5} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* All Available Sections Grid (Add / Remove Toggle) */}
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
                  <span style={{ fontSize: "12px", fontWeight: 500, color: "var(--text-secondary)" }}>
                    سكاشن الفرقة المتاحة (اضغط للإضافة أو الإزالة):
                  </span>
                  {availableSections.length > 0 && (
                    <div style={{ display: "flex", gap: "6px" }}>
                      <button
                        type="button"
                        onClick={() => setSelectedSections(sortSectionsList([...availableSections]))}
                        style={{
                          padding: "3px 8px",
                          fontSize: "11px",
                          borderRadius: "6px",
                          background: "var(--surface-hover)",
                          border: "1px solid var(--border-light)",
                          color: "var(--accent-ink)",
                          cursor: "pointer",
                          margin: 0,
                        }}
                      >
                        تحديد الكل
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedSections([])}
                        style={{
                          padding: "3px 8px",
                          fontSize: "11px",
                          borderRadius: "6px",
                          background: "var(--surface-hover)",
                          border: "1px solid var(--border-light)",
                          color: "var(--error-ink)",
                          cursor: "pointer",
                          margin: 0,
                        }}
                      >
                        إلغاء الكل
                      </button>
                    </div>
                  )}
                </div>

                {loadingSections ? (
                  <div style={{ textAlign: "center", padding: "18px", fontSize: "12.5px", color: "var(--text-muted)" }}>
                    جاري قراءة سكاشن الفرقة...
                  </div>
                ) : (
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fill, minmax(105px, 1fr))",
                      gap: "8px",
                    }}
                  >
                    {availableSections.map((sec) => {
                      const active = selectedSections.includes(sec);
                      return (
                        <button
                          key={sec}
                          type="button"
                          onClick={() => toggleSection(sec)}
                          className="tabular-nums"
                          style={{
                            padding: "9px 8px",
                            borderRadius: "8px",
                            border: active ? "1.5px solid var(--success)" : "1px solid var(--border-light)",
                            background: active ? "rgba(16, 185, 129, 0.14)" : "var(--bg-deep)",
                            color: active ? "var(--text)" : "var(--text-secondary)",
                            cursor: "pointer",
                            display: "flex",
                            flexDirection: "column",
                            alignItems: "center",
                            gap: "2px",
                            margin: 0,
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: "5px", fontSize: "12.5px", fontWeight: 600 }}>
                            {active ? (
                              <Check size={13} strokeWidth={2} color="var(--success-ink)" />
                            ) : (
                              <Plus size={13} strokeWidth={1.5} color="var(--text-muted)" />
                            )}
                            <span>سكشن {sec}</span>
                          </div>
                          {sectionCounts[sec] !== undefined && (
                            <span style={{ fontSize: "10.5px", color: active ? "var(--success-ink)" : "var(--text-muted)" }}>
                              {sectionCounts[sec]} طالب
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Manual Add Section Number */}
              <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                <input
                  type="text"
                  value={customSecInput}
                  onChange={(e) => setCustomSecInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleAddCustomSection();
                    }
                  }}
                  placeholder="إضافة رقم سكشن آخر يدوياً (مثال: 7)..."
                  className="tabular-nums"
                  style={{
                    flex: 1,
                    padding: "8px 10px",
                    borderRadius: "8px",
                    background: "var(--bg-deep)",
                    border: "1px solid var(--border-light)",
                    color: "var(--text)",
                    fontSize: "12px",
                    outline: "none",
                  }}
                />
                <button
                  type="button"
                  onClick={handleAddCustomSection}
                  disabled={!customSecInput.trim()}
                  style={{
                    padding: "8px 12px",
                    borderRadius: "8px",
                    background: customSecInput.trim() ? "var(--surface-hover)" : "var(--bg-deep)",
                    border: "1px solid var(--border-light)",
                    color: customSecInput.trim() ? "var(--accent-ink)" : "var(--text-muted)",
                    fontSize: "12px",
                    fontWeight: 600,
                    cursor: customSecInput.trim() ? "pointer" : "not-allowed",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "4px",
                    margin: 0,
                  }}
                >
                  <Plus size={14} strokeWidth={1.5} />
                  <span>إضافة</span>
                </button>
              </div>

              {/* Live Diff Summary */}
              {(addedSections.length > 0 || removedSections.length > 0) && (
                <div
                  className="tabular-nums"
                  style={{
                    background: "var(--bg-deep)",
                    border: "1px dashed var(--border-light)",
                    borderRadius: "8px",
                    padding: "9px 12px",
                    fontSize: "11.5px",
                    display: "flex",
                    flexDirection: "column",
                    gap: "4px",
                  }}
                >
                  {addedSections.length > 0 && (
                    <div style={{ color: "var(--success-ink)" }}>
                      + سيتم إضافة: سكشن {addedSections.join("، ")}
                    </div>
                  )}
                  {removedSections.length > 0 && (
                    <div style={{ color: "var(--warning-ink)" }}>
                      − سيتم إزالة: سكشن {removedSections.join("، ")}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer Actions */}
        <div
          style={{
            display: "flex",
            gap: "8px",
            marginTop: "16px",
            paddingTop: "14px",
            borderTop: "1px solid var(--border)",
          }}
        >
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            style={{
              flex: 2,
              padding: "11px",
              borderRadius: "8px",
              background: "var(--success)",
              border: "1px solid var(--success)",
              color: "#ffffff",
              fontSize: "13.5px",
              fontWeight: 600,
              cursor: saving ? "not-allowed" : "pointer",
              opacity: saving ? 0.7 : 1,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              gap: "6px",
              margin: 0,
            }}
          >
            <Check size={16} strokeWidth={1.5} />
            <span>{saving ? "جاري الحفظ..." : "حفظ السكاشن"}</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            style={{
              flex: 1,
              padding: "11px",
              borderRadius: "8px",
              background: "var(--surface-hover)",
              border: "1px solid var(--border-light)",
              color: "var(--text-secondary)",
              fontSize: "13px",
              fontWeight: 500,
              cursor: "pointer",
              margin: 0,
            }}
          >
            إلغاء
          </button>
        </div>
      </div>
    </div>
  );
}
