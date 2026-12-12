// Supabase 연결 정보.
// 둘 다 비워 두면 로그인 없이 "이 기기에만 저장" 모드로 동작합니다.
// 여기에 넣는 키는 공개용(publishable / anon) 키입니다. secret, service_role 키는 절대 넣지 마세요.
window.PLANNER_CONFIG = {
  SUPABASE_URL: 'https://ypaqyntnrppakymqhgtt.supabase.co',
  SUPABASE_KEY: 'sb_publishable_JfTP3K4fXY6AiNWp5UFSJw_uSIGoJE6',
  // 일정 알림용 공개 키 (VAPID public key). 짝이 되는 비밀 키는 Supabase Secrets에만 있어요.
  VAPID_PUBLIC_KEY: 'BEVGIvbhq18jXT8MC3R8GJKN_Rz_sf9oUjwTB4kcr7LFKrpuL8iBENkSu3OMvJw_0zV6noB4tuUF_u9YFTDHC7w'
};
