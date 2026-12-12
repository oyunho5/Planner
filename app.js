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
const KINDS = ['todos', 'workouts', 'study'];   // Supabase의 표 이름과 같아요
const empty = () => ({ todos: [], workouts: [], study: [], timer: null });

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
  // 서버에 보내는 일. 실패해도 이 기기에는 남아 있어요.
  async cloud(promise) {
    if (!db || !user) return;
    const { error } = await promise;
    if (error) { console.error(error); toast('서버 저장 실패. 인터넷을 확인해 주세요'); }
  },
  add(kind, item) {
    item.id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    this.data[kind].unshift(item); this.save();
    if (db) this.cloud(db.from(kind).insert(item));
  },
  remove(kind, id) {
    this.data[kind] = this.data[kind].filter(x => x.id !== id); this.save();
    if (db) this.cloud(db.from(kind).delete().eq('id', id));
  },
  update(kind, id, patch) {
    const x = this.data[kind].find(x => x.id === id); if (x) Object.assign(x, patch); this.save();
    if (db) this.cloud(db.from(kind).update(patch).eq('id', id));
  },
  // 서버에서 내 데이터를 전부 받아와 이 기기 데이터를 바꿉니다. (다른 기기에서 쓴 것 반영)
  async pull() {
    if (!db || !user) return;
    const res = await Promise.all(KINDS.map(k => db.from(k).select('*').order('created_at', { ascending: false })));
    const bad = res.find(r => r.error);
    if (bad) { console.error(bad.error); toast('서버에서 불러오지 못했어요'); return; }
    const cloudEmpty = res.every(r => r.data.length === 0);
    const localHas = KINDS.some(k => this.data[k].length);
    if (cloudEmpty && localHas) {
      // 처음 로그인: 이 기기에 있던 기록을 서버로 올립니다
      await Promise.all(KINDS.filter(k => this.data[k].length).map(k => this.cloud(db.from(k).upsert(this.data[k]))));
      toast('이 기기의 기록을 계정에 올렸어요');
      return;
    }
    KINDS.forEach((k, i) => this.data[k] = res[i].data.map(({ user_id, created_at, ...row }) => row));
    this.save();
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

// ---------- 화면 전환 (아래 탭) ----------
const titles = { todo: '할 일', cal: '캘린더', gym: '운동', study: '공부 시간' };
function showView(v) {
  currentView = v;
  document.querySelectorAll('.view').forEach(s => s.hidden = s.id !== 'view-' + v);
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
  $('viewTitle').textContent = titles[v];
  render[v]();
  try { localStorage.setItem('planner.tab', v); } catch (e) {}
}

// ---------- 3-1) 할 일 ----------
let todoFilter = 'today';
function renderTodo() {
  const t = today();
  let items = store.data.todos;
  if (todoFilter === 'today') items = items.filter(x => !x.done && x.date <= t); // 오늘 + 밀린 일
  if (todoFilter === 'all') items = items.filter(x => !x.done);
  if (todoFilter === 'done') items = items.filter(x => x.done);
  items = [...items].sort((a, b) => a.date.localeCompare(b.date));
  $('todoList').innerHTML = items.length ? items.map(x => `
    <li class="${x.done ? 'done' : ''}" data-id="${esc(x.id)}">
      <button class="check" data-act="toggle" aria-label="완료 표시"></button>
      <span class="main"><span class="txt">${esc(x.text)}</span>
        <span class="meta">${x.date < t && !x.done ? '밀림 · ' : ''}${pretty(x.date)}</span></span>
      <button class="del" data-act="del" aria-label="삭제">×</button>
    </li>`).join('') : `<li class="empty">${todoFilter === 'done' ? '아직 완료한 일이 없어요' : '할 일이 없어요. 위에서 추가해 보세요'}</li>`;
}
$('todoForm').addEventListener('submit', e => {
  e.preventDefault();
  const text = $('todoText').value.trim();
  if (!text) return;
  store.add('todos', { text, date: $('todoDate').value || today(), done: false });
  $('todoText').value = '';
  renderTodo(); toast('추가했어요');
});
$('todoList').addEventListener('click', e => {
  const btn = e.target.closest('button'); const li = e.target.closest('li[data-id]');
  if (!btn || !li) return;
  const id = li.dataset.id;
  if (btn.dataset.act === 'toggle') { const x = store.data.todos.find(x => x.id === id); store.update('todos', id, { done: !x.done }); }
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
function renderCal() {
  const y = calMonth.getFullYear(), m = calMonth.getMonth();
  $('monthLabel').textContent = `${y}년 ${m + 1}월`;
  const start = new Date(y, m, 1 - new Date(y, m, 1).getDay()); // 달력 첫 칸(일요일)
  const has = (kind, d) => store.data[kind].some(x => x.date === d);
  let html = '';
  for (let i = 0; i < 42; i++) {
    const d = new Date(start); d.setDate(start.getDate() + i);
    const s = ymd(d);
    const cls = [d.getMonth() !== m && 'out', s === today() && 'is-today', s === selDay && 'sel'].filter(Boolean).join(' ');
    html += `<button class="${cls}" data-d="${s}"><span>${d.getDate()}</span><span class="dots">${has('todos', s) ? '<i class="dot t"></i>' : ''}${has('workouts', s) ? '<i class="dot w"></i>' : ''}${has('study', s) ? '<i class="dot s"></i>' : ''}</span></button>`;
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
  $('dayDetail').innerHTML = `<h3>${pretty(d)}</h3>
    ${todos.map(x => `<p>${x.done ? '✓' : '○'} ${esc(x.text)}</p>`).join('')}
    ${gym.map(x => `<p><i class="dot w"></i> ${esc(x.name)} ${x.sets}세트 × ${x.reps}회${x.kg ? ` · ${x.kg}kg` : ''}</p>`).join('')}
    ${total ? `<p><i class="dot s"></i> 공부 ${mins(total)}</p>` : ''}
    ${!todos.length && !gym.length && !total ? '<p class="meta">기록이 없어요</p>' : ''}`;
}
$('calGrid').addEventListener('click', e => { const b = e.target.closest('button[data-d]'); if (b) { selDay = b.dataset.d; renderCal(); } });
$('prevMonth').addEventListener('click', () => { calMonth.setMonth(calMonth.getMonth() - 1); renderCal(); });
$('nextMonth').addEventListener('click', () => { calMonth.setMonth(calMonth.getMonth() + 1); renderCal(); });

// ---------- 3-3) 운동 ----------
function renderGym() {
  const list = store.data.workouts.slice(0, 50);
  $('gymNames').innerHTML = [...new Set(store.data.workouts.map(x => x.name))].map(n => `<option value="${esc(n)}">`).join('');
  $('gymList').innerHTML = list.length ? list.map(x => `
    <li data-id="${esc(x.id)}"><span class="main">${esc(x.name)}
      <span class="meta">${pretty(x.date)} · ${x.sets}세트 × ${x.reps}회${x.kg ? ` · ${x.kg}kg` : ''}</span></span>
      <button class="del" aria-label="삭제">×</button></li>`).join('') : '<li class="empty">첫 운동을 기록해 보세요</li>';
}
$('gymForm').addEventListener('submit', e => {
  e.preventDefault();
  store.add('workouts', { name: $('gymName').value.trim(), sets: +$('gymSets').value, reps: +$('gymReps').value, kg: $('gymKg').value ? +$('gymKg').value : null, date: $('gymDate').value || today() });
  $('gymName').value = ''; renderGym(); toast('운동을 기록했어요');
});
$('gymList').addEventListener('click', e => { const li = e.target.closest('li[data-id]'); if (li && e.target.closest('.del')) { store.remove('workouts', li.dataset.id); renderGym(); } });

// ---------- 3-4) 공부 시간 ----------
// 타이머는 "시작한 시각"만 저장합니다. 앱을 닫았다 열어도 계속 흘러가요.
let tick;
const fmt = ms => { const s = Math.floor(ms / 1000); return [s / 3600, (s % 3600) / 60, s % 60].map(n => String(Math.floor(n)).padStart(2, '0')).join(':'); };
function updateClock() { const t = store.data.timer; $('clock').textContent = t ? fmt(Date.now() - t.start) : '00:00:00'; }
function syncTimerUI() {
  const on = !!store.data.timer;
  $('timerBtn').textContent = on ? '공부 끝' : '공부 시작';
  $('timerBtn').classList.toggle('stop', on);
  clearInterval(tick); if (on) tick = setInterval(updateClock, 1000);
  updateClock();
}
$('timerBtn').addEventListener('click', () => {
  const t = store.data.timer;
  if (!t) {
    store.data.timer = { start: Date.now(), subject: $('studySubject').value.trim() }; store.save();
  } else {
    const minutes = Math.round((Date.now() - t.start) / 60000);
    store.data.timer = null;
    if (minutes >= 1) { store.add('study', { minutes, subject: t.subject || $('studySubject').value.trim(), date: ymd(new Date(t.start)) }); toast(`${mins(minutes)} 기록했어요`); }
    else { store.save(); toast('1분 미만은 기록하지 않아요'); }
  }
  syncTimerUI(); renderStudy();
});
$('studyForm').addEventListener('submit', e => {
  e.preventDefault();
  store.add('study', { minutes: +$('manualMin').value, subject: $('studySubject').value.trim(), date: $('studyDate').value || today() });
  $('manualMin').value = ''; renderStudy(); toast('추가했어요');
});
$('studyList').addEventListener('click', e => { const li = e.target.closest('li[data-id]'); if (li && e.target.closest('.del')) { store.remove('study', li.dataset.id); renderStudy(); } });
function renderStudy() {
  const S = store.data.study, t = today();
  const sum = f => S.filter(f).reduce((a, x) => a + x.minutes, 0);
  const now = new Date(); const weekStart = ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay()));
  const monthStart = t.slice(0, 8) + '01';
  $('studyStats').innerHTML = [['오늘', sum(x => x.date === t)], ['이번 주', sum(x => x.date >= weekStart)], ['이번 달', sum(x => x.date >= monthStart)]]
    .map(([k, v]) => `<div><b>${mins(v)}</b><span>${k}</span></div>`).join('');
  $('subjects').innerHTML = [...new Set(S.map(x => x.subject).filter(Boolean))].map(n => `<option value="${esc(n)}">`).join('');
  $('studyList').innerHTML = S.length ? S.slice(0, 50).map(x => `
    <li data-id="${esc(x.id)}"><span class="main">${esc(x.subject || '공부')}
      <span class="meta">${pretty(x.date)} · ${mins(x.minutes)}</span></span>
      <button class="del" aria-label="삭제">×</button></li>`).join('') : '<li class="empty">타이머를 켜거나 직접 입력해 보세요</li>';
  syncTimerUI();
}

// ---------- 4) 시작 ----------
const render = { todo: renderTodo, cal: renderCal, gym: renderGym, study: renderStudy };
let currentView = 'todo';
try { currentView = localStorage.getItem('planner.tab') || 'todo'; } catch (e) {}
if (!titles[currentView]) currentView = 'todo';

store.load();
const n = new Date();
$('today').textContent = `${n.getFullYear()}년 ${pretty(today())}`;
['todoDate', 'gymDate', 'studyDate'].forEach(id => $(id).value = today());
document.querySelector('.tabs').addEventListener('click', e => { const b = e.target.closest('button[data-v]'); if (b) showView(b.dataset.v); });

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
    await db.auth.signOut();
    store.data = empty(); store.save();   // 이 기기에 남은 기록 지우기 (서버에는 그대로 있어요)
  });
  // 로그인 상태가 바뀔 때마다 (앱 시작, 로그인, 로그아웃) 실행됩니다
  db.auth.onAuthStateChange((event, session) => {
    const was = user?.id;
    user = session?.user || null;
    showApp(!!user);
    if (user && user.id !== was) setTimeout(async () => { await store.pull(); render[currentView](); }, 0);
  });
  // 앱으로 다시 돌아올 때마다 다른 기기에서 바뀐 것 받아오기
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible' && user) { await store.pull(); render[currentView](); }
  });
}
function koError(m) {
  if (/Invalid login/i.test(m)) return '이메일 또는 비밀번호가 틀렸어요.';
  if (/already registered/i.test(m)) return '이미 가입된 이메일이에요. 로그인해 주세요.';
  if (/Email not confirmed/i.test(m)) return '메일함에서 가입 확인 링크를 먼저 눌러 주세요.';
  if (/Password/i.test(m)) return '비밀번호는 6자 이상이어야 해요.';
  return '문제가 생겼어요: ' + m;
}

// 오프라인에서도 열리게 하는 서비스 워커 (실제 주소에 올렸을 때만 동작)
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
}
