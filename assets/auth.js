// 川互設計 - 共用登入閘門
// 依賴：firebase-app-compat、firebase-auth-compat、firebase-config.js
// 用法：在頁面最後呼叫 ChuanhuAuth.gate(['assets/xxx.js'])
//       登入成功後才依序載入主程式，未登入前不會讀寫任何雲端資料。
(function () {
    'use strict';

    if (!firebase.apps.length) {
        firebase.initializeApp(window.FIREBASE_CONFIG);
    }
    const auth = firebase.auth();
    auth.languageCode = 'zh-TW';

    const ERROR_TEXT = {
        'auth/invalid-email': 'Email 格式不正確',
        'auth/user-disabled': '這個帳號已被停用',
        'auth/user-not-found': '帳號或密碼錯誤',
        'auth/wrong-password': '帳號或密碼錯誤',
        'auth/invalid-credential': '帳號或密碼錯誤',
        'auth/invalid-login-credentials': '帳號或密碼錯誤',
        'auth/too-many-requests': '嘗試次數太多，請稍後再試',
        'auth/network-request-failed': '網路連線失敗，請檢查網路'
    };

    function el(tag, attrs, children) {
        const node = document.createElement(tag);
        Object.entries(attrs || {}).forEach(([k, v]) => {
            if (k === 'style') node.style.cssText = v;
            else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
            else node.setAttribute(k, v);
        });
        (children || []).forEach(c => node.append(c));
        return node;
    }

    const FONT = "'Inter','Noto Sans TC',sans-serif";
    const inputStyle = 'width:100%;box-sizing:border-box;padding:12px 14px;border:1px solid #cbd5e1;border-radius:10px;font-size:16px;margin-top:6px;font-family:' + FONT;

    function buildOverlay() {
        const msg = el('div', { style: 'min-height:20px;font-size:14px;color:#dc2626;margin-top:12px' });
        const email = el('input', { type: 'email', autocomplete: 'username', placeholder: 'name@example.com', style: inputStyle });
        const pass = el('input', { type: 'password', autocomplete: 'current-password', style: inputStyle });
        const btn = el('button', { type: 'submit', style: 'width:100%;margin-top:16px;padding:12px;border:0;border-radius:10px;background:#0f172a;color:#fff;font-size:16px;font-weight:600;cursor:pointer;font-family:' + FONT }, ['登入']);
        const forgot = el('button', {
            type: 'button',
            style: 'margin-top:14px;background:none;border:0;color:#475569;font-size:14px;text-decoration:underline;cursor:pointer;font-family:' + FONT,
            onclick: async () => {
                msg.style.color = '#dc2626';
                if (!email.value) { msg.textContent = '請先輸入 Email，再按忘記密碼'; return; }
                try {
                    await auth.sendPasswordResetEmail(email.value.trim());
                    msg.style.color = '#047857';
                    msg.textContent = '重設密碼信已寄出，請到信箱收信';
                } catch (e) {
                    msg.textContent = ERROR_TEXT[e.code] || '寄送失敗：' + e.message;
                }
            }
        }, ['忘記密碼']);

        const form = el('form', {
            style: 'background:#fff;width:100%;max-width:360px;padding:32px 28px;border-radius:18px;border:1px solid #e2e8f0',
            onsubmit: async (ev) => {
                ev.preventDefault();
                msg.style.color = '#dc2626';
                msg.textContent = '';
                btn.disabled = true;
                btn.textContent = '登入中…';
                try {
                    await auth.signInWithEmailAndPassword(email.value.trim(), pass.value);
                } catch (e) {
                    msg.textContent = ERROR_TEXT[e.code] || '登入失敗：' + e.message;
                } finally {
                    btn.disabled = false;
                    btn.textContent = '登入';
                }
            }
        }, [
            el('div', { style: 'font-size:22px;font-weight:800;color:#0f172a' }, ['川互設計']),
            el('div', { style: 'font-size:14px;color:#64748b;margin:4px 0 24px' }, ['數位管理中心，請先登入']),
            el('label', { style: 'font-size:13px;font-weight:600;color:#334155' }, ['Email', email]),
            el('div', { style: 'height:14px' }),
            el('label', { style: 'font-size:13px;font-weight:600;color:#334155' }, ['密碼', pass]),
            btn, msg, forgot
        ]);

        return el('div', {
            id: 'chuanhu-login',
            style: 'position:fixed;inset:0;z-index:99999;display:none;align-items:center;justify-content:center;padding:16px;background:#f1f5f9;font-family:' + FONT
        }, [form]);
    }

    function buildUserBadge(user) {
        return el('div', {
            id: 'chuanhu-user',
            style: 'position:fixed;right:12px;bottom:12px;z-index:9999;display:flex;gap:8px;align-items:center;background:#fff;border:1px solid #e2e8f0;border-radius:999px;padding:6px 6px 6px 12px;font-size:12px;color:#475569;font-family:' + FONT
        }, [
            el('span', {}, [user.email]),
            el('button', {
                type: 'button',
                style: 'border:0;background:#f1f5f9;border-radius:999px;padding:6px 10px;font-size:12px;cursor:pointer;color:#0f172a',
                onclick: () => auth.signOut().then(() => location.reload())
            }, ['登出'])
        ]);
    }

    function loadScriptsInOrder(srcs) {
        return srcs.reduce((p, src) => p.then(() => new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = src;
            s.onload = resolve;
            s.onerror = () => reject(new Error('載入失敗：' + src));
            document.body.appendChild(s);
        })), Promise.resolve());
    }

    window.ChuanhuAuth = {
        auth,
        currentUser: () => auth.currentUser,
        // options.badgeOffset：手機版底部有分頁列時，把登出按鈕往上移（px）
        gate(scripts, options) {
            const opts = options || {};
            const overlay = buildOverlay();
            let started = false;
            const mountOverlay = () => document.body.appendChild(overlay);
            if (document.body) mountOverlay(); else document.addEventListener('DOMContentLoaded', mountOverlay);

            auth.onAuthStateChanged(user => {
                if (!user) {
                    overlay.style.display = 'flex';
                    return;
                }
                overlay.style.display = 'none';
                if (started) return;
                started = true;
                const badge = buildUserBadge(user);
                if (opts.badgeOffset && window.innerWidth < 768) badge.style.bottom = opts.badgeOffset + 'px';
                document.body.appendChild(badge);
                loadScriptsInOrder(scripts || []).catch(err => alert(err.message));
            });
        }
    };
})();
