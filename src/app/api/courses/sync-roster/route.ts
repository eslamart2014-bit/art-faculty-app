import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireStaff } from "@/lib/auth/serverAuth";
import { canonicalizeArabicName } from "@/lib/courses/controlSheetEngine";
import { cleanExcelStudentName, isPendingStudentCode, isValidStudentHumanName } from "@/lib/courses/studentNameValidator";
import { formatStudentCode, getAcademicYearVariants } from "@/lib/students/codeHelper";

export const dynamic = "force-dynamic";

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false } }
);

interface IncomingRosterRow {
  full_name: string;
  student_code?: string;
  section?: string;
}

interface StudentRow {
  id: string;
  full_name: string;
  student_code: string;
  academic_year: string;
  section: string | null;
  is_active: boolean | null;
}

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

function toCompactArabic(canonicalFull: string): string {
  return String(canonicalFull || "").replace(/\s+/g, "");
}

function boundedLevenshtein(a: string, b: string, maxDist: number): number {
  if (a === b) return 0;
  const lenA = a.length;
  const lenB = b.length;
  if (Math.abs(lenA - lenB) > maxDist) return maxDist + 1;
  let prev = new Array<number>(lenB + 1);
  let curr = new Array<number>(lenB + 1);
  for (let j = 0; j <= lenB; j++) prev[j] = j;
  for (let i = 1; i <= lenA; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lenB; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[lenB];
}

function normalizeSectionValue(raw?: string | null): string {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  // Convert Arabic-Indic digits to Latin digits
  const converted = s.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
  // Extract pure section number if formatted like "سكشن 3" or "س 3"
  const m = converted.match(/^(?:سكشن|س|مجموعة|section|sec)?\s*[:\-]?\s*(\d+)$/i);
  return m ? m[1] : converted.slice(0, 30);
}

function isNaturallyInCourse(course: any, student: StudentRow): boolean {
  const variants = getAcademicYearVariants(String(course.academic_year || ""));
  const yearSet = new Set(variants.map((v) => normalizeArabicSimple(v)));
  if (!yearSet.has(normalizeArabicSimple(student.academic_year))) {
    return false;
  }

  if (course.course_type === "lectures") return true;

  const courseSecs: string[] = Array.isArray(course.sections)
    ? course.sections.map((s: any) => normalizeArabicSimple(String(s))).filter(Boolean)
    : [];

  if (courseSecs.length === 0) return true;
  if (courseSecs.some((s) => s === "عام" || s === "الكل" || s === "جميع السكاشن")) return true;

  const override = course.student_section_overrides?.[student.id];
  const effectiveSec = normalizeArabicSimple(String(override || student.section || ""));
  return courseSecs.includes(effectiveSec);
}

async function fetchAllStudents(): Promise<StudentRow[]> {
  const all: StudentRow[] = [];
  let from = 0;
  while (true) {
    const { data, error } = await supabaseAdmin
      .from("students")
      .select("id, full_name, student_code, academic_year, section, is_active")
      .order("id", { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    if (!data || data.length === 0) break;
    all.push(...(data as StudentRow[]));
    if (data.length < 1000) break;
    from += 1000;
  }
  return all;
}

function computeCurrentEnrolledBreakdown(course: any, allStudents: StudentRow[]) {
  const excludedSet = new Set<string>(
    Array.isArray(course.excluded_students) ? course.excluded_students.map(String) : []
  );
  const makeupSet = new Set<string>(
    Array.isArray(course.makeup_students) ? course.makeup_students.map(String) : []
  );
  const createdIdsSet = new Set<string>(
    Array.isArray(course.custom_week_names?.__roster_sync__?.created_student_ids)
      ? course.custom_week_names.__roster_sync__.created_student_ids.map(String)
      : []
  );

  const enrolled: StudentRow[] = [];
  let regularCount = 0;
  let makeupCount = 0;
  let newCount = 0;

  for (const st of allStudents) {
    if (excludedSet.has(st.id)) continue;

    const isExplicitMakeup = makeupSet.has(st.id) || makeupSet.has(st.student_code);
    if (isExplicitMakeup) {
      enrolled.push(st);
      if (
        st.academic_year === ISOLATED_ACADEMIC_YEAR ||
        isPendingStudentCode(st.student_code) ||
        createdIdsSet.has(st.id)
      ) {
        newCount++;
      } else {
        makeupCount++;
      }
      continue;
    }

    if (st.is_active !== false && isNaturallyInCourse(course, st)) {
      enrolled.push(st);
      regularCount++;
    }
  }

  return {
    enrolled,
    currentCount: enrolled.length,
    regularCount,
    makeupCount,
    newCount,
  };
}

function matchIncomingRows(
  course: any,
  allStudents: StudentRow[],
  rawRows: IncomingRosterRow[]
) {
  // فقط الطلاب النشطون في نفس الفرقة والسكاشن هم الطلاب الطبيعيون للمقرر
  const naturalStudents = allStudents.filter(
    (st) => st.is_active !== false && isNaturallyInCourse(course, st)
  );
  const naturalIdSet = new Set(naturalStudents.map((s) => s.id));

  const yearVariants = new Set(
    getAcademicYearVariants(String(course.academic_year || "")).map((v) =>
      normalizeArabicSimple(v)
    )
  );

  // Build fast lookup indexes
  const byCode = new Map<string, StudentRow>();
  const byCanonicalAll = new Map<string, StudentRow[]>();
  const byCanonicalInYear = new Map<string, StudentRow[]>();
  const byCompactAll = new Map<string, StudentRow[]>();
  const byCompactInYear = new Map<string, StudentRow[]>();
  const byPrefix3InYear = new Map<string, StudentRow[]>();
  const byPrefix3All = new Map<string, StudentRow[]>();
  const compactListInYear: { student: StudentRow; compact: string }[] = [];
  const compactListAll: { student: StudentRow; compact: string }[] = [];

  for (const st of allStudents) {
    const codeNorm = formatStudentCode(st.student_code);
    if (codeNorm) byCode.set(codeNorm, st);
    if (st.student_code) byCode.set(String(st.student_code).trim(), st);

    const { canonicalFull: canonical, tokens } = canonicalizeArabicName(st.full_name || "");
    if (!canonical) continue;
    const compact = toCompactArabic(canonical);

    const listAll = byCanonicalAll.get(canonical) || [];
    listAll.push(st);
    byCanonicalAll.set(canonical, listAll);

    if (compact) {
      const cAll = byCompactAll.get(compact) || [];
      cAll.push(st);
      byCompactAll.set(compact, cAll);
      compactListAll.push({ student: st, compact });
    }

    if (tokens.length >= 3) {
      const prefix3 = tokens.slice(0, 3).join(" ");
      const pAll = byPrefix3All.get(prefix3) || [];
      pAll.push(st);
      byPrefix3All.set(prefix3, pAll);
    }

    const inYear = yearVariants.has(normalizeArabicSimple(st.academic_year));
    if (inYear) {
      const listYear = byCanonicalInYear.get(canonical) || [];
      listYear.push(st);
      byCanonicalInYear.set(canonical, listYear);

      if (compact) {
        const cYear = byCompactInYear.get(compact) || [];
        cYear.push(st);
        byCompactInYear.set(compact, cYear);
        compactListInYear.push({ student: st, compact });
      }

      if (tokens.length >= 3) {
        const prefix3 = tokens.slice(0, 3).join(" ");
        const pList = byPrefix3InYear.get(prefix3) || [];
        pList.push(st);
        byPrefix3InYear.set(prefix3, pList);
      }
    }
  }

  // Deduplicate incoming rows cleanly — ONLY accept valid human Arabic student names!
  const seenRowKeys = new Set<string>();
  const cleanRows: IncomingRosterRow[] = [];
  for (const r of rawRows) {
    const name = cleanExcelStudentName(String(r.full_name || ""));
    if (!isValidStudentHumanName(name)) continue;
    const code = String(r.student_code || "").trim();
    const section = normalizeSectionValue(r.section);
    const { canonicalFull: canonical } = canonicalizeArabicName(name);
    const dedupKey = code ? `code:${formatStudentCode(code)}` : `name:${canonical || name}`;
    if (seenRowKeys.has(dedupKey)) continue;
    seenRowKeys.add(dedupKey);
    cleanRows.push({ full_name: name, student_code: code || undefined, section: section || undefined });
  }

  const matchedStudents: {
    student: StudentRow;
    sourceRow: IncomingRosterRow;
    inNatural: boolean;
    isOtherYear: boolean;
    matchType: "code" | "exact_name" | "lineage_name";
  }[] = [];
  const toCreate: IncomingRosterRow[] = [];
  const usedStudentIds = new Set<string>();

  for (const row of cleanRows) {
    let found: StudentRow | null = null;
    let matchType: "code" | "exact_name" | "lineage_name" = "exact_name";

    // 1. Exact student code match
    if (row.student_code) {
      const codeNorm = formatStudentCode(row.student_code);
      const candidate = byCode.get(codeNorm) || byCode.get(row.student_code);
      if (candidate && !usedStudentIds.has(candidate.id)) {
        found = candidate;
        matchType = "code";
      }
    }

    // 2. Exact canonical Arabic full name match (prefer same academic year)
    if (!found) {
      const { canonicalFull: canonical, tokens } = canonicalizeArabicName(row.full_name);
      if (canonical) {
        const yearMatches = (byCanonicalInYear.get(canonical) || []).filter(
          (s) => !usedStudentIds.has(s.id)
        );
        if (yearMatches.length === 1) {
          found = yearMatches[0];
          matchType = "exact_name";
        } else if (yearMatches.length > 1) {
          // Prefer student already in natural course sections
          const nat = yearMatches.find((s) => naturalIdSet.has(s.id));
          found = nat || yearMatches[0];
          matchType = "exact_name";
        } else {
          const allMatches = (byCanonicalAll.get(canonical) || []).filter(
            (s) => !usedStudentIds.has(s.id)
          );
          if (allMatches.length === 1) {
            found = allMatches[0];
            matchType = "exact_name";
          } else if (allMatches.length > 1) {
            const nat = allMatches.find((s) => naturalIdSet.has(s.id));
            found = nat || allMatches[0];
            matchType = "exact_name";
          }
        }

        // 3. Exact space-insensitive canonical match (catches "ا سراء" vs "اسراء", "عبد الرحمن" vs "عبدالرحمن", broken spaces)
        if (!found) {
          const compact = toCompactArabic(canonical);
          if (compact) {
            const cYear = (byCompactInYear.get(compact) || []).filter(
              (s) => !usedStudentIds.has(s.id)
            );
            if (cYear.length > 0) {
              found = cYear.find((s) => naturalIdSet.has(s.id)) || cYear[0];
              matchType = "exact_name";
            } else {
              const cAll = (byCompactAll.get(compact) || []).filter(
                (s) => !usedStudentIds.has(s.id)
              );
              if (cAll.length > 0) {
                found = cAll.find((s) => naturalIdSet.has(s.id)) || cAll[0];
                matchType = "exact_name";
              }
            }
          }
        }

        // 4. Unique 3-token lineage match (prefer same academic year, then fallback to other academic years for makeup students)
        if (!found && tokens.length >= 3) {
          const prefix3 = tokens.slice(0, 3).join(" ");
          const pMatchesYear = (byPrefix3InYear.get(prefix3) || []).filter(
            (s) => !usedStudentIds.has(s.id)
          );
          if (pMatchesYear.length === 1) {
            found = pMatchesYear[0];
            matchType = "lineage_name";
          } else if (pMatchesYear.length === 0) {
            const pMatchesAll = (byPrefix3All.get(prefix3) || []).filter(
              (s) => !usedStudentIds.has(s.id)
            );
            if (pMatchesAll.length === 1) {
              found = pMatchesAll[0];
              matchType = "lineage_name";
            }
          }
        }

        // 5. Smart unique fuzzy match (Levenshtein <= 2 on space-insensitive name for 1-2 char typos)
        if (!found) {
          const compact = toCompactArabic(canonical);
          if (compact.length >= 10) {
            const findBestFuzzy = (pool: { student: StudentRow; compact: string }[]) => {
              let best: StudentRow | null = null;
              let bestDist = 3;
              let tie = false;
              for (const item of pool) {
                if (usedStudentIds.has(item.student.id)) continue;
                const d = boundedLevenshtein(compact, item.compact, 2);
                if (d < bestDist) {
                  bestDist = d;
                  best = item.student;
                  tie = false;
                } else if (d === bestDist && d <= 2) {
                  tie = true;
                }
              }
              return !tie && bestDist <= 2 ? best : null;
            };

            const fuzzyYear = findBestFuzzy(compactListInYear);
            if (fuzzyYear) {
              found = fuzzyYear;
              matchType = "lineage_name";
            } else {
              const fuzzyAll = findBestFuzzy(compactListAll);
              if (fuzzyAll) {
                found = fuzzyAll;
                matchType = "lineage_name";
              }
            }
          }
        }
      }
    }

    if (found) {
      usedStudentIds.add(found.id);
      // طالب من فرقة أخرى أو طالب غير نشط (باقي/متخلف عن فرقته) يُعامل كـ «تخلفات» داخل هذا المقرر فقط
      const isOtherYear =
        (found.is_active === false ||
          !yearVariants.has(normalizeArabicSimple(found.academic_year))) &&
        normalizeArabicSimple(found.academic_year) !== normalizeArabicSimple(ISOLATED_ACADEMIC_YEAR);
      matchedStudents.push({
        student: found,
        sourceRow: row,
        inNatural: naturalIdSet.has(found.id),
        isOtherYear,
        matchType,
      });
    } else {
      toCreate.push(row);
    }
  }

  const matchedIdSet = new Set(matchedStudents.map((m) => m.student.id));
  const toExclude = naturalStudents.filter((st) => !matchedIdSet.has(st.id));
  const matchedInNatural = matchedStudents.filter((m) => m.inNatural);
  const matchedFromOutside = matchedStudents.filter((m) => !m.inNatural);
  const makeupFromOtherYears = matchedStudents.filter((m) => m.isOtherYear);

  return {
    cleanRowsCount: cleanRows.length,
    matchedStudents,
    matchedInNatural,
    matchedFromOutside,
    makeupFromOtherYears,
    toCreate,
    toExclude,
  };
}

export async function POST(request: Request) {
  const guard = await requireStaff(request);
  if (!guard.ok) return guard.response;

  try {
    const body = await request.json();
    const action = String(body.action || "").trim();
    const courseId = String(body.course_id || "").trim();

    if (!courseId) {
      return NextResponse.json(
        { success: false, message: "معرف المقرر مطلوب" },
        { status: 400 }
      );
    }

    const { data: course, error: courseErr } = await supabaseAdmin
      .from("courses")
      .select("*")
      .eq("id", courseId)
      .maybeSingle();

    if (courseErr || !course) {
      return NextResponse.json(
        { success: false, message: "لم يتم العثور على المقرر المطلوب" },
        { status: 404 }
      );
    }

    const canManage =
      guard.ctx.isAdmin ||
      course.teacher_id === guard.ctx.user.id ||
      (Array.isArray(course.shared_with) && course.shared_with.includes(guard.ctx.user.id));

    if (!canManage) {
      return NextResponse.json(
        { success: false, message: "غير مصرح لك بتعديل قائمة طلاب هذا المقرر" },
        { status: 403 }
      );
    }

    // 1. INFO: return current enrolled count breakdown (total, regular, makeup, new) + last sync metadata
    if (action === "info") {
      const allStudents = await fetchAllStudents();
      const breakdown = computeCurrentEnrolledBreakdown(course, allStudents);
      const lastSync = course.custom_week_names?.__roster_sync__ || null;

      return NextResponse.json({
        success: true,
        currentCount: breakdown.currentCount,
        regularCount: breakdown.regularCount,
        makeupCount: breakdown.makeupCount,
        newCount: breakdown.newCount,
        lastSync,
      });
    }

    // 2. RESET: restore previous course roster backup
    if (action === "reset") {
      const customNames = { ...(course.custom_week_names || {}) };
      const syncMeta = customNames.__roster_sync__;
      const backup = syncMeta?.previous_backup;

      const restoredExcluded = Array.isArray(backup?.excluded_students)
        ? backup.excluded_students
        : [];
      const restoredMakeup = Array.isArray(backup?.makeup_students)
        ? backup.makeup_students
        : [];
      const restoredOverrides =
        backup?.student_section_overrides && typeof backup.student_section_overrides === "object"
          ? backup.student_section_overrides
          : {};

      // Clean up any temporary uncoded/isolated students created by that sync
      const createdIds: string[] = Array.isArray(syncMeta?.created_student_ids)
        ? syncMeta.created_student_ids.map(String)
        : [];
      if (createdIds.length > 0) {
        const { data: tempRows } = await supabaseAdmin
          .from("students")
          .select("id, student_code, academic_year")
          .in("id", createdIds);
        const safeToDeleteIds = (tempRows || [])
          .filter(
            (r: any) =>
              r.academic_year === ISOLATED_ACADEMIC_YEAR || isPendingStudentCode(r.student_code)
          )
          .map((r: any) => r.id);
        if (safeToDeleteIds.length > 0) {
          await supabaseAdmin.from("students").delete().in("id", safeToDeleteIds);
        }
      }

      delete customNames.__roster_sync__;

      const { data: updatedCourse, error: updErr } = await supabaseAdmin
        .from("courses")
        .update({
          excluded_students: restoredExcluded,
          makeup_students: restoredMakeup,
          student_section_overrides: restoredOverrides,
          custom_week_names: customNames,
        })
        .eq("id", courseId)
        .select("*")
        .single();

      if (updErr) {
        return NextResponse.json(
          { success: false, message: updErr.message || "تعذر استعادة القائمة الأصلية" },
          { status: 500 }
        );
      }

      const allStudents = await fetchAllStudents();
      const breakdown = computeCurrentEnrolledBreakdown(updatedCourse, allStudents);

      return NextResponse.json({
        success: true,
        course: updatedCourse,
        currentCount: breakdown.currentCount,
        regularCount: breakdown.regularCount,
        makeupCount: breakdown.makeupCount,
        newCount: breakdown.newCount,
        message: "تمت استعادة قائمة طلاب المقرر الأصلية بنجاح",
      });
    }

    const rawRows: IncomingRosterRow[] = Array.isArray(body.rows) ? body.rows : [];
    if (rawRows.length === 0) {
      return NextResponse.json(
        { success: false, message: "لم يتم العثور على أسماء طلاب صالحة في الملف" },
        { status: 400 }
      );
    }
    if (rawRows.length > 3000) {
      return NextResponse.json(
        { success: false, message: "الحد الأقصى لعدد الطلاب في الملف الواحد هو 3000 طالب" },
        { status: 400 }
      );
    }

    const allStudents = await fetchAllStudents();
    const currentBreakdown = computeCurrentEnrolledBreakdown(course, allStudents);
    const matchResult = matchIncomingRows(course, allStudents, rawRows);

    // 3. PREVIEW: show exact breakdown before linking
    if (action === "preview") {
      return NextResponse.json({
        success: true,
        preview: {
          currentCount: currentBreakdown.currentCount,
          excelRowsCount: matchResult.cleanRowsCount,
          matchedInCourseCount: matchResult.matchedInNatural.length,
          matchedFromOutsideCount: matchResult.matchedFromOutside.length,
          makeupFromOtherYearsCount: matchResult.makeupFromOtherYears.length,
          toCreateCount: matchResult.toCreate.length,
          toExcludeCount: matchResult.toExclude.length,
          finalTotalCount: matchResult.matchedStudents.length + matchResult.toCreate.length,
          makeupFromOtherYearsSample: matchResult.makeupFromOtherYears
            .slice(0, 15)
            .map((m) => `${m.student.full_name} (${m.student.academic_year})`),
          toCreateSample: matchResult.toCreate.slice(0, 15).map((r) => r.full_name),
          toExcludeSample: matchResult.toExclude.slice(0, 15).map((s) => s.full_name),
        },
      });
    }

    // 4. APPLY: create isolated course-only students for missing names & update THIS course only
    if (action === "apply") {
      const fileName = String(body.file_name || "ملف إكسيل").slice(0, 160);
      const existingCodes = new Set<string>(
        allStudents.map((s) => String(s.student_code || "").trim()).filter(Boolean)
      );

      // Also check inactive students' codes to guarantee zero unique constraint collision
      const { data: inactiveCodes } = await supabaseAdmin
        .from("students")
        .select("student_code")
        .eq("is_active", false);
      (inactiveCodes || []).forEach((r: any) => {
        if (r.student_code) existingCodes.add(String(r.student_code).trim());
      });

      const courseTag = courseId.replace(/-/g, "").slice(0, 4).toUpperCase();
      let seq = 1;
      // الطلاب الجدد يُضافون بدون كود رسمي (PENDING) حتى يراجعهم الأدمن ويكودهم برقم من 4 أرقام
      const allocatePendingPlaceholder = (): string => {
        const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
        while (true) {
          const candidate = `PENDING-${courseTag}${rand}${String(seq).padStart(2, "0")}`;
          seq++;
          if (!existingCodes.has(candidate)) {
            existingCodes.add(candidate);
            return candidate;
          }
        }
      };

      const defaultSection =
        Array.isArray(course.sections) && course.sections.length > 0
          ? String(course.sections[0]).trim()
          : "عام";

      const createdStudents: StudentRow[] = [];
      if (matchResult.toCreate.length > 0) {
        const rowsToInsert = matchResult.toCreate.map((r) => ({
          full_name: r.full_name.slice(0, 180),
          student_code: allocatePendingPlaceholder(),
          academic_year: ISOLATED_ACADEMIC_YEAR,
          section: r.section || defaultSection,
          is_active: true,
        }));

        // Insert in chunks of 200 for reliability
        for (let i = 0; i < rowsToInsert.length; i += 200) {
          const chunk = rowsToInsert.slice(i, i + 200);
          const { data: inserted, error: insErr } = await supabaseAdmin
            .from("students")
            .insert(chunk)
            .select("id, full_name, student_code, academic_year, section, is_active");
          if (insErr) {
            return NextResponse.json(
              { success: false, message: `تعذر إنشاء سجلات الطلاب الجدد: ${insErr.message}` },
              { status: 500 }
            );
          }
          if (inserted) createdStudents.push(...(inserted as StudentRow[]));
        }
      }

      const nextExcluded = Array.from(new Set(matchResult.toExclude.map((s) => s.id)));
      const nextMakeup = Array.from(
        new Set([
          ...matchResult.matchedFromOutside.map((m) => m.student.id),
          ...createdStudents.map((s) => s.id),
        ])
      );

      const nextOverrides: Record<string, string> = {
        ...(course.student_section_overrides || {}),
      };

      for (const m of matchResult.matchedStudents) {
        if (m.isOtherYear) {
          // طلاب الفرق الأخرى يُضافون تلقائياً في سكشن «تخلفات» بنفس آلية التخلفات في النظام
          nextOverrides[m.student.id] = "تخلفات";
        } else if (m.sourceRow.section) {
          nextOverrides[m.student.id] = m.sourceRow.section;
        }
      }
      createdStudents.forEach((st, idx) => {
        const sec = matchResult.toCreate[idx]?.section || defaultSection;
        if (sec) nextOverrides[st.id] = sec;
      });

      const existingSyncMeta = course.custom_week_names?.__roster_sync__;
      const previousBackup = existingSyncMeta?.previous_backup || {
        excluded_students: Array.isArray(course.excluded_students) ? course.excluded_students : [],
        makeup_students: Array.isArray(course.makeup_students) ? course.makeup_students : [],
        student_section_overrides: course.student_section_overrides || {},
      };

      const nextCustomWeekNames = {
        ...(course.custom_week_names || {}),
        __roster_sync__: {
          synced_at: new Date().toISOString(),
          synced_by: guard.ctx.user.id,
          file_name: fileName,
          matched_count: matchResult.matchedStudents.length,
          created_count: createdStudents.length,
          excluded_count: nextExcluded.length,
          final_count: matchResult.matchedStudents.length + createdStudents.length,
          created_student_ids: createdStudents.map((s) => s.id),
          previous_backup: previousBackup,
        },
      };

      const { data: updatedCourse, error: updateErr } = await supabaseAdmin
        .from("courses")
        .update({
          excluded_students: nextExcluded,
          makeup_students: nextMakeup,
          student_section_overrides: nextOverrides,
          custom_week_names: nextCustomWeekNames,
        })
        .eq("id", courseId)
        .select("*")
        .single();

      if (updateErr) {
        return NextResponse.json(
          { success: false, message: updateErr.message || "تعذر حفظ قائمة طلاب المقرر" },
          { status: 500 }
        );
      }

      // إرسال إشعار فوري للأدمن إذا تم إضافة أسماء طلاب جديدة بدون كود
      if (createdStudents.length > 0) {
        try {
          const { data: adminProfiles } = await supabaseAdmin
            .from("profiles")
            .select("id")
            .eq("role", "مدير");

          const namesList = createdStudents.map((s) => s.full_name);
          const namesPreview = namesList.slice(0, 8).map((n) => `• ${n}`).join("\n");
          const moreNote =
            namesList.length > 8 ? `\n(+${namesList.length - 8} أسماء أخرى)` : "";

          const metaPayload = JSON.stringify({
            course_id: courseId,
            course_name: course.name,
            academic_year: course.academic_year,
            student_ids: createdStudents.map((s) => s.id),
            student_names: namesList,
          });

          const notifMessage =
            `تم رصد ${createdStudents.length} ${createdStudents.length === 1 ? "اسم جديد بدون كود" : "أسماء جديدة بدون كود"} عند تحديث قائمة طلاب مقرر "${course.name}" (الفرقة ${course.academic_year}) وتحتاج إلى مراجعة وتكويد:\n${namesPreview}${moreNote}\n<!--PENDING_CODES_META:${metaPayload}-->`;

          if (adminProfiles && adminProfiles.length > 0) {
            const notifRows = adminProfiles.map((adm: any) => ({
              user_id: adm.id,
              title: "أسماء طلاب جديدة تحتاج إلى تكويد",
              message: notifMessage,
              is_read: false,
            }));
            await supabaseAdmin.from("notifications").insert(notifRows);
          }
        } catch (notifErr) {
          console.error("Failed to send admin pending-code notification:", notifErr);
        }
      }

      return NextResponse.json({
        success: true,
        course: updatedCourse,
        summary: {
          matchedCount: matchResult.matchedStudents.length,
          makeupCount: matchResult.makeupFromOtherYears.length,
          createdCount: createdStudents.length,
          excludedCount: nextExcluded.length,
          finalCount: matchResult.matchedStudents.length + createdStudents.length,
        },
        message: "تم ربط وتحديث قائمة طلاب المقرر بنجاح دون التأثير على باقي النظام",
      });
    }

    return NextResponse.json(
      { success: false, message: "إجراء غير مدعوم" },
      { status: 400 }
    );
  } catch (err: any) {
    console.error("sync-roster error:", err);
    return NextResponse.json(
      { success: false, message: err?.message || "حدث خطأ غير متوقع أثناء تحديث القائمة" },
      { status: 500 }
    );
  }
}
