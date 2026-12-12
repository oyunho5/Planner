// =========================================================
// send-reminders: 알림 시간이 된 일정을 찾아 아이폰으로 알림(웹 푸시)을 보내는 서버 함수
// Supabase가 1분마다 이 함수를 실행해요 (notifications.sql의 cron 설정).
// 필요한 비밀값(Edge Functions → Secrets): VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, CRON_SECRET
// =========================================================
import webpush from 'npm:web-push@3.6.7';
import { createClient } from 'npm:@supabase/supabase-js@2.119.2';

// 서버용 열쇠(secret key)는 Supabase가 자동으로 넣어 줘요. 브라우저에는 절대 쓰지 않아요.
let adminKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
try { adminKey = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}').default || adminKey; } catch { /* 옛 방식 키 사용 */ }
const db = createClient(Deno.env.get('SUPABASE_URL')!, adminKey, { auth: { persistSession: false } });

webpush.setVapidDetails(
  'https://oyunho5.github.io/Planner/',   // 알림을 보내는 쪽 주소 (애플이 확인용으로 씀)
  Deno.env.get('VAPID_PUBLIC_KEY')!,
  Deno.env.get('VAPID_PRIVATE_KEY')!,
);

Deno.serve(async (req) => {
  // 아무나 이 함수를 부르지 못하게, 우리 cron만 아는 비밀번호를 확인해요
  if (req.headers.get('x-cron-secret') !== Deno.env.get('CRON_SECRET')) {
    return new Response('forbidden', { status: 403 });
  }

  // 1) 알림 시간이 지났는데 아직 안 보낸 일정 찾기
  const { data: due, error } = await db.from('events')
    .select('id, user_id, title, date, time')
    .lte('notify_at', new Date().toISOString())
    .eq('notified', false)
    .limit(100);
  if (error) return Response.json({ error: error.message }, { status: 500 });

  let sent = 0;
  for (const ev of due ?? []) {
    // 2) 먼저 "보냄" 표시 (두 번 가지 않게)
    await db.from('events').update({ notified: true }).eq('id', ev.id);

    // 3) 그 사람이 알림을 켠 기기들로 보내기
    const { data: subs } = await db.from('push_subs').select('endpoint, p256dh, auth').eq('user_id', ev.user_id);
    const [, m, d] = String(ev.date).split('-').map(Number);
    const body = `${m}월 ${d}일${ev.time ? ' ' + ev.time : ''} 일정이에요`;
    for (const s of subs ?? []) {
      try {
        await webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          JSON.stringify({ title: ev.title, body, tag: ev.id }),
        );
        sent++;
      } catch (e) {
        // 404/410 = 그 기기에서 알림을 끄거나 앱을 지움 → 목록에서 빼기
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) await db.from('push_subs').delete().eq('endpoint', s.endpoint);
        else console.error('push failed', code, e);
      }
    }
  }
  return Response.json({ due: due?.length ?? 0, sent });
});
