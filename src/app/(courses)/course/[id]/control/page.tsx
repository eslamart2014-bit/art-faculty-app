"use client";

import { useEffect, useMemo, useState, use } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ClipboardCheck,
  FileSpreadsheet,
  FileText,
  Filter,
  FolderKanban,
  Printer,
  Save,
  Search,
  Settings2,
  Shield,
  Table2,
  Users,
  X,
} from "lucide-react";
import { supabase } from "@/lib/core/supabase";
import { getCurrentWeekRange } from "@/lib/core/dateHelpers";
import { getTermAndWeekInfo } from "@/lib/core/termHelper";
import { formatInstructorTitle } from "@/lib/courses/academicHelper";
import { downloadPdf } from "@/lib/courses/downloadPdf";
import {
  downloadStructuredExcel,
  downloadWordFromHtml,
  ExcelCellStyleHint,
  ExcelColumnSpec,
} from "@/lib/courses/exportReportFiles";

type RoundingMode = "integer" | "half" | "decimal" | "none";

interface ControlSettingsState {
  attendancePoints: number;
  maxAttendanceScore: number; // 0 = no cap
  mergeAttendance: boolean;
  countExcusedAsPresent: boolean;
  roundingMethod: RoundingMode;
  projectWeights: Record<string, number>;
}

async function fetchAllSupabaseRows(fetchPage: (from: number, to: number) => any) {
  let all: any[] = [];
  let from = 0;
  const pageSize = 1000;
  while (true) {
    const res = await fetchPage(from, from + pageSize - 1);
    const data = (res as any)?.data;
    if ((res as any)?.error || !data || data.length === 0) break;
    all = all.concat(data);
    if (data.length < pageSize) break;
    from += pageSize;
  }
  return all;
}

function applyRounding(val: number, mode: RoundingMode): number {
  if (!Number.isFinite(val)) return 0;
  if (mode === "integer") return Math.round(val);
  if (mode === "half") return Math.round(val * 2) / 2;
  if (mode === "decimal") return Math.round(val * 10) / 10;
  return Math.round(val * 100) / 100;
}

export default function ControlPage({ params }: { params: Promise<{ id: string }> }) {
  const router = useRouter();
  const resolvedParams = use(params);
  const courseId = resolvedParams.id;

  const [loading, setLoading] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);
  const [saveBanner, setSaveBanner] = useState<string>("");
  const [busyExportKey, setBusyExportKey] = useState<string | null>(null);

  const [activeView, setActiveView] = useState<"exports" | "ledger" | "settings">("exports");

  const [course, setCourse] = useState<any>(null);
  const [students, setStudents] = useState<any[]>([]);
  const [attendance, setAttendance] = useState<any[]>([]);
  const [projects, setProjects] = useState<any[]>([]);
  const [evaluations, setEvaluations] = useState<any[]>([]);
  const [weeks, setWeeks] = useState<
    { key: string; name: string; subtitle: string; start: Date; end: Date }[]
  >([]);
  const [instructorName, setInstructorName] = useState<string>("........................");

  const [selectedSections, setSelectedSections] = useState<string[]>([]);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [statusFilter, setStatusFilter] = useState<"all" | "complete" | "incomplete" | "deprived">(
    "all"
  );

  // Control Grading Settings
  const [attendancePoints, setAttendancePoints] = useState<number>(1);
  const [maxAttendanceScore, setMaxAttendanceScore] = useState<number>(0);
  const [mergeAttendance, setMergeAttendance] = useState<boolean>(true);
  const [countExcusedAsPresent, setCountExcusedAsPresent] = useState<boolean>(false);
  const [projectWeights, setProjectWeights] = useState<Record<string, number>>({});
  const [roundingMethod, setRoundingMethod] = useState<RoundingMode>("integer");

  useEffect(() => {
    fetchControlData();
  }, [courseId]);

  const getEffectiveSection = (s: any, courseObj: any = course): string => {
    const override = courseObj?.student_section_overrides?.[s.id];
    if (override !== undefined && override !== null && String(override).trim() !== "") {
      return String(override).trim();
    }
    return s.section ? String(s.section).trim() : "تخلفات";
  };

  const fetchControlData = async () => {
    setLoading(true);
    try {
      const [courseRes, userRes, systemTermsRes] = await Promise.all([
        supabase.from("courses").select("*").eq("id", courseId).single(),
        supabase.auth.getUser(),
        fetch("/api/public/settings", { cache: "no-store" })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
      ]);

      const courseData = courseRes.data;
      if (courseData) setCourse(courseData);

      const [allAttendance, allEvaluations, allYearStudents, makeupRes, profileRes] =
        await Promise.all([
          fetchAllSupabaseRows((from, to) =>
            supabase
              .from("attendance")
              .select("student_id, date, status, note, course_id, id")
              .eq("course_id", courseId)
              .range(from, to)
          ),
          fetchAllSupabaseRows((from, to) =>
            supabase.from("evaluations").select("*").eq("course_id", courseId).range(from, to)
          ),
          courseData
            ? fetchAllSupabaseRows((from, to) =>
                supabase
                  .from("students")
                  .select("id, full_name, student_code, academic_year, section, is_active")
                  .eq("academic_year", courseData.academic_year)
                  .eq("is_active", true)
                  .range(from, to)
              )
            : Promise.resolve([]),
          courseData?.makeup_students?.length > 0
            ? supabase
                .from("students")
                .select("id, full_name, student_code, academic_year, section, is_active")
                .in("id", courseData.makeup_students)
                .eq("is_active", true)
            : Promise.resolve({ data: [] }),
          userRes.data?.user
            ? supabase
                .from("profiles")
                .select("full_name, degree, role")
                .eq("id", userRes.data.user.id)
                .single()
            : Promise.resolve({ data: null }),
        ]);

      const makeupIds = courseData?.makeup_students || [];
      const excluded = courseData?.excluded_students || [];
      const courseSections =
        Array.isArray(courseData?.sections) && courseData.sections.length > 0
          ? courseData.sections.map((s: string) => String(s).trim())
          : null;

      const mergedStudents = [...(allYearStudents || []), ...(makeupRes.data || [])]
        .filter((s: any, index: number, self: any[]) => {
          if (s.is_active === false) return false;
          if (excluded.includes(s.id)) return false;
          if (index !== self.findIndex((t) => t.id === s.id)) return false;
          const effSec = getEffectiveSection(s, courseData);
          if (courseSections && !makeupIds.includes(s.id)) {
            if (!courseSections.includes(effSec)) return false;
          }
          return true;
        })
        .sort((a, b) => {
          const secA = parseInt(getEffectiveSection(a, courseData), 10) || 999;
          const secB = parseInt(getEffectiveSection(b, courseData), 10) || 999;
          if (secA !== secB) return secA - secB;
          return a.full_name.localeCompare(b.full_name, "ar");
        });

      setStudents(mergedStudents);

      const uniqueSecs = Array.from(
        new Set(mergedStudents.map((s: any) => getEffectiveSection(s, courseData)))
      ).sort((a: string, b: string) => {
        const numA = parseInt(a, 10);
        const numB = parseInt(b, 10);
        if (!isNaN(numA) && !isNaN(numB)) return numA - numB;
        if (!isNaN(numA)) return -1;
        if (!isNaN(numB)) return 1;
        return a.localeCompare(b, "ar");
      });
      setSelectedSections(uniqueSecs);

      if (userRes.data?.user) {
        const profile = profileRes.data;
        if (profile && profile.full_name) {
          setInstructorName(formatInstructorTitle(profile));
        } else {
          setInstructorName(userRes.data.user.email || "........................");
        }
      }

      setAttendance(allAttendance || []);
      setEvaluations(allEvaluations || []);

      // Active non-archived projects sorted deterministically by numeric creation ID
      const activeProjects = (courseData?.custom_week_names?.__projects__ || [])
        .filter((p: any) => !p.is_archived)
        .sort((a: any, b: any) => (Number(a.id) || 0) - (Number(b.id) || 0));
      setProjects(activeProjects);

      // Load saved control settings (Supabase __control_settings__ -> localStorage fallback -> project defaults)
      let savedSettings: Partial<ControlSettingsState> | null =
        courseData?.custom_week_names?.__control_settings__ || null;

      if (!savedSettings && typeof window !== "undefined") {
        try {
          const localRaw = localStorage.getItem(`control_settings_${courseId}`);
          if (localRaw) savedSettings = JSON.parse(localRaw);
        } catch {}
      }

      const defaultWeights: Record<string, number> = {};
      activeProjects.forEach((p: any) => {
        const savedW = savedSettings?.projectWeights?.[p.id];
        defaultWeights[p.id] =
          savedW !== undefined && savedW !== null ? Number(savedW) : Number(p.max_score) || 0;
      });
      setProjectWeights(defaultWeights);

      if (savedSettings) {
        if (savedSettings.attendancePoints !== undefined)
          setAttendancePoints(Number(savedSettings.attendancePoints) || 0);
        if (savedSettings.maxAttendanceScore !== undefined)
          setMaxAttendanceScore(Number(savedSettings.maxAttendanceScore) || 0);
        if (savedSettings.mergeAttendance !== undefined)
          setMergeAttendance(Boolean(savedSettings.mergeAttendance));
        if (savedSettings.countExcusedAsPresent !== undefined)
          setCountExcusedAsPresent(Boolean(savedSettings.countExcusedAsPresent));
        if (savedSettings.roundingMethod) setRoundingMethod(savedSettings.roundingMethod);
      }

      // Build official weeks list
      if (courseData) {
        const arabicNumbers = [
          "الأول",
          "الثاني",
          "الثالث",
          "الرابع",
          "الخامس",
          "السادس",
          "السابع",
          "الثامن",
          "التاسع",
          "العاشر",
          "الحادي عشر",
          "الثاني عشر",
          "الثالث عشر",
          "الرابع عشر",
          "الخامس عشر",
          "السادس عشر",
          "السابع عشر",
          "الثامن عشر",
          "التاسع عشر",
          "العشرون",
        ];

        let termStartDateStr: string | null = null;
        const courseCreatedAt = courseData.created_at
          ? new Date(courseData.created_at)
          : new Date();

        if (systemTermsRes) {
          const t2s = systemTermsRes.term2_start;
          const t1s = systemTermsRes.term1_start;
          if (
            t2s &&
            (courseCreatedAt >= new Date(t2s + "T00:00:00") ||
              new Date() >= new Date(t2s + "T00:00:00"))
          ) {
            termStartDateStr = t2s;
          } else if (t1s) {
            termStartDateStr = t1s;
          }
        }

        let startRefDate: Date;
        if (termStartDateStr) {
          const [y, m, d] = termStartDateStr.split("-").map(Number);
          startRefDate = new Date(y, m - 1, d, 0, 0, 0);
        } else {
          startRefDate = courseData.created_at ? new Date(courseData.created_at) : new Date();
        }

        const dayOfWeek = startRefDate.getDay();
        const daysToSubtract = (dayOfWeek + 1) % 7;
        const termStart = new Date(startRefDate);
        termStart.setDate(startRefDate.getDate() - daysToSubtract);
        termStart.setHours(0, 0, 0, 0);

        const { startOfWeek: currentWeekStart } = getCurrentWeekRange();
        let maxAttDate = new Date(currentWeekStart);

        (allAttendance || []).forEach((a: any) => {
          if (a.date) {
            const [ay, am, ad] = a.date.split("-").map(Number);
            const d = new Date(ay, am - 1, ad);
            const dow = d.getDay();
            const sub = (dow + 1) % 7;
            const s = new Date(d);
            s.setDate(d.getDate() - sub);
            s.setHours(0, 0, 0, 0);
            if (s > maxAttDate) maxAttDate = s;
          }
        });

        const weeksList = [];
        let current = new Date(termStart);
        let index = 0;
        if (current > maxAttDate) current = new Date(maxAttDate);

        const toLocalKey = (dt: Date) =>
          `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(
            dt.getDate()
          ).padStart(2, "0")}`;

        while (current <= maxAttDate) {
          const key = toLocalKey(current);
          const end = new Date(current);
          end.setDate(current.getDate() + 6);
          end.setHours(23, 59, 59, 999);

          const sDay = current.getDate();
          const sMonth = current.getMonth() + 1;
          const eDay = end.getDate();
          const eMonth = end.getMonth() + 1;
          const subtitle =
            sMonth === eMonth
              ? `من ${sDay} إلى ${eDay} / ${eMonth}`
              : `من ${sDay}/${sMonth} إلى ${eDay}/${eMonth}`;

          const defaultName = `الأسبوع ${arabicNumbers[index] || index + 1}`;
          const name = courseData.custom_week_names?.[key] || defaultName;

          weeksList.push({
            key,
            name,
            subtitle,
            start: new Date(current),
            end: new Date(end),
          });

          current.setDate(current.getDate() + 7);
          index++;
        }

        setWeeks(weeksList);
      }
    } catch (err) {
      console.error("Control Portal load error:", err);
    } finally {
      setLoading(false);
    }
  };

  // Persist locally whenever settings change
  useEffect(() => {
    if (!courseId || loading) return;
    try {
      const payload: ControlSettingsState = {
        attendancePoints,
        maxAttendanceScore,
        mergeAttendance,
        countExcusedAsPresent,
        roundingMethod,
        projectWeights,
      };
      localStorage.setItem(`control_settings_${courseId}`, JSON.stringify(payload));
    } catch {}
  }, [
    courseId,
    loading,
    attendancePoints,
    maxAttendanceScore,
    mergeAttendance,
    countExcusedAsPresent,
    roundingMethod,
    projectWeights,
  ]);

  const handleSaveSettingsToCloud = async () => {
    if (!course) return;
    setSavingSettings(true);
    setSaveBanner("");
    try {
      const payload: ControlSettingsState = {
        attendancePoints,
        maxAttendanceScore,
        mergeAttendance,
        countExcusedAsPresent,
        roundingMethod,
        projectWeights,
      };
      const updatedCustom = {
        ...(course.custom_week_names || {}),
        __control_settings__: payload,
      };
      const { error } = await supabase
        .from("courses")
        .update({ custom_week_names: updatedCustom })
        .eq("id", courseId);
      if (error) throw error;
      setCourse({ ...course, custom_week_names: updatedCustom });
      setSaveBanner("تم حفظ إعدادات وأوزان الكنترول في قاعدة البيانات بنجاح.");
      setTimeout(() => setSaveBanner(""), 3500);
    } catch (e: any) {
      alert("تعذر حفظ الإعدادات سحابياً: " + (e?.message || "خطأ غير معروف"));
    } finally {
      setSavingSettings(false);
    }
  };

  const availableSections = useMemo(() => {
    return Array.from(new Set(students.map((s) => getEffectiveSection(s)))).sort((a, b) => {
      const numA = parseInt(a, 10);
      const numB = parseInt(b, 10);
      if (!isNaN(numA) && !isNaN(numB)) return numA - numB;
      if (!isNaN(numA)) return -1;
      if (!isNaN(numB)) return 1;
      return a.localeCompare(b, "ar");
    });
  }, [students, course]);

  // Core Control Computation Engine (100% consistent with Weekly Detailed Attendance & Active Projects)
  const computedRows = useMemo(() => {
    return students
      .filter((s) => selectedSections.includes(getEffectiveSection(s)))
      .map((s) => {
        const sec = getEffectiveSection(s);

        // Count distinct weeks attended vs excused
        let presentWeeks = 0;
        let excusedWeeks = 0;

        if (weeks.length > 0) {
          weeks.forEach((w) => {
            const weekAtts = attendance.filter((a) => {
              if (String(a.student_id) !== String(s.id)) return false;
              if (a.date === w.key) return true;
              if (w.start && w.end && a.date) {
                const [ay, am, ad] = a.date.split("-").map(Number);
                const aDate = new Date(ay, am - 1, ad, 12, 0, 0);
                return aDate >= w.start && aDate <= w.end;
              }
              return false;
            });
            if (weekAtts.some((a) => a.status === "حاضر")) {
              presentWeeks++;
            } else if (weekAtts.some((a) => a.status === "غياب بعذر")) {
              excusedWeeks++;
            }
          });
        } else {
          // Fallback if weeks list is empty
          const uniqueDates = new Set(
            attendance
              .filter((a) => String(a.student_id) === String(s.id) && a.status === "حاضر")
              .map((a) => a.date)
          );
          presentWeeks = uniqueDates.size;
        }

        const countedWeeks = presentWeeks + (countExcusedAsPresent ? excusedWeeks : 0);
        let rawAttendanceScore = countedWeeks * (Number(attendancePoints) || 0);
        if (maxAttendanceScore > 0 && rawAttendanceScore > maxAttendanceScore) {
          rawAttendanceScore = maxAttendanceScore;
        }
        const displayAttendanceScore = applyRounding(rawAttendanceScore, roundingMethod);

        let rawProjectsSum = 0;
        let weightedProjectsSum = 0;
        let evaluatedProjectsCount = 0;
        const missingProjectNames: string[] = [];
        const perProject: Record<
          string,
          { hasEval: boolean; raw: number; weighted: number; displayWeighted: number }
        > = {};

        projects.forEach((p) => {
          const ev = evaluations.find(
            (e) =>
              String(e.student_id) === String(s.id) &&
              ((e.project_id && String(e.project_id) === String(p.id)) ||
                (e.project_name &&
                  p.name &&
                  String(e.project_name).trim() === String(p.name).trim()))
          );

          const hasEval = Boolean(ev && ev.score !== null && ev.score !== undefined);
          const rawScore = hasEval ? Number(ev.score) || 0 : 0;
          if (hasEval) {
            evaluatedProjectsCount++;
          } else {
            missingProjectNames.push(p.name);
          }

          const maxScore = Number(p.max_score) || 1;
          const trueWeight =
            projectWeights[p.id] !== undefined
              ? Number(projectWeights[p.id]) || 0
              : Number(p.max_score) || 0;

          const weighted = maxScore > 0 ? (rawScore / maxScore) * trueWeight : 0;
          const displayWeighted = applyRounding(weighted, roundingMethod);

          rawProjectsSum += rawScore;
          weightedProjectsSum += weighted;

          perProject[p.id] = {
            hasEval,
            raw: rawScore,
            weighted,
            displayWeighted,
          };
        });

        const unroundedTotal = mergeAttendance
          ? rawAttendanceScore + weightedProjectsSum
          : weightedProjectsSum;

        const finalTotal = applyRounding(unroundedTotal, roundingMethod);
        const projectsOnlyTotal = applyRounding(weightedProjectsSum, roundingMethod);

        const isDeprived = projects.length > 0 ? evaluatedProjectsCount === 0 : countedWeeks === 0;
        const isIncomplete =
          projects.length > 0 &&
          evaluatedProjectsCount > 0 &&
          evaluatedProjectsCount < projects.length;

        let statusLabel = "مستوفٍ";
        if (isDeprived) {
          statusLabel = projects.length > 0 ? "لم يسلّم أي مشروع" : "غياب كامل";
        } else if (isIncomplete) {
          statusLabel = `ناقص (${missingProjectNames.length}) مشروع`;
        }

        return {
          student: s,
          id: s.id,
          studentCode: s.student_code ? String(s.student_code) : "—",
          fullName: s.full_name,
          section: sec,
          presentWeeks,
          excusedWeeks,
          countedWeeks,
          rawAttendanceScore,
          displayAttendanceScore,
          perProject,
          rawProjectsSum: Math.round(rawProjectsSum * 100) / 100,
          projectsOnlyTotal,
          finalTotal,
          evaluatedProjectsCount,
          missingProjectNames,
          isDeprived,
          isIncomplete,
          statusLabel,
        };
      });
  }, [
    students,
    selectedSections,
    weeks,
    attendance,
    evaluations,
    projects,
    attendancePoints,
    maxAttendanceScore,
    mergeAttendance,
    countExcusedAsPresent,
    projectWeights,
    roundingMethod,
    course,
  ]);

  // Summary Audit Metrics
  const auditStats = useMemo(() => {
    const totalProjectsWeight = projects.reduce((acc, p) => {
      const w =
        projectWeights[p.id] !== undefined
          ? Number(projectWeights[p.id]) || 0
          : Number(p.max_score) || 0;
      return acc + w;
    }, 0);

    const maxPossibleAttendance =
      maxAttendanceScore > 0
        ? maxAttendanceScore
        : weeks.length * (Number(attendancePoints) || 0);

    const maxTotalCoursework = mergeAttendance
      ? Math.round((totalProjectsWeight + maxPossibleAttendance) * 100) / 100
      : Math.round(totalProjectsWeight * 100) / 100;

    const totalStudents = computedRows.length;
    const deprivedCount = computedRows.filter((r) => r.isDeprived).length;
    const incompleteCount = computedRows.filter((r) => r.isIncomplete).length;
    const completeCount = totalStudents - deprivedCount - incompleteCount;

    const avgScore =
      totalStudents > 0
        ? Math.round(
            (computedRows.reduce((acc, r) => acc + r.finalTotal, 0) / totalStudents) * 10
          ) / 10
        : 0;

    return {
      totalStudents,
      totalProjectsWeight: Math.round(totalProjectsWeight * 100) / 100,
      maxPossibleAttendance: Math.round(maxPossibleAttendance * 100) / 100,
      maxTotalCoursework,
      deprivedCount,
      incompleteCount,
      completeCount,
      avgScore,
    };
  }, [computedRows, projects, projectWeights, maxAttendanceScore, weeks.length, attendancePoints, mergeAttendance]);

  // Filtered rows for live ledger
  const ledgerRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return computedRows.filter((r) => {
      if (statusFilter === "complete" && (r.isDeprived || r.isIncomplete)) return false;
      if (statusFilter === "incomplete" && !r.isIncomplete) return false;
      if (statusFilter === "deprived" && !r.isDeprived) return false;
      if (q) {
        const matchName = r.fullName.toLowerCase().includes(q);
        const matchCode = r.studentCode.toLowerCase().includes(q);
        if (!matchName && !matchCode) return false;
      }
      return true;
    });
  }, [computedRows, searchQuery, statusFilter]);

  // ============================================================================
  // Report Builders (Generate Unified Structured Data for Excel + HTML for Word/PDF)
  // ============================================================================
  const buildReportPayload = async (
    reportType: "detailed_control" | "official_summary" | "raw_scores" | "deprived_incomplete"
  ) => {
    const termInfo = await getTermAndWeekInfo();
    const secLabel =
      selectedSections.length === availableSections.length
        ? "جميع السكاشن"
        : `السكاشن: ${selectedSections.join(" ، ")}`;

    const columns: ExcelColumnSpec[] = [];
    const rows: Record<string, any>[] = [];
    const cellStyles: Record<number, Record<string, ExcelCellStyleHint>> = {};
    let title = "";
    let subtitle = "";
    let filename = "";
    let orientation: "portrait" | "landscape" = "landscape";

    if (reportType === "detailed_control") {
      title = "كشف رصد أعمال السنة النهائي التفصيلي (الكنترول)";
      subtitle = `${secLabel} | الدرجة العظمى: ${auditStats.maxTotalCoursework} درجة ${
        termInfo ? "| " + termInfo : ""
      }`;
      filename = `${course?.name || "مقرر"}_كنترول_تفصيلي`;
      orientation = "landscape";

      columns.push(
        { header: "م", key: "idx", width: 6, align: "center" },
        { header: "كود الطالب", key: "code", width: 14, align: "center", isCode: true },
        { header: "اسم الطالب", key: "full_name", width: 30, align: "right" },
        { header: "السكشن", key: "section", width: 10, align: "center" },
        {
          header: "أسابيع الحضور",
          subHeader: `(من ${weeks.length})`,
          key: "att_weeks",
          width: 13,
          align: "center",
        },
        {
          header: "درجة الحضور",
          subHeader: `(من ${auditStats.maxPossibleAttendance})`,
          key: "att_score",
          width: 13,
          align: "center",
        }
      );

      projects.forEach((p) => {
        const w =
          projectWeights[p.id] !== undefined ? projectWeights[p.id] : Number(p.max_score) || 0;
        columns.push({
          header: p.name,
          subHeader: `(من ${w})`,
          key: `proj_${p.id}`,
          width: 15,
          align: "center",
        });
      });

      columns.push({
        header: mergeAttendance ? "المجموع النهائي لأعمال السنة" : "مجموع المشاريع النهائي",
        subHeader: `(من ${auditStats.maxTotalCoursework})`,
        key: "final_total",
        width: 18,
        align: "center",
        isTotal: true,
      });

      computedRows.forEach((r, i) => {
        const rowObj: Record<string, any> = {
          idx: i + 1,
          code: r.studentCode,
          full_name: r.fullName,
          section: r.section,
          att_weeks: r.countedWeeks,
          att_score: r.displayAttendanceScore,
          final_total: r.finalTotal,
        };
        projects.forEach((p) => {
          const cellInfo = r.perProject[p.id];
          rowObj[`proj_${p.id}`] = cellInfo ? cellInfo.displayWeighted : 0;
          if (!cellInfo?.hasEval) {
            cellStyles[i] = cellStyles[i] || {};
            cellStyles[i][`proj_${p.id}`] = { bgHex: "FFF1F2", fgHex: "9F1239" };
          }
        });
        if (r.isDeprived) {
          cellStyles[i] = cellStyles[i] || {};
          cellStyles[i].final_total = { bgHex: "FEE2E2", fgHex: "991B1B", bold: true };
        }
        rows.push(rowObj);
      });
    } else if (reportType === "official_summary") {
      title = "كشف تسليم الكنترول الرسمي المختصر (أعمال السنة)";
      subtitle = `${secLabel} | الدرجة النهائية من (${auditStats.maxTotalCoursework}) ${
        termInfo ? "| " + termInfo : ""
      }`;
      filename = `${course?.name || "مقرر"}_تسليم_الكنترول_الرسمي`;
      orientation = "portrait";

      columns.push(
        { header: "م", key: "idx", width: 7, align: "center" },
        { header: "كود الطالب", key: "code", width: 15, align: "center", isCode: true },
        { header: "اسم الطالب", key: "full_name", width: 34, align: "right" },
        { header: "السكشن", key: "section", width: 11, align: "center" },
        {
          header: "درجة أعمال السنة النهائية",
          subHeader: `(من ${auditStats.maxTotalCoursework})`,
          key: "final_total",
          width: 20,
          align: "center",
          isTotal: true,
        },
        { header: "ملاحظات الكنترول", key: "notes", width: 22, align: "center" }
      );

      computedRows.forEach((r, i) => {
        rows.push({
          idx: i + 1,
          code: r.studentCode,
          full_name: r.fullName,
          section: r.section,
          final_total: r.finalTotal,
          notes: r.isDeprived ? r.statusLabel : "",
        });
        if (r.isDeprived) {
          cellStyles[i] = {
            final_total: { bgHex: "FEE2E2", fgHex: "991B1B", bold: true },
            notes: { bgHex: "FEE2E2", fgHex: "991B1B", bold: true },
          };
        }
      });
    } else if (reportType === "raw_scores") {
      title = "كشف الدرجات الخام (قبل التحجيم والمعادلة)";
      subtitle = `${secLabel} | إجمالي الأسابيع: ${weeks.length} ${termInfo ? "| " + termInfo : ""}`;
      filename = `${course?.name || "مقرر"}_الدرجات_الخام`;
      orientation = "landscape";

      columns.push(
        { header: "م", key: "idx", width: 6, align: "center" },
        { header: "كود الطالب", key: "code", width: 14, align: "center", isCode: true },
        { header: "اسم الطالب", key: "full_name", width: 30, align: "right" },
        { header: "السكشن", key: "section", width: 10, align: "center" },
        { header: "مرات الحضور", key: "present", width: 12, align: "center" },
        { header: "أعذار مسجلة", key: "excused", width: 12, align: "center" }
      );

      projects.forEach((p) => {
        columns.push({
          header: p.name,
          subHeader: `(خام من ${p.max_score})`,
          key: `raw_${p.id}`,
          width: 15,
          align: "center",
        });
      });

      columns.push({
        header: "إجمالي المشاريع الخام",
        key: "raw_sum",
        width: 18,
        align: "center",
        isTotal: true,
      });

      computedRows.forEach((r, i) => {
        const rowObj: Record<string, any> = {
          idx: i + 1,
          code: r.studentCode,
          full_name: r.fullName,
          section: r.section,
          present: r.presentWeeks,
          excused: r.excusedWeeks,
          raw_sum: r.rawProjectsSum,
        };
        projects.forEach((p) => {
          const info = r.perProject[p.id];
          rowObj[`raw_${p.id}`] = info?.hasEval ? info.raw : "لم يقيم";
          if (!info?.hasEval) {
            cellStyles[i] = cellStyles[i] || {};
            cellStyles[i][`raw_${p.id}`] = { bgHex: "FFF1F2", fgHex: "9F1239" };
          }
        });
        rows.push(rowObj);
      });
    } else {
      title = "كشف مراجعة الطلاب المحرومين وغير المستوفين للتقييمات";
      subtitle = `${secLabel} | طلاب بحاجة لمراجعة قبل إغلاق الكنترول ${
        termInfo ? "| " + termInfo : ""
      }`;
      filename = `${course?.name || "مقرر"}_مراجعة_المحرومين_والناقصين`;
      orientation = "portrait";

      columns.push(
        { header: "م", key: "idx", width: 7, align: "center" },
        { header: "كود الطالب", key: "code", width: 14, align: "center", isCode: true },
        { header: "اسم الطالب", key: "full_name", width: 30, align: "right" },
        { header: "السكشن", key: "section", width: 10, align: "center" },
        { header: "الحضور", key: "att", width: 12, align: "center" },
        { header: "الحالة", key: "status", width: 18, align: "center" },
        { header: "المشاريع غير المقيمة", key: "missing_list", width: 32, align: "right" }
      );

      const target = computedRows.filter((r) => r.isDeprived || r.isIncomplete);
      target.forEach((r, i) => {
        rows.push({
          idx: i + 1,
          code: r.studentCode,
          full_name: r.fullName,
          section: r.section,
          att: `${r.presentWeeks}/${weeks.length}`,
          status: r.isDeprived ? "محروم (0 مشاريع)" : "ناقص تقييمات",
          missing_list:
            r.missingProjectNames.length > 0 ? r.missingProjectNames.join(" ، ") : "—",
        });
        cellStyles[i] = {
          status: r.isDeprived
            ? { bgHex: "FEE2E2", fgHex: "991B1B", bold: true }
            : { bgHex: "FEF3C7", fgHex: "92400E", bold: true },
        };
      });
    }

    // Also build crisp HTML table for Word (.doc) and PDF / Print
    const theadHtml = `
      <thead>
        <tr>
          ${columns
            .map(
              (c) => `
            <th style="padding: 5px 4px; font-size: 10.5px; text-align: ${
              c.align || "center"
            }; background-color: ${c.isTotal ? "#cbd5e1" : "#e2e8f0"};">
              <div>${c.header}</div>
              ${
                c.subHeader
                  ? `<div style="font-size: 9px; font-weight: normal; color: #334155; margin-top: 1px;">${c.subHeader}</div>`
                  : ""
              }
            </th>`
            )
            .join("")}
        </tr>
      </thead>
    `;

    const tbodyHtml =
      rows.length === 0
        ? `<tr><td colspan="${columns.length}" style="padding: 16px; text-align: center;">لا توجد حالات مسجلة في هذا الكشف</td></tr>`
        : rows
            .map((row, rIdx) => {
              const cells = columns
                .map((c) => {
                  const hint = cellStyles[rIdx]?.[c.key];
                  const bg = hint?.bgHex
                    ? `#${hint.bgHex}`
                    : c.isTotal
                    ? "#f1f5f9"
                    : "#ffffff";
                  const fg = hint?.fgHex ? `#${hint.fgHex}` : "#000000";
                  const fw = c.isTotal || hint?.bold || c.key === "full_name" ? "bold" : "normal";
                  return `<td style="padding: 4.5px 5px; font-size: 10.5px; text-align: ${
                    c.align || "center"
                  }; background-color: ${bg}; color: ${fg}; font-weight: ${fw};">${
                    row[c.key] ?? ""
                  }</td>`;
                })
                .join("");
              return `<tr>${cells}</tr>`;
            })
            .join("");

    const tableHtml = `
      <table style="width: 100%; border-collapse: collapse;">
        ${theadHtml}
        <tbody>${tbodyHtml}</tbody>
      </table>
    `;

    return {
      title,
      subtitle,
      filename,
      orientation,
      columns,
      rows,
      cellStyles,
      tableHtml,
    };
  };

  const handleExportAction = async (
    reportType: "detailed_control" | "official_summary" | "raw_scores" | "deprived_incomplete",
    format: "word" | "excel" | "pdf_modal"
  ) => {
    if (selectedSections.length === 0) {
      alert("يرجى اختيار سكشن واحد على الأقل من إعدادات السكاشن.");
      return;
    }
    const key = `${reportType}_${format}`;
    setBusyExportKey(key);
    try {
      const payload = await buildReportPayload(reportType);
      if (format === "excel") {
        await downloadStructuredExcel({
          filename: payload.filename,
          courseName: course?.name || "",
          academicYear: course?.academic_year || "",
          title: payload.title,
          subtitle: payload.subtitle,
          instructorName,
          orientation: payload.orientation,
          columns: payload.columns,
          rows: payload.rows,
          cellStyles: payload.cellStyles,
        });
      } else if (format === "word") {
        downloadWordFromHtml(
          payload.filename,
          course?.name || "",
          payload.title,
          payload.subtitle,
          payload.tableHtml,
          instructorName,
          payload.orientation,
          false
        );
      } else {
        await downloadPdf(
          `${payload.filename}.pdf`,
          course?.name || "",
          payload.title,
          payload.subtitle,
          payload.tableHtml,
          instructorName,
          payload.orientation,
          false
        );
      }
    } catch (e: any) {
      console.error("Control export error:", e);
      alert("حدث خطأ أثناء تصدير الكشف: " + (e?.message || ""));
    } finally {
      setBusyExportKey(null);
    }
  };

  if (loading && !course) {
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
          جاري تجهيز بوابة الكنترول ومراجعة الدرجات...
        </div>
      </div>
    );
  }

  const reportCards: {
    id: "detailed_control" | "official_summary" | "raw_scores" | "deprived_incomplete";
    title: string;
    badge: string;
    desc: string;
  }[] = [
    {
      id: "detailed_control",
      title: "كشف رصد أعمال السنة النهائي التفصيلي (الكنترول الشامل)",
      badge: "A4 بالعرض — شامل",
      desc: "يتضمن كود الطالب، السكشن، أسابيع ودرجة الحضور، درجات جميع المشاريع بعد المعادلة والتحجيم، والمجموع النهائي المعتمد لأعمال السنة.",
    },
    {
      id: "official_summary",
      title: "كشف تسليم الكنترول الرسمي المختصر (النهائي فقط)",
      badge: "A4 طولي — رسمي للكنترول",
      desc: "الكشف الرسمي النهائي الجاهز للتسليم للجنة الكنترول (م، كود الطالب، اسم الطالب، السكشن، درجة أعمال السنة النهائية، ملاحظات).",
    },
    {
      id: "raw_scores",
      title: "كشف الدرجات الخام (قبل التحجيم والمعادلة)",
      badge: "A4 بالعرض — أرشيف",
      desc: "يعرض مرات الحضور الفعلي والأعذار والدرجات الخام المرصودة لكل مشروع كما هي قبل تطبيق أوزان التحجيم أو التقريب.",
    },
    {
      id: "deprived_incomplete",
      title: "كشف مراجعة الطلاب المحرومين والناقصين في التقييمات",
      badge: `${auditStats.deprivedCount + auditStats.incompleteCount} حالة للمراجعة`,
      desc: "قائمة فورية بالطلاب الذين لم يُقيّموا في أي مشروع نهائياً أو لديهم مشاريع ناقصة مع ذكر اسم كل مشروع ناقص أمام الطالب.",
    },
  ];

  return (
    <div
      style={{
        padding: 0,
        maxWidth: "1040px",
        margin: "0 auto",
        minHeight: "100vh",
        display: "flex",
        flexDirection: "column",
        direction: "rtl",
        background: "var(--background)",
        color: "var(--text)",
      }}
    >
      {/* Top Bar */}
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
                flexShrink: 0,
              }}
            >
              <Shield size={18} strokeWidth={1.5} />
            </div>
            <div>
              <h1 style={{ margin: 0, fontSize: "16px", fontWeight: 600, color: "var(--text)" }}>
                بوابة الكنترول ورصد أعمال السنة
              </h1>
              <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                {course?.name} — الفرقة: {course?.academic_year}
              </div>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={handleSaveSettingsToCloud}
          disabled={savingSettings}
          style={{
            background: "var(--primary)",
            color: "#ffffff",
            border: "1px solid var(--primary)",
            padding: "8px 14px",
            borderRadius: "8px",
            fontSize: "12.5px",
            fontWeight: 600,
            cursor: savingSettings ? "not-allowed" : "pointer",
            display: "inline-flex",
            alignItems: "center",
            gap: "6px",
            margin: 0,
          }}
        >
          <Save size={14} strokeWidth={1.5} />
          <span>{savingSettings ? "جاري الحفظ..." : "حفظ أوزان الكنترول"}</span>
        </button>
      </div>

      {/* Save Toast Banner */}
      {saveBanner && (
        <div
          style={{
            margin: "12px 20px 0 20px",
            padding: "10px 14px",
            borderRadius: "8px",
            background: "rgba(16, 185, 129, 0.12)",
            border: "1px solid rgba(16, 185, 129, 0.3)",
            color: "var(--success-ink)",
            fontSize: "13px",
            display: "flex",
            alignItems: "center",
            gap: "8px",
          }}
        >
          <CheckCircle2 size={16} strokeWidth={1.5} />
          <span>{saveBanner}</span>
        </div>
      )}

      {/* Main Content */}
      <div style={{ padding: "18px 20px 32px 20px", flexGrow: 1 }}>
        {/* End-of-Term Audit Summary Strip */}
        <div
          className="tabular-nums"
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(195px, 1fr))",
            gap: "12px",
            marginBottom: "18px",
          }}
        >
          <div
            style={{
              background: "var(--surface)",
              border: "1px solid var(--border)",
              borderRadius: "12px",
              padding: "14px 16px",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                color: "var(--text-muted)",
                fontSize: "12px",
                marginBottom: "6px",
              }}
            >
              <span>إجمالي طلاب الكشف</span>
              <Users size={15} strokeWidth={1.5} color="var(--accent-ink)" />
            </div>
            <div style={{ fontSize: "22px", fontWeight: 700, color: "var(--text)" }}>
              {auditStats.totalStudents}
              <span style={{ fontSize: "12px", fontWeight: 500, color: "var(--text-muted)", marginRight: "6px" }}>
                طالب ({selectedSections.length} سكاشن)
              </span>
            </div>
          </div>

          <div
            style={{
              background: "var(--surface)",
              border: "1px solid var(--border)",
              borderRadius: "12px",
              padding: "14px 16px",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                color: "var(--text-muted)",
                fontSize: "12px",
                marginBottom: "6px",
              }}
            >
              <span>الدرجة العظمى لأعمال السنة</span>
              <Shield size={15} strokeWidth={1.5} color="var(--primary)" />
            </div>
            <div style={{ fontSize: "22px", fontWeight: 700, color: "var(--accent-ink)" }}>
              {auditStats.maxTotalCoursework}
              <span style={{ fontSize: "12px", fontWeight: 500, color: "var(--text-muted)", marginRight: "6px" }}>
                درجة (متوسط: {auditStats.avgScore})
              </span>
            </div>
          </div>

          <div
            style={{
              background: "var(--surface)",
              border: "1px solid var(--border)",
              borderRadius: "12px",
              padding: "14px 16px",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                color: "var(--text-muted)",
                fontSize: "12px",
                marginBottom: "6px",
              }}
            >
              <span>مستوفون لجميع المشاريع</span>
              <ClipboardCheck size={15} strokeWidth={1.5} color="var(--success-ink)" />
            </div>
            <div style={{ fontSize: "22px", fontWeight: 700, color: "var(--success-ink)" }}>
              {auditStats.completeCount}
              <span style={{ fontSize: "12px", fontWeight: 500, color: "var(--warning-ink)", marginRight: "8px" }}>
                ({auditStats.incompleteCount} ناقص تقييم)
              </span>
            </div>
          </div>

          <div
            style={{
              background: "var(--surface)",
              border: "1px solid var(--border)",
              borderRadius: "12px",
              padding: "14px 16px",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                color: "var(--text-muted)",
                fontSize: "12px",
                marginBottom: "6px",
              }}
            >
              <span>محرومون / بلا أي مشروع</span>
              <AlertTriangle size={15} strokeWidth={1.5} color="var(--error-ink)" />
            </div>
            <div
              style={{
                fontSize: "22px",
                fontWeight: 700,
                color: auditStats.deprivedCount > 0 ? "var(--error-ink)" : "var(--success-ink)",
              }}
            >
              {auditStats.deprivedCount}
              <span style={{ fontSize: "12px", fontWeight: 500, color: "var(--text-muted)", marginRight: "6px" }}>
                حالة
              </span>
            </div>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div
          style={{
            display: "flex",
            gap: "8px",
            marginBottom: "18px",
            overflowX: "auto",
            paddingBottom: "4px",
            borderBottom: "1px solid var(--border)",
          }}
        >
          {[
            {
              id: "exports",
              label: "تصدير الكشوف الرسمية (Word & Excel)",
              icon: <FileSpreadsheet size={15} strokeWidth={1.5} />,
            },
            {
              id: "ledger",
              label: `المراجعة الحية للدرجات (${computedRows.length})`,
              icon: <Table2 size={15} strokeWidth={1.5} />,
            },
            {
              id: "settings",
              label: "أوزان المشاريع والسكاشن والتقريب",
              icon: <Settings2 size={15} strokeWidth={1.5} />,
            },
          ].map((tab) => {
            const active = activeView === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveView(tab.id as any)}
                style={{
                  background: active ? "var(--primary)" : "var(--surface)",
                  color: active ? "#ffffff" : "var(--text-secondary)",
                  border: active ? "1px solid var(--primary)" : "1px solid var(--border-light)",
                  padding: "9px 14px",
                  borderRadius: "8px",
                  fontSize: "13px",
                  fontWeight: active ? 600 : 500,
                  cursor: "pointer",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "7px",
                  whiteSpace: "nowrap",
                  margin: "0 0 8px 0",
                }}
              >
                {tab.icon}
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* ============================================================
            VIEW 1: OFFICIAL EXPORTS (WORD + EXCEL + PDF/PRINT)
           ============================================================ */}
        {activeView === "exports" && (
          <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
            {/* Quick Active Config Bar */}
            <div
              className="tabular-nums"
              style={{
                background: "var(--surface)",
                border: "1px solid var(--border)",
                borderRadius: "10px",
                padding: "12px 16px",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: "10px",
                fontSize: "12.5px",
              }}
            >
              <div style={{ display: "flex", flexWrap: "wrap", gap: "14px", color: "var(--text-secondary)" }}>
                <span>
                  المشاريع النشطة: <strong style={{ color: "var(--text)" }}>{projects.length}</strong> (إجمالي{" "}
                  <strong style={{ color: "var(--accent-ink)" }}>{auditStats.totalProjectsWeight}</strong> درجة)
                </span>
                <span>|</span>
                <span>
                  الحضور:{" "}
                  <strong style={{ color: "var(--text)" }}>
                    {mergeAttendance
                      ? `مدمج (${attendancePoints} درجة/أسبوع — حد أقصى ${auditStats.maxPossibleAttendance})`
                      : "منفصل عن المجموع"}
                  </strong>
                </span>
                <span>|</span>
                <span>
                  التقريب:{" "}
                  <strong style={{ color: "var(--text)" }}>
                    {roundingMethod === "integer"
                      ? "عدد صحيح"
                      : roundingMethod === "half"
                      ? "نصف درجة (0.5)"
                      : roundingMethod === "decimal"
                      ? "عشري (0.1)"
                      : "بدون تقريب"}
                  </strong>
                </span>
              </div>
              <button
                type="button"
                onClick={() => setActiveView("settings")}
                style={{
                  background: "var(--bg-deep)",
                  color: "var(--accent-ink)",
                  border: "1px solid var(--border-light)",
                  padding: "6px 12px",
                  borderRadius: "6px",
                  fontSize: "12px",
                  fontWeight: 500,
                  cursor: "pointer",
                  margin: 0,
                }}
              >
                تعديل الأوزان والسكاشن
              </button>
            </div>

            {/* Report Cards Grid */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))",
                gap: "14px",
              }}
            >
              {reportCards.map((card) => {
                const wordBusy = busyExportKey === `${card.id}_word`;
                const excelBusy = busyExportKey === `${card.id}_excel`;
                const pdfBusy = busyExportKey === `${card.id}_pdf_modal`;

                return (
                  <div
                    key={card.id}
                    style={{
                      background: "var(--surface)",
                      border: "1px solid var(--border)",
                      borderRadius: "12px",
                      padding: "18px",
                      display: "flex",
                      flexDirection: "column",
                      justifyContent: "space-between",
                      gap: "14px",
                    }}
                  >
                    <div>
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "flex-start",
                          gap: "8px",
                          marginBottom: "8px",
                        }}
                      >
                        <h3
                          style={{
                            margin: 0,
                            fontSize: "15px",
                            fontWeight: 600,
                            color: "var(--text)",
                            lineHeight: 1.45,
                          }}
                        >
                          {card.title}
                        </h3>
                        <span
                          className="tabular-nums"
                          style={{
                            fontSize: "11px",
                            padding: "3px 8px",
                            borderRadius: "6px",
                            background: "var(--bg-deep)",
                            border: "1px solid var(--border-light)",
                            color: "var(--text-secondary)",
                            whiteSpace: "nowrap",
                            flexShrink: 0,
                          }}
                        >
                          {card.badge}
                        </span>
                      </div>
                      <p
                        style={{
                          margin: 0,
                          fontSize: "12.5px",
                          color: "var(--text-secondary)",
                          lineHeight: 1.6,
                        }}
                      >
                        {card.desc}
                      </p>
                    </div>

                    {/* Paired Word + Excel + PDF/Print Buttons */}
                    <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                        <button
                          type="button"
                          onClick={() => handleExportAction(card.id, "word")}
                          disabled={Boolean(busyExportKey)}
                          style={{
                            background: "#1d4ed8",
                            color: "#ffffff",
                            border: "1px solid #3b82f6",
                            padding: "10px 12px",
                            borderRadius: "8px",
                            fontSize: "13px",
                            fontWeight: 600,
                            cursor: busyExportKey ? "not-allowed" : "pointer",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            gap: "6px",
                            margin: 0,
                          }}
                        >
                          <FileText size={15} strokeWidth={1.6} />
                          <span>{wordBusy ? "جاري التحميل..." : "تحميل Word"}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleExportAction(card.id, "excel")}
                          disabled={Boolean(busyExportKey)}
                          style={{
                            background: "#059669",
                            color: "#ffffff",
                            border: "1px solid #10b981",
                            padding: "10px 12px",
                            borderRadius: "8px",
                            fontSize: "13px",
                            fontWeight: 600,
                            cursor: busyExportKey ? "not-allowed" : "pointer",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            gap: "6px",
                            margin: 0,
                          }}
                        >
                          <FileSpreadsheet size={15} strokeWidth={1.6} />
                          <span>{excelBusy ? "جاري التجهيز..." : "تحميل Excel"}</span>
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleExportAction(card.id, "pdf_modal")}
                        disabled={Boolean(busyExportKey)}
                        style={{
                          background: "var(--bg-deep)",
                          color: "var(--text)",
                          border: "1px solid var(--border-light)",
                          padding: "9px 12px",
                          borderRadius: "8px",
                          fontSize: "12.5px",
                          fontWeight: 500,
                          cursor: busyExportKey ? "not-allowed" : "pointer",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          gap: "6px",
                          margin: 0,
                        }}
                      >
                        <Printer size={14} strokeWidth={1.5} />
                        <span>{pdfBusy ? "جاري الفتح..." : "طباعة مباشرة / تحميل PDF"}</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ============================================================
            VIEW 2: LIVE INTERACTIVE CONTROL LEDGER
           ============================================================ */}
        {activeView === "ledger" && (
          <div>
            {/* Search & Status Filter Toolbar */}
            <div
              style={{
                background: "var(--surface)",
                border: "1px solid var(--border)",
                borderRadius: "12px",
                padding: "14px",
                marginBottom: "14px",
                display: "flex",
                flexWrap: "wrap",
                gap: "10px",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <div style={{ position: "relative", flex: "1 1 240px", minWidth: "200px" }}>
                <Search
                  size={15}
                  strokeWidth={1.5}
                  style={{
                    position: "absolute",
                    right: "11px",
                    top: "50%",
                    transform: "translateY(-50%)",
                    color: "var(--text-muted)",
                    pointerEvents: "none",
                  }}
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="بحث باسم الطالب أو الكود..."
                  style={{
                    width: "100%",
                    padding: "9px 34px 9px 12px",
                    background: "var(--bg-deep)",
                    border: "1px solid var(--border-light)",
                    borderRadius: "8px",
                    color: "var(--text)",
                    fontSize: "13px",
                    outline: "none",
                    boxSizing: "border-box",
                    margin: 0,
                  }}
                />
              </div>

              <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
                <Filter size={14} strokeWidth={1.5} color="var(--text-muted)" />
                {[
                  { id: "all", label: `الكل (${computedRows.length})` },
                  { id: "complete", label: `مستوفٍ (${auditStats.completeCount})` },
                  { id: "incomplete", label: `ناقص تقييم (${auditStats.incompleteCount})` },
                  { id: "deprived", label: `محروم (${auditStats.deprivedCount})` },
                ].map((f) => {
                  const active = statusFilter === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setStatusFilter(f.id as any)}
                      className="tabular-nums"
                      style={{
                        background: active ? "var(--primary)" : "var(--bg-deep)",
                        color: active ? "#ffffff" : "var(--text-secondary)",
                        border: active ? "1px solid var(--primary)" : "1px solid var(--border-light)",
                        padding: "6px 11px",
                        borderRadius: "6px",
                        fontSize: "12px",
                        fontWeight: active ? 600 : 500,
                        cursor: "pointer",
                        margin: 0,
                      }}
                    >
                      {f.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Responsive Table Container */}
            <div
              className="tabular-nums"
              style={{
                background: "var(--surface)",
                border: "1px solid var(--border)",
                borderRadius: "12px",
                overflowX: "auto",
              }}
            >
              <table
                style={{
                  width: "100%",
                  borderCollapse: "collapse",
                  fontSize: "12.5px",
                  minWidth: "680px",
                }}
              >
                <thead>
                  <tr style={{ background: "var(--bg-deep)", borderBottom: "1px solid var(--border)" }}>
                    <th style={{ padding: "11px 8px", textAlign: "center", width: "42px" }}>#</th>
                    <th style={{ padding: "11px 8px", textAlign: "center", width: "95px" }}>الكود</th>
                    <th style={{ padding: "11px 10px", textAlign: "right", minWidth: "180px" }}>
                      اسم الطالب
                    </th>
                    <th style={{ padding: "11px 8px", textAlign: "center", width: "70px" }}>
                      السكشن
                    </th>
                    <th style={{ padding: "11px 8px", textAlign: "center", width: "90px" }}>
                      الحضور
                      <div style={{ fontSize: "10.5px", color: "var(--text-muted)", fontWeight: 400 }}>
                        ({auditStats.maxPossibleAttendance} د)
                      </div>
                    </th>
                    {projects.map((p) => {
                      const w =
                        projectWeights[p.id] !== undefined ? projectWeights[p.id] : p.max_score;
                      return (
                        <th key={p.id} style={{ padding: "11px 8px", textAlign: "center" }}>
                          {p.name}
                          <div
                            style={{ fontSize: "10.5px", color: "var(--text-muted)", fontWeight: 400 }}
                          >
                            (من {w})
                          </div>
                        </th>
                      );
                    })}
                    <th
                      style={{
                        padding: "11px 10px",
                        textAlign: "center",
                        width: "110px",
                        background: "rgba(56, 189, 248, 0.08)",
                        color: "var(--accent-ink)",
                      }}
                    >
                      المجموع
                      <div style={{ fontSize: "10.5px", fontWeight: 500 }}>
                        (من {auditStats.maxTotalCoursework})
                      </div>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {ledgerRows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={6 + projects.length}
                        style={{
                          padding: "28px",
                          textAlign: "center",
                          color: "var(--text-muted)",
                        }}
                      >
                        لا توجد نتائج مطابقة للفلتر الحالي.
                      </td>
                    </tr>
                  ) : (
                    ledgerRows.map((r, idx) => (
                      <tr
                        key={r.id}
                        style={{
                          borderBottom: "1px solid var(--border)",
                          background: r.isDeprived ? "rgba(239, 68, 68, 0.05)" : "transparent",
                        }}
                      >
                        <td style={{ padding: "9px 8px", textAlign: "center", color: "var(--text-muted)" }}>
                          {idx + 1}
                        </td>
                        <td style={{ padding: "9px 8px", textAlign: "center", fontWeight: 600 }}>
                          {r.studentCode}
                        </td>
                        <td style={{ padding: "9px 10px", textAlign: "right", fontWeight: 600 }}>
                          <div>{r.fullName}</div>
                          {(r.isDeprived || r.isIncomplete) && (
                            <span
                              style={{
                                display: "inline-block",
                                marginTop: "2px",
                                fontSize: "10.5px",
                                padding: "1px 6px",
                                borderRadius: "4px",
                                background: r.isDeprived
                                  ? "rgba(239, 68, 68, 0.14)"
                                  : "rgba(245, 158, 11, 0.14)",
                                color: r.isDeprived ? "var(--error-ink)" : "var(--warning-ink)",
                              }}
                            >
                              {r.statusLabel}
                            </span>
                          )}
                        </td>
                        <td style={{ padding: "9px 8px", textAlign: "center" }}>{r.section}</td>
                        <td style={{ padding: "9px 8px", textAlign: "center" }}>
                          <span style={{ fontWeight: 600 }}>{r.displayAttendanceScore}</span>
                          <span style={{ fontSize: "11px", color: "var(--text-muted)", marginRight: "4px" }}>
                            ({r.countedWeeks} أ)
                          </span>
                        </td>
                        {projects.map((p) => {
                          const cell = r.perProject[p.id];
                          return (
                            <td
                              key={p.id}
                              style={{
                                padding: "9px 8px",
                                textAlign: "center",
                                color: cell?.hasEval ? "var(--text)" : "var(--error-ink)",
                                fontWeight: cell?.hasEval ? 500 : 600,
                              }}
                            >
                              {cell?.hasEval ? cell.displayWeighted : "—"}
                            </td>
                          );
                        })}
                        <td
                          style={{
                            padding: "9px 10px",
                            textAlign: "center",
                            fontWeight: 700,
                            fontSize: "14px",
                            background: "rgba(56, 189, 248, 0.06)",
                            color: r.isDeprived ? "var(--error-ink)" : "var(--accent-ink)",
                          }}
                        >
                          {r.finalTotal}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ============================================================
            VIEW 3: CONTROL SETTINGS, WEIGHTS & SECTIONS
           ============================================================ */}
        {activeView === "settings" && (
          <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
            {/* Sections Selection */}
            <div
              style={{
                background: "var(--surface)",
                border: "1px solid var(--border)",
                borderRadius: "12px",
                padding: "16px",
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
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <FolderKanban size={16} strokeWidth={1.5} color="var(--accent-ink)" />
                  <span style={{ fontSize: "14px", fontWeight: 600 }}>
                    تحديد السكاشن المدرجة في كشوف الكنترول
                  </span>
                </div>
                <div style={{ display: "flex", gap: "8px" }}>
                  <button
                    type="button"
                    onClick={() => setSelectedSections([...availableSections])}
                    style={{
                      background: "rgba(56, 189, 248, 0.12)",
                      color: "var(--accent-ink)",
                      border: "1px solid rgba(56, 189, 248, 0.35)",
                      padding: "5px 10px",
                      borderRadius: "6px",
                      fontSize: "12px",
                      cursor: "pointer",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "4px",
                      margin: 0,
                    }}
                  >
                    <Check size={13} strokeWidth={1.5} />
                    <span>تحديد الكل ({availableSections.length})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedSections([])}
                    style={{
                      background: "rgba(239, 68, 68, 0.12)",
                      color: "var(--error-ink)",
                      border: "1px solid rgba(239, 68, 68, 0.35)",
                      padding: "5px 10px",
                      borderRadius: "6px",
                      fontSize: "12px",
                      cursor: "pointer",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "4px",
                      margin: 0,
                    }}
                  >
                    <X size={13} strokeWidth={1.5} />
                    <span>إلغاء التحديد</span>
                  </button>
                </div>
              </div>

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fill, minmax(125px, 1fr))",
                  gap: "8px",
                }}
              >
                {availableSections.map((sec) => {
                  const checked = selectedSections.includes(sec);
                  const count = students.filter((s) => getEffectiveSection(s) === sec).length;
                  return (
                    <div
                      key={sec}
                      onClick={() =>
                        setSelectedSections(
                          checked
                            ? selectedSections.filter((x) => x !== sec)
                            : [...selectedSections, sec]
                        )
                      }
                      className="tabular-nums"
                      style={{
                        padding: "9px 12px",
                        borderRadius: "8px",
                        background: checked ? "rgba(16, 185, 129, 0.14)" : "var(--bg-deep)",
                        border: checked
                          ? "1px solid var(--success)"
                          : "1px solid var(--border-light)",
                        cursor: "pointer",
                        display: "flex",
                        alignItems: "center",
                        gap: "8px",
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {}}
                        style={{ accentColor: "var(--success)", width: "15px", height: "15px" }}
                      />
                      <div>
                        <div style={{ fontSize: "13px", fontWeight: 600 }}>
                          {sec === "تخلفات" ? "تخلفات" : `سكشن ${sec}`}
                        </div>
                        <div style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                          {count} طالب
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Attendance Scoring Settings */}
            <div
              style={{
                background: "var(--surface)",
                border: "1px solid var(--border)",
                borderRadius: "12px",
                padding: "16px",
              }}
            >
              <h4
                style={{
                  margin: "0 0 14px 0",
                  fontSize: "14px",
                  fontWeight: 600,
                  borderBottom: "1px solid var(--border)",
                  paddingBottom: "8px",
                }}
              >
                معادلة درجات الحضور والغياب
              </h4>

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
                  gap: "14px",
                  marginBottom: "14px",
                }}
              >
                <div>
                  <label
                    style={{
                      display: "block",
                      fontSize: "12.5px",
                      color: "var(--text-secondary)",
                      marginBottom: "6px",
                    }}
                  >
                    درجة كل أسبوع حضور فعلي:
                  </label>
                  <input
                    type="number"
                    step="0.25"
                    min="0"
                    value={attendancePoints}
                    onChange={(e) => setAttendancePoints(parseFloat(e.target.value) || 0)}
                    className="tabular-nums"
                    style={{
                      width: "100%",
                      padding: "9px 12px",
                      background: "var(--bg-deep)",
                      border: "1px solid var(--border-light)",
                      borderRadius: "8px",
                      color: "var(--text)",
                      fontSize: "14px",
                      boxSizing: "border-box",
                      margin: 0,
                    }}
                  />
                </div>

                <div>
                  <label
                    style={{
                      display: "block",
                      fontSize: "12.5px",
                      color: "var(--text-secondary)",
                      marginBottom: "6px",
                    }}
                  >
                    الحد الأقصى لدرجة الحضور (0 = بدون سقف):
                  </label>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    value={maxAttendanceScore}
                    onChange={(e) => setMaxAttendanceScore(parseFloat(e.target.value) || 0)}
                    className="tabular-nums"
                    style={{
                      width: "100%",
                      padding: "9px 12px",
                      background: "var(--bg-deep)",
                      border: "1px solid var(--border-light)",
                      borderRadius: "8px",
                      color: "var(--text)",
                      fontSize: "14px",
                      boxSizing: "border-box",
                      margin: 0,
                    }}
                  />
                </div>
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", gap: "20px", fontSize: "13px" }}>
                <label
                  style={{ display: "inline-flex", alignItems: "center", gap: "8px", cursor: "pointer" }}
                >
                  <input
                    type="checkbox"
                    checked={mergeAttendance}
                    onChange={(e) => setMergeAttendance(e.target.checked)}
                    style={{ width: "16px", height: "16px", accentColor: "var(--primary)" }}
                  />
                  <span>دمج درجة الحضور ضمن المجموع النهائي لأعمال السنة</span>
                </label>

                <label
                  style={{ display: "inline-flex", alignItems: "center", gap: "8px", cursor: "pointer" }}
                >
                  <input
                    type="checkbox"
                    checked={countExcusedAsPresent}
                    onChange={(e) => setCountExcusedAsPresent(e.target.checked)}
                    style={{ width: "16px", height: "16px", accentColor: "var(--primary)" }}
                  />
                  <span>احتساب الأسابيع المسجلة (غياب بعذر مقبول) ضمن درجة الحضور</span>
                </label>
              </div>
            </div>

            {/* Project Weights */}
            <div
              style={{
                background: "var(--surface)",
                border: "1px solid var(--border)",
                borderRadius: "12px",
                padding: "16px",
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  borderBottom: "1px solid var(--border)",
                  paddingBottom: "8px",
                  marginBottom: "14px",
                }}
              >
                <h4 style={{ margin: 0, fontSize: "14px", fontWeight: 600 }}>
                  أوزان وتحجيم المشاريع النشطة ({projects.length})
                </h4>
                <span className="tabular-nums" style={{ fontSize: "12.5px", color: "var(--accent-ink)", fontWeight: 600 }}>
                  مجموع أوزان المشاريع: {auditStats.totalProjectsWeight} درجة
                </span>
              </div>

              {projects.length === 0 ? (
                <div style={{ color: "var(--text-muted)", fontSize: "13px", textAlign: "center", padding: "12px" }}>
                  لا توجد مشاريع نشطة مسجلة في هذا المقرر حالياً.
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                  {projects.map((p) => (
                    <div
                      key={p.id}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        padding: "10px 14px",
                        borderRadius: "8px",
                        background: "var(--bg-deep)",
                        border: "1px solid var(--border)",
                        gap: "12px",
                        flexWrap: "wrap",
                      }}
                    >
                      <div>
                        <div style={{ fontSize: "14px", fontWeight: 600 }}>{p.name}</div>
                        <div className="tabular-nums" style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                          مرصود أثناء التيرم من: {p.max_score} درجة
                        </div>
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                        <span style={{ fontSize: "12.5px", color: "var(--text-secondary)" }}>
                          الوزن الحقيقي بالكنترول:
                        </span>
                        <input
                          type="number"
                          step="0.5"
                          min="0"
                          value={
                            projectWeights[p.id] !== undefined ? projectWeights[p.id] : p.max_score
                          }
                          onChange={(e) =>
                            setProjectWeights((prev) => ({
                              ...prev,
                              [p.id]: parseFloat(e.target.value) || 0,
                            }))
                          }
                          className="tabular-nums"
                          style={{
                            width: "84px",
                            padding: "7px 8px",
                            background: "var(--surface)",
                            border: "1px solid var(--border-light)",
                            borderRadius: "8px",
                            color: "var(--accent-ink)",
                            fontWeight: 600,
                            fontSize: "14px",
                            textAlign: "center",
                            margin: 0,
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Rounding Mode */}
            <div
              style={{
                background: "var(--surface)",
                border: "1px solid var(--border)",
                borderRadius: "12px",
                padding: "16px",
              }}
            >
              <h4
                style={{
                  margin: "0 0 12px 0",
                  fontSize: "14px",
                  fontWeight: 600,
                  borderBottom: "1px solid var(--border)",
                  paddingBottom: "8px",
                }}
              >
                نظام تقريب الكسور في الكشوف النهائية
              </h4>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "16px", fontSize: "13px" }}>
                {[
                  { id: "integer", label: "لأقرب عدد صحيح (مثال: 15)" },
                  { id: "half", label: "لأقرب نصف درجة (مثال: 14.5)" },
                  { id: "decimal", label: "علامة عشرية واحدة (مثال: 14.3)" },
                  { id: "none", label: "بدون تقريب" },
                ].map((opt) => (
                  <label
                    key={opt.id}
                    style={{ display: "inline-flex", alignItems: "center", gap: "6px", cursor: "pointer" }}
                  >
                    <input
                      type="radio"
                      name="control_rounding"
                      checked={roundingMethod === opt.id}
                      onChange={() => setRoundingMethod(opt.id as RoundingMode)}
                      style={{ accentColor: "var(--primary)" }}
                    />
                    <span>{opt.label}</span>
                  </label>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
