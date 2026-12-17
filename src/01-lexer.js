// NeoJavascript — 静的型付きで JavaScript に変換して動く小さな言語(トランスパイラ)
// 使い方:
//   node neojs.js program.njs              型チェックして実行
//   node neojs.js program.njs --emit       変換後の JavaScript を表示
//   node neojs.js program.njs --check      型チェックだけする
//
// このファイルは src/ の部品を build.js で結合して作られています。
'use strict';

// ═════════════════════════ 0. エラー ═════════════════════════
class NeoSyntaxError extends SyntaxError {
  constructor(line, msg, s, e) {
    super(`${line}行目: ${msg}`);
    this.raw = msg;
    this.s = s;
    this.e = e;
  }
}
// 型エラー(複数まとめて報告する)。warnings は実行を止めない注意
class NeoTypeError extends Error {
  constructor(errors, warnings = []) {
    super(errors.map((x) => `${x.line}行目: ${x.msg}`).join('\n'));
    this.errors = errors;     // [{ s, e, line, col, msg, cause?, hints? }]
    this.warnings = warnings;
  }
}

// ═════════════════════════ 1. 字句解析(レキサー) ═════════════════════════
const KEYWORDS = new Set([
  'let', 'const', 'fn', 'return', 'if', 'else', 'while', 'for', 'in', 'match',
  'true', 'false', 'null', 'break', 'continue',
  'async', 'await', 'throw', 'defer', 'enum', 'import', 'export',
]);
// 長いものから順に並べる
const PUNCT = [
  '...', '..=', '??=', '**',
  '|>', '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.',
  '+=', '-=', '*=', '/=', '%=', '..',
  '+', '-', '*', '/', '%', '=', '<', '>', '!', '?', '|', '&',
  '(', ')', '{', '}', '[', ']', ',', ';', '.', ':', '@',
];
const ESCAPES = { n: '\n', t: '\t', r: '\r', 0: '\0', '\\': '\\', '"': '"', "'": "'", '{': '{', '}': '}' };

// base: このソースが元のファイルの何文字目から始まるか(文字列埋め込み用)
// opts.comments: コメントもトークンとして残す(フォーマッター用)
function tokenize(src, startLine = 1, base = 0, opts = {}) {
  const toks = [];
  let i = 0, line = startLine, nl = false, doc = null;
  const isDigit = (c) => c !== undefined && c >= '0' && c <= '9';
  const fail = (msg, at = i) => { throw new NeoSyntaxError(line, msg, base + at, base + at + 1); };
  while (i < src.length) {
    const c = src[i];
    if (c === '\n') { line++; nl = true; i++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && src[i + 1] === '/') {
      const st = i;
      while (i < src.length && src[i] !== '\n') i++;
      const text = src.slice(st, i);
      if (opts.comments) { toks.push({ type: 'comment', value: text, line, nl, start: base + st, end: base + i }); nl = false; }
      // /// はドキュメントコメント(次の宣言の説明になる)
      if (text.startsWith('///')) doc = (doc != null ? doc + '\n' : '') + text.slice(3).replace(/^ /, '');
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end < 0) fail('コメント /* が閉じていません');
      const st = i, stLine = line, stNl = nl;
      for (let k = i; k < end; k++) if (src[k] === '\n') { line++; nl = true; }
      i = end + 2;
      if (opts.comments) { toks.push({ type: 'comment', value: src.slice(st, i), line: stLine, nl: stNl, start: base + st, end: base + i }); nl = false; }
      continue;
    }
    const start = i;
    const tokLine = line;
    let tok;
    if (isDigit(c)) {
      while (isDigit(src[i]) || (src[i] === '_' && isDigit(src[i + 1]))) i++;
      if (src[i] === '.' && isDigit(src[i + 1])) {
        i++;
        while (isDigit(src[i])) i++;
      }
      tok = { type: 'num', value: src.slice(start, i).replace(/_/g, '') };
    } else if (/[\p{L}_$]/u.test(c)) {
      while (i < src.length && /[\p{L}\p{N}_$]/u.test(src[i])) i++;
      const w = src.slice(start, i);
      tok = { type: KEYWORDS.has(w) ? w : 'ident', value: w };
    } else if (src.startsWith('"""', i)) {
      tok = readTriple(src, i, line, base);
      i = tok.end - base;
      line += (src.slice(start, i).match(/\n/g) || []).length;
    } else if (c === '"' || c === "'") {
      tok = readString(src, i, line, base);
      i = tok.end - base;
    } else {
      const p = PUNCT.find((p) => src.startsWith(p, i));
      if (!p) fail(`不明な文字 '${c}'`);
      i += p.length;
      tok = { type: p, value: p };
    }
    tok.line = tokLine;
    tok.nl = nl;
    tok.start = base + start;
    tok.end = base + i;
    if (doc != null) { tok.doc = doc; doc = null; }
    nl = false;
    toks.push(tok);
  }
  toks.push({ type: 'eof', value: '', line, nl: true, start: base + src.length, end: base + src.length });
  return toks;
}

// 文字列の中身(1文字ずつ元の位置つき)から、ただの文字列か {式} 埋め込みつきかを作る
function scanChars(chars, allowInterp, lineAt) {
  const parts = [];
  let s = '', interp = false;
  for (let k = 0; k < chars.length;) {
    const ch = chars[k].ch;
    if (ch === '\\' && k + 1 < chars.length) {
      const e = chars[k + 1].ch;
      s += ESCAPES[e] ?? e;
      k += 2;
      continue;
    }
    if (ch === '{' && allowInterp) {
      let j = k + 1, depth = 1;
      while (j < chars.length && depth > 0 && chars[j].ch !== '\n') {
        const d = chars[j].ch;
        if (d === '"' || d === "'") {
          j++;
          while (j < chars.length && chars[j].ch !== d && chars[j].ch !== '\n') j += chars[j].ch === '\\' ? 2 : 1;
        } else if (d === '{') depth++;
        else if (d === '}') depth--;
        j++;
      }
      if (depth !== 0) {
        const off = chars[k].off;
        throw new NeoSyntaxError(lineAt(off), "文字列の中の '{' が閉じていません(文字として使うなら \\{ )", off, off + 1);
      }
      if (s) parts.push(s);
      s = '';
      const inner = chars.slice(k + 1, j - 1);
      const start = inner.length ? inner[0].off : chars[k].off + 1;
      parts.push({ src: inner.map((c) => c.ch).join(''), line: lineAt(start), start });
      interp = true;
      k = j;
      continue;
    }
    s += ch;
    k++;
  }
  if (!interp) return { type: 'str', value: s };
  if (s) parts.push(s);
  return { type: 'tmpl', parts };
}

// "..." は {式} の埋め込みができる。'...' はそのままの文字列。
function readString(src, i, line, base) {
  const q = src[i];
  const chars = [];
  const push = (k) => chars.push({ ch: src[k], off: base + k });
  let j = i + 1;
  while (j < src.length && src[j] !== q && src[j] !== '\n') {
    if (src[j] === '\\' && j + 1 < src.length && src[j + 1] !== '\n') { push(j); push(j + 1); j += 2; continue; }
    if (src[j] === '{' && q === '"') {
      // 埋め込みの中の文字列 "..." で外側の文字列が終わらないように、対応する } まで読む
      let depth = 0;
      do {
        const d = src[j];
        if (d === '"' || d === "'") {
          push(j++);
          while (j < src.length && src[j] !== d && src[j] !== '\n') { if (src[j] === '\\') push(j++); push(j++); }
          if (src[j] === d) push(j++);
          continue;
        }
        if (d === '{') depth++;
        else if (d === '}') depth--;
        push(j++);
      } while (j < src.length && depth > 0 && src[j] !== '\n');
      continue;
    }
    push(j++);
  }
  if (src[j] !== q) throw new NeoSyntaxError(line, '文字列が閉じていません', base + i, base + j);
  const tok = scanChars(chars, q === '"', () => line);
  tok.end = base + j + 1;
  return tok;
}

// """ 複数行の文字列 """ — 共通のインデントを取り除き、{式} も使える
function readTriple(src, i, line, base) {
  const end = src.indexOf('"""', i + 3);
  if (end < 0) throw new NeoSyntaxError(line, '""" が閉じていません', base + i, base + i + 3);
  const lines = src.slice(i + 3, end).split('\n');
  let off = i + 3;
  if (lines.length > 1 && lines[0].trim() === '') { off += lines[0].length + 1; lines.shift(); }
  if (lines.length > 1 && lines[lines.length - 1].trim() === '') lines.pop();
  const lead = (l) => l.match(/^[ \t]*/)[0].length;
  const filled = lines.filter((l) => l.trim());
  const indent = filled.length ? Math.min(...filled.map(lead)) : 0;
  const chars = [];
  lines.forEach((ln, li) => {
    for (let k = Math.min(indent, lead(ln)); k < ln.length; k++) chars.push({ ch: ln[k], off: base + off + k });
    if (li < lines.length - 1) chars.push({ ch: '\n', off: base + off + ln.length });
    off += ln.length + 1;
  });
  const lineAt = (abs) => line + (src.slice(i, abs - base).match(/\n/g) || []).length;
  const tok = scanChars(chars, true, lineAt);
  tok.end = base + end + 3;
  return tok;
}

// 深すぎる入れ子などで JavaScript のスタックがあふれたら、内部エラーではなく構文エラーとして報告する
const MAX_NEST = 150;   // 括弧・ブロック・型の入れ子の上限
const MAX_AST_DEPTH = 600;   // 構文木の深さの上限(1 + 1 + ... のような長い式も含む)
function guardStack(fn) {
  try { return fn(); } catch (e) {
    if (e instanceof RangeError && /call stack/i.test(e.message)) throw new NeoSyntaxError(1, 'プログラムが複雑すぎて処理できません(入れ子が深すぎるか、式が長すぎます)');
    throw e;
  }
}
