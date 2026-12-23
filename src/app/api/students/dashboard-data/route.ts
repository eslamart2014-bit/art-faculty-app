import { isAndroidAppRequest } from '@/lib/auth/deviceFingerprint';
import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/core/supabase';
import { formatLocalDateKey, resolveOfficialTermBounds } from '@/lib/core/termHelper';
import { formatStudentCode, getStudentCodeVariants } from '@/lib/students/codeHelper';
import { localStore } from '@/lib/students/localFallbackStore';
import { lockerStore } from '@/lib/lockers/lockerStore';
import { formatInstructorTitle } from '@/lib/courses/academicHelper';
import { getStudentSession, requireCoordinator, noStoreJson } from '@/lib/auth/serverAuth';

export const dynamic = 'force-dynamic';

function normalizeArabic(str: string = ''): string {
  return str
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const code = (searchParams.get('code') || '').trim();
  const isImpersonate = searchParams.get('impersonate') === 'true';

  if (!code || !/^[A-Za-z0-9\-_]{1,20}$/.test(code)) {
    return noStoreJson({ error: 'كود الطالب غير صالح' }, { status: 400 });
  }

  if (isImpersonate) {
    const guard = await requireCoordinator(request);
    if (!guard.ok) return guard.response;
  } else if (!getStudentSession(request)) {
    return noStoreJson({ error: 'يجب تسجيل الدخول بالرقم السري أولاً' }, { status: 401 });
  }

  const cleanCode = formatStudentCode(code);

  try {
    // 1. جلب بيانات الطالب
    const { data: student, error: stErr } = await supabaseAdmin
      .from('students')
      .select('id, full_name, student_code, academic_year, section, telegram_id, is_active, telegram_browser_id')
      .or(`student_code.eq.${code},student_code.eq.${cleanCode}`)
      .maybeSingle();

    if (stErr || !student) {
      return noStoreJson({ error: 'Student not found' }, { status: 404 });
    }

    if (!isImpersonate) {
      const session = getStudentSession(request)!;
      const sessionVariants = getStudentCodeVariants(session.code);
      const studentVariants = getStudentCodeVariants(student.student_code);
      const ownsRecord =
        session.code === student.student_code ||
        sessionVariants.includes(student.student_code) ||
        studentVariants.includes(session.code);
      if (!ownsRecord) {
        return noStoreJson({ error: 'غير مصرح بالوصول لبيانات طالب آخر' }, { status: 403 });
      }
    }

    // التحقق الأمني: جلب بيانات الحساب المعتمد
    let accountData: any = null;
    try {
      const { data: acc } = await supabaseAdmin
        .from('student_accounts')
        .select('student_code, status, is_pin_used, activated_by, mobile, bound_device_id, bound_device_platform')
        .or(`student_code.eq.${code},student_code.eq.${cleanCode}`)
        .maybeSingle();
      accountData = acc;
    } catch (e) {}

    if (!accountData && student.telegram_browser_id) {
      try {
        accountData = JSON.parse(student.telegram_browser_id);
      } catch (e) {}
    }

    if (!accountData) {
      accountData = localStore.getAccount(cleanCode) || localStore.getAccount(code);
    }

    // التحقق من تعليق الحساب (سواء في جدول الطلاب أو جدول الحسابات)
    if (student.is_active === false || accountData?.status === 'suspended') {
      return noStoreJson(
        {
          error: '⛔ تم تعليق هذا الحساب مؤقتاً من قِبل إدارة الكلية. يرجى مراجعة المشرف.',
          suspended: true,
        },
        { status: 403 }
      );
    }

    // تسجيل آخر نشاط للطالب في البوت تلقائياً (دون تأخير الاستجابة)
    if (!isImpersonate) {
      supabaseAdmin
        .from('portal_audit_logs')
        .insert({
          student_code: student.student_code,
          action: 'bot_portal_open',
          details: { source: 'telegram_bot', telegram_id: student.telegram_id || null },
        })
        .then(() => {})
        .catch(() => {});
    }

    let studentAvatar: string | null = null;
    if (student.telegram_browser_id) {
      try {
        const parsed = JSON.parse(student.telegram_browser_id);
        studentAvatar = parsed.avatar_url || null;
      } catch (e) {}
    }

    // كائن طالب آمن ومجرد من أي بيانات حساسة (جميع طلاب البوت غير المعلقين نشطون تلقائياً)
    const safeStudent = {
      id: student.id,
      full_name: student.full_name,
      student_code: student.student_code,
      academic_year: student.academic_year,
      section: student.section,
      status: 'active',
      avatar_url: studentAvatar,
    };

    // 2. جلب الحضور، التقييمات، التسليمات، والمقررات بالتوازي الفوري (Promise.all) لتسريع الاستجابة
    const [
      { data: attendanceRecords },
      { data: teacherEvals },
      { data: subData },
      { data: allCoursesData },
      { data: sysSettings }
    ] = await Promise.all([
      supabaseAdmin
        .from('attendance')
        .select('id, course_id, date, status')
        .eq('student_id', student.id)
        .order('date', { ascending: false }),
      supabaseAdmin
        .from('evaluations')
        .select('id, course_id, project_name, score, photo_url, created_at')
        .eq('student_id', student.id),
      supabaseAdmin
        .from('student_submissions_lite')
        .select('*')
        .or(`student_code.eq.${student.student_code},student_code.eq.${cleanCode}`),
      supabaseAdmin
        .from('courses')
        .select('id, name, created_at, academic_year, sections, course_type, custom_week_names, teacher_id, shared_with, excluded_students, makeup_students, student_section_overrides'),
      supabaseAdmin
        .from('system_settings')
        .select('term1_start, term2_start, term1_end, term2_end, telegram_config')
        .eq('id', 1)
        .maybeSingle()
    ]);

    const defaultTermBounds = resolveOfficialTermBounds(sysSettings, null);
    let currentWeekNumber = defaultTermBounds.officialElapsedWeeks;

    // معالجة أعمال ومشاريع الطالب المرفوعة عبر البوابة
    let studentSubmissions: any[] = [];
    if (subData) studentSubmissions = [...subData];

    // دمج التسليمات المحلية إن وجدت
    try {
      const localSubs = localStore.getSubmissions(student.student_code);
      if (localSubs && localSubs.length > 0) {
        localSubs.forEach((ls: any) => {
          if (!studentSubmissions.some((s) => s.id === ls.id)) {
            studentSubmissions.push(ls);
          }
        });
      }
    } catch (e) {}

    // دمج أعمال الطالب المقيدة في evaluations بصور (photo_url) مع submissions ليراها الطالب فورياً في البوابة
    if (teacherEvals && teacherEvals.length > 0) {
      teacherEvals.forEach((ev: any) => {
        if (ev.photo_url) {
          const exists = studentSubmissions.some(
            (s: any) => s.course_id === ev.course_id && (s.project_name || '').trim() === (ev.project_name || '').trim()
          );
          if (!exists) {
            const hasGradedScore = ev.score !== null && ev.score !== undefined;
            studentSubmissions.push({
              id: ev.id,
              student_code: student.student_code,
              student_name: student.full_name,
              course_id: ev.course_id,
              project_name: ev.project_name,
              images: [{ url: ev.photo_url }],
              status: hasGradedScore ? 'evaluated' : 'pending_evaluation',
              score: ev.score,
              created_at: ev.created_at || new Date().toISOString(),
            });
          }
        }
      });
    }

    // استبعاد أي مقرر مؤرشف نهائياً
    const allCourses = (allCoursesData || []).filter((c: any) => {
      if (c.custom_week_names?.__archived === true) return false;
      const hiddenFor = c.custom_week_names?.__hidden_for || [];
      const activeTeachers = [c.teacher_id, ...(c.shared_with || [])].filter(id => !hiddenFor.includes(id));
      if (activeTeachers.length === 0) return false;
      return true;
    });
    const activeCourseIds = new Set(allCourses.map((c: any) => c.id));

    // تصفية سجلات الحضور والتقييمات والتسليمات لتقتصر فقط على المقررات النشطة
    const safeAttendanceRecords = (attendanceRecords || []).filter((r: any) => activeCourseIds.has(r.course_id));
    const safeTeacherEvals = (teacherEvals || []).filter((e: any) => activeCourseIds.has(e.course_id));
    const safeStudentSubmissions = studentSubmissions.filter((s: any) => activeCourseIds.has(s.course_id));

    // جلب ملفات الأساتذة والمعيدين للحصول على درجاتهم الأكاديمية الدقيقة (يشمل المدرسين والمشاركين)
    const teacherIds = Array.from(new Set(
      allCourses.flatMap((c: any) => [c.teacher_id, ...(c.shared_with || [])]).filter(Boolean)
    ));
    let teacherProfilesMap: Record<string, any> = {};
    if (teacherIds.length > 0) {
      const { data: tProfiles } = await supabaseAdmin
        .from('profiles')
        .select('id, full_name, role, degree')
        .in('id', teacherIds);
      (tProfiles || []).forEach((tp: any) => {
        teacherProfilesMap[tp.id] = tp;
      });
    }

    const buildCourseInstructorInfo = (c: any) => {
      const prof = teacherProfilesMap[c.teacher_id];
      const sharedProfs = (c.shared_with || [])
        .map((id: string) => teacherProfilesMap[id])
        .filter(Boolean);

      const instructorName = prof?.full_name || 'عضو هيئة التدريس';
      const instructorDegree = prof?.degree || 'عضو هيئة تدريس';
      const primaryTitle = formatInstructorTitle(prof);

      let instructorTitle = primaryTitle;
      if (sharedProfs.length > 0) {
        const sharedTitles = sharedProfs.map((sp: any) => formatInstructorTitle(sp)).join(' ، ');
        instructorTitle = `${primaryTitle} (بمشاركة: ${sharedTitles})`;
      }

      return { instructorName, instructorDegree, instructorTitle };
    };

    const normStudentYear = normalizeArabic(student.academic_year || '');
    const normStudentSec = normalizeArabic(student.section || '');

    const matchedCourses = allCourses.filter((c: any) => {
      // 1. استبعاد المقرر المؤرشف تماماً
      if (c.custom_week_names?.__archived === true) return false;

      // 2. استبعاد الطالب إذا تم استبعاده صراحة من المقرر
      if (Array.isArray(c.excluded_students) && c.excluded_students.includes(student.id)) {
        return false;
      }

      // 3. فحص ما إذا كان الطالب مسجلاً كطالب تخلفات / مستمع في هذا المقرر
      const isMakeupStudent = Array.isArray(c.makeup_students) && (
        c.makeup_students.includes(student.id) || 
        c.makeup_students.includes(student.student_code)
      );

      // إذا كان مسجلاً كتخلفات صراحة، يُعرض له المقرر فوراً حتى لو اختلف عن فرقته الأصلية
      if (isMakeupStudent) {
        return true;
      }

      // 4. مطابقة الفرقة الدراسية الأصلية
      const normCourseYear = normalizeArabic(c.academic_year || '');
      const yearMatch =
        normCourseYear === normStudentYear ||
        normCourseYear.includes(normStudentYear) ||
        normStudentYear.includes(normCourseYear);
      if (!yearMatch) return false;

      // 5. مطابقة السكشن بدقة تامة (تجنب التداخل بين الأرقام الجزئية مثل 2 و 12)
      if (c.sections && Array.isArray(c.sections) && c.sections.length > 0) {
        // فحص وجود استثناء سكشن لهذا الطالب في هذا المقرر
        const overrideSec = c.student_section_overrides?.[student.id];
        const effectiveSec = overrideSec ? String(overrideSec).trim() : String(student.section || '').trim();
        const normEffectiveSec = normalizeArabic(effectiveSec);

        const secMatch = c.sections.some((sec: string) => {
          const s = String(sec).trim();
          const normS = normalizeArabic(s);
          return normS === 'عام' || normS === 'الكل' || normS === 'جميع السكاشن' || normS === normEffectiveSec;
        });

        if (!secMatch) return false;
      }

      return true;
    });

    // جلب جميع تواريخ الحضور للمقررات المطابقة للطالب مع دعم Pagination لتفادي سقف 1000 صف
    const courseDatesMap = new Map<string, Set<string>>();
    const matchedCourseIds = matchedCourses.map((c: any) => c.id);
    if (matchedCourseIds.length > 0) {
      let fromIdx = 0;
      const pageSize = 1000;
      while (true) {
        const { data: attPage, error: attPageErr } = await supabaseAdmin
          .from('attendance')
          .select('course_id, date')
          .in('course_id', matchedCourseIds)
          .order('id', { ascending: true })
          .range(fromIdx, fromIdx + pageSize - 1);
        if (attPageErr || !attPage || attPage.length === 0) break;
        attPage.forEach((r: any) => {
          if (!courseDatesMap.has(r.course_id)) courseDatesMap.set(r.course_id, new Set());
          courseDatesMap.get(r.course_id)!.add(r.date);
        });
        if (attPage.length < pageSize) break;
        fromIdx += pageSize;
      }
    }

    // 6. تجميع الحضور لكل مقرر مع تنسيق التواريخ التفصيلية وبيانات أستاذ المقرر (مقيدة بتاريخ نهاية الترم الرسمي)
    const attendanceByCourse = matchedCourses.map((course: any) => {
      const courseBounds = resolveOfficialTermBounds(sysSettings, course.created_at, undefined, course.teacher_id);
      const lastWeekEnd = new Date(courseBounds.effectiveLastWeekSaturday);
      lastWeekEnd.setDate(lastWeekEnd.getDate() + 6);
      const maxOfficialDateStr = courseBounds.termEnd ? formatLocalDateKey(lastWeekEnd) : null;
      const minOfficialDateStr = courseBounds.termStartStr;

      const isWithinOfficialTerm = (dStr?: string) => {
        if (!dStr) return false;
        const clean = String(dStr).slice(0, 10);
        if (clean < minOfficialDateStr) return false;
        if (maxOfficialDateStr && clean > maxOfficialDateStr) return false;
        return true;
      };

      const records = safeAttendanceRecords.filter(
        (r: any) => r.course_id === course.id && isWithinOfficialTerm(r.date)
      );
      const attended = records.filter((r: any) => r.status === 'حاضر').length;
      const excused = records.filter((r: any) => r.status === 'إذن' || r.status === 'عذر' || r.status === 'غياب بعذر').length;
      
      const total = courseBounds.officialElapsedWeeks;
      let absent = total - attended - excused;
      if (absent < 0) absent = 0;
      
      const rate = total > 0 ? Math.round((attended / total) * 100) : 100;
      
      const warningLimit = Number(
        course.warning_limit ||
        course.custom_week_names?.__absence_limit__ ||
        course.custom_week_names?.warning_limit ||
        3
      );
      const hasWarning = total > 0 && absent >= warningLimit;

      const sortedRecords = [...records].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
      const allDates = Array.from(courseDatesMap.get(course.id) || []).filter((d) => isWithinOfficialTerm(d));
      const presentDates = new Set(records.map((r: any) => r.date));
      const absentDates = allDates.filter(d => !presentDates.has(d)).sort((a, b) => new Date(b).getTime() - new Date(a).getTime());

      const { instructorName, instructorDegree, instructorTitle } = buildCourseInstructorInfo(course);

      return {
        courseId: course.id,
        courseName: course.name,
        courseType: course.course_type,
        instructorName,
        instructorDegree,
        instructorTitle,
        totalLectures: total,
        attended,
        absent,
        excused,
        rate,
        warningLimit,
        hasWarning,
        absentDates,
        records: sortedRecords.map((r: any) => {
          let dateStr = r.date;
          try {
            const dateObj = r.date.includes('T') ? new Date(r.date) : new Date(r.date + 'T12:00:00');
            dateStr = dateObj.toLocaleDateString('ar-EG', {
              weekday: 'long',
              year: 'numeric',
              month: 'short',
              day: 'numeric'
            });
          } catch(e) {}
          return {
            date: r.date,
            formattedDate: dateStr,
            status: r.status
          };
        }),
      };
    });

    const globalShowScores = sysSettings?.telegram_config?.show_project_scores_to_students !== false;

    // 7. دمج المقررات بالمشاريع المعتمدة والمعيدين والمدرسين
    const projectsByCourse = matchedCourses.map((course: any) => {
      const evals = safeTeacherEvals.filter((e: any) => e.course_id === course.id);
      const subs = safeStudentSubmissions.filter((s: any) => s.course_id === course.id);

      const { instructorName, instructorDegree, instructorTitle } = buildCourseInstructorInfo(course);

      // استخراج المشاريع المعتمدة التي حددها الأستاذ في custom_week_names.__projects__
      // تشمل المشاريع المفعّل لها رفع الصور وكذلك التقييمات الحضورية المباشرة (غير المؤرشفة)
      const rawAssigned = course.custom_week_names?.__projects__ || [];
      const assignedProjects = rawAssigned
        .filter((p: any) => !p.is_archived)
        .map((proj: any) => {
          const pTitle = (proj.title || proj.name || 'مشروع فني').trim();
          const pScore = proj.max_score || proj.maxScore || 10;
          const portalEnabled = proj.portal_enabled !== false && proj.is_active !== false;
          const showScore = globalShowScores && proj.show_score !== false;
          const cameraMode = proj.camera_mode || '2d';
          const requiredPhotos = proj.required_photos || (cameraMode === '3d' ? 2 : 1);
          const submissionDeadline = proj.submission_deadline || proj.end_date || null;
          const multiStageEnabled = !!proj.multi_stage_enabled;
          const stage1Enabled = proj.stage1_enabled !== false;
          const stage1Title = proj.stage1_title || 'مرحلة التجهيز والتحضير';
          const stage1Deadline = proj.stage1_deadline || null;
          const stage2Enabled = proj.stage2_enabled !== false;
          const stage2Title = proj.stage2_title || 'العمل النهائي المكتمل';
          const stage2Deadline = proj.stage2_deadline || null;

          const sub = subs.find((s: any) => (s.project_name || '').trim() === pTitle);
          const ev = evals.find((e: any) => (e.project_name || '').trim() === pTitle);

          // التحقق الصارم من وجود صورة حقيقية صالحة (وليست فارغة أو محذوفة من السحابة)
          const subImgList = Array.isArray(sub?.images) ? sub.images : [];
          const hasSubImages = subImgList.some((img: any) => {
            const u = typeof img === 'string' ? img : img?.url;
            return !!u && !u.includes('undefined') && !u.includes('null') && !u.startsWith('/api/media/undefined');
          });
          const hasPhotoUrl = !!ev?.photo_url && !ev.photo_url.includes('undefined') && !ev.photo_url.includes('null');
          const hasValidImage = hasSubImages || hasPhotoUrl;

          const hasStage1Image = hasValidImage && (
            subImgList.some((img: any) => typeof img === 'string' || img?.stage === 'stage1' || !img?.stage) ||
            (hasPhotoUrl && subImgList.length === 0)
          );
          const hasStage2Image = hasValidImage && subImgList.some((img: any) => typeof img === 'object' && img?.stage === 'stage2');

          // قراءة الدرجة المرصودة من جدول التقييمات أو جدول التسليمات وإظهارها للطالب فور رصدها
          const evHasScore = !!(ev && ev.score !== null && ev.score !== undefined && !isNaN(Number(ev.score)));
          const subHasScore = !!(sub && sub.score !== null && sub.score !== undefined && !isNaN(Number(sub.score)));
          const rawNumericScore = evHasScore
            ? (Number(ev.score) > 0 || !subHasScore ? Number(ev.score) : Number(sub.score))
            : (subHasScore ? Number(sub.score) : null);

          const hasRecordedGrade = rawNumericScore !== null;
          const isScoreLockedByUpload = false;
          const isGraded = hasRecordedGrade;
          const visibleScore = isGraded && showScore ? rawNumericScore : null;

          const isSubmitted = hasValidImage && (
            sub?.status === 'submitted' ||
            sub?.status === 'pending_evaluation' ||
            sub?.status === 'evaluated' ||
            sub?.status === 'graded' ||
            hasSubImages ||
            hasPhotoUrl
          );
          const isFullySubmitted = !portalEnabled
            ? (isSubmitted || isGraded)
            : (multiStageEnabled
                ? ((stage1Enabled ? hasStage1Image : true) && (stage2Enabled ? hasStage2Image : true) && ((stage1Enabled || stage2Enabled) ? true : hasValidImage))
                : isSubmitted);

          const safeEval = isGraded ? {
            ...(ev || { id: sub?.id || pTitle, course_id: course.id, project_name: pTitle }),
            score: visibleScore
          } : null;

          // تجهيز صور التسليم الموحدة
          let submissionObj = null;
          if (hasValidImage) {
            submissionObj = sub
              ? { ...sub, score: visibleScore }
              : (ev?.photo_url ? { id: ev.id, images: [{ url: ev.photo_url }], project_name: pTitle, status: isGraded ? 'evaluated' : 'submitted', score: visibleScore } : null);
          }

          return {
            id: proj.id || pTitle,
            title: pTitle,
            maxScore: pScore,
            portalEnabled,
            showScore,
            cameraMode,
            requiredPhotos,
            submissionDeadline,
            multiStageEnabled,
            stage1Enabled,
            stage1Title,
            stage1Deadline,
            stage2Enabled,
            stage2Title,
            stage2Deadline,
            hasStage1Image,
            hasStage2Image,
            isSubmitted,
            isFullySubmitted,
            isScoreLockedByUpload,
            submission: submissionObj,
            evaluation: safeEval,
            score: visibleScore,
            isGraded,
            status: isGraded ? 'evaluated' : (isSubmitted ? 'submitted' : 'pending'),
          };
        });

      return {
        courseId: course.id,
        courseName: course.name,
        instructorName,
        instructorDegree,
        instructorTitle,
        evaluations: evals,
        submissions: subs,
        assignedProjects,
      };
    });

    // 8. جلب الشكاوى الخاصة بالطالب مع دمج ردود الإدارة
    const { data: complaints } = await supabaseAdmin
      .from('student_complaints')
      .select('*')
      .eq('student_code', student.student_code)
      .order('created_at', { ascending: false });

    // جلب الردود المسجلة من إعدادات النظام
    let complaintRepliesMap: Record<string, any> = {};
    try {
      const { data: settingsData } = await supabaseAdmin
        .from('system_settings')
        .select('telegram_config')
        .eq('id', 1)
        .maybeSingle();
      if (settingsData?.telegram_config?.complaint_replies) {
        complaintRepliesMap = settingsData.telegram_config.complaint_replies;
      }
    } catch (e) {}

    const enrichedComplaints = (complaints || []).map((c: any) => {
      const rep = complaintRepliesMap[c.id];
      const hasReply = !!(c.admin_reply || rep?.reply);
      return {
        ...c,
        admin_reply: c.admin_reply || rep?.reply || null,
        replied_at: c.replied_at || rep?.replied_at || null,
        replied_by: c.replied_by || rep?.replied_by || null,
        status: hasReply ? 'تم الرد' : (c.status || 'جديدة')
      };
    });

    // 9. جلب بيانات دولاب الطالب الذكي إن وجد
    let studentLocker = null;
    try {
      await lockerStore.ensureLoaded();
      const rawLocker: any = lockerStore.getStudentLockerStatus({
        code: student.student_code,
        name: student.full_name
      });
      studentLocker = {
        status: rawLocker?.status || 'none',
        booking: rawLocker?.booking
          ? {
              id: rawLocker.booking.id,
              status: rawLocker.booking.status,
              locker_code: rawLocker.booking.locker_code,
              created_at: rawLocker.booking.created_at,
            }
          : null,
        waitlist: rawLocker?.waitlist
          ? { id: rawLocker.waitlist.id, status: rawLocker.waitlist.status, created_at: rawLocker.waitlist.created_at }
          : null,
        locker: rawLocker?.locker
          ? { locker_code: rawLocker.locker.locker_code, letter: rawLocker.locker.letter, number: rawLocker.locker.number }
          : null,
      };
    } catch (e) {
      console.warn('Locker status error in dashboard:', e);
    }

    return noStoreJson({
      student: safeStudent,
      attendance: attendanceByCourse,
      projects: projectsByCourse,
      complaints: enrichedComplaints,
      warnings: attendanceByCourse.filter((c: any) => c.hasWarning),
      locker: studentLocker,
      hide_warnings_tab: !!(sysSettings as any)?.telegram_config?.hide_warnings_tab,
    });
  } catch (err: any) {
    console.error('Dashboard data error:', err);
    return noStoreJson({ error: 'تعذر تحميل بيانات الطالب' }, { status: 500 });
  }
}
