import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { requireStaff } from '@/lib/auth/serverAuth';

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false } }
);

interface EvalItemInput {
  student_id?: string;
  student_code?: string;
  score: number;
}

export async function POST(request: Request) {
  try {
    const auth = await requireStaff(request);
    if (!auth.ok) return auth.response;

    const body = await request.json();
    const courseId = String(body.course_id || '').trim();
    const rawProjectName = String(body.project_name || '').trim();
    const markAttendance = Boolean(body.mark_attendance);
    const attendanceDate = body.attendance_date ? String(body.attendance_date).trim() : null;

    // Support either single { student_id / student_code, score } or batch { items: [...] }
    const rawItems: EvalItemInput[] = Array.isArray(body.items)
      ? body.items
      : [{ student_id: body.student_id, student_code: body.student_code, score: body.score }];

    if (!courseId || !rawProjectName || rawItems.length === 0) {
      return NextResponse.json(
        { success: false, error: 'بيانات التقييم غير مكتملة (المقرر أو المشروع أو الطلاب)', message: 'بيانات التقييم غير مكتملة' },
        { status: 400 }
      );
    }

    // 1. Verify course exists and staff member is authorized (Admin, Owner, or Shared Instructor)
    const { data: course, error: courseErr } = await supabaseAdmin
      .from('courses')
      .select('id, name, teacher_id, shared_with, custom_week_names')
      .eq('id', courseId)
      .maybeSingle();

    if (courseErr || !course) {
      return NextResponse.json(
        { success: false, error: 'لم يتم العثور على المقرر المطلوب', message: 'لم يتم العثور على المقرر المطلوب' },
        { status: 404 }
      );
    }

    const canEvaluate =
      auth.ctx.isAdmin ||
      course.teacher_id === auth.ctx.user.id ||
      (Array.isArray(course.shared_with) && course.shared_with.includes(auth.ctx.user.id));

    if (!canEvaluate) {
      return NextResponse.json(
        { success: false, error: 'غير مصرح لك برصد درجات في هذا المقرر', message: 'غير مصرح لك برصد درجات في هذا المقرر' },
        { status: 403 }
      );
    }

    // Match canonical project name from course.__projects__ if present (prevents trailing-space drift)
    const courseProjects: any[] = course.custom_week_names?.__projects__ || [];
    const matchedProj = courseProjects.find(
      (p: any) => String(p.name || p.title || '').trim() === rawProjectName
    );
    const canonicalProjectName = matchedProj
      ? String(matchedProj.name || matchedProj.title).trim()
      : rawProjectName;
    const maxScore = matchedProj ? Number(matchedProj.max_score || matchedProj.maxScore || 0) : 0;

    // 2. Validate all scores strictly before writing anything
    for (const item of rawItems) {
      if (item.score === null || item.score === undefined || String(item.score).trim() === '') {
        return NextResponse.json(
          { success: false, error: 'يرجى إدخال درجة رقمية صحيحة لجميع الطلاب قبل الحفظ', message: 'يرجى إدخال درجة رقمية صحيحة لجميع الطلاب قبل الحفظ' },
          { status: 400 }
        );
      }
      const num = Number(item.score);
      if (!Number.isFinite(num) || num < 0) {
        return NextResponse.json(
          { success: false, error: 'الدرجة المدخلة غير صالحة (يجب أن تكون رقماً موجباً أو صفراً)', message: 'الدرجة المدخلة غير صالحة' },
          { status: 400 }
        );
      }
      if (maxScore > 0 && num > maxScore) {
        return NextResponse.json(
          {
            success: false,
            error: `الدرجة (${num}) تتجاوز الدرجة القصوى للمشروع (${maxScore})`,
            message: `الدرجة (${num}) تتجاوز الدرجة القصوى للمشروع (${maxScore})`
          },
          { status: 400 }
        );
      }
    }

    // 3. Resolve student_id <-> student_code for all items
    const inputIds = Array.from(new Set(rawItems.map((i) => i.student_id).filter(Boolean))) as string[];
    const inputCodes = Array.from(
      new Set(rawItems.map((i) => (i.student_code ? String(i.student_code).trim() : '')).filter(Boolean))
    );

    const studentsById = new Map<string, { id: string; student_code: string }>();
    const studentsByCode = new Map<string, { id: string; student_code: string }>();

    if (inputIds.length > 0) {
      const { data: byIds } = await supabaseAdmin
        .from('students')
        .select('id, student_code')
        .in('id', inputIds);
      (byIds || []).forEach((s: any) => {
        studentsById.set(s.id, s);
        if (s.student_code) studentsByCode.set(String(s.student_code).trim(), s);
      });
    }

    const missingCodes = inputCodes.filter((c) => !studentsByCode.has(c));
    if (missingCodes.length > 0) {
      const { data: byCodes } = await supabaseAdmin
        .from('students')
        .select('id, student_code')
        .in('student_code', missingCodes);
      (byCodes || []).forEach((s: any) => {
        studentsById.set(s.id, s);
        if (s.student_code) studentsByCode.set(String(s.student_code).trim(), s);
      });
    }

    const resolvedItems: { student_id: string; student_code: string; score: number }[] = [];
    for (const item of rawItems) {
      const found =
        (item.student_id ? studentsById.get(item.student_id) : undefined) ||
        (item.student_code ? studentsByCode.get(String(item.student_code).trim()) : undefined);
      if (!found) {
        return NextResponse.json(
          { success: false, error: 'لم يتم العثور على بيانات الطالب في قاعدة البيانات', message: 'لم يتم العثور على بيانات الطالب في قاعدة البيانات' },
          { status: 404 }
        );
      }
      resolvedItems.push({
        student_id: found.id,
        student_code: String(found.student_code || '').trim(),
        score: Number(item.score),
      });
    }

    const targetStudentIds = resolvedItems.map((r) => r.student_id);
    const targetStudentCodes = resolvedItems.map((r) => r.student_code).filter(Boolean);
    const nowIso = new Date().toISOString();

    // 4. Fetch existing evaluations for these students in this course to preserve photo_url / ai_status / feedback
    //    and match even if existing row had trailing whitespace in project_name
    const { data: existingEvals, error: fetchEvalErr } = await supabaseAdmin
      .from('evaluations')
      .select('id, student_id, project_name, score, photo_url, ai_status, feedback')
      .eq('course_id', courseId)
      .in('student_id', targetStudentIds);

    if (fetchEvalErr) {
      console.error('Error reading existing evaluations:', fetchEvalErr);
      return NextResponse.json(
        { success: false, error: 'تعذر قراءة سجل التقييمات من السيرفر', message: fetchEvalErr.message },
        { status: 500 }
      );
    }

    const existingByStudent = new Map<string, any>();
    (existingEvals || []).forEach((ev: any) => {
      if (String(ev.project_name || '').trim() === canonicalProjectName) {
        existingByStudent.set(ev.student_id, ev);
      }
    });

    // 5. Upsert/Update evaluations reliably
    const toInsert: any[] = [];
    for (const item of resolvedItems) {
      const ex = existingByStudent.get(item.student_id);
      if (ex) {
        const { error: updErr } = await supabaseAdmin
          .from('evaluations')
          .update({
            score: item.score,
            project_name: canonicalProjectName,
            teacher_id: course.teacher_id || auth.ctx.user.id,
            updated_at: nowIso,
          })
          .eq('id', ex.id);

        if (updErr) {
          console.error('Evaluation update error:', updErr);
          return NextResponse.json(
            { success: false, error: 'تعذر تحديث الدرجة في السيرفر: ' + updErr.message, message: updErr.message },
            { status: 500 }
          );
        }
      } else {
        toInsert.push({
          course_id: courseId,
          student_id: item.student_id,
          project_name: canonicalProjectName,
          score: item.score,
          teacher_id: course.teacher_id || auth.ctx.user.id,
          created_at: nowIso,
          updated_at: nowIso,
        });
      }
    }

    if (toInsert.length > 0) {
      const { error: insErr } = await supabaseAdmin
        .from('evaluations')
        .upsert(toInsert, { onConflict: 'course_id,student_id,project_name' });

      if (insErr) {
        console.error('Evaluation insert/upsert error:', insErr);
        return NextResponse.json(
          { success: false, error: 'تعذر حفظ التقييم في السيرفر: ' + insErr.message, message: insErr.message },
          { status: 500 }
        );
      }
    }

    // 6. Synchronize score & status='evaluated' into student_submissions (if student submitted photos)
    if (targetStudentCodes.length > 0) {
      const { data: existingSubs } = await supabaseAdmin
        .from('student_submissions')
        .select('id, student_code, project_name')
        .eq('course_id', courseId)
        .in('student_code', targetStudentCodes);

      const codeToScore = new Map(resolvedItems.map((r) => [r.student_code, r.score]));
      for (const sub of existingSubs || []) {
        if (String(sub.project_name || '').trim() === canonicalProjectName) {
          const newScore = codeToScore.get(String(sub.student_code || '').trim());
          if (newScore !== undefined) {
            await supabaseAdmin
              .from('student_submissions')
              .update({
                score: newScore,
                status: 'evaluated',
                project_name: canonicalProjectName,
                updated_at: nowIso,
              })
              .eq('id', sub.id);
          }
        }
      }
    }

    // 7. Optional automatic attendance recording during studio evaluation
    if (markAttendance && attendanceDate) {
      const { data: existingAtt } = await supabaseAdmin
        .from('attendance')
        .select('id, student_id, status')
        .eq('course_id', courseId)
        .eq('date', attendanceDate)
        .in('student_id', targetStudentIds);

      const attMap = new Map<string, any>();
      (existingAtt || []).forEach((a: any) => attMap.set(a.student_id, a));

      const attInserts: any[] = [];
      for (const item of resolvedItems) {
        const exAtt = attMap.get(item.student_id);
        if (exAtt) {
          if (exAtt.status !== 'حاضر') {
            await supabaseAdmin
              .from('attendance')
              .update({ status: 'حاضر' })
              .eq('id', exAtt.id);
          }
        } else {
          attInserts.push({
            course_id: courseId,
            student_id: item.student_id,
            date: attendanceDate,
            status: 'حاضر',
            teacher_id: course.teacher_id || auth.ctx.user.id,
          });
        }
      }

      if (attInserts.length > 0) {
        await supabaseAdmin
          .from('attendance')
          .upsert(attInserts, { onConflict: 'course_id,student_id,date' });
      }
    }

    return NextResponse.json({
      success: true,
      count: resolvedItems.length,
      project_name: canonicalProjectName,
      items: resolvedItems,
    });
  } catch (error: any) {
    console.error('Evaluate API unhandled error:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'خطأ داخلي في سيرفر التقييم', message: error?.message || 'خطأ داخلي في سيرفر التقييم' },
      { status: 500 }
    );
  }
}
