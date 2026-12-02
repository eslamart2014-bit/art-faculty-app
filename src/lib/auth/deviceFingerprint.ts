/**
 * نظام البصمة الرقمية للأجهزة (Device Fingerprinting)
 * لكشف تعدد الهواتف ومشاركة الطلاب لنفس الهاتف
 */

export interface DeviceInfo {
  deviceId: string;
  userAgent: string;
  platform: string;
  screenResolution: string;
  language: string;
  fingerprintHash: string;
}

export function getOrCreateDeviceInfo(): DeviceInfo {
  if (typeof window === 'undefined') {
    return {
      deviceId: 'server',
      userAgent: 'server',
      platform: 'server',
      screenResolution: '0x0',
      language: 'ar',
      fingerprintHash: 'server',
    };
  }

  // استخراج أو توليد معرف الجهاز الدائم (محمي ضد قيود التخزين في متصفحات هواوي وWebView)
  let deviceId = '';
  try {
    deviceId = localStorage.getItem('fania_device_id') || '';
    if (!deviceId) {
      deviceId = 'dev_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now().toString(36);
      localStorage.setItem('fania_device_id', deviceId);
    }
  } catch {
    deviceId = 'dev_mem_' + Math.random().toString(36).substring(2, 11);
  }

  const userAgent = navigator.userAgent || '';
  const platform = (navigator as any).userAgentData?.platform || navigator.platform || 'Unknown';
  const screenResolution = `${window.screen.width}x${window.screen.height}@${window.devicePixelRatio || 1}`;
  const language = navigator.language || 'ar';

  // توليد بصمة هاردوير عبر Canvas لتمييز الموبايل بدقة
  const canvasHash = generateCanvasFingerprint();
  const rawFingerprint = `${userAgent}|${screenResolution}|${canvasHash}|${language}`;
  const fingerprintHash = simpleHash(rawFingerprint);

  return {
    deviceId,
    userAgent,
    platform,
    screenResolution,
    language,
    fingerprintHash,
  };
}

function generateCanvasFingerprint(): string {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 120;
    canvas.height = 30;
    const ctx = canvas.getContext('2d');
    if (!ctx) return 'nocanvas';

    ctx.textBaseline = 'top';
    ctx.font = '14px Arial';
    ctx.fillStyle = '#f60';
    ctx.fillRect(10, 5, 60, 20);
    ctx.fillStyle = '#069';
    ctx.fillText('FaniaArtEDU', 12, 8);

    return simpleHash(canvas.toDataURL());
  } catch (e) {
    return 'error';
  }
}

function simpleHash(str: string): string {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash |= 0; // Convert to 32bit integer
  }
  return Math.abs(hash).toString(36);
}

export function isAndroidAppRequest(request?: Request | null, body?: any): boolean {
  if (!request && !body) return false;
  const ua = ((request?.headers?.get('user-agent') || '') + ' ' + (body?.device_info?.userAgent || '')).toLowerCase();
  const xRequestedWith = (request?.headers?.get('x-requested-with') || '').toLowerCase();
  const isExplicitApp = body?.is_app === true || body?.platform === 'android_app' || body?.device_info?.is_app === true;
  
  return (
    isExplicitApp ||
    ua.includes('artedustudentapp') ||
    ua.includes('artedu') ||
    xRequestedWith.includes('artedu') ||
    (ua.includes('wv') && ua.includes('android')) ||
    (ua.includes('version/4.0') && ua.includes('chrome') && ua.includes('mobile safari') && ua.includes('android'))
  );
}


export function isAndroidAppClient(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    // 1. Direct Java Bridge Object from official Android MainActivity
    if (Boolean((window as any).ArtEduNativeBridge)) {
      return true;
    }
    // 2. Custom User-Agent tag added in Android MainActivity
    const ua = (navigator.userAgent || '').toLowerCase();
    if (ua.includes('artedustudentapp') || ua.includes('artedu')) {
      return true;
    }
    // 3. Explicit window flag or query param injected by Android webview
    if ((window as any).isAndroidApp === true) {
      return true;
    }
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get('app') === 'android' || urlParams.get('is_app') === '1') {
      return true;
    }
    // Clean up stale or poisoned storage key if present in normal web/PWA
    if (localStorage.getItem('fania_is_android_app') === '1') {
      localStorage.removeItem('fania_is_android_app');
    }
  } catch (e) {}
  return false;
}

export function isInstalledPWA(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    // 1. Standalone display-mode (Android WebAPK, Chrome Add to Home Screen, iOS Safari Standalone)
    const isStandaloneDisplay = typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches;
    const isIosStandalone = (window.navigator as any).standalone === true;

    // Never classify Telegram Mini App or ?tg=1 external browser redirect from Telegram as an installed PWA
    if (
      !isStandaloneDisplay &&
      !isIosStandalone &&
      (window.location.search.includes('tg=1') ||
        Boolean((window as any).TelegramWebviewProxy) ||
        (typeof document !== 'undefined' && (document.referrer || '').toLowerCase().includes('telegram')))
    ) {
      return false;
    }
    
    // 2. Launched via WebAPK shortcut referrer (exclude android-app://org.telegram.messenger!)
    const ref = typeof document !== 'undefined' ? (document.referrer || '').toLowerCase() : '';
    const isWebApkReferrer = ref.includes('android-app://') && !ref.includes('telegram');
    
    // 3. PWA query indicators
    const isPwaParam = window.location.search.includes('source=pwa') || window.location.search.includes('pwa=1');
    
    return Boolean(isStandaloneDisplay || isIosStandalone || isWebApkReferrer || isPwaParam);
  } catch (e) {}
  return false;
}

/**
 * فحص ما إذا كان المستخدم يفتح من جهاز أبل (آيفون أو آيباد أو آيبود)
 * يدعم أيضاً أجهزة iPad الحديثة بنظام iPadOS التي تطلب عرض سطح المكتب
 */
export function isIOSClient(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const ua = navigator.userAgent || '';
    // 1. كشف أجهزة iPhone / iPad / iPod من الـ User-Agent
    if (/iPhone|iPod|iPad/i.test(ua)) {
      return true;
    }
    // 2. كشف أجهزة iPad بنظام iPadOS 13+ (المتصفح يقدم نفسه كـ MacIntel ويدعم اللمس المتعدد)
    if (
      navigator.platform === 'MacIntel' &&
      typeof navigator.maxTouchPoints === 'number' &&
      navigator.maxTouchPoints > 1
    ) {
      return true;
    }
  } catch (e) {}
  return false;
}
