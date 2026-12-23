import { supabase } from "@/lib/core/supabase";

export interface SystemTermsConfig {
  term1_start?: string | null;
  term1_end?: string | null;
  term2_start?: string | null;
  term2_end?: string | null;
}

export interface OfficialTermBounds {
  activeTerm: 1 | 2 | null;
  termStart: Date;
  termEnd: Date | null;
  termStartWeekSaturday: Date;
  effectiveLastWeekSaturday: Date;
  termStartStr: string;
  termEndStr: string | null;
  effectiveEndStr: string;
  isBeforeTermStart: boolean;
  isAfterTermEnd: boolean;
  officialElapsedWeeks: number;
}

export const ARABIC_WEEK_ORDINALS = [
  "الأول", "الثاني", "الثالث", "الرابع", "الخامس", "السادس", "السابع", "الثامن",
  "التاسع", "العاشر", "الحادي عشر", "الثاني عشر", "الثالث عشر", "الرابع عشر",
  "الخامس عشر", "السادس عشر", "السابع عشر", "الثامن عشر", "التاسع عشر", "العشرون",
  "الحادي والعشرون", "الثاني والعشرون", "الثالث والعشرون", "الرابع والعشرون",
  "الخامس والعشرون", "السادس والعشرون", "السابع والعشرون", "الثامن والعشرون",
  "التاسع والعشرون", "الثلاثون"
];

export async function getSystemTerms(): Promise<SystemTermsConfig | null> {
  const { data } = await supabase
    .from("system_settings")
    .select("term1_start, term2_start, term1_end, term2_end")
    .eq("id", 1)
    .maybeSingle();
  return data;
}

export function parseLocalDateOnly(dStr?: string | null): Date | null {
  if (!dStr) return null;
  const clean = String(dStr).slice(0, 10);
  const parts = clean.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => isNaN(n))) return null;
  return new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0);
}

export function formatLocalDateKey(dt: Date): string {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function getSaturdayOfWeek(dt: Date): Date {
  const d = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate(), 0, 0, 0, 0);
  const daysToSubtract = (d.getDay() + 1) % 7; // Saturday => 0, Sunday => 1, ..., Friday => 6
  d.setDate(d.getDate() - daysToSubtract);
  d.setHours(0, 0, 0, 0);
  return d;
}

// استثناءات خاصة بنهاية الترم الأول لعضو هيئة تدريس محدد دون التأثير على باقي النظام
const TEACHER_TERM1_END_OVERRIDES: Record<string, string> = {
  "79047933-b7bd-4f4d-991e-adb5a11df912": "2026-12-18", // د. إسراء إبراهيم علي
};

/**
 * Computes official term start/end boundaries and caps automatic week generation
 * strictly at term1_end (or term2_end) so no phantom weeks/sections are generated
 * after the semester ends.
 */
export function resolveOfficialTermBounds(
  systemTerms?: SystemTermsConfig | null,
  courseCreatedAtInput?: string | Date | null,
  nowInput?: Date,
  courseTeacherId?: string | null
): OfficialTermBounds {
  const effectiveSystemTerms: SystemTermsConfig | null | undefined = (() => {
    if (!systemTerms || !courseTeacherId) return systemTerms;
    const overrideEnd = TEACHER_TERM1_END_OVERRIDES[String(courseTeacherId).trim()];
    if (!overrideEnd) return systemTerms;
    const currentEnd = systemTerms.term1_end ? String(systemTerms.term1_end).slice(0, 10) : "";
    if (!currentEnd || currentEnd < overrideEnd) {
      return { ...systemTerms, term1_end: overrideEnd };
    }
    return systemTerms;
  })();

  const now = nowInput ? new Date(nowInput) : new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const currentWeekSaturday = getSaturdayOfWeek(today);

  const courseCreatedRaw = courseCreatedAtInput ? new Date(courseCreatedAtInput) : null;
  const courseCreated =
    courseCreatedRaw && !isNaN(courseCreatedRaw.getTime())
      ? new Date(courseCreatedRaw.getFullYear(), courseCreatedRaw.getMonth(), courseCreatedRaw.getDate(), 0, 0, 0, 0)
      : null;

  const t1s = parseLocalDateOnly(effectiveSystemTerms?.term1_start);
  const t1e = parseLocalDateOnly(effectiveSystemTerms?.term1_end);
  const t2s = parseLocalDateOnly(effectiveSystemTerms?.term2_start);
  const t2e = parseLocalDateOnly(effectiveSystemTerms?.term2_end);

  let activeTerm: 1 | 2 | null = null;
  let termStart: Date;
  let termEnd: Date | null = null;

  const useTerm2 = Boolean(
    t2s &&
      ((courseCreated && courseCreated >= t2s) ||
        (today >= t2s && (!courseCreated || !t1e || courseCreated > t1e)))
  );

  if (useTerm2 && t2s) {
    activeTerm = 2;
    termStart = t2s;
    termEnd = t2e;
  } else if (t1s) {
    activeTerm = 1;
    termStart = t1s;
    termEnd = t1e;
  } else {
    termStart = courseCreated || today;
    termEnd = null;
  }

  const isBeforeTermStart = today < termStart;
  const isAfterTermEnd = Boolean(termEnd && today > termEnd);

  const effectiveToday = isAfterTermEnd && termEnd ? termEnd : today;
  const termStartWeekSaturday = getSaturdayOfWeek(termStart);

  let effectiveLastWeekSaturday = currentWeekSaturday;
  if (termEnd) {
    const termEndWeekSaturday = getSaturdayOfWeek(termEnd);
    if (effectiveLastWeekSaturday > termEndWeekSaturday) {
      effectiveLastWeekSaturday = termEndWeekSaturday;
    }
  }
  if (effectiveLastWeekSaturday < termStartWeekSaturday) {
    effectiveLastWeekSaturday = new Date(termStartWeekSaturday);
  }

  let officialElapsedWeeks = 0;
  if (!isBeforeTermStart) {
    const diffMs = effectiveToday.getTime() - termStartWeekSaturday.getTime();
    const diffDays = Math.max(0, Math.floor(diffMs / (1000 * 60 * 60 * 24)));
    officialElapsedWeeks = Math.floor(diffDays / 7) + 1;
  }

  return {
    activeTerm,
    termStart,
    termEnd,
    termStartWeekSaturday,
    effectiveLastWeekSaturday,
    termStartStr: formatLocalDateKey(termStartWeekSaturday),
    termEndStr: termEnd ? formatLocalDateKey(termEnd) : null,
    effectiveEndStr: formatLocalDateKey(
      isAfterTermEnd && termEnd ? termEnd : today
    ),
    isBeforeTermStart,
    isAfterTermEnd,
    officialElapsedWeeks,
  };
}

export async function getTermAndWeekInfo(targetDateInput?: string | Date) {
  const data = await getSystemTerms();
  if (!data) return "";

  const now = targetDateInput ? new Date(targetDateInput) : new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);

  const t1s = parseLocalDateOnly(data.term1_start);
  const t1e = parseLocalDateOnly(data.term1_end);
  const t2s = parseLocalDateOnly(data.term2_start);
  const t2e = parseLocalDateOnly(data.term2_end);

  if (t2s && today >= t2s) {
    if (t2e && today > t2e) return "انتهى الترم الثاني";
    const diffDays = Math.floor((today.getTime() - t2s.getTime()) / (1000 * 60 * 60 * 24));
    const weekNumber = Math.floor(diffDays / 7) + 1;
    return `الأسبوع ${ARABIC_WEEK_ORDINALS[weekNumber - 1] || weekNumber} من الترم الثاني`;
  } else if (t1e && today > t1e) {
    return "لم يبدأ الترم الثاني بعد";
  } else if (t1s) {
    if (today < t1s) return "لم يبدأ الترم الأول بعد";
    const diffDays = Math.floor((today.getTime() - t1s.getTime()) / (1000 * 60 * 60 * 24));
    const weekNumber = Math.floor(diffDays / 7) + 1;
    return `الأسبوع ${ARABIC_WEEK_ORDINALS[weekNumber - 1] || weekNumber} من الترم الأول`;
  }

  return "";
}
