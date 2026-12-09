import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { fail, generate, model, reasoningEffort } from './codex.mjs';

const skillFile = new URL('./skill/analyze-chatwork-message/SKILL.md', import.meta.url);
const skillInstructions = readFileSync(skillFile, 'utf8')
  .replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u, '')
  .trim();
if (!skillInstructions) throw new Error('Skill phân tích tin nhắn của Tomo thiếu nội dung hướng dẫn.');

const promptVersion = 'tomo-plain-text-2';
const intents = ['link_review', 'discussion', 'fyi', 'request', 'unclear'];
const str = { type: 'string' };
const enumOf = (...values) => ({ type: 'string', enum: values });
const obj = (properties) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const arr = (items) => ({ type: 'array', items });
function schemaFor(input) {
  const evidence = arr(
    obj({
      id: { type: 'integer', enum: input.records.map((m) => m.id) },
      quote: str,
    }),
  );
  const item = obj({ tieng_viet: str, evidence });
  const statuses = ['suggested', 'not_needed'];
  if (input.records.some((m) => m.kind === 'sent')) statuses.push('already_answered');
  return obj({
    tieu_de_vi: str,
    intent: enumOf(...intents),
    tom_tat_vi: arr(item),
    goc_nhin_vi: arr(item),
    viec_can_lam_vi: arr(item),
    can_lam_ro_vi: arr(item),
    reply: obj({
      status: enumOf(...statuses),
      draft: str,
      language: str,
      evidence,
    }),
  });
}

const japaneseScript = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
const vietnameseAccent = /[ăâđêôơưàảãáạằắẵặẳầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/iu;

function looksVietnamese(text) {
  if (typeof text !== 'string' || !text.trim()) return false;
  const normalized = text.normalize('NFC');
  return (
    vietnameseAccent.test(normalized) ||
    /\b(minh|ban|toi|duoc|cam on|xin|vui long|kiem tra|phan hoi|ok)\b/iu.test(normalized)
  );
}

function dominantLanguage(body) {
  const clean = body
    .normalize('NFC')
    .replace(/https?:\/\/\S+|「[^」]*」|“[^”]*”|\[[^\]]{1,100}\]/gu, ' ');
  const japanese = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(clean);
  const vietnamese =
    vietnameseAccent.test(clean) &&
    /(?:^|\s)(bạn|mình|tôi|giúp|kiểm|cần|được|gửi|cho|vui|nhé|đã|có|hãy|cảm|ơn)(?:\s|[,.!?]|$)/iu.test(
      clean,
    );
  if (japanese && vietnameseAccent.test(clean)) return 'auto';
  if (japanese) return 'ja';
  if (vietnamese) return 'vi';
  return 'auto';
}

export function makeInput(records, targetId) {
  const input = {
    target_id: targetId,
    records: records.map(({ id, kind, parent_id, sent_at, body }) => ({
      id, kind, parent_id, sent_at, body,
    })),
  };
  const serialized = JSON.stringify(input);
  const key = createHash('sha256')
    .update(JSON.stringify([promptVersion, skillInstructions, model, reasoningEffort, serialized]))
    .digest('hex');
  return { input, serialized, key };
}

function validOutput(result, input, targetText) {
  const texts = new Map(input.records.map((m) => [m.id, m.body]));
  const hasEvidence = (refs) =>
    Array.isArray(refs) &&
    refs.length > 0 &&
    refs.length <= 3 &&
    refs.every(
      (ref) =>
        Number.isInteger(ref?.id) &&
        typeof ref.quote === 'string' &&
        ref.quote.trim().length > 0 &&
        texts.get(ref.id)?.includes(ref.quote),
    );
  const validItems = (items, min, max) =>
    Array.isArray(items) &&
    items.length >= min &&
    items.length <= max &&
    items.every((x) => looksVietnamese(x?.text) && hasEvidence(x.evidence));
  const targetLanguage = dominantLanguage(targetText);
  if (
    !intents.includes(result.intent) ||
    !/^[a-z]{2,3}$/u.test(result.language) ||
    (targetLanguage !== 'auto' && result.language !== targetLanguage)
  )
    return false;
  if (
    !validItems(result.summary, 1, 3) ||
    !validItems(result.insights, 0, 2) ||
    !validItems(result.steps, 0, 5) ||
    !validItems(result.clarify, 0, 3)
  )
    return false;
  const reply = result.reply;
  if (!reply || !hasEvidence(reply.evidence) || typeof reply.text !== 'string') return false;
  if (reply.status === 'already_answered')
    return (
      !reply.text.trim() &&
      reply.evidence.some((ref) => input.records.some((m) => m.id === ref.id && m.kind === 'sent'))
    );
  if (reply.status === 'not_needed') return !reply.text.trim();
  if (reply.status !== 'suggested' || !reply.text.trim()) return false;
  if (result.language === 'ja') return japaneseScript.test(reply.text);
  if (result.language === 'vi') return looksVietnamese(reply.text);
  return true;
}

function isSingleCompletionQuestion(text) {
  const single = !/[\n;；、]|[。？?!].+|および| và /u.test(text.trim());
  return (
    single &&
    /(?:完了|終了|終わり|終わった|終わりました|済み).{0,18}か[？?。]?$|(?:hoàn thành|hoàn tất|xong).{0,30}chưa[?？.]?$/iu.test(
      text.trim(),
    )
  );
}

function repeatsRequest(original, draft) {
  const request =
    /[?？]|てください|お願いします|か[。.]?$|(?:bạn|anh|chị).{0,30}(?:giúp|gửi|cho|kiểm tra)/iu;
  if (!request.test(original) || !request.test(draft)) return false;
  function bigrams(text) {
    const chars = [
      ...text
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]/gu, ''),
    ];
    return new Set(chars.slice(1).map((next, i) => chars[i] + next));
  }
  const incoming = bigrams(original),
    reply = bigrams(draft);
  const common = [...reply].filter((pair) => incoming.has(pair)).length;
  return reply.size > 0 && (2 * common) / (incoming.size + reply.size) >= 0.72;
}

// A bare question supplies no evidence of completion. Keep the draft in the
// recipient's voice until they supply a note or an actual answer.
function groundStandaloneReply(result, input, targetText) {
  if (
    ['discussion', 'fyi'].includes(result.intent) ||
    !['ja', 'vi'].includes(result.language) ||
    result.reply.status !== 'suggested' ||
    input.records.length !== 1
  )
    return;
  if (!isSingleCompletionQuestion(targetText) && !repeatsRequest(targetText, result.reply.text)) return;
  result.reply.text =
    result.language === 'ja'
      ? '確認して、改めてご連絡します。'
      : 'Để mình kiểm tra lại rồi báo bạn nhé.';
  result.clarify = [];
}

// Consume whole links, identifiers and quantities so a fraction cannot serve
// as evidence for a different number (e.g. 1,5x must never support 5x).
const literalPattern = new RegExp([
  /https?:\/\/[^\s<>"。、]+/.source,
  /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/.source,
  /(?<day>\d{1,2})\s+tháng\s+(?<month>\d{1,2})(?:\s+năm\s+(?<year>\d{4}))?(?![\p{L}\p{N}_])/.source,
  /(?<factor>\d+(?:[.,]\d+)*)(?:[^\S\n]*[x×]|[^\S\n]+lần)(?![\p{L}\p{N}_]|[-./:][a-z0-9])/.source,
  /[a-z0-9]+(?:[-_./:][a-z0-9]+|(?<=\d),(?=\d)[a-z0-9]+)*%?/.source,
].join('|'), 'giu');

function literals(text) {
  const prose = text.normalize('NFKC')
    .replace(/\[([^\]\n]*)\]\((https?:\/\/[^\s()]+)\)/giu, '$1 $2')
    .replace(/(?:bình luận|comment|コメント)\s*(?:số|ID)?[\s#:]*([0-9]+)\b/giu, 'comment-$1');
  const values = [];
  for (const match of prose.matchAll(literalPattern)) {
    const { factor, day, month, year } = match.groups;
    if (factor) {
      // A single separator followed by three digits can also denote thousands.
      const number = factor.replace(/^(\d+),(\d{1,2}|\d{4,})$/u, '$1.$2');
      values.push(number + 'x');
    } else if (day) {
      values.push([day, month, year].filter(Boolean).join('/'));
    } else if (/\d|@|^https?:\/\/|^[A-Z]{2,}[-_][A-Z_-]+$/u.test(match[0])) {
      values.push(match[0].toLowerCase().replace(/[.,;!?]+$/u, ''));
    }
  }
  return values;
}

function supportedValues(claim) {
  const values = claim.evidence.flatMap((ref) => literals(ref.quote));
  const known = new Set(values);
  for (const value of values) {
    if (!/^https?:\/\//u.test(value)) continue;
    const url = URL.parse(value);
    if (!url) continue;
    // Exact path segments and comment anchors can also be cited in prose.
    for (const segment of url.pathname.split('/')) {
      if (/^[a-z][a-z0-9_]*-\d+$/u.test(segment)) known.add(segment);
    }
    if (/^#comment-\d+$/u.test(url.hash)) known.add(url.hash.slice(1));
  }
  return literals(claim.text.replace(/^\s*\d{1,2}[.)]\s+/u, '')).every((value) => known.has(value));
}

function conversationTitle(proposed, summary) {
  const candidate = typeof proposed === 'string' ? proposed.trim() : '';
  const evidence = summary.flatMap((item) => item.evidence);
  const text = candidate && supportedValues({ text: candidate, evidence }) ? candidate : summary[0].text;
  const words = text.trim().split(/\s+/u).slice(0, 8);
  while (words.length > 1 && [...words.join(' ')].length > 64) words.pop();
  return [...words.join(' ')].slice(0, 64).join('');
}

function groundDraftValues(result) {
  if (result.reply.status !== 'suggested' || supportedValues(result.reply)) return;
  result.reply.text =
    result.language === 'ja'
      ? '確認してからご連絡します。'
      : 'Để mình kiểm tra lại thông tin rồi báo bạn nhé.';
  result.clarify = [
    {
      text: 'Bạn có thông tin đã xác nhận để bổ sung vào câu trả lời chưa?',
      evidence: result.reply.evidence,
    },
  ];
}

function applySentReply(result, input, targetText) {
  if (result.reply.status !== 'already_answered') return;
  const sentIds = new Set(input.records.filter((m) => m.kind === 'sent').map((m) => m.id));
  const evidence = result.reply.evidence.filter((ref) => sentIds.has(ref.id));
  // A sent reply can also be only an acknowledgement. Only close a simple
  // status question when the directly linked final reply explicitly reports completion.
  const target = input.records.find((m) => m.id === input.target_id);
  const last = input.records.at(-1);
  const affirmative =
    /(?:完了しました|終了しました|終わりました|完了しています|完了済みです)[。.!！]?\s*$|(?:đã (?:hoàn thành|hoàn tất|làm xong|xong)|xong rồi)/iu;
  const uncertain =
    /(?:まだ|未完|ません|ない|一部|予定|ただし|ですが|chưa|không|sẽ|nhưng|một phần|chỉ mới)/iu;
  if (
    input.records.length === 2 &&
    last.kind === 'sent' &&
    last.parent_id === target.id &&
    evidence.some((ref) => ref.id === last.id) &&
    result.steps.every((item) => item.evidence.every((ref) => ref.id === last.id)) &&
    isSingleCompletionQuestion(targetText) &&
    affirmative.test(last.body) &&
    !uncertain.test(last.body)
  ) {
    result.steps = [];
    result.clarify = [];
    if (
      !result.summary.some(
        (item) =>
          /hoàn (tất|thành)|đã (xong|làm xong)/iu.test(item.text) &&
          item.evidence.some((ref) => ref.id === last.id),
      )
    ) {
      result.summary.push({
        text: 'Trong câu trả lời đã gửi, bạn xác nhận việc được hỏi đã hoàn tất.',
        evidence,
      });
    }
  }
}

export async function analyze({ input, serialized }, scope) {
  const targetText = input.records.find((record) => record.id === input.target_id).body;
  let feedback = '';
  let inputTokens = 0,
    outputTokens = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    const data = await generate({
      instructions: feedback ? skillInstructions + '\n\n' + feedback : skillInstructions,
      input: serialized,
      schema: schemaFor(input),
      scope,
    });
    inputTokens += data.inputTokens;
    outputTokens += data.outputTokens;
    let result, proposedTitle;
    try {
      const raw = JSON.parse(data.content);
      proposedTitle = raw.tieu_de_vi;
      const vietnameseItems = (items) =>
        items.map((item) => ({ text: item.tieng_viet, evidence: item.evidence }));
      const explore = raw.intent === 'discussion' || raw.intent === 'fyi';
      result = {
        intent: raw.intent,
        language: raw.reply.language,
        summary: vietnameseItems(raw.tom_tat_vi),
        insights: explore ? vietnameseItems(raw.goc_nhin_vi || []) : [],
        steps: vietnameseItems(raw.viec_can_lam_vi),
        clarify: vietnameseItems(raw.can_lam_ro_vi),
        reply: {
          status: raw.reply.status,
          text: raw.reply.status === 'suggested' ? raw.reply.draft : '',
          evidence: raw.reply.evidence,
        },
      };
    } catch {
      feedback = 'Kết quả AI chưa đúng cấu trúc JSON yêu cầu.';
      continue;
    }
    if (!validOutput(result, input, targetText)) {
      feedback = 'Kết quả AI chưa đúng ngôn ngữ, định dạng hoặc chưa trích nguyên văn từ đúng tin.';
      continue;
    }
    const claims = [...result.summary, ...result.insights, ...result.steps, ...result.clarify];
    if (!['ja', 'vi'].includes(result.language) || ['discussion', 'fyi'].includes(result.intent)) claims.push(result.reply);
    if (!claims.every(supportedValues)) {
      feedback = 'Kết quả AI có số, mã hoặc liên kết chưa khớp với đoạn được trích dẫn.';
      continue;
    }
    groundStandaloneReply(result, input, targetText);
    groundDraftValues(result);
    applySentReply(result, input, targetText);
    const title = conversationTitle(proposedTitle, result.summary);
    return { title, result, inputTokens, outputTokens, model: data.model };
  }
  throw fail(422, feedback);
}
