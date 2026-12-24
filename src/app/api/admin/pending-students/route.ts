import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireAdmin } from "@/lib/auth/serverAuth";
import { canonicalizeArabicName } from "@/lib/courses/controlSheetEngine";
import { isPendingStudentCode } from "@/lib/courses/studentNameValidator";
import { getAcademicYearVariants } from "@/lib/students/codeHelper";

export const dynamic = "force-dynamic";

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false } }
);

const ISOLATED_ACADEMIC_YEAR = "مضاف بالمقرر";

function normalizeArabicSimple(str: string = ""): string {
  return String(str || "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

async function fetchAllStudentsIncludingInactive() {
  const all: any[] = [];
  let from = 0;
  while (true) {
    const { data, error } = await supabaseAdmin
      .from("students")
      .select("id, full_name, student_code, academic_year, section, is_active")
      .order("id", { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    if (!data || data.length === 0) break;
    all.push(...data);
    if (data.length < 1000) break;
    from += 1000;
  }
  return all;
}

/**
 * بحث شامل عن طالب في جميع أنحاء النظام (النشطين وغير النشطين وكل الفرق)
 * يتأكد تماماً هل الطالب موجود مسبقاً أم جديد 100%.
 */
function findDeepMatchInSystem(pendingStudent: any, allSystemStudents: any[]) {
  const { canonicalFull: pCanon, tokens: pTokens } = canonicalizeArabicName(
    pendingStudent.full_name || ""
  );
  if (!pCanon) return null;

  const candidates = allSystemStudents.filter(
    (s) => s.id !== pendingStudent.id && !isPendingStudentCode(s.student_code)
  );

  // 1. Exact canonical match OR space-insensitive match (e.g. "ا سراء" vs "اسراء") across ALL students
  const pCompact = pCanon.replace(/\s+/g, "");
  const exact = candidates.find((s) => {
    const c = canonicalizeArabicName(s.full_name || "").canonicalFull;
    return c === pCanon || (pCompact.length >= 8 && c.replace(/\s+/g, "") === pCompact);
  });
  if (exact) return { student: exact, reason: "تطابق تام بالاسم" };

  // 2. 3-token prefix lineage match
  if (pTokens.length >= 3) {
    const p3 = pTokens.slice(0, 3).join(" ");
    const lineageMatches = candidates.filter((s) => {
      const { tokens } = canonicalizeArabicName(s.full_name || "");
      return tokens.length >= 3 && tokens.slice(0, 3).join(" ") === p3;
    });
    if (lineageMatches.length === 1) {
      return { student: lineageMatches[0], reason: "تطابق ثلاثي فريد" };
    }
  }

  // 3. High token overlap (at least 3 shared tokens and first name matches)
  if (pTokens.length >= 3) {
    const pSet = new Set(pTokens);
    const fuzzyMatches = candidates.filter((s) => {
      const { tokens } = canonicalizeArabicName(s.full_name || "");
      if (tokens.length < 3 || tokens[0] !== pTokens[0]) return false;
      const shared = tokens.filter((t) => pSet.has(t)).length;
      return shared >= 3 && shared >= Math.min(tokens.length, pTokens.length) - 1;
    });
    if (fuzzyMatches.length === 1) {
      return { student: fuzzyMatches[0], reason: "تطابق مرتفع في الاسم" };
    }
  }

  return null;
}

export async function POST(request: Request) {
  const guard = await requireAdmin(request);
  if (!guard.ok) return guard.response;

  try {
    const body = await request.json();
    const action = String(body.action || "").trim();
    const courseId = String(body.course_id || "").trim();
    const notificationId = String(body.notification_id || "").trim();
    const studentIds: string[] = Array.isArray(body.student_ids)
      ? body.student_ids.map(String).filter(Boolean)
      : [];

    if (!courseId || studentIds.length === 0) {
      return NextResponse.json(
        { success: false, message: "بيانات الطلب غير مكتملة" },
        { status: 400 }
      );
    }

    const { data: course } = await supabaseAdmin
      .from("courses")
      .select("*")
      .eq("id", courseId)
      .maybeSingle();

    const allStudents = await fetchAllStudentsIncludingInactive();
    const byId = new Map<string, any>();
    allStudents.forEach((s) => byId.set(s.id, s));

    // Calculate max existing 4-digit numeric code in the entire college database
    let maxNumericCode = 0;
    const usedCodes = new Set<string>();
    for (const s of allStudents) {
      const codeStr = String(s.student_code || "").trim();
      if (codeStr) usedCodes.add(codeStr);
      if (/^\d+$/.test(codeStr)) {
        const n = parseInt(codeStr, 10);
        if (n > maxNumericCode) maxNumericCode = n;
      }
    }

    const allocateNextFourDigitCode = (): string => {
      while (true) {
        maxNumericCode += 1;
        const candidate = String(maxNumericCode).padStart(4, "0");
        if (!usedCodes.has(candidate)) {
          usedCodes.add(candidate);
          return candidate;
        }
      }
    };

    const nextMakeup = new Set<string>(
      Array.isArray(course?.makeup_students) ? course.makeup_students.map(String) : []
    );
    const nextOverrides: Record<string, string> = {
      ...(course?.student_section_overrides || {}),
    };

    const yearVariants = new Set(
      getAcademicYearVariants(String(course?.academic_year || "")).map((v) =>
        normalizeArabicSimple(v)
      )
    );

    if (action === "verify_and_code") {
      const results: {
        name: string;
        outcome: "coded" | "merged_existing" | "already_coded" | "not_found";
        code?: string;
        detail: string;
      }[] = [];

      for (const sid of studentIds) {
        const pending = byId.get(sid);
        if (!pending) {
          results.push({ name: sid, outcome: "not_found", detail: "السجل غير موجود (ربما تم حذفه مسبقاً)" });
          continue;
        }

        if (!isPendingStudentCode(pending.student_code)) {
          results.push({
            name: pending.full_name,
            outcome: "already_coded",
            code: pending.student_code,
            detail: `مكوّد مسبقاً بالكود ${pending.student_code}`,
          });
          continue;
        }

        // 1. Comprehensive search across the ENTIRE system
        const existingMatch = findDeepMatchInSystem(pending, allStudents);

        if (existingMatch) {
          const realSt = existingMatch.student;
          // Replace pending student ID with real existing student in this course
          nextMakeup.delete(pending.id);
          delete nextOverrides[pending.id];

          const isSameYear = yearVariants.has(normalizeArabicSimple(realSt.academic_year));
          if (!isSameYear || realSt.is_active === false) {
            nextMakeup.add(realSt.id);
            nextOverrides[realSt.id] = "تخلفات";
          } else {
            // Ensure real student isn't in excluded_students of this course
            nextMakeup.add(realSt.id);
          }

          // Delete temporary pending row
          await supabaseAdmin.from("students").delete().eq("id", pending.id);

          results.push({
            name: pending.full_name,
            outcome: "merged_existing",
            code: realSt.student_code,
            detail: `وُجد بالنظام (${realSt.full_name} • الفرقة ${realSt.academic_year} • كود ${realSt.student_code}) وتم ربطه بالمقرر بدلاً من التكرار`,
          });
        } else {
          // 2. Confirmed 100% brand-new -> Assign unique 4-digit code & promote to general college DB!
          const newCode = allocateNextFourDigitCode();
          const targetYear =
            course?.academic_year && course.academic_year !== ISOLATED_ACADEMIC_YEAR
              ? course.academic_year
              : "الأولى";
          const targetSection =
            nextOverrides[pending.id] ||
            pending.section ||
            (Array.isArray(course?.sections) && course.sections.length > 0
              ? String(course.sections[0])
              : "1");

          const { error: updStErr } = await supabaseAdmin
            .from("students")
            .update({
              student_code: newCode,
              academic_year: targetYear,
              section: targetSection,
              is_active: true,
            })
            .eq("id", pending.id);

          if (updStErr) {
            throw new Error(`تعذر تكويد الطالب ${pending.full_name}: ${updStErr.message}`);
          }

          // Update in-memory list so subsequent names in the same batch see it too
          pending.student_code = newCode;
          pending.academic_year = targetYear;
          pending.section = targetSection;

          // If student now naturally matches course year & sections, remove from makeup_students
          const courseSecs = Array.isArray(course?.sections)
            ? course.sections.map((s: any) => normalizeArabicSimple(String(s)))
            : [];
          const naturallyInCourse =
            course?.course_type === "lectures" ||
            courseSecs.length === 0 ||
            courseSecs.includes(normalizeArabicSimple(targetSection));
          if (naturallyInCourse) {
            nextMakeup.delete(pending.id);
          }

          results.push({
            name: pending.full_name,
            outcome: "coded",
            code: newCode,
            detail: `تم التأكد أنه جديد تماماً وتكويده بالكود (${newCode}) وإضافته لقاعدة البيانات العامة (الفرقة ${targetYear})`,
          });
        }
      }

      // Update course makeup/overrides/excluded cleanly
      if (course) {
        const mergedIds = new Set(
          results
            .filter((r) => r.outcome === "merged_existing")
            .map((r) => r.code)
        );
        const nextExcluded = (Array.isArray(course.excluded_students) ? course.excluded_students : []).filter(
          (eid: string) => {
            const st = byId.get(eid);
            return !(st && mergedIds.has(st.student_code));
          }
        );

        await supabaseAdmin
          .from("courses")
          .update({
            makeup_students: Array.from(nextMakeup),
            excluded_students: nextExcluded,
            student_section_overrides: nextOverrides,
          })
          .eq("id", courseId);
      }

      const summaryText = results
        .map((r) => `• ${r.name}: ${r.detail}`)
        .join("\n");

      // Update notification message so buttons are replaced with final result
      if (notificationId) {
        await supabaseAdmin
          .from("notifications")
          .update({
            title: "✅ تم فحص وتكويد الأسماء الجديدة",
            message: `نتيجة البحث الشامل لمقرر "${course?.name || ""}":\n${summaryText}`,
            is_read: true,
          })
          .eq("id", notificationId);
      }

      return NextResponse.json({
        success: true,
        results,
        summaryText,
        message: "تم إتمام البحث الشامل والتكويد بنجاح",
      });
    }

    if (action === "dismiss_and_delete") {
      for (const sid of studentIds) {
        const pending = byId.get(sid);
        if (pending && isPendingStudentCode(pending.student_code)) {
          nextMakeup.delete(sid);
          delete nextOverrides[sid];
          await supabaseAdmin.from("students").delete().eq("id", sid);
        }
      }

      if (course) {
        await supabaseAdmin
          .from("courses")
          .update({
            makeup_students: Array.from(nextMakeup),
            student_section_overrides: nextOverrides,
          })
          .eq("id", courseId);
      }

      if (notificationId) {
        await supabaseAdmin
          .from("notifications")
          .update({
            title: "🗑️ تم رفض وحذف الأسماء غير المكودة",
            message: `تم حذف الأسماء المؤقتة المرسلة من مقرر "${course?.name || ""}" وإزالتها من المقرر.`,
            is_read: true,
          })
          .eq("id", notificationId);
      }

      return NextResponse.json({
        success: true,
        message: "تم رفض وحذف الأسماء المؤقتة بنجاح",
      });
    }

    return NextResponse.json(
      { success: false, message: "إجراء غير مدعوم" },
      { status: 400 }
    );
  } catch (err: any) {
    console.error("admin/pending-students error:", err);
    return NextResponse.json(
      { success: false, message: err?.message || "حدث خطأ غير متوقع" },
      { status: 500 }
    );
  }
}
