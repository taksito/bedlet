// bedlet：類 Padlet 的上下捲動看板（Firebase 版）
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
  getAuth, onAuthStateChanged, signInAnonymously, GoogleAuthProvider,
  signInWithPopup, signOut,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, getDoc, setDoc, addDoc, updateDoc, deleteDoc, onSnapshot,
  query, where, serverTimestamp, arrayUnion, arrayRemove, writeBatch,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { firebaseConfig } from './firebase-config.js';

const fbApp = initializeApp(firebaseConfig);
const auth = getAuth(fbApp);
let db;
try {
  db = initializeFirestore(fbApp, {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
  });
} catch (e) {
  db = initializeFirestore(fbApp, {});
}

// ---------- 狀態 ----------
const state = {
  user: null,
  isTeacher: false,
  ident: null, // { cls, seat, name, method }
  boardId: new URLSearchParams(location.search).get('b'),
  board: null,
  sections: [],
  posts: [],
  comments: [],
  expanded: new Set(), // 展開全部留言的貼文
};
let unsubs = [];

// ---------- 小工具 ----------
const $ = (sel, root = document) => root.querySelector(sel);
function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'text') n.textContent = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    n.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return n;
}
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, ms);
}
function tsMillis(ts) {
  if (!ts) return Date.now() + 1e9; // 還沒存好的排最後
  return ts.toMillis ? ts.toMillis() : Number(ts);
}
function fmtTime(ts) {
  if (!ts || !ts.toDate) return '傳送中…';
  const d = ts.toDate();
  const now = new Date();
  const hm = d.toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });
  if (d.toDateString() === now.toDateString()) return hm;
  return `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}
function whoLabel(x) {
  if (x.method === 'teacher') return '老師';
  return `${x.cls} 班 ${x.seat} 號 ${x.name}`;
}
function normSeat(s) {
  const n = parseInt(String(s).trim(), 10);
  return Number.isFinite(n) ? String(n) : String(s).trim();
}
function normCls(s) { return String(s).trim().replace(/\s+/g, ''); }
function errText(e) {
  if (e && e.code === 'permission-denied') return '沒有權限，請確認身分或看板是否已鎖定。';
  return (e && e.message) || String(e);
}
function setupDialogClose(d) {
  d.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => d.close()));
}
['#identDialog', '#postDialog', '#rosterDialog'].forEach((s) => setupDialogClose($(s)));

// ---------- 登入 ----------
onAuthStateChanged(auth, async (user) => {
  if (!user) {
    try { await signInAnonymously(auth); } catch (e) {
      $('#app').replaceChildren(el('p', { class: 'error center', text: '無法連線到資料庫：' + errText(e) }));
    }
    return;
  }
  state.user = user;
  state.isTeacher = false;
  state.ident = null;
  if (!user.isAnonymous && user.email) {
    try {
      const a = await getDoc(doc(db, 'admins', user.email));
      state.isTeacher = a.exists();
    } catch (e) { state.isTeacher = false; }
    if (!state.isTeacher) await schoolLogin(user);
  } else {
    try {
      const s = await getDoc(doc(db, 'identities', user.uid));
      if (s.exists()) state.ident = s.data();
    } catch (e) { /* 沒有身分 */ }
  }
  renderTopbar();
  start();
});

// 學生用學校 Google 帳號登入：Email 要在老師匯入的名單上
async function schoolLogin(user) {
  const email = user.email.toLowerCase();
  try {
    const r = await getDoc(doc(db, 'rosterEmail', email));
    if (!r.exists()) {
      toast(`名單上沒有 ${email}，請老師把這個帳號加進名單。`, 6000);
      return;
    }
    const { cls, seat, name } = r.data();
    const data = { cls, seat, name, method: 'school' };
    await setDoc(doc(db, 'identities', user.uid), { ...data, at: serverTimestamp() });
    state.ident = data;
    toast(`歡迎，${name}！`);
  } catch (e) {
    toast('登入失敗：' + errText(e), 6000);
  }
}

$('#teacherBtn').addEventListener('click', async () => {
  if (state.user && !state.user.isAnonymous) {
    await signOut(auth);
    return;
  }
  try {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    await signInWithPopup(auth, provider);
  } catch (e) {
    if (e.code !== 'auth/popup-closed-by-user') toast('登入失敗：' + errText(e));
  }
});

$('#who').addEventListener('click', () => openIdent());

function renderTopbar() {
  const who = $('#who');
  const tb = $('#teacherBtn');
  if (state.isTeacher) {
    who.hidden = false;
    who.textContent = '老師模式';
    who.className = 'chip teacher';
    who.disabled = true;
    tb.textContent = '登出';
  } else if (state.user && !state.user.isAnonymous) {
    who.hidden = !state.ident;
    who.disabled = true;
    who.className = 'chip';
    who.textContent = state.ident ? whoLabel(state.ident) : '';
    tb.textContent = '登出';
  } else {
    who.hidden = false;
    who.disabled = false;
    who.className = 'chip';
    who.textContent = state.ident ? whoLabel(state.ident) + '（更換）' : '輸入班級座號姓名';
    tb.textContent = '學校帳號登入';
  }
}

// ---------- 身分 ----------
function openIdent() {
  const f = $('#identForm');
  f.reset();
  $('#identErr').hidden = true;
  if (state.ident) {
    f.cls.value = state.ident.cls;
    f.seat.value = state.ident.seat;
    f.name.value = state.ident.name;
  }
  $('#identDialog').showModal();
}

$('#identForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const data = {
    cls: normCls(f.cls.value),
    seat: normSeat(f.seat.value),
    name: f.name.value.trim(),
    method: 'roster',
  };
  const btn = f.querySelector('[type=submit]');
  btn.disabled = true;
  try {
    await setDoc(doc(db, 'identities', state.user.uid), { ...data, at: serverTimestamp() });
    state.ident = data;
    $('#identDialog').close();
    renderTopbar();
    toast(`歡迎，${data.name}！`);
    if (pendingAfterIdent) { const fn = pendingAfterIdent; pendingAfterIdent = null; fn(); }
  } catch (e) {
    const err = $('#identErr');
    err.textContent = e.code === 'permission-denied'
      ? '名單上找不到這位學生，請確認班級、座號、姓名是否正確，或請老師把你加進名單。'
      : '發生錯誤：' + errText(e);
    err.hidden = false;
  } finally {
    btn.disabled = false;
  }
});

let pendingAfterIdent = null;
function requireIdent(fn) {
  if (state.isTeacher || state.ident) return fn();
  pendingAfterIdent = fn;
  openIdent();
}

// ---------- 路由 ----------
function stopListeners() { unsubs.forEach((u) => u()); unsubs = []; }

function start() {
  stopListeners();
  if (state.boardId) startBoard();
  else startHome();
}

// ---------- 首頁：看板列表 ----------
function startHome() {
  $('#fab').hidden = true;
  const app = $('#app');
  const list = el('div', { class: 'board-list' }, el('p', { class: 'muted', text: '載入中…' }));
  const head = el('div', { class: 'board-head' },
    el('h1', { text: '看板' }),
    state.isTeacher ? el('div', { class: 'teacher-bar' },
      el('button', { class: 'btn primary', type: 'button', onclick: createBoard, text: '＋ 新增看板' }),
      el('button', { class: 'btn', type: 'button', onclick: openRoster, text: '匯入班級名單' }),
    ) : null,
  );
  app.replaceChildren(head, list);
  unsubs.push(onSnapshot(collection(db, 'boards'), (snap) => {
    const boards = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .filter((b) => state.isTeacher || !b.archived)
      .sort((a, b) => tsMillis(b.createdAt) - tsMillis(a.createdAt));
    if (!boards.length) {
      list.replaceChildren(el('p', { class: 'muted', text: state.isTeacher ? '還沒有看板，按「新增看板」開始。' : '目前沒有看板。' }));
      return;
    }
    list.replaceChildren(...boards.map((b) => el('a', { class: 'board-link', href: `?b=${encodeURIComponent(b.id)}` },
      el('strong', { text: b.title || '未命名看板' }),
      b.locked ? el('span', { class: 'muted', text: '　已鎖定' }) : null,
      b.archived ? el('span', { class: 'muted', text: '　已封存' }) : null,
      b.desc ? el('div', { class: 'muted', text: b.desc }) : null,
    )));
  }, (e) => list.replaceChildren(el('p', { class: 'error', text: errText(e) }))));
}

async function createBoard() {
  const title = prompt('看板名稱，例如「701 國文：讀後心得」');
  if (!title) return;
  try {
    const ref = await addDoc(collection(db, 'boards'), {
      title: title.trim(), desc: '', locked: false, archived: false, createdAt: serverTimestamp(),
    });
    await addDoc(collection(db, 'boards', ref.id, 'sections'), {
      title: '主題一', desc: '', order: 1, createdAt: serverTimestamp(),
    });
    location.href = `?b=${encodeURIComponent(ref.id)}`;
  } catch (e) { toast('建立失敗：' + errText(e)); }
}

// ---------- 看板頁 ----------
let boardRoot, headEl, navEl, sectionsEl;
const sectionEls = new Map(); // sectionId -> { root, head, desc, posts }
const cardEls = new Map(); // postId -> { root, main, actions, comments, form }

function startBoard() {
  sectionEls.clear();
  cardEls.clear();
  headEl = el('div', { class: 'board-head' });
  navEl = el('nav', { class: 'section-nav' });
  sectionsEl = el('div');
  boardRoot = el('div', {}, headEl, navEl, sectionsEl);
  $('#app').replaceChildren(boardRoot);
  $('#fab').hidden = false;

  const b = state.boardId;
  unsubs.push(onSnapshot(doc(db, 'boards', b), (s) => {
    state.board = s.exists() ? { id: s.id, ...s.data() } : null;
    renderAll();
  }, (e) => toast(errText(e))));
  unsubs.push(onSnapshot(collection(db, 'boards', b, 'sections'), (snap) => {
    state.sections = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((x, y) => (x.order ?? 0) - (y.order ?? 0) || tsMillis(x.createdAt) - tsMillis(y.createdAt));
    renderAll();
  }));
  const postsQ = state.isTeacher
    ? collection(db, 'boards', b, 'posts')
    : query(collection(db, 'boards', b, 'posts'), where('hidden', '==', false));
  unsubs.push(onSnapshot(postsQ, { includeMetadataChanges: true }, (snap) => {
    state.posts = snap.docs.map((d) => ({ id: d.id, pending: d.metadata.hasPendingWrites, ...d.data() }));
    renderAll();
  }, (e) => toast(errText(e))));
  const comQ = state.isTeacher
    ? collection(db, 'boards', b, 'comments')
    : query(collection(db, 'boards', b, 'comments'), where('hidden', '==', false));
  unsubs.push(onSnapshot(comQ, { includeMetadataChanges: true }, (snap) => {
    state.comments = snap.docs.map((d) => ({ id: d.id, pending: d.metadata.hasPendingWrites, ...d.data() }));
    renderAll();
  }, (e) => toast(errText(e))));
}

let renderQueued = false;
function renderAll() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; doRender(); });
}

function doRender() {
  if (!state.boardId || !headEl) return;
  const board = state.board;
  if (!board) {
    headEl.replaceChildren(el('h1', { text: '找不到這個看板' }), el('a', { href: './', text: '回到看板列表' }));
    navEl.replaceChildren();
    sectionsEl.replaceChildren();
    $('#fab').hidden = true;
    return;
  }
  document.title = `${board.title} · bedlet`;
  $('#fab').hidden = !!board.locked && !state.isTeacher;

  // 標頭
  headEl.replaceChildren(
    el('h1', { text: board.title || '未命名看板' }),
    board.desc ? el('p', { text: board.desc }) : null,
    board.locked ? el('p', { class: 'muted', text: '🔒 這個看板已鎖定，只能瀏覽。' }) : null,
    state.isTeacher ? el('div', { class: 'teacher-bar' },
      el('button', { class: 'btn small', type: 'button', onclick: editBoard, text: '編輯標題與說明' }),
      el('button', { class: 'btn small', type: 'button', onclick: addSection, text: '＋ 新增主題' }),
      el('button', { class: 'btn small', type: 'button', onclick: () => updateDoc(doc(db, 'boards', board.id), { locked: !board.locked }), text: board.locked ? '解除鎖定' : '鎖定看板' }),
      el('button', { class: 'btn small', type: 'button', onclick: openRoster, text: '匯入名單' }),
      el('button', { class: 'btn small', type: 'button', onclick: () => updateDoc(doc(db, 'boards', board.id), { archived: !board.archived }), text: board.archived ? '取消封存' : '封存' }),
    ) : null,
  );

  // 主題列表（含未分類）
  const known = new Set(state.sections.map((s) => s.id));
  const orphan = state.posts.filter((p) => !known.has(p.sectionId));
  const sections = [...state.sections];
  if (orphan.length) sections.push({ id: '__none', title: '未分類', desc: '', virtual: true });

  navEl.hidden = sections.length < 2;
  navEl.replaceChildren(...sections.map((s) => el('button', {
    type: 'button', text: s.title,
    onclick: () => sectionEls.get(s.id)?.root.scrollIntoView({ behavior: 'smooth', block: 'start' }),
  })));

  const byPost = new Map();
  for (const c of state.comments) {
    if (!byPost.has(c.postId)) byPost.set(c.postId, []);
    byPost.get(c.postId).push(c);
  }
  for (const list of byPost.values()) list.sort((a, b) => tsMillis(a.createdAt) - tsMillis(b.createdAt));

  const seenSections = new Set();
  const seenPosts = new Set();
  sections.forEach((s, idx) => {
    seenSections.add(s.id);
    const se = getSectionEl(s.id);
    const posts = (s.virtual ? orphan : state.posts.filter((p) => p.sectionId === s.id))
      .sort((a, b) => (b.pinned === true) - (a.pinned === true) || tsMillis(a.createdAt) - tsMillis(b.createdAt));
    se.head.replaceChildren(
      el('h2', {}, s.title, el('span', { class: 'count', text: `${posts.length} 則` })),
      state.isTeacher && !s.virtual ? el('div', { class: 'section-tools' },
        el('button', { class: 'btn small', type: 'button', disabled: idx === 0, onclick: () => moveSection(s, -1), text: '↑' }),
        el('button', { class: 'btn small', type: 'button', disabled: idx === state.sections.length - 1, onclick: () => moveSection(s, 1), text: '↓' }),
        el('button', { class: 'btn small', type: 'button', onclick: () => editSection(s), text: '編輯' }),
        el('button', { class: 'btn small danger', type: 'button', onclick: () => removeSection(s, posts.length), text: '刪除' }),
      ) : null,
    );
    se.desc.textContent = s.desc || '';
    se.desc.hidden = !s.desc;
    se.add.hidden = s.virtual || (!!board.locked && !state.isTeacher);
    se.add.onclick = () => openPost(s.id);

    const frag = [];
    for (const p of posts) {
      seenPosts.add(p.id);
      const ce = getCardEl(p.id);
      fillCard(ce, p, byPost.get(p.id) || []);
      frag.push(ce.root);
    }
    // 依序放入（移動現有節點，保留留言框的輸入內容）
    frag.forEach((node, i) => {
      if (se.posts.children[i] !== node) se.posts.insertBefore(node, se.posts.children[i] || null);
    });
    while (se.posts.children.length > frag.length) se.posts.lastChild.remove();
    se.empty.hidden = posts.length > 0;

    if (sectionsEl.children[idx] !== se.root) sectionsEl.insertBefore(se.root, sectionsEl.children[idx] || null);
  });
  for (const [id, se] of sectionEls) if (!seenSections.has(id)) { se.root.remove(); sectionEls.delete(id); }
  for (const [id, ce] of cardEls) if (!seenPosts.has(id)) { ce.root.remove(); cardEls.delete(id); }
}

function getSectionEl(id) {
  let se = sectionEls.get(id);
  if (se) return se;
  const head = el('div', { class: 'section-head' });
  const desc = el('p', { class: 'section-desc' });
  const add = el('button', { class: 'add-here', type: 'button', text: '＋ 在這裡發文' });
  const posts = el('div', { class: 'posts' });
  const empty = el('p', { class: 'empty', text: '還沒有貼文。' });
  const root = el('section', { class: 'section', id: `s-${id}` }, head, desc, add, posts, empty);
  se = { root, head, desc, add, posts, empty };
  sectionEls.set(id, se);
  return se;
}

function getCardEl(id) {
  let ce = cardEls.get(id);
  if (ce) return ce;
  const main = el('div', { class: 'card-main' });
  const actions = el('div', { class: 'card-actions' });
  const list = el('div');
  const input = el('input', { placeholder: '留言…', maxlength: '500', enterkeyhint: 'send' });
  const form = el('form', { class: 'comment-form' }, input, el('button', { class: 'btn small primary', type: 'submit', text: '送出' }));
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    requireIdent(() => sendComment(id, text, input));
  });
  const comments = el('div', { class: 'comments' }, list, form);
  const root = el('article', { class: 'card' }, main, actions, comments);
  ce = { root, main, actions, list, form, input };
  cardEls.set(id, ce);
  return ce;
}

function fillCard(ce, p, comments) {
  const locked = !!state.board?.locked && !state.isTeacher;
  ce.root.className = 'card' + (p.pinned ? ' pinned' : '') + (p.hidden ? ' hidden-post' : '') + (p.pending ? ' pending' : '');

  const meta = el('div', { class: 'card-meta' },
    el('span', { text: whoLabel(p) }),
    el('span', { text: p.pending ? '傳送中…' : fmtTime(p.createdAt) }),
    p.pinned ? el('span', { class: 'tag', text: '置頂' }) : null,
    p.method === 'roster' ? el('span', { class: 'tag', text: '未登入' }) : null,
    p.hidden ? el('span', { class: 'tag', text: '已隱藏' }) : null,
  );
  const kids = [meta];
  if (p.title) kids.push(el('h3', { text: p.title }));
  if (p.body) kids.push(el('div', { class: 'body', text: p.body }));
  if (p.image) kids.push(el('img', { class: 'photo', src: p.image, alt: p.title || '貼文圖片', loading: 'lazy' }));
  ce.main.replaceChildren(...kids);

  const likes = Array.isArray(p.likes) ? p.likes : [];
  const mine = state.user && likes.includes(state.user.uid);
  const acts = [
    el('button', {
      class: 'like' + (mine ? ' on' : ''), type: 'button',
      onclick: () => requireIdent(() => toggleLike(p, mine)),
      text: `${mine ? '❤️' : '🤍'} ${likes.length}`,
    }),
  ];
  if (state.isTeacher) {
    acts.push(
      el('button', { class: 'btn small', type: 'button', onclick: () => updatePost(p.id, { pinned: !p.pinned }), text: p.pinned ? '取消置頂' : '置頂' }),
      el('button', { class: 'btn small', type: 'button', onclick: () => updatePost(p.id, { hidden: !p.hidden }), text: p.hidden ? '顯示' : '隱藏' }),
      moveSelect(p),
      el('button', { class: 'btn small danger', type: 'button', onclick: () => removePost(p), text: '刪除' }),
    );
  } else if ((p.method === 'school' || p.method === 'openid') && state.user && p.uid === state.user.uid) {
    acts.push(el('button', { class: 'btn small danger', type: 'button', onclick: () => removePost(p), text: '刪除' }));
  }
  ce.actions.replaceChildren(...acts);

  const expanded = state.expanded.has(p.id);
  const shown = expanded ? comments : comments.slice(-2);
  const rows = [];
  if (comments.length > shown.length) {
    rows.push(el('button', { class: 'more', type: 'button', onclick: () => { state.expanded.add(p.id); renderAll(); }, text: `查看全部 ${comments.length} 則留言` }));
  }
  for (const c of shown) {
    rows.push(el('div', { class: 'comment' + (c.hidden ? ' hidden-post' : '') },
      el('span', { class: 'who', text: whoLabel(c) }),
      el('span', { class: 'text', text: c.body }),
      el('span', { class: 'muted', text: '　' + (c.pending ? '傳送中…' : fmtTime(c.createdAt)) }),
      state.isTeacher ? el('span', { class: 'ctools' },
        el('button', { class: 'more', type: 'button', onclick: () => updateDoc(doc(db, 'boards', state.boardId, 'comments', c.id), { hidden: !c.hidden }), text: c.hidden ? '顯示' : '隱藏' }),
        el('button', { class: 'more', type: 'button', onclick: () => { if (confirm('確定刪除這則留言？')) deleteDoc(doc(db, 'boards', state.boardId, 'comments', c.id)); }, text: '刪除' }),
      ) : null,
    ));
  }
  ce.list.replaceChildren(...rows);
  ce.form.hidden = locked;
}

function moveSelect(p) {
  const sel = el('select', { class: 'btn small', 'aria-label': '移到主題' },
    el('option', { value: '', text: '移到…' }),
    ...state.sections.filter((s) => s.id !== p.sectionId).map((s) => el('option', { value: s.id, text: s.title })),
  );
  sel.addEventListener('change', () => { if (sel.value) updatePost(p.id, { sectionId: sel.value }); });
  return sel;
}

// ---------- 動作 ----------
function myAuthor() {
  if (state.isTeacher) return { uid: state.user.uid, cls: '', seat: '', name: '老師', method: 'teacher' };
  return { uid: state.user.uid, cls: state.ident.cls, seat: state.ident.seat, name: state.ident.name, method: state.ident.method };
}

async function sendComment(postId, text, input) {
  input.value = '';
  try {
    await addDoc(collection(db, 'boards', state.boardId, 'comments'), {
      postId, body: text, ...myAuthor(), hidden: false, createdAt: serverTimestamp(),
    });
  } catch (e) {
    input.value = text;
    toast('留言失敗：' + errText(e));
  }
}

async function toggleLike(p, mine) {
  try {
    await updateDoc(doc(db, 'boards', state.boardId, 'posts', p.id), {
      likes: mine ? arrayRemove(state.user.uid) : arrayUnion(state.user.uid),
    });
  } catch (e) { toast('按讚失敗：' + errText(e)); }
}

function updatePost(id, data) {
  return updateDoc(doc(db, 'boards', state.boardId, 'posts', id), data).catch((e) => toast(errText(e)));
}

async function removePost(p) {
  if (!confirm('確定刪除這則貼文？刪除後無法復原（老師也可以改用「隱藏」）。')) return;
  try {
    await deleteDoc(doc(db, 'boards', state.boardId, 'posts', p.id));
    const batch = writeBatch(db);
    state.comments.filter((c) => c.postId === p.id).forEach((c) => batch.delete(doc(db, 'boards', state.boardId, 'comments', c.id)));
    if (state.isTeacher) await batch.commit();
  } catch (e) { toast('刪除失敗：' + errText(e)); }
}

async function editBoard() {
  const b = state.board;
  const title = prompt('看板名稱', b.title || '');
  if (title == null) return;
  const desc = prompt('看板說明（可留空）', b.desc || '');
  if (desc == null) return;
  updateDoc(doc(db, 'boards', b.id), { title: title.trim(), desc: desc.trim() }).catch((e) => toast(errText(e)));
}

async function addSection() {
  const title = prompt('主題名稱');
  if (!title) return;
  const order = Math.max(0, ...state.sections.map((s) => s.order ?? 0)) + 1;
  addDoc(collection(db, 'boards', state.boardId, 'sections'), {
    title: title.trim(), desc: '', order, createdAt: serverTimestamp(),
  }).catch((e) => toast(errText(e)));
}

async function editSection(s) {
  const title = prompt('主題名稱', s.title);
  if (title == null) return;
  const desc = prompt('主題說明（可留空）', s.desc || '');
  if (desc == null) return;
  updateDoc(doc(db, 'boards', state.boardId, 'sections', s.id), { title: title.trim(), desc: desc.trim() }).catch((e) => toast(errText(e)));
}

async function moveSection(s, dir) {
  const list = state.sections;
  const i = list.findIndex((x) => x.id === s.id);
  const j = i + dir;
  if (j < 0 || j >= list.length) return;
  const batch = writeBatch(db);
  list.forEach((x, k) => {
    let order = k;
    if (k === i) order = j;
    else if (k === j) order = i;
    batch.update(doc(db, 'boards', state.boardId, 'sections', x.id), { order });
  });
  batch.commit().catch((e) => toast(errText(e)));
}

async function removeSection(s, count) {
  const msg = count ? `「${s.title}」裡有 ${count} 則貼文，刪除主題後它們會移到「未分類」。確定刪除？` : `確定刪除主題「${s.title}」？`;
  if (!confirm(msg)) return;
  deleteDoc(doc(db, 'boards', state.boardId, 'sections', s.id)).catch((e) => toast(errText(e)));
}

// ---------- 發文 ----------
let postImage = '';

$('#fab').addEventListener('click', () => openPost(state.sections[0]?.id));

function openPost(sectionId) {
  if (!state.sections.length) { toast('老師還沒有建立主題'); return; }
  requireIdent(() => {
    const f = $('#postForm');
    f.reset();
    postImage = '';
    $('#postPreview').hidden = true;
    $('#postErr').hidden = true;
    f.sectionId.replaceChildren(...state.sections.map((s) => el('option', { value: s.id, text: s.title })));
    if (sectionId) f.sectionId.value = sectionId;
    $('#postDialog').showModal();
  });
}

$('#postForm').image.addEventListener('change', async (ev) => {
  const file = ev.target.files[0];
  postImage = '';
  $('#postPreview').hidden = true;
  if (!file) return;
  const btn = $('#postSubmit');
  btn.disabled = true;
  btn.textContent = '處理圖片中…';
  try {
    postImage = await compressImage(file);
    $('#postPreview').src = postImage;
    $('#postPreview').hidden = false;
  } catch (e) {
    toast('無法讀取這張圖片');
  } finally {
    btn.disabled = false;
    btn.textContent = '送出';
  }
});

// 平板照片通常 3–5 MB，先縮到長邊 1280 像素、約 300 KB 內
async function compressImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = rej;
      i.src = url;
    });
    let max = 1280;
    for (let tries = 0; tries < 6; tries++) {
      const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.round(img.naturalWidth * scale);
      const h = Math.round(img.naturalHeight * scale);
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      for (const q of [0.78, 0.65, 0.5]) {
        const data = c.toDataURL('image/jpeg', q);
        if (data.length <= 450000) return data;
      }
      max = Math.round(max * 0.75);
    }
    throw new Error('圖片太大');
  } finally {
    URL.revokeObjectURL(url);
  }
}

$('#postForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const body = f.body.value.trim();
  if (!body && !postImage) {
    const err = $('#postErr');
    err.textContent = '請輸入內容或選一張圖片。';
    err.hidden = false;
    return;
  }
  const data = {
    sectionId: f.sectionId.value,
    title: f.title.value.trim(),
    body,
    image: postImage,
    ...myAuthor(),
    hidden: false,
    pinned: false,
    likes: [],
    createdAt: serverTimestamp(),
  };
  $('#postDialog').close();
  // 不等待：畫面上會先出現（傳送中），存好後自動變成正式卡片
  addDoc(collection(db, 'boards', state.boardId, 'posts'), data)
    .catch((e) => toast('發文失敗：' + errText(e), 5000));
  setTimeout(() => {
    sectionEls.get(data.sectionId)?.posts.lastElementChild?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, 300);
});

// ---------- 名單（老師） ----------
function openRoster() {
  $('#rosterForm').reset();
  $('#rosterMsg').hidden = true;
  $('#rosterDialog').showModal();
}

$('#rosterForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const msg = $('#rosterMsg');
  const lines = ev.target.rows.value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const rows = [];
  const bad = [];
  for (const line of lines) {
    const parts = line.split(/[,，\t]/).map((x) => x.trim()).filter((x) => x !== '');
    let email = '';
    if (parts.length && parts[parts.length - 1].includes('@')) email = parts.pop().toLowerCase();
    if (parts.length < 3) { bad.push(line); continue; }
    rows.push({ cls: normCls(parts[0]), seat: normSeat(parts[1]), name: parts.slice(2).join(' '), email });
  }
  if (!rows.length) {
    msg.textContent = '沒有可匯入的資料，請確認格式：班級, 座號, 姓名';
    msg.hidden = false;
    return;
  }
  try {
    for (let i = 0; i < rows.length; i += 200) {
      const batch = writeBatch(db);
      rows.slice(i, i + 200).forEach((r) => {
        const { email, ...entry } = r;
        batch.set(doc(db, 'roster', `${r.cls}-${r.seat}`), r.email ? r : entry);
        if (email) batch.set(doc(db, 'rosterEmail', email), entry);
      });
      await batch.commit();
    }
    const withEmail = rows.filter((r) => r.email).length;
    msg.textContent = `已匯入 ${rows.length} 位學生（其中 ${withEmail} 位有學校帳號）。` + (bad.length ? ` 有 ${bad.length} 行格式不對已略過。` : '');
  } catch (e) {
    msg.textContent = '匯入失敗：' + errText(e);
  }
  msg.hidden = false;
});
