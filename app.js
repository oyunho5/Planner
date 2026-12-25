/* =========================================================
   나의 플래너 - app.js
   구조:
   1) 저장소(store)  : 데이터를 읽고 쓰는 곳. 지금은 브라우저(localStorage),
                       나중에 Supabase로 바꾸면 이 부분만 고치면 됩니다.
   2) 도우미 함수     : 날짜 계산, 글자 안전하게 넣기 등
   3) 화면별 코드     : 할 일 / 캘린더 / 운동 / 공부
   4) 시작           : 처음 열었을 때 실행
   ========================================================= */
{
// ---------- 1) 저장소 ----------
// 데이터는 항상 이 기기(localStorage)에 먼저 저장해서 화면이 바로 바뀌고,
// 로그인한 상태면 뒤이어 Supabase(인터넷 서버)에도 저장합니다.
const KEY = 'planner.v1';
const OKEY = 'planner.outbox';   // 서버에 아직 못 보낸 기록 목록 (이 기기에만)
const KINDS = ['todos', 'workouts', 'study', 'events', 'gym_times', 'notes'];   // Supabase의 표 이름과 같아요
const APP_VERSION = '2026.12.25-53';   // 고칠 때마다 올려요. 설정 화면에 보여요
const empty = () => ({ todos: [], workouts: [], study: [], events: [], gym_times: [], notes: [], timer: null });

// config.js에 주소와 키가 있으면 Supabase에 연결, 없으면 null (이 기기에만 저장)
const cfg = window.PLANNER_CONFIG || {};
const db = (cfg.SUPABASE_URL && cfg.SUPABASE_KEY && window.supabase)
  ? window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_KEY) : null;
let user = null;   // 로그인한 사람 (없으면 null)

const store = {
  data: empty(),
  load() {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY));
      if (saved) this.data = { ...empty(), ...saved };
    } catch (e) { /* 저장소를 못 쓰는 환경이면 빈 데이터로 시작 */ }
  },
  save() {
    try { localStorage.setItem(KEY, JSON.stringify(this.data)); }
    catch (e) { toast('이 브라우저에서는 저장이 안 돼요'); }
  },
  // 서버에 보내는 일. 실패해도 이 기기에는 남아 있고, '보낼 목록'에 적어 뒀다가 다시 보내요.
  // (예전에는 실패하면 그대로 끝이라, 폰에만 있고 PC에는 안 보이는 기록이 생겼어요)
  outbox: (() => { try { return JSON.parse(localStorage.getItem(OKEY)) || []; } catch (e) { return []; } })(),
  saveOutbox() { try { localStorage.setItem(OKEY, JSON.stringify(this.outbox)); } catch (e) {} },
  queue(kind, id, del) {
    this.outbox = this.outbox.filter(o => !(o.kind === kind && o.id === id));
    const o = { kind, id, del: !!del };
    this.outbox.push(o); this.recent.push(o); this.saveOutbox();
    return o;
  },
  recent: [],   // 서버에서 받아오는 동안 새로 생긴 일 (받아온 옛 목록이 방금 한 기록을 덮지 않게)
  async cloud(promise, kind, id, del) {
    // 먼저 '보낼 목록'에 적고, 잘 보내졌을 때만 지워요 (보내는 중에 앱을 꺼도 안 잃어버려요)
    const o = kind && this.queue(kind, id, del);
    if (!user) return;
    const { error } = await promise;
    if (error) { console.error(error); toast('서버 저장 실패. 다음에 다시 보낼게요'); }
    else if (o) { this.outbox = this.outbox.filter(x => x !== o); this.saveOutbox(); }
  },
  // 못 보낸 기록을 다시 보내요. 고친 기록도 지금 이 기기에 있는 모습 그대로 통째로 보내요.
  async flush() {
    if (!db || !user || !this.outbox.length) return;
    const done = new Set();
    for (const o of [...this.outbox]) {
      const x = o.del ? null : this.data[o.kind]?.find(x => x.id === o.id);
      if (!o.del && !x) { done.add(o); continue; }   // 이미 지운 기록이면 보낼 필요 없어요
      const { error } = o.del ? await db.from(o.kind).delete().eq('id', o.id) : await db.from(o.kind).upsert(x);
      if (error) { console.error('outbox', o, error); continue; }
      done.add(o);
    }
    this.outbox = this.outbox.filter(o => !done.has(o)); this.saveOutbox();   // 보내는 사이에 새로 생긴 일은 남겨요
  },
  add(kind, item) {
    item.id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    this.data[kind].unshift(item); this.save();
    if (db) this.cloud(db.from(kind).upsert(item), kind, item.id);
  },
  remove(kind, id) {
    this.data[kind] = this.data[kind].filter(x => x.id !== id); this.save();
    if (db) this.cloud(db.from(kind).delete().eq('id', id), kind, id, true);
  },
  update(kind, id, patch) {
    const x = this.data[kind].find(x => x.id === id); if (x) Object.assign(x, patch); this.save();
    if (db) this.cloud(db.from(kind).update(patch).eq('id', id), kind, id);
  },
  // 서버에서 내 데이터를 전부 받아와 이 기기 데이터를 바꿉니다. (다른 기기에서 쓴 것 반영)
  async pull() {
    if (!db || !user) return false;
    await this.flush();   // 먼저 못 보낸 것부터 보내요
    const before = JSON.stringify(KINDS.map(k => this.data[k]));
    const unsent = [...this.outbox]; this.recent = [];
    const res = await Promise.all(KINDS.map(k => db.from(k).select('*').order('created_at', { ascending: false })));
    // 표마다 따로 확인해요. 한 표가 없어도(예: events 표를 아직 안 만듦) 나머지는 받아와요.
    const ok = KINDS.filter((k, i) => !res[i].error && Array.isArray(res[i].data));
    KINDS.forEach((k, i) => { if (res[i].error) console.error(k, res[i].error); });
    if (!ok.includes('events') && ok.length) toast('일정 표가 아직 없어요. supabase.sql의 4번을 실행해 주세요');
    else if (!ok.includes('gym_times') && ok.length) toast('운동 시간 표가 아직 없어요. supabase.sql의 11번을 실행해 주세요');
    else if (!ok.includes('notes') && ok.length) toast('생각 표가 아직 없어요. supabase.sql의 13번을 실행해 주세요');
    if (!ok.length) { toast('서버에서 불러오지 못했어요'); return false; }
    const cloudEmpty = ok.every(k => res[KINDS.indexOf(k)].data.length === 0);
    const localHas = ok.some(k => this.data[k].length);
    if (cloudEmpty && localHas) {
      // 처음 로그인: 이 기기에 있던 기록을 서버로 올립니다
      await Promise.all(ok.filter(k => this.data[k].length).map(k => this.cloud(db.from(k).upsert(this.data[k]))));
      toast('이 기기의 기록을 계정에 올렸어요');
      return false;
    }
    ok.forEach(k => {
      const remote = res[KINDS.indexOf(k)].data.map(({ user_id, created_at, ...row }) => row);
      // 아직 못 보낸 기록은 서버 것으로 덮어쓰지 않고 이 기기 것을 지켜요 (다음에 다시 보내요)
      const wait = [...new Map([...unsent, ...this.recent].map(o => [o.kind + o.id, o])).values()].filter(o => o.kind === k);
      if (!wait.length) return (this.data[k] = remote);
      const gone = new Set(wait.filter(o => o.del).map(o => o.id));
      const mine = new Map(wait.filter(o => !o.del).map(o => [o.id, this.data[k].find(x => x.id === o.id)]).filter(e => e[1]));
      const merged = remote.filter(x => !gone.has(x.id)).map(x => mine.get(x.id) || x);
      for (const [id, x] of mine) if (!merged.some(r => r.id === id)) merged.unshift(x);
      this.data[k] = merged;
    });
    this.save();
    return JSON.stringify(KINDS.map(k => this.data[k])) !== before;   // 바뀐 게 있으면 true
  }
};

// ---------- 2) 도우미 ----------
const $ = id => document.getElementById(id);
// 날짜를 'YYYY-MM-DD' 글자로. (toISOString은 한국 시간과 9시간 어긋나서 직접 만듭니다)
const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = () => ymd(new Date());
const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const pretty = s => { const d = parse(s); return `${d.getMonth() + 1}월 ${d.getDate()}일 (${'일월화수목금토'[d.getDay()]})`; };
// 사용자가 쓴 글자를 화면에 넣기 전에 안전하게 바꿉니다 (<script> 같은 걸 막기 위해)
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const mins = m => m >= 60 ? `${Math.floor(m / 60)}시간 ${m % 60 ? (m % 60) + '분' : ''}`.trim() : `${m}분`;
let toastTimer;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 1600); }

// ---------- 설정 (색상, 운동 부위/종목) ----------
// 이 기기(localStorage)에만 저장돼요.
const SKEY = 'planner.settings';
const defaultParts = () => [
  { name: '가슴', ex: ['벤치프레스', '케이블 플라이', '인클라인 벤치프레스'] },
  { name: '어깨', ex: ['후면 플라이', '밀리터리 프레스', '오버헤드 프레스'] },
  { name: '등', ex: ['렛풀다운', '풀업', '바벨 로우'] },
  { name: '복근', ex: ['크런치', '레그 레이즈', '플랭크'] },
  { name: '하체', ex: ['스쿼트', '레그 프레스', '런지'] }
];
const defaultCats = () => [
  { name: '중요', color: '#e5484d' }, { name: '약속', color: '#3b82f6' },
  { name: '개인', color: '#2f9e66' }, { name: '기타', color: '#8a8a8a' }
];
// 루틴: 아침·점심·밤처럼 순서대로 할 일(단계)과 걸리는 분. 계정에 저장돼서 모든 기기가 같아요
const defaultRoutines = () => [
  { name: '아침', start: '07:00', steps: [{ t: '이불 정리', m: 5 }, { t: '스트레칭', m: 10 }, { t: '아침 먹기', m: 15 }, { t: '오늘 할 일 3개 적기', m: 5 }, { t: '책 10쪽 읽기', m: 10 }] },
  { name: '점심', start: '12:30', steps: [{ t: '점심 먹기', m: 30 }, { t: '산책', m: 10 }, { t: '오후 할 일 확인', m: 5 }] },
  { name: '밤', start: '22:30', steps: [{ t: '씻기', m: 15 }, { t: '내일 할 일 적기', m: 5 }, { t: '일기 쓰기', m: 10 }, { t: '휴대폰 내려놓기', m: 5 }] }
];
let settings = { theme: 'system', accent: '', head: '', parts: defaultParts(), cats: defaultCats(), routines: defaultRoutines(), ddays: [] };
try { settings = { ...settings, ...JSON.parse(localStorage.getItem(SKEY)) }; } catch (e) {}
if (!Array.isArray(settings.ddays)) settings.ddays = [];   // D-day 목록 [{ name, date }]
// 예전 설정에 복근·하체 부위가 없으면 한 번만 넣어 줘요 (지운 뒤 다시 생기지 않게 표시)
if (!settings.partsV2) {
  for (const p of defaultParts().slice(3)) if (!settings.parts.some(q => q.name === p.name)) settings.parts.push(p);
  settings.partsV2 = true;
  try { localStorage.setItem(SKEY, JSON.stringify(settings)); } catch (e) {}
}
// 부위·종목·분류(shared)는 계정에도 저장해서 모든 기기가 같게 봐요. 화면 색·모드는 기기마다 따로예요.
const SHARED = ['parts', 'cats', 'routines', 'ddays'];
const sharedOf = o => Object.fromEntries(SHARED.map(k => [k, o[k]]));
const sharedJSON = () => JSON.stringify(sharedOf(settings));
if (settings.savedAt == null)   // 예전 버전에서 고친 적이 있으면 1, 기본 그대로면 0
  settings.savedAt = sharedJSON() === JSON.stringify({ parts: defaultParts(), cats: defaultCats(), routines: defaultRoutines(), ddays: [] }) ? 0 : 1;
let lastShared = sharedJSON(), pushTimer;
function saveSettings() {
  const now = sharedJSON();
  if (now !== lastShared) { lastShared = now; settings.savedAt = Date.now(); clearTimeout(pushTimer); pushTimer = setTimeout(syncSettings, 800); }
  try { localStorage.setItem(SKEY, JSON.stringify(settings)); } catch (e) {}
}
// ---------- 기기끼리 종목 맞추기 ----------
// 예전에는 목록 전체를 "더 늦게 고친 기기" 것으로 통째로 바꿔서, 다른 기기에서 추가한 종목이 사라졌어요.
// 이제는 마지막으로 맞춘 모습(base)과 비교해서, 양쪽에서 추가한 건 다 남기고 어느 한쪽에서 지운 것만 지워요.
const same = (a, b) => canon(a) === canon(b);
// 비교용 글자: 서버(jsonb)가 { } 안의 순서를 바꿔 돌려줘도 같은 걸로 보게 이름순으로 맞춰요
const canon = v => JSON.stringify(v, (k, x) => x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map(n => [n, x[n]])) : x);
// 목록 하나를 합치기. key = 같은 것인지 알아보는 이름, both = 양쪽에 다 있을 때 합치는 방법
function mergeList(base, mine, theirs, key, both) {
  const map = l => new Map((l || []).map(x => [key(x), x]));
  const B = map(base), M = map(mine), R = map(theirs);
  // 순서: 이 기기에서 목록을 고쳤으면 이 기기 순서, 아니면 서버 순서
  const first = same(base, mine) ? [R, M] : [M, R];
  const out = [];
  for (const k of new Set([...first[0].keys(), ...first[1].keys()])) {
    if (M.has(k) && R.has(k)) out.push(both(B.get(k), M.get(k), R.get(k)));
    else {   // 한쪽에만 있음: 새로 추가한 것이거나, 지운 뒤에 다른 쪽에서 고친 것이면 남겨요
      const x = M.has(k) ? M.get(k) : R.get(k);
      if (!B.has(k) || !same(B.get(k), x)) out.push(x);
    }
  }
  return out;
}
const pick = (b, m, r) => (b !== undefined && same(b, m) ? r : m);   // 이 기기에서 안 고쳤으면 서버 것
const byName = x => x.name;
function mergeShared(base, mine, theirs) {
  const b = base || {};
  return {
    parts: mergeList(b.parts, mine.parts, theirs.parts, byName, (pb, pm, pr) => ({ ...pr, ...pm, ex: mergeList(pb?.ex, pm.ex, pr.ex, n => n, (x, y) => y) })),
    cats: mergeList(b.cats, mine.cats, theirs.cats, byName, pick),
    routines: mergeList(b.routines, mine.routines, theirs.routines, byName, pick),
    ddays: mergeList(b.ddays, mine.ddays, theirs.ddays, d => d.name + '|' + d.date, pick)
  };
}
let syncing = null, syncAgain = false;
// 한 번에 하나씩만 맞춰요. 맞추는 중에 또 고치면 끝난 뒤 한 번 더 해요
function syncSettings() {
  if (syncing) { syncAgain = true; return syncing; }
  return (syncing = (async () => {
    try { do { syncAgain = false; await syncOnce(); } while (syncAgain); }
    catch (e) { console.error('settings sync', e); }
    finally { syncing = null; }
  })());
}
async function syncOnce() {
  clearTimeout(pushTimer);
  for (let i = 0; i < 4 && db && user; i++) {
    const { data, error } = await db.from('user_settings').select('data').maybeSingle();
    if (error) { console.error('settings pull', error); return; }   // 못 보낸 건 이 기기에 남아 있다가 다음에 다시 맞춰요
    const got = data?.data;
    const mine = JSON.parse(sharedJSON());
    // 예전 버전이 저장한 서버 데이터에 없는 칸(루틴·D-day 등)은 이 기기 것을 그대로 써요
    const theirs = Object.fromEntries(SHARED.map(k => [k, Array.isArray(got?.[k]) ? got[k] : mine[k]]));
    // 처음 맞추는 새 기기(기본 종목 그대로)면 기본 종목이 base → 계정에서 지운 기본 종목이 되살아나지 않아요
    const base = settings.base || (settings.savedAt === 0 && !settings.synced ? mine : got && got.savedAt === settings.savedAt ? theirs : null);
    const merged = mergeShared(base, mine, theirs);
    for (const k of ['parts', 'cats']) if (!merged[k].length) merged[k] = mine[k];   // 부위·분류는 하나 이상 있어야 해요
    let at = got?.savedAt || 0;
    if (!got || !same(merged, sharedOf(got))) {
      // 읽은 뒤에 다른 기기가 먼저 고쳤으면(savedAt이 달라짐) 저장하지 않고 다시 읽어서 합쳐요
      at = Math.max(Date.now(), at + 1);
      const next = { ...merged, savedAt: at };
      let res;
      if (!data) res = await db.from('user_settings').insert({ user_id: user.id, data: next });
      else {
        const u = db.from('user_settings').update({ data: next }).eq('user_id', user.id);
        res = await (got?.savedAt == null ? u.is('data->>savedAt', null) : u.eq('data->>savedAt', String(got.savedAt))).select('user_id');
      }
      if (res.error && res.error.code !== '23505') { console.error('settings push', res.error); return; }
      if (res.error || (data && !res.data?.length)) continue;
    }
    // 저장하는 사이에 이 기기에서 또 고쳤으면 그것도 합쳐서 남겨요
    const now = sharedOf(settings), changed = !same(now, mine);
    const partName = settings.parts[gymPart]?.name;
    Object.assign(settings, changed ? mergeShared(mine, now, merged) : merged);
    gymPart = Math.max(0, settings.parts.findIndex(p => p.name === partName));   // 순서가 바뀌어도 보던 부위 그대로
    settings.base = JSON.parse(JSON.stringify(merged)); settings.synced = true; settings.savedAt = at;
    lastShared = sharedJSON(); if (changed) syncAgain = true;
    try { localStorage.setItem(SKEY, JSON.stringify(settings)); } catch (e) {}
    if (!same(merged, mine)) redrawShared();
    return;
  }
}
// 다른 기기에서 온 게 있으면 지금 화면과 열려 있는 편집 창을 새로 그려요
function redrawShared() {
  if ($('appMain').hidden) return;
  render[currentView]();
  if (!$('exMgrView').hidden) renderExMgr();
  if (!$('catView').hidden) renderCatEdit();
  if (!$('ddayView').hidden) renderDday();
  if (!$('rtEditView').hidden) renderRtEdit();
}
// 앱을 끄거나 다른 앱으로 갈 때, 아직 안 보낸 게 있으면 기다리지 않고 바로 보내요
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && settings.base && !same(sharedOf(settings), settings.base)) syncSettings(); });

// 배경색이 밝으면 글자는 검정, 어두우면 흰색 (읽기 쉽게)
const textOn = hex => { const n = parseInt(hex.slice(1), 16); const l = 0.299 * (n >> 16) + 0.587 * (n >> 8 & 255) + 0.114 * (n & 255); return l > 150 ? '#000000' : '#ffffff'; };
function applyTheme() {
  const r = document.documentElement;
  if (settings.theme === 'system') delete r.dataset.theme; else r.dataset.theme = settings.theme;
  // 빈 값이면 CSS 기본값(흑백)을 씁니다
  r.style.setProperty('--acc', settings.accent || 'var(--ink)');
  r.style.setProperty('--on-acc', settings.accent ? textOn(settings.accent) : 'var(--bg)');
  r.style.setProperty('--head', settings.head || '#000000');
  r.style.setProperty('--on-head', settings.head ? textOn(settings.head) : '#ffffff');
  document.querySelector('meta[name=theme-color]').content = settings.head || '#000000';
}
const COLORS = ['', '#ffffff', '#6b6b6b', '#e5484d', '#ff8a3d', '#f5c400', '#2f9e66', '#3b82f6', '#7c5cff', '#ec4899'];
function renderSettings() {
  document.querySelectorAll('#themeChips button').forEach(b => b.classList.toggle('on', b.dataset.t === settings.theme));
  const sw = (key, label) => COLORS.map(c => `<button type="button" data-k="${key}" data-c="${c}" class="${settings[key] === c ? 'on' : ''}"
      style="background:${c || (key === 'head' ? '#000' : 'linear-gradient(135deg,#000 50%,#fff 50%)')}" aria-label="${c || '기본 흑백'}"></button>`).join('')
    + `<label>직접<input type="color" data-k="${key}" value="${settings[key] || '#000000'}" aria-label="${label} 직접 고르기"></label>`;
  $('accSw').innerHTML = sw('accent', '포인트 색');
  $('headSw').innerHTML = sw('head', '머리띠 색');
  $('appVer').textContent = APP_VERSION;
  $('iconPrev').src = localStorage.getItem(IKEY) || 'icon-180.png';
  renderPush();
}
// 오른쪽 위 톱니 버튼 → 편집 화면 (기능 목록 + 바로가기 + 설정)
$('settingsBtn').addEventListener('click', () => { homeEditing = false; showView('edit'); });
$('settingsView').addEventListener('click', e => {
  const t = e.target.closest('[data-t]'); if (t) settings.theme = t.dataset.t;
  const c = e.target.closest('button[data-c]'); if (c) settings[c.dataset.k] = c.dataset.c;
  if (e.target.id === 'resetColors') { settings.accent = ''; settings.head = ''; }
  if (t || c || e.target.id === 'resetColors') { saveSettings(); applyTheme(); renderSettings(); }
  if (e.target.id === 'refreshBtn') refreshApp();
});

// ---------- 분류(색) 편집 화면: 할 일 탭·캘린더의 "편집" 버튼 ----------
function renderCatEdit() {
  $('catEdit').innerHTML = settings.cats.map((c, i) => `<div class="catrow" data-i="${i}">
      <input type="color" value="${esc(c.color)}" data-cat="color" aria-label="분류 색">
      <input value="${esc(c.name)}" data-cat="name" aria-label="분류 이름">
      <button class="del" type="button" data-catdel="${i}" aria-label="분류 지우기">×</button></div>`).join('');
}
function openCatEdit() { renderCatEdit(); $('catView').hidden = false; }
function closeCatEdit() { $('catView').hidden = true; render[currentView](); }
// 분류 이름·색을 바꾸면 이미 만든 할 일과 일정도 같이 바꿔요
function recolorRecords(oldName, patch) {
  for (const k of ['todos', 'events']) store.data[k].filter(x => x.cat === oldName).forEach(x => store.update(k, x.id, patch));
  if (patch.cat) moveNotes(['todo', 'cal'], oldName, patch.cat);
}
$('catView').addEventListener('click', e => {
  if (e.target === $('catView') || e.target.id === 'catClose') return closeCatEdit();
  const cd = e.target.closest('[data-catdel]');
  if (cd) {
    if (settings.cats.length === 1) return toast('분류는 하나 이상 있어야 해요');
    const c = settings.cats.splice(+cd.dataset.catdel, 1)[0]; saveSettings(); renderCatEdit();
    toast(`${c.name} 분류를 지웠어요 (이미 만든 것은 그대로 남아요)`);
  }
  if (e.target.id === 'catAdd') {
    let n = '새 분류', k = 2; while (settings.cats.some(c => c.name === n)) n = '새 분류 ' + k++;
    settings.cats.push({ name: n, color: '#7c5cff' }); saveSettings(); renderCatEdit();
    const ins = $('catEdit').querySelectorAll('input[data-cat=name]'); ins[ins.length - 1].select();
  }
});
$('catView').addEventListener('change', e => {
  const row = e.target.closest('.catrow'); if (!row) return;
  const c = settings.cats[+row.dataset.i], v = e.target.value.trim();
  if (e.target.dataset.cat === 'name') {
    if (!v || settings.cats.some(o => o !== c && o.name === v)) { toast('비어 있거나 이미 있는 이름이에요'); return renderCatEdit(); }
    recolorRecords(c.name, { cat: v }); c.name = v;
  } else { recolorRecords(c.name, { color: v }); c.color = v; }
  saveSettings();
});

// ---------- 일정 알림 (웹 푸시) ----------
// 아이폰은 "홈 화면에 추가"한 앱(iOS 16.4 이상)에서만 웹 알림을 받을 수 있어요.
const pushReady = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
function renderPush() {
  let msg;
  if (!pushReady()) msg = '이 화면에서는 알림을 쓸 수 없어요. 아이폰 Safari → 공유 → 홈 화면에 추가 후, 홈 화면 앱에서 켜 주세요.';
  else if (!db || !user) msg = '로그인해야 알림을 받을 수 있어요.';
  else if (!cfg.VAPID_PUBLIC_KEY) msg = '서버 알림 설정이 아직 안 됐어요.';
  else if (Notification.permission === 'granted') msg = '알림이 켜져 있어요. 다른 기기에서도 받으려면 그 기기에서도 켜 주세요.';
  else if (Notification.permission === 'denied') msg = '알림이 막혀 있어요. 아이폰 설정 → 알림 → 플래너에서 허용해 주세요.';
  else msg = '아래 버튼을 눌러 알림을 허용해 주세요.';
  $('pushStatus').textContent = msg;
}
// 공개 키(글자)를 브라우저가 원하는 숫자 배열로 바꾸기
const b64ToBytes = b => { const s = atob((b + '='.repeat((4 - b.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(s, c => c.charCodeAt(0)); };
async function enablePush() {
  if (!pushReady() || !db || !user || !cfg.VAPID_PUBLIC_KEY) { renderPush(); return toast('지금은 알림을 켤 수 없어요'); }
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { renderPush(); return toast('알림이 허용되지 않았어요'); }
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription()
      || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(cfg.VAPID_PUBLIC_KEY) });
    const j = sub.toJSON();
    const { error } = await db.from('push_subs').upsert({ endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth });
    if (error) { console.error(error); toast('서버에 기기를 등록하지 못했어요'); }
    else toast('알림을 켰어요');
  } catch (e) { console.error(e); toast('알림 켜기 실패: ' + e.message); }
  renderPush();
}
$('pushOn').addEventListener('click', enablePush);
$('pushTest').addEventListener('click', async () => {
  if (!pushReady() || Notification.permission !== 'granted') return toast('먼저 알림을 켜 주세요');
  const reg = await navigator.serviceWorker.ready;
  reg.showNotification('플래너', { body: '알림은 이렇게 와요', icon: 'icon-192.png' });
});

// 최신 버전 받기: 폰에 저장해 둔 옛 파일을 지우고 다시 불러와요 (기록은 그대로예요)
async function refreshApp() {
  toast('최신 버전을 받는 중...');
  try {
    const regs = await navigator.serviceWorker?.getRegistrations() || [];
    await Promise.all(regs.map(r => r.update().catch(() => {})));
    const keys = await caches.keys(); await Promise.all(keys.map(k => caches.delete(k)));
  } catch (e) {}
  location.reload();
}
$('settingsView').addEventListener('input', e => {
  if (e.target.type !== 'color') return;
  settings[e.target.dataset.k] = e.target.value; saveSettings(); applyTheme();
  document.querySelectorAll(`button[data-k="${e.target.dataset.k}"]`).forEach(b => b.classList.remove('on'));
});
applyTheme();

// ---------- 앱 아이콘 고르기 (설정) ----------
// 고른 이미지를 180×180 정사각형으로 잘라 이 기기에 저장해요. 다음에 열거나 새로고침해도 그대로예요.
// (index.html 맨 위 작은 코드가 열 때마다 이 이미지를 아이콘으로 바꿔요)
const IKEY = 'planner.icon';
function setIcon(url) {
  $('touchIcon').href = url || 'icon-180.png';
  $('favIcon').href = url || 'icon-192.png';
  $('iconPrev').src = url || 'icon-180.png';
}
$('iconPick').addEventListener('click', () => $('iconFile').click());
$('iconFile').addEventListener('change', e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  const img = new Image(), src = URL.createObjectURL(f);
  img.onload = () => {
    const N = 180, c = document.createElement('canvas'); c.width = c.height = N;
    const s = Math.min(img.width, img.height);   // 가운데를 정사각형으로 잘라요
    c.getContext('2d').drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, N, N);
    URL.revokeObjectURL(src);
    const url = c.toDataURL('image/png');
    try { localStorage.setItem(IKEY, url); } catch (err) { return toast('이미지를 저장하지 못했어요'); }
    setIcon(url); toast('아이콘을 바꿨어요');
  };
  img.onerror = () => { URL.revokeObjectURL(src); toast('이 이미지는 열 수 없어요'); };
  img.src = src;
});
$('iconReset').addEventListener('click', () => { localStorage.removeItem(IKEY); setIcon(''); toast('기본 아이콘으로 돌렸어요'); });

// ---------- 운동 부위·종목 편집 (운동 탭의 "편집" 버튼) ----------
// 이름 바꾸기, 순서 바꾸기(▲▼), 다른 부위로 옮기기, 지우기, 추가하기
let mgOpen = '', mgAt = -1;   // 부위 고르기를 펼친 종목 이름과 그 종목을 누른 부위
const mgFold = new Set();     // 종목 목록을 펼친 부위 이름 (처음엔 다 접혀 있어요)
function renderExMgr() {
  const P = settings.parts;
  $('exMgr').innerHTML = P.map((p, i) => `<div class="mgpart" data-p="${i}">
      <div class="mgrow head">
        <input value="${esc(p.name)}" data-act="rnpart" aria-label="부위 이름">
        <button type="button" data-act="up" ${i === 0 ? 'disabled' : ''} aria-label="위로">▲</button>
        <button type="button" data-act="down" ${i === P.length - 1 ? 'disabled' : ''} aria-label="아래로">▼</button>
        <button type="button" class="del" data-act="delpart" aria-label="부위 지우기">×</button>
      </div>
      <button type="button" class="mgsum ${mgFold.has(p.name) ? 'on' : ''}" data-act="fold">
        <span class="main"><b>종목 ${p.ex.length}개</b>${mgFold.has(p.name) ? '' : `<span class="meta">${esc(p.ex.join(', ') || '아직 없어요')}</span>`}</span>
        <span class="chev">${mgFold.has(p.name) ? '접기 ▴' : '상세보기 ▾'}</span></button>
      ${!mgFold.has(p.name) ? '' : p.ex.map((n, j) => `<div class="mgrow" data-e="${j}">
        <input value="${esc(n)}" data-act="rnex" aria-label="종목 이름">
        <button type="button" class="mgparts ${mgOpen === n ? 'on' : ''}" data-act="parts" aria-label="부위 고르기">${esc(partsOf(n).join('·'))} ▾</button>
        <button type="button" data-act="up" ${j === 0 ? 'disabled' : ''} aria-label="위로">▲</button>
        <button type="button" data-act="down" ${j === p.ex.length - 1 ? 'disabled' : ''} aria-label="아래로">▼</button>
        <button type="button" class="del" data-act="delex" aria-label="종목 지우기">×</button>
        ${mgOpen === n && mgAt === i ? `<div class="mgpick"><span class="meta">이 종목이 들어갈 부위 (여러 개 고를 수 있어요)</span>
          ${P.map((q, k) => `<button type="button" data-act="tog" data-k="${k}" class="${q.ex.includes(n) ? 'on' : ''}">${q.ex.includes(n) ? '✓ ' : ''}${esc(q.name)}</button>`).join('')}</div>` : ''}
      </div>`).join('') + `<button type="button" class="link" data-act="addex">+ ${esc(p.name)}에 종목 추가</button>`}
    </div>`).join('') + '<button type="button" class="btn" data-act="addpart">+ 부위 추가</button>';
}
function openExMgr() { mgOpen = ''; mgFold.clear(); if (settings.parts[gymPart]) mgFold.add(settings.parts[gymPart].name); renderExMgr(); $('exMgrView').hidden = false; }
function closeExMgr() { $('exMgrView').hidden = true; renderGym(); }
$('exMgrClose').addEventListener('click', closeExMgr);
$('exMgrView').addEventListener('click', e => { if (e.target === $('exMgrView')) closeExMgr(); });   // 바깥 누르면 닫기
// 종목 이름을 바꾸면 지난 기록의 이름도 같이 바꿔요 (그래야 부위별 기록 보기가 맞아요)
function renameRecords(from, to) {
  for (const x of store.data.workouts) {
    const patch = {};
    if (x.name === from) patch.name = to;
    if (x.detail?.some(d => d.sup?.name === from)) patch.detail = x.detail.map(d => d.sup?.name === from ? { ...d, sup: { ...d.sup, name: to } } : d);
    if (Object.keys(patch).length) store.update('workouts', x.id, patch);
  }
}
const swap = (arr, a, b) => { [arr[a], arr[b]] = [arr[b], arr[a]]; };
$('exMgr').addEventListener('change', e => {
  const act = e.target.dataset.act, pe = e.target.closest('.mgpart'), i = +pe.dataset.p, P = settings.parts;
  const row = e.target.closest('[data-e]'), j = row ? +row.dataset.e : -1;
  const v = e.target.value.trim();
  if (act === 'rnpart') {
    if (!v || P.some((p, k) => k !== i && p.name === v)) { toast('비어 있거나 이미 있는 이름이에요'); return renderExMgr(); }
    for (const x of store.data.workouts) if (x.detail?.[0]?.part === P[i].name)
      store.update('workouts', x.id, { detail: x.detail.map((d, k) => k ? d : { ...d, part: v }) });
    moveNotes(['gym'], P[i].name, v); if (mgFold.delete(P[i].name)) mgFold.add(v); P[i].name = v;
  }
  if (act === 'rnex') {
    const old = P[i].ex[j];
    if (!v || (v !== old && P[i].ex.includes(v))) { toast('비어 있거나 이미 있는 이름이에요'); return renderExMgr(); }
    // 여러 부위에 들어 있는 종목이면 모든 부위에서 같이 바꿔요 (이름이 같아야 같은 종목이에요)
    for (const p of P) { const k = p.ex.indexOf(old); if (k < 0) continue; if (p.ex.includes(v)) p.ex.splice(k, 1); else p.ex[k] = v; }
    if (mgOpen === old) mgOpen = v; renameRecords(old, v); if (gymEx === old) gymEx = v; if (supName === old) supName = v;
    toast('이름을 바꿨어요 (지난 기록도 함께)');
  }
  saveSettings(); renderExMgr();
});
$('exMgr').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  const act = b.dataset.act, P = settings.parts;
  if (act === 'addpart') { let n = '새 부위', k = 2; while (P.some(p => p.name === n)) n = '새 부위 ' + k++; P.push({ name: n, ex: [] }); mgFold.add(n); }
  const pe = b.closest('.mgpart'); const i = pe ? +pe.dataset.p : -1;
  const row = b.closest('[data-e]'), j = row ? +row.dataset.e : -1;
  if (act === 'up' || act === 'down') {
    const d = act === 'up' ? -1 : 1;
    if (row) swap(P[i].ex, j, j + d); else { swap(P, i, i + d); gymPart = 0; }
  }
  if (act === 'delpart') {
    if (P.length === 1) return toast('부위는 하나 이상 있어야 해요');
    const p = P.splice(i, 1)[0]; gymPart = 0; toast(`${p.name} 부위를 지웠어요 (지난 기록은 남아 있어요)`);
  }
  if (act === 'parts') { const n = P[i].ex[j]; const same = mgOpen === n && mgAt === i; mgOpen = same ? '' : n; mgAt = i; return renderExMgr(); }
  if (act === 'fold') { const n = P[i].name; mgFold.has(n) ? mgFold.delete(n) : mgFold.add(n); return renderExMgr(); }
  if (act === 'tog') {   // 부위 하나를 켜고 끄기 (최소 한 부위는 남아야 해요)
    const n = P[i].ex[j], q = P[+b.dataset.k], k = q.ex.indexOf(n);
    if (k >= 0) { if (partsOf(n).length === 1) return toast('부위는 하나 이상 골라야 해요'); q.ex.splice(k, 1); toast(`${n}: ${q.name}에서 뺐어요`); }
    else { q.ex.push(n); toast(`${n}: ${q.name}에도 넣었어요`); }
  }
  if (act === 'delex') {
    const n = P[i].ex.splice(j, 1)[0];
    if (partsOf(n).length) toast(`${n}: ${P[i].name}에서 뺐어요`);
    else { if (gymEx === n) gymEx = ''; toast(`${n} 지웠어요 (지난 기록은 남아 있어요)`); }
  }
  if (act === 'addex') { let n = '새 종목', k = 2; while (P.some(p => p.ex.includes(n))) n = '새 종목 ' + k++; P[i].ex.push(n); }
  saveSettings(); renderExMgr();
  if (act === 'addex' || act === 'addpart') {   // 새로 만든 칸에 바로 이름 쓰게
    const ins = act === 'addex' ? $('exMgr').querySelectorAll(`.mgpart[data-p="${i}"] .mgrow input`) : $('exMgr').querySelectorAll('.mgrow.head input');
    const last = ins[ins.length - 1]; if (last) { last.focus(); last.select(); }
  }
});

// ---------- 화면 전환 (아래 탭) ----------
const titles = { home: '홈', edit: '편집', todo: '할 일', cal: '캘린더', gym: '운동', study: '공부 시간', stats: '통계', think: '생각', routine: '루틴' };
// 아래 탭 이름(짧게)과 아이콘
const tabNames = { todo: '할 일', cal: '캘린더', gym: '운동', study: '공부', stats: '통계', think: '생각', routine: '루틴' };
const ICONS = {
  todo: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 12.2l2.8 2.8L16.2 9"/></svg>',
  cal: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/><path d="M7.5 14h2M11 14h2M14.5 14h2M7.5 17h2M11 17h2"/></svg>',
  gym: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 20.5c.3-4.5 1.6-8.6 4.3-11.6L10 4.6c.5-1 1.8-1.4 2.8-.8l1.4.8c.9.5 1 1.8.2 2.5l-2.2 1.9c.6 2 1.4 3.4 2.6 3.8 2.6-1.6 6.2-.6 6.4 2.8.2 3.6-2.6 6-6.2 6H3.5z"/><path d="M10.6 13.6c1.4 1 3 1.4 4.4 1.1"/></svg>',
  study: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6.8C10 5.2 7 4.6 3.5 5v13.5c3.5-.4 6.5.2 8.5 1.8 2-1.6 5-2.2 8.5-1.8V5C17 4.6 14 5.2 12 6.8z"/><path d="M12 6.8v13.5"/></svg>',
  stats: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h16"/><rect x="5.5" y="11" width="3" height="6.5" rx="1"/><rect x="10.5" y="6" width="3" height="11.5" rx="1"/><rect x="15.5" y="13.5" width="3" height="4" rx="1"/></svg>',
  think: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 17.5h6M10 20.5h4"/><path d="M12 3.5a6 6 0 0 0-3.6 10.8c.6.5 1 1.2 1 2v1.2h5.2v-1.2c0-.8.4-1.5 1-2A6 6 0 0 0 12 3.5z"/></svg>',
  routine: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.4-5.7"/><path d="M20 4v4.5h-4.5"/><path d="M12 8v4.2l2.8 1.8"/></svg>',
};
const HOME_IC = '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10.5L12 4l8 6.5"/><path d="M6 9v10.5h12V9"/><path d="M10 19.5v-5h4v5"/></svg>';

// 홈 양옆 바로가기 4칸 (왼쪽 2 + 오른쪽 2). 이 기기에만 저장돼요
const NAV_KEY = 'planner.nav';
let navSlots = ['todo', 'cal', 'gym', 'study'];
try {
  const s = JSON.parse(localStorage.getItem(NAV_KEY));
  if (Array.isArray(s) && s.length === 4 && s.every(v => tabNames[v])) navSlots = s;
} catch (e) {}
function saveNav() { try { localStorage.setItem(NAV_KEY, JSON.stringify(navSlots)); } catch (e) {} }

function tabBtn(v) { return `<button type="button" data-v="${v}">${ICONS[v]}<span>${tabNames[v]}</span></button>`; }
function renderTabs() {
  const [l1, l2, r1, r2] = navSlots;
  $('tabs').innerHTML = tabBtn(l1) + tabBtn(l2) +
    `<button type="button" class="home" data-home="1" aria-label="메뉴"><b>${HOME_IC}</b></button>` +
    tabBtn(r1) + tabBtn(r2);
  markTabs();
}
function markTabs() {
  $('tabs').querySelectorAll('button[data-v]').forEach(b => b.classList.toggle('on', b.dataset.v === currentView));
  // 지금 화면이 바로가기에 없으면 홈 버튼에 표시
  $('tabs').querySelector('.home').classList.toggle('on', !navSlots.includes(currentView));   // 메뉴 화면이거나 바로가기에 없는 화면
}

// ---------- 편집 화면: 모든 기능 + 바로가기 바꾸기 (+ 아래에 설정) ----------
let homeEditing = false, homeSlot = 0;
function renderEdit() {
  renderSettings();
  $('homeEdit').textContent = homeEditing ? '완료' : '바로가기 바꾸기';
  $('homeHelp').textContent = homeEditing ? '아래 칸을 누르고, 그 칸에 넣을 기능을 고르세요.' : '기능을 누르면 그 화면으로 가요.';
  $('homePrev').hidden = !homeEditing;
  if (homeEditing) {
    const slot = i => `<button type="button" data-slot="${i}" class="${i === homeSlot ? 'on' : ''}">${ICONS[navSlots[i]]}<span>${tabNames[navSlots[i]]}</span></button>`;
    $('homePrev').innerHTML = slot(0) + slot(1) + `<span class="home"><b>${HOME_IC}</b></span>` + slot(2) + slot(3);
  }
  $('homeGrid').innerHTML = Object.keys(tabNames).map(v => {
    const cls = homeEditing ? (navSlots[homeSlot] === v ? 'on' : '') : (currentView === v ? 'on' : '');
    const tag = navSlots.includes(v) ? '<em>바로가기</em>' : '';
    return `<button type="button" data-v="${v}" class="${cls}">${ICONS[v]}<span>${titles[v]}</span>${tag}</button>`;
  }).join('');
}
$('view-edit').addEventListener('click', e => {
  if (e.target.id === 'homeEdit') { homeEditing = !homeEditing; homeSlot = 0; renderEdit(); return; }
  const s = e.target.closest('button[data-slot]');
  if (s) { homeSlot = +s.dataset.slot; renderEdit(); return; }
  const b = e.target.closest('#homeGrid button[data-v]'); if (!b) return;
  if (homeEditing) {
    const v = b.dataset.v, old = navSlots.indexOf(v);
    if (old >= 0 && old !== homeSlot) navSlots[old] = navSlots[homeSlot];   // 이미 다른 칸에 있으면 서로 바꿔요
    navSlots[homeSlot] = v;
    saveNav(); renderTabs();
    homeSlot = (homeSlot + 1) % 4;   // 다음 칸으로 넘어가요
    renderEdit();
  } else showView(b.dataset.v);
});

// ---------- 홈: 오늘 한눈에 보기 ----------
// 새 기능은 D-day와 메모뿐이고, 나머지 칸은 있던 기록(할 일, 공부 타이머, 루틴)을 그대로 보여 줘요.
function greeting() { const h = new Date().getHours(); return h < 5 ? '좋은 밤이에요' : h < 12 ? '좋은 아침이에요' : h < 18 ? '좋은 오후예요' : '좋은 저녁이에요'; }
// 이번 주 월요일 ~ 일요일 날짜
function weekDates() { const off = (new Date().getDay() + 6) % 7, mon = addDays(today(), -off); return [0, 1, 2, 3, 4, 5, 6].map(i => addDays(mon, i)); }
const HOME_TODOS = 3;   // 홈에는 할 일을 3개까지만 (한 화면에 다 들어가게)
const dLabel = date => { const n = Math.round((parse(date) - parse(today())) / 86400000); return n === 0 ? 'D-DAY' : n > 0 ? `D-${n}` : `D+${-n}`; };
// 가장 가까운 D-day: 아직 안 온 것 중 제일 빠른 것, 없으면 가장 최근에 지난 것
function nextDday() {
  const t = today(), L = [...settings.ddays].sort((a, b) => a.date.localeCompare(b.date));
  return L.find(d => d.date >= t) || L[L.length - 1] || null;
}
const lastSubject = () => { const S = store.data.study; return store.data.timer?.subject || (S.length ? S[S.length - 1].subject || '' : ''); };
function renderHome() {
  const t = today(), W = weekDates();
  // 1) 오늘 할 일: 오늘 날짜 + 밀린 일. 안 한 일이 먼저
  const todos = store.data.todos.filter(x => x.date === t || (!x.done && x.date < t))
    .sort((a, b) => a.done - b.done || a.date.localeCompare(b.date));
  const nDone = todos.filter(x => x.done).length, more = todos.length - HOME_TODOS;
  const todoRows = todos.slice(0, HOME_TODOS).map(x => `<li class="${x.done ? 'done' : ''}" data-id="${esc(x.id)}">
      <button class="check" data-hb="toggle" aria-label="완료 표시"></button><span class="txt">${esc(x.text)}</span>${x.date < t && !x.done ? '<span class="meta">밀림</span>' : ''}</li>`).join('');
  // 2) 집중 타이머 = 공부 타이머
  const tm = store.data.timer, subj = lastSubject();
  // 3) D-day
  const dd = nextDday();
  // 4) 이번 주 완료율: 날짜마다 (완료한 할 일 ÷ 그날 할 일)
  let wDone = 0, wAll = 0;
  const bars = W.map(d => {
    const L = store.data.todos.filter(x => x.date === d), k = L.filter(x => x.done).length;
    wDone += k; wAll += L.length;
    const r = L.length ? k / L.length : 0;
    return `<span class="${d === t ? 'now' : ''}${d > t ? ' later' : ''}" title="${md(d)} ${L.length ? Math.round(r * 100) + '%' : '할 일 없음'}"><i style="--h:${Math.max(r * 100, 6)}%;opacity:${L.length ? 1 : .25}"></i><em>${'월화수목금토일'[W.indexOf(d)]}</em></span>`;
  }).join('');
  // 5) 습관 = 루틴. 칸이 진할수록 그날 단계를 많이 한 거예요 (이 기기 기록)
  const log = rtLogGet(), run = rtLoad();
  const todayFrac = rt => { const st = run.r[rt.name]?.st || {}; return rt.steps.length ? rt.steps.filter(x => st[x.t] === 'd').length / rt.steps.length : 0; };
  const habits = settings.routines.slice(0, 3).map(rt => `<div class="hb"><span>${esc(rt.name)}</span>${W.map(d => {
      const f = d === t ? todayFrac(rt) : d < t ? (log[d]?.[rt.name] || 0) : 0;
      return `<i class="${f >= 1 ? 'full' : f > 0 ? 'part' : ''}"></i>`;
    }).join('')}</div>`).join('');
  // 6) 메모: 가장 최근 메모 + 바로 적기
  const memos = store.data.notes.filter(x => x.area === 'memo').sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
  const last = memos[0];

  $('bento').innerHTML = `
    <div class="bn wide bn-todo">
      <button type="button" class="bnhead" data-go="todo"><b>오늘 할 일</b><span class="meta">${nDone} / ${todos.length} 완료${more > 0 ? ` · ${more}개 더` : ''} ›</span></button>
      <ul class="bnlist">${todoRows || '<li class="empty">오늘 할 일이 없어요. 눌러서 추가해요</li>'}</ul>
    </div>
    <div class="bn bn-timer ${tm ? 'on' : ''}">
      <button type="button" class="bnhead" data-go="study"><b>집중 타이머</b><span>›</span></button>
      <p class="bnclock ${tm?.pausedAt ? 'paused' : ''}" id="bnClock">00:00:00</p>
      <div class="bnrow"><button class="btn" type="button" data-hb="timer">${tm ? '끝' : '시작'}</button><span class="meta">${tm?.pausedAt ? '휴식 중' : esc(subj) || '공부'}</span></div>
    </div>
    <button type="button" class="bn bn-dday" data-hb="dday">
      <b>${dd ? esc(dd.name) + '까지' : 'D-day'}</b>
      <span class="big">${dd ? dLabel(dd.date) : '+ 추가'}</span>
      <span class="meta">${dd ? pretty(dd.date) + (settings.ddays.length > 1 ? ` · 외 ${settings.ddays.length - 1}개` : '') : '시험, 전역, 약속...'}</span>
    </button>
    <button type="button" class="bn bn-rate" data-go="todo">
      <span class="bnhead"><b>이번 주 완료율</b><span class="meta">${wAll ? Math.round(wDone / wAll * 100) + '%' : '-'}</span></span>
      <span class="wbars">${bars}</span>
    </button>
    <button type="button" class="bn bn-habit" data-go="routine">
      <span class="bnhead"><b>습관</b><span class="meta">루틴 ›</span></span>
      <span class="hbs">${habits || '<span class="meta">루틴 탭에서 만들어요</span>'}</span>
    </button>
    <form class="bn wide bn-memo" id="bnMemo">
      <button type="button" class="bnhead" data-go="memo"><b>메모</b><span class="meta">${memos.length ? `생각 탭에 ${memos.length}개 ›` : '생각 탭에 쌓여요 ›'}</span></button>
      ${last ? `<p class="bnmemo">${esc(last.body)}</p>` : ''}
      <div class="bnrow"><input id="bnMemoText" placeholder="떠오른 걸 적어요" autocomplete="off" aria-label="메모"><button class="btn primary" type="submit">적기</button></div>
    </form>`;
  updateClock();
}
$('bento').addEventListener('click', e => {
  const h = e.target.closest('[data-hb]');
  if (h) {
    const k = h.dataset.hb;
    if (k === 'toggle') {
      const id = h.closest('li[data-id]').dataset.id, x = store.data.todos.find(x => x.id === id);
      store.update('todos', id, { done: !x.done }); if (!x.done) toast('완료!');
    }
    if (k === 'timer') toggleStudy(lastSubject());
    if (k === 'dday') return openDday();
    return renderHome();
  }
  const g = e.target.closest('[data-go]'); if (!g) return;
  if (g.dataset.go === 'memo') { thArea = 'memo'; thEdit = ''; return showView('think'); }
  showView(g.dataset.go);
});
$('bento').addEventListener('submit', e => {
  e.preventDefault();
  const body = $('bnMemoText').value.trim(); if (!body) return;
  store.add('notes', { area: 'memo', topic: MEMO_TOPIC, body, updated_at: new Date().toISOString() });
  renderHome(); toast('적었어요. 생각 탭 "메모"에도 있어요');
});

// D-day 편집 (계정에 저장돼서 모든 기기가 같아요)
function renderDday() {
  const L = [...settings.ddays].sort((a, b) => a.date.localeCompare(b.date));
  $('ddayList').innerHTML = L.length ? L.map(d => `<li data-i="${settings.ddays.indexOf(d)}"><span class="main"><span class="txt">${esc(d.name)}</span><span class="meta">${pretty(d.date)}</span></span>
      <b class="dd">${dLabel(d.date)}</b><button class="del" type="button" data-dd="del" aria-label="삭제">×</button></li>`).join('')
    : '<li class="empty">아직 D-day가 없어요</li>';
}
function openDday() { $('ddayDate').value = ''; renderDday(); $('ddayView').hidden = false; }
function closeDday() { $('ddayView').hidden = true; if (currentView === 'home') renderHome(); }
$('ddayClose').addEventListener('click', closeDday);
$('ddayView').addEventListener('click', e => {
  if (e.target === $('ddayView')) return closeDday();
  const b = e.target.closest('[data-dd="del"]'); if (!b) return;
  settings.ddays.splice(+b.closest('li').dataset.i, 1); saveSettings(); renderDday(); toast('삭제했어요');
});
$('ddayForm').addEventListener('submit', e => {
  e.preventDefault();
  const name = $('ddayName').value.trim(), date = $('ddayDate').value; if (!name || !date) return;
  settings.ddays.push({ name, date }); saveSettings();
  $('ddayName').value = ''; renderDday(); toast('추가했어요');
});

function showView(v) {
  currentView = v;
  document.querySelectorAll('.view').forEach(s => s.hidden = s.id !== 'view-' + v);
  markTabs();
  $('viewTitle').textContent = v === 'home' ? greeting() : titles[v];
  document.querySelector('.top').classList.toggle('compact', v === 'home');   // 홈은 머리띠를 조금 작게 (한 화면에 다 보이게)
  render[v]();
  try { localStorage.setItem('planner.tab', v); } catch (e) {}
}

// ---------- 3-1) 할 일 ----------
let todoFilter = 'today', todoOpenDay = '';
let doneMonth = new Date(); doneMonth.setDate(1);   // 완료함 달력에서 보고 있는 달
let doneSort = localStorage.getItem('planner.doneSort') || 'new';   // 완료함 목록 순서: 'new' 최신순, 'old' 오래된순 (이 기기에만 저장)
// 완료함 달력: 완료한 일이 있는 날에 개수를 작게 표시, 누르면 아래 목록에서 그날이 펼쳐져요
function renderDoneCal(items) {
  const y = doneMonth.getFullYear(), m = doneMonth.getMonth(), t = today();
  const cnt = {}; items.forEach(x => cnt[x.date] = (cnt[x.date] || 0) + 1);
  const start = new Date(y, m, 1 - new Date(y, m, 1).getDay());
  let days = '';
  for (let i = 0; i < 42; i++) {
    const d = new Date(start); d.setDate(start.getDate() + i);
    const s = ymd(d), n = cnt[s] || 0;
    const cls = [d.getMonth() !== m && 'out', s === t && 'is-today', s === todoOpenDay && 'sel', n && 'has'].filter(Boolean).join(' ');
    days += `<button type="button" class="${cls}" data-dday="${s}"><span>${d.getDate()}</span><span class="dn">${n ? n : ''}</span></button>`;
  }
  $('doneCal').innerHTML = `<div class="donecal">
    <div class="calhead"><h2>${y}년 ${m + 1}월</h2><span>
      <button type="button" class="btn ghost" data-dm="-1" aria-label="이전 달">‹</button>
      <button type="button" class="btn ghost" data-dm="1" aria-label="다음 달">›</button></span></div>
    <div class="grid week"><span>일</span><span>월</span><span>화</span><span>수</span><span>목</span><span>금</span><span>토</span></div>
    <div class="grid days">${days}</div></div>
    <div class="chips sortchips"><button type="button" data-ds="new" class="${doneSort === 'new' ? 'on' : ''}">최신순</button><button type="button" data-ds="old" class="${doneSort === 'old' ? 'on' : ''}">오래된순</button></div>`;
}
$('doneCal').addEventListener('click', e => {
  const so = e.target.closest('[data-ds]');
  if (so) { doneSort = so.dataset.ds; try { localStorage.setItem('planner.doneSort', doneSort); } catch (er) {} return renderTodo(); }
  const mv = e.target.closest('[data-dm]');
  if (mv) { doneMonth.setMonth(doneMonth.getMonth() + +mv.dataset.dm); todoOpenDay = ''; return renderTodo(); }
  const b = e.target.closest('[data-dday]'); if (!b) return;
  const d = b.dataset.dday;
  if (b.classList.contains('out')) { doneMonth = parse(d); doneMonth.setDate(1); }
  todoOpenDay = todoOpenDay === d ? '' : d;
  renderTodo();
  const row = $('todoList').querySelector(`[data-day="${d}"]`);
  if (row && todoOpenDay) row.scrollIntoView({ block: 'start', behavior: 'smooth' });
});   // todoOpenDay = 완료함에서 펼친 날짜
// 할 일 분류 고르기 ('' = 분류 없음)
let todoCat = '';
function renderTodoCats() {
  $('todoCats').innerHTML = `<button type="button" data-tc="" class="${todoCat === '' ? 'on' : ''}">분류 없음</button>`
    + settings.cats.map(c => `<button type="button" data-tc="${esc(c.name)}" class="${c.name === todoCat ? 'on' : ''}"><i style="background:${safeColor(c.color)}"></i>${esc(c.name)}</button>`).join('')
    + '<button type="button" class="catedit" data-catedit="1">편집</button>';
}
$('todoCats').addEventListener('click', e => { if (e.target.closest('[data-catedit]')) return openCatEdit(); const b = e.target.closest('[data-tc]'); if (b) { todoCat = b.dataset.tc; renderTodoCats(); } });
function renderTodo() {
  renderTodoCats();
  const t = today();
  let items = store.data.todos;
  if (todoFilter === 'today') items = items.filter(x => !x.done && x.date <= t); // 오늘 + 밀린 일
  if (todoFilter === 'all') items = items.filter(x => !x.done);
  if (todoFilter === 'done') items = items.filter(x => x.done);
  items = [...items].sort((a, b) => a.date.localeCompare(b.date));
  const row = x => `
    <li class="${x.done ? 'done' : ''}" data-id="${esc(x.id)}">
      <button class="check" data-act="toggle" aria-label="완료 표시"></button>
      <button type="button" class="main tmain" data-act="memo" aria-label="메모 쓰기"><span class="txt">${esc(x.text)}</span>
        <span class="meta">${x.date < t && !x.done ? '밀림 · ' : ''}${pretty(x.date)}</span>
        ${x.memo ? `<span class="tmemo">${esc(x.memo)}</span>` : ''}</button>
      ${catBtn('todos', x)}
      <button class="del" data-act="del" aria-label="삭제">×</button>
    </li>`;
  $('doneCal').hidden = todoFilter !== 'done';
  if (todoFilter === 'done') renderDoneCal(items);
  if (todoFilter === 'done' && items.length) {
    // 완료함: 달력에서 보고 있는 달만, 최신순(31일 → 1일) 또는 오래된순(1일 → 31일)
    // 날짜마다 요약 한 줄 ("공부 2 · 운동 1", 오른쪽에 개수), 누르면 그날 완료한 일이 펼쳐져요
    const ym = ymd(doneMonth).slice(0, 7);
    const dates = [...new Set(items.map(x => x.date))].filter(d => d.slice(0, 7) === ym).sort();
    if (doneSort === 'new') dates.reverse();
    // 달력이나 목록에서 누른 날짜는 맨 위로 올려서 펼쳐 보여 줘요
    const oi = dates.indexOf(todoOpenDay);
    if (oi > 0) dates.unshift(dates.splice(oi, 1)[0]);
    if (!dates.length) { $('todoList').innerHTML = '<li class="empty">이 달에 완료한 일이 없어요</li>'; return; }
    $('todoList').innerHTML = dates.map(d => {
      const list = items.filter(x => x.date === d), open = todoOpenDay === d;
      const cnt = {};
      list.forEach(x => { const k = x.cat || '분류 없음'; cnt[k] = (cnt[k] || 0) + 1; });
      const cats = Object.entries(cnt).map(([k, n]) => `${esc(k)} ${n}`).join(' · ');
      return `<li class="dayrow ${open ? 'open' : ''}"><button type="button" class="dayhead2" data-day="${d}" aria-expanded="${open}">
          <span class="main"><b>${pretty(d)}${d === t ? ' · 오늘' : ''}</b><span class="meta">${cats}</span></span>
          <span class="tot">${list.length}개</span><span class="chev">›</span></button></li>`
        + (open ? list.map(row).join('') : '');
    }).join('');
    return;
  }
  $('todoList').innerHTML = items.length ? items.map(row).join('') : `<li class="empty">${todoFilter === 'done' ? '아직 완료한 일이 없어요' : '할 일이 없어요. 위에서 추가해 보세요'}</li>`;
}
$('todoForm').addEventListener('submit', e => {
  e.preventDefault();
  const text = $('todoText').value.trim();
  if (!text) return;
  const cat = settings.cats.find(c => c.name === todoCat);
  store.add('todos', { text, date: $('todoDate').value || today(), done: false, cat: cat ? cat.name : null, color: cat ? cat.color : null });
  $('todoText').value = '';
  renderTodo(); toast('추가했어요');
});
$('todoList').addEventListener('click', e => {
  const dh = e.target.closest('[data-day]');
  if (dh) {   // 완료함에서는 누른 날짜가 맨 위로 올라가니, 그 줄이 보이게 스크롤해요
    todoOpenDay = todoOpenDay === dh.dataset.day ? '' : dh.dataset.day; renderTodo();
    const row = todoOpenDay && $('todoList').querySelector(`[data-day="${todoOpenDay}"]`);
    if (row) row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    return;
  }
  const btn = e.target.closest('button'); const li = e.target.closest('li[data-id]');
  if (!btn || !li) return;
  const id = li.dataset.id;
  if (btn.dataset.act === 'memo') return openMemo(id);
  if (btn.dataset.act === 'toggle') {
    const x = store.data.todos.find(x => x.id === id); store.update('todos', id, { done: !x.done });
    if (x.done && !x.memo) toast('완료! 글자를 누르면 메모를 쓸 수 있어요');
  }
  if (btn.dataset.act === 'del') { store.remove('todos', id); toast('삭제했어요'); }
  renderTodo();
});
$('todoFilter').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  todoFilter = b.dataset.f;
  document.querySelectorAll('#todoFilter button').forEach(x => x.classList.toggle('on', x === b));
  renderTodo();
});

// ---------- 3-2) 캘린더 ----------
let calMonth = new Date(); calMonth.setDate(1);
let selDay = today();
// 보기 방식: 'day'(일) / 'week'(주, 기본) / 'month'(월). 이 기기에만 기억해요
const CALMODE_KEY = 'planner.calMode';
let calMode = (() => { try { return localStorage.getItem(CALMODE_KEY) || 'week'; } catch (e) { return 'week'; } })();
if (!['day', 'week', 'month'].includes(calMode)) calMode = 'week';
function renderCal() {
  $('calMode').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.m === calMode));
  $('calMonthBox').hidden = calMode !== 'month';
  $('calTimeBox').hidden = calMode === 'month';
  $('prevMonth').setAttribute('aria-label', { day: '전날', week: '지난주', month: '지난달' }[calMode]);
  $('nextMonth').setAttribute('aria-label', { day: '다음 날', week: '다음 주', month: '다음 달' }[calMode]);
  if (calMode !== 'month') { renderTimeBlocks(); renderDay(); return; }
  const y = calMonth.getFullYear(), m = calMonth.getMonth();
  $('monthLabel').textContent = `${y}년 ${m + 1}월`;
  const start = new Date(y, m, 1 - new Date(y, m, 1).getDay()); // 달력 첫 칸(일요일)
  const has = (kind, d) => store.data[kind].some(x => x.date === d);
  let html = '';
  for (let i = 0; i < 42; i++) {
    const d = new Date(start); d.setDate(start.getDate() + i);
    const s = ymd(d);
    const cls = [d.getMonth() !== m && 'out', s === today() && 'is-today', s === selDay && 'sel'].filter(Boolean).join(' ');
    const evs = store.data.events.filter(x => x.date === s).slice(0, 3);
    html += `<button class="${cls}" data-d="${s}"><span class="evbars">${evs.map(x => `<i style="background:${safeColor(x.color)}"></i>`).join('')}</span><span>${d.getDate()}</span><span class="dots">${has('todos', s) ? '<i class="dot t"></i>' : ''}${has('workouts', s) ? '<i class="dot w"></i>' : ''}${has('study', s) ? '<i class="dot s"></i>' : ''}</span></button>`;
  }
  $('calGrid').innerHTML = html;
  renderDay();
}
function renderDay() {
  const d = selDay, D = store.data;
  const todos = D.todos.filter(x => x.date === d);
  const gym = D.workouts.filter(x => x.date === d);
  const st = D.study.filter(x => x.date === d);
  const total = st.reduce((a, x) => a + x.minutes, 0);
  const evs = D.events.filter(x => x.date === d).sort((a, b) => (a.time || '99').localeCompare(b.time || '99'));
  $('evDay').textContent = pretty(d);
  if (!settings.cats.some(c => c.name === evCat)) evCat = settings.cats[0].name;
  $('evCats').innerHTML = settings.cats.map(c => `<button type="button" data-cat="${esc(c.name)}" class="${c.name === evCat ? 'on' : ''}"><i style="background:${safeColor(c.color)}"></i>${esc(c.name)}</button>`).join('')
    + '<button type="button" class="catedit" data-catedit="1">편집</button>';
  // 일정과 할 일을 분류(색)별로 묶어요. 분류 순서는 설정의 순서, 분류 없는 할 일은 맨 아래 "분류 없음"
  const gymDone = new Set(gym.map(x => recPart(x))), linked = new Set();
  const catOf = x => x.cat || '';
  const names = [...new Set([...settings.cats.map(c => c.name), ...evs.map(catOf), ...todos.map(catOf)])]
    .filter(n => n && (evs.some(x => catOf(x) === n) || todos.some(x => catOf(x) === n)));
  if (todos.some(x => !x.cat) || evs.some(x => !x.cat)) names.push('');
  const colorOf = n => safeColor((settings.cats.find(c => c.name === n) || evs.concat(todos).find(x => x.cat === n) || {}).color);
  const groupsHtml = names.map(n => `<div class="catgrp" style="--c:${n ? colorOf(n) : 'var(--line)'}">
      <p class="cathead"><i></i>${n ? esc(n) : '분류 없음'}</p>
      ${evs.filter(x => catOf(x) === n).map(evLine).join('')}
      ${todos.filter(x => catOf(x) === n).map(x => todoLine(x, gym, gymDone, linked)).join('')}
    </div>`).join('');
  $('dayDetail').innerHTML = `<h3>${pretty(d)}</h3>
    ${groupsHtml}
    ${gymParts(gym.filter(x => !linked.has(recPart(x))), d)}
    ${total ? studyDay(st, total) : ''}
    ${!evs.length && !todos.length && !gym.length && !total ? '<p class="meta">기록이 없어요</p>' : ''}`;
}
const evLine = x => `<div class="ev" data-id="${esc(x.id)}">
      <span class="main">${x.time ? `<b>${esc(x.time)}${x.end_time ? '–' + esc(x.end_time) : ''}</b> ` : ''}${esc(x.title)} <span class="meta">${x.remind === -1 && x.notify_at ? ` · 알림 ${atLabel(x.notify_at)}` : x.remind != null ? ` · 알림 ${x.remind === 0 ? '정시' : x.remind >= 1440 ? '하루 전' : x.remind >= 60 ? (x.remind / 60) + '시간 전' : x.remind + '분 전'}` : ''}</span></span>
      ${catBtn('events', x)}<button class="del" type="button" aria-label="일정 지우기">×</button></div>`;
// ---------- 이미 만든 할 일·일정의 분류 바꾸기 ----------
// 줄 오른쪽의 작은 분류 버튼을 누르면 고르는 창이 떠요
const catBtn = (kind, x) => `<button type="button" class="catbtn" data-pick="${kind}" data-pid="${esc(x.id)}" aria-label="분류 바꾸기">${x.cat
  ? `<i style="background:${safeColor(x.color)}"></i>${esc(x.cat)}` : '분류'}</button>`;
let picking = null;   // { kind, id }
function openPick(kind, id) {
  picking = { kind, id };
  const x = store.data[kind].find(x => x.id === id); if (!x) return;
  $('pickTitle').textContent = `"${kind === 'todos' ? x.text : x.title}" 분류`;
  $('pickList').innerHTML = `<button type="button" data-pc="" class="${!x.cat ? 'on' : ''}"><i style="background:transparent;border:1px solid var(--line)"></i>분류 없음</button>`
    + settings.cats.map(c => `<button type="button" data-pc="${esc(c.name)}" class="${x.cat === c.name ? 'on' : ''}"><i style="background:${safeColor(c.color)}"></i>${esc(c.name)}</button>`).join('');
  $('pickView').hidden = false;
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-pick]'); if (!b) return;
  e.stopPropagation(); openPick(b.dataset.pick, b.dataset.pid);
}, true);   // true = 다른 클릭 동작(완료 체크 등)보다 먼저 처리
$('pickView').addEventListener('click', e => {
  if (e.target === $('pickView') || e.target.id === 'pickClose') { $('pickView').hidden = true; return; }
  const b = e.target.closest('[data-pc]'); if (!b || !picking) return;
  const c = settings.cats.find(c => c.name === b.dataset.pc);
  store.update(picking.kind, picking.id, { cat: c ? c.name : null, color: c ? c.color : null });
  $('pickView').hidden = true; picking = null;
  render[currentView](); toast('분류를 바꿨어요');
});
// 캘린더의 운동: 부위 이름만 버튼으로 보여주고, 누르면 그 부위의 종목과 세트가 펼쳐져요
// ---------- 할 일 메모 ----------
// 할 일 글자를 누르면 메모 화면이 열려요. 다 한 뒤에 "뭘 했는지" 자세히 적어 두는 용도예요.
let memoId = null;
function openMemo(id) {
  const x = store.data.todos.find(x => x.id === id); if (!x) return;
  memoId = id;
  $('memoTitle').textContent = x.text;
  $('memoMeta').textContent = `${pretty(x.date)}${x.done ? ' · 완료' : ''}${x.cat ? ' · ' + x.cat : ''}`;
  $('memoText').value = x.memo || '';
  $('memoDel').hidden = !x.memo;
  $('memoView').hidden = false;
  $('memoText').focus();
}
function closeMemo() { $('memoView').hidden = true; memoId = null; }
function saveMemo(text) {
  if (!memoId) return;
  const x = store.data.todos.find(x => x.id === memoId);
  const memo = text.trim() || null;
  if (x && (x.memo || null) !== memo) { store.update('todos', memoId, { memo }); toast(memo ? '메모를 저장했어요' : '메모를 지웠어요'); }
  closeMemo(); renderTodo(); if (currentView === 'cal') renderCal();
}
$('memoSave').addEventListener('click', () => saveMemo($('memoText').value));
$('memoDel').addEventListener('click', () => saveMemo(''));
$('memoView').addEventListener('click', e => { if (e.target === $('memoView') || e.target.id === 'memoClose') closeMemo(); });

let calOpenPart = '';
// 할 일 이름에 그날 운동한 부위 이름이 들어 있으면(예: "어깨 운동") 그 할 일과 운동을 하나로 묶어요.
// 할 일을 누르면 그 부위의 종목과 세트가 펼쳐지고, 아래 "운동" 줄에는 그 부위가 다시 나오지 않아요.
function todoLine(x, gym, gymDone, linked) {
  const part = [...gymDone].find(p => p !== '기타' && x.text.includes(p));
  const mark = `<span class="tmark">${x.done ? '✓' : '○'}</span> ${esc(x.text)}`;
  const memo = x.memo ? `<div class="tmemo cal">${esc(x.memo)}</div>` : '';
  if (!part) return `<div class="tline"><span class="main">${mark}</span>${catBtn('todos', x)}</div>${memo}`;
  linked.add(part);
  return `<div class="tline"><button type="button" class="todolink ${part === calOpenPart ? 'on' : ''}" data-gp="${esc(part)}">${mark}<span class="meta"> · 한 운동 보기</span><span class="chev">›</span></button>${catBtn('todos', x)}</div>
${memo}
    ${part === calOpenPart ? gymRecs(gym, part) : ''}`;
}
// 캘린더의 공부: 총 시간 줄을 누르면 과목별 시간이 펼쳐져요 (많이 한 과목부터)
let calStudyOpen = false;
function studyDay(st, total) {
  const subj = {};
  for (const x of st) (subj[x.subject || '공부'] ??= []).push(x);
  const rows = Object.entries(subj).map(([n, xs]) => [n, xs.reduce((a, x) => a + x.minutes, 0), xs]).sort((a, b) => b[1] - a[1]);
  return `<button type="button" class="todolink ${calStudyOpen ? 'on' : ''}" data-study="1"><i class="dot s"></i>&nbsp;공부 ${mins(total)}<span class="meta"> · 과목 ${rows.length}개</span><span class="chev">›</span></button>
    ${calStudyOpen ? `<div class="gymday">${rows.map(([n, m, xs]) => {
      const times = xs.filter(x => x.start_at).sort((a, b) => a.start_at < b.start_at ? -1 : 1).map(x => `${hm(x.start_at)}–${hm(x.end_at)}`);
      return `<div class="subjrow"><span class="main">${esc(n)}${times.length ? `<span class="meta">${times.join(', ')}</span>` : ''}</span><b>${mins(m)}</b>
        <span class="bar"><i style="width:${Math.round(m / total * 100)}%"></i></span></div>`;
    }).join('')}</div>` : ''}`;
}
const gymRecs = (gym, part) => dayOrder(gym.filter(x => recPart(x) === part)).map(x =>
  `<div class="gymday"><p>${recTitle(x)}${x.detail?.length ? '' : ' · ' + setsText(x)}</p>${setsLines(x)}</div>`).join('');
function gymParts(gym, d) {
  if (!gym.length) return '';
  const gt = gymTime(d);
  const order = settings.parts.map(p => p.name);
  const parts = [...new Set(gym.map(x => recPart(x)))].sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99));
  return `<div class="gymparts"><i class="dot w"></i><span class="meta">운동${gt ? ' ' + gt.label : ''}</span>
      ${parts.map(p => `<button type="button" data-gp="${esc(p)}" class="${p === calOpenPart ? 'on' : ''}">${esc(p)}</button>`).join('')}</div>
    ${parts.includes(calOpenPart) ? gymRecs(gym, calOpenPart) : ''}`;
}
$('dayDetail').addEventListener('click', e => {
  const b = e.target.closest('[data-gp]'); if (b) { calOpenPart = calOpenPart === b.dataset.gp ? '' : b.dataset.gp; renderDay(); }
  if (e.target.closest('[data-study]')) { calStudyOpen = !calStudyOpen; renderDay(); }
});
// 색 값이 '#' + 16진수 6자리일 때만 써요 (이상한 값이 화면을 망가뜨리지 않게)
const safeColor = c => /^#[0-9a-f]{6}$/i.test(c) ? c : '#8a8a8a';
let evCat = '';
// 직접 정한 알림 시각을 '12/13 08:30'처럼 보여주기
const atLabel = iso => { const d = new Date(iso); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
// "직접 정하기"를 고르면 날짜·시각 칸 보여주기 (처음 값: 일정 날짜와 시각)
$('evRemind').addEventListener('change', () => {
  const on = $('evRemind').value === 'custom';
  $('evAt').hidden = !on;
  if (on && !$('evAt').value) $('evAt').value = `${selDay}T${$('evTime').value || '09:00'}`;
});
$('evCats').addEventListener('click', e => { if (e.target.closest('[data-catedit]')) return openCatEdit(); const b = e.target.closest('[data-cat]'); if (b) { evCat = b.dataset.cat; renderDay(); } });
$('evForm').addEventListener('submit', e => {
  e.preventDefault();
  const cat = settings.cats.find(c => c.name === evCat) || settings.cats[0];
  const time = $('evTime').value || null;
  const end_time = time && $('evEnd').value ? $('evEnd').value : null;   // 끝 시간은 시작 시간이 있을 때만
  const rv = $('evRemind').value;
  let remind = rv === '' ? null : rv === 'custom' ? -1 : +rv;   // -1 = 직접 정한 시각
  // 알릴 시각 = 일정 시각(시간 없으면 오전 9시) - 미리 알릴 분
  let notify_at = null;
  if (remind === -1) {
    if (!$('evAt').value) return toast('알림 받을 날짜와 시각을 골라 주세요');
    notify_at = new Date($('evAt').value).toISOString();   // 'YYYY-MM-DDTHH:MM'은 내 폰 시간 기준으로 읽혀요
  } else if (remind !== null) {
    const [hh, mm] = (time || '09:00').split(':').map(Number);
    const at = parse(selDay); at.setHours(hh, mm - remind, 0, 0);
    notify_at = at.toISOString();   // 서버에는 세계 표준시로 저장 (시간대 헷갈림 방지)
  }
  // 이미 지난 시각이면 알림은 보내지 않아요
  const past = !notify_at || new Date(notify_at) < new Date();
  store.add('events', { title: $('evTitle').value.trim(), time, end_time, date: selDay, cat: cat.name, color: cat.color, remind, notify_at, notified: past });
  $('evTitle').value = ''; $('evTime').value = ''; $('evEnd').value = ''; $('evAt').value = '';
  renderCal(); toast('일정을 추가했어요');
});
$('dayDetail').addEventListener('click', e => {
  const ev = e.target.closest('.ev'); if (ev && e.target.closest('.del')) { store.remove('events', ev.dataset.id); renderCal(); }
});
$('calGrid').addEventListener('click', e => { const b = e.target.closest('button[data-d]'); if (b) { selDay = b.dataset.d; renderCal(); } });
// ‹ › 는 보기에 따라 하루 / 한 주 / 한 달씩 움직여요
function calMove(n) {
  if (calMode === 'month') { calMonth.setMonth(calMonth.getMonth() + n); return renderCal(); }
  const d = parse(selDay); d.setDate(d.getDate() + n * (calMode === 'week' ? 7 : 1));
  selDay = ymd(d); calMonth = new Date(d.getFullYear(), d.getMonth(), 1); renderCal();
}
$('prevMonth').addEventListener('click', () => calMove(-1));
$('nextMonth').addEventListener('click', () => calMove(1));
$('calMode').addEventListener('click', e => {
  const b = e.target.closest('[data-m]'); if (!b) return;
  calMode = b.dataset.m; try { localStorage.setItem(CALMODE_KEY, calMode); } catch (err) {}
  if (calMode === 'month') { const d = parse(selDay); calMonth = new Date(d.getFullYear(), d.getMonth(), 1); }
  renderCal();
});

// ---------- 3-2-1) 주·일 보기: 시간 칸에 블록 ----------
// 일정(시작~끝, 끝이 없으면 1시간), 공부 기록(시작~끝), 운동 시간을 요일 × 시간 칸에 블록으로 그려요.
// 폰에서도 7일이 한 화면에 들어가게 칸을 좁히고 글씨를 작게 해요. 블록을 누르면 전체 내용이 떠요.
const HOUR_PX = 44;   // 한 시간 높이
const monOf = s => { const d = parse(s); d.setDate(d.getDate() - (d.getDay() + 6) % 7); return d; };   // 그 주 월요일
const hNum = t => { const [h, m] = t.split(':').map(Number); return h + m / 60; };   // '09:30' → 9.5
const isoH = (iso, day) => { const d = new Date(iso); const off = Math.round((parse(ymd(d)) - parse(day)) / 864e5); return off * 24 + d.getHours() + d.getMinutes() / 60; };
const hLabel = h => `${String(Math.floor(h) % 24).padStart(2, '0')}:${String(Math.round(h % 1 * 60)).padStart(2, '0')}`;
// 이 날의 블록들 { kind, id, s, e(시), title, color }
function dayBlocks(d) {
  const D = store.data, out = [];
  for (const x of D.events) if (x.date === d && x.time) {
    const s = hNum(x.time); let e = x.end_time ? hNum(x.end_time) : s + 1;
    if (e <= s) e = s + 1;
    out.push({ kind: 'ev', id: x.id, s, e, title: x.title, color: safeColor(x.color) });
  }
  for (const x of D.study) if (x.date === d && x.start_at && x.end_at) {
    const s = isoH(x.start_at, d), e = isoH(x.end_at, d);
    if (e > s) out.push({ kind: 'st', id: x.id, s, e, title: x.subject || '공부' });
  }
  const g = gymTimeRec(d);
  if (g && g.start_at && g.end_at) {
    const s = isoH(g.start_at, d), e = isoH(g.end_at, d);
    const parts = [...new Set(D.workouts.filter(x => x.date === d).map(x => recPart(x)))];
    const named = parts.filter(p => p !== '기타');
    if (e > s) out.push({ kind: 'gy', id: d, s, e, title: named.length ? named.join('·') : '운동' });
  }
  // 겹치는 블록은 옆으로 나란히: 겹치는 묶음마다 줄(lane)을 나눠요
  out.sort((a, b) => a.s - b.s || b.e - a.e);
  let group = [], groupEnd = -1;
  const close = () => { const n = Math.max(...group.map(b => b.lane)) + 1; group.forEach(b => b.lanes = n); group = []; };
  for (const b of out) {
    if (group.length && b.s >= groupEnd) close();
    const lanes = []; group.forEach(x => { lanes[x.lane] = Math.max(lanes[x.lane] || 0, x.e); });
    b.lane = lanes.findIndex(end => end <= b.s); if (b.lane < 0) b.lane = lanes.length;
    group.push(b); groupEnd = Math.max(groupEnd, b.e);
  }
  if (group.length) close();
  return out;
}
// 배경색이 밝으면 검은 글씨, 어두우면 흰 글씨
const inkOn = c => { const n = parseInt(c.slice(1), 16); return ((n >> 16) * 299 + (n >> 8 & 255) * 587 + (n & 255) * 114) / 1000 > 150 ? '#000' : '#fff'; };
function renderTimeBlocks() {
  const days = [];
  if (calMode === 'day') days.push(selDay);
  else { const m = monOf(selDay); for (let i = 0; i < 7; i++) { const d = new Date(m); d.setDate(m.getDate() + i); days.push(ymd(d)); } }
  const a = parse(days[0]), b = parse(days[days.length - 1]);
  $('monthLabel').textContent = calMode === 'day' ? pretty(selDay)
    : `${a.getMonth() + 1}월 ${a.getDate()}일 – ${a.getMonth() === b.getMonth() ? '' : (b.getMonth() + 1) + '월 '}${b.getDate()}일`;
  const blocks = days.map(dayBlocks);
  const all = blocks.flat();
  // 보여줄 시간: 기본 8시~22시, 그 밖의 블록이 있으면 늘려요
  const h0 = Math.max(0, Math.min(8, ...all.map(x => Math.floor(x.s))));
  const h1 = Math.min(24, Math.max(22, ...all.map(x => Math.ceil(x.e))));
  const H = (h1 - h0) * HOUR_PX;
  // 시간 없는 일정은 위 "종일" 줄에
  const allDay = days.map(d => store.data.events.filter(x => x.date === d && !x.time));
  const has = (kind, d) => store.data[kind].some(x => x.date === d);
  const head = days.map(d => {
    const x = parse(d);
    const cls = [d === today() && 'is-today', d === selDay && calMode === 'week' && 'sel', x.getDay() === 0 && 'sun'].filter(Boolean).join(' ');
    return `<button type="button" class="tbday ${cls}" data-d="${d}"><span class="wd">${'일월화수목금토'[x.getDay()]}</span><b>${x.getDate()}</b><span class="dots">${has('todos', d) ? '<i class="dot t"></i>' : ''}</span></button>`;
  }).join('');
  const allRow = allDay.some(l => l.length) ? `<div class="tbrow tball"><span class="tbh">종일</span>${allDay.map(l =>
    `<div>${l.map(x => `<button type="button" class="blk k-ev" data-bk="ev" data-bid="${esc(x.id)}" style="--c:${safeColor(x.color)};--k:${inkOn(safeColor(x.color))}">${esc(x.title)}</button>`).join('')}</div>`).join('')}</div>` : '';
  let hours = '';
  for (let h = h0; h < h1; h += 2) hours += `<span style="top:${(h - h0) * HOUR_PX}px">${String(h).padStart(2, '0')}</span>`;
  const now = new Date(), nowH = now.getHours() + now.getMinutes() / 60;
  const cols = days.map((d, i) => `<div class="tbcol ${d === today() ? 'is-today' : ''}" data-d="${d}">${blocks[i].map(x => {
    const top = (x.s - h0) * HOUR_PX, ht = Math.max(18, (Math.min(x.e, h1) - x.s) * HOUR_PX - 2);
    const style = `top:${top}px;height:${ht}px;left:calc(${x.lane / x.lanes * 100}% + 1px);width:calc(${100 / x.lanes}% - 2px)` + (x.kind === 'ev' ? `;--c:${x.color};--k:${inkOn(x.color)}` : '');
    return `<button type="button" class="blk k-${x.kind}" data-bk="${x.kind}" data-bid="${esc(x.id)}" style="${style}"><span class="bt">${esc(x.title)}</span>${ht >= 34 && x.lanes === 1 ? `<span class="bm">${hLabel(x.s)}</span>` : ''}</button>`;
  }).join('')}${d === today() && nowH >= h0 && nowH < h1 ? `<i class="now" style="top:${(nowH - h0) * HOUR_PX}px"></i>` : ''}</div>`).join('');
  $('tbGrid').className = 'tb ' + calMode;
  $('tbGrid').innerHTML = `<div class="tbrow tbhead"><span class="tbh"></span>${head}</div>${allRow}
    <div class="tbrow tbbody" style="height:${H}px;--hp:${HOUR_PX}px"><span class="tbh">${hours}</span>${cols}</div>`;
}
$('tbGrid').addEventListener('click', e => {
  const blk = e.target.closest('[data-bk]');
  if (blk) return openBlock(blk.dataset.bk, blk.dataset.bid, blk.closest('[data-d]')?.dataset.d);
  const day = e.target.closest('.tbday');
  if (day) { selDay = day.dataset.d; if (calMode === 'week') renderCal(); }
});
// 블록 자세히 보기
function openBlock(kind, id, d) {
  const D = store.data; let title = '', body = '';
  const line = (k, v) => `<p class="blkline"><span class="meta">${k}</span>${v}</p>`;
  if (kind === 'ev') {
    const x = D.events.find(x => x.id === id); if (!x) return;
    d = x.date; title = x.title;
    body = line('날짜', pretty(x.date)) + line('시간', x.time ? `${esc(x.time)}${x.end_time ? ' – ' + esc(x.end_time) : ''}` : '종일')
      + (x.cat ? line('분류', `<i class="cdot" style="background:${safeColor(x.color)}"></i>${esc(x.cat)}`) : '')
      + `<button class="btn blkdel" type="button" data-evdel="${esc(x.id)}">일정 지우기</button>`;
  } else if (kind === 'st') {
    const x = D.study.find(x => x.id === id); if (!x) return;
    d = x.date; title = x.subject || '공부';
    body = line('날짜', pretty(x.date)) + line('시간', `${hm(x.start_at)} – ${hm(x.end_at)}`) + line('공부한 시간', mins(x.minutes))
      + (x.breaks?.length ? line('휴식', x.breaks.filter(b => b.s && b.e).map(b => `${hm(b.s)}–${hm(b.e)}`).join(', ') || `${x.breaks.length}번`) : '');
  } else {
    const gt = gymTime(id); d = id; title = '운동';
    const gym = D.workouts.filter(x => x.date === id);
    const parts = [...new Set(gym.map(x => recPart(x)))];
    body = line('날짜', pretty(id)) + (gt ? line('시간', gt.label) : '') + (parts.length ? line('부위', parts.map(esc).join(', ')) : '')
      + (gym.length ? line('종목', `${new Set(gym.map(x => x.name)).size}개 · ${gym.reduce((a, x) => a + (x.detail?.length || x.sets || 0), 0)}세트`) : '');
  }
  if (d && d !== selDay) { selDay = d; renderCal(); }
  $('blkTitle').textContent = title; $('blkBody').innerHTML = body; $('blkView').hidden = false;
}
$('blkView').addEventListener('click', e => {
  if (e.target === $('blkView') || e.target.id === 'blkClose') { $('blkView').hidden = true; return; }
  const del = e.target.closest('[data-evdel]');
  if (del) { store.remove('events', del.dataset.evdel); $('blkView').hidden = true; renderCal(); toast('일정을 지웠어요'); }
});

// ---------- 3-3) 운동 ----------
// 세트 입력 줄: 무게와 횟수를 세트마다 따로. 처음엔 3세트, "+ 세트 추가"는 바로 위 세트 값을 복사해요.
// 드롭세트: 한 세트 안에서 무게를 내려 가며 이어서 하는 것. 세트 줄의 "드롭"을 누르면 아래에 줄이 붙어요.
let setDraft = [1, 2, 3].map(() => ({ kg: '', reps: 10, drops: [] }));
const numIn = (v, f, label, extra = '') => `<input type="number" inputmode="${f === 'kg' ? 'decimal' : 'numeric'}" min="${f === 'kg' ? 0 : 1}" ${f === 'kg' ? 'step="any" placeholder="맨몸"' : ''} value="${esc(v)}" data-f="${f}" ${extra} aria-label="${label}">`;
function renderSets() {
  $('setRows').innerHTML = setDraft.map((d, i) => `<div class="setrow" data-i="${i}">
      <span class="setno">${i + 1}</span>
      ${numIn(d.kg, 'kg', `${i + 1}세트 무게`)}${numIn(d.reps, 'reps', `${i + 1}세트 횟수`)}
      <button class="drop" type="button" data-act="drop">드롭</button>
      <button class="del" type="button" data-act="del" aria-label="${i + 1}세트 빼기">×</button></div>
    ${d.drops.map((x, j) => `<div class="setrow droprow" data-i="${i}" data-j="${j}">
      <span class="setno">↳</span>
      ${numIn(x.kg, 'kg', `${i + 1}세트 드롭 ${j + 1} 무게`)}${numIn(x.reps, 'reps', `${i + 1}세트 드롭 ${j + 1} 횟수`)}
      <span></span>
      <button class="del" type="button" data-act="deldrop" aria-label="드롭 빼기">×</button></div>`).join('')}
    ${supName ? `<div class="setrow suprow" data-i="${i}" data-s="1">
      <span class="setno">+</span>
      ${numIn(d.skg ?? '', 'skg', `${i + 1}세트 ${supName} 무게`)}${numIn(d.sreps ?? 10, 'sreps', `${i + 1}세트 ${supName} 횟수`)}
      <span class="supname">${esc(supName)}</span><span></span></div>` : ''}`).join('');
}
// 슈퍼세트로 함께 할 두 번째 종목 (없으면 '')
let supName = '';
function renderSupSel() {
  $('supSel').innerHTML = `<option value="">슈퍼세트 없음 (한 종목만)</option>` + settings.parts.map(p =>
    `<optgroup label="${esc(p.name)}">${p.ex.filter(n => n !== gymEx).map(n => `<option value="${esc(n)}" ${n === supName ? 'selected' : ''}>+ ${esc(n)} (슈퍼세트)</option>`).join('')}</optgroup>`).join('');
}
$('supSel').addEventListener('change', () => { supName = $('supSel').value; renderSets(); renderGymPicked(); });
$('setRows').addEventListener('input', e => {
  const row = e.target.closest('.setrow'); if (!row) return;
  const set = setDraft[+row.dataset.i];
  (row.dataset.j != null ? set.drops[+row.dataset.j] : set)[e.target.dataset.f] = e.target.value;   // skg/sreps = 슈퍼세트 종목 칸
});
$('setRows').addEventListener('click', e => {
  const row = e.target.closest('.setrow'), b = e.target.closest('button'); if (!row || !b) return;
  const set = setDraft[+row.dataset.i];
  if (b.dataset.act === 'del') { if (setDraft.length === 1) return toast('세트는 하나 이상 있어야 해요'); setDraft.splice(+row.dataset.i, 1); }
  if (b.dataset.act === 'drop') {
    // 새 드롭 줄: 바로 앞 무게의 약 75%(2.5kg 단위)로 미리 채워 둬요
    const last = set.drops.length ? set.drops[set.drops.length - 1] : set;
    const kg = last.kg === '' ? '' : Math.max(0, Math.round(+last.kg * 0.75 / 2.5) * 2.5);
    set.drops.push({ kg, reps: last.reps });
  }
  if (b.dataset.act === 'deldrop') set.drops.splice(+row.dataset.j, 1);
  renderSets();
});
$('addSet').addEventListener('click', () => { setDraft.push(JSON.parse(JSON.stringify(setDraft[setDraft.length - 1]))); renderSets(); });
const toNum = d => ({ kg: d.kg === '' || d.kg == null ? null : +d.kg, reps: +d.reps });
const readSets = () => setDraft.filter(d => +d.reps > 0).map(d => {
  const out = toNum(d);
  const drops = d.drops.filter(x => +x.reps > 0).map(toNum);
  if (drops.length) out.drops = drops;
  // 슈퍼세트: 세트마다 두 번째 종목 이름·무게·횟수를 같이 저장
  if (supName && +(d.sreps ?? 10) > 0) out.sup = { name: supName, ...toNum({ kg: d.skg ?? '', reps: d.sreps ?? 10 }) };
  return out;
});
// 기록 제목: 슈퍼세트면 "벤치프레스 + 렛풀다운"
const recTitle = x => { const s = x.detail?.find(d => d.sup); return s ? `${esc(x.name)} + ${esc(s.sup.name)} <span class="tag">슈퍼세트</span>` : esc(x.name); };
// 기록을 글로: 새 방식 "60kg×10, 70kg×8" / 예전 방식 "3세트 × 10회 · 60kg"
// 새 방식 기록을 세트 순서대로 한 줄씩: "1세트  20kg×12", "2세트  30kg×4 → 25kg×8 드롭"
function setsLines(x) {
  if (!Array.isArray(x.detail) || !x.detail.length) return '';
  const one = d => `${d.kg != null ? d.kg + 'kg' : '맨몸'}×${d.reps}`;
  const short = n => esc(n.length > 6 ? n.slice(0, 6) + '…' : n);   // 줄이 길어지지 않게 이름 줄이기
  // 모든 세트의 무게·횟수가 같고 드롭·슈퍼세트가 없으면 한 줄로: "60kg×10 · 총 4세트"
  const d0 = x.detail[0];
  if (x.detail.every(d => d.kg === d0.kg && d.reps === d0.reps && !d.drops?.length && !d.sup))
    return `<ol class="setlines"><li><span>${esc(one(d0))} · <strong>총 ${x.detail.length}세트</strong></span></li></ol>`;
  return `<ol class="setlines">${x.detail.map((d, i) => `<li><b>${i + 1}세트</b><span>${d.sup ? short(x.name) + ' ' : ''}${[d, ...(d.drops || [])].map(one).map(esc).join(' → ')}${d.drops?.length ? ' <em>드롭</em>' : ''}${d.sup ? `<br>+ ${short(d.sup.name)} ${esc(one(d.sup))}` : ''}</span></li>`).join('')}</ol>`;
}
function setsText(x) {
  const one = d => `${d.kg != null ? d.kg + 'kg' : '맨몸'}×${d.reps}`;
  // 드롭세트는 화살표로 이어서: 80kg×6→60kg×6→40kg×8
  if (Array.isArray(x.detail) && x.detail.length) return x.detail.map(d => [d, ...(d.drops || [])].map(one).join('→')).join(', ');
  return `${x.sets}세트 × ${x.reps}회${x.kg ? ` · ${x.kg}kg` : ''}`;
}

// 부위(가슴/어깨/등...)와 그 안의 종목 목록은 설정(settings.parts)에 들어 있어요.
let gymPart = 0;        // 지금 고른 부위 (settings.parts 안의 순서 번호)
let gymEx = '';         // 지금 고른 종목 이름
let gymAll = false;     // 기록 목록: true면 전체, false면 고른 부위만
let addMode = '';       // 'ex' = 종목 추가 중, 'part' = 부위 추가 중
const partOf = name => (settings.parts.find(p => p.ex.includes(name)) || {}).name || '기타';
// 한 종목이 여러 부위에 들어 있을 수 있어요 (예: 덤벨 풀오버 → 가슴·어깨·등)
const partsOf = name => settings.parts.filter(p => p.ex.includes(name)).map(p => p.name);
// 기록 하나가 어느 부위 운동인지: 부위가 하나뿐인 종목이면 그 부위.
// 여러 부위에 든 종목은 기록할 때 고른 부위. 그게 없는 예전 기록이면 그날 함께 한 다른 운동의 부위를 따라가요 (바로 다음에 한 운동을 먼저 봐요).
// 예: 풀오버 → 사이드 레터럴 레이즈를 했으면 그날 풀오버는 어깨 운동
function recPart(x, name = x.name) {
  const cand = partsOf(name);
  // 기록할 때 고른 부위가 있으면 그 부위 (등에서 기록했으면 등 운동). 그 뒤로 옮기거나 지운 부위면 아래 방법으로 찾아요
  const picked = name === x.name && x.detail?.[0]?.part;
  if (picked && (cand.includes(picked) || (!cand.length && settings.parts.some(p => p.name === picked)))) return picked;
  if (cand.length < 2) return cand[0] || '기타';
  const day = dayOrder(store.data.workouts.filter(r => r.date === x.date));
  const i = day.indexOf(x);
  for (const r of [...day.slice(i + 1), ...day.slice(0, Math.max(i, 0)).reverse()]) {
    const ps = partsOf(r.name);
    if (ps.length === 1 && cand.includes(ps[0])) return ps[0];
  }
  return cand[0];
}

function renderGymPicked() {
  $('gymPicked').innerHTML = !gymEx ? '<span class="meta">위에서 종목을 골라 주세요</span>'
    : supName ? `${esc(gymEx)} + ${esc(supName)} <span class="meta">· 슈퍼세트</span>`
    : `${esc(gymEx)} <span class="meta">· ${esc(partsOf(gymEx).join('·') || partOf(gymEx))}</span>`;
}
function renderGym() {
  if (!$('setRows').children.length) renderSets();
  const parts = settings.parts;
  if (gymPart >= parts.length) gymPart = 0;
  const part = parts[gymPart];
  $('partChips').innerHTML = parts.map((p, i) =>
    `<button type="button" data-part="${i}" class="${i === gymPart ? 'on' : ''}">${esc(p.name)}</button>`).join('')
    + `<button type="button" class="small add-chip" data-add="part">+ 부위</button>`
    + `<button type="button" class="small" data-edit="1">편집</button>`;
  $('exStep').textContent = part ? `2. ${part.name} 종목 고르기` : '2. 종목 고르기';
  $('exChips').innerHTML = part ? part.ex.map(n =>
    `<button type="button" data-ex="${esc(n)}" class="${n === gymEx ? 'on' : ''}">${esc(n)}</button>`).join('')
    + `<button type="button" class="add-chip" data-add="ex">+ 종목</button>` : '';
  if (supName === gymEx) supName = '';
  renderGymPicked(); renderSupSel(); renderSets();
  // 기록 목록: 기본은 오늘 것만, "날짜별"이면 지난 기록을 날짜마다 묶어서 (최근 30일치)
  const all = store.data.workouts.filter(x => gymAll || !part || recPart(x) === part.name);
  const scope = gymAll || !part ? '전체 부위' : part.name;
  $('gymListTitle').textContent = gymMode === 'today' ? `오늘 기록 · ${scope}` : `날짜별 기록 · ${scope}`;
  $('gymAllBtn').textContent = gymAll ? `${part ? part.name : ''}만 보기` : '전체 부위';
  document.querySelectorAll('#gymMode button').forEach(b => b.classList.toggle('on', b.dataset.m === gymMode));
  const item = (x, i, arr) => `
    <li data-id="${esc(x.id)}"><span class="ordbtns">
        <button type="button" data-mv="-1" ${i === 0 ? 'disabled' : ''} aria-label="위로">▲</button>
        <button type="button" data-mv="1" ${i === arr.length - 1 ? 'disabled' : ''} aria-label="아래로">▼</button></span><span class="main">${gymAll ? `<span class="tag">${esc(recPart(x))}</span>` : ''}${recTitle(x)}
      ${x.detail?.length ? setsLines(x) : `<span class="meta">${setsText(x)}</span>`}</span>
      <button class="del" aria-label="삭제">×</button></li>`;
  if (gymMode === 'today') {
    const list = dayOrder(all.filter(x => x.date === today()));
    $('gymList').innerHTML = timeRow(today())
      + (list.length ? list.map(item).join('') : '<li class="empty">오늘 기록이 없어요. "날짜별"에서 지난 기록을 볼 수 있어요</li>');
  } else {
    const dates = [...new Set(all.map(x => x.date).concat(gymAll || !part ? store.data.gym_times.map(x => x.date) : []))].sort().reverse().slice(0, 30);
    // 날짜마다 요약 한 줄 ("가슴·어깨 · 4종목 12세트"), 누르면 그날 기록이 펼쳐져요
    $('gymList').innerHTML = dates.length ? dates.map(d => {
      const recs = dayOrder(all.filter(x => x.date === d));
      const parts = [...new Set(recs.map(x => recPart(x)))].join('·');
      const sets = recs.reduce((a, x) => a + (x.detail?.length || x.sets || 0), 0);
      const open = gymOpenDay === d, gt = gymTime(d);
      return `<li class="dayrow ${open ? 'open' : ''}"><button type="button" class="dayhead2" data-day="${d}">
          <span class="main"><b>${pretty(d)}${d === today() ? ' · 오늘' : ''}</b><span class="meta">${parts ? esc(parts) + ' 운동 · ' : ''}${recs.length}종목 ${sets}세트</span></span>
          <span class="tot">${gt ? gt.dur : ''}</span><span class="chev">›</span></button></li>`
        + (open ? timeRow(d) + recs.map(item).join('') : '');
    }).join('') : '<li class="empty">아직 기록이 없어요</li>';
  }
}
let gymMode = 'today', gymOpenDay = '';
// ---------- 운동 시간 (하루에 하나: 시작·끝 시각) ----------
// gym_times 표에 날짜마다 한 줄. 끝이 시작보다 이르면 자정을 넘긴 걸로 봐요.
const gymTimeRec = d => store.data.gym_times.find(x => x.date === d);
function gymTime(d) {
  const x = gymTimeRec(d); if (!x) return null;
  const m = Math.round((new Date(x.end_at) - new Date(x.start_at)) / 60000);
  return { dur: mins(m), label: `${hm(x.start_at)}–${hm(x.end_at)} · ${mins(m)}` };
}
function timeRow(d) {
  const x = gymTimeRec(d), gt = gymTime(d);
  return `<li class="gtime" data-date="${d}"><span class="gtl">운동 시간</span>
    <input type="time" data-gt="start" value="${x ? hm(x.start_at) : ''}" aria-label="운동 시작 시각">
    <span class="meta">~</span>
    <input type="time" data-gt="end" value="${x ? hm(x.end_at) : ''}" aria-label="운동 끝 시각">
    <span class="tot">${gt ? gt.dur : ''}</span>
    ${x ? '<button type="button" class="del" data-gtdel="1" aria-label="운동 시간 지우기">×</button>' : ''}</li>`;
}
// 시작·끝 칸을 둘 다 채우면 자동 저장 (이미 있으면 고쳐요)
$('gymList').addEventListener('change', e => {
  const li = e.target.closest('li.gtime'); if (!li) return;
  const d = li.dataset.date, v = k => li.querySelector(`[data-gt="${k}"]`).value;
  const r = timeRange(d, v('start'), v('end')); if (!r) return;
  const patch = { date: d, start_at: r.st.toISOString(), end_at: r.en.toISOString() };
  const x = gymTimeRec(d);
  if (x) store.update('gym_times', x.id, patch); else store.add('gym_times', patch);
  renderGym(); toast(`운동 시간 ${mins(r.minutes)} 저장했어요`);
});
$('gymMode').addEventListener('click', e => { const b = e.target.closest('[data-m]'); if (b) { gymMode = b.dataset.m; renderGym(); } });
function openAdd(mode) {
  addMode = mode;
  $('addForm').hidden = false;
  $('addInput').placeholder = mode === 'part' ? '새 부위 이름 (예: 하체)' : `${settings.parts[gymPart].name}에 넣을 종목 이름`;
  // 기록에는 있는데 목록에 없는 종목 (목록에서 사라졌던 종목을 눌러서 다시 넣기)
  const lost = mode !== 'ex' ? [] : [...new Set(store.data.workouts.map(x => x.name))].filter(n => !partsOf(n).length);
  $('lostEx').hidden = !lost.length;
  $('lostEx').innerHTML = '<span class="meta">사라진 종목 다시 넣기</span>' + lost.map(n => `<button type="button" data-lost="${esc(n)}">+ ${esc(n)}</button>`).join('');
  $('addInput').value = ''; $('addInput').focus();
}
$('lostEx').addEventListener('click', e => {
  const b = e.target.closest('[data-lost]'); if (!b) return;
  $('addInput').value = b.dataset.lost; $('addForm').requestSubmit();
});
$('partChips').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.edit) return openExMgr();   // 부위·종목 편집 화면 열기
  if (b.dataset.add) return openAdd('part');
  const i = +b.dataset.part;
  gymPart = i; gymEx = '';
  renderGym();
});
$('exChips').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.add) return openAdd('ex');
  const n = b.dataset.ex;
  gymEx = n;
  renderGym();
});
$('addForm').addEventListener('submit', e => {
  e.preventDefault();
  const name = $('addInput').value.trim(); if (!name) return;
  if (addMode === 'part') {
    if (settings.parts.some(p => p.name === name)) return toast('이미 있는 부위예요');
    settings.parts.push({ name, ex: [] }); gymPart = settings.parts.length - 1; gymEx = '';
  } else {
    const ex = settings.parts[gymPart].ex;
    if (ex.includes(name)) return toast('이미 있는 종목이에요');
    ex.push(name); gymEx = name;
  }
  saveSettings(); $('addForm').hidden = $('lostEx').hidden = true; renderGym(); toast('추가했어요');
});
$('gymAllBtn').addEventListener('click', () => { gymAll = !gymAll; renderGym(); });
$('gymForm').addEventListener('submit', e => {
  e.preventDefault();
  if (!gymEx) return toast('먼저 위에서 종목을 골라 주세요');
  const detail = readSets();
  if (!detail.length) return toast('횟수를 한 세트 이상 적어 주세요');
  const part = settings.parts[gymPart]?.name;
  if (part) detail[0].part = part;   // 어느 부위에서 기록했는지 (첫 세트에 같이 저장)
  // sets/reps/kg 칸은 예전 방식과 맞추려고 같이 저장해요 (세트 수, 첫 세트 횟수, 가장 무거운 무게)
  const kgs = detail.map(d => d.kg).filter(k => k != null);
  store.add('workouts', { name: gymEx, sets: detail.length, reps: detail[0].reps, kg: kgs.length ? Math.max(...kgs) : null, detail, date: $('gymDate').value || today() });
  renderGym(); toast(`${gymEx} 기록했어요`);
});
$('gymList').addEventListener('click', e => {
  if (e.target.closest('[data-gtdel]')) {
    const x = gymTimeRec(e.target.closest('li.gtime').dataset.date);
    if (x) { store.remove('gym_times', x.id); renderGym(); toast('운동 시간을 지웠어요'); }
    return;
  }
  const dh = e.target.closest('[data-day]');
  if (dh) { gymOpenDay = gymOpenDay === dh.dataset.day ? '' : dh.dataset.day; return renderGym(); }
  const li = e.target.closest('li[data-id]'); if (!li) return;
  if (e.target.closest('.del')) { store.remove('workouts', li.dataset.id); renderGym(); }
  const mv = e.target.closest('[data-mv]');
  if (mv) {
    // 화면에 보이는 바로 위/아래 기록과 자리를 바꿔요
    const lis = [...li.parentElement.querySelectorAll('li[data-id]')];
    const other = lis[lis.indexOf(li) + +mv.dataset.mv];
    if (other) moveWorkout(li.dataset.id, other.dataset.id);
    renderGym();
  }
});
// ---------- 하루 안에서 운동 순서 ----------
// 기본은 기록한 순서(먼저 한 운동이 위). ▲▼로 바꾸면 ord(순서 번호)에 저장해요.
const seq = x => store.data.workouts.length - store.data.workouts.indexOf(x);   // 먼저 기록한 것일수록 작은 수
const dayOrder = list => [...list].sort((a, b) => (a.ord ?? seq(a) * 1000) - (b.ord ?? seq(b) * 1000) || seq(a) - seq(b));
function moveWorkout(id, otherId) {
  const a = store.data.workouts.find(x => x.id === id), b = store.data.workouts.find(x => x.id === otherId);
  if (!a || !b || a.date !== b.date) return;
  const day = dayOrder(store.data.workouts.filter(x => x.date === a.date));
  const ia = day.indexOf(a), ib = day.indexOf(b);
  [day[ia], day[ib]] = [day[ib], day[ia]];
  day.forEach((x, i) => { if (x.ord !== i) store.update('workouts', x.id, { ord: i }); });   // 그날 기록 전체에 0,1,2… 번호
}

// ---------- 3-4) 공부 시간 ----------
// 타이머는 "시작한 시각"만 저장합니다. 앱을 닫았다 열어도 계속 흘러가요.
let tick;
const fmt = ms => { const s = Math.floor(ms / 1000); return [s / 3600, (s % 3600) / 60, s % 60].map(n => String(Math.floor(n)).padStart(2, '0')).join(':'); };
// 휴식: timer.breaks에 쉰 구간을 모아요. 쉬는 중이면 timer.pausedAt에 쉬기 시작한 시각.
const restMs = (t, now) => (t.breaks || []).reduce((a, b) => a + (b.e - b.s), 0) + (t.pausedAt ? now - t.pausedAt : 0);
function updateClock() {
  const t = store.data.timer, now = Date.now();
  $('clock').textContent = t ? fmt(now - t.start - restMs(t, now)) : '00:00:00';
  const hc = $('bnClock'); if (hc) hc.textContent = t ? fmt(now - t.start - restMs(t, now)) : '00:00:00';
  $('breakInfo').hidden = !(t && (t.pausedAt || t.breaks?.length));
  if (t && !$('breakInfo').hidden) $('breakInfo').textContent = t.pausedAt ? `휴식 중 ${fmt(now - t.pausedAt)} · 총 휴식 ${mins(Math.round(restMs(t, now) / 60000))}` : `휴식 ${t.breaks.length}번 · ${mins(Math.round(restMs(t, now) / 60000))}`;
}
function syncTimerUI() {
  const t = store.data.timer, on = !!t;
  $('timerBtn').textContent = on ? '공부 끝' : '공부 시작';
  $('timerBtn').classList.toggle('stop', on);
  $('breakBtn').hidden = !on;
  $('breakBtn').textContent = t?.pausedAt ? '다시 시작' : '휴식';
  $('breakBtn').classList.toggle('primary', !!t?.pausedAt);
  $('clock').classList.toggle('paused', !!t?.pausedAt);
  clearInterval(tick); if (on) tick = setInterval(updateClock, 1000);
  updateClock();
}
$('breakBtn').addEventListener('click', () => {
  const t = store.data.timer; if (!t) return;
  t.breaks ??= [];
  if (t.pausedAt) { t.breaks.push({ s: t.pausedAt, e: Date.now() }); t.pausedAt = null; toast('다시 공부 시작!'); }
  else { t.pausedAt = Date.now(); toast('휴식 시작. 쉬는 시간은 공부 시간에서 빠져요'); }
  store.save(); syncTimerUI();
});
$('timerBtn').addEventListener('click', () => toggleStudy($('studySubject').value.trim()));
// 공부 타이머 시작/끝 (공부 탭 버튼과 홈의 집중 타이머 칸이 같이 써요)
function toggleStudy(subject) {
  const t = store.data.timer;
  if (!t) {
    store.data.timer = { start: Date.now(), subject }; store.save();
  } else {
    const now = Date.now();
    if (t.pausedAt) { (t.breaks ??= []).push({ s: t.pausedAt, e: now }); t.pausedAt = null; }   // 쉬던 중에 끝내면 거기까지 휴식
    const minutes = Math.round((now - t.start - restMs(t, now)) / 60000);
    const breaks = (t.breaks || []).filter(b => b.e - b.s >= 60000).map(b => ({ s: new Date(b.s).toISOString(), e: new Date(b.e).toISOString() }));
    store.data.timer = null;
    // 시작·끝 시각도 함께 저장해서, 나중에 하루 중 언제 공부했는지 볼 수 있어요
    if (minutes >= 1) { store.add('study', { minutes, subject: t.subject || subject, date: ymd(new Date(t.start)), start_at: new Date(t.start).toISOString(), end_at: new Date(now).toISOString(), ...(breaks.length ? { breaks } : {}) }); toast(`${mins(minutes)} 기록했어요`); }
    else { store.save(); toast('1분 미만은 기록하지 않아요'); }
  }
  syncTimerUI(); if (currentView === 'study') renderStudy();
}
// 직접 추가: 날짜 + 시작 시각 + 끝 시각 → 공부한 분은 자동 계산
// 끝이 시작보다 이르면 자정을 넘긴 걸로 봐요 (예: 23:00 → 01:00 = 2시간)
function manualRange() { return withBreaks(timeRange($('studyDate').value || today(), $('studyStart').value, $('studyEnd').value), $('studyForm')); }
// ---------- 휴식 칸 (직접 추가·수정) ----------
// 휴식 한 줄 = 쉬기 시작 ~ 끝 시각. 공부 시작보다 이른 시각이면 다음 날로 봐요(자정 넘김).
const brkRow = (a = '', b = '') => `<div class="row brk"><span class="meta">휴식</span>
  <input type="time" data-bs value="${a}" aria-label="휴식 시작"><span class="meta">~</span>
  <input type="time" data-be value="${b}" aria-label="휴식 끝"><button type="button" class="del" data-delbrk="1" aria-label="휴식 지우기">×</button></div>`;
function withBreaks(r, box) {
  if (!r) return r;
  const at = v => { const d = new Date(r.st); const [h, m] = v.split(':').map(Number); d.setHours(h, m, 0, 0); if (d < r.st) d.setDate(d.getDate() + 1); return d; };
  const breaks = [];
  for (const row of box.querySelectorAll('.brk')) {
    const a = row.querySelector('[data-bs]').value, b = row.querySelector('[data-be]').value;
    if (!a || !b) continue;
    let s = at(a), e = at(b); if (e <= s) continue;
    s = new Date(Math.max(s, r.st)); e = new Date(Math.min(e, r.en)); if (e <= s) continue;   // 공부 시간 밖은 잘라요
    breaks.push({ s, e });
  }
  const rest = Math.round(breaks.reduce((a, b) => a + (b.e - b.s), 0) / 60000);
  return { ...r, rest, minutes: r.minutes - rest, breaks: breaks.map(b => ({ s: b.s.toISOString(), e: b.e.toISOString() })) };
}
const restOf = x => Math.round((x.breaks || []).reduce((a, b) => a + (new Date(b.e) - new Date(b.s)), 0) / 60000);
document.addEventListener('click', e => {
  const add = e.target.closest('[data-addbrk]');
  if (add) { add.previousElementSibling.insertAdjacentHTML('beforeend', brkRow()); add.previousElementSibling.lastElementChild.querySelector('input').focus(); }
  const del = e.target.closest('[data-delbrk]');
  if (del) { const f = del.closest('form'); del.closest('.brk').remove(); f.dispatchEvent(new Event('input', { bubbles: true })); }
});
function timeRange(date, a, b) {
  if (!a || !b) return null;
  const st = parse(date); const [ah, am] = a.split(':').map(Number); st.setHours(ah, am, 0, 0);
  const en = parse(date); const [bh, bm] = b.split(':').map(Number); en.setHours(bh, bm, 0, 0);
  if (en <= st) en.setDate(en.getDate() + 1);
  return { date, st, en, minutes: Math.round((en - st) / 60000) };
}
$('studyForm').addEventListener('input', () => {
  const r = manualRange();
  $('studyCalc').textContent = r ? `공부 시간: ${mins(r.minutes)}${r.rest ? ` (휴식 ${mins(r.rest)} 뺌)` : ''}${r.en.getDate() !== r.st.getDate() ? ' (다음 날까지)' : ''}` : '시작과 끝을 고르면 공부 시간이 계산돼요.';
});
$('studyForm').addEventListener('submit', e => {
  e.preventDefault();
  const r = manualRange(); if (!r) return toast('시작과 끝 시각을 골라 주세요');
  const subject = $('manualSubject').value.trim(); if (!subject) return toast('공부 이름을 적어 주세요');
  if (r.minutes < 1) return toast('휴식이 공부 시간보다 길어요');
  store.add('study', { minutes: r.minutes, subject, date: r.date, start_at: r.st.toISOString(), end_at: r.en.toISOString(), ...(r.breaks.length ? { breaks: r.breaks } : {}) });
  $('studyStart').value = ''; $('studyEnd').value = ''; $('studyBreaks').innerHTML = ''; $('studyCalc').textContent = '시작과 끝을 고르면 공부 시간이 계산돼요.';
  renderStudy(); toast(`${mins(r.minutes)} 추가했어요`);
});
let studyMode = 'today', studyOpenDay = '';
$('studyMode').addEventListener('click', e => { const b = e.target.closest('[data-m]'); if (b) { studyMode = b.dataset.m; renderStudy(); } });
// 목록: 머리줄을 누르면 펼치기/접기, 안쪽 × 는 그 한 번의 기록만 지우기
let openGroup = '';
// 기록 고치기: "수정"을 누르면 그 줄이 입력칸으로 바뀌어요 (공부 이름, 날짜, 시작·끝 시각)
let editId = '';
function editForm(x) {
  return `<form class="sedit" data-id="${esc(x.id)}">
    <input name="subject" value="${esc(x.subject || '')}" placeholder="공부 이름" list="subjects" required>
    <input name="date" type="date" value="${esc(x.date)}" required>
    <div class="row three"><label>시작<input name="start" type="time" value="${x.start_at ? hm(x.start_at) : ''}"></label>
      <label>끝<input name="end" type="time" value="${x.end_at ? hm(x.end_at) : ''}"></label>
      <label>또는 분<input name="minutes" type="number" inputmode="numeric" min="1" value="${x.minutes}"></label></div>
    <div class="brks">${(x.breaks || []).map(b => brkRow(hm(b.s), hm(b.e))).join('')}</div>
    <button class="btn addset" type="button" data-addbrk="1">+ 휴식 추가</button>
    <p class="meta">시작과 끝을 넣으면 시간은 자동 계산돼요 (휴식은 빼고). 비우면 "분" 값을 써요.</p>
    <div class="row"><button class="btn primary" type="submit">저장</button><button class="btn" type="button" data-cancel="1">취소</button></div>
  </form>`;
}
let renaming = null;
$('studyList').addEventListener('submit', e => {
  e.preventDefault();
  if (e.target.classList.contains('rnform')) {   // 묶음 이름 한꺼번에 바꾸기
    const to = e.target.elements.to.value.trim(); if (!to) return;
    const [d, subj] = e.target.dataset.key.split('|');
    store.data.study.filter(x => x.date === d && (x.subject || '공부') === subj).forEach(x => store.update('study', x.id, { subject: to }));
    if (!store.data.study.some(x => (x.subject || '공부') === subj)) moveNotes(['study'], subj, to);   // 그 과목 기록이 다 바뀌었으면 생각도 따라가요
    renaming = null; openGroup = d + '|' + to; renderStudy(); return toast('이름을 바꿨어요');
  }
  const f = e.target, id = f.dataset.id, v = n => f.elements[n].value.trim();
  if (!v('subject')) return toast('공부 이름을 적어 주세요');
  const patch = { subject: v('subject'), date: v('date') };
  const r = withBreaks(timeRange(patch.date, v('start'), v('end')), f);
  const had = store.data.study.find(x => x.id === id)?.breaks?.length;
  if (r) {
    if (r.minutes < 1) return toast('휴식이 공부 시간보다 길어요');
    Object.assign(patch, { minutes: r.minutes, start_at: r.st.toISOString(), end_at: r.en.toISOString() });
    if (r.breaks.length || had) patch.breaks = r.breaks.length ? r.breaks : null;   // 휴식 칸은 쓸 때만 보내요
  }
  else if (v('start') || v('end')) return toast('시작과 끝을 둘 다 넣거나 둘 다 비워 주세요');
  else if (+v('minutes') > 0) Object.assign(patch, { minutes: +v('minutes'), start_at: null, end_at: null }, had ? { breaks: null } : {});
  else return toast('시간을 넣어 주세요');
  store.update('study', id, patch);
  editId = ''; openGroup = patch.date + '|' + patch.subject;   // 고친 기록이 있는 묶음을 열어 둬요
  renderStudy(); toast('고쳤어요');
});
$('studyList').addEventListener('click', e => {
  const dh = e.target.closest('[data-day]');
  if (dh) { studyOpenDay = studyOpenDay === dh.dataset.day ? '' : dh.dataset.day; return renderStudy(); }
  if (e.target.closest('[data-cancel]')) { editId = ''; renaming = null; return renderStudy(); }
  const ed = e.target.closest('.sess .edit');
  if (ed) { editId = ed.closest('.sess').dataset.id; return renderStudy(); }
  const rn = e.target.closest('[data-rename]');
  if (rn) { const [d, subj] = rn.closest('.grp').dataset.key.split('|'); renaming = { d, subj }; return renderStudy(); }
  const del = e.target.closest('.sess .del');
  if (del) { store.remove('study', del.closest('.sess').dataset.id); return renderStudy(); }
  const tl = e.target.closest('[data-tl]');
  if (tl) {
    const k = tl.dataset.tl;
    if (k === 'fit') tlFit = true; if (k === 'all') tlFit = false;
    if (k === 'in') tlScale = Math.min(8, tlScale * 2); if (k === 'out') tlScale = Math.max(1, tlScale / 2);
    // 확대/축소할 때 보던 가운데 위치를 유지해요
    const w0 = document.querySelector('.tlwrap');
    const mid = w0 && (k === 'in' || k === 'out') ? (w0.scrollLeft + w0.clientWidth / 2) / w0.scrollWidth : 0;
    renderStudy();
    const w1 = document.querySelector('.tlwrap');
    if (w1 && mid) w1.scrollLeft = mid * w1.scrollWidth - w1.clientWidth / 2;
    return;
  }
  const head = e.target.closest('.grp-head');
  if (head) { const k = head.closest('.grp').dataset.key; openGroup = openGroup === k ? '' : k; renderStudy(); }
});
const hm = iso => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
// 시간 막대: 공부한 구간을 칠해요.
// 보기 방법 - 맞춤: 공부한 시간대만 크게 / 24시간: 하루 전체.  +/- 로 확대하고 옆으로 밀어서 봐요.
let tlFit = true, tlScale = 1;
function timeline(date, items) {
  const day0 = parse(date).getTime();
  const spans = items.filter(x => x.start_at && x.end_at).map(x => [
    Math.max(0, (new Date(x.start_at) - day0) / 60000), Math.min(1440, (new Date(x.end_at) - day0) / 60000), x
  ]).filter(([a, b]) => b > a);
  // 보여줄 범위(분): 맞춤이면 공부한 구간 앞뒤로 1시간 여유
  let from = 0, to = 1440;
  if (tlFit && spans.length) {
    from = Math.max(0, Math.floor(Math.min(...spans.map(s => s[0])) / 60) * 60 - 60);
    to = Math.min(1440, Math.ceil(Math.max(...spans.map(s => s[1])) / 60) * 60 + 60);
  }
  const span = to - from, pct = m => (m - from) / span * 100;
  const hours = span / 60, every = Math.max(1, Math.ceil(hours / (6 * tlScale)));   // 화면 한 폭에 눈금 글자 6개쯤
  let ticks = '', lines = '';
  for (let h = from / 60; h <= to / 60; h++) {
    if (h > from / 60 && h < to / 60) lines += `<b style="left:${pct(h * 60)}%"></b>`;
    if ((h - from / 60) % every === 0) ticks += `<span style="left:${pct(h * 60)}%">${h}시</span>`;
  }
  const blocks = spans.map(([a, b, x]) => `<i style="left:${pct(a)}%;width:${(b - a) / span * 100}%"><em>${hm(x.start_at)}</em></i>`).join('')
    // 휴식 구간은 회색 줄무늬로 덮어요
    + spans.flatMap(([, , x]) => (x.breaks || []).map(r => [Math.max(from, (new Date(r.s) - day0) / 60000), Math.min(to, (new Date(r.e) - day0) / 60000)]))
      .filter(([a, b]) => b > a).map(([a, b]) => `<u style="left:${pct(a)}%;width:${(b - a) / span * 100}%" title="휴식"></u>`).join('');
  return `<div class="tlctl">
      <button type="button" data-tl="fit" class="${tlFit ? 'on' : ''}">공부한 시간대</button>
      <button type="button" data-tl="all" class="${tlFit ? '' : 'on'}">24시간</button>
      <span class="sp"></span>
      <button type="button" data-tl="out" aria-label="축소" ${tlScale === 1 ? 'disabled' : ''}>−</button>
      <button type="button" data-tl="in" aria-label="확대" ${tlScale === 8 ? 'disabled' : ''}>+</button>
    </div>
    <div class="tlwrap"><div class="tlin" style="width:${tlScale * 100}%">
      <div class="tl" role="img" aria-label="하루 중 공부한 시간">${lines}${blocks}</div>
      <div class="ticks">${ticks}</div>
    </div></div>`;
}
function renderStudy() {
  const S = store.data.study, t = today();
  const sum = f => S.filter(f).reduce((a, x) => a + x.minutes, 0);
  const now = new Date(); const weekStart = ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay()));
  const monthStart = t.slice(0, 8) + '01';
  $('studyStats').innerHTML = [['오늘', sum(x => x.date === t)], ['이번 주', sum(x => x.date >= weekStart)], ['이번 달', sum(x => x.date >= monthStart)]]
    .map(([k, v]) => `<div><b>${mins(v)}</b><span>${k}</span></div>`).join('');
  $('subjects').innerHTML = [...new Set(S.map(x => x.subject).filter(Boolean))].map(n => `<option value="${esc(n)}">`).join('');
  // 같은 날 + 같은 과목끼리 묶기
  const groups = [];
  for (const x of S) {
    const key = x.date + '|' + (x.subject || '공부');
    let g = groups.find(g => g.key === key);
    if (!g) groups.push(g = { key, date: x.date, subject: x.subject || '공부', items: [] });
    g.items.push(x);
  }
  groups.sort((a, b) => b.date.localeCompare(a.date));
  // 기본은 오늘 것만, "날짜별"이면 최근 30일을 날짜 제목 아래로 묶어서
  document.querySelectorAll('#studyMode button').forEach(b => b.classList.toggle('on', b.dataset.m === studyMode));
  const dates = studyMode === 'today' ? [t] : [...new Set(groups.map(g => g.date))].slice(0, 30);
  const grpHtml = g => {
    const total = g.items.reduce((a, x) => a + x.minutes, 0);
    const open = g.key === openGroup;
    const sess = [...g.items].sort((a, b) => (a.start_at || 'z') < (b.start_at || 'z') ? -1 : 1);   // 시각 순, 시각 없는 건 맨 뒤
    return `<li class="grp ${open ? 'open' : ''}" data-key="${esc(g.key)}">
      <button class="grp-head" type="button" aria-expanded="${open}"><span class="main">${esc(g.subject)}
        <span class="meta">${g.items.length}번</span></span>
        <span class="tot">${mins(total)}</span><span class="chev">›</span></button>
      ${open ? `<div class="detail">${timeline(g.date, g.items)}
        ${sess.map(x => x.id === editId ? editForm(x) : `<div class="sess" data-id="${esc(x.id)}"><span class="main">${x.start_at ? `${hm(x.start_at)} – ${hm(x.end_at)}` : '<span class="meta">시각 기록 없음</span>'}${x.breaks?.length ? `<span class="meta rest">휴식 ${x.breaks.map(b => `${hm(b.s)}–${hm(b.e)}`).join(', ')} (${mins(restOf(x))})</span>` : ''}</span>
          <span>${mins(x.minutes)}</span><button class="edit" type="button" aria-label="이 기록 고치기">수정</button><button class="del" type="button" aria-label="이 기록 지우기">×</button></div>`).join('')}
        ${renaming && renaming.d + '|' + renaming.subj === g.key
          ? `<form class="row rnform" data-key="${esc(g.key)}"><input name="to" value="${esc(g.subject)}" list="subjects" required><button class="btn primary" type="submit">바꾸기</button><button class="btn" type="button" data-cancel="1">취소</button></form>`
          : `<button class="link" type="button" data-rename="1">이 날 "${esc(g.subject)}" 이름 한꺼번에 바꾸기</button>`}</div>` : ''}
    </li>`;
  };
  const html = dates.map(d => {
    const gs = groups.filter(g => g.date === d); if (!gs.length) return '';
    if (studyMode !== 'days') return gs.map(grpHtml).join('');
    // 날짜별: 요약 한 줄 ("공부 3시간 20분 · 과목 2개"), 누르면 과목별로 펼쳐져요
    const total = gs.reduce((a, g) => a + g.items.reduce((b, x) => b + x.minutes, 0), 0), open = studyOpenDay === d;
    return `<li class="dayrow ${open ? 'open' : ''}"><button type="button" class="dayhead2" data-day="${d}">
        <span class="main"><b>${pretty(d)}${d === t ? ' · 오늘' : ''}</b><span class="meta">${gs.map(g => esc(g.subject)).join('·')}</span></span>
        <span class="tot">${mins(total)}</span><span class="chev">›</span></button></li>` + (open ? gs.map(grpHtml).join('') : '');
  }).join('');
  $('studyList').innerHTML = html || (studyMode === 'today' && groups.length
    ? '<li class="empty">오늘 기록이 없어요. "날짜별"에서 지난 기록을 볼 수 있어요</li>'
    : '<li class="empty">타이머를 켜거나 직접 입력해 보세요</li>');
  syncTimerUI();
}

// ---------- 3-5) 통계 (운동·공부 기록으로 그래프) ----------
// 새 표는 없어요. 이미 있는 study / workouts / gym_times 기록을 세어서 그림만 그려요.
let statRange = 7;      // 7 = 1주(하루에 한 막대), 30 = 1달(하루에 한 막대), 365 = 1년(한 달에 한 막대)
let statBack = 0;       // 0 = 오늘까지, 1 = 그 전 기간, ...
let statSel = null;     // 누른 막대/점 { c: 어느 그래프, i: 몇 번째 }
let liftEx = '';        // 무게 변화를 볼 종목
const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return ymd(d); };
const md = s => { const d = parse(s); return `${d.getMonth() + 1}/${d.getDate()}`; };
// 한 세트(드롭 포함)의 볼륨 = 무게 × 횟수를 다 더한 것
const setVol = d => [d, ...(d.drops || [])].reduce((a, x) => a + (x.kg || 0) * (x.reps || 0), 0);
// 운동 기록 하나를 부위별 { 세트 수, 볼륨 }으로 나누기 (슈퍼세트의 두 번째 종목은 그 종목의 부위로)
function recParts(x) {
  const out = {};
  const add = (name, sets, vol) => { const p = recPart(x, name); (out[p] ??= { sets: 0, vol: 0 }); out[p].sets += sets; out[p].vol += vol; };
  if (Array.isArray(x.detail) && x.detail.length) {
    for (const d of x.detail) { add(x.name, 1, setVol(d)); if (d.sup) add(d.sup.name, 1, setVol(d.sup)); }
  } else add(x.name, x.sets || 0, (x.sets || 0) * (x.reps || 0) * (x.kg || 0));
  return out;
}
// 기간 안의 막대 칸 만들기: 7일·30일은 하루에 한 칸, 12주는 한 주에 한 칸
function statBuckets() {
  const out = [];
  if (statRange === 365) {   // 1년: 이번 달까지 12달, 달마다 한 칸
    const t = parse(today());
    for (let i = 11; i >= 0; i--) {
      const m = t.getMonth() - statBack * 12 - i;
      out.push({ from: ymd(new Date(t.getFullYear(), m, 1)), to: ymd(new Date(t.getFullYear(), m + 1, 0)), month: true });
    }
    return out;
  }
  const step = 1, n = statRange;
  const end = addDays(today(), -statBack * statRange);
  for (let i = n - 1; i >= 0; i--) { const to = addDays(end, -i * step); out.push({ from: addDays(to, -(step - 1)), to }); }
  return out;
}
const kgText = v => v >= 1000 ? `${(v / 1000).toFixed(1)}톤` : `${Math.round(v)}kg`;
// 막대 그래프. bars = [{ v: 값, tip: 눌렀을 때 글자, x: 아래 글자 }]
function barChart(c, title, sub, bars, fmt, hint) {
  const max = Math.max(...bars.map(b => b.v), 0);
  const sel = statSel?.c === c ? statSel.i : -1;
  return `<p class="ctitle">${title}<span class="meta">${sub}</span></p>
    <div class="cplot">${max ? `<div class="cmax"><span>${fmt(max)}</span></div>` : ''}
      <div class="cbars ${sel < 0 ? '' : 'has-sel'}">${bars.map((b, i) => `<button type="button" data-c="${c}" data-i="${i}" aria-label="${esc(b.tip)}"
        class="${b.v ? '' : 'zero'} ${i === sel ? 'sel' : ''}" style="--h:${max ? Math.max(b.v / max * 100, 3) : 0}%"><i></i></button>`).join('')}</div></div>
    <div class="cx">${bars.map(b => `<span>${b.x}</span>`).join('')}</div>
    <p class="readout ${sel < 0 ? 'hint' : ''}">${sel < 0 ? hint : esc(bars[sel].tip)}</p>`;
}
// 가로 막대 목록 (과목별, 부위별). 많은 것부터
const hbars = (rows, fmt) => `<div class="hbars">${rows.map(([n, v, meta]) => `<div class="subjrow"><span class="main">${esc(n)}${meta ? `<span class="meta">${meta}</span>` : ''}</span><b>${fmt(v)}</b>
  <span class="bar"><i style="width:${Math.round(v / rows[0][1] * 100)}%"></i></span></div>`).join('')}</div>`;

function renderStats() {
  document.querySelectorAll('#statRange button').forEach(b => b.classList.toggle('on', +b.dataset.r === statRange));
  const B = statBuckets(), from = B[0].from, to = B[B.length - 1].to, year = statRange === 365;
  const ymdS = d => `${parse(d).getFullYear()}/${md(d)}`;   // '2026/12/7'
  const ym = d => `${parse(d).getFullYear()}년 ${parse(d).getMonth() + 1}월`;
  $('statLabel').textContent = year ? (from.slice(0, 4) === to.slice(0, 4) ? `${ym(from)} ~ ${parse(to).getMonth() + 1}월` : `${ym(from)} ~ ${ym(to)}`)
    : `${ymdS(from)} ~ ${statBack === 0 ? '오늘' : ymdS(to)}`;
  $('statNext').disabled = statBack === 0;
  const inR = x => x.date >= from && x.date <= to;
  const xLabel = (b, i) => statRange === 7 ? '일월화수목금토'[parse(b.to).getDay()]
    : year ? (parse(b.from).getMonth() + 1) + ''
    : (i % 7 === (B.length - 1) % 7 ? md(b.to) : '');
  const tipDate = b => year ? `${parse(b.from).getFullYear()}년 ${parse(b.from).getMonth() + 1}월` : pretty(b.to);

  // 공부
  const S = store.data.study.filter(inR);
  const sTotal = S.reduce((a, x) => a + x.minutes, 0), sDays = new Set(S.map(x => x.date)).size;
  $('stStudyTiles').innerHTML = [['합계', mins(sTotal)], [year ? '한 달 평균' : '하루 평균', mins(Math.round(sTotal / B.length))], ['공부한 날', sDays + '일']]
    .map(([k, v]) => `<div><b>${v}</b><span>${k}</span></div>`).join('');
  const sBars = B.map((b, i) => { const v = S.filter(x => x.date >= b.from && x.date <= b.to).reduce((a, x) => a + x.minutes, 0);
    return { v, x: xLabel(b, i), tip: `${tipDate(b)} · 공부 ${v ? mins(v) : '없음'}` }; });
  $('stStudyChart').innerHTML = barChart('s', year ? '달마다 공부한 시간' : '날마다 공부한 시간', '', sBars, mins, '막대를 누르면 시간이 보여요');
  const subj = {};
  for (const x of S) subj[x.subject || '공부'] = (subj[x.subject || '공부'] || 0) + x.minutes;
  const sRows = Object.entries(subj).sort((a, b) => b[1] - a[1]).map(([n, v]) => [n, v, `${Math.round(v / sTotal * 100)}%`]);
  $('stSubjects').innerHTML = `<p class="ctitle">과목별</p>` + (sRows.length ? hbars(sRows, mins) : '<p class="meta">이 기간에 공부 기록이 없어요</p>');

  // 운동
  const W = store.data.workouts.filter(inR);
  const gDays = new Set(W.map(x => x.date).concat(store.data.gym_times.filter(inR).map(x => x.date)));
  const parts = {};
  for (const x of W) for (const [p, v] of Object.entries(recParts(x))) { (parts[p] ??= { sets: 0, vol: 0 }); parts[p].sets += v.sets; parts[p].vol += v.vol; }
  const tSets = Object.values(parts).reduce((a, v) => a + v.sets, 0), tVol = Object.values(parts).reduce((a, v) => a + v.vol, 0);
  $('stGymTiles').innerHTML = [['운동한 날', gDays.size + '일'], ['총 세트', tSets + '세트'], ['총 볼륨', kgText(tVol)]]
    .map(([k, v]) => `<div><b>${v}</b><span>${k}</span></div>`).join('');
  const gBars = B.map((b, i) => {
    const recs = W.filter(x => x.date >= b.from && x.date <= b.to);
    const v = recs.reduce((a, x) => a + Object.values(recParts(x)).reduce((s, p) => s + p.sets, 0), 0);
    const ps = [...new Set(recs.map(x => recPart(x)))].join('·');
    return { v, x: xLabel(b, i), tip: `${tipDate(b)} · ${v ? `${ps} ${v}세트` : '운동 없음'}` };
  });
  $('stGymChart').innerHTML = barChart('g', year ? '달마다 한 세트 수' : '날마다 한 세트 수', '', gBars, v => v + '세트', year ? '막대를 누르면 그 달에 한 부위가 보여요' : '막대를 누르면 그날 한 부위가 보여요');
  const order = settings.parts.map(p => p.name);
  const pRows = Object.entries(parts).sort((a, b) => b[1].sets - a[1].sets || (order.indexOf(a[0]) - order.indexOf(b[0])))
    .map(([n, v]) => [n, v.sets, v.vol ? '볼륨 ' + kgText(v.vol) : '']);
  $('stParts').innerHTML = `<p class="ctitle">부위별 세트<span class="meta">볼륨 = 무게 × 횟수</span></p>` + (pRows.length ? hbars(pRows, v => v + '세트') : '<p class="meta">이 기간에 운동 기록이 없어요</p>');
  renderLift();
}

// 종목별 무게 변화: 날마다 그 종목에서 든 가장 무거운 무게를 선으로 (기간과 상관없이 최근 20번)
function liftPoints(name) {
  const byDate = {};
  for (const x of store.data.workouts) {
    const ws = [];
    if (Array.isArray(x.detail) && x.detail.length) {
      for (const d of x.detail) {
        if (x.name === name) [d, ...(d.drops || [])].forEach(s => ws.push(s));
        if (d.sup?.name === name) ws.push(d.sup);
      }
    } else if (x.name === name) ws.push({ kg: x.kg, reps: x.reps });
    for (const s of ws) {
      const cur = byDate[x.date] ??= { kg: 0, reps: 0 };
      if ((s.kg || 0) > cur.kg || ((s.kg || 0) === cur.kg && (s.reps || 0) > cur.reps)) Object.assign(cur, { kg: s.kg || 0, reps: s.reps || 0 });
    }
  }
  return Object.entries(byDate).sort((a, b) => a[0] < b[0] ? -1 : 1).slice(-20).map(([date, v]) => ({ date, ...v }));
}
function renderLift() {
  const names = [...new Set(store.data.workouts.flatMap(x => [x.name, ...(x.detail || []).map(d => d.sup?.name).filter(Boolean)]))];
  // 많이 한 종목이 위로
  const cnt = n => store.data.workouts.filter(x => x.name === n).length;
  names.sort((a, b) => cnt(b) - cnt(a));
  if (!names.length) { $('stLift').innerHTML = '<p class="meta">운동 기록이 생기면 종목마다 무게가 어떻게 늘었는지 보여줘요</p>'; return; }
  if (!names.includes(liftEx)) liftEx = names[0];
  const pts = liftPoints(liftEx), body = pts.every(p => !p.kg);   // 무게가 없으면(맨몸) 횟수로 그려요
  const val = p => body ? p.reps : p.kg, unit = body ? '회' : 'kg';
  const sel = statSel?.c === 'l' ? statSel.i : -1;
  const W = 300, H = 130, L = 30, R = 10, T = 12, Bt = 22;
  const vs = pts.map(val), lo = Math.min(...vs), hi = Math.max(...vs);
  const pad = hi === lo ? Math.max(hi * 0.1, 1) : (hi - lo) * 0.15;
  const y0 = Math.max(0, lo - pad), y1 = hi + pad;
  const X = i => pts.length === 1 ? (L + W - R) / 2 : L + i * (W - L - R) / (pts.length - 1);
  const Y = v => T + (1 - (v - y0) / (y1 - y0)) * (H - T - Bt);
  const best = pts.reduce((a, p, i) => val(p) > val(pts[a]) ? i : a, 0);
  const one = p => `${pretty(p.date)} · ${body ? `최고 ${p.reps}회` : `가장 무거운 세트 ${p.kg}kg × ${p.reps}회`}`;
  const gl = [hi, lo].filter((v, i, a) => a.indexOf(v) === i);
  $('stLift').innerHTML = `<select id="liftSel" aria-label="종목 고르기">${names.map(n => `<option ${n === liftEx ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>
    <p class="ctitle">${body ? '날마다 최고 횟수' : '날마다 가장 무거운 무게'}<span class="meta">최고 ${val(pts[best])}${unit} · 최근 ${pts.length}번</span></p>
    <div class="lift"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(liftEx)} 무게 변화">
      ${gl.map(v => `<line class="gl" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${L - 4}" y="${Y(v) + 4}" text-anchor="end">${v}</text>`).join('')}
      <polyline class="ln" points="${pts.map((p, i) => `${X(i)},${Y(val(p))}`).join(' ')}"/>
      ${pts.map((p, i) => `<circle class="pt ${i === sel ? 'sel' : ''}" cx="${X(i)}" cy="${Y(val(p))}" r="${i === sel ? 6 : 4}"/>`).join('')}
      ${[0, pts.length - 1].filter((v, i, a) => a.indexOf(v) === i).map(i => `<text x="${X(i)}" y="${H - 4}" text-anchor="${pts.length === 1 ? 'middle' : i ? 'end' : 'start'}">${md(pts[i].date)}</text>`).join('')}
      ${pts.map((p, i) => `<circle class="hit" data-c="l" data-i="${i}" cx="${X(i)}" cy="${Y(val(p))}" r="14"><title>${esc(one(p))}</title></circle>`).join('')}
    </svg></div>
    <p class="readout ${sel < 0 ? 'hint' : ''}">${sel < 0 ? '점을 누르면 그날 기록이 보여요' : esc(one(pts[sel]))}</p>`;
}
$('statRange').addEventListener('click', e => { const b = e.target.closest('[data-r]'); if (b) { statRange = +b.dataset.r; statBack = 0; statSel = null; renderStats(); } });
$('statPrev').addEventListener('click', () => { statBack++; statSel = null; renderStats(); });
$('statNext').addEventListener('click', () => { if (statBack) { statBack--; statSel = null; renderStats(); } });
$('view-stats').addEventListener('click', e => {
  const b = e.target.closest('[data-c]'); if (!b) return;
  const c = b.dataset.c, i = +b.dataset.i;
  statSel = statSel?.c === c && statSel.i === i ? null : { c, i };
  c === 'l' ? renderLift() : renderStats();
});
$('view-stats').addEventListener('change', e => { if (e.target.id === 'liftSel') { liftEx = e.target.value; statSel = null; renderLift(); } });

// ---------- 3-6) 생각 (팁·메모) ----------
// 메모 하나 = { area: 'todo'|'cal'|'gym'|'study', topic: 분류/부위/과목 이름, body: 글, updated_at }
const AREAS = [['memo', '메모', ''], ['todo', '할 일', '분류'], ['cal', '캘린더', '분류'], ['gym', '운동', '부위'], ['study', '공부', '과목']];
const MEMO_TOPIC = '홈 메모';   // 홈의 메모 칸에서 쓴 글은 생각 탭 "메모"에 이 이름으로 쌓여요
let thArea = 'gym', thTopic = '', thEdit = '';
try { thArea = localStorage.getItem('planner.thArea') || 'gym'; } catch (e) {}
// 고를 수 있는 칸: 할 일·캘린더는 분류, 운동은 부위, 공부는 기록에 있는 과목 이름 (+ 메모가 남아 있는 옛 이름)
function thTopics(area) {
  if (area === 'memo') return [MEMO_TOPIC];
  const base = area === 'gym' ? settings.parts.map(p => p.name)
    : area === 'study' ? store.data.study.map(x => x.subject || '공부')
    : settings.cats.map(c => c.name);
  const fromNotes = store.data.notes.filter(x => x.area === area).map(x => x.topic);
  return [...new Set([...base, ...fromNotes])];
}
// 분류·부위·과목 이름이 바뀌면 그 안의 메모도 같이 옮겨요
function moveNotes(areas, from, to) {
  store.data.notes.filter(x => areas.includes(x.area) && x.topic === from).forEach(x => store.update('notes', x.id, { topic: to }));
  if (areas.includes(thArea) && thTopic === from) thTopic = to;
}
function renderThink() {
  if (!AREAS.some(a => a[0] === thArea)) thArea = 'gym';
  const [, , label] = AREAS.find(a => a[0] === thArea);
  const N = store.data.notes;
  $('thArea').innerHTML = AREAS.map(([k, n]) => `<button type="button" data-ta="${k}" class="${k === thArea ? 'on' : ''}">${n}</button>`).join('');
  const topics = thTopics(thArea);
  if (!topics.includes(thTopic)) thTopic = topics[0] || '';
  $('thTopicLabel').textContent = `2. ${label}`;
  $('thTopicLabel').hidden = $('thTopics').hidden = thArea === 'memo';   // 메모는 고를 칸이 하나뿐이라 숨겨요
  const cnt = t => N.filter(x => x.area === thArea && x.topic === t).length;
  $('thTopics').innerHTML = topics.length ? topics.map(t => `<button type="button" data-tt="${esc(t)}" class="${t === thTopic ? 'on' : ''}">${esc(t)}${cnt(t) ? `<span class="cnt">${cnt(t)}</span>` : ''}</button>`).join('')
    : `<span class="meta">${thArea === 'study' ? '공부 기록을 하면 과목이 여기 생겨요' : '먼저 ' + label + '를 만들어 주세요'}</span>`;
  $('thForm').hidden = !thTopic;
  $('thText').placeholder = thArea === 'memo' ? '떠오른 걸 적어요 (홈의 메모 칸에서도 쓸 수 있어요)' : thTopic ? `${thTopic}에 대한 생각이나 팁` : '';
  const list = N.filter(x => x.area === thArea && x.topic === thTopic)
    .sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
  $('thList').innerHTML = !thTopic ? '' : list.length ? list.map(x => {
    const when = x.updated_at ? atLabel(x.updated_at) : '';
    return x.id === thEdit
      ? `<li class="thnote" data-id="${esc(x.id)}"><textarea rows="4" aria-label="생각 고치기">${esc(x.body)}</textarea>
          <div class="row"><button class="btn primary" type="button" data-th="save">저장</button><button class="btn" type="button" data-th="cancel">취소</button><button class="btn" type="button" data-th="del">지우기</button></div></li>`
      : `<li class="thnote" data-id="${esc(x.id)}"><div class="txt">${esc(x.body)}</div>
          <div class="foot"><span class="meta">${when}</span><button class="link" type="button" data-th="edit">수정</button></div></li>`;
  }).join('') : `<li class="empty">아직 적은 생각이 없어요</li>`;
}
$('thArea').addEventListener('click', e => {
  const b = e.target.closest('[data-ta]'); if (!b) return;
  thArea = b.dataset.ta; thTopic = ''; thEdit = '';
  try { localStorage.setItem('planner.thArea', thArea); } catch (e) {}
  renderThink();
});
$('thTopics').addEventListener('click', e => { const b = e.target.closest('[data-tt]'); if (b) { thTopic = b.dataset.tt; thEdit = ''; renderThink(); } });
$('thForm').addEventListener('submit', e => {
  e.preventDefault();
  const body = $('thText').value.trim(); if (!body || !thTopic) return;
  store.add('notes', { area: thArea, topic: thTopic, body, updated_at: new Date().toISOString() });
  $('thText').value = ''; renderThink(); toast('적었어요');
});
$('thList').addEventListener('click', e => {
  const b = e.target.closest('[data-th]'); if (!b) return;
  const id = b.closest('.thnote').dataset.id, act = b.dataset.th;
  if (act === 'edit') { thEdit = id; renderThink(); const t = $('thList').querySelector('textarea'); if (t) { t.focus(); t.setSelectionRange(t.value.length, t.value.length); } return; }
  if (act === 'cancel') thEdit = '';
  if (act === 'save') {
    const body = b.closest('.thnote').querySelector('textarea').value.trim();
    if (!body) return toast('비어 있어요. 지우려면 "지우기"를 눌러 주세요');
    store.update('notes', id, { body, updated_at: new Date().toISOString() }); thEdit = ''; toast('고쳤어요');
  }
  if (act === 'del') { store.remove('notes', id); thEdit = ''; toast('지웠어요'); }
  renderThink();
});

// ---------- 3-7) 루틴 ----------
// 루틴(아침·점심·밤)은 settings.routines에 있어요 (계정에 저장, 모든 기기 같음).
// 오늘 어디까지 했는지는 이 기기에만 저장해요 (planner.routineRun). 날짜가 바뀌면 처음부터예요.
// 단계 상태: 'd' 다 했어요, 's' 건너뜀. 지금 할 단계 = 아직 상태가 없는 첫 단계.
const RUN_KEY = 'planner.routineRun';
let rtName = '', rtTick;
function rtLoad() {
  let r = null; try { r = JSON.parse(localStorage.getItem(RUN_KEY)); } catch (e) {}
  return r && r.date === today() ? r : { date: today(), r: {} };
}
function rtSave(run) { try { localStorage.setItem(RUN_KEY, JSON.stringify(run)); } catch (e) {} rtLogDay(run); }
// 홈의 "습관" 칸용: 날짜마다 루틴을 얼마나 했는지 (0~1) 남겨요. 이 기기에만, 최근 60일만.
const RLOG_KEY = 'planner.routineLog';
function rtLogGet() { try { return JSON.parse(localStorage.getItem(RLOG_KEY)) || {}; } catch (e) { return {}; } }
function rtLogDay(run) {
  const log = rtLogGet(), day = {};
  for (const rt of settings.routines) {
    const st = run.r[rt.name]?.st || {};
    if (rt.steps.length) day[rt.name] = rt.steps.filter(x => st[x.t] === 'd').length / rt.steps.length;
  }
  log[run.date] = day;
  const keep = Object.keys(log).sort().slice(-60);
  try { localStorage.setItem(RLOG_KEY, JSON.stringify(Object.fromEntries(keep.map(k => [k, log[k]])))); } catch (e) {}
}
const rtNow = () => settings.routines.find(r => r.name === rtName);
// 처음 열 때: 지금 시각에 맞는 루틴 (시작 시각이 지난 것 중 가장 늦은 것)
function rtPickByTime() {
  const R = settings.routines; if (!R.length) return '';
  const hm = new Date().toTimeString().slice(0, 5);
  const past = R.filter(r => (r.start || '00:00') <= hm).sort((a, b) => (a.start || '').localeCompare(b.start || ''));
  return (past[past.length - 1] || [...R].sort((a, b) => (b.start || '').localeCompare(a.start || ''))[0]).name;
}
const mmss = ms => { const s = Math.round(Math.abs(ms) / 1000); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
function rtState(rt, run) {
  const st = (run.r[rt.name] ??= { st: {}, at: null, step: '' });
  const cur = rt.steps.findIndex(x => !st.st[x.t]);
  return { st, cur };
}
function renderRoutine() {
  if (!rtNow()) rtName = rtPickByTime();
  const rt = rtNow();
  $('rtChips').innerHTML = settings.routines.map(r => `<button type="button" data-rt="${esc(r.name)}" class="${r.name === rtName ? 'on' : ''}">${esc(r.name)}</button>`).join('');
  clearInterval(rtTick);
  if (!rt) { $('rtInfo').textContent = ''; $('rtNow').innerHTML = '<p class="meta">루틴이 없어요. "편집"에서 만들어 주세요.</p>'; $('rtSteps').innerHTML = ''; return; }
  const run = rtLoad(), { st, cur } = rtState(rt, run);
  if (cur >= 0 && st.at && st.step !== rt.steps[cur].t) { st.at = null; rtSave(run); }   // 단계 이름이 바뀌었으면 타이머 다시
  const total = rt.steps.reduce((a, x) => a + (+x.m || 0), 0);
  const nDone = rt.steps.filter(x => st.st[x.t] === 'd').length;
  $('rtInfo').textContent = `${rt.start ? rt.start + ' 시작 · ' : ''}약 ${mins(total)} · ${rt.steps.length}단계 중 ${nDone}단계 완료`;
  if (!rt.steps.length) $('rtNow').innerHTML = '<p class="meta">단계가 없어요. "편집"에서 추가해 주세요.</p>';
  else if (cur < 0) $('rtNow').innerHTML = `<p class="step">오늘 ${esc(rt.name)} 루틴</p><p class="rtname">다 끝났어요!</p>
      <p class="meta">${nDone}단계 완료${rt.steps.length - nDone ? ` · ${rt.steps.length - nDone}단계 건너뜀` : ''}</p>
      <div class="row timerbtns"><button class="btn" type="button" data-ra="reset">처음부터 다시</button></div>`;
  else {
    const x = rt.steps[cur];
    $('rtNow').innerHTML = `<p class="step">지금 할 일 · ${cur + 1}단계</p><p class="rtname">${esc(x.t)}</p>
      <p class="clock" id="rtClock">${mmss((+x.m || 0) * 60000)}</p><p class="meta" id="rtOver">${st.at ? '' : `${x.m}분 · 시작을 누르면 시간이 줄어들어요`}</p>
      <div class="row timerbtns"><button class="btn" type="button" data-ra="skip">건너뛰기</button>
      ${st.at ? '<button class="btn primary" type="button" data-ra="done">다 했어요</button>' : '<button class="btn primary" type="button" data-ra="start">시작</button>'}</div>`;
    if (st.at) { rtClock(x, st.at); rtTick = setInterval(() => currentView === 'routine' ? rtClock(x, st.at) : clearInterval(rtTick), 1000); }
  }
  $('rtSteps').innerHTML = rt.steps.map((x, i) => {
    const s = st.st[x.t], now = i === cur;
    const cls = s === 'd' ? 'done' : s === 's' ? 'skip' : now ? 'now' : '';
    const mark = s === 'd' ? '✓' : s === 's' ? '–' : i + 1;
    const sub = `${x.m}분${s === 's' ? ' · 건너뜀' : now && st.at ? ' · 진행 중' : ''}`;
    return `<li class="rtstep ${cls}" data-ri="${i}"><button type="button" class="rtnum" data-ra="tog" aria-label="${s ? '되돌리기' : '다 했어요'}">${mark}</button>
      <span class="main"><span class="txt">${esc(x.t)}</span><span class="meta">${sub}</span></span></li>`;
  }).join('');
}
function rtClock(x, at) {
  const left = (+x.m || 0) * 60000 - (Date.now() - at);
  const c = $('rtClock'); if (!c) return;
  c.textContent = (left < 0 ? '+' : '') + mmss(left);
  c.classList.toggle('over', left < 0);
  $('rtOver').textContent = left < 0 ? '정한 시간이 지났어요' : '';
}
$('rtChips').addEventListener('click', e => { const b = e.target.closest('[data-rt]'); if (b) { rtName = b.dataset.rt; renderRoutine(); } });
$('view-routine').addEventListener('click', e => {
  const b = e.target.closest('[data-ra]'); if (!b) return;
  const rt = rtNow(); if (!rt) return;
  const run = rtLoad(), { st, cur } = rtState(rt, run), act = b.dataset.ra;
  const next = () => { const n = rt.steps.findIndex(x => !st.st[x.t]); st.step = n >= 0 ? rt.steps[n].t : ''; st.at = n >= 0 ? Date.now() : null; if (n < 0) toast(`${rt.name} 루틴 끝! 수고했어요`); };
  if (act === 'start') { st.at = Date.now(); st.step = rt.steps[cur].t; }
  if (act === 'done' || act === 'skip') { st.st[rt.steps[cur].t] = act === 'done' ? 'd' : 's'; const was = !!st.at; next(); if (!was) st.at = null; }
  if (act === 'reset') { run.r[rt.name] = { st: {}, at: null, step: '' }; }
  if (act === 'tog') {   // 목록의 동그라미: 한 단계를 다 했어요 ↔ 되돌리기
    const x = rt.steps[+b.closest('[data-ri]').dataset.ri];
    if (st.st[x.t]) { delete st.st[x.t]; st.at = null; toast(`${x.t}: 되돌렸어요`); }
    else { st.st[x.t] = 'd'; if (x.t === rt.steps[cur]?.t) { const was = !!st.at; next(); if (!was) st.at = null; } }
  }
  rtSave(run); renderRoutine();
});

// 루틴 편집 (루틴 탭의 "편집" 버튼): 루틴 이름·시작 시각, 단계 이름·분, 순서, 추가·지우기
function renderRtEdit() {
  const rt = rtNow();
  $('rtEdit').innerHTML = !rt ? '<p class="meta">루틴이 없어요.</p>' : `
    <div class="row three"><label>루틴 이름<input value="${esc(rt.name)}" data-re="name"></label><label>시작 시각<input type="time" value="${esc(rt.start || '')}" data-re="start"></label></div>
    <p class="step">단계 (순서대로)</p>
    ${rt.steps.map((x, i) => `<div class="rtrow" data-i="${i}">
      <input value="${esc(x.t)}" data-re="t" aria-label="단계 이름">
      <label class="rtmin"><input type="number" min="1" max="600" inputmode="numeric" value="${x.m}" data-re="m" aria-label="분">분</label>
      <button type="button" data-re="up" ${i === 0 ? 'disabled' : ''} aria-label="위로">▲</button>
      <button type="button" data-re="down" ${i === rt.steps.length - 1 ? 'disabled' : ''} aria-label="아래로">▼</button>
      <button type="button" class="del" data-re="del" aria-label="단계 지우기">×</button></div>`).join('')}
    <button type="button" class="link" data-re="add">+ 단계 추가</button>
    <div class="row rteditbtns"><button type="button" class="btn" data-re="newrt">+ 새 루틴</button><button type="button" class="btn" data-re="delrt">이 루틴 지우기</button></div>`;
}
function closeRtEdit() { $('rtEditView').hidden = true; renderRoutine(); }
$('rtEditBtn').addEventListener('click', () => { if (!rtNow()) rtName = rtPickByTime(); renderRtEdit(); $('rtEditView').hidden = false; });
$('rtEditClose').addEventListener('click', closeRtEdit);
$('rtEditView').addEventListener('click', e => { if (e.target === $('rtEditView')) closeRtEdit(); });
$('rtEdit').addEventListener('change', e => {
  const el = e.target, k = el.dataset.re, rt = rtNow(); if (!rt) return;
  const v = el.value.trim();
  if (k === 'name') {
    if (!v || settings.routines.some(r => r !== rt && r.name === v)) { toast('비어 있거나 이미 있는 이름이에요'); return renderRtEdit(); }
    const run = rtLoad(); if (run.r[rt.name]) { run.r[v] = run.r[rt.name]; delete run.r[rt.name]; rtSave(run); }
    rt.name = rtName = v;
  }
  if (k === 'start') rt.start = el.value;
  const i = +el.closest('[data-i]')?.dataset.i;
  if (k === 't') {
    if (!v || rt.steps.some((x, j) => j !== i && x.t === v)) { toast('비어 있거나 이미 있는 단계예요'); return renderRtEdit(); }
    const old = rt.steps[i].t, run = rtLoad(), st = run.r[rt.name];   // 오늘 한 기록도 새 이름으로
    if (st?.st[old]) { st.st[v] = st.st[old]; delete st.st[old]; } if (st?.step === old) st.step = v; rtSave(run);
    rt.steps[i].t = v;
  }
  if (k === 'm') rt.steps[i].m = Math.min(600, Math.max(1, Math.round(+el.value) || 1));
  saveSettings(); renderRtEdit();
});
$('rtEdit').addEventListener('click', e => {
  const b = e.target.closest('button[data-re]'); if (!b) return;
  const k = b.dataset.re, R = settings.routines, rt = rtNow();
  const i = +b.closest('[data-i]')?.dataset.i;
  if (k === 'up' || k === 'down') { const j = i + (k === 'up' ? -1 : 1); [rt.steps[i], rt.steps[j]] = [rt.steps[j], rt.steps[i]]; }
  if (k === 'del') { if (rt.steps.length === 1) return toast('단계는 하나 이상 있어야 해요'); toast(`${rt.steps.splice(i, 1)[0].t} 지웠어요`); }
  if (k === 'add') { let n = '새 단계', c = 2; while (rt.steps.some(x => x.t === n)) n = '새 단계 ' + c++; rt.steps.push({ t: n, m: 5 }); }
  if (k === 'newrt') { let n = '새 루틴', c = 2; while (R.some(r => r.name === n)) n = '새 루틴 ' + c++; R.push({ name: n, start: '', steps: [{ t: '첫 단계', m: 5 }] }); rtName = n; }
  if (k === 'delrt') {
    if (R.length === 1) return toast('루틴은 하나 이상 있어야 해요');
    if (!confirm(`${rt.name} 루틴을 지울까요?`)) return;
    R.splice(R.indexOf(rt), 1); toast(`${rt.name} 루틴을 지웠어요`); rtName = R[0].name;
  }
  saveSettings(); renderRtEdit();
  if (k === 'add' || k === 'newrt') { const ins = $('rtEdit').querySelectorAll(k === 'add' ? '.rtrow input[data-re="t"]' : 'input[data-re="name"]'); const last = ins[ins.length - 1]; if (last) { last.focus(); last.select(); } }
});

// ---------- 4) 시작 ----------
const render = { home: renderHome, edit: renderEdit, todo: renderTodo, cal: renderCal, gym: renderGym, study: renderStudy, stats: renderStats, think: renderThink, routine: renderRoutine };
let currentView = 'todo';
try { currentView = localStorage.getItem('planner.tab') || 'todo'; } catch (e) {}
if (!titles[currentView]) currentView = 'todo';

store.load();
// 날짜 칸을 오늘로. 앱을 켜 둔 채 날이 바뀌면 다시 맞춰요
// (예전에는 어제 날짜로 남아 있어서, 오늘 한 운동이 어제 기록으로 들어갔어요)
let shownDay = '';
function syncDay() {
  const d = today(); if (d === shownDay) return false;
  $('today').textContent = `${new Date().getFullYear()}년 ${pretty(d)}`;
  ['todoDate', 'gymDate', 'studyDate'].forEach(id => { if (!shownDay || $(id).value === shownDay) $(id).value = d; });   // 직접 고른 다른 날짜는 그대로 둬요
  shownDay = d; return true;
}
syncDay();
const dayCheck = () => { if (document.visibilityState === 'visible' && syncDay() && !$('appMain').hidden) render[currentView](); };
document.addEventListener('visibilitychange', dayCheck);
setInterval(dayCheck, 30000);
renderTabs();
$('tabs').addEventListener('click', e => {
  if (e.target.closest('.home')) { homeEditing = false; showView('home'); return; }
  const b = e.target.closest('button[data-v]'); if (b) showView(b.dataset.v);
});

// 로그인 여부에 따라 로그인 화면 또는 앱 화면을 보여줍니다
function showApp(loggedIn) {
  const needLogin = db && !loggedIn;
  $('loginView').hidden = !needLogin;
  $('appMain').hidden = $('tabs').hidden = needLogin;
  $('logoutBtn').hidden = !db || !loggedIn;
  if (needLogin) $('viewTitle').textContent = '플래너';
  else showView(currentView);
}

if (!db) {
  showApp(true);   // Supabase 설정 전: 이 기기에만 저장
} else {
  // 로그인 / 회원가입 버튼
  $('loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    const mode = e.submitter?.dataset.mode || 'in';
    const email = $('loginEmail').value.trim(), password = $('loginPw').value;
    $('loginMsg').textContent = '잠시만요...';
    const { data, error } = mode === 'up'
      ? await db.auth.signUp({ email, password })
      : await db.auth.signInWithPassword({ email, password });
    if (error) { $('loginMsg').textContent = koError(error.message); return; }
    if (mode === 'up' && !data.session) { $('loginMsg').textContent = '가입 확인 메일을 보냈어요. 메일의 링크를 누른 뒤 로그인하세요.'; return; }
    $('loginMsg').textContent = '';
  });
  $('logoutBtn').addEventListener('click', async () => {
    await store.flush();   // 못 보낸 기록이 있으면 나가기 전에 한 번 더 보내요
    if (store.outbox.length && !confirm(`아직 서버에 못 보낸 기록이 ${store.outbox.length}개 있어요. 그래도 로그아웃할까요?`)) return;
    await db.auth.signOut();
    store.data = empty(); store.save(); store.outbox = []; store.saveOutbox(); delete settings.base; saveSettings();   // 이 기기에 남은 기록 지우기 (서버에는 그대로 있어요)
  });
  // 로그인 상태가 바뀔 때마다 (앱 시작, 로그인, 로그아웃) 실행됩니다
  db.auth.onAuthStateChange((event, session) => {
    const was = user?.id;
    user = session?.user || null;
    showApp(!!user);
    if (user && user.id !== was) setTimeout(async () => { await Promise.all([store.pull(), syncSettings()]); render[currentView](); }, 0);
  });
  // 다른 기기에서 바뀐 것 받아오기: 앱으로 돌아올 때, PC에서 창을 다시 누를 때, 인터넷이 다시 연결될 때,
  // 그리고 화면을 켜 둔 동안 1분마다. (예전에는 탭을 숨겼다 다시 열 때만 받아와서, PC 창을 켜 둔 채면 안 바뀌었어요)
  let pulling = false, lastPull = 0;
  async function refresh(force) {
    if (!user || pulling || document.visibilityState !== 'visible') return;
    if (!force && Date.now() - lastPull < 10000) return;   // 너무 자주는 안 해요
    pulling = true; lastPull = Date.now();
    try {
      const sBefore = JSON.stringify(settings);
      const [changed] = await Promise.all([store.pull(), syncSettings()]);
      if (changed || JSON.stringify(settings) !== sBefore) render[currentView]();   // 바뀐 게 있을 때만 다시 그려요 (쓰는 중인 글이 안 날아가게)
    } finally { pulling = false; }
  }
  document.addEventListener('visibilitychange', () => refresh(true));
  window.addEventListener('focus', () => refresh());
  window.addEventListener('online', () => refresh(true));
  setInterval(() => refresh(), 60000);
}
function koError(m) {
  if (/Invalid login/i.test(m)) return '이메일 또는 비밀번호가 틀렸어요.';
  if (/already registered/i.test(m)) return '이미 가입된 이메일이에요. 로그인해 주세요.';
  if (/Email not confirmed/i.test(m)) return '메일함에서 가입 확인 링크를 먼저 눌러 주세요.';
  if (/Password/i.test(m)) return '비밀번호는 6자 이상이어야 해요.';
  return '문제가 생겼어요: ' + m;
}

// 오프라인에서도 열리게 하는 서비스 워커 (실제 주소에 올렸을 때만 동작)
// 새 버전이 올라오면 자동으로 받아서 한 번 새로고침해요.
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').then(reg => {
    // 앱으로 돌아올 때마다 새 버전이 있는지 확인
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
  }).catch(() => {});
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !reloaded) { reloaded = true; location.reload(); }
  });
}
}
