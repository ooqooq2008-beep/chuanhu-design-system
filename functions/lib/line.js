// LINE Messaging API（官方 API，直接用 fetch，不另外裝 SDK）
// 文件：https://developers.line.biz/en/reference/messaging-api/
'use strict';

const API = 'https://api.line.me/v2/bot';
const DATA_API = 'https://api-data.line.me/v2/bot';

function makeLine(accessToken) {
    const auth = { Authorization: 'Bearer ' + accessToken };

    async function getJson(url) {
        const res = await fetch(url, { headers: auth });
        if (!res.ok) throw new Error('LINE ' + res.status + ' ' + url);
        return res.json();
    }

    return {
        // 群組成員名字（成員沒加好友也查得到群組內的顯示名稱）
        async memberName(groupId, userId) {
            try {
                const p = await getJson(API + '/group/' + encodeURIComponent(groupId) + '/member/' + encodeURIComponent(userId));
                return p.displayName || '';
            } catch (e) {
                return '';
            }
        },
        async groupName(groupId) {
            try {
                const g = await getJson(API + '/group/' + encodeURIComponent(groupId) + '/summary');
                return g.groupName || '';
            } catch (e) {
                return '';
            }
        },
        // 照片原檔。LINE 端只保存一段時間（期限未確認），webhook 收到就要下載
        async content(messageId) {
            const res = await fetch(DATA_API + '/message/' + encodeURIComponent(messageId) + '/content', { headers: auth });
            if (!res.ok) throw new Error('LINE content ' + res.status);
            return { buffer: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get('content-type') || 'image/jpeg' };
        },
        // 主動推播：會算進每月則數（輕用量 200 則／月）。只用在每天早上推給家信本人。
        async push(to, text) {
            const res = await fetch(API + '/message/push', {
                method: 'POST',
                headers: { ...auth, 'Content-Type': 'application/json' },
                body: JSON.stringify({ to, messages: [{ type: 'text', text }] })
            });
            if (!res.ok) throw new Error('LINE push ' + res.status + ' ' + (await res.text()));
        },
        // 回覆：不算則數，但群組成員都看得到。預設關閉（REPLY_IN_GROUP）。
        async reply(replyToken, text) {
            const res = await fetch(API + '/message/reply', {
                method: 'POST',
                headers: { ...auth, 'Content-Type': 'application/json' },
                body: JSON.stringify({ replyToken, messages: [{ type: 'text', text }] })
            });
            if (!res.ok) throw new Error('LINE reply ' + res.status);
        }
    };
}

module.exports = { makeLine };
