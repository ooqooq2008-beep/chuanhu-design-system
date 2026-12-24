// Claude API：只送需要解析的那一句，或收工整理時當天的文字
'use strict';

const Anthropic = require('@anthropic-ai/sdk');

const DEFAULT_MODEL = 'claude-opus-5-5';

function makeClaude(apiKey, model) {
    const client = new Anthropic({ apiKey });

    // 回傳 JSON 物件；被拒絕或格式壞掉就丟錯，呼叫端記錄後跳過，不寫半套資料
    async function json({ system, user, schema, effort, maxTokens }) {
        const res = await client.beta.messages.create({
            model: model || DEFAULT_MODEL,
            max_tokens: maxTokens || 4000,
            // 安全分類器誤擋時，伺服器自動換模型重跑
            betas: ['server-side-fallback-2026-07-01'],
            fallbacks: 'default',
            output_config: { effort: effort || 'low', format: { type: 'json_schema', schema } },
            system,
            messages: [{ role: 'user', content: user }]
        });
        if (res.stop_reason === 'refusal') throw new Error('Claude 拒絕處理這則內容');
        if (res.stop_reason === 'max_tokens') throw new Error('Claude 回覆太長被截斷');
        const text = res.content.filter(b => b.type === 'text').map(b => b.text).join('');
        return JSON.parse(text);
    }

    return { json };
}

module.exports = { makeClaude, DEFAULT_MODEL };
