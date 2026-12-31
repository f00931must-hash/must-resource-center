import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import { getFirestore, doc, getDoc, getDocs, collection, query, where } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';
import { firebaseConfig } from '../../firebase-config.js';
import { helperUi } from '../client.mjs?v=20261231-pilot1';
import { helperAccounts } from '../config.mjs';
const app = initializeApp(firebaseConfig), auth = getAuth(app), db = getFirestore(app);
const $ = id => document.getElementById(id);
let generation = 0, toastTimer;
function toast(message) { $('toast').textContent = message; $('toast').classList.remove('hidden'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.add('hidden'), 7000); }
const ui = helperUi({ auth, toast }); ui.loginPanel();
$('deploymentState').textContent = helperAccounts.enabled ? '隔離試用頁：只進行指定測試帳號的登入設定，正式流程尚未全面切換。' : '準備中的試用頁：密碼後端尚未啟用，暫時不能建立或重設平台密碼。原本 Google 登入不受影響。';
$('googleLogin').onclick = async () => { try { await signInWithPopup(auth, new GoogleAuthProvider()); } catch { toast('Google 登入未完成，請稍後再試。'); } };
$('logout').onclick = () => signOut(auth);
onAuthStateChanged(auth, async user => {
  const epoch = ++generation;
  $('accountList').replaceChildren(); $('teacherPanel').classList.add('hidden'); $('helperPanel').classList.add('hidden');
  $('accountPage').classList.add('hidden'); $('loginPage').classList.toggle('hidden', Boolean(user));
  if (!user) return;
  try {
    const resultState = await ui.validatePasswordLogin(user);
    if (resultState?.signedOut) { if (!auth.currentUser) toast(resultState.message); return; }
    if (generation !== epoch || auth.currentUser?.uid !== user.uid) return;
    const email = String(user.email || '').toLowerCase(), snap = await getDoc(doc(db, 'portalUsers', email));
    if (generation !== epoch) return;
    const member = snap.data();
    if (!snap.exists() || member.enabled !== true || !['teacher', 'admin', 'assistant'].includes(member.role)) throw new Error('此帳號尚未加入或已停用，請洽個管老師。');
    const token = await user.getIdTokenResult();
    if (member.role !== 'assistant' && token.signInProvider !== 'google.com') throw new Error('老師請使用原本的 Google 登入。');
    $('accountPage').classList.remove('hidden'); $('accountName').textContent = member.displayName || email; $('accountEmail').textContent = email;
    $('status').textContent = member.role === 'assistant' ? '已登入原小幫手身分；本頁不會搬移或重建任何資料。' : '老師 Google 登入正常；可查看自己名下的小幫手帳號。';
    if (member.role === 'assistant') { $('helperPanel').classList.remove('hidden'); return; }
    const result = await getDocs(query(collection(db, 'portalUsers'), where('ownerEmail', '==', email)));
    if (generation !== epoch) return;
    $('teacherPanel').classList.remove('hidden');
    const helpers = result.docs.map(item => ({ ...item.data(), email: item.id })).filter(item => item.role === 'assistant');
    for (const helper of helpers) {
      const row = document.createElement('article'); row.className = 'account-row';
      const content = document.createElement('div'), name = document.createElement('strong'), account = document.createElement('p');
      name.textContent = helper.displayName || helper.email; account.textContent = helper.email + (helper.enabled === true ? '｜使用中' : '｜已停用'); content.append(name, account);
      const button = document.createElement('button'); button.className = 'btn ghost'; button.textContent = '登入帳號／設定密碼'; button.disabled = !helperAccounts.enabled || helper.enabled !== true;
      button.onclick = () => ui.passwordDialog(helper.email); row.append(content, button); $('accountList').append(row);
    }
    if (!helpers.length) $('accountList').textContent = '目前沒有自己名下的小幫手。此試用頁不會自動新增或修改名單。';
  } catch (error) { if (generation !== epoch) return; await signOut(auth); toast(error.message || '無法讀取帳號，請稍後重試。'); }
});
