import { MAX_QUESTIONS, type Question } from './model';

/**
 * Missing information a request commonly leaves out, in the order it matters. Detection is by words
 * (English and Vietnamese); it finds what is absent, it does not judge what is present.
 */
interface Gap {
  id: string;
  applies: (text: string) => boolean;
  question: (text: string) => string;
}

const has = (pattern: RegExp) => (text: string) => pattern.test(text);
/** A defect being reported ("is wrong", "bị sai"), not error handling being asked for ("show an error", "báo lỗi"). */
const BUG = /\b(bugs?|crash(es|ed)?|broken|regression|(is|are) wrong|(does not|doesn't|do not|don't) work|fails? to)\b|bị lỗi|bị sai|bị hỏng|không chạy|không hoạt động|tính sai|hiển thị sai/i;
const REPRODUCTION = /\b(steps?|reproduce|repro|expected|actual)\b|tái hiện|các bước|mong đợi|kết quả đúng/i;
export const ACTOR = /\b(users?|customers?|admins?|administrators?|operators?|visitors?|clients?|members?|staff|roles?|guests?|owners?|managers?|developers?)\b|người dùng|khách|cán bộ|quản trị|vai trò|người/i;
export const VAGUE = /\b(fast|faster|quick(ly)?|nice|beautiful|easy|simple|better|intuitive|modern|clean|scalable|secure|user-friendly|responsive)\b|nhanh|đẹp|dễ|thân thiện|hiện đại|tốt hơn/i;
export const FAILURE = /\b(errors?|fail(s|ure|ed)?|invalid|empty|missing|timeout|denied|retry|edge)\b|lỗi|không hợp lệ|trống|thất bại|từ chối/i;
const BOUNDARY = /\b(only|not|except|exclude[sd]?|out of scope|without|limit(ed)?)\b|chỉ|không|ngoại trừ|ngoài phạm vi|giới hạn/i;
const DATA = /\b(list|table|report|export|import|search|dashboard|history)\b|danh sách|bảng|báo cáo|xuất|tìm kiếm|thống kê/i;
const VOLUME = /\b\d[\d.,]*\s*(rows?|records?|items?|users?|days?|months?|years?|ms|s|seconds?|mb|kb|%)|\b(page|paginat|per page|date range|period)\b|dòng|bản ghi|ngày|tháng|năm|phân trang|khoảng/i;

const GAPS: Gap[] = [
  {
    id: 'reproduction',
    applies: (text) => BUG.test(text) && !REPRODUCTION.test(text),
    question: () => 'How is the problem reproduced (steps, data, account), and what is the expected result instead?',
  },
  {
    id: 'actor',
    applies: (text) => !ACTOR.test(text),
    question: () => 'Who uses this, and with which role or permission? Is anyone not allowed to?',
  },
  {
    id: 'measurable',
    applies: has(VAGUE),
    question: (text) => `What does "${VAGUE.exec(text)?.[0] ?? 'better'}" mean in measurable terms (a number, a limit, or a reference to match)?`,
  },
  {
    id: 'failure',
    applies: (text) => !FAILURE.test(text),
    question: () => 'What should happen when the input is invalid, data is missing, or the action fails?',
  },
  {
    id: 'volume',
    applies: (text) => DATA.test(text) && !VOLUME.test(text),
    question: () => 'How much data is involved (rows, period, page size), and must it stay within a time limit?',
  },
  {
    id: 'boundary',
    applies: (text) => !BOUNDARY.test(text),
    question: () => 'What is explicitly out of scope for this change?',
  },
];

/** Gap ids the request leaves open (reproduction, actor, measurable, failure, volume, boundary), most important first. */
export function clarifyingGaps(request: string): Array<{ id: string; question: string }> {
  return GAPS.filter((gap) => gap.applies(request)).map((gap) => ({ id: gap.id, question: gap.question(request) }));
}

/** At most MAX_QUESTIONS questions about information the request does not give, most important first. */
export function clarifyingQuestions(request: string): Question[] {
  return GAPS.filter((gap) => gap.applies(request))
    .slice(0, MAX_QUESTIONS)
    .map((gap, index) => ({ id: `Q-${index + 1}`, text: gap.question(request), answer: null }));
}

/** First draft of spec.md: the request and the questions; requirements and tasks are written next. */
export function draftSpec(id: string, title: string, request: string): string {
  const questions = clarifyingQuestions(request);
  return [
    `# Spec ${id}: ${title}`,
    '',
    '## Request',
    '',
    request.trim(),
    '',
    '## Questions',
    '',
    ...(questions.length ? questions.map((question) => `- ${question.id}: ${question.text}`) : ['(none)']),
    '',
    '## Requirements',
    '',
    '<!-- - FR-001: <what the system does>',
    '       - SC-001: Given <state>, when <action>, then <result>. Test: `<test name>` -->',
    '',
    '## Tasks',
    '',
    '<!-- - T-001: <one change>',
    '       - Covers: FR-001',
    '       - After: none',
    '       - Files: src/…',
    '       - Gates: gate.unit-tests -->',
    '',
    '## Out of scope',
    '',
    '',
  ].join('\n');
}
