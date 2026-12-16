import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/core/supabase';
import { getStaffContext, requireStaff } from '@/lib/auth/serverAuth';

export const dynamic = 'force-dynamic';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const heartbeatThrottle = new Map<string, number>();
const THROTTLE_MS = 30_000;

export async function POST(request: Request) {
  try {
    let targetUserId: string | null = null;

    // 1. Prefer verified staff token / session cookie
    const ctx = await getStaffContext(request);
    if (ctx?.user?.id) {
      targetUserId = ctx.user.id;
    } else {
      // 2. Fallback for offline-persisted cached_profile devices (updates last_seen timestamp only, returns zero data)
      const body = await request.json().catch(() => ({}));
      const candidateId = typeof body?.profile_id === 'string' ? body.profile_id.trim() : '';
      if (candidateId && UUID_REGEX.test(candidateId)) {
        const { data: prof } = await supabaseAdmin
          .from('profiles')
          .select('id, is_active, is_suspended')
          .eq('id', candidateId)
          .maybeSingle();
        if (prof && prof.is_active !== false && prof.is_suspended !== true) {
          targetUserId = prof.id;
        }
      }
    }

    if (!targetUserId) {
      return NextResponse.json({ ok: false }, { status: 200 });
    }

    const nowMs = Date.now();
    const lastWrite = heartbeatThrottle.get(targetUserId) || 0;
    if (nowMs - lastWrite >= THROTTLE_MS) {
      heartbeatThrottle.set(targetUserId, nowMs);
      await supabaseAdmin
        .from('profiles')
        .update({ last_seen: new Date(nowMs).toISOString() })
        .eq('id', targetUserId);
    }

    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ ok: false }, { status: 200 });
  }
}

// Exclusive live colleague presence feed for the Primary Admin (role === 'مدير') ONLY
export async function GET(request: Request) {
  const guard = await requireStaff(request);
  if (!guard.ok) return guard.response;

  if (guard.ctx.role !== 'مدير') {
    return NextResponse.json({ error: 'مقصور على المدير الأساسي فقط' }, { status: 403 });
  }

  const { data: profiles, error } = await supabaseAdmin
    .from('profiles')
    .select('*')
    .order('created_at', { ascending: false });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json(
    { success: true, profiles: profiles || [] },
    { headers: { 'Cache-Control': 'no-store, max-age=0' } }
  );
}
