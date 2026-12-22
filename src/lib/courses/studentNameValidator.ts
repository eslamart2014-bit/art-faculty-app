/**
 * فلتر صارم لاستخراج أسماء الطلاب البشرية فقط من جداول الإكسيل
 * واستبعاد أي ترويسات أو تذييلات (مثل تذييل نظام ابن الهيثم، التواريخ، أرقام الصفحات، العناوين، إلخ).
 */

const FORBIDDEN_HEADER_SUBSTRINGS = [
  "ابن الهيثم",
  "الهيثم",
  "شئون الطلاب",
  "شؤون الطلاب",
  "مستخرج البيان",
  "مستخرج",
  "نظام ",
  "النظام",
  "جامعة",
  "جامعه",
  "كلية",
  "كليه",
  "التربية النوعية",
  "التربيه النوعيه",
  "التربية الفنية",
  "التربيه الفنيه",
  "قسم ",
  "الفرقة",
  "الفرقه",
  "الشعبة",
  "الشعبه",
  "العام الجامعي",
  "العام الدراسي",
  "الفصل الدراسي",
  "كشف ",
  "قائمة ",
  "قائمه ",
  "تقرير",
  "جدول",
  "درجات",
  "أعمال السنة",
  "اعمال السنه",
  "حضور",
  "غياب",
  "توقيع",
  "رئيس القسم",
  "عميد",
  "وكيل",
  "أستاذ",
  "استاذ",
  "دكتور",
  "مقرر",
  "المادة",
  "الماده",
  "صفحة",
  "صفحه",
  "الاجمالي",
  "الإجمالي",
  "المجموع",
  "تاريخ",
  "الطباعة",
  "الطباعه",
  "مسلسل",
  "ملاحظات",
  "سكشن",
  "الرقم القومي",
  "رقم الجلوس",
  "كود الطالب",
  "اسم الطالب",
  "الاسم رباعي",
  "حالة القيد",
  "حاله القيد",
  "الحالة",
  "مقيد",
  "مستجد",
  "باقي للاعادة",
  "منقول",
  "راسب",
  "ناجح",
  "تخلفات",
];

const FORBIDDEN_EXACT_WORDS = new Set([
  "الاسم",
  "اسم",
  "الكود",
  "كود",
  "الرقم",
  "رقم",
  "م",
  "ت",
  "الترتيب",
  "السكشن",
  "المجموعة",
  "الدرجة",
  "الدرجه",
  "التقدير",
  "النتيجة",
  "النتيجه",
]);

function normalizeForCheck(str: string): string {
  return String(str || "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function cleanExcelStudentName(raw: string): string {
  return String(raw || "")
    // إزالة علامات التنصيص والنقاط والفواصل الزائدة في بداية أو وسط أو نهاية الخلية مثل " ا سراء
    .replace(/["'«»“”`´،,.;؛•·\-_]+/g, " ")
    // إزالة ملاحظات الحالة بين أقواس في نهاية الاسم مثل (باقي) أو (محول) أو (تخلفات) أو (دمج)
    .replace(/\s*\([^)]{1,25}\)\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    // دمج حرف الألف المنفصل بالخطأ قبل الكلمة مثل "ا سراء" -> "اسراء" أو "أ حمد" -> "أحمد"
    .replace(/(^|\s)([اأإآ])\s+([\u0600-\u06FF]{2,})/g, "$1$2$3");
}

export function isValidStudentHumanName(raw: string): boolean {
  const cleaned = cleanExcelStudentName(raw);
  if (!cleaned) return false;

  // طول الاسم البشري المنطقي (استبعاد الترويسات الطويلة أو الخلايا القصيرة جداً)
  if (cleaned.length < 5 || cleaned.length > 75) return false;

  // استبعاد أي نص يحتوي على أرقام (تواريخ، أوقات، أرقام صفحات، أكواد) أو رموز تقنية
  if (/[0-9٠-٩]/.test(cleaned)) return false;
  if (/[\/\\:=#@*%$<>|{}\[\]!?]/.test(cleaned)) return false;

  const norm = normalizeForCheck(cleaned);
  if (FORBIDDEN_EXACT_WORDS.has(norm)) return false;

  // استبعاد أي ترويسة أو تذييل مؤسسي (مثل نظام ابن الهيثم / مستخرج البيان / إلخ)
  for (const bad of FORBIDDEN_HEADER_SUBSTRINGS) {
    if (norm.includes(normalizeForCheck(bad))) {
      return false;
    }
  }

  // عدد الكلمات: اسم الطالب العربي يتكون من كلمتين إلى 7 كلمات (يدعم الأسماء المركبة الرباعية/الخماسية)
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length < 2 || words.length > 7) return false;

  // يجب أن تكون كل كلمة مكونة من حروف عربية صافية (مع السماح بالشرطة البسيطة فقط إن وجدت)
  const arabicLetterCount = (cleaned.match(/[\u0600-\u06FF]/g) || []).length;
  const nonSpaceCount = cleaned.replace(/\s+/g, "").length;
  if (nonSpaceCount === 0 || arabicLetterCount / nonSpaceCount < 0.85) return false;

  // استبعاد الكلمات المفردة ذات حرف واحد فقط في البداية أو المتكررة بشكل غير طبيعي
  if (words.every((w) => w.length < 2)) return false;

  return true;
}

export function isPendingStudentCode(code?: string | null): boolean {
  return String(code || "").trim().toUpperCase().startsWith("PENDING-");
}
