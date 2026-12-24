// 冒烟测试用的本机 Mock 模型服务（OpenAI 兼容 /v1/chat/completions）。
// 不联网，仅用于验证「页面 → 本机 server.mjs → 上游模型」整条链路。
import http from 'node:http';

export const MOCK_ANALYSIS = {
  language: '日语',
  language_code: 'ja',
  scene: '放学后的黄昏天台，两个穿校服的学生并肩望着落日；女孩抬手遮住余晖，男孩指向天边刚亮起的星。',
  dialogue: [
    {
      speaker: '少女',
      original: 'ねえ、見て。夕日がこんなに近いよ。',
      reading: 'ねえ、みて。ゆうひがこんなにちかいよ。',
      translation: '喂，你看。夕阳离我们这么近。',
      note: '「見て」是「見る」的て形，用来招呼对方注意；「こんなに」带着抑制不住的感叹。',
    },
    {
      speaker: '少年',
      original: '今日だけは、帰りたくないな。',
      reading: 'きょうだけは、かえりたくないな。',
      translation: '就只有今天，真不想回家啊。',
      note: '「だけは」强调唯独今天；「～たくないな」是自言自语式的愿望，语气很轻。',
    },
  ],
  no_dialogue_reason: '',
  vocabulary: [
    { word: '夕日', reading: 'ゆうひ', pos: '名词', meaning: '夕阳', note: '常和「夕焼け（晚霞）」一起记；「夕日が近い」写出夕阳仿佛触手可及。' },
    { word: 'こんなに', reading: 'こんなに', pos: '副词', meaning: '这么，如此', note: '表示程度超出预期，口语里常带感叹；比「とても」更有现场感。' },
    { word: '帰りたくない', reading: 'かえりたくない', pos: '动词短语', meaning: '不想回去', note: '「帰る」→「帰りたい」→「帰りたくない」，把「い」变成「くない」。' },
    { word: '放課後', reading: 'ほうかご', pos: '名词', meaning: '放学后', note: '校园题材高频词；指下课后到天黑前的那段时间。' },
  ],
  grammar: [
    { point: '～て（見て）', explanation: '动词て形用于轻声请求或提醒对方做某事，语气比命令柔和。「ねえ、見て」就是拉对方来看。' },
    { point: 'だけは', explanation: '表示「唯独……」。把「だけ」和提示助词「は」叠用，后面常接说话人强烈的感情或判断。' },
    { point: '～たくない', explanation: '一类形容词「～たい」的否定形式：「たい」变成「たくない」。这里加「な」是自言自语式的感叹。' },
  ],
  culture: '日本校园剧常把「放学后的天台」当作青春对话的舞台；黄昏（夕暮れ）用来暗示一天里最自由也最短暂的时光，落日因此成了心境的投射。',
  takeaway: '「夕日がこんなに近いよ」——一个「こんなに」，把眼前的风景变成了只属于两个人的瞬间。',
};

// 考级模式（日语 N2）下 Mock 模型返回的结构化结果：带级别、考级详解、搭配、易混、考点、例句与统计
export const MOCK_N2 = {
  language: '日语',
  language_code: 'ja',
  scene: '放学后的黄昏天台，两个穿校服的学生并肩望着落日；女孩抬手遮住余晖，男孩指向天边刚亮起的星。',
  dialogue: [
    {
      speaker: '少女',
      original: 'ねえ、見て。夕日がこんなに近いよ。',
      reading: 'ねえ、みて。ゆうひがこんなにちかいよ。',
      translation: '喂，你看。夕阳离我们这么近。',
      note: '「見て」是「見る」的て形，用来招呼对方注意；「こんなに」带着抑制不住的感叹。',
    },
    {
      speaker: '少年',
      original: '今日だけは、帰りたくないな。',
      reading: 'きょうだけは、かえりたくないな。',
      translation: '就只有今天，真不想回家啊。',
      note: '「だけは」强调唯独今天；「～たくないな」是自言自语式的愿望，语气很轻。',
    },
  ],
  no_dialogue_reason: '',
  vocabulary: [
    {
      word: '夕日', reading: 'ゆうひ', pos: '名词', level: 'N2 核心', meaning: '夕阳',
      detail: '「夕日（ゆうひ）」指傍晚西沉的太阳，是 N2 阅读与听力里常见的景物词。本句用「夕日が近い」把距离感拟人化，写出夕阳仿佛触手可及。常与「夕焼け（晚霞）」一起记，注意「日」在此读「ひ」而非「にち」。',
      collocations: ['夕日が沈む', '夕日に染まる'], confusables: ['夕焼け：侧重天空的晚霞', '朝日：早晨的太阳'],
      exam_tip: '「夕日」与「夕焼け」的搭配对象不同，读解题常考。', example: '山の向こうに夕日が沈んでいく。', example_translation: '夕阳正沉向山的那一边。',
      note: '',
    },
    {
      word: '近い', reading: 'ちかい', pos: '形容词', level: 'N2 常见', meaning: '近的',
      detail: '一类形容词「近い」表示距离或时间上的接近，反义词是「遠い」。本句「こんなに近い」用程度副词「こんなに」修饰，强调比预想中近得多。注意修饰名词时用「近い＋名词」，与「近く」的副词用法区分。',
      collocations: ['目が近い', '近いうちに'], confusables: ['近く：名词/副词，附近', '親しい：关系亲近'],
      exam_tip: '「近いうちに」是 N2 高频固定表达，意为「不久之后」。', example: '駅は思ったより近いです。', example_translation: '车站比想象中要近。',
      note: '',
    },
    {
      word: '帰りたくない', reading: 'かえりたくない', pos: '动词短语', level: 'N3 基础复习', meaning: '不想回去',
      detail: '由「帰る」的ます形词干「帰り」加愿望助动词「たい」构成「帰りたい」，否定为「帰りたくない」。本句「帰りたくないな」加终助词「な」表示自言自语式的感叹愿望。注意「たい」的否定是把「い」变「くない」，不是「たくないです」以外的形式。',
      collocations: ['家に帰りたい', '帰りたくない気持ち'], confusables: ['帰らない：单纯否定，不想回去', '戻りたくない：不想回到原处'],
      exam_tip: '「～たい」否定形变形是语法填空常考点。', example: '今日はもう帰りたくない。', example_translation: '今天已经不想回去了。',
      note: '',
    },
  ],
  grammar: [
    { point: '～て（見て）', explanation: '动词て形用于轻声请求或提醒对方做某事，语气比命令柔和。「ねえ、見て」就是拉对方来看。' },
    { point: 'だけは', explanation: '表示「唯独……」。把「だけ」和提示助词「は」叠用，后面常接说话人强烈的感情或判断。' },
    { point: '～たくない', explanation: '一类形容词「～たい」的否定形式：「たい」变成「たくない」。这里加「な」是自言自语式的感叹。' },
  ],
  culture: '日本校园剧常把「放学后的天台」当作青春对话的舞台；黄昏（夕暮れ）用来暗示一天里最自由也最短暂的时光，落日因此成了心境的投射。',
  takeaway: '考点速记：「夕日が近い」用「こんなに」强调程度；「～たくない」是「たい」的否定形。',
  study: { mode: 'n2', summary: '本句 N2 考级词 3 个：N2 核心 1 · N2 常见 1 · N3 基础复习 1', note: '' },
};

// 考级模式（英语四六级）下 Mock 模型返回的结构化结果
export const MOCK_CET = {
  language: '英语',
  language_code: 'en',
  scene: '毕业前最后一晚，两个室友站在宿舍楼下，望着亮着灯的窗口，语气里带着不舍。',
  dialogue: [
    {
      speaker: 'Emma',
      original: "I never thought I'd appreciate this place so much until I had to leave it.",
      reading: '',
      translation: '直到不得不离开，我才发现自己会这么留恋这个地方。',
      note: '「never thought ... until ...」是「直到……才……」的强调说法，口语里常带感慨。',
    },
    {
      speaker: 'Leo',
      original: 'We should cherish every opportunity to say a proper goodbye.',
      reading: '',
      translation: '我们应该珍惜每一次好好道别的机会。',
      note: '「cherish」比「value」更有情感温度；「proper」在这里是「正式的、像样的」。',
    },
  ],
  no_dialogue_reason: '',
  vocabulary: [
    {
      word: 'appreciate', reading: '/əˈpriːʃieɪt/', pos: 'v.', level: '四级核心', meaning: '珍惜；感激；欣赏',
      detail: 'appreciate 由词根 preci（价值，同 price）加 ap- 构成，本义「认识到……的价值」，本句取「珍惜、留恋」义。四六级常考其「感激」「欣赏」义，后接名词或动名词，不接不定式。写作中可用 I would appreciate it if... 表达礼貌请求。',
      collocations: ['appreciate your help', 'I would appreciate it if...'], confusables: ['appreciate + doing：感激做某事', 'appreciate + to do：错误搭配'],
      exam_tip: 'I would appreciate it if... 是书信写作高频句型，it 不能省。', example: 'I really appreciate your taking the time to help me.', example_translation: '非常感谢你抽时间帮我。',
      note: '',
    },
    {
      word: 'cherish', reading: '/ˈtʃerɪʃ/', pos: 'v.', level: '六级核心', meaning: '珍惜；珍爱',
      detail: 'cherish 源自法语 cher（亲爱的），强调把某人或某段记忆「放在心上珍视」，比 value 更带感情色彩。本句「cherish every opportunity」是「珍视每一次机会」。六级阅读中常与 memory、friendship、hope 等搭配，写作里可替代 love 提升表达。',
      collocations: ['cherish the memory', 'cherish every moment'], confusables: ['cherish：带情感的珍爱', 'value：侧重价值判断的重视'],
      exam_tip: 'cherish 不接不定式，常接名词或 memory / friendship 等抽象名词。', example: 'She cherishes the letters her grandmother wrote to her.', example_translation: '她珍藏着祖母写给她的信。',
      note: '',
    },
    {
      word: 'opportunity', reading: '/ˌɒpəˈtjuːnəti/', pos: 'n.', level: '四级核心', meaning: '机会',
      detail: 'opportunity 源自拉丁语 ob portum（顺风入港），本义「有利时机」，今指「机会」，多指难得的、有利的时机。本句「every opportunity to say a proper goodbye」用不定式作后置定语。四六级常考搭配；与 chance 相比，opportunity 更正式，常指有助于达成目标的良机。',
      collocations: ['take the opportunity to do', 'a golden opportunity'], confusables: ['opportunity：正式、有利的时机', 'chance：偶然性更强的机会'],
      exam_tip: 'opportunity 后接 to do 或 of doing，写作中常用 seize / grasp the opportunity。', example: 'Studying abroad gave her the opportunity to experience a new culture.', example_translation: '留学给了她体验新文化的机会。',
      note: '',
    },
  ],
  grammar: [
    { point: 'not ... until ...', explanation: '「never thought ... until ...」表示「直到……才意识到……」，until 引导时间状语，主句用过去时。' },
    { point: 'have to do / had to', explanation: '「had to leave it」是 have to 的过去式，表示过去因客观情况不得不做某事。' },
  ],
  culture: '欧美校园剧常用毕业前最后一晚的楼前告别来收束一段青春故事，「a proper goodbye」体现英语文化里对好好道别的重视。',
  takeaway: '考点速记：appreciate + doing；I would appreciate it if...；cherish 侧重带情感的珍视。',
  study: { mode: 'cet', summary: '本句四六级考级词 3 个：四级核心 2 · 六级核心 1', note: '' },
};

function mockModeOf(system = '') {
  if (/【考级模式：日语 N2】/.test(system)) return 'n2';
  if (/【考级模式：英语四六级】/.test(system)) return 'cet';
  return 'general';
}

// 从截图 data URL 读出像素尺寸（用来验证省 Token 的 720p / 480p 缩图是否真的变小）
function imageSizeFromDataUrl(url = '') {
  const m = /^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/s.exec(url);
  if (!m) return null;
  const buf = Buffer.from(m[2], 'base64');
  if (m[1] === 'png' && buf.length >= 24) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (m[1] === 'jpeg' || m[1] === 'jpg') {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xFF) { i += 1; continue; }
      const marker = buf[i + 1];
      if (marker === 0xD8 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) { i += 2; continue; }
      const len = buf.readUInt16BE(i + 2);
      if (marker >= 0xC0 && marker <= 0xCF && ![0xC4, 0xC8, 0xCC].includes(marker)) {
        return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
  }
  return null;
}

export function startMockAI({ delayMs = 450, port = 0 } = {}) {
  const state = { requests: [], delayMs };

  const server = http.createServer(async (req, res) => {
    const send = (status, payload) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(payload));
    };
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const raw = Buffer.concat(chunks).toString('utf8');
      if (req.method !== 'POST' || !/\/chat\/completions$/.test(req.url || '')) {
        send(404, { error: { message: 'Not found (mock)' } });
        return;
      }
      let body;
      try { body = JSON.parse(raw); } catch { send(400, { error: { message: 'Bad JSON (mock)' } }); return; }
      const userMsg = (body.messages || []).find((m) => m.role === 'user');
      const content = userMsg?.content;
      const hasImage = Array.isArray(content) && content.some((p) => p?.type === 'image_url');
      const userText = Array.isArray(content)
        ? content.filter((p) => p.type === 'text').map((p) => p.text || '').join('\n')
        : String(content || '');
      const imageUrl = Array.isArray(content) ? (content.find((p) => p?.type === 'image_url')?.image_url?.url || '') : '';
      const system = body.messages?.find((m) => m.role === 'system')?.content || '';
      const promptMode = mockModeOf(system);
      // 测试连接没有图片且 system 是连通性测试角色；纯文字解析（无图）也有结构化提示词，按解析处理
      const isTest = !hasImage && /connectivity tester/i.test(system);
      const imageSize = hasImage ? imageSizeFromDataUrl(imageUrl) : null;
      const entry = {
        kind: isTest ? 'test' : 'analyze',
        url: req.url,
        model: body.model,
        auth: req.headers.authorization || '',
        session: req.headers['x-opencode-session'] || '',
        userAgent: req.headers['user-agent'] || '',
        system,
        promptMode,
        userText,
        hasImage,
        textOnly: /【输入方式：纯文字，未上传截图】/.test(system),
        imagePrefix: imageUrl.slice(0, 32),
        imageLength: imageUrl.length,
        imageWidth: imageSize?.width || 0,
        imageHeight: imageSize?.height || 0,
        thinking: body.thinking ?? null,
        maxTokens: body.max_tokens ?? null,
        reasoningEffort: body.reasoning_effort ?? null,
      };
      state.requests.push(entry);
      const delay = Number(state.delayMs) || 0;
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));

      if (body.model === 'mock-401' || !req.headers.authorization) {
        send(401, { error: { message: 'Invalid API key (mock)' } });
        return;
      }
      if (isTest) {
        send(200, { model: body.model, choices: [{ message: { role: 'assistant', content: 'OK' } }] });
        return;
      }
      const payload = body.model === 'mock-general'
        ? MOCK_ANALYSIS
        : (promptMode === 'n2' ? MOCK_N2 : promptMode === 'cet' ? MOCK_CET : MOCK_ANALYSIS);
      const text = body.model === 'mock-loose'
        ? '这是一段没有按 JSON 输出的讲解，只有纯文本。\n第二行：模型偶尔也会忘记格式。'
        : JSON.stringify(payload);
      send(200, { model: body.model, choices: [{ message: { role: 'assistant', content: text } }] });
    } catch (err) {
      send(500, { error: { message: `Mock 内部错误：${err.message}` } });
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const actualPort = server.address().port;
      resolve({
        server, state, port: actualPort,
        baseUrl: `http://127.0.0.1:${actualPort}/v1`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}
