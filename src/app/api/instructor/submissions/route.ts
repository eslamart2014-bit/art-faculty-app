import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/core/supabase';
import { localStore } from '@/lib/students/localFallbackStore';
import { sanitizeScannedString, getStudentCodeVariants, buildStudentCodeFilter, getAcademicYearVariants } from '@/lib/students/codeHelper';
import { requireStaff } from '@/lib/auth/serverAuth';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const guard = await requireStaff(request);
  if (!guard.ok) return guard.response;

  const { searchParams } = new URL(request.url);
  const requestedInstructorId = searchParams.get('instructor_id');
  const instructorId = guard.ctx.isAdmin ? requestedInstructorId || guard.ctx.user.id : guard.ctx.user.id;
  const courseId = searchParams.get('course_id');
  const projectName = searchParams.get('project_name');
  const searchQuery = (searchParams.get('q') || '').trim();
  const includeGraduates = searchParams.get('include_graduates') === 'true';

  try {
    // 1. استرجاع قائمة الأساتذة والمعيدين (إذا لم يُحدد معيد أو لطلب القائمة)
    const { data: instructors, error: instErr } = await supabaseAdmin
      .from('profiles')
      .select('id, full_name, role, email, degree')
      .order('full_name', { ascending: true });

    if (instErr) {
      console.error('Error fetching instructors:', instErr);
    }

    // إذا لم يتم تحديد مدرس/معيد، نكتفي بإرجاع قائمة المدرسين لاختيار الحساب
    if (!instructorId) {
      return NextResponse.json({
        instructors: instructors || [],
        courses: [],
        submissions: []
      });
    }

    // 2. التحقق من هوية المعيد واسترجاع مقرراته الخاصة فقط (كل معيد ومقرراته فقط)
    const { data: allCourses, error: cErr } = await supabaseAdmin
      .from('courses')
      .select('*')
      .order('name', { ascending: true });

    if (cErr) {
      console.error('Error fetching courses:', cErr);
      return NextResponse.json({ error: cErr.message }, { status: 500 });
    }

    const currentInstructor = (instructors || []).find((i: any) => i.id === instructorId);
    const isAdmin = guard.ctx.isAdmin;

    // فلترة المقررات الخاصة بهذا المعيد فقط (المالك أو المشارك معه)، بينما المدير تتاح له كافة المقررات
    // مع استبعاد المقررات المحذوفة أو المؤرشفة تماماً
    const myCourses = (allCourses || [])
      .filter((c: any) => {
        // استبعاد أي مقرر تم نقله للأرشيف أو حذفه
        if (c.custom_week_names?.__archived === true) return false;
        if (Array.isArray(c.custom_week_names?.__hidden_for) && c.custom_week_names.__hidden_for.includes(instructorId)) return false;

        if (isAdmin) return true;
        const isOwner = c.teacher_id === instructorId;
        const isShared = Array.isArray(c.shared_with) && c.shared_with.includes(instructorId);
        return isOwner || isShared;
      })
      .map((c: any) => {
        // تصفية المشاريع داخل المقرر لاستبعاد المشاريع المؤرشفة أو المحذوفة
        const activeProjects = (c.custom_week_names?.__projects__ || []).filter(
          (p: any) => !p.is_archived && p.is_active !== false
        );
        return {
          ...c,
          custom_week_names: {
            ...(c.custom_week_names || {}),
            __projects__: activeProjects
          }
        };
      });

    const myCourseIds = myCourses.map((c: any) => c.id);
    const myAcademicYears = Array.from(new Set(myCourses.map((c: any) => c.academic_year).filter(Boolean)));

    // قائمة المفاتيح للمشاريع النشطة وغير المؤرشفة
    const activeProjectMap = new Set<string>();
    myCourses.forEach((c: any) => {
      (c.custom_week_names?.__projects__ || []).forEach((p: any) => {
        const pName = (p.name || p.title || '').trim();
        if (pName) {
          activeProjectMap.add(`${c.id}:::${pName}`);
        }
      });
    });

    // 3. حالة البحث الذكي عن طالب (مقتصرة حصراً على الفرق والمقررات المسندة للمعيد، أو عامة للمدير)
    if (searchQuery) {
      let stQuery = supabaseAdmin
        .from('students')
        .select('id, full_name, student_code, academic_year, section');

      if (!includeGraduates) {
        stQuery = stQuery.eq('is_active', true);
      }

      // حصر البحث في الفرق الدراسية المسندة للمعيد ما لم يكن مديراً
      if (!isAdmin && myAcademicYears.length > 0) {
        const expandedYears = Array.from(new Set((myAcademicYears as string[]).flatMap((y: string) => getAcademicYearVariants(y))));
        stQuery = stQuery.in('academic_year', expandedYears);
      }

      const cleanQ = sanitizeScannedString(searchQuery);
      if (/^\d+$/.test(cleanQ)) {
        const variants = getStudentCodeVariants(cleanQ);
        const filter = buildStudentCodeFilter(variants);
        stQuery = stQuery.or(filter);
      } else {
        stQuery = stQuery.ilike('full_name', `%${cleanQ}%`);
      }

      const { data: foundStudents } = await stQuery.limit(15);
      const studentResults: any[] = [];

      if (foundStudents && foundStudents.length > 0) {
        for (const st of foundStudents) {
          // جلب صورة بطاقة الهوية وحالة الحساب
          let accountInfo: any = null;
          try {
            const { data: acc } = await supabaseAdmin
              .from('student_accounts')
              .select('id_card_url, status, mobile')
              .eq('student_code', st.student_code)
              .maybeSingle();
            accountInfo = acc;
          } catch (e) {}

          if (!accountInfo) {
            accountInfo = localStore.getAccount(st.student_code);
          }

          // جلب أعمال الطالب في مقررات هذا المعيد فقط (بدون art_sig لتوفير 95% من Egress)
          let studentSubs: any[] = [];
          try {
            const { data: subs } = await supabaseAdmin
              .from('student_submissions_lite')
              .select('*')
              .eq('student_code', st.student_code)
              .in('course_id', myCourseIds);
            studentSubs = subs || [];
          } catch (e) {}

          const localSubs = localStore.getSubmissions(st.student_code)
            .filter((s: any) => myCourseIds.includes(s.course_id));

          // دمج التسليمات وتصفيتها حصرياً للمشاريع والمقررات النشطة غير المحذوفة
          const allStudentSubs = [...studentSubs];
          localSubs.forEach(ls => {
            if (!allStudentSubs.some(s => s.course_id === ls.course_id && s.project_name === ls.project_name)) {
              allStudentSubs.push(ls);
            }
          });

          const validStudentSubs = allStudentSubs.filter((s: any) => {
            const pName = (s.project_name || '').trim();
            return activeProjectMap.has(`${s.course_id}:::${pName}`);
          });

          // أيضاً فحص جدول evaluations لمقررات هذا المعيد وتصفيتها للمشاريع النشطة
          let evalRecords: any[] = [];
          try {
            const { data: evals } = await supabaseAdmin
              .from('evaluations')
              .select('*')
              .eq('student_id', st.id)
              .in('course_id', myCourseIds);
            evalRecords = evals || [];
          } catch (e) {}

          const validEvalRecords = (evalRecords || []).filter((e: any) => {
            const pName = (e.project_name || '').trim();
            return activeProjectMap.has(`${e.course_id}:::${pName}`);
          });

          // مزامنة الدرجة المرصودة من جدول evaluations إلى تسليمات الطالب المعروضة
          const evalByCourseProj = new Map<string, any>();
          validEvalRecords.forEach((ev: any) => {
            evalByCourseProj.set(`${ev.course_id}:::${(ev.project_name || '').trim()}`, ev);
          });
          const mergedStudentSubs = validStudentSubs.map((s: any) => {
            const ev = evalByCourseProj.get(`${s.course_id}:::${(s.project_name || '').trim()}`);
            const evHasScore = ev && ev.score !== null && ev.score !== undefined && !isNaN(Number(ev.score));
            const subHasScore = s.score !== null && s.score !== undefined && !isNaN(Number(s.score));
            const resolvedScore = evHasScore
              ? (Number(ev.score) > 0 || !subHasScore ? Number(ev.score) : Number(s.score))
              : (subHasScore ? Number(s.score) : null);
            return {
              ...s,
              score: resolvedScore,
              status: resolvedScore !== null ? 'evaluated' : s.status,
            };
          });

          studentResults.push({
            student: st,
            account: accountInfo,
            submissions: mergedStudentSubs,
            evaluations: validEvalRecords,
          });
        }
      }

      return NextResponse.json({
        instructors: instructors || [],
        courses: myCourses,
        searchResults: studentResults,
      });
    }

    // 4. استرجاع أعمال مشروع محدد داخل مقرر المعيد
    let submissions: any[] = [];

    if (courseId && projectName) {
      const cleanProjectName = projectName.trim();
      const reqKey = `${courseId}:::${cleanProjectName}`;

      // تحقق أمني صارم: هل المقرر يخص هذا المعيد ونشط، وهل المشروع نشط وغير مؤرشف؟
      if (!myCourseIds.includes(courseId) || !activeProjectMap.has(reqKey)) {
        return NextResponse.json({
          instructors: instructors || [],
          courses: myCourses,
          submissions: []
        });
      }

      // جلب الأعمال من student_submissions_lite (بدون art_sig لتوفير 95% من Egress)
      try {
        const { data: subs } = await supabaseAdmin
          .from('student_submissions_lite')
          .select('*')
          .eq('course_id', courseId)
          .eq('project_name', projectName)
          .order('created_at', { ascending: false });
        submissions = subs || [];
      } catch (e) {}

      // جلب من التخزين المحلي كـ Fallback
      const localSubs = localStore.getAllSubmissions()
        .filter((s: any) => s.course_id === courseId && s.project_name === projectName);

      localSubs.forEach(ls => {
        if (!submissions.some(s => s.student_code === ls.student_code)) {
          submissions.push(ls);
        }
      });

      // جلب صور ودرجات الأعمال المسجلة في جدول evaluations لنفس المقرر والمشروع ودمجها مع التسليمات
      try {
        const { data: legacyEvals } = await supabaseAdmin
          .from('evaluations')
          .select('*, students(full_name, student_code, section, academic_year)')
          .eq('course_id', courseId);

        const matchingEvals = (legacyEvals || []).filter(
          (ev: any) => String(ev.project_name || '').trim() === cleanProjectName
        );

        if (matchingEvals.length > 0) {
          const subByCode = new Map<string, number>();
          submissions.forEach((s: any, idx: number) => {
            if (s.student_code) subByCode.set(String(s.student_code).trim(), idx);
          });

          matchingEvals.forEach((ev: any) => {
            const code = ev.students?.student_code ? String(ev.students.student_code).trim() : '';
            if (!code) return;

            const evHasScore = ev.score !== null && ev.score !== undefined && !isNaN(Number(ev.score));
            const existingIdx = subByCode.get(code);

            if (existingIdx !== undefined) {
              const existingSub = submissions[existingIdx];
              const subHasScore = existingSub.score !== null && existingSub.score !== undefined && !isNaN(Number(existingSub.score));
              const mergedScore = evHasScore
                ? (Number(ev.score) > 0 || !subHasScore ? Number(ev.score) : Number(existingSub.score))
                : (subHasScore ? Number(existingSub.score) : null);

              submissions[existingIdx] = {
                ...existingSub,
                score: mergedScore,
                status: mergedScore !== null ? 'graded' : existingSub.status,
                images:
                  Array.isArray(existingSub.images) && existingSub.images.length > 0
                    ? existingSub.images
                    : ev.photo_url
                    ? [{ url: ev.photo_url, dhash: ev.ai_status || '' }]
                    : [],
              };
            } else if (ev.photo_url || evHasScore) {
              // إظهار الأعمال المرفوعة سابقاً (أو المرصود لها صورة في جدول التقييمات)
              if (ev.photo_url) {
                submissions.push({
                  id: ev.id,
                  student_code: code,
                  student_name: ev.students?.full_name || 'طالب',
                  section: ev.students?.section || '1',
                  academic_year: ev.students?.academic_year || '',
                  course_id: courseId,
                  project_name: cleanProjectName,
                  images: ev.photo_url ? [{ url: ev.photo_url, dhash: ev.ai_status || '' }] : [],
                  status: evHasScore ? 'graded' : 'pending_evaluation',
                  score: evHasScore ? Number(ev.score) : null,
                  created_at: ev.created_at,
                });
              }
            }
          });
        }
      } catch (e) {}
    }

    // عزل صور وأعمال الخريجين واستبعادهم من العرض ما لم يتم طلبهم صراحة
    if (!includeGraduates && submissions.length > 0) {
      const studentCodes = Array.from(new Set(submissions.map(s => s.student_code)));
      const { data: activeStudents } = await supabaseAdmin
        .from('students')
        .select('student_code')
        .in('student_code', studentCodes)
        .eq('is_active', true);
      const activeCodeSet = new Set((activeStudents || []).map((s: any) => s.student_code));
      submissions = submissions.filter(s => activeCodeSet.has(s.student_code));
    }

    return NextResponse.json({
      instructors: instructors || [],
      courses: myCourses,
      submissions,
    });
  } catch (err: any) {
    console.error('Instructor API error:', err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
