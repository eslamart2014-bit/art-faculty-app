
"use client";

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

import { useEffect, useMemo, useState, use } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BarChart3,
  Calendar,
  Check,
  CheckCircle2,
  ClipboardCheck,
  ClipboardList,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  Filter,
  FolderKanban,
  Layers,
  Leaf,
  Printer,
  Save,
  Search,
  Send,
  Settings,
  Shield,
  Users,
  X
} from "lucide-react";
import { supabase } from "@/lib/core/supabase";
import { generatePrintableHtml } from "@/lib/courses/pdfHelper";
import { downloadPdf } from "@/lib/courses/downloadPdf";
import {
  downloadExcelFromHtml,
  downloadStructuredExcel,
  downloadWordFromHtml,
  ExcelCellStyleHint,
  ExcelColumnSpec,
} from "@/lib/courses/exportReportFiles";
import {
  ControlDispatchPackage,
  DispatchedGradeField,
  DispatchedStudentRecord,
  RoundingMode,
} from "@/lib/courses/controlSheetEngine";
import { getTermAndWeekInfo } from "@/lib/core/termHelper";
import { getCurrentWeekRange } from "@/lib/core/dateHelpers";
import { ARABIC_WEEK_ORDINALS, formatLocalDateKey, resolveOfficialTermBounds } from "@/lib/core/termHelper";
import { getStudentTag } from "@/lib/students/studentTagsHelper";
import { formatInstructorTitle } from "@/lib/courses/academicHelper";

export default function ReportsPage({ params }: { params: Promise<{ id: string }> }) {
  const router = useRouter();
  const resolvedParams = use(params);

  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<"attendance" | "single_project" | "all_projects" | "raw" | "grading">("attendance");

  // Local-first synchronous load
  const initialCourse = typeof window !== 'undefined'
    ? (() => {
        try {
          const attCache = localStorage.getItem(`cache_attendance_${resolvedParams.id}`);
          if (attCache) {
            const p = JSON.parse(attCache);
            if (p.course) return p.course;
          }
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k && k.startsWith("cached_courses_")) {
              const list = JSON.parse(localStorage.getItem(k) || "[]");
              const found = list.find((c: any) => c.id === resolvedParams.id);
              if (found) return found;
            }
          }
        } catch(e) {}
        return null;
      })()
    : null;

  const [course, setCourse] = useState<any>(() => initialCourse);
  const [students, setStudents] = useState<any[]>(() => {
    if (typeof window !== 'undefined') {
      try {
        const attCache = localStorage.getItem(`cache_attendance_${resolvedParams.id}`);
        if (attCache) {
          const p = JSON.parse(attCache);
          if (p.students && p.students.length > 0) return p.students;
        }
      } catch(e) {}
    }
    return [];
  });
  const [attendance, setAttendance] = useState<any[]>([]);
  const [projects, setProjects] = useState<any[]>(() => {
    if (initialCourse?.custom_week_names?.__projects__) {
      return initialCourse.custom_week_names.__projects__.filter((p: any) => !p.is_archived);
    }
    return [];
  });
  const [evaluations, setEvaluations] = useState<any[]>([]);

  const [weeks, setWeeks] = useState<{ key: string; name: string; subtitle: string; start: Date; end: Date }[]>([]);
  const [instructorName, setInstructorName] = useState<string>("........................");
  const [selectedSections, setSelectedSections] = useState<string[]>([]);
  const [paperSavingMode, setPaperSavingMode] = useState<boolean>(true);

  // Tab 2 State
  const [selectedProjectId, setSelectedProjectId] = useState<string>("");
  const [specificScoreInput, setSpecificScoreInput] = useState<string>("");
  const [searchedSpecificScore, setSearchedSpecificScore] = useState<number | null>(null);

  // Tab 5 State (Grading Engine & Control Dispatch)
  const [attendancePoints, setAttendancePoints] = useState<number>(1);
  const [maxAttendanceScore, setMaxAttendanceScore] = useState<number>(0);
  const [mergeAttendance, setMergeAttendance] = useState<boolean>(true);
  const [countExcusedAsPresent, setCountExcusedAsPresent] = useState<boolean>(false);
  const [projectWeights, setProjectWeights] = useState<{ [key: string]: number }>({});
  const [roundingMethod, setRoundingMethod] = useState<RoundingMode>("integer");
  const [showLiveLedger, setShowLiveLedger] = useState<boolean>(false);
  const [ledgerSearch, setLedgerSearch] = useState<string>("");
  const [ledgerFilter, setLedgerFilter] = useState<"all" | "complete" | "incomplete" | "deprived">("all");
  const [savingWeights, setSavingWeights] = useState<boolean>(false);
  const [sendingToControl, setSendingToControl] = useState<boolean>(false);
  const [lastDispatchedPkg, setLastDispatchedPkg] = useState<ControlDispatchPackage | null>(null);
  const [dispatchSuccessMsg, setDispatchSuccessMsg] = useState<string>("");

  useEffect(() => {
    fetchData();
  }, [resolvedParams.id]);

  const fetchData = async () => {
    if (!initialCourse && !course) setLoading(true);

    // Fast cache load for instant render while network loads
    if (typeof window !== 'undefined' && !students.length) {
      try {
        const attCacheStr = localStorage.getItem(`cache_attendance_${resolvedParams.id}`);
        if (attCacheStr) {
          const attCached = JSON.parse(attCacheStr);
          if (attCached?.students?.length > 0) setStudents(attCached.students);
          if (attCached?.course) setCourse(attCached.course);
        }
      } catch(e) {}
    }

    try {
      const [courseRes, userRes, systemTermsRes] = await Promise.all([
        supabase.from('courses').select('*').eq('id', resolvedParams.id).single(),
        supabase.auth.getUser(),
        fetch('/api/public/settings', { cache: 'no-store' })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
      ]);
      const courseData = courseRes.data;
      if (courseData) setCourse(courseData);

      // Fetch all attendance, evaluations, and students with deterministic ORDER BY id (prevents Postgres offset skips!)
      const [allAttendance, allEvaluations, allYearStudents, makeupRes, profileRes] = await Promise.all([
        fetchAllSupabaseRows((from, to) =>
          supabase.from('attendance').select('student_id, date, status, course_id, id').eq('course_id', resolvedParams.id).order('id', { ascending: true }).range(from, to)
        ),
        fetchAllSupabaseRows((from, to) =>
          supabase.from('evaluations').select('*').eq('course_id', resolvedParams.id).order('id', { ascending: true }).range(from, to)
        ),
        courseData
          ? fetchAllSupabaseRows((from, to) =>
              supabase.from('students').select('id, full_name, student_code, academic_year, section, is_active').eq('academic_year', courseData.academic_year).eq('is_active', true).order('id', { ascending: true }).range(from, to)
            )
          : Promise.resolve([]),
        courseData?.makeup_students?.length > 0
          ? supabase.from('students').select('id, full_name, student_code, academic_year, section, is_active').in('id', courseData.makeup_students)
          : Promise.resolve({ data: [] }),
        userRes.data?.user
          ? supabase.from('profiles').select('full_name, degree, role').eq('id', userRes.data.user.id).single()
          : Promise.resolve({ data: null }),
      ]);

      const studentsDataList = allYearStudents || [];

      const makeupIds = courseData?.makeup_students || [];
      const excluded = courseData?.excluded_students || [];
      const courseSections = Array.isArray(courseData?.sections) && courseData.sections.length > 0 
        ? courseData.sections.map((s: string) => String(s).trim()) 
        : null;

      const getSecFor = (s: any, cObj: any = courseData) => {
        const isExplicitMakeup = Array.isArray(cObj?.makeup_students) && cObj.makeup_students.includes(s.id);
        const ov = cObj?.student_section_overrides?.[s.id];
        if (ov !== undefined && ov !== null && String(ov).trim() !== "") return String(ov).trim();
        if (isExplicitMakeup) return "تخلفات";
        return s.section ? String(s.section).trim() : "تخلفات";
      };

      const allStudents = [...studentsDataList, ...(makeupRes.data || [])]
        .filter((s: any, index: number, self: any[]) => {
          const isExplicitMakeup = makeupIds.includes(s.id);
          if (s.is_active === false && !isExplicitMakeup) return false;
          if (excluded.includes(s.id)) return false;
          if (index !== self.findIndex((t) => t.id === s.id)) return false;
          if (courseSections && !isExplicitMakeup) {
            const sSec = getSecFor(s, courseData);
            if (!courseSections.includes(sSec)) return false;
          }
          return true;
        })
        .sort((a, b) => {
          const secA = parseInt(getSecFor(a, courseData), 10) || 999;
          const secB = parseInt(getSecFor(b, courseData), 10) || 999;
          if (secA !== secB) return secA - secB;
          return a.full_name.localeCompare(b.full_name, 'ar');
        });
      
      setStudents(allStudents);

      // Initialize selected sections with all available sections by default
      const uniqueSecs = Array.from(
        new Set(allStudents.map((s: any) => getSecFor(s, courseData)))
      ).sort((a: any, b: any) => {
        const numA = parseInt(a, 10);
        const numB = parseInt(b, 10);
        if (!isNaN(numA) && !isNaN(numB)) return numA - numB;
        if (!isNaN(numA)) return -1;
        if (!isNaN(numB)) return 1;
        return a.localeCompare(b, 'ar');
      }) as string[];
      setSelectedSections(uniqueSecs);

      // Instructor Name from profiles table
      if (userRes.data?.user) {
        const profile = profileRes.data;
        if (profile && profile.full_name) {
          setInstructorName(formatInstructorTitle(profile));
        } else {
          setInstructorName(userRes.data.user.email || "........................");
        }
      }

      // Projects (exclude archived projects so Control/Raw sums are 100% accurate!)
      const projData = (courseData?.custom_week_names?.__projects__ || []).filter((p: any) => !p.is_archived);
      setProjects(projData);

      // Evaluations
      setEvaluations(allEvaluations || []);

      // Generate Weeks List & bound Attendance based on official term start & end dates from public settings
      if (courseData) {
        const systemTerms = systemTermsRes;
        const bounds = resolveOfficialTermBounds(systemTerms, courseData.created_at, undefined, courseData.teacher_id);
        const termStart = new Date(bounds.termStartWeekSaturday);

        const lastWeekFriday = new Date(bounds.effectiveLastWeekSaturday);
        lastWeekFriday.setDate(lastWeekFriday.getDate() + 6);
        const maxOfficialDateStr = bounds.termEnd ? formatLocalDateKey(lastWeekFriday) : null;
        const minOfficialDateStr = bounds.termStartStr;

        const officialAttendance = (allAttendance || []).filter((a: any) => {
          const dStr = String(a?.date || "").slice(0, 10);
          if (!dStr) return false;
          if (dStr < minOfficialDateStr) return false;
          if (maxOfficialDateStr && dStr > maxOfficialDateStr) return false;
          return true;
        });
        setAttendance(officialAttendance);

        let maxAttDate = new Date(bounds.effectiveLastWeekSaturday);
        // Only extend past effectiveLastWeekSaturday when NO official term end date is set by Admin
        if (!bounds.termEnd) {
          (allAttendance || []).forEach((a: any) => {
            if (a.date) {
              const [ay, am, ad] = a.date.split('-').map(Number);
              const d = new Date(ay, am - 1, ad);
              const dow = d.getDay();
              const sub = (dow + 1) % 7;
              const s = new Date(d);
              s.setDate(d.getDate() - sub);
              s.setHours(0, 0, 0, 0);
              if (s > maxAttDate) maxAttDate = s;
            }
          });
        }

        const weeksList = [];
        let current = new Date(termStart);
        let index = 0;
        
        if (current > maxAttDate) {
          current = new Date(maxAttDate);
        }

        const toLocalKey = (dt: Date) =>
          `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;

        while (current <= maxAttDate) {
          const key = toLocalKey(current);
          const end = new Date(current);
          end.setDate(current.getDate() + 6);
          end.setHours(23, 59, 59, 999);
          
          const sDay = current.getDate();
          const sMonth = current.getMonth() + 1;
          const eDay = end.getDate();
          const eMonth = end.getMonth() + 1;
          const subtitle = sMonth === eMonth
            ? `من ${sDay} إلى ${eDay} / ${eMonth}`
            : `من ${sDay}/${sMonth} إلى ${eDay}/${eMonth}`;

          const defaultName = `الأسبوع ${ARABIC_WEEK_ORDINALS[index] || (index + 1)}`;
          const name = courseData.custom_week_names?.[key] || defaultName;

          weeksList.push({
            key,
            name,
            subtitle,
            start: new Date(current),
            end: new Date(end)
          });
          
          current.setDate(current.getDate() + 7);
          index++;
        }

        if (weeksList.length === 0) {
          const key = toLocalKey(current);
          const end = new Date(current);
          end.setDate(current.getDate() + 6);
          end.setHours(23, 59, 59, 999);
          const sDay = current.getDate();
          const sMonth = current.getMonth() + 1;
          const eDay = end.getDate();
          const eMonth = end.getMonth() + 1;
          const subtitle = sMonth === eMonth
            ? `من ${sDay} إلى ${eDay} / ${eMonth}`
            : `من ${sDay}/${sMonth} إلى ${eDay}/${eMonth}`;
          weeksList.push({
            key,
            name: "الأسبوع الأول",
            subtitle,
            start: new Date(current),
            end: new Date(end)
          });
        }

        setWeeks(weeksList);
      } else {
        setAttendance(allAttendance || []);
      }

      // Initialize weights & saved control settings + last dispatched package
      const savedCtrl = courseData?.custom_week_names?.__control_settings__ || (() => {
        if (typeof window !== "undefined") {
          try {
            const raw = localStorage.getItem(`control_settings_${resolvedParams.id}`);
            if (raw) return JSON.parse(raw);
          } catch {}
        }
        return null;
      })();

      if (projData) {
        const initialWeights: Record<string, number> = {};
        projData.forEach((p: any) => {
          const sw = savedCtrl?.projectWeights?.[p.id];
          initialWeights[p.id] = sw !== undefined && sw !== null ? Number(sw) : Number(p.max_score) || 0;
        });
        setProjectWeights(initialWeights);
      }

      if (savedCtrl) {
        if (savedCtrl.attendancePoints !== undefined) setAttendancePoints(Number(savedCtrl.attendancePoints) || 0);
        if (savedCtrl.maxAttendanceScore !== undefined) setMaxAttendanceScore(Number(savedCtrl.maxAttendanceScore) || 0);
        if (savedCtrl.mergeAttendance !== undefined) setMergeAttendance(Boolean(savedCtrl.mergeAttendance));
        if (savedCtrl.countExcusedAsPresent !== undefined) setCountExcusedAsPresent(Boolean(savedCtrl.countExcusedAsPresent));
        if (savedCtrl.roundingMethod) setRoundingMethod(savedCtrl.roundingMethod);
      }

      const existingDispatch = courseData?.custom_week_names?.__control_dispatch__ || (() => {
        if (typeof window !== "undefined") {
          try {
            const raw = localStorage.getItem(`control_dispatch_${resolvedParams.id}`);
            if (raw) return JSON.parse(raw);
          } catch {}
        }
        return null;
      })();
      if (existingDispatch && Array.isArray(existingDispatch.students)) {
        setLastDispatchedPkg(existingDispatch);
      }
    } catch (err) {
      console.error("Error fetching reports data:", err);
    } finally {
      setLoading(false);
    }
  };

  // Helper: Format Student Name with badges (Teacher eyes only: ⭐ Distinguished / ⚠️ Uncommitted / [تخلفات] Makeup)
  const formatStudentNameWithBadges = (s: any) => {
    const tag = getStudentTag(s, course?.teacher_id);
    const isMakeup = s.section === 'تخلفات' || (!s.section && course?.makeup_students?.includes(s.id)) || (course?.makeup_students && course.makeup_students.includes(s.id));
    let badgeMarker = '';
    if (tag === 'distinguished') {
      badgeMarker = ' <span style="color: #b45309; font-size: 11px;" title="طالب متميز">⭐</span>';
    } else if (tag === 'uncommitted') {
      badgeMarker = ' <span style="color: #b91c1c; font-size: 11px;" title="طالب غير ملتزم">⚠️</span>';
    }
    if (isMakeup && s.section !== 'تخلفات') {
      badgeMarker += ' <span style="color: #0284c7; font-size: 9px; font-weight: bold;">[تخلفات]</span>';
    }
    return `${s.full_name}${badgeMarker}`;
  };

  const getEffectiveSection = (s: any) => {
    const isExplicitMakeup = Array.isArray(course?.makeup_students) && course.makeup_students.includes(s.id);
    const ov = course?.student_section_overrides?.[s.id];
    if (ov !== undefined && ov !== null && String(ov).trim() !== "") return String(ov).trim();
    if (isExplicitMakeup) return "تخلفات";
    return s.section ? String(s.section).trim() : "تخلفات";
  };

  const countDistinctPresentWeeks = (studentId: any) => {
    if (weeks.length > 0) {
      let count = 0;
      weeks.forEach((w) => {
        const hasPresent = attendance.some((a) => {
          if (String(a.student_id) !== String(studentId) || a.status !== "حاضر") return false;
          if (a.date === w.key) return true;
          if (w.start && w.end && a.date) {
            const [ay, am, ad] = a.date.split("-").map(Number);
            const aDate = new Date(ay, am - 1, ad, 12, 0, 0);
            return aDate >= w.start && aDate <= w.end;
          }
          return false;
        });
        if (hasPresent) count++;
      });
      return count;
    }
    return new Set(
      attendance
        .filter((a) => String(a.student_id) === String(studentId) && a.status === "حاضر")
        .map((a) => a.date)
    ).size;
  };

  const dispatchExport = async (
    format: "modal" | "word" | "excel",
    filename: string,
    title: string,
    subtitle: string,
    tableHtml: string,
    orientation: "portrait" | "landscape" = "portrait",
    customLayout: boolean = false
  ) => {
    if (format === "word") {
      await downloadWordFromHtml(
        filename,
        course?.name || "",
        title,
        subtitle,
        tableHtml,
        instructorName,
        orientation,
        customLayout
      );
      return;
    }
    if (format === "excel") {
      await downloadExcelFromHtml(
        filename,
        course?.name || "",
        title,
        subtitle,
        tableHtml,
        instructorName,
        orientation
      );
      return;
    }
    await downloadPdf(
      filename,
      course?.name || "",
      title,
      subtitle,
      tableHtml,
      instructorName,
      orientation,
      customLayout
    );
  };

  // --- Report 1: Detailed Attendance (Landscape & Partitioned or Compact by Section) ---
  const printDetailedAttendance = async (format: "modal" | "word" | "excel" = "modal") => {
    const termInfo = await getTermAndWeekInfo();

    if (selectedSections.length === 0) {
      alert("يرجى تحديد سكشن واحد على الأقل لطباعة الكشف.");
      return;
    }

    // 1. Filter students by selected sections
    const targetStudents = students.filter(s => {
      const secKey = getEffectiveSection(s);
      return selectedSections.includes(secKey);
    });

    if (!targetStudents || targetStudents.length === 0) {
      alert("لا يوجد طلاب مسجلين في السكاشن المحددة للطباعة.");
      return;
    }

    // 2. Group students by section
    const sectionsMap = new Map<string, any[]>();
    targetStudents.forEach(s => {
      const secKey = getEffectiveSection(s);
      if (!sectionsMap.has(secKey)) {
        sectionsMap.set(secKey, []);
      }
      sectionsMap.get(secKey)!.push(s);
    });

    // 3. Sort sections numerically, then non-numeric
    const sortedSecKeys = Array.from(sectionsMap.keys()).sort((a, b) => {
      const numA = parseInt(a, 10);
      const numB = parseInt(b, 10);
      if (!isNaN(numA) && !isNaN(numB)) return numA - numB;
      if (!isNaN(numA)) return -1;
      if (!isNaN(numB)) return 1;
      return a.localeCompare(b, 'ar');
    });

    // Helper: format actual attendance date
    const formatActualDate = (att: any) => {
      if (att.date) {
        const parts = att.date.split('-');
        if (parts.length === 3) {
          const day = parseInt(parts[2], 10);
          const month = parseInt(parts[1], 10);
          const year = parseInt(parts[0], 10);
          return `${day}/${month}/${year}`;
        }
      }
      if (att.created_at) {
        const d = new Date(att.created_at);
        return `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`;
      }
      return '';
    };

    let allSectionsHtml = '';

    if (paperSavingMode) {
      // ==========================================
      // وضع توفير الورق الذكي (Compact Continuous Table)
      // ==========================================
      const sectionsLabel = sortedSecKeys.map(k => k === 'تخلفات' ? 'تخلفات' : `سكشن ${k}`).join(' ، ');

      let tableBodyHtml = '';
      sortedSecKeys.forEach((secKey) => {
        const secStudents = sectionsMap.get(secKey)!;
        secStudents.sort((a, b) => a.full_name.localeCompare(b.full_name, 'ar'));
        const secTitleBadge = secKey === 'تخلفات' ? 'طلاب الباقين للإعادة / التخلفات' : `سكشن (${secKey})`;

        // Section header banner row inside the table
        tableBodyHtml += `
          <tr class="sec-header-row" style="page-break-after: avoid; page-break-inside: avoid;">
            <td colspan="${weeks.length + 4}" style="background-color: #0f172a !important; color: #ffffff !important; font-weight: bold; font-size: 11px; padding: 4px 10px; text-align: right; border: 1.5px solid #000 !important;">
              🔰 ${secTitleBadge} &nbsp;&mdash;&nbsp; إجمالي طلاب السكشن: <b>${secStudents.length} طالب</b>
            </td>
          </tr>
        `;

        secStudents.forEach((s, idx) => {
          let rowHtml = `
            <tr style="page-break-inside: avoid;">
              <td style="width: 28px; text-align: center; font-weight: bold; font-size: 10.5px; background-color: #fafafa !important;">${idx + 1}</td>
              <td style="text-align: right; font-weight: bold; white-space: nowrap; padding-right: 6px; font-size: 11px; color: #000;">
                ${formatStudentNameWithBadges(s)}
              </td>
          `;

          let presentCount = 0;
          let excuseCount = 0;

          weeks.forEach(w => {
            const studentWeekAtts = attendance.filter(a => {
              if (String(a.student_id) !== String(s.id)) return false;
              if (a.date === w.key) return true;
              if (w.start && w.end && a.date) {
                const [ay, am, ad] = a.date.split('-').map(Number);
                const aDate = new Date(ay, am - 1, ad, 12, 0, 0);
                return aDate >= w.start && aDate <= w.end;
              }
              return false;
            });

            const presentAtt = studentWeekAtts.find(a => a.status === 'حاضر');
            const excuseAtt = studentWeekAtts.find(a => a.status === 'غياب بعذر');
            const att = presentAtt || excuseAtt || studentWeekAtts[0];

            if (att) {
              const actualDate = formatActualDate(att);
              if (att.status === 'غياب بعذر') {
                excuseCount++;
                rowHtml += `
                  <td style="background-color: #f8d7da !important; color: #842029 !important; border: 1px solid #dc3545 !important; padding: 2.5px 1px;">
                    <div style="font-size: 10px; font-weight: bold; line-height: 1.1;">عذر</div>
                    <div style="font-size: 8px; line-height: 1.1; margin-top: 1px; max-width: 80px; margin-left: auto; margin-right: auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${att.note || ''}">${att.note || 'غياب بعذر'}</div>
                    <div style="font-size: 7.5px; opacity: 0.85; margin-top: 1px;">${actualDate}</div>
                  </td>
                `;
              } else {
                presentCount++;
                rowHtml += `
                  <td style="background-color: #d1e7dd !important; color: #0f5132 !important; border: 1px solid #198754 !important; padding: 2.5px 1px;">
                    <div style="font-size: 10px; font-weight: bold; line-height: 1.1;">${actualDate}</div>
                    <div style="font-size: 8px; font-weight: 600; color: #155724; margin-top: 1px;">حاضر</div>
                  </td>
                `;
              }
            } else {
              rowHtml += `
                <td style="background-color: #ffffff !important; border: 1px solid #000000 !important; color: #94a3b8; font-size: 11px;">
                  -
                </td>
              `;
            }
          });

          const effectiveWeeks = weeks.length || 1;
          const rate = Math.round((presentCount / effectiveWeeks) * 100);

          rowHtml += `
              <td style="font-weight: bold; font-size: 10.5px; background-color: #f8fafc !important; text-align: center; border: 1px solid #000 !important;">
                ${presentCount}/${weeks.length}
              </td>
              <td style="font-weight: bold; font-size: 10px; text-align: center; border: 1px solid #000 !important; color: ${rate >= 75 ? '#0f5132' : rate >= 50 ? '#856404' : '#842029'} !important; background-color: ${rate >= 75 ? '#d1e7dd' : rate >= 50 ? '#fff3cd' : '#f8d7da'} !important;">
                ${rate}%
              </td>
            </tr>
          `;

          tableBodyHtml += rowHtml;
        });
      });

      allSectionsHtml = `
        <style>
          @media print {
            @page {
              size: landscape;
              margin: 7mm 6mm;
            }
            body {
              -webkit-print-color-adjust: exact !important;
              print-color-adjust: exact !important;
              background: #fff !important;
            }
            .att-table {
              page-break-inside: auto;
            }
            .att-table tr {
              page-break-inside: avoid;
              page-break-after: auto;
            }
          }
          .att-table {
            width: 100%;
            border-collapse: collapse;
            margin-top: 5px;
            margin-bottom: 5px;
            table-layout: auto;
            border: 1.5px solid #000 !important;
          }
          .att-table thead {
            display: table-header-group;
          }
          .att-table tr {
            page-break-inside: avoid;
          }
          .att-table th, .att-table td {
            border: 1px solid #000 !important;
            padding: 2.5px 2px;
            text-align: center;
            vertical-align: middle;
            box-sizing: border-box;
          }
          .att-table th {
            background-color: #f1f5f9 !important;
            font-weight: bold;
            font-size: 10px;
          }
        </style>

        <!-- الترويسة الرسمية الموحدة -->
        <div class="report-header" style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 6px; font-weight: bold; font-size: 12.5px; line-height: 1.4; border-bottom: 2px solid #000; padding-bottom: 6px; padding-top: 2px;">
          <div style="text-align: right; width: 28%;">
            جامعة قنا<br/>
            كلية التربية النوعية<br/>
            قسم التربية الفنية
          </div>
          <div style="text-align: center; width: 44%;">
            <div style="font-size: 18px; font-weight: bold; margin-bottom: 2px;">كشف الحضور والغياب التفصيلي</div>
            <div style="font-size: 12px; color: #222; font-weight: bold;">
              مقرر: ${course?.name || ''} &nbsp;|&nbsp; الفرقة: ${course?.academic_year || ''}
            </div>
            <div style="margin-top: 4px;">
              <span style="background: #0f172a; color: #ffffff; padding: 2px 14px; border-radius: 6px; font-size: 12px; font-weight: bold; display: inline-block;">
                السكاشن: ${sectionsLabel}
              </span>
            </div>
          </div>
          <div style="text-align: left; width: 28%; font-size: 12px; line-height: 1.4;">
            أستاذ المقرر: <b>${instructorName}</b><br/>
            ${termInfo ? `<span style="font-size: 10.5px; color: #444;">${termInfo}</span><br/>` : ''}
            <span style="font-size: 11px; color: #000;">إجمالي الطلاب بالكشف: <b>${targetStudents.length} طالب</b></span>
          </div>
        </div>

        <!-- جدول الحضور الشامل الموفر للورق -->
        <table class="att-table">
          <thead>
            <tr>
              <th style="width: 28px; text-align: center; font-size: 10.5px;">م</th>
              <th style="min-width: 140px; text-align: right; font-size: 10.5px; padding-right: 6px;">اسم الطالب</th>
              ${weeks.map(w => `
                <th style="text-align: center; vertical-align: middle; padding: 3px 2px;">
                  <div style="font-weight: bold; font-size: 9.5px; white-space: nowrap;">${w.name}</div>
                  <div style="font-size: 7.5px; font-weight: normal; color: #333; margin-top: 1px; white-space: nowrap;">${w.subtitle}</div>
                </th>
              `).join('')}
              <th style="width: 38px; text-align: center; vertical-align: middle; padding: 3px 2px; font-size: 9.5px;">
                <div>إجمالي</div><div>الحضور</div>
              </th>
              <th style="width: 38px; text-align: center; vertical-align: middle; padding: 3px 2px; font-size: 9.5px;">
                <div>النسبة</div><div>%</div>
              </th>
            </tr>
          </thead>
          <tbody>
            ${tableBodyHtml}
          </tbody>
        </table>

        <!-- التوقيعات وتذييل التقرير -->
        <div style="margin-top: 12px; padding-top: 6px; page-break-inside: avoid;">
          <div style="display: flex; justify-content: space-between; font-size: 11.5px; font-weight: bold; padding: 0 30px; margin-bottom: 8px;">
            <div>توقيع أستاذ المادة: .................................</div>
            <div>توقيع رئيس القسم: .................................</div>
            <div>عميد الكلية: .................................</div>
          </div>
          <div class="page-footer" style="font-size: 9.5px; text-align: center; color: #555; border-top: 1px dashed #aaa; padding-top: 4px;">
            تاريخ الاستخراج: ${new Date().toLocaleString('ar-EG')} &nbsp;&nbsp;|&nbsp;&nbsp; منظومة قسم التربية الفنية &nbsp;&nbsp;|&nbsp;&nbsp; مبرمج ومطور النظام: <span style="font-size: 10.5px; color: #000; font-weight: bold;">إسلام عبداللطيف</span>
          </div>
        </div>
      `;
    } else {
      // ==========================================
      // وضع الفصل (Per-Section Sheets with Compact Fitting)
      // ==========================================
      allSectionsHtml = `
        <style>
          @media print {
            @page {
              size: landscape;
              margin: 7mm 6mm;
            }
            body {
              -webkit-print-color-adjust: exact !important;
              print-color-adjust: exact !important;
              background: #fff !important;
            }
            .section-sheet {
              page-break-after: always;
              break-after: page;
            }
          }
          .att-table {
            width: 100%;
            border-collapse: collapse;
            margin-top: 5px;
            margin-bottom: 5px;
            table-layout: auto;
            border: 1.5px solid #000 !important;
          }
          .att-table thead {
            display: table-header-group;
          }
          .att-table tr {
            page-break-inside: avoid;
          }
          .att-table th, .att-table td {
            border: 1px solid #000 !important;
            padding: 2.5px 2px;
            text-align: center;
            vertical-align: middle;
            box-sizing: border-box;
          }
          .att-table th {
            background-color: #f1f5f9 !important;
            font-weight: bold;
            font-size: 10px;
          }
          .section-sheet {
            box-sizing: border-box;
            width: 100%;
          }
        </style>
      `;

      sortedSecKeys.forEach((secKey, secIdx) => {
        const secStudents = sectionsMap.get(secKey)!;
        secStudents.sort((a, b) => a.full_name.localeCompare(b.full_name, 'ar'));
        const secTitleBadge = secKey === 'تخلفات' ? 'طلاب الباقين للإعادة / التخلفات' : `سكشن (${secKey})`;

        let tableRows = '';
        secStudents.forEach((s, idx) => {
          let rowHtml = `
            <tr style="page-break-inside: avoid;">
              <td style="width: 28px; text-align: center; font-weight: bold; font-size: 10.5px; background-color: #fafafa !important;">${idx + 1}</td>
              <td style="text-align: right; font-weight: bold; white-space: nowrap; padding-right: 6px; font-size: 11px; color: #000;">
                ${formatStudentNameWithBadges(s)}
              </td>
          `;

          let presentCount = 0;
          let excuseCount = 0;

          weeks.forEach(w => {
            const studentWeekAtts = attendance.filter(a => {
              if (String(a.student_id) !== String(s.id)) return false;
              if (a.date === w.key) return true;
              if (w.start && w.end && a.date) {
                const [ay, am, ad] = a.date.split('-').map(Number);
                const aDate = new Date(ay, am - 1, ad, 12, 0, 0);
                return aDate >= w.start && aDate <= w.end;
              }
              return false;
            });

            const presentAtt = studentWeekAtts.find(a => a.status === 'حاضر');
            const excuseAtt = studentWeekAtts.find(a => a.status === 'غياب بعذر');
            const att = presentAtt || excuseAtt || studentWeekAtts[0];

            if (att) {
              const actualDate = formatActualDate(att);
              if (att.status === 'غياب بعذر') {
                excuseCount++;
                rowHtml += `
                  <td style="background-color: #f8d7da !important; color: #842029 !important; border: 1px solid #dc3545 !important; padding: 2.5px 1px;">
                    <div style="font-size: 10px; font-weight: bold; line-height: 1.1;">عذر</div>
                    <div style="font-size: 8px; line-height: 1.1; margin-top: 1px; max-width: 80px; margin-left: auto; margin-right: auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${att.note || ''}">${att.note || 'غياب بعذر'}</div>
                    <div style="font-size: 7.5px; opacity: 0.85; margin-top: 1px;">${actualDate}</div>
                  </td>
                `;
              } else {
                presentCount++;
                rowHtml += `
                  <td style="background-color: #d1e7dd !important; color: #0f5132 !important; border: 1px solid #198754 !important; padding: 2.5px 1px;">
                    <div style="font-size: 10px; font-weight: bold; line-height: 1.1;">${actualDate}</div>
                    <div style="font-size: 8px; font-weight: 600; color: #155724; margin-top: 1px;">حاضر</div>
                  </td>
                `;
              }
            } else {
              rowHtml += `
                <td style="background-color: #ffffff !important; border: 1px solid #000000 !important; color: #94a3b8; font-size: 11px;">
                  -
                </td>
              `;
            }
          });

          const effectiveWeeks = weeks.length || 1;
          const rate = Math.round((presentCount / effectiveWeeks) * 100);

          rowHtml += `
              <td style="font-weight: bold; font-size: 10.5px; background-color: #f8fafc !important; text-align: center; border: 1px solid #000 !important;">
                ${presentCount}/${weeks.length}
              </td>
              <td style="font-weight: bold; font-size: 10px; text-align: center; border: 1px solid #000 !important; color: ${rate >= 75 ? '#0f5132' : rate >= 50 ? '#856404' : '#842029'} !important; background-color: ${rate >= 75 ? '#d1e7dd' : rate >= 50 ? '#fff3cd' : '#f8d7da'} !important;">
                ${rate}%
              </td>
            </tr>
          `;

          tableRows += rowHtml;
        });

        const isLast = secIdx === sortedSecKeys.length - 1;

        allSectionsHtml += `
          <div class="section-sheet" style="${!isLast ? 'page-break-after: always; break-after: page;' : ''}">
            <!-- الترويسة الرسمية للسكشن -->
            <div class="report-header" style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 6px; font-weight: bold; font-size: 12.5px; line-height: 1.4; border-bottom: 2px solid #000; padding-bottom: 6px; padding-top: 2px;">
              <div style="text-align: right; width: 28%;">
                جامعة قنا<br/>
                كلية التربية النوعية<br/>
                قسم التربية الفنية
              </div>
              <div style="text-align: center; width: 44%;">
                <div style="font-size: 18px; font-weight: bold; margin-bottom: 2px;">كشف الحضور والغياب التفصيلي</div>
                <div style="font-size: 12px; color: #222; font-weight: bold;">
                  مقرر: ${course?.name || ''} &nbsp;|&nbsp; الفرقة: ${course?.academic_year || ''}
                </div>
                <div style="margin-top: 4px;">
                  <span style="background: #0f172a; color: #ffffff; padding: 2px 16px; border-radius: 6px; font-size: 13px; font-weight: bold; display: inline-block;">
                    ${secTitleBadge}
                  </span>
                </div>
              </div>
              <div style="text-align: left; width: 28%; font-size: 12px; line-height: 1.4;">
                أستاذ المقرر: <b>${instructorName}</b><br/>
                ${termInfo ? `<span style="font-size: 10.5px; color: #444;">${termInfo}</span><br/>` : ''}
                <span style="font-size: 11px; color: #000;">إجمالي طلاب السكشن: <b>${secStudents.length} طالب</b></span>
              </div>
            </div>

            <!-- جدول الحضور التفصيلي الخاص بالسكشن -->
            <table class="att-table">
              <thead>
                <tr>
                  <th style="width: 28px; text-align: center; font-size: 10.5px;">م</th>
                  <th style="min-width: 140px; text-align: right; font-size: 10.5px; padding-right: 6px;">اسم الطالب</th>
                  ${weeks.map(w => `
                    <th style="text-align: center; vertical-align: middle; padding: 3px 2px;">
                      <div style="font-weight: bold; font-size: 9.5px; white-space: nowrap;">${w.name}</div>
                      <div style="font-size: 7.5px; font-weight: normal; color: #333; margin-top: 1px; white-space: nowrap;">${w.subtitle}</div>
                    </th>
                  `).join('')}
                  <th style="width: 38px; text-align: center; vertical-align: middle; padding: 3px 2px; font-size: 9.5px;">
                    <div>إجمالي</div><div>الحضور</div>
                  </th>
                  <th style="width: 38px; text-align: center; vertical-align: middle; padding: 3px 2px; font-size: 9.5px;">
                    <div>النسبة</div><div>%</div>
                  </th>
                </tr>
              </thead>
              <tbody>
                ${tableRows}
              </tbody>
            </table>

            <!-- التوقيعات وتذييل السكشن -->
            <div style="margin-top: 12px; padding-top: 6px; page-break-inside: avoid;">
              <div style="display: flex; justify-content: space-between; font-size: 11.5px; font-weight: bold; padding: 0 30px; margin-bottom: 8px;">
                <div>توقيع أستاذ المادة: .................................</div>
                <div>توقيع رئيس القسم: .................................</div>
                <div>عميد الكلية: .................................</div>
              </div>
              <div class="page-footer" style="font-size: 9.5px; text-align: center; color: #555; border-top: 1px dashed #aaa; padding-top: 4px;">
                تاريخ الاستخراج: ${new Date().toLocaleString('ar-EG')} &nbsp;&nbsp;|&nbsp;&nbsp; منظومة قسم التربية الفنية &nbsp;&nbsp;|&nbsp;&nbsp; مبرمج ومطور النظام: <span style="font-size: 10.5px; color: #000; font-weight: bold;">إسلام عبداللطيف</span>
              </div>
            </div>
          </div>
          ${!isLast ? '<div class="html2pdf__page-break" style="page-break-after: always; break-after: page;"></div>' : ''}
        `;
      });
    }

    const filename = selectedSections.length === availableSections.length
      ? `${course?.name || 'course'}_attendance_all_sections.pdf`
      : selectedSections.length === 1
        ? `${course?.name || 'course'}_attendance_section_${selectedSections[0]}.pdf`
        : `${course?.name || 'course'}_attendance_sections_${selectedSections.join('_')}.pdf`;

    await dispatchExport(
      format,
      filename,
      "كشف الحضور التفصيلي",
      "",
      allSectionsHtml,
      "landscape",
      true
    );
  };

  // --- Report 2: Single Project ---
  const getSingleProjectStats = () => {
    if (!selectedProjectId) return { evaluated: [], unevaluated: [], projectEvals: [] as any[], effectiveStudents: [] as any[], isSectionFiltered: false };
    const proj = projects.find(p => p.id === selectedProjectId);
    const projectEvals = evaluations.filter(e => 
      (e.project_id && e.project_id === selectedProjectId) ||
      (proj && (e.project_name === proj.name || (e.project_name && proj.name && e.project_name.trim() === proj.name.trim())))
    );

    const isSectionFiltered = selectedSections.length > 0 && selectedSections.length < availableSections.length;
    const effectiveStudents = isSectionFiltered
      ? students.filter(s => selectedSections.includes(getEffectiveSection(s)))
      : students;

    const evaluated = effectiveStudents.filter(s => projectEvals.some(e => e.student_id === s.id));
    const unevaluated = effectiveStudents.filter(s => !projectEvals.some(e => e.student_id === s.id));
    return { evaluated, unevaluated, projectEvals, effectiveStudents, isSectionFiltered };
  };

  const printSingleProjectUnevaluated = async (format: "modal" | "word" | "excel" = "modal") => {
    const termInfo = await getTermAndWeekInfo();
    const { unevaluated } = getSingleProjectStats();
    const proj = projects.find(p => p.id === selectedProjectId);
    
    let tableRows = '';
    unevaluated.forEach((s, i) => {
      tableRows += `<tr><td>${i + 1}</td><td>${s.student_code || '—'}</td><td style="text-align: right;">${formatStudentNameWithBadges(s)}</td><td>${getEffectiveSection(s)}</td><td>لم يقيم</td></tr>`;
    });

    const tableHtml = `
      <table>
        <thead><tr><th style="width: 45px;">م</th><th style="width: 95px;">الكود</th><th>اسم الطالب</th><th style="width: 85px;">السكشن</th><th style="width: 100px;">الحالة</th></tr></thead>
        <tbody>${tableRows}</tbody>
      </table>
    `;
    await dispatchExport(format, `${course?.name || 'مقرر'}_غير_المقيمين_${proj?.name || ''}`, "كشف الطلاب غير المقيمين", `المشروع: ${proj?.name || ''} | ${termInfo}`, tableHtml);
  };

  const printSingleProjectEvaluated = async (format: "modal" | "word" | "excel" = "modal") => {
    const termInfo = await getTermAndWeekInfo();
    const { evaluated, projectEvals } = getSingleProjectStats();
    const proj = projects.find(p => p.id === selectedProjectId);
    
    let tableRows = '';
    evaluated.forEach((s, i) => {
      const ev = projectEvals.find(e => e.student_id === s.id);
      const numScore = ev && ev.score !== null && ev.score !== undefined ? Number(ev.score) || 0 : 0;
      tableRows += `<tr><td>${i + 1}</td><td>${s.student_code || '—'}</td><td style="text-align: right;">${formatStudentNameWithBadges(s)}</td><td>${getEffectiveSection(s)}</td><td><strong>${numScore}</strong></td><td>${proj?.max_score || ''}</td></tr>`;
    });

    const tableHtml = `
      <table>
        <thead><tr><th style="width: 45px;">م</th><th style="width: 95px;">الكود</th><th>اسم الطالب</th><th style="width: 85px;">السكشن</th><th style="width: 85px;">الدرجة</th><th style="width: 85px;">العظمى</th></tr></thead>
        <tbody>${tableRows}</tbody>
      </table>
    `;
    await dispatchExport(format, `${course?.name || 'مقرر'}_درجات_${proj?.name || ''}`, "كشف رصد درجات مشروع", `المشروع: ${proj?.name || ''} | ${termInfo}`, tableHtml);
  };

  const parseScoreInputValue = (raw: string): number | null => {
    if (!raw) return null;
    const arabicDigits = ["٠", "١", "٢", "٣", "٤", "٥", "٦", "٧", "٨", "٩"];
    const persianDigits = ["۰", "۱", "۲", "۳", "۴", "۵", "۶", "۷", "۸", "۹"];
    let norm = raw.trim().replace(/[٫,]/g, ".");
    for (let i = 0; i < 10; i++) {
      norm = norm.split(arabicDigits[i]).join(String(i));
      norm = norm.split(persianDigits[i]).join(String(i));
    }
    if (norm === "" || !/^-?\d+(\.\d+)?$/.test(norm)) return null;
    const num = Number(norm);
    return Number.isFinite(num) ? num : null;
  };

  const getStudentsWithSpecificScore = (targetScore: number) => {
    const { effectiveStudents, projectEvals } = getSingleProjectStats();
    return effectiveStudents.filter((s) => {
      const ev = projectEvals.find((e) => String(e.student_id) === String(s.id));
      if (!ev || ev.score === null || ev.score === undefined) return false;
      return Math.abs((Number(ev.score) || 0) - targetScore) < 0.0001;
    });
  };

  const printSingleProjectSpecificScore = async (
    targetScore: number,
    matchedList: any[],
    format: "modal" | "word" | "excel" = "modal"
  ) => {
    const termInfo = await getTermAndWeekInfo();
    const proj = projects.find((p) => p.id === selectedProjectId);

    let tableRows = "";
    matchedList.forEach((s, i) => {
      tableRows += `<tr><td>${i + 1}</td><td>${s.student_code || "—"}</td><td style="text-align: right;">${formatStudentNameWithBadges(s)}</td><td>${getEffectiveSection(s)}</td><td><strong>${targetScore}</strong></td><td>${proj?.max_score || ""}</td></tr>`;
    });

    const tableHtml = `
      <table>
        <thead><tr><th style="width: 45px;">م</th><th style="width: 95px;">الكود</th><th>اسم الطالب</th><th style="width: 85px;">السكشن</th><th style="width: 85px;">الدرجة</th><th style="width: 85px;">العظمى</th></tr></thead>
        <tbody>${tableRows}</tbody>
      </table>
    `;

    await dispatchExport(
      format,
      `${course?.name || "مقرر"}_${proj?.name || "مشروع"}_درجة_${targetScore}`,
      `كشف الطلاب الحاصلين على درجة (${targetScore})`,
      `المشروع: ${proj?.name || ""} (من ${proj?.max_score || ""}) | إجمالي الطلاب: ${matchedList.length} طالب | ${termInfo}`,
      tableHtml
    );
  };

  // --- Report 3: All Projects Summary ---
  const getAllProjectsStats = () => {
    const isSectionFiltered = selectedSections.length > 0 && selectedSections.length < availableSections.length;
    const effectiveStudents = isSectionFiltered
      ? students.filter(s => selectedSections.includes(getEffectiveSection(s)))
      : students;

    const studentStats = effectiveStudents.map(s => {
      const sEvals = evaluations.filter(e => e.student_id === s.id && projects.some(p =>
        (e.project_id && e.project_id === p.id) ||
        (e.project_name && p.name && e.project_name.trim() === p.name.trim())
      ));
      return { ...s, evalCount: sEvals.length };
    });
    
    const completelyUnevaluated = studentStats.filter(s => s.evalCount === 0);
    const evaluatedSomehow = studentStats.filter(s => s.evalCount > 0);
    return { completelyUnevaluated, evaluatedSomehow, effectiveStudents, isSectionFiltered };
  };

  const printAllProjectsUnevaluated = async (format: "modal" | "word" | "excel" = "modal") => {
    const { completelyUnevaluated } = getAllProjectsStats();
    let tableRows = '';
    completelyUnevaluated.forEach((s, i) => {
      tableRows += `<tr><td>${i + 1}</td><td>${s.student_code || '—'}</td><td style="text-align: right;">${formatStudentNameWithBadges(s)}</td><td>${getEffectiveSection(s)}</td><td>لم يقدم أي مشروع</td></tr>`;
    });
    const tableHtml = `<table><thead><tr><th style="width: 45px;">م</th><th style="width: 95px;">الكود</th><th>اسم الطالب</th><th style="width: 85px;">السكشن</th><th style="width: 150px;">الحالة</th></tr></thead><tbody>${tableRows}</tbody></table>`;
    await dispatchExport(format, `${course?.name || 'مقرر'}_كشف_المحرومين`, "كشف الطلاب المحرومين", "الطلاب الذين لم يقدموا أو يُقيّموا في أي مشروع نهائياً.", tableHtml);
  };

  const printAllProjectsEvaluated = async (format: "modal" | "word" | "excel" = "modal") => {
    const termInfo = await getTermAndWeekInfo();
    const { evaluatedSomehow } = getAllProjectsStats();
    let tableRows = '';
    evaluatedSomehow.forEach((s, i) => {
      tableRows += `<tr><td>${i + 1}</td><td>${s.student_code || '—'}</td><td style="text-align: right;">${formatStudentNameWithBadges(s)}</td><td>${getEffectiveSection(s)}</td><td><strong>${s.evalCount}</strong> / ${projects.length}</td></tr>`;
    });
    const tableHtml = `<table><thead><tr><th style="width: 45px;">م</th><th style="width: 95px;">الكود</th><th>اسم الطالب</th><th style="width: 85px;">السكشن</th><th style="width: 140px;">المشاريع المقيمة</th></tr></thead><tbody>${tableRows}</tbody></table>`;
    await dispatchExport(format, `${course?.name || 'مقرر'}_إحصاء_التقييمات`, "كشف إحصاء تقييمات المشاريع", `إجمالي عدد المشاريع المقيمة لكل طالب. | ${termInfo}`, tableHtml);
  };

  // --- Report 4: Comprehensive Raw Report ---
  const printRawReport = async (format: "modal" | "word" | "excel" = "modal") => {
    const termInfo = await getTermAndWeekInfo();
    let tableRows = '';
    
    const sortedProjects = [...projects].sort((a,b) => (Number(a.id) || 0) - (Number(b.id) || 0));
    const isSectionFiltered = selectedSections.length > 0 && selectedSections.length < availableSections.length;
    const targetStudents = isSectionFiltered
      ? students.filter(s => selectedSections.includes(getEffectiveSection(s)))
      : students;
    
    targetStudents.forEach((s, i) => {
      const presences = countDistinctPresentWeeks(s.id);
      let rowHtml = `<tr><td>${i + 1}</td><td>${s.student_code || '—'}</td><td style="text-align: right; white-space: nowrap;">${formatStudentNameWithBadges(s)}</td><td>${getEffectiveSection(s)}</td><td><strong>${presences}</strong></td>`;
      
      let totalRawScore = 0;
      sortedProjects.forEach(p => {
        const ev = evaluations.find(e => e.student_id === s.id && (
          (e.project_id && e.project_id === p.id) ||
          (e.project_name === p.name || (e.project_name && p.name && e.project_name.trim() === p.name.trim()))
        ));
        const score = ev && ev.score !== null && ev.score !== undefined ? (Number(ev.score) || 0) : 0;
        totalRawScore += score;
        rowHtml += `<td>${score}</td>`;
      });
      
      rowHtml += `<td style="background:#f0f0f0;"><strong>${Math.round(totalRawScore * 100) / 100}</strong></td></tr>`;
      tableRows += rowHtml;
    });

    const tableHtml = `
      <style>
        .raw-table th, .raw-table td { padding: 4px; font-size: 11px; }
      </style>
      <table class="raw-table">
        <thead>
          <tr>
            <th style="width: 30px;">م</th>
            <th style="width: 85px;">الكود</th>
            <th style="width: 150px;">اسم الطالب</th>
            <th style="width: 55px;">السكشن</th>
            <th style="width: 60px;">أسابيع الحضور</th>
            ${sortedProjects.map(p => `<th>${p.name} <br/><span style="font-size:9px; color:#555;">(من ${p.max_score})</span></th>`).join('')}
            <th style="width: 65px;">الإجمالي الخام</th>
          </tr>
        </thead>
        <tbody>
          ${tableRows}
        </tbody>
      </table>
    `;

    await dispatchExport(format, `${course?.name || 'مقرر'}_الدرجات_الخام`, "كشف درجات أعمال السنة الخام (تجميعي)", `يعرض أسابيع الحضور الفعلي والدرجات الخام للمشاريع. | ${termInfo}`, tableHtml, "landscape");
  };

  const applyRoundingValue = (val: number, mode: RoundingMode): number => {
    if (!Number.isFinite(val)) return 0;
    if (mode === "integer") return Math.round(val);
    if (mode === "half") return Math.round(val * 2) / 2;
    if (mode === "decimal") return Math.round(val * 10) / 10;
    return Math.round(val * 100) / 100;
  };

  // Persist grading settings locally automatically
  useEffect(() => {
    if (!resolvedParams.id || loading) return;
    try {
      localStorage.setItem(
        `control_settings_${resolvedParams.id}`,
        JSON.stringify({
          attendancePoints,
          maxAttendanceScore,
          mergeAttendance,
          countExcusedAsPresent,
          roundingMethod,
          projectWeights,
        })
      );
    } catch {}
  }, [
    resolvedParams.id,
    loading,
    attendancePoints,
    maxAttendanceScore,
    mergeAttendance,
    countExcusedAsPresent,
    roundingMethod,
    projectWeights,
  ]);

  const sortedActiveProjects = useMemo(
    () => [...projects].sort((a, b) => (Number(a.id) || 0) - (Number(b.id) || 0)),
    [projects]
  );

  const availableSections = useMemo(
    () =>
      Array.from(new Set(students.map((s) => getEffectiveSection(s)))).sort((a, b) => {
        const numA = parseInt(a, 10);
        const numB = parseInt(b, 10);
        if (!isNaN(numA) && !isNaN(numB)) return numA - numB;
        if (!isNaN(numA)) return -1;
        if (!isNaN(numB)) return 1;
        return a.localeCompare(b, "ar");
      }),
    [students, course]
  );

  useEffect(() => {
    setSearchedSpecificScore(null);
  }, [selectedProjectId, selectedSections]);

  useEffect(() => {
    if (availableSections.length > 0 && selectedSections.length === 0) {
      setSelectedSections(availableSections);
    }
  }, [availableSections.length]);

  // Unified Grading Engine Rows (used by Live Review, Official Exports, AND Send to Control Portal)
  const computedGradingRows = useMemo(() => {
    const isSectionFiltered =
      selectedSections.length > 0 && selectedSections.length < availableSections.length;
    const targetStudents =
      selectedSections.length === 0
        ? []
        : isSectionFiltered
        ? students.filter((s) => selectedSections.includes(getEffectiveSection(s)))
        : students;

    return targetStudents.map((s) => {
      const sec = getEffectiveSection(s);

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
          if (weekAtts.some((a) => a.status === "حاضر")) presentWeeks++;
          else if (weekAtts.some((a) => a.status === "غياب بعذر")) excusedWeeks++;
        });
      } else {
        presentWeeks = countDistinctPresentWeeks(s.id);
      }

      const countedWeeks = presentWeeks + (countExcusedAsPresent ? excusedWeeks : 0);
      let rawAttScore = countedWeeks * (Number(attendancePoints) || 0);
      if (maxAttendanceScore > 0 && rawAttScore > maxAttendanceScore) {
        rawAttScore = maxAttendanceScore;
      }
      const displayAttendanceScore = applyRoundingValue(rawAttScore, roundingMethod);

      let rawProjectsSum = 0;
      let weightedProjectsSum = 0;
      let evaluatedCount = 0;
      const missingProjectNames: string[] = [];
      const perProject: Record<
        string,
        { hasEval: boolean; raw: number; weighted: number; displayWeighted: number }
      > = {};

      sortedActiveProjects.forEach((p) => {
        const ev = evaluations.find(
          (e) =>
            String(e.student_id) === String(s.id) &&
            ((e.project_id && String(e.project_id) === String(p.id)) ||
              (e.project_name && p.name && String(e.project_name).trim() === String(p.name).trim()))
        );
        const hasEval = Boolean(ev && ev.score !== null && ev.score !== undefined);
        const rawScore = hasEval ? Number(ev.score) || 0 : 0;
        if (hasEval) evaluatedCount++;
        else missingProjectNames.push(p.name);

        const maxScore = Number(p.max_score) || 1;
        const trueWeight =
          projectWeights[p.id] !== undefined
            ? Number(projectWeights[p.id]) || 0
            : Number(p.max_score) || 0;

        const weighted = maxScore > 0 ? (rawScore / maxScore) * trueWeight : 0;
        const displayWeighted = applyRoundingValue(weighted, roundingMethod);

        rawProjectsSum += rawScore;
        weightedProjectsSum += weighted;

        perProject[p.id] = {
          hasEval,
          raw: rawScore,
          weighted,
          displayWeighted,
        };
      });

      const projectsOnlyTotal = applyRoundingValue(weightedProjectsSum, roundingMethod);
      const finalTotal = applyRoundingValue(
        mergeAttendance ? rawAttScore + weightedProjectsSum : weightedProjectsSum,
        roundingMethod
      );

      const isDeprived =
        sortedActiveProjects.length > 0 ? evaluatedCount === 0 : countedWeeks === 0;
      const isIncomplete =
        sortedActiveProjects.length > 0 &&
        evaluatedCount > 0 &&
        evaluatedCount < sortedActiveProjects.length;

      let statusLabel = "مستوفٍ";
      if (isDeprived) {
        statusLabel = sortedActiveProjects.length > 0 ? "لم يسلّم أي مشروع" : "غياب كامل";
      } else if (isIncomplete) {
        statusLabel = `ناقص (${missingProjectNames.length}) مشروع`;
      }

      return {
        student: s,
        id: String(s.id),
        studentCode: s.student_code ? String(s.student_code) : "—",
        fullName: String(s.full_name || ""),
        section: sec,
        presentWeeks,
        excusedWeeks,
        countedWeeks,
        displayAttendanceScore,
        perProject,
        rawProjectsSum: Math.round(rawProjectsSum * 100) / 100,
        projectsOnlyTotal,
        finalTotal,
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
    sortedActiveProjects,
    attendancePoints,
    maxAttendanceScore,
    mergeAttendance,
    countExcusedAsPresent,
    projectWeights,
    roundingMethod,
    course,
  ]);

  const gradingAuditStats = useMemo(() => {
    const totalProjectsWeight = sortedActiveProjects.reduce((acc, p) => {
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

    const totalStudents = computedGradingRows.length;
    const deprivedCount = computedGradingRows.filter((r) => r.isDeprived).length;
    const incompleteCount = computedGradingRows.filter((r) => r.isIncomplete).length;
    const completeCount = totalStudents - deprivedCount - incompleteCount;
    const avgScore =
      totalStudents > 0
        ? Math.round(
            (computedGradingRows.reduce((acc, r) => acc + r.finalTotal, 0) / totalStudents) * 10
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
  }, [
    computedGradingRows,
    sortedActiveProjects,
    projectWeights,
    maxAttendanceScore,
    weeks.length,
    attendancePoints,
    mergeAttendance,
  ]);

  const filteredLedgerRows = useMemo(() => {
    const q = ledgerSearch.trim().toLowerCase();
    return computedGradingRows.filter((r) => {
      if (ledgerFilter === "complete" && (r.isDeprived || r.isIncomplete)) return false;
      if (ledgerFilter === "incomplete" && !r.isIncomplete) return false;
      if (ledgerFilter === "deprived" && !r.isDeprived) return false;
      if (q) {
        if (!r.fullName.toLowerCase().includes(q) && !r.studentCode.toLowerCase().includes(q)) {
          return false;
        }
      }
      return true;
    });
  }, [computedGradingRows, ledgerSearch, ledgerFilter]);

  const handleSaveWeightsToCloud = async () => {
    if (!course) return;
    setSavingWeights(true);
    try {
      const settingsPayload = {
        attendancePoints,
        maxAttendanceScore,
        mergeAttendance,
        countExcusedAsPresent,
        roundingMethod,
        projectWeights,
      };
      const updatedCustom = {
        ...(course.custom_week_names || {}),
        __control_settings__: settingsPayload,
      };
      const { error } = await supabase
        .from("courses")
        .update({ custom_week_names: updatedCustom })
        .eq("id", resolvedParams.id);
      if (error) throw error;
      setCourse({ ...course, custom_week_names: updatedCustom });
      setDispatchSuccessMsg("تم حفظ أوزان وإعدادات الدرجات بنجاح.");
      setTimeout(() => setDispatchSuccessMsg(""), 3500);
    } catch (e: any) {
      alert("تعذر حفظ الأوزان: " + (e?.message || ""));
    } finally {
      setSavingWeights(false);
    }
  };

  // Send Computed Grades Package to Control Portal
  const handleSendToControlPortal = async () => {
    if (computedGradingRows.length === 0) {
      alert("لا يوجد طلاب في السكاشن المحددة لإرسال درجاتهم.");
      return;
    }
    setSendingToControl(true);
    setDispatchSuccessMsg("");
    try {
      const availableFields: DispatchedGradeField[] = [
        {
          key: "final_total",
          label: mergeAttendance
            ? `إجمالي أعمال السنة النهائي المعتمد (من ${gradingAuditStats.maxTotalCoursework})`
            : `مجموع المشاريع النهائي المعتمد (من ${gradingAuditStats.maxTotalCoursework})`,
          shortLabel: "إجمالي أعمال السنة",
          maxScore: gradingAuditStats.maxTotalCoursework,
        },
        {
          key: "projects_total",
          label: `مجموع المشاريع فقط بعد التحجيم (من ${gradingAuditStats.totalProjectsWeight})`,
          shortLabel: "مجموع المشاريع",
          maxScore: gradingAuditStats.totalProjectsWeight,
        },
        {
          key: "attendance_score",
          label: `درجة الحضور والمواظبة (من ${gradingAuditStats.maxPossibleAttendance})`,
          shortLabel: "درجة الحضور",
          maxScore: gradingAuditStats.maxPossibleAttendance,
        },
        {
          key: "attendance_weeks",
          label: `عدد أسابيع الحضور الفعلي (من ${weeks.length})`,
          shortLabel: "أسابيع الحضور",
          maxScore: weeks.length,
        },
      ];

      sortedActiveProjects.forEach((p) => {
        const w =
          projectWeights[p.id] !== undefined
            ? Number(projectWeights[p.id]) || 0
            : Number(p.max_score) || 0;
        availableFields.push({
          key: `proj_${p.id}`,
          label: `مشروع: ${p.name} (من ${w})`,
          shortLabel: p.name,
          maxScore: w,
        });
      });

      availableFields.push({
        key: "raw_total",
        label: "المجموع الخام للمشاريع قبل التحجيم",
        shortLabel: "المجموع الخام",
        maxScore: sortedActiveProjects.reduce((a, p) => a + (Number(p.max_score) || 0), 0),
      });

      const dispatchedStudents: DispatchedStudentRecord[] = computedGradingRows.map((r) => {
        const scores: Record<string, number> = {
          final_total: r.finalTotal,
          projects_total: r.projectsOnlyTotal,
          attendance_score: r.displayAttendanceScore,
          attendance_weeks: r.countedWeeks,
          raw_total: r.rawProjectsSum,
        };
        sortedActiveProjects.forEach((p) => {
          scores[`proj_${p.id}`] = r.perProject[p.id]?.displayWeighted ?? 0;
        });

        return {
          studentId: r.id,
          studentCode: r.studentCode === "—" ? "" : r.studentCode,
          fullName: r.fullName,
          section: r.section,
          isDeprived: r.isDeprived,
          isIncomplete: r.isIncomplete,
          statusLabel: r.statusLabel,
          scores,
        };
      });

      const pkg: ControlDispatchPackage = {
        version: 1,
        courseId: resolvedParams.id,
        courseName: course?.name || "",
        academicYear: course?.academic_year || "",
        sentAt: new Date().toISOString(),
        sentBy: instructorName,
        selectedSections: [...selectedSections],
        roundingMethod,
        mergeAttendance,
        maxTotalScore: gradingAuditStats.maxTotalCoursework,
        availableFields,
        students: dispatchedStudents,
      };

      const settingsPayload = {
        attendancePoints,
        maxAttendanceScore,
        mergeAttendance,
        countExcusedAsPresent,
        roundingMethod,
        projectWeights,
      };

      if (typeof window !== "undefined") {
        try {
          localStorage.setItem(`control_dispatch_${resolvedParams.id}`, JSON.stringify(pkg));
          localStorage.setItem(
            `control_settings_${resolvedParams.id}`,
            JSON.stringify(settingsPayload)
          );
        } catch {}
      }

      if (course) {
        const updatedCustom = {
          ...(course.custom_week_names || {}),
          __control_settings__: settingsPayload,
          __control_dispatch__: pkg,
        };
        const { error } = await supabase
          .from("courses")
          .update({ custom_week_names: updatedCustom })
          .eq("id", resolvedParams.id);
        if (error) throw error;
        setCourse({ ...course, custom_week_names: updatedCustom });
      }

      setLastDispatchedPkg(pkg);
      setDispatchSuccessMsg(
        `تم إرسال وحفظ ملف درجات (${dispatchedStudents.length} طالب) في بوابة الكنترول بنجاح.`
      );
    } catch (e: any) {
      console.error("Failed to dispatch grades to Control Portal:", e);
      alert("حدث خطأ أثناء إرسال ملف الدرجات إلى بوابة الكنترول: " + (e?.message || ""));
    } finally {
      setSendingToControl(false);
    }
  };

  // --- Report 5: Grading Engine Exports (Detailed / Official Summary / Missing Review) ---
  const exportGradingSheet = async (
    variant: "detailed" | "official_summary" | "missing_review",
    format: "modal" | "word" | "excel" = "modal"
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

    if (variant === "detailed") {
      title = "كشف النتيجة النهائية التفصيلي لأعمال السنة";
      subtitle = `${secLabel} | الدرجة العظمى: ${gradingAuditStats.maxTotalCoursework} ${
        termInfo ? "| " + termInfo : ""
      }`;
      filename = `${course?.name || "مقرر"}_أعمال_السنة_تفصيلي`;
      orientation = "landscape";

      columns.push(
        { header: "م", key: "idx", width: 6, align: "center" },
        { header: "الكود", key: "code", width: 13, align: "center", isCode: true },
        { header: "اسم الطالب", key: "full_name", width: 30, align: "right" },
        { header: "السكشن", key: "section", width: 9, align: "center" },
        {
          header: "أسابيع الحضور",
          subHeader: `(من ${weeks.length})`,
          key: "att_weeks",
          width: 12,
          align: "center",
        },
        {
          header: "درجة الحضور",
          subHeader: `(من ${gradingAuditStats.maxPossibleAttendance})`,
          key: "att_score",
          width: 12,
          align: "center",
        }
      );

      sortedActiveProjects.forEach((p) => {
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
        header: mergeAttendance ? "الإجمالي النهائي المعتمد" : "مجموع المشاريع النهائي",
        subHeader: `(من ${gradingAuditStats.maxTotalCoursework})`,
        key: "final_total",
        width: 18,
        align: "center",
        isTotal: true,
      });

      computedGradingRows.forEach((r, i) => {
        const rowObj: Record<string, any> = {
          idx: i + 1,
          code: r.studentCode,
          full_name: r.fullName,
          section: r.section,
          att_weeks: r.countedWeeks,
          att_score: r.displayAttendanceScore,
          final_total: r.finalTotal,
        };
        sortedActiveProjects.forEach((p) => {
          const info = r.perProject[p.id];
          rowObj[`proj_${p.id}`] = info ? info.displayWeighted : 0;
          if (!info?.hasEval) {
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
    } else if (variant === "official_summary") {
      title = "كشف تسليم أعمال السنة الرسمي المختصر";
      subtitle = `${secLabel} | الدرجة النهائية من (${gradingAuditStats.maxTotalCoursework}) ${
        termInfo ? "| " + termInfo : ""
      }`;
      filename = `${course?.name || "مقرر"}_كشف_أعمال_السنة_المختصر`;
      orientation = "portrait";

      columns.push(
        { header: "م", key: "idx", width: 7, align: "center" },
        { header: "كود الطالب", key: "code", width: 14, align: "center", isCode: true },
        { header: "اسم الطالب", key: "full_name", width: 34, align: "right" },
        { header: "السكشن", key: "section", width: 10, align: "center" },
        {
          header: "درجة أعمال السنة النهائية",
          subHeader: `(من ${gradingAuditStats.maxTotalCoursework})`,
          key: "final_total",
          width: 20,
          align: "center",
          isTotal: true,
        },
        { header: "ملاحظات", key: "notes", width: 22, align: "center" }
      );

      computedGradingRows.forEach((r, i) => {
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
    } else {
      title = "كشف مراجعة الطلاب المحرومين والناقصين في التقييمات";
      subtitle = `${secLabel} ${termInfo ? "| " + termInfo : ""}`;
      filename = `${course?.name || "مقرر"}_مراجعة_المحرومين_والناقصين`;
      orientation = "portrait";

      columns.push(
        { header: "م", key: "idx", width: 7, align: "center" },
        { header: "الكود", key: "code", width: 14, align: "center", isCode: true },
        { header: "اسم الطالب", key: "full_name", width: 30, align: "right" },
        { header: "السكشن", key: "section", width: 10, align: "center" },
        { header: "الحضور", key: "att", width: 12, align: "center" },
        { header: "الحالة", key: "status", width: 18, align: "center" },
        { header: "المشاريع غير المقيمة", key: "missing", width: 32, align: "right" }
      );

      computedGradingRows
        .filter((r) => r.isDeprived || r.isIncomplete)
        .forEach((r, i) => {
          rows.push({
            idx: i + 1,
            code: r.studentCode,
            full_name: r.fullName,
            section: r.section,
            att: `${r.presentWeeks}/${weeks.length}`,
            status: r.isDeprived ? "محروم (0 مشاريع)" : "ناقص تقييمات",
            missing: r.missingProjectNames.join(" ، ") || "—",
          });
          cellStyles[i] = {
            status: r.isDeprived
              ? { bgHex: "FEE2E2", fgHex: "991B1B", bold: true }
              : { bgHex: "FEF3C7", fgHex: "92400E", bold: true },
          };
        });
    }

    if (format === "excel") {
      await downloadStructuredExcel({
        filename,
        courseName: course?.name || "",
        academicYear: course?.academic_year || "",
        title,
        subtitle,
        instructorName,
        orientation,
        columns,
        rows,
        cellStyles,
      });
      return;
    }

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

    const tableHtml = `<table style="width: 100%; border-collapse: collapse;">${theadHtml}<tbody>${tbodyHtml}</tbody></table>`;
    await dispatchExport(format, filename, title, subtitle, tableHtml, orientation, false);
  };

  // UI Tabs Definition
  const tabs = [
    { id: "attendance", label: "الحضور التفصيلي", icon: <Calendar size={14} strokeWidth={1.5} /> },
    { id: "single_project", label: "تقييم مشروع", icon: <BarChart3 size={14} strokeWidth={1.5} /> },
    { id: "all_projects", label: "الشامل للمشاريع", icon: <Layers size={14} strokeWidth={1.5} /> },
    { id: "raw", label: "التقرير الخام", icon: <ClipboardList size={14} strokeWidth={1.5} /> },
    { id: "grading", label: "التجميع (الكنترول)", icon: <Settings size={14} strokeWidth={1.5} /> },
  ];

  if (loading && !course) {
    return (
      <div style={{ display: "flex", justifyContent: "center", alignItems: "center", height: "100vh", flexDirection: "column", background: "var(--background)" }}>
        <div className="loader-circle"></div>
      </div>
    );
  }

  return (
    <div style={{ padding: "0", maxWidth: "900px", margin: "0 auto", height: "100vh", display: "flex", flexDirection: "column", direction: "rtl", background: "var(--background)", color: "var(--text)" }}>

      {/* Header */}
      <div style={{ padding: "14px 20px", background: "var(--surface)", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", gap: "12px" }}>
        <button
          type="button"
          className="hide-on-mobile btn-compact"
          onClick={() => router.back()}
          style={{ background: "var(--surface-hover)", border: "1px solid var(--border-light)", color: "var(--text)", padding: "6px 12px", borderRadius: "8px", cursor: "pointer", fontSize: "13px", fontWeight: 500, display: "inline-flex", alignItems: "center", gap: "6px", margin: 0 }}
        >
          <ArrowRight size={15} strokeWidth={1.5} />
          <span>عودة</span>
        </button>
        <h2 style={{ margin: 0, fontSize: "16px", fontWeight: 600, color: "var(--accent-ink)" }}>التقارير - {course?.name}</h2>
      </div>

      {/* Tabs */}
      <div style={{ display: "flex", overflowX: "auto", padding: "10px 16px", gap: "8px", background: "var(--bg-deep)", borderBottom: "1px solid var(--border)" }}>
        {tabs.map(t => {
          const isActive = activeTab === t.id;
          return (
            <button
              type="button"
              key={t.id}
              onClick={() => setActiveTab(t.id as any)}
              style={{
                padding: "8px 14px",
                background: isActive ? "var(--primary)" : "var(--surface)",
                border: isActive ? "1px solid var(--primary)" : "1px solid var(--border-light)",
                color: isActive ? "#ffffff" : "var(--text-secondary)",
                borderRadius: "8px",
                whiteSpace: "nowrap",
                display: "inline-flex",
                alignItems: "center",
                gap: "6px",
                fontSize: "13px",
                fontWeight: isActive ? 600 : 500,
                cursor: "pointer",
                margin: 0
              }}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* Content Area */}
      <div style={{ flexGrow: 1, overflowY: "auto", padding: "20px" }}>

        {/* --- Tab 1: Detailed Attendance --- */}
        {activeTab === "attendance" && (
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px", flexWrap: "wrap", gap: "8px" }}>
              <h3 style={{ color: "var(--success-ink)", margin: 0, fontSize: "16px", fontWeight: 600, display: "flex", alignItems: "center", gap: "8px" }}>
                <Calendar size={18} strokeWidth={1.5} />
                <span>كشف الحضور والغياب التفصيلي (بالعرض - مقسم بالسكاشن)</span>
              </h3>
              <span style={{ fontSize: "11px", background: "rgba(16, 185, 129, 0.12)", color: "var(--success-ink)", padding: "3px 10px", borderRadius: "6px", fontWeight: 500, border: "1px solid rgba(16, 185, 129, 0.3)" }}>
                صفحة بالعرض (Landscape)
              </span>
            </div>

            <p style={{ color: "var(--text-secondary)", fontSize: "13px", lineHeight: "1.6", margin: "0 0 16px 0" }}>
              يُنشئ هذا الكشف جدولاً أفقياً بالعرض (Landscape)، ويقسم كل سكشن تلقائياً في ورقة أو ورقتين مع كتابة اسم ورقم السكشن والترويسة الرسمية في أعلى كل ورقة. يتم تظليل خانات الحضور بالكامل باللون الأخضر مع التاريخ الفعلي للتسجيل، بينما تُظلل خانات الأعذار باللون الأحمر مع كتابة سبب العذر.
            </p>

            {/* Multi-Section Selection Box */}
            <div style={{ background: "var(--surface)", padding: "16px", borderRadius: "12px", border: "1px solid var(--border)", marginBottom: "16px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px", flexWrap: "wrap", gap: "10px" }}>
                <div>
                  <label style={{ display: "flex", alignItems: "center", gap: "6px", color: "var(--text)", fontSize: "14px", fontWeight: 600 }}>
                    <FolderKanban size={15} strokeWidth={1.5} color="var(--accent-ink)" />
                    <span>تحديد السكاشن للطباعة (تحديد متعدد):</span>
                  </label>
                  <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                    انقر على أي سكشن لاختياره أو استبعاده من التقرير (يمكنك تحديد سكشنين أو أكثر)
                  </span>
                </div>
                <div style={{ display: "flex", gap: "8px" }}>
                  <button
                    type="button"
                    onClick={() => setSelectedSections([...availableSections])}
                    className="tabular-nums"
                    style={{
                      background: "rgba(56, 189, 248, 0.12)",
                      color: "var(--accent-ink)",
                      border: "1px solid rgba(56, 189, 248, 0.35)",
                      padding: "6px 12px",
                      borderRadius: "8px",
                      fontSize: "12px",
                      cursor: "pointer",
                      fontWeight: 500,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "5px",
                      margin: 0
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
                      padding: "6px 12px",
                      borderRadius: "8px",
                      fontSize: "12px",
                      cursor: "pointer",
                      fontWeight: 500,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "5px",
                      margin: 0
                    }}
                  >
                    <X size={13} strokeWidth={1.5} />
                    <span>إلغاء التحديد</span>
                  </button>
                </div>
              </div>

              {/* Sections Grid Selection */}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(130px, 1fr))", gap: "8px", marginTop: "12px" }}>
                {availableSections.map(sec => {
                  const secCount = students.filter(s => getEffectiveSection(s) === sec).length;
                  const isChecked = selectedSections.includes(sec);
                  return (
                    <div
                      key={sec}
                      onClick={() => {
                        if (isChecked) {
                          setSelectedSections(selectedSections.filter(x => x !== sec));
                        } else {
                          setSelectedSections([...selectedSections, sec]);
                        }
                      }}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "10px",
                        padding: "10px 12px",
                        borderRadius: "8px",
                        background: isChecked ? "rgba(16, 185, 129, 0.14)" : "var(--bg-deep)",
                        border: isChecked ? "1px solid var(--success)" : "1px solid var(--border-light)",
                        cursor: "pointer",
                        userSelect: "none",
                        transition: "background 0.15s var(--ease-out), border-color 0.15s var(--ease-out)"
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => {}}
                        style={{ width: "16px", height: "16px", accentColor: "var(--success)", cursor: "pointer" }}
                      />
                      <div className="tabular-nums" style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
                        <span style={{ fontSize: "13px", fontWeight: 600, color: isChecked ? "var(--success-ink)" : "var(--text)", whiteSpace: "nowrap" }}>
                          {sec === 'تخلفات' ? 'تخلفات' : `سكشن ${sec}`}
                        </span>
                        <span style={{ fontSize: "11px", color: isChecked ? "var(--success-ink)" : "var(--text-muted)" }}>
                          {secCount} طالب
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Status Message */}
              <div className="tabular-nums" style={{ marginTop: "12px", padding: "10px 12px", background: "var(--bg-deep)", borderRadius: "8px", border: "1px solid var(--border)", display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "12px", flexWrap: "wrap", gap: "8px" }}>
                <span style={{ color: "var(--text-secondary)" }}>
                  السكاشن المحددة: <span style={{ color: selectedSections.length > 0 ? "var(--success-ink)" : "var(--error-ink)", fontWeight: 600 }}>{selectedSections.length} من أصل {availableSections.length}</span>
                </span>
                <span style={{ color: "var(--text-secondary)" }}>
                  إجمالي طلاب السكاشن المحددة: <span style={{ color: "var(--accent-ink)", fontWeight: 600 }}>{students.filter(s => selectedSections.includes(getEffectiveSection(s))).length} طالب</span>
                </span>
              </div>
            </div>

            {/* Paper Saving & Print Mode Options */}
            <div style={{ background: "var(--surface)", padding: "16px", borderRadius: "12px", border: "1px solid var(--border)", marginBottom: "16px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px", flexWrap: "wrap", gap: "10px" }}>
                <div>
                  <label style={{ display: "flex", alignItems: "center", gap: "6px", color: "var(--text)", fontSize: "14px", fontWeight: 600 }}>
                    <FileText size={15} strokeWidth={1.5} color="var(--accent-ink)" />
                    <span>خيارات توفير الورق وتخطيط الطباعة:</span>
                  </label>
                  <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                    اختر النمط المناسب لتقليل عدد الأوراق المطبوعة وضمان عدم تقطيع الجداول
                  </span>
                </div>
                <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    onClick={() => setPaperSavingMode(true)}
                    style={{
                      background: paperSavingMode ? "var(--success)" : "var(--bg-deep)",
                      color: paperSavingMode ? "#ffffff" : "var(--text-secondary)",
                      border: paperSavingMode ? "1px solid var(--success)" : "1px solid var(--border-light)",
                      padding: "7px 12px",
                      borderRadius: "8px",
                      fontSize: "12px",
                      fontWeight: 500,
                      cursor: "pointer",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "6px",
                      transition: "background 0.15s var(--ease-out)",
                      margin: 0
                    }}
                  >
                    <Leaf size={13} strokeWidth={1.5} />
                    <span>توفير الورق الذكي (مُوصى به)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaperSavingMode(false)}
                    style={{
                      background: !paperSavingMode ? "var(--primary)" : "var(--bg-deep)",
                      color: !paperSavingMode ? "#ffffff" : "var(--text-secondary)",
                      border: !paperSavingMode ? "1px solid var(--primary)" : "1px solid var(--border-light)",
                      padding: "7px 12px",
                      borderRadius: "8px",
                      fontSize: "12px",
                      fontWeight: 500,
                      cursor: "pointer",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "6px",
                      transition: "background 0.15s var(--ease-out)",
                      margin: 0
                    }}
                  >
                    <Layers size={13} strokeWidth={1.5} />
                    <span>سكشن منفصل لكل ورقة</span>
                  </button>
                </div>
              </div>

              <div style={{ padding: "10px 12px", background: paperSavingMode ? "rgba(16, 185, 129, 0.1)" : "rgba(56, 189, 248, 0.1)", borderRadius: "8px", borderRight: paperSavingMode ? "3px solid var(--success)" : "3px solid var(--primary)" }}>
                <p style={{ margin: 0, fontSize: "12.5px", color: paperSavingMode ? "var(--success-ink)" : "var(--accent-ink)", lineHeight: "1.55" }}>
                  {paperSavingMode
                    ? "وضع توفير الورق الذكي نشط: يدمج السكاشن المحددة في تدفق مستمر ويضغط المسافات وحجم الخطوط بحيث تتسع الورقة الواحدة حتى 30-35 طالباً، مما يخفض عدد الأوراق المطبوعة لأكثر من النصف ويمنع وجود أوراق شبه فارغة."
                    : "وضع الفصل نشط: يطبع كل سكشن في صفحة منفصلة خاصة به مع ترويسته وتوقيعاته المستقلة، مع المحافظة على التنسيق المضغوط لمنع انشطار السكشن الواحد."}
                </p>
              </div>
            </div>

            {/* Quick Stats Box */}
            <div className="tabular-nums" style={{ background: "var(--surface)", padding: "16px", borderRadius: "12px", border: "1px solid var(--border)", marginBottom: "16px", fontSize: "13px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "10px" }}>
                <span style={{ color: "var(--text-secondary)" }}>إجمالي الأسابيع المدرجة:</span>
                <span style={{ color: "var(--text)", fontWeight: 600 }}>{weeks.length} أسابيع</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "10px" }}>
                <span style={{ color: "var(--text-secondary)" }}>إجمالي طلاب الكشف الحالي:</span>
                <span style={{ color: selectedSections.length > 0 ? "var(--success-ink)" : "var(--error-ink)", fontWeight: 600 }}>
                  {students.filter(s => selectedSections.includes(getEffectiveSection(s))).length} طالب
                </span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "10px" }}>
                <span style={{ color: "var(--text-secondary)" }}>تخطيط الصفحة:</span>
                <span style={{ color: "var(--accent-ink)", fontWeight: 600 }}>أفقي بالعرض (Landscape) - A4</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span style={{ color: "var(--text-secondary)" }}>نمط استهلاك الورق:</span>
                <span style={{ color: paperSavingMode ? "var(--success-ink)" : "var(--accent-ink)", fontWeight: 600 }}>
                  {paperSavingMode ? "توفير الورق الذكي (مدمج ومكثف)" : "سكشن مستقل لكل ورقة"}
                </span>
              </div>
            </div>

            {selectedSections.length === 0 && (
              <div style={{ background: "rgba(239, 68, 68, 0.12)", border: "1px solid rgba(239, 68, 68, 0.35)", borderRadius: "10px", padding: "12px", color: "var(--error-ink)", fontSize: "13px", marginBottom: "14px", display: "flex", alignItems: "center", justifyContent: "center", gap: "8px", fontWeight: 500 }}>
                <AlertTriangle size={16} strokeWidth={1.5} style={{ flexShrink: 0 }} />
                <span>يرجى تحديد سكشن واحد على الأقل من القائمة أعلاه لتتمكن من إنشاء التقرير.</span>
              </div>
            )}

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px", marginBottom: "8px" }}>
              <button
                type="button"
                onClick={() => printDetailedAttendance("word")}
                disabled={selectedSections.length === 0}
                style={{
                  background: selectedSections.length > 0 ? "#1d4ed8" : "var(--surface)",
                  color: selectedSections.length > 0 ? "#ffffff" : "var(--text-muted)",
                  border: selectedSections.length > 0 ? "1px solid #3b82f6" : "1px solid var(--border-light)",
                  padding: "12px",
                  borderRadius: "10px",
                  fontSize: "14px",
                  fontWeight: 600,
                  display: "flex",
                  justifyContent: "center",
                  alignItems: "center",
                  gap: "7px",
                  cursor: selectedSections.length > 0 ? "pointer" : "not-allowed",
                  margin: 0
                }}
              >
                <FileText size={16} strokeWidth={1.6} />
                <span>تحميل Word</span>
              </button>
              <button
                type="button"
                onClick={() => printDetailedAttendance("excel")}
                disabled={selectedSections.length === 0}
                style={{
                  background: selectedSections.length > 0 ? "#059669" : "var(--surface)",
                  color: selectedSections.length > 0 ? "#ffffff" : "var(--text-muted)",
                  border: selectedSections.length > 0 ? "1px solid #10b981" : "1px solid var(--border-light)",
                  padding: "12px",
                  borderRadius: "10px",
                  fontSize: "14px",
                  fontWeight: 600,
                  display: "flex",
                  justifyContent: "center",
                  alignItems: "center",
                  gap: "7px",
                  cursor: selectedSections.length > 0 ? "pointer" : "not-allowed",
                  margin: 0
                }}
              >
                <FileSpreadsheet size={16} strokeWidth={1.6} />
                <span>تحميل Excel</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => printDetailedAttendance("modal")}
              disabled={selectedSections.length === 0}
              style={{
                width: "100%",
                background: selectedSections.length > 0 ? "var(--surface)" : "var(--bg-deep)",
                color: selectedSections.length > 0 ? "var(--text)" : "var(--text-muted)",
                border: "1px solid var(--border-light)",
                padding: "12px",
                borderRadius: "10px",
                fontSize: "14px",
                fontWeight: 500,
                display: "flex",
                justifyContent: "center",
                alignItems: "center",
                gap: "8px",
                cursor: selectedSections.length > 0 ? "pointer" : "not-allowed",
                margin: 0
              }}
            >
              <Printer size={17} strokeWidth={1.5} />
              <span>طباعة مباشرة أو تحميل PDF (بالعرض)</span>
            </button>
          </div>
        )}

        {/* --- Tab 2: Single Project --- */}
        {activeTab === "single_project" && (
          <div>
            <h3 style={{ color: "var(--accent-ink)", margin: "0 0 14px 0", fontSize: "16px", fontWeight: 600, display: "flex", alignItems: "center", gap: "8px" }}>
              <BarChart3 size={18} strokeWidth={1.5} />
              <span>كشف تقييم مشروع محدد</span>
            </h3>

            <select
              value={selectedProjectId}
              onChange={(e) => setSelectedProjectId(e.target.value)}
              style={{ width: "100%", padding: "11px 12px", background: "var(--surface)", border: "1px solid var(--border-light)", borderRadius: "8px", color: "var(--text)", marginBottom: "16px", fontSize: "14px", outline: "none", margin: "0 0 16px 0" }}
            >
              <option value="">-- اختر المشروع --</option>
              {projects.map(p => (
                <option key={p.id} value={p.id}>{p.name} (من {p.max_score})</option>
              ))}
            </select>

            {selectedProjectId && (() => {
              const { evaluated, unevaluated, isSectionFiltered } = getSingleProjectStats();
              return (
                <div className="tabular-nums" style={{ background: "var(--surface)", padding: "18px", borderRadius: "12px", border: "1px solid var(--border)", marginBottom: "16px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "12px", borderBottom: "1px solid var(--border)", paddingBottom: "10px", fontSize: "13px" }}>
                    <span style={{ color: "var(--text-secondary)" }}>
                      {isSectionFiltered ? `طلاب السكاشن المحددة (${selectedSections.join(' ، ')}):` : "إجمالي طلاب المقرر:"}
                    </span>
                    <span style={{ color: "var(--text)", fontWeight: 600 }}>{evaluated.length + unevaluated.length} طالب</span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "12px", fontSize: "13px" }}>
                    <span style={{ color: "var(--text-secondary)" }}>من تم تقييمه:</span>
                    <span style={{ color: "var(--success-ink)", fontWeight: 600 }}>{evaluated.length} طالب</span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "18px", fontSize: "13px" }}>
                    <span style={{ color: "var(--text-secondary)" }}>من لم يُقيَّم:</span>
                    <span style={{ color: "var(--error-ink)", fontWeight: 600 }}>{unevaluated.length} طالب</span>
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "12px" }}>
                    <div style={{ background: "var(--bg-deep)", border: "1px solid var(--border)", borderRadius: "10px", padding: "12px" }}>
                      <div style={{ fontSize: "13px", fontWeight: 600, color: "var(--success-ink)", marginBottom: "8px" }}>كشف الطلاب المقيمين ({evaluated.length})</div>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px", marginBottom: "6px" }}>
                        <button type="button" onClick={() => printSingleProjectEvaluated("word")} style={{ background: "#1d4ed8", color: "#fff", border: "1px solid #3b82f6", padding: "8px", borderRadius: "7px", fontSize: "12px", fontWeight: 600, cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "5px", margin: 0 }}>
                          <FileText size={14} strokeWidth={1.6} />
                          <span>Word</span>
                        </button>
                        <button type="button" onClick={() => printSingleProjectEvaluated("excel")} style={{ background: "#059669", color: "#fff", border: "1px solid #10b981", padding: "8px", borderRadius: "7px", fontSize: "12px", fontWeight: 600, cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "5px", margin: 0 }}>
                          <FileSpreadsheet size={14} strokeWidth={1.6} />
                          <span>Excel</span>
                        </button>
                      </div>
                      <button type="button" onClick={() => printSingleProjectEvaluated("modal")} style={{ width: "100%", background: "var(--surface)", color: "var(--text)", border: "1px solid var(--border-light)", padding: "8px", borderRadius: "7px", fontWeight: 500, fontSize: "12px", cursor: "pointer", margin: 0 }}>
                        طباعة / PDF
                      </button>
                    </div>

                    <div style={{ background: "var(--bg-deep)", border: "1px solid var(--border)", borderRadius: "10px", padding: "12px" }}>
                      <div style={{ fontSize: "13px", fontWeight: 600, color: "var(--error-ink)", marginBottom: "8px" }}>كشف من لم يُقيَّم ({unevaluated.length})</div>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px", marginBottom: "6px" }}>
                        <button type="button" onClick={() => printSingleProjectUnevaluated("word")} style={{ background: "#1d4ed8", color: "#fff", border: "1px solid #3b82f6", padding: "8px", borderRadius: "7px", fontSize: "12px", fontWeight: 600, cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "5px", margin: 0 }}>
                          <FileText size={14} strokeWidth={1.6} />
                          <span>Word</span>
                        </button>
                        <button type="button" onClick={() => printSingleProjectUnevaluated("excel")} style={{ background: "#059669", color: "#fff", border: "1px solid #10b981", padding: "8px", borderRadius: "7px", fontSize: "12px", fontWeight: 600, cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "5px", margin: 0 }}>
                          <FileSpreadsheet size={14} strokeWidth={1.6} />
                          <span>Excel</span>
                        </button>
                      </div>
                      <button type="button" onClick={() => printSingleProjectUnevaluated("modal")} style={{ width: "100%", background: "var(--surface)", color: "var(--text)", border: "1px solid var(--border-light)", padding: "8px", borderRadius: "7px", fontWeight: 500, fontSize: "12px", cursor: "pointer", margin: 0 }}>
                        طباعة / PDF
                      </button>
                    </div>
                  </div>

                  {/* استخراج وتحميل تقرير لطلاب درجة معينة */}
                  {(() => {
                    const parsedCandidate = parseScoreInputValue(specificScoreInput);
                    const isResultMode = searchedSpecificScore !== null;
                    const matchedForScore = isResultMode
                      ? getStudentsWithSpecificScore(searchedSpecificScore)
                      : [];
                    const hasMatches = isResultMode && matchedForScore.length > 0;
                    const projObj = projects.find((p) => p.id === selectedProjectId);

                    const handleSmartScoreBtnClick = () => {
                      if (!isResultMode) {
                        if (parsedCandidate === null) return;
                        setSearchedSpecificScore(parsedCandidate);
                      } else if (hasMatches) {
                        printSingleProjectSpecificScore(searchedSpecificScore, matchedForScore, "modal");
                      }
                    };

                    return (
                      <div
                        style={{
                          marginTop: "14px",
                          paddingTop: "14px",
                          borderTop: "1px solid var(--border)",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          flexWrap: "wrap",
                          gap: "10px",
                        }}
                      >
                        <label
                          htmlFor="specific-project-score-input"
                          style={{
                            fontSize: "13px",
                            fontWeight: 600,
                            color: "var(--text)",
                            display: "flex",
                            flexDirection: "column",
                            gap: "2px",
                          }}
                        >
                          <span>تحميل تقرير لطلاب درجة معينة:</span>
                          <span style={{ fontSize: "11.5px", fontWeight: 400, color: "var(--text-muted)" }}>
                            اكتب الدرجة ثم اضغط بحث لعرض العدد، واضغط مرة أخرى لتحميل الكشف
                          </span>
                        </label>

                        <div style={{ display: "flex", alignItems: "center", gap: "8px", flex: "1 1 240px", justifyContent: "flex-end" }}>
                          <input
                            id="specific-project-score-input"
                            type="text"
                            inputMode="decimal"
                            value={specificScoreInput}
                            onChange={(e) => {
                              setSpecificScoreInput(e.target.value);
                              if (searchedSpecificScore !== null) {
                                setSearchedSpecificScore(null);
                              }
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                handleSmartScoreBtnClick();
                              }
                            }}
                            placeholder={projObj?.max_score ? `الدرجة (${projObj.max_score})` : "الدرجة"}
                            className="tabular-nums"
                            style={{
                              width: "96px",
                              padding: "9px 10px",
                              background: "var(--bg-deep)",
                              border: "1px solid var(--border-light)",
                              borderRadius: "8px",
                              color: "var(--text)",
                              fontSize: "14px",
                              fontWeight: 600,
                              textAlign: "center",
                              outline: "none",
                              margin: 0,
                            }}
                          />

                          <button
                            type="button"
                            onClick={handleSmartScoreBtnClick}
                            disabled={(!isResultMode && parsedCandidate === null) || (isResultMode && !hasMatches)}
                            className="tabular-nums"
                            style={{
                              minWidth: "155px",
                              padding: "9px 14px",
                              borderRadius: "8px",
                              fontSize: "13px",
                              fontWeight: 600,
                              cursor:
                                (!isResultMode && parsedCandidate === null) ||
                                (isResultMode && !hasMatches)
                                  ? "not-allowed"
                                  : "pointer",
                              background: !isResultMode
                                ? parsedCandidate !== null
                                  ? "var(--primary)"
                                  : "var(--bg-deep)"
                                : hasMatches
                                ? "#059669"
                                : "var(--bg-deep)",
                              color: !isResultMode
                                ? parsedCandidate !== null
                                  ? "#ffffff"
                                  : "var(--text-muted)"
                                : hasMatches
                                ? "#ffffff"
                                : "var(--warning-ink)",
                              border: !isResultMode
                                ? parsedCandidate !== null
                                  ? "1px solid var(--primary)"
                                  : "1px solid var(--border-light)"
                                : hasMatches
                                ? "1px solid #10b981"
                                : "1px solid rgba(245, 158, 11, 0.35)",
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              gap: "6px",
                              transition: "background 0.15s ease, border-color 0.15s ease",
                              margin: 0,
                            }}
                          >
                            {!isResultMode ? (
                              <>
                                <Search size={14} strokeWidth={1.6} />
                                <span>بحث</span>
                              </>
                            ) : hasMatches ? (
                              <>
                                <Download size={14} strokeWidth={1.7} />
                                <span>تحميل التقرير ({matchedForScore.length} طالب)</span>
                              </>
                            ) : (
                              <span>لا يوجد طلاب (0 طالب)</span>
                            )}
                          </button>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              );
            })()}
          </div>
        )}

        {/* --- Tab 3: All Projects Summary --- */}
        {activeTab === "all_projects" && (() => {
          const { evaluatedSomehow, completelyUnevaluated, isSectionFiltered } = getAllProjectsStats();
          return (
            <div>
              <h3 style={{ color: "var(--accent-ink)", margin: "0 0 14px 0", fontSize: "16px", fontWeight: 600, display: "flex", alignItems: "center", gap: "8px" }}>
                <Layers size={18} strokeWidth={1.5} />
                <span>كشف التقييمات الشامل (إحصاء المشاريع)</span>
              </h3>

              <div className="tabular-nums" style={{ background: "var(--surface)", padding: "18px", borderRadius: "12px", border: "1px solid var(--border)", marginBottom: "16px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "12px", borderBottom: "1px solid var(--border)", paddingBottom: "10px", fontSize: "13px" }}>
                  <span style={{ color: "var(--text-secondary)" }}>
                    {isSectionFiltered ? `طلاب السكاشن المحددة (${selectedSections.join(' ، ')}):` : "إجمالي طلاب المقرر:"}
                  </span>
                  <span style={{ color: "var(--text)", fontWeight: 600 }}>{evaluatedSomehow.length + completelyUnevaluated.length} طالب</span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "12px", fontSize: "13px" }}>
                  <span style={{ color: "var(--text-secondary)" }}>قام بتقييم مشروع واحد على الأقل:</span>
                  <span style={{ color: "var(--success-ink)", fontWeight: 600 }}>{evaluatedSomehow.length} طالب</span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "18px", fontSize: "13px" }}>
                  <span style={{ color: "var(--text-secondary)" }}>لم يقم بأي مشروع إطلاقاً (محرومين):</span>
                  <span style={{ color: "var(--error-ink)", fontWeight: 600 }}>{completelyUnevaluated.length} طالب</span>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "12px" }}>
                  <div style={{ background: "var(--bg-deep)", border: "1px solid var(--border)", borderRadius: "10px", padding: "12px" }}>
                    <div style={{ fontSize: "13px", fontWeight: 600, color: "var(--accent-ink)", marginBottom: "8px" }}>كشف إحصاء التقييمات ({evaluatedSomehow.length})</div>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px", marginBottom: "6px" }}>
                      <button type="button" onClick={() => printAllProjectsEvaluated("word")} style={{ background: "#1d4ed8", color: "#fff", border: "1px solid #3b82f6", padding: "8px", borderRadius: "7px", fontSize: "12px", fontWeight: 600, cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "5px", margin: 0 }}>
                        <FileText size={14} strokeWidth={1.6} />
                        <span>Word</span>
                      </button>
                      <button type="button" onClick={() => printAllProjectsEvaluated("excel")} style={{ background: "#059669", color: "#fff", border: "1px solid #10b981", padding: "8px", borderRadius: "7px", fontSize: "12px", fontWeight: 600, cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "5px", margin: 0 }}>
                        <FileSpreadsheet size={14} strokeWidth={1.6} />
                        <span>Excel</span>
                      </button>
                    </div>
                    <button type="button" onClick={() => printAllProjectsEvaluated("modal")} style={{ width: "100%", background: "var(--surface)", color: "var(--text)", border: "1px solid var(--border-light)", padding: "8px", borderRadius: "7px", fontWeight: 500, fontSize: "12px", cursor: "pointer", margin: 0 }}>
                      طباعة / PDF
                    </button>
                  </div>

                  <div style={{ background: "var(--bg-deep)", border: "1px solid var(--border)", borderRadius: "10px", padding: "12px" }}>
                    <div style={{ fontSize: "13px", fontWeight: 600, color: "var(--error-ink)", marginBottom: "8px" }}>كشف الطلاب المحرومين ({completelyUnevaluated.length})</div>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px", marginBottom: "6px" }}>
                      <button type="button" onClick={() => printAllProjectsUnevaluated("word")} style={{ background: "#1d4ed8", color: "#fff", border: "1px solid #3b82f6", padding: "8px", borderRadius: "7px", fontSize: "12px", fontWeight: 600, cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "5px", margin: 0 }}>
                        <FileText size={14} strokeWidth={1.6} />
                        <span>Word</span>
                      </button>
                      <button type="button" onClick={() => printAllProjectsUnevaluated("excel")} style={{ background: "#059669", color: "#fff", border: "1px solid #10b981", padding: "8px", borderRadius: "7px", fontSize: "12px", fontWeight: 600, cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "5px", margin: 0 }}>
                        <FileSpreadsheet size={14} strokeWidth={1.6} />
                        <span>Excel</span>
                      </button>
                    </div>
                    <button type="button" onClick={() => printAllProjectsUnevaluated("modal")} style={{ width: "100%", background: "var(--surface)", color: "var(--text)", border: "1px solid var(--border-light)", padding: "8px", borderRadius: "7px", fontWeight: 500, fontSize: "12px", cursor: "pointer", margin: 0 }}>
                      طباعة / PDF
                    </button>
                  </div>
                </div>
              </div>
            </div>
          );
        })()}

        {/* --- Tab 4: Raw Report --- */}
        {activeTab === "raw" && (
          <div>
            <h3 style={{ color: "var(--warning-ink)", margin: "0 0 8px 0", fontSize: "16px", fontWeight: 600, display: "flex", alignItems: "center", gap: "8px" }}>
              <ClipboardList size={18} strokeWidth={1.5} />
              <span>التقرير الشامل الخام</span>
            </h3>
            <p style={{ color: "var(--text-secondary)", fontSize: "13px", lineHeight: 1.6, margin: "0 0 16px 0" }}>
              هذا التقرير يقوم بتجميع البيانات الأولية كما هي بدون أي معالجة. يعرض إجمالي عدد أسابيع الحضور الفعلي لكل طالب، ودرجاته في كل مشروع نشط، والمجموع الخام للدرجات.
            </p>

            <div className="tabular-nums" style={{ background: "var(--surface)", padding: "20px", borderRadius: "12px", border: "1px solid var(--border)", marginBottom: "16px", textAlign: "center" }}>
              <div style={{ fontSize: "24px", fontWeight: 600, color: "var(--text)", marginBottom: "6px" }}>{students.length} طالب</div>
              <div style={{ color: "var(--text-muted)", fontSize: "13px" }}>جاهز للتصدير بصيغة Word أو Excel أو PDF</div>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px", marginBottom: "8px" }}>
              <button type="button" onClick={() => printRawReport("word")} style={{ background: "#1d4ed8", color: "#fff", border: "1px solid #3b82f6", padding: "12px", borderRadius: "10px", fontSize: "14px", fontWeight: 600, display: "flex", justifyContent: "center", alignItems: "center", gap: "7px", cursor: "pointer", margin: 0 }}>
                <FileText size={16} strokeWidth={1.6} />
                <span>تحميل Word</span>
              </button>
              <button type="button" onClick={() => printRawReport("excel")} style={{ background: "#059669", color: "#fff", border: "1px solid #10b981", padding: "12px", borderRadius: "10px", fontSize: "14px", fontWeight: 600, display: "flex", justifyContent: "center", alignItems: "center", gap: "7px", cursor: "pointer", margin: 0 }}>
                <FileSpreadsheet size={16} strokeWidth={1.6} />
                <span>تحميل Excel</span>
              </button>
            </div>

            <button type="button" onClick={() => printRawReport("modal")} style={{ width: "100%", background: "var(--surface)", color: "var(--text)", border: "1px solid var(--border-light)", padding: "12px", borderRadius: "10px", fontSize: "14px", fontWeight: 500, display: "flex", justifyContent: "center", alignItems: "center", gap: "8px", cursor: "pointer", margin: 0 }}>
              <Printer size={17} strokeWidth={1.5} />
              <span>طباعة التقرير الخام أو تحميل PDF</span>
            </button>
          </div>
        )}

        {/* --- Tab 5: Grading Engine & Dispatch to Control Portal --- */}
        {activeTab === "grading" && (
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px", marginBottom: "10px" }}>
              <h3 style={{ color: "var(--accent-ink)", margin: 0, fontSize: "16px", fontWeight: 600, display: "flex", alignItems: "center", gap: "8px" }}>
                <Settings size={18} strokeWidth={1.5} />
                <span>تجميع وأوزان أعمال السنة (التجهيز لبوابة الكنترول)</span>
              </h3>
              <button
                type="button"
                onClick={handleSaveWeightsToCloud}
                disabled={savingWeights}
                style={{
                  background: "var(--surface)",
                  color: "var(--text)",
                  border: "1px solid var(--border-light)",
                  padding: "7px 12px",
                  borderRadius: "8px",
                  fontSize: "12.5px",
                  fontWeight: 600,
                  cursor: savingWeights ? "not-allowed" : "pointer",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                  margin: 0
                }}
              >
                <Save size={14} strokeWidth={1.5} />
                <span>{savingWeights ? "جاري الحفظ..." : "حفظ إعدادات الأوزان"}</span>
              </button>
            </div>
            <p style={{ color: "var(--text-secondary)", fontSize: "13px", lineHeight: 1.6, margin: "0 0 16px 0" }}>
              اضبط الأوزان الحقيقية للمشاريع والحضور والتقريب ومراجعة الكشف النهائي، ثم اضغط على <strong>إرسال إلى بوابة الكنترول</strong> لحفظ الدرجات المعتمدة وإنزالها تلقائياً داخل ملف الكنترول الأصلي للكلية.
            </p>

            {/* End-of-Term Audit KPI Strip */}
            <div
              className="tabular-nums"
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(185px, 1fr))",
                gap: "10px",
                marginBottom: "16px",
              }}
            >
              <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: "10px", padding: "12px 14px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
                  <span>إجمالي طلاب الكشف</span>
                  <Users size={14} strokeWidth={1.5} color="var(--accent-ink)" />
                </div>
                <div style={{ fontSize: "20px", fontWeight: 700 }}>{gradingAuditStats.totalStudents} <span style={{ fontSize: "11.5px", fontWeight: 500, color: "var(--text-muted)" }}>طالب</span></div>
              </div>

              <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: "10px", padding: "12px 14px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
                  <span>الدرجة العظمى لأعمال السنة</span>
                  <Shield size={14} strokeWidth={1.5} color="var(--primary)" />
                </div>
                <div style={{ fontSize: "20px", fontWeight: 700, color: "var(--accent-ink)" }}>
                  {gradingAuditStats.maxTotalCoursework}
                  <span style={{ fontSize: "11.5px", fontWeight: 500, color: "var(--text-muted)", marginRight: "6px" }}>
                    (متوسط: {gradingAuditStats.avgScore})
                  </span>
                </div>
              </div>

              <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: "10px", padding: "12px 14px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
                  <span>مستوفون لجميع المشاريع</span>
                  <ClipboardCheck size={14} strokeWidth={1.5} color="var(--success-ink)" />
                </div>
                <div style={{ fontSize: "20px", fontWeight: 700, color: "var(--success-ink)" }}>
                  {gradingAuditStats.completeCount}
                  <span style={{ fontSize: "11.5px", fontWeight: 500, color: "var(--warning-ink)", marginRight: "6px" }}>
                    ({gradingAuditStats.incompleteCount} ناقص)
                  </span>
                </div>
              </div>

              <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: "10px", padding: "12px 14px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
                  <span>محرومون / بلا أي مشروع</span>
                  <AlertTriangle size={14} strokeWidth={1.5} color="var(--error-ink)" />
                </div>
                <div style={{ fontSize: "20px", fontWeight: 700, color: gradingAuditStats.deprivedCount > 0 ? "var(--error-ink)" : "var(--success-ink)" }}>
                  {gradingAuditStats.deprivedCount} <span style={{ fontSize: "11.5px", fontWeight: 500, color: "var(--text-muted)" }}>حالة</span>
                </div>
              </div>
            </div>

            {/* Attendance Settings */}
            <div style={{ background: "var(--surface)", padding: "16px", borderRadius: "12px", border: "1px solid var(--border)", marginBottom: "14px" }}>
              <h4 style={{ margin: "0 0 14px 0", color: "var(--text)", fontSize: "14px", fontWeight: 600, borderBottom: "1px solid var(--border)", paddingBottom: "8px" }}>1. إعدادات الحضور والمواظبة</h4>

              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "14px", marginBottom: "12px" }}>
                <div>
                  <label style={{ display: "block", color: "var(--text-secondary)", fontSize: "12.5px", marginBottom: "6px" }}>قيمة كل أسبوع حضور فعلي (درجات):</label>
                  <input
                    type="number"
                    step="0.25"
                    min="0"
                    value={attendancePoints}
                    onChange={(e) => setAttendancePoints(parseFloat(e.target.value) || 0)}
                    className="tabular-nums"
                    style={{ width: "100%", padding: "9px 12px", background: "var(--bg-deep)", border: "1px solid var(--border-light)", borderRadius: "8px", color: "var(--text)", fontSize: "14px", outline: "none", boxSizing: "border-box", margin: 0 }}
                  />
                </div>

                <div>
                  <label style={{ display: "block", color: "var(--text-secondary)", fontSize: "12.5px", marginBottom: "6px" }}>الحد الأقصى لدرجة الحضور (0 = بدون سقف):</label>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    value={maxAttendanceScore}
                    onChange={(e) => setMaxAttendanceScore(parseFloat(e.target.value) || 0)}
                    className="tabular-nums"
                    style={{ width: "100%", padding: "9px 12px", background: "var(--bg-deep)", border: "1px solid var(--border-light)", borderRadius: "8px", color: "var(--text)", fontSize: "14px", outline: "none", boxSizing: "border-box", margin: 0 }}
                  />
                </div>
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", gap: "18px", fontSize: "13px" }}>
                <label style={{ display: "inline-flex", alignItems: "center", gap: "8px", cursor: "pointer", color: "var(--text)" }}>
                  <input
                    type="checkbox"
                    checked={mergeAttendance}
                    onChange={(e) => setMergeAttendance(e.target.checked)}
                    style={{ width: "17px", height: "17px", accentColor: "var(--primary)" }}
                  />
                  <span>دمج الحضور ضمن المجموع النهائي لأعمال السنة</span>
                </label>

                <label style={{ display: "inline-flex", alignItems: "center", gap: "8px", cursor: "pointer", color: "var(--text)" }}>
                  <input
                    type="checkbox"
                    checked={countExcusedAsPresent}
                    onChange={(e) => setCountExcusedAsPresent(e.target.checked)}
                    style={{ width: "17px", height: "17px", accentColor: "var(--primary)" }}
                  />
                  <span>احتساب الأسابيع المسجلة (غياب بعذر) ضمن درجة الحضور</span>
                </label>
              </div>
            </div>

            {/* Project Weights */}
            <div style={{ background: "var(--surface)", padding: "16px", borderRadius: "12px", border: "1px solid var(--border)", marginBottom: "14px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "1px solid var(--border)", paddingBottom: "8px", marginBottom: "14px" }}>
                <h4 style={{ margin: 0, color: "var(--text)", fontSize: "14px", fontWeight: 600 }}>2. إعدادات أوزان المشاريع ({sortedActiveProjects.length})</h4>
                <span className="tabular-nums" style={{ fontSize: "12.5px", color: "var(--accent-ink)", fontWeight: 600 }}>
                  إجمالي أوزان المشاريع: {gradingAuditStats.totalProjectsWeight} درجة
                </span>
              </div>

              {sortedActiveProjects.length === 0 ? (
                <div style={{ color: "var(--text-muted)", textAlign: "center", padding: "12px", fontSize: "13px" }}>لا يوجد مشاريع نشطة حتى الآن</div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                  {sortedActiveProjects.map(p => (
                    <div key={p.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", background: "var(--bg-deep)", padding: "10px 14px", borderRadius: "8px", border: "1px solid var(--border)", flexWrap: "wrap", gap: "10px" }}>
                      <div style={{ flex: 1 }}>
                        <div style={{ color: "var(--text)", fontWeight: 600, fontSize: "14px" }}>{p.name}</div>
                        <div className="tabular-nums" style={{ color: "var(--text-muted)", fontSize: "12px" }}>الدرجة المرصودة أثناء التيرم من: {p.max_score}</div>
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                        <span style={{ color: "var(--text-secondary)", fontSize: "12px" }}>الدرجة الحقيقية:</span>
                        <input
                          type="number"
                          step="0.5"
                          min="0"
                          value={projectWeights[p.id] !== undefined ? projectWeights[p.id] : p.max_score}
                          onChange={(e) => setProjectWeights(prev => ({ ...prev, [p.id]: parseFloat(e.target.value) || 0 }))}
                          className="tabular-nums"
                          style={{ width: "84px", padding: "7px 8px", background: "var(--surface)", border: "1px solid var(--border-light)", borderRadius: "8px", color: "var(--accent-ink)", fontWeight: 600, fontSize: "14px", textAlign: "center", outline: "none", margin: 0 }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Rounding Settings */}
            <div style={{ background: "var(--surface)", padding: "16px", borderRadius: "12px", border: "1px solid var(--border)", marginBottom: "14px" }}>
              <h4 style={{ margin: "0 0 12px 0", color: "var(--text)", fontSize: "14px", fontWeight: 600, borderBottom: "1px solid var(--border)", paddingBottom: "8px" }}>3. نظام التقريب النهائي</h4>
              <div style={{ display: "flex", gap: "16px", flexWrap: "wrap", fontSize: "13px" }}>
                <label style={{ display: "flex", alignItems: "center", gap: "6px", color: "var(--text)", cursor: "pointer" }}>
                  <input type="radio" name="rounding" checked={roundingMethod === "integer"} onChange={() => setRoundingMethod("integer")} style={{ accentColor: "var(--primary)" }} />
                  <span>لأقرب عدد صحيح (مثال: 15)</span>
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: "6px", color: "var(--text)", cursor: "pointer" }}>
                  <input type="radio" name="rounding" checked={roundingMethod === "half"} onChange={() => setRoundingMethod("half")} style={{ accentColor: "var(--primary)" }} />
                  <span>لأقرب نصف درجة (مثال: 14.5)</span>
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: "6px", color: "var(--text)", cursor: "pointer" }}>
                  <input type="radio" name="rounding" checked={roundingMethod === "decimal"} onChange={() => setRoundingMethod("decimal")} style={{ accentColor: "var(--primary)" }} />
                  <span>علامة عشرية (مثال: 14.3)</span>
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: "6px", color: "var(--text)", cursor: "pointer" }}>
                  <input type="radio" name="rounding" checked={roundingMethod === "none"} onChange={() => setRoundingMethod("none")} style={{ accentColor: "var(--primary)" }} />
                  <span>بدون تقريب</span>
                </label>
              </div>
            </div>

            {/* Toggleable Live Grades Review Table */}
            <div style={{ background: "var(--surface)", borderRadius: "12px", border: "1px solid var(--border)", marginBottom: "16px", overflow: "hidden" }}>
              <button
                type="button"
                onClick={() => setShowLiveLedger(!showLiveLedger)}
                style={{
                  width: "100%",
                  background: "transparent",
                  color: "var(--text)",
                  border: "none",
                  padding: "14px 16px",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  cursor: "pointer",
                  fontSize: "13.5px",
                  fontWeight: 600,
                  margin: 0,
                }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
                  <Eye size={16} strokeWidth={1.5} color="var(--accent-ink)" />
                  <span>معاينة ومراجعة جدول الدرجات النهائية قبل التصدير أو الإرسال ({computedGradingRows.length} طالب)</span>
                </span>
                <span style={{ fontSize: "12px", color: "var(--accent-ink)" }}>
                  {showLiveLedger ? "إخفاء الجدول" : "عرض الجدول"}
                </span>
              </button>

              {showLiveLedger && (
                <div style={{ padding: "0 14px 14px 14px", borderTop: "1px solid var(--border)" }}>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", justifyContent: "space-between", alignItems: "center", padding: "12px 0" }}>
                    <div style={{ position: "relative", flex: "1 1 200px" }}>
                      <Search size={14} strokeWidth={1.5} style={{ position: "absolute", right: "10px", top: "50%", transform: "translateY(-50%)", color: "var(--text-muted)" }} />
                      <input
                        type="text"
                        value={ledgerSearch}
                        onChange={(e) => setLedgerSearch(e.target.value)}
                        placeholder="بحث بالاسم أو الكود..."
                        style={{ width: "100%", padding: "8px 32px 8px 10px", background: "var(--bg-deep)", border: "1px solid var(--border-light)", borderRadius: "7px", color: "var(--text)", fontSize: "12.5px", boxSizing: "border-box", margin: 0 }}
                      />
                    </div>
                    <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
                      <Filter size={13} strokeWidth={1.5} color="var(--text-muted)" />
                      {[
                        { id: "all", label: `الكل (${computedGradingRows.length})` },
                        { id: "complete", label: `مستوفٍ (${gradingAuditStats.completeCount})` },
                        { id: "incomplete", label: `ناقص (${gradingAuditStats.incompleteCount})` },
                        { id: "deprived", label: `محروم (${gradingAuditStats.deprivedCount})` },
                      ].map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => setLedgerFilter(f.id as any)}
                          className="tabular-nums"
                          style={{
                            background: ledgerFilter === f.id ? "var(--primary)" : "var(--bg-deep)",
                            color: ledgerFilter === f.id ? "#fff" : "var(--text-secondary)",
                            border: "1px solid var(--border-light)",
                            padding: "5px 9px",
                            borderRadius: "6px",
                            fontSize: "11.5px",
                            cursor: "pointer",
                            margin: 0,
                          }}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="tabular-nums" style={{ overflowX: "auto", maxHeight: "360px", border: "1px solid var(--border)", borderRadius: "8px" }}>
                    <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px", minWidth: "620px" }}>
                      <thead>
                        <tr style={{ background: "var(--bg-deep)", borderBottom: "1px solid var(--border)", position: "sticky", top: 0 }}>
                          <th style={{ padding: "8px 6px", textAlign: "center" }}>#</th>
                          <th style={{ padding: "8px 6px", textAlign: "center" }}>الكود</th>
                          <th style={{ padding: "8px 8px", textAlign: "right" }}>اسم الطالب</th>
                          <th style={{ padding: "8px 6px", textAlign: "center" }}>س</th>
                          <th style={{ padding: "8px 6px", textAlign: "center" }}>الحضور</th>
                          {sortedActiveProjects.map((p) => (
                            <th key={p.id} style={{ padding: "8px 6px", textAlign: "center" }}>{p.name}</th>
                          ))}
                          <th style={{ padding: "8px 8px", textAlign: "center", color: "var(--accent-ink)" }}>المجموع</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredLedgerRows.map((r, idx) => (
                          <tr key={r.id} style={{ borderBottom: "1px solid var(--border)" }}>
                            <td style={{ padding: "7px 6px", textAlign: "center", color: "var(--text-muted)" }}>{idx + 1}</td>
                            <td style={{ padding: "7px 6px", textAlign: "center" }}>{r.studentCode}</td>
                            <td style={{ padding: "7px 8px", textAlign: "right", fontWeight: 600 }}>{r.fullName}</td>
                            <td style={{ padding: "7px 6px", textAlign: "center" }}>{r.section}</td>
                            <td style={{ padding: "7px 6px", textAlign: "center" }}>{r.displayAttendanceScore}</td>
                            {sortedActiveProjects.map((p) => {
                              const c = r.perProject[p.id];
                              return (
                                <td key={p.id} style={{ padding: "7px 6px", textAlign: "center", color: c?.hasEval ? "var(--text)" : "var(--error-ink)" }}>
                                  {c?.hasEval ? c.displayWeighted : "—"}
                                </td>
                              );
                            })}
                            <td style={{ padding: "7px 8px", textAlign: "center", fontWeight: 700, color: r.isDeprived ? "var(--error-ink)" : "var(--accent-ink)" }}>
                              {r.finalTotal}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>

            {/* Export Cards inside Reports (Word + Excel + PDF) */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: "12px", marginBottom: "18px" }}>
              {[
                {
                  id: "detailed" as const,
                  title: "كشف أعمال السنة النهائي التفصيلي",
                  sub: "يشمل الحضور ودرجات المشاريع المحجمة والمجموع",
                },
                {
                  id: "official_summary" as const,
                  title: "كشف أعمال السنة الرسمي المختصر",
                  sub: "الكود والاسم والسكشن والدرجة النهائية فقط",
                },
                {
                  id: "missing_review" as const,
                  title: `كشف مراجعة المحرومين والناقصين (${gradingAuditStats.deprivedCount + gradingAuditStats.incompleteCount})`,
                  sub: "الطلاب غير المستوفين مع أسماء المشاريع الناقصة",
                },
              ].map((rep) => (
                <div key={rep.id} style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: "10px", padding: "14px", display: "flex", flexDirection: "column", justifyContent: "space-between", gap: "10px" }}>
                  <div>
                    <div style={{ fontSize: "13.5px", fontWeight: 600, color: "var(--text)", marginBottom: "4px" }}>{rep.title}</div>
                    <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>{rep.sub}</div>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
                      <button type="button" onClick={() => exportGradingSheet(rep.id, "word")} style={{ background: "#1d4ed8", color: "#fff", border: "1px solid #3b82f6", padding: "9px", borderRadius: "7px", fontSize: "12.5px", fontWeight: 600, cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "5px", margin: 0 }}>
                        <FileText size={14} strokeWidth={1.6} />
                        <span>تحميل Word</span>
                      </button>
                      <button type="button" onClick={() => exportGradingSheet(rep.id, "excel")} style={{ background: "#059669", color: "#fff", border: "1px solid #10b981", padding: "9px", borderRadius: "7px", fontSize: "12.5px", fontWeight: 600, cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "5px", margin: 0 }}>
                        <FileSpreadsheet size={14} strokeWidth={1.6} />
                        <span>تحميل Excel</span>
                      </button>
                    </div>
                    <button type="button" onClick={() => exportGradingSheet(rep.id, "modal")} style={{ width: "100%", background: "var(--bg-deep)", color: "var(--text)", border: "1px solid var(--border-light)", padding: "8px", borderRadius: "7px", fontSize: "12px", fontWeight: 500, cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "6px", margin: 0 }}>
                      <Printer size={14} strokeWidth={1.5} />
                      <span>طباعة / PDF</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* ==============================================================
                PRIMARY ACTION: SEND FINALIZED GRADES TO CONTROL PORTAL
               ============================================================== */}
            <div
              style={{
                background: "var(--surface)",
                border: "1.5px solid rgba(239, 68, 68, 0.38)",
                borderRadius: "14px",
                padding: "18px",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "10px", flexWrap: "wrap", marginBottom: "10px" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                  <div style={{ width: "38px", height: "38px", borderRadius: "10px", background: "rgba(239, 68, 68, 0.12)", border: "1px solid rgba(239, 68, 68, 0.3)", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--error-ink)", flexShrink: 0 }}>
                    <Shield size={20} strokeWidth={1.5} />
                  </div>
                  <div>
                    <div style={{ fontSize: "15px", fontWeight: 700, color: "var(--text)" }}>
                      إرسال الدرجات المعتمدة إلى بوابة الكنترول
                    </div>
                    <div style={{ fontSize: "12.5px", color: "var(--text-secondary)" }}>
                      يحفظ ملف الدرجات النهائي داخل بوابة الكنترول لتتمكن من رفع شيت الكنترول الأصلي وإنزال درجة كل طالب في خانته تلقائياً.
                    </div>
                  </div>
                </div>

                {lastDispatchedPkg && (
                  <span className="tabular-nums" style={{ fontSize: "11.5px", padding: "4px 10px", borderRadius: "6px", background: "rgba(16, 185, 129, 0.12)", border: "1px solid rgba(16, 185, 129, 0.3)", color: "var(--success-ink)" }}>
                    محفوظ بالكنترول ({lastDispatchedPkg.students.length} طالب — {new Date(lastDispatchedPkg.sentAt).toLocaleString("ar-EG", { dateStyle: "short", timeStyle: "short" })})
                  </span>
                )}
              </div>

              {dispatchSuccessMsg && (
                <div style={{ margin: "10px 0", padding: "10px 12px", borderRadius: "8px", background: "rgba(16, 185, 129, 0.12)", border: "1px solid rgba(16, 185, 129, 0.3)", color: "var(--success-ink)", fontSize: "13px", display: "flex", alignItems: "center", gap: "8px" }}>
                  <CheckCircle2 size={16} strokeWidth={1.5} />
                  <span>{dispatchSuccessMsg}</span>
                </div>
              )}

              <div style={{ display: "flex", gap: "10px", flexWrap: "wrap", marginTop: "12px" }}>
                <button
                  type="button"
                  onClick={handleSendToControlPortal}
                  disabled={sendingToControl || computedGradingRows.length === 0}
                  style={{
                    flex: "2 1 240px",
                    background: "#dc2626",
                    color: "#ffffff",
                    border: "1px solid #ef4444",
                    padding: "13px 16px",
                    borderRadius: "10px",
                    fontSize: "14.5px",
                    fontWeight: 700,
                    cursor: sendingToControl ? "not-allowed" : "pointer",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: "8px",
                    margin: 0,
                  }}
                >
                  <Send size={17} strokeWidth={1.6} />
                  <span>
                    {sendingToControl
                      ? "جاري الإرسال والحفظ في بوابة الكنترول..."
                      : lastDispatchedPkg
                      ? "تحديث وإعادة إرسال الدرجات إلى بوابة الكنترول"
                      : "إرسال إلى بوابة الكنترول"}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => router.push(`/course/${resolvedParams.id}/control`)}
                  style={{
                    flex: "1 1 190px",
                    background: "var(--bg-deep)",
                    color: "var(--text)",
                    border: "1px solid var(--border-light)",
                    padding: "13px 14px",
                    borderRadius: "10px",
                    fontSize: "13.5px",
                    fontWeight: 600,
                    cursor: "pointer",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: "6px",
                    margin: 0,
                  }}
                >
                  <span>فتح بوابة الكنترول</span>
                  <ArrowLeft size={15} strokeWidth={1.6} />
                </button>
              </div>
            </div>
          </div>
        )}

      </div>
    </div>
  );
}
