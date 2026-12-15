/** 审计日志：只记录长度、耗时、token、费用、错误码；绝不写 OCR 原文、答案、查询、凭据。 */
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

const MAX_BYTES = 1024 * 1024;

export function appendAudit(path, entry) {
  if (!path) return;
  try {
    mkdirSync(dirname(path), { recursive: true });
    if (existsSync(path) && statSync(path).size > MAX_BYTES) {
      try { renameSync(path, path + '.1'); } catch { /* ignore rotation failure */ }
    }
    appendFileSync(path, JSON.stringify(entry) + '\n', 'utf8');
  } catch {
    /* 日志失败不应影响解答 */
  }
}

/** 构造审计条目时只挑白名单字段，避免调用方误传原文。 */
export function auditEntry(fields) {
  const allowed = [
    'ts', 'requestId', 'engine', 'outcome', 'durationMs', 'textChars', 'queryChars', 'answerChars',
    'sourceCount', 'inputTokens', 'outputTokens', 'searchRequests', 'estimated', 'actual', 'limit',
    'currency', 'overLimit', 'errorCode', 'confirmRequired', 'model', 'inputKind', 'imageBytes', 'direction',
    'inputSource', 'fileKind', 'threadId', 'isFollowUp', 'followUpRound', 'contextChars', 'historyRounds', 'droppedRounds',
  ];
  const out = {};
  for (const key of allowed) {
    if (fields[key] !== undefined) out[key] = fields[key];
  }
  return out;
}
