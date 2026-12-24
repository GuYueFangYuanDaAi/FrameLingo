// 学习模式提示词基线：把「未改动的 v1.1 提示词」固化到 tests/fixtures/prompt-baseline-v11.json，
// 之后每次改动 study-modes.js 都要验证「没有自定义词库命中时」输出与基线逐字一致。
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildAnalysisPrompts } from '../../public/js/study-modes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const BASELINE_FILE = path.join(__dirname, '..', 'fixtures', 'prompt-baseline-v11.json');

const JA_LINE = 'ねえ、見て。夕日がこんなに近いよ。';
const JA_NEXT = '今日だけは、帰りたくないな。';
const JA_AROUND = '周辺の状況を詳しく説明してください。';
const EN_LINE = 'We should cherish every opportunity and implement the plan.';
const EN_LINE_2 = "I never thought I'd appreciate this place so much.";
const ZH_LINE = '今天的晚霞真好看，明天还要再来。';

export const PROMPT_CASES = {
  g_img_default: { langName: '简体中文', extraPrompt: '', subtitle: '', mode: 'general' },
  g_img_sub: { langName: '简体中文', extraPrompt: '', subtitle: JA_LINE, mode: 'general' },
  g_img_extra: { langName: '简体中文', extraPrompt: '重点讲解关西腔与省略句', subtitle: JA_LINE, mode: 'general' },
  g_img_en: { langName: '简体中文', extraPrompt: '', subtitle: EN_LINE, mode: 'general' },
  g_img_zh: { langName: '简体中文', extraPrompt: '', subtitle: ZH_LINE, mode: 'general' },
  g_txt_default: { langName: '简体中文', extraPrompt: '', subtitle: JA_LINE, mode: 'general', hasImage: false },
  g_txt_empty: { langName: '简体中文', extraPrompt: '', subtitle: '', mode: 'general', hasImage: false },
  g_txt_ctx: { langName: '简体中文', extraPrompt: '', subtitle: JA_LINE, mode: 'general', hasImage: false, context: `下一句：${JA_NEXT}` },
  g_txt_en: { langName: '简体中文', extraPrompt: '', subtitle: EN_LINE, mode: 'general', hasImage: false },
  n2_img_sub: { langName: '简体中文', extraPrompt: '', subtitle: JA_LINE, mode: 'n2' },
  n2_img_around: { langName: '简体中文', extraPrompt: '', subtitle: JA_AROUND, mode: 'n2' },
  n2_img_empty: { langName: '简体中文', extraPrompt: '', subtitle: '', mode: 'n2' },
  n2_img_extra: { langName: '简体中文', extraPrompt: '只讲 N2 词汇', subtitle: JA_LINE, mode: 'n2' },
  n2_txt_sub: { langName: '简体中文', extraPrompt: '', subtitle: JA_LINE, mode: 'n2', hasImage: false },
  n2_txt_around: { langName: '简体中文', extraPrompt: '', subtitle: JA_AROUND, mode: 'n2', hasImage: false },
  n2_txt_ctx: { langName: '简体中文', extraPrompt: '', subtitle: JA_LINE, mode: 'n2', hasImage: false, context: `下一句：${JA_NEXT}` },
  n2_txt_empty: { langName: '简体中文', extraPrompt: '', subtitle: '', mode: 'n2', hasImage: false },
  cet_img_sub: { langName: '简体中文', extraPrompt: '', subtitle: EN_LINE, mode: 'cet' },
  cet_img_sub2: { langName: '简体中文', extraPrompt: '', subtitle: EN_LINE_2, mode: 'cet' },
  cet_img_empty: { langName: '简体中文', extraPrompt: '', subtitle: '', mode: 'cet' },
  cet_txt_sub: { langName: '简体中文', extraPrompt: '', subtitle: EN_LINE, mode: 'cet', hasImage: false },
  cet_txt_ctx: { langName: '简体中文', extraPrompt: '', subtitle: EN_LINE, mode: 'cet', hasImage: false, context: `下一句：${EN_LINE_2}` },
  n2_mis_en: { langName: '简体中文', extraPrompt: '', subtitle: EN_LINE, mode: 'n2' },
  n2_mis_zh: { langName: '简体中文', extraPrompt: '', subtitle: ZH_LINE, mode: 'n2' },
  cet_mis_ja: { langName: '简体中文', extraPrompt: '', subtitle: JA_LINE, mode: 'cet' },
  cet_mis_zh: { langName: '简体中文', extraPrompt: '', subtitle: ZH_LINE, mode: 'cet' },
};

export function runPromptCase(opts) {
  return buildAnalysisPrompts(opts);
}

export function hashPrompts(run) {
  const payload = JSON.stringify({
    system: run.system,
    user: run.user,
    maxTokens: run.maxTokens,
    mode: run.mode,
    input: run.input,
    hits: run.hits,
  });
  return createHash('sha256').update(payload).digest('hex');
}

export function buildBaselineRecords() {
  const records = {};
  for (const [name, opts] of Object.entries(PROMPT_CASES)) {
    const run = runPromptCase(opts);
    records[name] = {
      hash: hashPrompts(run),
      mode: run.mode,
      input: run.input,
      maxTokens: run.maxTokens,
      hits: run.hits,
    };
  }
  return records;
}

export function loadBaseline() {
  return JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'));
}

export function writeBaseline() {
  const data = { version: 'v1.1', digest: 'sha256(system+user+maxTokens+mode+input+hits)', cases: PROMPT_CASES, records: buildBaselineRecords() };
  fs.writeFileSync(BASELINE_FILE, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  return data;
}
