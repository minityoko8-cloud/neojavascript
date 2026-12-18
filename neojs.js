#!/usr/bin/env node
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

// ═════════════════════════ 2. 構文解析(パーサー) ═════════════════════════
const BP = {
  '=': 1, '+=': 1, '-=': 1, '*=': 1, '/=': 1, '%=': 1, '??=': 1,
  '|>': 2,
  '||': 3, '??': 3,
  '&&': 4,
  '==': 5, '!=': 5,
  '<': 6, '>': 6, '<=': 6, '>=': 6,
  '..': 7, '..=': 7,
  '+': 8, '-': 8,
  '*': 9, '/': 9, '%': 9,
  '**': 11,
};
const UNARY_BP = 10;
const IS_BP = 5;   // x is T / x as T は == と同じ強さ

// 最後の式を自動で return にする(if の各分岐の中まで)
function implicitReturn(body) {
  const last = body[body.length - 1];
  if (!last) return body;
  if (last.type === 'ExprStmt' && last.expr.type !== 'Assign') {
    body[body.length - 1] = { type: 'Return', arg: last.expr, s: last.s, e: last.e, implicit: true };
  } else if (last.type === 'If') {
    implicitReturn(last.cons);
    if (last.alt) implicitReturn(last.alt);
  }
  return body;
}

class Parser {
  constructor(toks) { this.t = toks; this.i = 0; }
  peek(o = 0) { return this.t[Math.min(this.i + o, this.t.length - 1)]; }
  next() { return this.t[this.i++]; }
  at(type) { return this.peek().type === type; }
  atWord(w, o = 0) { const t = this.peek(o); return t.type === 'ident' && t.value === w; }
  eat(type) { return this.at(type) ? this.next() : null; }
  prevEnd() { return this.t[this.i - 1].end; }
  fail(tok, msg) { throw new NeoSyntaxError(tok.line, msg, tok.start, Math.max(tok.end, tok.start + 1)); }
  expect(type) {
    const t = this.peek();
    if (t.type !== type) this.fail(t, `'${type}' が必要ですが '${t.value || 'ファイルの終わり'}' がありました`);
    return this.next();
  }

  program() {
    const body = [];
    while (!this.at('eof')) {
      if (this.eat(';')) continue;
      body.push(this.statement());
    }
    return body;
  }

  // 入れ子の深さを数える(深すぎるとスタックがあふれるので、その前に止める)
  nest(f) {
    this.depth = (this.depth || 0) + 1;
    try {
      if (this.depth > MAX_NEST) this.fail(this.peek(), `入れ子が深すぎます(${MAX_NEST} 段まで)。関数や変数に分けてください`);
      return f();
    } finally { this.depth--; }
  }
  block() { return this.nest(() => this.blockInner()); }
  blockInner() {
    this.expect('{');
    const body = [];
    while (!this.at('}')) {
      if (this.at('eof')) this.fail(this.peek(), "'}' が閉じていません");
      if (this.eat(';')) continue;
      body.push(this.statement());
    }
    this.expect('}');
    return body;
  }

  statement() {
    // @deprecated("理由") のような注釈
    const doc = this.peek().doc;
    const decorators = [];
    while (this.at('@')) {
      const at = this.next();
      const name = this.expect('ident');
      const args = [];
      if (this.eat('(')) {
        while (!this.at(')')) {
          const a = this.next();
          if (a.type !== 'str' && a.type !== 'ident') this.fail(a, '注釈の引数には文字列か名前を書きます');
          args.push({ value: a.value, kind: a.type, s: a.start, e: a.end });
          if (!this.eat(',')) break;
        }
        this.expect(')');
      }
      decorators.push({ name: name.value, arg: args[0]?.kind === 'str' ? args[0].value : null, args, s: at.start, e: this.prevEnd() });
    }
    const exported = !!this.eat('export');
    const start = this.peek();
    const node = this.statementInner();
    node.s = start.start;
    node.e = this.prevEnd();
    if (decorators.length) node.decorators = decorators;
    if (doc != null) node.doc = doc;
    if (exported) {
      if (!['FnDecl', 'VarDecl', 'TypeAlias', 'Enum'].includes(node.type)) this.fail(start, 'export できるのは fn / let / const / type / enum です');
      node.exported = true;
    }
    return node;
  }

  isTypeAliasAhead() {
    return this.atWord('type') && this.peek(1).type === 'ident' && ['=', '<'].includes(this.peek(2).type);
  }
  typeAlias() {
    this.next();
    const name = this.next();
    const params = this.generics();
    this.expect('=');
    return { type: 'TypeAlias', name: name.value, nameS: name.start, nameE: name.end, params, t: this.type() };
  }

  statementInner() {
    const t = this.peek();
    if (this.isTypeAliasAhead()) return this.typeAlias();
    if (this.atWord('unsafe') && this.peek(1).type === '{') {
      this.next();
      return { type: 'Unsafe', body: this.block() };
    }
    if (this.atWord('test') && this.peek(1).type === 'str' && (this.peek(2).type === '{' || this.atWord('deny', 2))) {
      this.next();
      const name = this.next();
      const deny = [];
      if (this.atWord('deny')) { this.next(); do { const t = this.expect('ident'); deny.push({ name: t.value, s: t.start, e: t.end }); } while (this.eat(',')); }
      return { type: 'Test', name: name.value, deny, body: this.block() };
    }
    // capability FileRead { paths: ["./data/"] }
    if (this.atWord('capability') && this.peek(1).type === 'ident' && this.peek(2).type === '{') {
      this.next();
      const n = this.next();
      this.next();
      return { type: 'Capability', name: n.value, nameS: n.start, nameE: n.end, opts: this.object() };
    }
    if (this.atWord('declare') && (['fn', 'let', 'const', 'async'].includes(this.peek(1).type) || this.atWord('module', 1))) {
      this.next();
      return this.declaration();
    }
    // using 名前 = 式 / await using 名前 = 式(ブロックを抜けると自動で後始末)
    if ((this.atWord('using') && this.peek(1).type === 'ident' && this.peek(2).type === '=')
      || (t.type === 'await' && this.atWord('using', 1) && this.peek(2).type === 'ident')) {
      const isAsync = t.type === 'await';
      if (isAsync) this.next();
      this.next();
      const n = this.expect('ident');
      this.expect('=');
      return { type: 'Using', name: n.value, nameS: n.start, nameE: n.end, init: this.expr(), async: isAsync };
    }
    switch (t.type) {
      case 'let':
      case 'const': {
        this.next();
        let target, annot = null, nameS, nameE;
        if (this.at('[') || this.at('{')) target = this.pattern();
        else {
          const nt = this.expect('ident');
          target = nt.value;
          nameS = nt.start;
          nameE = nt.end;
          if (this.eat(':')) annot = this.type();
        }
        this.expect('=');
        return { type: 'VarDecl', kind: t.type, target, annot, init: this.expr(), nameS, nameE };
      }
      case 'async':
        if (this.peek(1).type === 'fn' && this.peek(2).type === 'ident') {
          this.next();
          const node = this.fnDecl();
          node.async = true;
          return node;
        }
        break;
      case 'fn':
        if (this.peek(1).type === 'ident') return this.fnDecl();
        break;
      case 'return': {
        this.next();
        const n = this.peek();
        const arg = n.nl || ['}', ';', 'eof'].includes(n.type) ? null : this.expr();
        return { type: 'Return', arg };
      }
      case 'throw':
        this.next();
        return { type: 'Throw', arg: this.expr() };
      case 'defer': {
        this.next();
        if (this.at('{')) return { type: 'Defer', body: this.block() };
        const st = this.peek();
        const expr = this.expr();
        return { type: 'Defer', body: [{ type: 'ExprStmt', expr, s: st.start, e: this.prevEnd() }] };
      }
      case 'if':
        return this.ifStmt();
      case 'while': {
        this.next();
        const test = this.expr();
        return { type: 'While', test, body: this.block() };
      }
      case 'for': {
        this.next();
        const n1 = this.expect('ident');
        const n2 = this.eat(',') ? this.expect('ident') : null;
        this.expect('in');
        const iter = this.expr();
        return { type: 'For', name: n1.value, name2: n2 && n2.value, pos1: { s: n1.start, e: n1.end }, pos2: n2 && { s: n2.start, e: n2.end }, iter, body: this.block() };
      }
      case 'break':
        this.next();
        return { type: 'Break' };
      case 'continue':
        this.next();
        return { type: 'Continue' };
      case 'enum':
        return this.enumDecl();
      case 'import':
        return this.importDecl();
    }
    return { type: 'ExprStmt', expr: this.expr() };
  }

  fnDecl() {
    this.expect('fn');
    const nameTok = this.next();
    const generics = this.generics();
    const params = this.params();
    const ret = this.eat(':') ? this.type() : null;
    const requires = this.requiresList();
    return { type: 'FnDecl', name: nameTok.value, nameS: nameTok.start, nameE: nameTok.end, generics, params, ret, requires, body: this.fnBody() };
  }

  // requires FileRead, Network(関数が使う権限)
  requiresList() {
    if (!this.atWord('requires')) return null;
    this.next();
    const out = [];
    do { const t = this.expect('ident'); out.push({ name: t.value, s: t.start, e: t.end }); } while (this.eat(','));
    return out;
  }

  // enum Color { Red, Green, Blue }   enum Status { Ok = "ok", NotFound = 404 }
  enumDecl() {
    this.expect('enum');
    const nameTok = this.expect('ident');
    const name = nameTok.value;
    this.expect('{');
    const members = [];
    while (!this.at('}')) {
      const m = this.expect('ident');
      let value = null;
      if (this.eat('=')) {
        const neg = !!this.eat('-');
        const v = this.next();
        if (v.type === 'str' && !neg) value = { base: 'string', v: v.value };
        else if (v.type === 'num') value = { base: 'number', v: (neg ? -1 : 1) * Number(v.value) };
        else this.fail(v, 'enum の値は文字列か数値にしてください');
      }
      members.push({ name: m.value, value, s: m.start, e: m.end });
      if (!this.separator('}')) break;
    }
    this.expect('}');
    return { type: 'Enum', name, nameS: nameTok.start, nameE: nameTok.end, members };
  }

  // import { a, b as c } from "mod"   import x from "mod"   import * as x from "mod"
  importDecl() {
    this.expect('import');
    let def = null;
    const named = [];
    if (this.eat('*')) {
      if (!this.atWord('as')) this.fail(this.peek(), "'as' が必要です");
      this.next();
      def = this.expect('ident').value;
    } else if (this.at('ident')) def = this.next().value;
    else {
      this.expect('{');
      while (!this.at('}')) {
        const k = this.expect('ident');
        let local = k.value;
        if (this.atWord('as')) { this.next(); local = this.expect('ident').value; }
        named.push({ name: k.value, local, s: k.start, e: this.prevEnd() });
        if (!this.separator('}')) break;
      }
      this.expect('}');
    }
    if (!this.atWord('from')) this.fail(this.peek(), "'from' が必要です");
    this.next();
    const spec = this.expect('str');
    return { type: 'Import', def, named, spec: spec.value, specS: spec.start, specE: spec.end };
  }

  // declare fn f(x: number): string / declare const x: T / declare module "fs" { ... }
  declaration() {
    const st = this.peek();
    let node;
    if (this.atWord('module')) {
      this.next();
      const name = this.expect('str').value;
      this.expect('{');
      const body = [];
      while (!this.at('}')) {
        if (this.eat(';')) continue;
        const decos = [];
        while (this.at('@')) { const at = this.next(); const n = this.expect('ident'); decos.push({ name: n.value, args: [], arg: null, s: at.start, e: n.end }); }
        const s0 = this.peek();
        let inner;
        if (this.isTypeAliasAhead()) inner = this.typeAlias();
        else {
          if (this.atWord('declare')) this.next();
          inner = this.declaration();
        }
        inner.s = s0.start;
        inner.e = this.prevEnd();
        if (decos.length) inner.decorators = decos;
        body.push(inner);
      }
      this.expect('}');
      node = { type: 'DeclareModule', name, body };
    } else {
      const isAsync = !!this.eat('async');
      if (this.eat('fn')) {
        const name = this.expect('ident');
        const generics = this.generics();
        const params = this.params();
        const ret = this.eat(':') ? this.type() : null;
        const requires = this.requiresList();
        node = { type: 'DeclareFn', name: name.value, nameS: name.start, nameE: name.end, generics, params, ret, requires, async: isAsync };
      } else {
        const kind = this.next();
        if (kind.type !== 'let' && kind.type !== 'const') this.fail(kind, 'declare の後には fn / let / const / module を書きます');
        const nt = this.expect('ident');
        this.expect(':');
        node = { type: 'DeclareVar', kind: kind.type, name: nt.value, nameS: nt.start, nameE: nt.end, t: this.type() };
      }
    }
    node.s = st.start;
    node.e = this.prevEnd();
    return node;
  }

  ifStmt() {
    this.expect('if');
    const test = this.expr();
    const cons = this.block();
    let alt = null;
    if (this.eat('else')) alt = this.at('if') ? [this.statement()] : this.block();
    return { type: 'If', test, cons, alt };
  }

  // ── 型の構文 ──
  // number / "ok" / string[] / string? / A | B / { readonly id: number, name?: string }
  // (number) => string / <T>(x: T) => T / Promise<T> / Result<T, E> / readonly T[]
  type() { return this.nest(() => this.typeInner()); }
  typeInner() {
    const first = this.peek();
    this.eat('|');   // type X = | A | B のように先頭の | も書ける
    const ts = [this.typeInter()];
    while (this.eat('|')) ts.push(this.typeInter());
    if (ts.length === 1) return ts[0];
    return { k: 'union', ts, s: first.start, e: this.prevEnd() };
  }
  // number & Brand<"UserId"> のような型(& は Brand と組み合わせるときだけ使える)
  typeInter() {
    const first = this.peek();
    const ts = [this.typePostfix()];
    while (this.eat('&')) ts.push(this.typePostfix());
    if (ts.length === 1) return ts[0];
    return { k: 'inter', ts, s: first.start, e: this.prevEnd() };
  }
  typePostfix() {
    const first = this.peek();
    if (this.atWord('readonly') && !['=', ':', ',', ')', '>', ']', '|'].includes(this.peek(1).type)) {
      this.next();
      return { k: 'readonly', t: this.typePostfix(), s: first.start, e: this.prevEnd() };
    }
    let t = this.typePrimary();
    for (;;) {
      if (this.at('[') && this.peek(1).type === ']') { this.next(); this.next(); t = { k: 'array', elem: t }; }
      else if (this.at('?') && !this.peek().nl) { this.next(); t = { k: 'opt', t }; }
      else break;
      t.s = first.start;
      t.e = this.prevEnd();
    }
    return t;
  }
  typePrimary() {
    const t = this.peek();
    const lit = (base, value) => { this.next(); return { k: 'lit', base, value, s: t.start, e: t.end }; };
    if (t.type === 'str') return lit('string', t.value);
    if (t.type === 'num') return lit('number', Number(t.value));
    if (t.type === '-' && this.peek(1).type === 'num') { this.next(); const n = this.next(); return { k: 'lit', base: 'number', value: -Number(n.value), s: t.start, e: n.end }; }
    if (t.type === 'true' || t.type === 'false') return lit('boolean', t.type === 'true');
    if (t.type === '{') {
      this.next();
      const fields = [];
      while (!this.at('}')) {
        let ro = false;
        if (this.atWord('readonly') && !['?', ':'].includes(this.peek(1).type)) { this.next(); ro = true; }
        const k = this.next();
        if (k.type !== 'ident' && k.type !== 'str' && !KEYWORDS.has(k.type)) this.fail(k, 'プロパティ名が必要です');
        const opt = !!this.eat('?');
        this.expect(':');
        fields.push({ name: k.value, t: this.type(), opt, ro, s: k.start, e: k.end });
        if (!this.separator('}')) break;
      }
      this.expect('}');
      return { k: 'obj', fields, s: t.start, e: this.prevEnd() };
    }
    if (t.type === '<' || t.type === '(') {
      const generics = t.type === '<' ? this.generics() : [];
      this.expect('(');
      if (!this.isArrowAhead()) {
        if (generics.length) this.fail(t, '関数の型が必要です');
        const inner = this.type();
        this.expect(')');
        return inner;
      }
      const params = [];
      while (!this.at(')')) {
        const rest = !!this.eat('...');
        let name = null, opt = false;
        if (this.at('ident') && (this.peek(1).type === ':' || (this.peek(1).type === '?' && this.peek(2).type === ':'))) {
          name = this.next().value;
          opt = !!this.eat('?');
          this.expect(':');
        }
        params.push({ name, t: this.type(), rest, opt });
        if (!this.eat(',')) break;
      }
      this.expect(')');
      this.expect('=>');
      return { k: 'fn', generics, params, ret: this.type(), s: t.start, e: this.prevEnd() };
    }
    if (t.type === 'ident' || t.type === 'null') {
      this.next();
      const node = { k: 'name', name: t.value, s: t.start, e: t.end };
      if (this.at('<') && !this.peek().nl) {
        this.next();
        node.args = [];
        while (!this.at('>')) {
          node.args.push(this.type());
          if (!this.eat(',')) break;
        }
        this.expect('>');
        node.e = this.prevEnd();
      }
      return node;
    }
    this.fail(t, '型が必要です');
  }

  // fn 名前<T, U>(...)
  generics() {
    const gs = [];
    if (!this.eat('<')) return gs;
    while (!this.at('>')) {
      gs.push(this.expect('ident').value);
      if (!this.eat(',')) break;
    }
    this.expect('>');
    return gs;
  }

  // let [a, b = 1, ...rest] = ...   let { name, age = 20, id: userId, ...rest } = ...
  pattern() {
    const open = this.next();
    const close = open.type === '[' ? ']' : '}';
    const items = [];
    while (!this.at(close)) {
      const rest = !!this.eat('...');
      const k = this.next();
      const isKey = k.type === 'ident' || (close === '}' && (k.type === 'str' || KEYWORDS.has(k.type)));
      if (!isKey) this.fail(k, '変数名が必要です');
      let name = k.value;
      if (close === '}' && !rest && this.eat(':')) name = this.expect('ident').value;
      else if (k.type !== 'ident') this.fail(k, `${k.value} は変数名にできないので { ${k.value}: 別の名前 } と書いてください`);
      const def = !rest && this.eat('=') ? this.expr() : null;
      items.push({ key: k.value, name, def, rest, s: k.start, e: this.prevEnd() });
      if (!this.separator(close)) break;
    }
    this.expect(close);
    return { kind: open.type === '[' ? 'array' : 'object', items };
  }

  // (a, b: number, c = 1, ...rest: string[])
  params() {
    this.expect('(');
    const ps = [];
    while (!this.at(')')) {
      const rest = !!this.eat('...');
      const tok = this.expect('ident');
      const opt = !rest && !!this.eat('?');   // 省略できる引数 x?: T
      const type = this.eat(':') ? this.type() : null;
      const def = this.eat('=') ? this.expr() : null;
      ps.push({ name: tok.value, type, def, rest, opt, s: tok.start, e: tok.end });
      if (!this.eat(',')) break;
    }
    this.expect(')');
    return ps;
  }

  fnBody() {
    if (this.eat('=')) {
      const arg = this.expr();
      return [{ type: 'Return', arg, s: arg.s, e: arg.e, implicit: true }];
    }
    return implicitReturn(this.block());
  }

  separator(close) {
    if (this.eat(',')) return true;
    return !this.at(close) && this.peek().nl;
  }

  list(close) {
    const items = [];
    while (!this.at(close)) {
      const st = this.peek();
      if (this.eat('...')) {
        const arg = this.expr();
        items.push({ type: 'Spread', arg, s: st.start, e: this.prevEnd() });
      } else items.push(this.expr());
      if (!this.separator(close)) break;
    }
    this.expect(close);
    return items;
  }

  // ident => の形をアロー関数と取り違えないための式(when・match のガード用)
  exprNoArrow() {
    if (this.at('ident') && this.peek(1).type === '=>') {
      const t = this.next();
      return { type: 'Ident', name: t.value, s: t.start, e: t.end };
    }
    return this.expr();
  }

  expr(minBp = 0) { return this.nest(() => this.exprInner(minBp)); }
  exprInner(minBp = 0) {
    let left = this.prefix();
    const start = left.s;
    const done = (node) => { node.s = start; node.e = this.prevEnd(); return node; };
    for (;;) {
      const t = this.peek();
      if (t.type === '(' && !t.nl) {
        this.next();
        left = done({ type: 'Call', callee: left, args: this.list(')') });
        left._chain = !!left.callee._chain;
        continue;
      }
      if (t.type === '[' && !t.nl) {
        this.next();
        if (this.at('..') || this.at('..=')) {   // xs[..3]
          const op = this.next();
          const to = this.expr();
          this.expect(']');
          left = done({ type: 'Slice', obj: left, from: null, to, inclusive: op.type === '..=' });
          continue;
        }
        const idx = this.expr();
        this.expect(']');
        left = idx.type === 'Range'
          ? done({ type: 'Slice', obj: left, from: idx.from, to: idx.to, inclusive: idx.inclusive })
          : done({ type: 'Index', obj: left, idx });
        left._chain = !!left.obj._chain;
        continue;
      }
      if (t.type === '.' || t.type === '?.') {
        this.next();
        const p = this.next();
        if (p.type !== 'ident' && !KEYWORDS.has(p.type)) this.fail(p, `'${t.type}' の後には名前が必要です`);
        left = done({ type: 'Member', obj: left, prop: p.value, optional: t.type === '?.', propS: p.start });
        left._chain = left.optional || !!left.obj._chain;
        if (this.at('<') && this.typeArgsAhead()) {   // http.get<User>(...)
          this.next();
          left.typeArgs = [];
          while (!this.at('>')) { left.typeArgs.push(this.type()); if (!this.eat(',')) break; }
          this.expect('>');
          left.e = this.prevEnd();
        }
        continue;
      }
      // 後置の ?(Result や null をそのまま呼び出し元へ返す)と !(null でないと断言)
      if (t.type === '?' && !t.nl) { this.next(); left = done({ type: 'Try', arg: left }); continue; }
      if (t.type === '!' && !t.nl) { this.next(); left = done({ type: 'NonNull', arg: left }); continue; }
      // x with { 名前: 値, a.b: 値 } — 元を変えずに一部だけ変えたコピー
      if (this.atWord('with') && !t.nl && this.peek(1).type === '{') {
        this.next();
        this.next();
        const updates = [];
        while (!this.at('}')) {
          const st = this.peek();
          const path = [this.expect('ident').value];
          while (this.eat('.')) path.push(this.expect('ident').value);
          this.expect(':');
          updates.push({ path, value: this.expr(), s: st.start, e: this.prevEnd() });
          if (!this.separator('}')) break;
        }
        this.expect('}');
        left = done({ type: 'With', obj: left, updates });
        continue;
      }
      // x is 型 / x as 型
      if ((this.atWord('is') || this.atWord('as')) && !t.nl && IS_BP > minBp) {
        this.next();
        left = done({ type: t.value === 'is' ? 'Is' : 'As', expr: left, t: this.type() });
        continue;
      }

      const bp = BP[t.type];
      if (bp === undefined || bp <= minBp) break;
      this.next();

      if (bp === 1) {
        if (!['Ident', 'Member', 'Index'].includes(left.type)) this.fail(t, '代入できない式です');
        left = done({ type: 'Assign', op: t.type, target: left, value: this.expr(0) });
        continue;
      }
      const isRange = t.type === '..' || t.type === '..=';
      const right = isRange && this.at(']') ? null : this.expr(t.type === '**' ? bp - 1 : bp);
      if (t.type === '|>') {
        left = right.type === 'Call'
          ? done({ ...right, args: [left, ...right.args], piped: true })
          : done({ type: 'Call', callee: right, args: [left], piped: true });
      } else if (isRange) {
        left = done({ type: 'Range', from: left, to: right, inclusive: t.type === '..=' });
      } else {
        left = done({ type: 'Binary', op: t.type, left, right });
      }
    }
    return left;
  }

  prefix() {
    const t = this.peek();
    const node = this.prefixInner();
    node.s = t.start;
    node.e = this.prevEnd();
    return node;
  }

  prefixInner() {
    const t = this.next();
    switch (t.type) {
      case 'num': return { type: 'Num', value: t.value };
      case 'str': return { type: 'Str', value: t.value };
      case 'tmpl': return { type: 'Template', parts: t.parts.map((p) => (typeof p === 'string' ? p : this.subExpr(p))) };
      case 'true': case 'false': return { type: 'Bool', value: t.type };
      case 'null': return { type: 'Null' };
      case 'ident':
        if (this.at('=>')) {
          this.next();
          return { type: 'Arrow', params: [{ name: t.value, s: t.start, e: t.end }], body: this.arrowBody() };
        }
        if (t.value === 'when' && this.at('{')) return this.whenExpr();
        // frozen { ... } — 中まで変更できないオブジェクト
        if (t.value === 'frozen' && (this.at('{') || this.at('[')) && !this.peek().nl) return { type: 'Frozen', expr: this.prefix() };
        // track 値 with { ... } — 変更前・変更後・変更箇所を記録
        if (t.value === 'track' && !this.peek().nl && ['ident', '('].includes(this.peek().type)) return { type: 'Track', expr: this.expr(UNARY_BP) };
        // limit { time: 5000, iterations: 10000 } { ... } — 実行時間と繰り返しの上限
        if (t.value === 'limit' && this.at('{')) {
          this.next();
          const opts = this.object();
          return { type: 'Limit', opts, body: this.block() };
        }
        if (t.value === 'env' && this.at('(') && this.peek(1).type === '{') return this.envExpr();
        if ((t.value === 'html' || t.value === 'sql') && (this.at('str') || this.at('tmpl')) && this.peek().start === t.end) {
          const st = this.next();
          const parts = st.type === 'str' ? [st.value] : st.parts.map((p) => (typeof p === 'string' ? p : this.subExpr(p)));
          return { type: 'Tagged', tag: t.value, parts };
        }
        if (this.at('<') && this.typeArgsAhead()) {   // validate<User>(x)
          this.next();
          const typeArgs = [];
          while (!this.at('>')) {
            typeArgs.push(this.type());
            if (!this.eat(',')) break;
          }
          this.expect('>');
          return { type: 'Ident', name: t.value, typeArgs };
        }
        return { type: 'Ident', name: t.value };
      case '-': case '!':
        return { type: 'Unary', op: t.type, arg: this.expr(UNARY_BP) };
      case 'await':
        return { type: 'Await', arg: this.expr(UNARY_BP) };
      case 'async': {
        let node;
        if (this.at('fn')) { this.next(); node = this.fnExpr(); }
        else if (this.at('ident') && this.peek(1).type === '=>') {
          const p = this.next();
          this.next();
          node = { type: 'Arrow', params: [{ name: p.value, s: p.start, e: p.end }], body: this.arrowBody() };
        } else if (this.at('(')) {
          this.next();
          if (!this.isArrowAhead()) this.fail(t, 'async の後には fn かアロー関数を書きます');
          this.i--;
          const params = this.params();
          this.expect('=>');
          node = { type: 'Arrow', params, body: this.arrowBody() };
        } else this.fail(t, 'async の後には fn かアロー関数を書きます');
        node.async = true;
        return node;
      }
      case '(':
        if (this.isArrowAhead()) {
          this.i--;
          const params = this.params();
          this.expect('=>');
          return { type: 'Arrow', params, body: this.arrowBody() };
        } else {
          const e = this.expr();
          this.expect(')');
          return { type: 'Paren', expr: e };
        }
      case '[': return { type: 'Array', items: this.list(']') };
      case '{': return this.object();
      case 'fn': return this.fnExpr();
      case 'if': return this.ifExpr();
      case 'match': return this.matchExpr();
    }
    this.fail(t, `ここに '${t.value || 'ファイルの終わり'}' は書けません`);
  }

  fnExpr() {
    const params = this.params();
    const ret = this.eat(':') ? this.type() : null;
    return { type: 'FnExpr', params, ret, body: this.fnBody() };
  }

  // f<型>( の形か(a < b > (c) のような比較と区別する)
  typeArgsAhead() {
    let depth = 0;
    const ok = ['ident', 'str', 'num', 'null', 'true', 'false', '[', ']', ',', '|', '?', '{', '}', ':', '(', ')', '=>', '...', '<', '>'];
    for (let j = this.i; j < this.t.length; j++) {
      const tk = this.t[j];
      if (j > this.i && tk.nl) return false;
      if (!ok.includes(tk.type)) return false;
      if (tk.type === '<') depth++;
      else if (tk.type === '>' && --depth === 0) return this.t[j + 1]?.type === '(';
    }
    return false;
  }

  subExpr(part) {
    const p = new Parser(tokenize(part.src, part.line, part.start));
    const e = p.expr();
    if (!p.at('eof')) p.fail(p.peek(), '埋め込みの {} の中は1つの式にしてください');
    return e;
  }

  ifExpr() {
    const test = this.expr();
    const cons = this.block();
    if (!this.at('else')) this.fail(this.peek(), '式として使う if には else が必要です');
    this.next();
    let alt;
    if (this.at('if')) {
      const st = this.next();
      const inner = this.ifExpr();
      inner.s = st.start;
      inner.e = this.prevEnd();
      alt = [{ type: 'ExprStmt', expr: inner, s: inner.s, e: inner.e }];
    } else alt = this.block();
    return { type: 'IfExpr', test, cons, alt };
  }

  // env({ PORT: number = 3000, HOST: string = "localhost", KEY: string })
  envExpr() {
    this.expect('(');
    this.expect('{');
    const fields = [];
    while (!this.at('}')) {
      const n = this.expect('ident');
      this.expect(':');
      const t = this.type();
      const def = this.eat('=') ? this.expr() : null;
      fields.push({ name: n.value, t, def, s: n.start, e: this.prevEnd() });
      if (!this.separator('}')) break;
    }
    this.expect('}');
    this.expect(')');
    return { type: 'Env', fields };
  }

  // when { 条件 => 値, ..., else => 値 }
  whenExpr() {
    this.expect('{');
    const arms = [];
    while (!this.at('}')) {
      let cond = null;
      if (!this.eat('else')) cond = this.exprNoArrow();
      this.expect('=>');
      const body = this.at('{') ? this.block() : this.expr();
      arms.push({ cond, body });
      this.eat(',');
    }
    const close = this.expect('}');
    if (!arms.length || arms[arms.length - 1].cond !== null) this.fail(close, 'when の最後には else => ... が必要です');
    return { type: 'When', arms };
  }

  // match x { パターン [if 条件] => 値 }
  matchExpr() {
    const subject = this.expr();
    this.expect('{');
    const arms = [];
    while (!this.at('}')) {
      const pats = [this.matchPattern()];
      while (this.eat('|')) pats.push(this.matchPattern());
      const guard = this.eat('if') ? this.exprNoArrow() : null;
      this.expect('=>');
      const body = this.at('{') ? this.block() : this.expr();
      arms.push({ pats, guard, body });
      this.eat(',');
    }
    this.expect('}');
    return { type: 'Match', subject, arms };
  }

  // パターン:
  //   _  名前(取り出す)  名前: 型  "ok"  1..10  Color.Red
  //   { kind: "ok", value }  Ok(v)  Err(e)
  matchPattern() {
    const t = this.peek();
    const n1 = this.peek(1);
    const pos = (node) => { node.s = t.start; node.e = this.prevEnd(); return node; };
    if (t.type === '{') return pos(this.objectPattern());
    if (t.type === 'ident') {
      if ((t.value === 'Ok' || t.value === 'Err') && n1.type === '(') {
        this.next();
        this.next();
        const sub = this.at(')') ? { type: 'Wild', s: t.start, e: t.end } : this.matchPattern();
        this.expect(')');
        const ok = t.value === 'Ok';
        return pos({
          type: 'ObjPat',
          fields: [
            { key: 'ok', pat: { type: 'Bool', value: ok ? 'true' : 'false', s: t.start, e: t.end } },
            { key: ok ? 'value' : 'error', pat: sub },
          ],
        });
      }
      if (n1.type === ':') {
        this.next();
        this.next();
        return pos({ type: 'TypedBind', name: t.value, t: this.type() });
      }
      if (['=>', '|', 'if', ',', '}', ')'].includes(n1.type) || n1.nl) {
        this.next();
        return pos(t.value === '_' ? { type: 'Wild' } : { type: 'Bind', name: t.value });
      }
    }
    return this.expr(6);   // リテラル・範囲・Color.Red など
  }
  objectPattern() {
    this.expect('{');
    const fields = [];
    while (!this.at('}')) {
      const k = this.next();
      if (k.type !== 'ident' && k.type !== 'str' && !KEYWORDS.has(k.type)) this.fail(k, 'プロパティ名が必要です');
      let pat;
      if (this.eat(':')) pat = this.matchPattern();
      else {
        if (k.type !== 'ident') this.fail(k, `${k.value}: パターン の形で書いてください`);
        pat = { type: 'Bind', name: k.value, s: k.start, e: k.end };
      }
      fields.push({ key: k.value, pat });
      if (!this.separator('}')) break;
    }
    this.expect('}');
    return { type: 'ObjPat', fields };
  }

  isArrowAhead() {
    let depth = 1;
    for (let j = this.i; j < this.t.length; j++) {
      const ty = this.t[j].type;
      if (ty === '(' || ty === '[' || ty === '{') depth++;
      else if (ty === ')' || ty === ']' || ty === '}') {
        if (--depth === 0) return this.t[j + 1]?.type === '=>';
      } else if (ty === 'eof') return false;
    }
    return false;
  }

  arrowBody() {
    return this.at('{') ? implicitReturn(this.block()) : this.expr();
  }

  object() {
    const props = [];
    while (!this.at('}')) {
      if (this.eat('...')) {
        props.push({ spread: this.expr() });
      } else {
        const k = this.next();
        if (k.type !== 'ident' && k.type !== 'str' && !KEYWORDS.has(k.type)) this.fail(k, 'オブジェクトのキーが必要です');
        if (this.eat(':')) props.push({ key: k.value, value: this.expr(), keyS: k.start, keyE: k.end });
        else if (k.type === 'ident') props.push({ key: k.value, value: { type: 'Ident', name: k.value, s: k.start, e: k.end }, keyS: k.start, keyE: k.end });
        else this.fail(k, "':' が必要です");
      }
      if (!this.separator('}')) break;
    }
    this.expect('}');
    return { type: 'Object', props };
  }
}

function parse(src) {
  const ast = guardStack(() => new Parser(tokenize(src)).program());
  checkAstDepth(ast);
  return ast;
}
// 構文木が深すぎないかを、再帰を使わずに調べる(長い 1 + 1 + ... などは、パーサーの入れ子の数え方では見つからない)
function checkAstDepth(ast) {
  const stack = [[ast, 0]];
  while (stack.length) {
    const [v, d] = stack.pop();
    if (!v || typeof v !== 'object') continue;
    const node = !Array.isArray(v) && (v.type || v.k);
    const nd = node ? d + 1 : d;
    if (nd > MAX_AST_DEPTH) throw new NeoSyntaxError(v.line || 1, `式や入れ子が深すぎます(${MAX_AST_DEPTH} 段まで)。途中の結果を変数に入れて分けてください`, v.s, v.e);
    for (const k in v) if (k[0] !== '_') { const c = v[k]; if (c && typeof c === 'object') stack.push([c, nd]); }
  }
}
const BUILTIN_BASE = -1e9;   // 組み込みの定義の位置(エディタのジャンプ先などに使わない)
function parseBuiltin(src) {
  return new Parser(tokenize(src, 1, BUILTIN_BASE)).program();
}

// ═════════════════════════ 3. 型 ═════════════════════════
// 型の内部表現:
//   { k: 'number' | 'string' | 'boolean' | 'null' | 'void' | 'any' | 'unknown' | 'never' }
//   { k: 'lit', base, value }            ← "ok" や 404 のようなリテラル型
//   { k: 'array', elem, ro }             ← ro: readonly
//   { k: 'object', fields: Map<名前, { t, opt, ro }> }
//   { k: 'fn', params, names, min, rest, ret, gen? }
//   { k: 'union', ts }   { k: 'promise', t }
//   { k: 'var', id, ref }                ← 型推論用の「まだわからない型」
// name を持つ型は、エラーで User のように名前で表示する
const PRIM = {
  number: { k: 'number' }, string: { k: 'string' }, boolean: { k: 'boolean' },
  null: { k: 'null' }, void: { k: 'void' }, any: { k: 'any' }, unknown: { k: 'unknown' }, never: { k: 'never' },
  // 時間の型(実行時はどちらもミリ秒の数値)
  Duration: { k: 'unit', u: 'Duration', name: 'Duration' },
  Instant: { k: 'unit', u: 'Instant', name: 'Instant' },
};
const UNITS = { ms: 1, milliseconds: 1, second: 1000, seconds: 1000, minute: 60000, minutes: 60000, hour: 3600000, hours: 3600000, day: 86400000, days: 86400000 };
const arrT = (elem, ro = false) => ({ k: 'array', elem, ro });
const fnT = (params, ret, { min = params.length, rest = null, names = [] } = {}) => ({ k: 'fn', params, ret, min, rest, names });
const litT = (base, value) => ({ k: 'lit', base, value });
const promiseT = (t) => ({ k: 'promise', t });
const objT = (entries) => ({ k: 'object', fields: new Map(entries.map(([n, t, opt = false, ro = false]) => [n, { t, opt, ro }])) });
let varCounter = 0;
const fresh = () => ({ k: 'var', id: ++varCounter, ref: null });

function prune(t) {
  while (t.k === 'var' && t.ref) t = t.ref;
  return t;
}
// リテラル型は元の型として扱う種類("ok" → string)
const kindOf = (t) => { t = prune(t); return t.k === 'lit' ? t.base : t.k; };
const isNullish = (t) => ['null', 'void'].includes(prune(t).k);
function hasNull(t) {
  t = prune(t);
  return isNullish(t) || (t.k === 'union' && t.ts.some(hasNull));
}
function stripNull(t) {
  t = prune(t);
  if (isNullish(t)) return PRIM.never;
  if (t.k !== 'union') return t;
  return makeUnion(t.ts.filter((x) => !isNullish(x)));
}
const nullable = (t) => makeUnion([t, PRIM.null]);
function typeKey(t) {
  t = prune(t);
  return t.k === 'var' ? '#' + t.id : typeStr(t);
}
function makeUnion(ts) {
  const out = [], seen = new Set();
  for (let t of ts) {
    t = prune(t);
    for (const p of t.k === 'union' ? t.ts : [t]) {
      const q = prune(p);
      if (q.k === 'any') return PRIM.any;
      if (q.k === 'unknown') return PRIM.unknown;
      if (q.k === 'never') continue;
      const key = typeKey(q);
      if (!seen.has(key)) { seen.add(key); out.push(q); }
    }
  }
  // "a" | string → string、true | false → boolean
  const bases = new Set(out.filter((q) => ['string', 'number', 'boolean'].includes(q.k)).map((q) => q.k));
  let res = out.filter((q) => !(q.k === 'lit' && bases.has(q.base)));
  const hasT = res.some((q) => q.k === 'lit' && q.value === true), hasF = res.some((q) => q.k === 'lit' && q.value === false);
  if (hasT && hasF) res = [...res.filter((q) => !(q.k === 'lit' && q.base === 'boolean')), PRIM.boolean];
  if (!res.length) return PRIM.never;
  return res.length === 1 ? res[0] : { k: 'union', ts: res };
}
// 値の場合分け(boolean は true と false に分ける)
function cases(t) {
  t = prune(t);
  if (t.k === 'union') return t.ts.flatMap(cases);
  if (t.k === 'boolean') return [litT('boolean', true), litT('boolean', false)];
  return [t];
}
const litStr = (t) => (t.base === 'string' ? JSON.stringify(t.value) : String(t.value));

function typeStr(t) {
  t = prune(t);
  if (t.name) return t.aliasArgs ? `${t.name}<${t.aliasArgs.map(typeStr).join(', ')}>` : t.name;
  switch (t.k) {
    case 'var': return '?';
    case 'lit': return litStr(t);
    case 'array': {
      const e = prune(t.elem);
      const s = typeStr(e);
      const inner = (e.k === 'union' && !e.name) || e.k === 'fn' ? `(${s})[]` : `${s}[]`;
      return t.ro ? `readonly ${inner}` : inner;
    }
    case 'promise': return `Promise<${typeStr(t.t)}>`;
    case 'secret': return `secret<${typeStr(t.t)}>`;
    case 'brand': return `${typeStr(t.t)} & Brand<${JSON.stringify(t.b)}>`;
    case 'untrusted': return `untrusted<${typeStr(t.t)}>`;
    case 'object': {
      if (!t.fields.size) return '{}';
      return '{ ' + [...t.fields].map(([n, f]) => `${f.ro ? 'readonly ' : ''}${n}${f.opt ? '?' : ''}: ${typeStr(f.t)}`).join(', ') + ' }';
    }
    case 'fn': {
      const ps = t.params.map((p, i) => {
        const n = t.names[i];
        const opt = i >= t.min;
        return n ? `${n}${opt ? '?' : ''}: ${typeStr(p)}` : typeStr(p) + (opt ? '?' : '');
      });
      if (t.rest) ps.push(`...${typeStr(t.rest)}`);
      return `(${ps.join(', ')}) => ${typeStr(t.ret)}`;
    }
    case 'union': {
      const ts = t.ts.map(prune);
      const nonNull = ts.filter((x) => !isNullish(x));
      if (nonNull.length === 1 && ts.length === 2) {
        const s = typeStr(nonNull[0]);
        return (nonNull[0].k === 'fn' || nonNull[0].k === 'union') && !nonNull[0].name ? `(${s})?` : `${s}?`;
      }
      return ts.map(typeStr).join(' | ');
    }
    default: return t.k;
  }
}
// match の「足りないケース」の表示({ kind: "error" } のように見分けるところだけ)
function describeCase(t) {
  t = prune(t);
  if (t.k === 'object' && !t.name) {
    const lits = [...t.fields].filter(([, f]) => prune(f.t).k === 'lit');
    if (lits.length) return '{ ' + lits.map(([n, f]) => `${n}: ${typeStr(f.t)}`).join(', ') + ', ... }';
  }
  return typeStr(t);
}

// 名前つきの(ジェネリックでない)型定義には型変数が含まれず、再帰していることもあるので中に入らない
const closedNamed = (t) => t.name && !t.aliasArgs && (t.k === 'object' || t.k === 'union');
function freeVars(t, acc = new Set()) {
  t = prune(t);
  if (closedNamed(t)) return acc;
  switch (t.k) {
    case 'var': acc.add(t); break;
    case 'array': freeVars(t.elem, acc); break;
    case 'promise': case 'secret': case 'untrusted': case 'brand': freeVars(t.t, acc); break;
    case 'object': for (const f of t.fields.values()) freeVars(f.t, acc); break;
    case 'fn': t.params.forEach((p) => freeVars(p, acc)); if (t.rest) freeVars(t.rest, acc); freeVars(t.ret, acc); break;
    case 'union': t.ts.forEach((x) => freeVars(x, acc)); break;
  }
  return acc;
}
function copyType(t, map) {
  t = prune(t);
  if (closedNamed(t)) return t;
  switch (t.k) {
    case 'var': return map.get(t) || t;
    case 'array': return { ...t, elem: copyType(t.elem, map) };
    case 'promise': return promiseT(copyType(t.t, map));
    case 'secret': case 'untrusted': return { k: t.k, t: copyType(t.t, map) };
    case 'brand': return { ...t, t: copyType(t.t, map) };
    case 'object': return { ...t, fields: new Map([...t.fields].map(([n, f]) => [n, { ...f, t: copyType(f.t, map) }])), aliasArgs: t.aliasArgs && t.aliasArgs.map((a) => copyType(a, map)) };
    case 'fn': return { ...t, params: t.params.map((p) => copyType(p, map)), rest: t.rest && copyType(t.rest, map), ret: copyType(t.ret, map) };
    case 'union': {
      const u = makeUnion(t.ts.map((x) => copyType(x, map)));
      return t.name && u.k === 'union' ? { ...u, name: t.name, aliasArgs: t.aliasArgs && t.aliasArgs.map((a) => copyType(a, map)) } : u;
    }
    default: return t;
  }
}
function instantiate(scheme) {
  const map = new Map([...scheme.vars].map((v) => [v, v.name ? Object.assign(fresh(), { name: v.name }) : fresh()]));
  return copyType(scheme.t, map);
}
function resultT(value, error) {
  return {
    ...makeUnion([objT([['ok', litT('boolean', true)], ['value', value]]), objT([['ok', litT('boolean', false)], ['error', error]])]),
    name: 'Result',
    aliasArgs: [value, error],
  };
}

// ═════════════════════════ 4. 組み込みの型 ═════════════════════════
// 言語に最初から入っている型定義
const BUILTIN_TYPES = `
type Result<T, E> =
  | { ok: true, value: T }
  | { ok: false, error: E }
type Html = { readonly html: string }
type Sql = { readonly text: string, readonly values: any[] }
type SqlIdent = { readonly ident: string }
type AbortSignal = { readonly aborted: boolean }
type RetryOptions = { waitMs?: number, backoff?: number, retryIf?: (message: string) => boolean }
type HttpError = { status: number, message: string }
type HttpOptions = { headers?: any, timeoutMs?: number, signal?: AbortSignal }
type HttpClient = {
  get: (url: string, options?: HttpOptions) => Promise<Result<unknown, HttpError>>
  delete: (url: string, options?: HttpOptions) => Promise<Result<unknown, HttpError>>
  post: (url: string, body: any, options?: HttpOptions) => Promise<Result<unknown, HttpError>>
  put: (url: string, body: any, options?: HttpOptions) => Promise<Result<unknown, HttpError>>
  patch: (url: string, body: any, options?: HttpOptions) => Promise<Result<unknown, HttpError>>
}
type Change = { path: string, before: any, after: any }
type FileHandle = { readText: () => string, write: (text: string) => void, close: () => void }
`;

// 標準ライブラリのモジュール(import { groupBy } from "neo:array")
// print・map・Ok などよく使うものは、今まで通り import しなくても使える(プレリュード)
const BUILTIN_MODULES = `
declare module "neo:array" {
  fn map<A, B>(xs: readonly A[], f: (A, number) => B): B[]
  fn filter<A>(xs: readonly A[], f: (A, number) => boolean): A[]
  fn reduce<A, B>(xs: readonly A[], f: (B, A) => B, init: B): B
  fn sum(xs: readonly number[]): number
  fn len(x: any): number
  fn join<A>(xs: readonly A[], sep?: string): string
  fn groupBy<T>(xs: readonly T[], key: (T) => string): { key: string, items: T[] }[]
  fn sortBy<T>(xs: readonly T[], key: (T) => number | string): T[]
  fn unique<T>(xs: readonly T[]): T[]
  fn chunk<T>(xs: readonly T[], size: number): T[][]
  fn zip<A, B>(a: readonly A[], b: readonly B[]): { first: A, second: B }[]
  fn range(from: number, to: number): number[]
}
declare module "neo:result" {
  fn Ok<T>(value: T): { ok: true, value: T }
  fn Err<E>(error: E): { ok: false, error: E }
  fn catching<T>(f: () => T): Result<T, string>
  fn catchingAsync<T>(f: () => Promise<T>): Promise<Result<T, string>>
  fn unwrapOr<T, E>(r: Result<T, E>, fallback: T): T
  fn mapResult<T, U, E>(r: Result<T, E>, f: (T) => U): Result<U, E>
}
declare module "neo:async" {
  fn sleep(ms: number | Duration, signal?: AbortSignal): Promise<void>
  fn timeout<T>(task: Promise<T> | ((signal: AbortSignal) => Promise<T>), ms: number | Duration, graceMs?: number | Duration): Promise<T>
  fn retry<T>(times: number, f: () => Promise<T>, options?: number | RetryOptions): Promise<T>
}
declare module "neo:http" {
  const http: HttpClient
  fn createHttp(options: { baseUrl?: string, headers?: any, timeoutMs?: number }): HttpClient
}
declare module "neo:fs" {
  fn readText(path: string): Result<string, string>
  fn writeText(path: string, text: string): Result<void, string>
  fn exists(path: string): boolean
  fn openFile(path: string): FileHandle
}
declare module "neo:sql" {
  fn sqlIdent(name: string): SqlIdent
  fn sqlFor(query: Sql, dialect: "postgres" | "mysql" | "sqlite"): { text: string, values: any[] }
}
declare module "neo:html" {
  @unsafe
  fn rawHtml(html: string): Html
  fn escapeHtml(text: string): string
}
declare module "neo:process" {
  const args: string[]
  fn cwd(): string
  fn exit(code: number): never
}
`;

// 標準ライブラリと JavaScript の主な組み込みの型
const BUILTINS = {
  print: '(...args: any[]) => void',
  map: '<A, B>(xs: readonly A[], f: (A, number) => B) => B[]',
  filter: '<A>(xs: readonly A[], f: (A, number) => boolean) => A[]',
  reduce: '<A, B>(xs: readonly A[], f: (B, A) => B, init: B) => B',
  sum: '(xs: readonly number[]) => number',
  len: '(x: any) => number',
  join: '<A>(xs: readonly A[], sep?: string) => string',
  Ok: '<T>(value: T) => { ok: true, value: T }',
  Err: '<E>(error: E) => { ok: false, error: E }',
  assert: '(condition: boolean, message?: string) => void',
  todo: '(message?: string) => never',
  dbg: '<T>(value: T) => T',
  reveal: '<T>(s: secret<T>) => T',
  declassify: '<T>(value: T) => T',
  secretEquals: '(a: secret<string>, b: secret<string>) => boolean',
  hash: '(s: secret<string> | string) => string',
  diff: '<T>(before: T, after: T) => Change[]',
  applyChanges: '<T>(value: T, changes: readonly Change[], direction?: "undo" | "redo") => T',
  showChanges: '(changes: readonly Change[]) => string',
  rawHtml: '(html: string) => Html',
  assertEqual: '<T>(actual: T, expected: T, message?: string) => void',
  assertThrows: '(f: () => any, message?: string) => void',
  timeout: '<T>(task: Promise<T> | ((signal: AbortSignal) => Promise<T>), ms: number | Duration, graceMs?: number | Duration) => Promise<T>',
  retry: '<T>(times: number, f: () => Promise<T>, options?: number | RetryOptions) => Promise<T>',
  catching: '<T>(f: () => T) => Result<T, string>',
  catchingAsync: '<T>(f: () => Promise<T>) => Promise<Result<T, string>>',
  sleep: '(ms: number | Duration, signal?: AbortSignal) => Promise<void>',
  now: '() => Instant',
  fetch: '(url: string, options?: any) => Promise<any>',
  Promise: '{ all: <T>(ps: readonly Promise<T>[]) => Promise<T[]>, resolve: <T>(x: T) => Promise<T> }',
  JSON: '{ parse: (text: string) => unknown, stringify: (value: any, replacer?: any, indent?: number) => string }',
  Math: '{ PI: number, E: number, floor: (number) => number, ceil: (number) => number, round: (number) => number, trunc: (number) => number, abs: (number) => number, sqrt: (number) => number, sign: (number) => number, random: () => number, max: (...xs: number[]) => number, min: (...xs: number[]) => number, pow: (number, number) => number }',
  String: '(x: any) => string',
  Number: '(x: any) => number',
  Boolean: '(x: any) => boolean',
  parseInt: '(s: string, radix?: number) => number',
  parseFloat: '(s: string) => number',
  isNaN: '(x: number) => boolean',
  NaN: 'number',
  Infinity: 'number',
  undefined: 'void',
};
for (const n of ['console', 'Object', 'Array', 'Date', 'Map', 'Set', 'Error', 'Symbol', 'globalThis', 'window', 'self', 'document', 'require', 'process', 'module', 'exports']) BUILTINS[n] = 'any';
// 文字列をコードとして実行させないよう、タイマーは関数だけを受け取る
BUILTINS.setTimeout = '(f: () => void, ms?: number) => any';
BUILTINS.setInterval = '(f: () => void, ms?: number) => any';
BUILTINS.clearTimeout = '(id: any) => void';
BUILTINS.clearInterval = '(id: any) => void';
// 権限のチェックを通らずに何でもできてしまう「抜け道」。unsafe { } の中でだけ使える
const AMBIENT = new Set(['globalThis', 'window', 'self', 'document', 'require', 'process', 'module', 'exports']);
// any の値で使うと、任意のコードの実行やプロトタイプの書き換えにつながるプロパティ
const DANGEROUS_PROPS = new Set(['constructor', '__proto__', 'prototype', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__']);
const DANGEROUS_OBJECT_FNS = new Set(['setPrototypeOf', 'getPrototypeOf', 'defineProperty', 'defineProperties', 'create']);
// Node.js の組み込みモジュールを直接読み込むときに必要な権限
const NODE_MODULE_CAPS = {
  fs: ['FileRead', 'FileWrite'], 'fs/promises': ['FileRead', 'FileWrite'],
  http: ['Network'], https: ['Network'], http2: ['Network'], net: ['Network'], tls: ['Network'], dgram: ['Network'], dns: ['Network'],
  child_process: ['Process'], cluster: ['Process'], worker_threads: ['Process'], vm: ['Process'], v8: ['Process'], inspector: ['Process'], module: ['Process'],
  process: ['Process', 'Env'], os: ['Env'],
};
// validate<T>(x) / parse<T>(json) は型引数から実行時の検証コードを作る特別な関数
const VALIDATORS = new Set(['validate', 'parse']);
// テストで場所(ファイル:行)を伝える関数
const LOCATED = new Set(['assert', 'assertEqual', 'assertThrows']);
// unsafe { } の中でだけ使える、危ない組み込み関数
const UNSAFE_BUILTINS = new Set(['reveal', 'rawHtml', 'declassify']);
// 機密情報らしいプロパティ名(--audit で secret<string> にするよう勧める)
const SECRET_NAME = /pass(word|wd)?$|token|secret|api_?key|credential|private_?key/i;
// @derive で作れるメソッド
const DERIVES = {
  Debug: { method: 'debug', sig: '() => string' },
  Clone: { method: 'clone', sig: '() => SELF' },
  Equal: { method: 'equals', sig: '(other: SELF) => boolean' },
};

const ARRAY_MEMBERS = {
  length: 'number',
  map: '<B>(f: (T, number) => B) => B[]',
  filter: '(f: (T, number) => boolean) => T[]',
  forEach: '(f: (T, number) => void) => void',
  find: '(f: (T, number) => boolean) => T?',
  findIndex: '(f: (T, number) => boolean) => number',
  some: '(f: (T, number) => boolean) => boolean',
  every: '(f: (T, number) => boolean) => boolean',
  includes: '(x: T) => boolean',
  indexOf: '(x: T) => number',
  join: '(sep?: string) => string',
  push: '(...items: T[]) => number',
  pop: '() => T?',
  shift: '() => T?',
  unshift: '(...items: T[]) => number',
  slice: '(start?: number, end?: number) => T[]',
  concat: '(other: readonly T[]) => T[]',
  reverse: '() => T[]',
  sort: '(f?: (T, T) => number) => T[]',
  fill: '(x: T) => T[]',
  reduce: '<B>(f: (B, T) => B, init: B) => B',
  at: '(i: number) => T?',
};
// readonly な配列では使えない(配列そのものを書き換える)メソッド
const MUTATING = new Set(['push', 'pop', 'shift', 'unshift', 'sort', 'reverse', 'fill']);
const STRING_MEMBERS = {
  length: 'number',
  toUpperCase: '() => string', toLowerCase: '() => string', trim: '() => string',
  split: '(sep: string) => string[]',
  includes: '(s: string) => boolean', startsWith: '(s: string) => boolean', endsWith: '(s: string) => boolean',
  indexOf: '(s: string) => number',
  slice: '(start: number, end?: number) => string',
  replace: '(from: string, to: string) => string', replaceAll: '(from: string, to: string) => string',
  repeat: '(n: number) => string',
  padStart: '(n: number, fill?: string) => string', padEnd: '(n: number, fill?: string) => string',
  at: '(i: number) => string?', charAt: '(i: number) => string',
};
const NUMBER_MEMBERS = {
  toFixed: '(digits?: number) => string',
  toString: '() => string',
};
const DURATION_MEMBERS = { toMillis: '() => number', toSeconds: '() => number', toMinutes: '() => number' };
const INSTANT_MEMBERS = { toMillis: '() => number', toISOString: '() => string' };
// 権限(capability)
const CAPS = ['FileRead', 'FileWrite', 'Network', 'Env', 'Process', 'Time', 'Random'];
const CAP_OPTS = { FileRead: 'paths', FileWrite: 'paths', Network: 'hosts', Env: 'names' };
// 組み込みの関数が使う権限
const BUILTIN_CAPS = {
  global: { fetch: ['Network'], now: ['Time'], Date: ['Time'] },
  'neo:fs': { readText: ['FileRead'], exists: ['FileRead'], writeText: ['FileWrite'], openFile: ['FileRead', 'FileWrite'] },
  'neo:http': { http: ['Network'], createHttp: ['Network'] },
  'neo:process': { args: ['Process'], cwd: ['Process'], exit: ['Process'] },
};
// 決定的実行モードで使えない権限
const NONDETERMINISTIC = ['Time', 'Random', 'Network'];
const PROMISE_MEMBERS = {
  then: '<B>(f: (T) => B) => Promise<B>',
  catch: '(f: (any) => void) => Promise<T>',
};

const sigCache = new Map();
function parseSig(str) {
  if (!sigCache.has(str)) {
    const p = new Parser(tokenize(str, 1, BUILTIN_BASE));
    const generics = p.generics();
    sigCache.set(str, { generics, ast: p.type() });
  }
  return sigCache.get(str);
}

// ═════════════════════════ 5. 型チェック(型推論つき) ═════════════════════════
// 「関数・ブロックの最後で必ず抜けるか」(return / throw / break / continue)
function exitsStmt(s) {
  if (!s) return false;
  if (['Return', 'Throw', 'Break', 'Continue'].includes(s.type)) return true;
  if (s.type === 'ExprStmt' && s._never) return true;   // never を返す関数の呼び出し
  if (s.type === 'If') return !!s.alt && exitsBlock(s.cons) && exitsBlock(s.alt);
  return false;
}
const exitsBlock = (stmts) => stmts.some(exitsStmt);
const DECL_TYPES = ['TypeAlias', 'FnDecl', 'Enum', 'DeclareFn', 'DeclareVar', 'DeclareModule', 'Import'];

class TypeChecker {
  constructor(src, opts = {}) {
    this.src = src;
    this.opts = opts;
    this.errors = [];
    this.warnings = [];
    this.trail = [];       // 型変数の束縛の記録(失敗したら元に戻すため)
    this.scopes = [new Map()];
    this.tenvs = [];       // ジェネリクスの型名 → 型変数
    this.fns = [];         // 今チェック中の関数
    this.modules = new Map();
    this.aliasDepth = 0;
    this.hoist(parseBuiltin(BUILTIN_TYPES));
    for (const [name, sig] of Object.entries(BUILTINS)) {
      const { generics, ast } = parseSig(sig);
      const tenv = new Map(generics.map((g) => [g, Object.assign(fresh(), { name: g })]));
      this.tenvs.push(tenv);
      const t = this.resolve(ast);
      this.tenvs.pop();
      this.declare(name, { t, kind: 'builtin', scheme: generics.length ? { vars: new Set(tenv.values()), t } : null });
    }
    for (const name of VALIDATORS) this.declare(name, { t: PRIM.any, kind: 'validator' });
    this.declare('parallel', { t: PRIM.any, kind: 'parallel' });
    this.hoist(parseBuiltin(BUILTIN_MODULES));
    this.modules.get('neo:async').values.set('parallel', this.lookup('parallel'));
    for (const [m, xs] of Object.entries(BUILTIN_CAPS)) {
      for (const [n, caps] of Object.entries(xs)) {
        const info = m === 'global' ? this.lookup(n) : this.modules.get(m).values.get(n);
        if (info) info.caps = caps;
      }
    }
    this.assuming = new Map();
    // エディタ用(LSP)の情報: 型・参照・宣言の位置
    this.collect = opts.collect ? { types: [], refs: [], decls: [] } : null;
    // 厳格モード: --strict か、ファイルの先頭近くに // neojs: strict
    // 保証レベル: strict < secure < audited(と deterministic)
    const level = (w) => new RegExp('^\\s*\\/\\/\\s*neojs:\\s*' + w + '\\b', 'm').test(src);
    this.audited = !!opts.audited || level('audited');
    this.secure = !!opts.secure || this.audited || level('secure');
    this.strict = !!opts.strict || this.secure || level('strict');
    this.deterministic = !!opts.deterministic || level('deterministic');
    this.grants = new Map();
    this.audit = opts.audit || this.audited ? [] : null;
    this.unsafeDepth = 0;
    this.userCode = true;
  }

  // ── エディタ用の記録 ──
  def(name, info, pos, kind, doc) {
    this.declare(name, info);
    if (pos && pos.s != null && pos.s >= 0) {
      info.decl = { s: pos.s, e: pos.e, name: name.replace(/^@/, ''), kind, doc: doc ?? null };
      if (this.collect) this.collect.decls.push({ ...info.decl, info });
    }
    return info;
  }
  // --audit の記録(level: high / medium / info)
  note(kind, node, msg, level = 'medium') {
    if (this.audit && node && node.s >= 0 && !this.audit.some((x) => x.s === node.s && x.kind === kind)) this.audit.push({ kind, level, s: node.s, e: node.e ?? node.s + 1, msg });
  }
  noteType(node, t) {
    if (this.collect && node && node.s >= 0) this.collect.types.push({ s: node.s, e: node.e, t });
  }
  noteRef(node, decl) {
    if (this.collect && decl && node && node.s >= 0) this.collect.refs.push({ s: node.s, e: node.e, decl });
  }

  // ── エラー・警告 ──
  error(node, msg, extra = {}) {
    const s = node?.s ?? 0, e = node?.e ?? s + 1;
    if (this.errors.some((x) => x.s === s && x.msg === msg)) return;
    this.errors.push({ s, e, msg, ...extra });
  }
  warn(node, msg, extra = {}) {
    const s = node?.s ?? 0, e = node?.e ?? s + 1;
    if (this.warnings.some((x) => x.s === s && x.msg === msg)) return;
    this.warnings.push({ s, e, msg, ...extra });
  }
  code(node) {
    const c = node && node.s != null ? this.src.slice(node.s, node.e) : '';
    return c.length <= 40 && !c.includes('\n') ? c : '';
  }

  // ── スコープ ──
  lookup(name) {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      if (this.scopes[i].has(name)) return this.scopes[i].get(name);
    }
    return null;
  }
  declare(name, info) {
    if (info.fnDepth === undefined) info.fnDepth = this.fns ? this.fns.length : 0;
    this.scopes[this.scopes.length - 1].set(name, info);
  }
  // ── 権限(capability)──
  get capsOn() { return this.secure || this.deterministic || this.grants.size > 0; }
  topCaps() {
    return new Set([...this.grants.keys()].filter((c) => !(this.deterministic && NONDETERMINISTIC.includes(c))));
  }
  needCaps(node, caps, what) {
    if (!caps || !caps.length) return;
    const frame = this.fns[this.fns.length - 1];
    if (frame && frame.pure) { this.error(node, `@pure の関数では ${what} は使えません(${caps.join('・')} を使う処理は副作用があるため)`); return; }
    this.note('capability', node, `${what} は ${caps.join('・')} の権限を使います`, 'info');
    if (!this.capsOn) return;
    const have = frame ? frame.caps : this.topCaps();
    const missing = caps.filter((c) => !have.has(c));
    if (!missing.length) return;
    if (this.deterministic && missing.some((c) => NONDETERMINISTIC.includes(c))) {
      this.error(node, `決定的実行モードでは ${what} は使えません(${missing.join('・')} は実行するたびに結果が変わるため)`);
      return;
    }
    this.error(node, `${what} には ${missing.join('・')} の権限が必要です`, {
      hints: frame ? [`fn ...(...) requires ${[...have, ...missing].join(', ')} { ... }`] : missing.map((m) => `capability ${m} { ... }`),
    });
  }
  scoped(fn, entries = []) {
    this.scopes.push(new Map(entries));
    try { return fn(); } finally { this.scopes.pop(); }
  }

  // ── 型の構文 → 内部表現 ──
  resolve(ast) {
    switch (ast.k) {
      case 'name': return this.resolveName(ast);
      case 'lit': return litT(ast.base, ast.value);
      case 'array': return arrT(this.resolve(ast.elem));
      case 'opt': return nullable(this.resolve(ast.t));
      case 'union': return makeUnion(ast.ts.map((x) => this.resolve(x)));
      case 'inter': {
        // number & Brand<"UserId"> — 中身は number だが、ほかの number とは区別される型
        const isBrand = (x) => x.k === 'name' && x.name === 'Brand';
        const brands = ast.ts.filter(isBrand), rest = ast.ts.filter((x) => !isBrand(x));
        const b = brands[0];
        if (brands.length !== 1 || rest.length !== 1 || !b.args || b.args.length !== 1 || b.args[0].k !== 'lit' || b.args[0].base !== 'string') {
          this.error(ast, '& は 型 & Brand<"名前"> の形でだけ使えます', { hints: ['type UserId = number & Brand<"UserId">'] });
          return PRIM.any;
        }
        return { k: 'brand', t: this.resolve(rest[0]), b: b.args[0].value };
      }
      case 'readonly': {
        const t = prune(this.resolve(ast.t));
        if (t.k === 'array') return { ...t, ro: true, name: undefined };
        if (t.k === 'object') return { ...t, fields: new Map([...t.fields].map(([n, f]) => [n, { ...f, ro: true }])), name: t.name ? `readonly ${t.name}` : undefined };
        this.error(ast, `readonly を付けられるのは配列とオブジェクトの型だけです(${typeStr(t)} 型)`);
        return t;
      }
      case 'obj':
        for (const f of ast.fields) {
          if (SECRET_NAME.test(f.name) && f.s >= 0 && kindOf(this.resolve(f.t)) === 'string') {
            this.note('secret-field', f, `${f.name} が string のままです。secret<string> にすると、ログや画面に出なくなります`, 'high');
          }
        }
        return {
        k: 'object',
        fields: new Map(ast.fields.map((f) => [f.name, { t: this.resolve(f.t), opt: f.opt, ro: f.ro, decl: f.s >= 0 ? { s: f.s, e: f.e, name: f.name, kind: 'property' } : undefined }])),
      };
      case 'fn': {
        const tenv = new Map((ast.generics || []).map((g) => [g, Object.assign(fresh(), { name: g })]));
        this.tenvs.push(tenv);
        const params = [], names = [];
        let rest = null, min = 0;
        ast.params.forEach((p, i) => {
          if (p.rest) rest = this.resolve(p.t);
          else {
            params.push(this.resolve(p.t));
            names.push(p.name);
            if (!p.opt) min = i + 1;
          }
        });
        const t = fnT(params, this.resolve(ast.ret), { min, rest, names });
        this.tenvs.pop();
        if (tenv.size) t.gen = new Set(tenv.values());   // 呼ぶたびに型変数を作り直す
        return t;
      }
    }
    return PRIM.any;
  }
  resolveName(ast) {
    const args = ast.args || [];
    if (!args.length) {
      for (let i = this.tenvs.length - 1; i >= 0; i--) if (this.tenvs[i].has(ast.name)) return this.tenvs[i].get(ast.name);
      if (ast.name === 'any' && ast.s >= 0) {
        if (this.strict) this.error(ast, '厳格モードでは any は使えません(unknown にして、is や validate<T>() で確かめてください)');
        this.note('any', ast, 'any 型を使っています(型チェックが働きません)');
      }
      if (PRIM[ast.name]) return PRIM[ast.name];
    }
    if (['secret', 'redact', 'untrusted'].includes(ast.name)) {
      if (args.length !== 1) { this.error(ast, `${ast.name}<型> のように型を1つ書いてください`); return PRIM.any; }
      return { k: ast.name === 'untrusted' ? 'untrusted' : 'secret', t: this.resolve(args[0]) };
    }
    if (ast.name === 'Promise' || ast.name === 'Array') {
      if (args.length !== 1) { this.error(ast, `${ast.name}<型> のように型を1つ書いてください`); return PRIM.any; }
      const inner = this.resolve(args[0]);
      return ast.name === 'Promise' ? promiseT(inner) : arrT(inner);
    }
    const info = this.lookup('@' + ast.name);
    if (info && info.decl) this.noteRef(ast, info.decl);
    if (!info) {
      const near = this.similar(ast.name, this.typeNames());
      this.error(ast, `型 ${ast.name} は定義されていません${near}`);
      return PRIM.any;
    }
    const params = info.params || [];
    if (params.length !== args.length) {
      this.error(ast, params.length ? `${ast.name}<${params.join(', ')}> のように型を ${params.length} 個書いてください` : `${ast.name} は型引数を取りません`);
      return PRIM.any;
    }
    if (!params.length) return info.t;
    if (++this.aliasDepth > 30) { this.aliasDepth--; return PRIM.any; }
    const ts = args.map((a) => this.resolve(a));
    this.tenvs.push(new Map(params.map((p, i) => [p, ts[i]])));
    const t = prune(this.resolve(info.ast));
    this.tenvs.pop();
    this.aliasDepth--;
    return ['object', 'union'].includes(t.k) ? { ...t, name: info.name, aliasArgs: ts } : t;
  }
  typeNames() {
    const out = ['number', 'string', 'boolean', 'null', 'void', 'any', 'unknown', 'never', 'Promise'];
    for (const sc of this.scopes) for (const k of sc.keys()) if (k[0] === '@') out.push(k.slice(1));
    return out;
  }

  // ── 代入できるか(型変数はここで決まっていく)──
  bind(v, t) {
    if (prune(t) === v) return true;
    // 明示したジェネリクスの T などは、関数の中では「何かの型」として固定
    if (v.rigid) {
      const u = prune(t);
      return u.k === 'var' && !u.rigid ? this.bind(u, v) : false;
    }
    if (freeVars(t).has(v)) return false;
    v.ref = t;
    this.trail.push(v);
    return true;
  }
  undo(mark) {
    while (this.trail.length > mark) this.trail.pop().ref = null;
  }
  test(a, b) {
    const mark = this.trail.length;
    const ok = this.assign(a, b);
    this.undo(mark);
    return ok;
  }
  assign(src, dst) {
    src = prune(src);
    dst = prune(dst);
    if (src === dst) return true;
    if (src.k === 'any' || dst.k === 'any' || src.k === 'never') return true;
    if (dst.k === 'var') return this.bind(dst, src);
    if (src.k === 'var') {
      if (dst.k === 'union' && dst.ts.some((m) => prune(m) === src)) return true;
      return this.bind(src, dst);
    }
    if (src.name && src.name === dst.name && src.k === dst.k && src.aliasArgs && dst.aliasArgs && src.aliasArgs.length === dst.aliasArgs.length) {
      return src.aliasArgs.every((a, i) => this.assign(a, dst.aliasArgs[i]));
    }
    if (dst.k === 'unknown') return true;
    if (dst.k === 'untrusted' && src.k === 'unknown') return true;   // 外から来た値は untrusted として受け取れる
    if (src.k === 'unknown') return false;
    if (isNullish(src) && isNullish(dst)) return true;
    if (src.k === 'union') return src.ts.every((t) => this.assign(t, dst));
    if (dst.k === 'union') {
      const order = [...dst.ts].sort((a, b) => (prune(a).k === 'var') - (prune(b).k === 'var'));
      for (const m of order) {
        const mark = this.trail.length;
        if (this.assign(src, m)) return true;
        this.undo(mark);
      }
      return false;
    }
    // 検証していない値(untrusted)は、検証済みの型としては使えない。逆は OK
    if (dst.k === 'untrusted') return this.assign(src.k === 'untrusted' ? src.t : src, dst.t);
    if (src.k === 'untrusted') return false;
    if (src.k === 'secret' || dst.k === 'secret') return src.k === dst.k && this.assign(src.t, dst.t);
    // Branded 型: UserId は number として使えるが、number や ProductId を UserId としては使えない
    if (src.k === 'brand' && dst.k === 'brand') return src.b === dst.b && this.assign(src.t, dst.t);
    if (dst.k === 'brand') return false;
    if (src.k === 'brand') return this.assign(src.t, dst);
    if (src.k === 'lit') {
      if (dst.k === 'lit') return dst.base === src.base && dst.value === src.value;
      return dst.k === src.base;
    }
    if (src.k !== dst.k) return false;
    switch (src.k) {
      case 'array':
        if (src.ro && !dst.ro) return false;   // readonly の配列を書き換えられる配列としては渡せない
        return this.assign(src.elem, dst.elem);
      case 'promise': return this.assign(src.t, dst.t);
      case 'unit': return src.u === dst.u;
      case 'object': {
        const seen = this.assuming.get(src) || new Set();
        if (seen.has(dst)) return true;
        seen.add(dst);
        this.assuming.set(src, seen);
        try {
          for (const [n, f] of dst.fields) {
            const sf = src.fields.get(n);
            if (!sf) {
              if (f.opt || hasNull(f.t)) continue;
              return false;
            }
            if (!this.assign(sf.opt ? nullable(sf.t) : sf.t, f.opt ? nullable(f.t) : f.t)) return false;
          }
          return true;
        } finally { seen.delete(dst); }
      }
      case 'fn': {
        const s = src.gen ? instantiate({ vars: src.gen, t: { ...src, gen: null } }) : src;
        const d = dst.gen ? instantiate({ vars: dst.gen, t: { ...dst, gen: null } }) : dst;
        const dstMax = d.rest ? Infinity : d.params.length;
        if (s.min > dstMax) return false;
        for (let i = 0; i < s.params.length; i++) {
          let dp = d.params[i];
          if (!dp && d.rest) dp = prune(d.rest).k === 'array' ? prune(d.rest).elem : PRIM.any;
          if (!dp) break;
          if (!this.assign(dp, s.params[i])) return false;
        }
        if (prune(d.ret).k === 'void') return true;
        return this.assign(s.ret, d.ret);
      }
    }
    return true;
  }

  // 代入できなければ、原因と修正候補つきのエラーを出す
  expect(srcT, dstT, node, what, ctx = {}) {
    const mark = this.trail.length;
    if (this.assign(srcT, dstT)) return true;
    this.undo(mark);
    const d0 = prune(dstT);
    if (node && d0.k === 'secret' && prune(srcT).k !== 'secret' && this.assign(srcT, d0.t)) { node._toSecret = true; return true; }
    const why = this.whyNot(srcT, dstT);
    // オブジェクトのリテラルなら、食い違っているプロパティの値を指す
    if (node && node.type === 'Object') {
      const d = prune(dstT);
      for (const p of node.props) {
        const f = !p.spread && d.k === 'object' && d.fields.get(p.key);
        if (!f) continue;
        if (!this.test(this.infer(p.value, f.t), f.t)) { node = p.value; break; }
      }
    }
    const { hints, fixes } = this.fixHints(srcT, dstT, node, ctx.wrap);
    this.error(node, `${what} には ${typeStr(dstT)} 型が必要ですが、${typeStr(srcT)} 型になっています${why}`, { cause: ctx.cause, hints, fixes });
    return false;
  }
  whyNot(src, dst) {
    src = prune(src);
    dst = prune(dst);
    if (src.k === 'array' && dst.k === 'array' && src.ro && !dst.ro) return '(readonly の配列は、書き換えられる配列としては渡せません)';
    if (src.k !== 'object' || dst.k !== 'object') return '';
    for (const [n, f] of dst.fields) {
      const sf = src.fields.get(n);
      if (!sf && !f.opt && !hasNull(f.t)) return `(プロパティ ${n} がありません)`;
      if (sf && !this.test(sf.t, f.opt ? nullable(f.t) : f.t)) return `(${n} は ${typeStr(f.t)} 型のはずが ${typeStr(sf.t)} 型)`;
    }
    return '';
  }
  // 「こう直せばよい」という候補を作る
  fixHints(src, dst, node, wrap) {
    const code = this.code(node);
    if (!code) return { hints: [], fixes: [] };
    const s = prune(src), d = prune(dst);
    const fixes = [];
    const dflt = (t) => ({ string: '""', number: '0', boolean: 'false', array: '[]' }[kindOf(t)] ?? '代わりの値');
    if (s.k === 'promise' && this.test(s.t, d)) fixes.push(`await ${code}`);
    if (d.k === 'brand' && d.name && s.k !== 'brand' && this.test(s, d.t)) fixes.push(`${d.name}(${code})`);   // Branded 型の値を作る
    else if (s.k === 'secret' && this.test(s.t, d)) fixes.push(`reveal(${code})`);
    else if (s.k === 'untrusted') fixes.push(`validate<${typeStr(d)}>(${code})?`, `if ${code} is ${typeStr(d)} { ... }`);
    else if (kindOf(s) === 'string' && this.test(PRIM.number, d)) fixes.push(`Number(${code})`, `parseFloat(${code})`);
    else if (['number', 'boolean'].includes(kindOf(s)) && this.test(PRIM.string, d)) fixes.push(`String(${code})`, `"{${code}}"`);
    else if (d.k === 'boolean' && kindOf(s) === 'number') fixes.push(`${code} != 0`, `${code} > 0`);
    else if (d.k === 'boolean' && kindOf(s) === 'string') fixes.push(`${code} != ""`);
    else if (d.k === 'boolean' && hasNull(s)) fixes.push(`${code} != null`);
    else if (hasNull(s) && this.test(stripNull(s), d)) fixes.push(`${code} ?? ${dflt(stripNull(s))}`, `${code}!`);
    else if (s.k === 'unknown') fixes.push(`validate<${typeStr(d)}>(${code})`, `if ${code} is ${typeStr(d)} { ... }`);
    else if (d.k === 'array' && prune(d.elem).k !== 'var' && this.test(s, d.elem)) fixes.push(`[${code}]`);
    // 修正候補は「この範囲をこう書き換える」という形でも返す(プレイグラウンドでワンクリックで直せる)
    const edits = fixes.filter((f) => !f.startsWith('if ')).map((f) => ({ s: node.s, e: node.e, text: f }));
    if (wrap && node && wrap.s <= node.s && node.e <= wrap.e && wrap.e - wrap.s < 100 && !this.src.slice(wrap.s, wrap.e).includes('\n')) {
      const hints = fixes.map((f) => (f.startsWith('if ') ? f : this.src.slice(wrap.s, node.s) + f + this.src.slice(node.e, wrap.e)));
      return { hints, fixes: edits.map((x, i) => ({ ...x, label: hints[fixes.indexOf(x.text)] ?? hints[i] })) };
    }
    return { hints: fixes, fixes: edits.map((x) => ({ ...x, label: x.text })) };
  }
  // いくつかの型をまとめる(if や match の分岐、配列の要素)
  join(types) {
    let acc = null;
    for (const t of types) {
      if (!acc) { acc = t; continue; }
      let mark = this.trail.length;
      if (this.assign(t, acc)) continue;
      this.undo(mark);
      mark = this.trail.length;
      if (this.assign(acc, t)) { acc = t; continue; }
      this.undo(mark);
      acc = makeUnion([acc, t]);
    }
    return acc || fresh();
  }

  // ── 型の絞り込み(型ガード)──
  // x / x.a.b の形なら、その「道筋」の文字列
  pathOf(n) {
    if (n.type === 'Ident') return n.name;
    if (n.type === 'Member' && !n.optional) { const b = this.pathOf(n.obj); return b && `${b}.${n.prop}`; }
    if (n.type === 'Paren') return this.pathOf(n.expr);
    return null;
  }
  typeOfPath(n) {
    if (n.type === 'Paren') return this.typeOfPath(n.expr);
    if (n.type === 'Ident') { const i = this.lookup(n.name); return i ? (i.scheme ? PRIM.any : i.t) : PRIM.any; }
    const nar = this.lookup('#' + this.pathOf(n));
    if (nar) return nar.t;
    const ot = prune(stripNull(this.typeOfPath(n.obj)));
    if (ot.k === 'object') { const f = ot.fields.get(n.prop); if (f) return f.opt ? nullable(f.t) : f.t; }
    return PRIM.any;
  }
  litOf(n) {
    if (n.type === 'Str') return litT('string', n.value);
    if (n.type === 'Num') return litT('number', Number(n.value));
    if (n.type === 'Bool') return litT('boolean', n.value === 'true');
    if (n.type === 'Unary' && n.op === '-' && n.arg.type === 'Num') return litT('number', -Number(n.arg.value));
    if (this.pathOf(n)) { const t = prune(this.typeOfPath(n)); if (t.k === 'lit') return t; }
    return null;
  }
  narrowTo(cur, T) {
    const c = prune(cur);
    if (['any', 'unknown', 'var'].includes(c.k)) return T;
    const ms = cases(c).filter((m) => this.test(m, T));
    if (ms.length) return makeUnion(ms);
    if (this.test(T, c)) return T;
    return PRIM.never;
  }
  exclude(cur, T) {
    const c = prune(cur);
    if (['any', 'unknown', 'var'].includes(c.k)) return c;
    return makeUnion(cases(c).filter((m) => !this.test(m, T)));
  }
  // 条件が true(truthy=false なら false)のときに分かる型
  facts(e, truthy) {
    const out = [];
    switch (e.type) {
      case 'Paren': return this.facts(e.expr, truthy);
      case 'Unary': return e.op === '!' ? this.facts(e.arg, !truthy) : out;
      case 'Is': {
        const key = this.pathOf(e.expr);
        if (key && e._rt) {
          const cur = this.typeOfPath(e.expr);
          out.push([key, truthy ? this.narrowTo(cur, e._rt) : this.exclude(cur, e._rt)]);
        }
        return out;
      }
      case 'Binary': {
        if (e.op === '&&') {
          if (!truthy) return out;
          const lf = this.facts(e.left, true);
          return [...lf, ...this.withFacts(lf, () => this.facts(e.right, true))];
        }
        if (e.op === '||') {
          if (truthy) return out;
          const lf = this.facts(e.left, false);
          return [...lf, ...this.withFacts(lf, () => this.facts(e.right, false))];
        }
        if (e.op !== '==' && e.op !== '!=') return out;
        const eq = (e.op === '==') === truthy;
        for (const [a, b] of [[e.left, e.right], [e.right, e.left]]) {
          const key = this.pathOf(a);
          if (!key) continue;
          const cur = this.typeOfPath(a);
          if (b.type === 'Null') { out.push([key, eq ? PRIM.null : stripNull(cur)]); break; }
          const lit = this.litOf(b);
          if (lit && !this.pathOf(b)) {
            out.push([key, eq ? this.narrowTo(cur, lit) : this.exclude(cur, lit)]);
            // 判別:r.kind == "ok" なら r を { kind: "ok", ... } に絞る
            if (a.type === 'Member') {
              const objKey = this.pathOf(a.obj);
              const objT = prune(this.typeOfPath(a.obj));
              if (objKey && objT.k === 'union') {
                const keep = objT.ts.filter((m0) => {
                  const m = prune(m0);
                  const f = m.k === 'object' && m.fields.get(a.prop);
                  if (!f) return !eq;
                  const ft = prune(f.t);
                  return eq ? this.test(lit, ft) : !(ft.k === 'lit' && ft.value === lit.value);
                });
                out.push([objKey, makeUnion(keep)]);
              }
            }
            break;
          }
        }
        return out;
      }
    }
    return out;
  }
  applyFacts(facts) {
    for (const [key, t] of facts) {
      if (key.includes('.')) { this.declare('#' + key, { t }); continue; }
      const orig = this.lookup(key);
      if (!orig) continue;
      this.declare(key, { ...orig, t, declared: orig.declared ?? orig.t, scheme: null });
    }
  }
  withFacts(facts, fn) {
    if (!facts.length) return fn();
    return this.scoped(() => { this.applyFacts(facts); return fn(); });
  }

  // ── 文 ──
  block(stmts, pre = []) {
    this.scoped(() => this.stmts(stmts), pre);
  }
  stmts(list) {
    this.hoist(list);
    let exited = false, warned = false;
    for (const s of list) {
      if (exited && !warned && !DECL_TYPES.includes(s.type)) {
        this.warn(s, '到達しないコードです(この前で return / throw / break / continue しています)');
        warned = true;
      }
      this.stmt(s);
      // if x == null { return } の後では、x は null ではない
      if (s.type === 'If') {
        const ce = exitsBlock(s.cons), ae = s.alt ? exitsBlock(s.alt) : false;
        if (ce && !ae) this.applyFacts(this.facts(s.test, false));
        else if (ae && !ce) this.applyFacts(this.facts(s.test, true));
      }
      // assert(条件) の後では、条件が成り立つ
      if (s.type === 'ExprStmt' && s.expr.type === 'Call' && s.expr.callee.type === 'Ident' && s.expr.callee.name === 'assert'
        && this.lookup('assert')?.kind === 'builtin' && s.expr.args[0]) {
        this.applyFacts(this.facts(s.expr.args[0], true));
      }
      if (exitsStmt(s)) exited = true;
    }
  }
  // 型定義・enum・関数・import を先に登録する(定義より前で使えるように)
  hoist(list) {
    for (const s of list) if (s.type === 'DeclareModule') this.declareModule(s);
    for (const s of list) if (s.type === 'Import') this.importStmt(s);
    for (const s of list) {
      if (s.type === 'TypeAlias') this.def('@' + s.name, { t: PRIM.any, params: s.params, ast: s.t, name: s.name }, { s: s.nameS, e: s.nameE }, 'type', s.doc);
    }
    for (const s of list) if (s.type === 'Enum') this.declareEnum(s);
    for (const s of list) if (s.type === 'Capability') this.capability(s);
    // Node.js の組み込みモジュールを直接読み込むには、その権限が必要
    for (const m of this.nodeImports || []) {
      // 権限の範囲(paths・hosts)を指定していると、組み込みモジュールではその範囲を守れない
      const scoped = m.caps.filter((c) => { const g = this.grants.get(c); return g && g.opts && g.opts.props && g.opts.props.length; });
      if (scoped.length) this.error(m.node, `capability ${scoped.join('・')} で範囲を指定しているので、範囲を守れない "${m.spec}" は直接読み込めません`, { hints: [m.spec.includes('fs') ? 'neo:fs を使う(範囲のチェックが効きます)' : 'neo:http を使う(範囲のチェックが効きます)'] });
      else this.needCaps(m.node, m.caps, `"${m.spec}"`);
    }
    this.nodeImports = [];
    for (const s of list) {
      if (s.type !== 'TypeAlias' || s.params.length) continue;
      const info = this.lookup('@' + s.name);
      if (s.t.k === 'obj' || s.t.k === 'union') {
        const shell = { k: s.t.k === 'obj' ? 'object' : 'union', fields: new Map(), ts: [], name: s.name };
        info.t = shell;
        const t = prune(this.resolve(s.t));
        for (const k of Object.keys(shell)) delete shell[k];
        Object.assign(shell, t, { name: s.name });
      } else {
        const t = prune(this.resolve(s.t));
        info.t = t.k === 'fn' || t.k === 'brand' ? { ...t, name: s.name } : t;
        // type UserId = number & Brand<"UserId"> なら、UserId(42) で値を作れるようにする
        if (t.k === 'brand' && !this.scopes[this.scopes.length - 1].has(s.name)) {
          s._brand = true;
          this.def(s.name, { t: fnT([t.t], info.t, { min: 1, names: ['value'] }), kind: 'fn' }, { s: s.nameS, e: s.nameE }, 'function', s.doc);
        }
      }
      const derives = this.derives(s, info.t);
      if (derives) info.t.derives = derives;
    }
    for (const s of list) {
      if (s.type === 'DeclareVar') this.def(s.name, { t: this.resolve(s.t), kind: s.kind }, { s: s.nameS, e: s.nameE }, 'variable', s.doc);
      if (s.type === 'DeclareFn') {
        const sig = this.fnSig(s.params, s.ret, s.generics, null, { isAsync: s.async, declared: true });
        this.def(s.name, { t: sig.t, kind: 'fn', unsafe: (s.decorators || []).some((x) => x.name === 'unsafe'), caps: this.checkRequires(s.requires), scheme: s.generics.length ? { vars: new Set(sig.tenv.values()), t: sig.t } : null }, { s: s.nameS, e: s.nameE }, 'function', s.doc);
        if (s.s >= 0) this.note('external', s, `外部の関数 ${s.name} の型を declare で決めています(実際の動きと合っているか確かめてください)`, 'info');
      }
    }
    for (const s of list) {
      if (s.type !== 'FnDecl') continue;
      s._start = varCounter;
      s._sig = this.fnSig(s.params, s.ret, s.generics, null, { isAsync: s.async });
      s._sig.requires = this.checkRequires(s.requires);
      s._sig.pure = (s.decorators || []).some((x) => x.name === 'pure');
      s._sig.named = true;
      const scheme = s.generics.length ? { vars: new Set(s._sig.tenv.values()), t: s._sig.t } : null;
      const deco = (n) => (s.decorators || []).find((x) => x.name === n);
      this.def(s.name, {
        t: s._sig.t, kind: 'fn', scheme, deprecated: this.deprecation(s), unsafe: !!deco('unsafe'),
        caps: s._sig.requires, mustUse: !!deco('mustUse'), experimental: !!deco('experimental'), pure: !!deco('pure'),
      }, { s: s.nameS, e: s.nameE }, 'function', s.doc);
    }
  }
  // capability FileRead { paths: ["./data/"] }
  capability(s) {
    if (this.fns.length || this.scopes.length > 3) this.error(s, 'capability はファイルの一番外側に書いてください');
    if (!CAPS.includes(s.name)) { this.error({ s: s.nameS, e: s.nameE }, `capability ${s.name} はありません(${CAPS.join('・')})${this.similar(s.name, CAPS)}`); return; }
    const key = CAP_OPTS[s.name];
    for (const p of s.opts.props) {
      if (p.spread || p.key !== key) { this.error(p.spread || p.value, key ? `capability ${s.name} に書けるのは ${key} です` : `capability ${s.name} には設定を書けません`); continue; }
      this.expect(this.infer(p.value), arrT(PRIM.string), p.value, `capability ${s.name} の ${key}`);
    }
    if (this.deterministic && NONDETERMINISTIC.includes(s.name)) this.error(s, `決定的実行モードでは capability ${s.name} は使えません`);
    this.grants.set(s.name, s);
    this.note('capability-grant', s, `capability ${s.name} を許可しています`, 'info');
  }
  checkRequires(list) {
    if (!list) return null;
    const out = [];
    for (const r of list) {
      if (!CAPS.includes(r.name)) { this.error(r, `権限 ${r.name} はありません(${CAPS.join('・')})${this.similar(r.name, CAPS)}`); continue; }
      out.push(r.name);
    }
    return out;
  }
  checkGranted(list) {
    if (!list || !this.capsOn) return;
    for (const r of list) {
      if (!CAPS.includes(r.name)) continue;
      if (this.deterministic && NONDETERMINISTIC.includes(r.name)) this.error(r, `決定的実行モードでは ${r.name} は使えません`);
      else if (!this.grants.has(r.name)) this.error(r, `${r.name} は capability で許可されていません`, { hints: [`capability ${r.name} { ... } をファイルの先頭に書く`] });
    }
  }

  // @derive(Debug, Clone, Equal)
  derives(s, t) {
    const out = new Set();
    for (const d of s.decorators || []) {
      if (d.name !== 'derive') { this.error(d, `型に付けられる注釈は @derive(...) です`); continue; }
      if (prune(t).k !== 'object') { this.error(d, '@derive はオブジェクトの型にだけ付けられます'); continue; }
      for (const a of d.args) {
        if (!DERIVES[a.value]) this.error(a, `@derive(${a.value}) はありません(使えるのは ${Object.keys(DERIVES).join(', ')} です)`);
        else out.add(a.value);
      }
    }
    return out.size ? out : null;
  }
  deprecation(s) {
    const d = (s.decorators || []).find((x) => x.name === 'deprecated');
    for (const x of s.decorators || []) {
      if (x.name === 'derive') this.error(x, '@derive は type の定義に付けてください');
      else if (!['deprecated', 'deprecatedSince', 'unsafe', 'mustUse', 'pure', 'experimental'].includes(x.name)) {
        this.error(x, `@${x.name} という注釈はありません(使えるのは @deprecated・@deprecatedSince・@unsafe・@mustUse・@pure・@experimental・@derive です)`);
      }
    }
    const since = (s.decorators || []).find((x) => x.name === 'deprecatedSince');
    if (since) return { msg: `${since.arg ?? '?'} から非推奨です` };
    return d ? { msg: d.arg } : null;
  }
  declareEnum(s) {
    const lits = s.members.map((m) => litT(m.value ? m.value.base : 'string', m.value ? m.value.v : m.name));
    const pos = { s: s.nameS, e: s.nameE };
    this.def('@' + s.name, { t: { ...makeUnion(lits), name: s.name } }, pos, 'enum', s.doc);
    this.def(s.name, { t: { k: 'object', fields: new Map(s.members.map((m, i) => [m.name, { t: lits[i], ro: true, decl: m.s >= 0 ? { s: m.s, e: m.e, name: m.name, kind: 'enum member' } : undefined }])), name: `enum ${s.name}` }, kind: 'const' }, pos, 'enum', s.doc);
  }
  declareModule(s) {
    const values = new Map(), types = new Map();
    this.scoped(() => {
      this.hoist(s.body);
      for (const st of s.body) {
        if (st.type === 'DeclareFn' || st.type === 'DeclareVar') values.set(st.name, this.lookup(st.name));
        if (st.type === 'TypeAlias') types.set(st.name, this.lookup('@' + st.name));
      }
    });
    this.modules.set(s.name, { values, types });
  }
  importStmt(s) {
    const specNode = { s: s.specS, e: s.specE };
    const nodeCaps = NODE_MODULE_CAPS[s.spec.replace(/^node:/, '')];
    // capability の宣言を読んだあとで確かめる(import は capability より先に処理されるため)
    if (nodeCaps) (this.nodeImports ||= []).push({ spec: s.spec, node: specNode, caps: nodeCaps });
    const mod = this.modules.get(s.spec) ?? this.opts.resolveModule?.(s.spec) ?? null;
    const anyAll = () => {
      for (const n of s.named) this.declare(n.local, { t: PRIM.any, kind: 'const' });
      if (s.def) this.declare(s.def, { t: PRIM.any, kind: 'const' });
    };
    if (!mod && s.spec.startsWith('neo:')) {
      const near = this.similar(s.spec, [...this.modules.keys()].filter((k) => k.startsWith('neo:')));
      this.error(specNode, `標準ライブラリに "${s.spec}" はありません${near}`);
      return anyAll();
    }
    if (!mod && this.secure) {
      this.error(specNode, `secure モードでは、型のない "${s.spec}" は読み込めません`, { hints: [`declare module "${s.spec}" { ... } で型を書く`] });
      return anyAll();
    }
    if (!mod) {
      this.note('untyped-import', specNode, `"${s.spec}" には型がありません(中身はすべて any になります)`);
      this.warn(specNode, `"${s.spec}" の型情報がないので、読み込んだものは any として扱います`, {
        hints: [`declare module "${s.spec}" { fn 関数名(引数: 型): 型 } で型を書けます`],
      });
      return anyAll();
    }
    if (mod.error) { this.error(specNode, mod.error); return anyAll(); }
    for (const n of s.named) {
      const v = mod.values.get(n.name), ty = mod.types.get(n.name);
      if (!v && !ty) {
        const near = this.similar(n.name, [...mod.values.keys(), ...mod.types.keys()]);
        this.error(n, `"${s.spec}" には ${n.name} がありません${near}`);
        this.declare(n.local, { t: PRIM.any, kind: 'const' });
        continue;
      }
      if (v) { this.declare(n.local, { ...v, kind: v.kind === 'fn' ? 'fn' : 'const' }); this.noteRef(n, v.decl); }
      if (ty) this.declare('@' + n.local, ty);
    }
    if (s.def) {
      const fields = new Map([...mod.values].map(([k, v]) => [k, { t: v.scheme ? { ...prune(v.scheme.t), gen: v.scheme.vars } : v.t, ro: true }]));
      const caps = [...new Set([...mod.values.values()].flatMap((v) => v.caps || []))];
      this.declare(s.def, { t: { k: 'object', fields, name: `"${s.spec}"` }, kind: 'const', caps: caps.length ? caps : undefined });
    }
  }

  // 関数の型(注釈のない引数は型変数にして、本体から推論する)
  fnSig(params, retAst, generics = [], expected = null, { isAsync = false, declared = false } = {}) {
    const tenv = new Map(generics.map((g) => [g, Object.assign(fresh(), { name: g, rigid: !declared })]));
    this.tenvs.push(tenv);
    let exp = expected && prune(expected);
    if (exp && exp.k === 'union') exp = exp.ts.map(prune).find((m) => m.k === 'fn') || null;
    if (exp && exp.k !== 'fn') exp = null;
    if (exp && exp.gen) exp = instantiate({ vars: exp.gen, t: { ...exp, gen: null } });
    const ps = [], names = [];
    let rest = null, min = 0;
    params.forEach((p, i) => {
      let t = p.type ? this.resolve(p.type) : null;
      if (p.rest) {
        rest = t || arrT(declared ? PRIM.any : fresh());
        if (prune(rest).k !== 'array' && prune(rest).k !== 'any') this.error(p, '...引数の型は配列にしてください');
        return;
      }
      if (!t && exp && exp.params[i]) t = exp.params[i];
      t = t || (declared ? PRIM.any : fresh());
      ps.push(p.opt && !declared ? nullable(t) : t);
      names.push(p.name);
      if (!p.def && !p.opt) min = i + 1;
    });
    let inner;
    if (retAst) {
      const r = prune(this.resolve(retAst));
      if (isAsync && r.k !== 'promise') {
        this.error(retAst, `async 関数の戻り値の型は Promise<${typeStr(r)}> のように書いてください`);
        inner = r;
      } else inner = isAsync ? r.t : r;
    } else inner = declared ? PRIM.void : fresh();
    this.tenvs.pop();
    const t = fnT(ps, isAsync ? promiseT(inner) : inner, { min, rest, names });
    return { t, tenv, hasRet: !!retAst, inner, isAsync };
  }
  fnBody(params, sig, body) {
    this.tenvs.push(sig.tenv);
    const f = sig.t;
    const parent = this.fns[this.fns.length - 1];
    const frame = {
      ret: sig.inner, isAsync: sig.isAsync, returns: [], returned: false,
      infer: !sig.hasRet && prune(sig.inner).k === 'var',   // 戻り値の型を書いていない → return から推論
      // 使える権限: requires を書いた関数はその権限だけ。書いていないアロー関数などは外側と同じ
      // 名前のある関数は requires に書いた権限だけ(書いていなければ何も使えない)
      caps: sig.requires ? new Set(sig.requires) : sig.named ? new Set() : parent ? parent.caps : this.topCaps(),
      pure: !!sig.pure || (!sig.requires && !!parent && parent.pure),
      depth: this.fns.length + 1,
      isTest: !!sig.isTest,
    };
    this.scoped(() => {
      params.forEach((p, i) => {
        if (p.def) this.expect(this.infer(p.def, f.params[i]), f.params[i], p.def, `引数 ${p.name} の初期値`);
      });
      this.fns.push(frame);
      if (Array.isArray(body)) this.block(body);
      else this.addReturn(this.infer(body, frame.infer ? null : frame.ret), body, frame);
      this.fns.pop();
    }, params.map((p, i) => {
      const info = { t: p.rest ? f.rest : f.params[i], kind: 'param', fnDepth: this.fns.length + 1 };
      if (p.s >= 0) { info.decl = { s: p.s, e: p.e, name: p.name, kind: 'parameter' }; if (this.collect) this.collect.decls.push({ ...info.decl, info }); }
      return [p.name, info];
    }));
    const r = prune(frame.ret);
    if (frame.infer) {
      if (r.k === 'var') this.bind(r, frame.returns.length ? this.join(frame.returns.map((x) => x.t)) : PRIM.void);
      else for (const x of frame.returns) this.expect(x.t, r, x.node, '戻り値');
    } else if (!frame.returned && !['void', 'any', 'never'].includes(r.k) && !hasNull(r)) {
      this.error(params[0] || null, `戻り値が ${typeStr(r)} 型の関数なのに return がありません`);
    }
    this.tenvs.pop();
  }
  addReturn(t, node, frame, ctx = {}) {
    frame.returned = true;
    if (frame.infer) frame.returns.push({ t, node });
    else this.expect(t, frame.ret, node, ctx.what || '戻り値', { cause: `関数の戻り値は ${typeStr(frame.ret)} 型と書かれています`, ...ctx });
  }

  stmt(s) {
    switch (s.type) {
      case 'TypeAlias': case 'Enum': case 'Import': case 'DeclareFn': case 'DeclareVar': case 'DeclareModule': case 'Capability': break;
      case 'VarDecl': {
        if (typeof s.target !== 'string') { this.destructure(s); break; }
        const deprecated = this.deprecation(s);
        if (s.annot) {
          const t = this.resolve(s.annot);
          this.expect(this.infer(s.init, t), t, s.init, `変数 ${s.target}`, { cause: `変数 ${s.target} は ${typeStr(t)} 型と書かれています`, wrap: s });
          s._info = this.def(s.target, { t, kind: s.kind, deprecated }, { s: s.nameS, e: s.nameE }, s.kind, s.doc);
        } else {
          const start = varCounter;
          const t = this.infer(s.init);
          // let f = x => x のような関数は、関数宣言と同じようにジェネリックにする
          let scheme = null;
          if (s.init.type === 'Arrow' || s.init.type === 'FnExpr') {
            const vars = [...freeVars(t)].filter((v) => v.id > start);
            if (vars.length) scheme = { vars: new Set(vars), t };
          }
          s._info = this.def(s.target, { t, kind: s.kind, scheme, deprecated }, { s: s.nameS, e: s.nameE }, s.kind, s.doc);
        }
        break;
      }
      case 'FnDecl': {
        this.checkGranted(s.requires);
        this.fnBody(s.params, s._sig, s.body);
        const vars = [...freeVars(s._sig.t)].filter((v) => v.id > s._start);
        const info = this.lookup(s.name);
        const letters = ['T', 'U', 'V', 'W'];
        vars.forEach((v, i) => { if (!v.name) v.name = letters[i] ?? `T${i}`; });
        if (vars.length) info.scheme = { vars: new Set([...vars, ...s._sig.tenv.values()]), t: s._sig.t };
        break;
      }
      case 'Return': {
        const frame = this.fns[this.fns.length - 1];
        if (!frame) { this.error(s, 'return は関数の中でしか使えません'); break; }
        if (s.implicit && !frame.infer && prune(frame.ret).k === 'void') {
          if (s.arg) this.infer(s.arg);
          frame.returned = true;
          break;
        }
        const t = s.arg ? this.infer(s.arg, frame.infer ? null : frame.ret) : PRIM.void;
        this.addReturn(t, s.arg || s, frame, { wrap: s.implicit ? null : s });
        break;
      }
      case 'Throw': this.infer(s.arg); break;
      case 'Defer': this.block(s.body); break;
      case 'If':
        this.cond(s.test);
        this.withFacts(this.facts(s.test, true), () => this.block(s.cons));
        if (s.alt) this.withFacts(this.facts(s.test, false), () => this.block(s.alt));
        break;
      case 'While':
        this.cond(s.test);
        this.withFacts(this.facts(s.test, true), () => this.block(s.body));
        break;
      case 'For': {
        const [k, v] = this.iterTypes(s.iter, !!s.name2);
        const mk = (t, pos) => {
          const info = { t, kind: 'const' };
          if (pos && pos.s >= 0) { info.decl = { ...pos, kind: 'const' }; if (this.collect) this.collect.decls.push({ ...info.decl, info }); }
          return info;
        };
        this.block(s.body, s.name2
          ? [[s.name, mk(k, s.pos1 && { ...s.pos1, name: s.name })], [s.name2, mk(v, s.pos2 && { ...s.pos2, name: s.name2 })]]
          : [[s.name, mk(v, s.pos1 && { ...s.pos1, name: s.name })]]);
        break;
      }
      case 'Using': {
        const t = prune(this.infer(s.init));
        const ok = (x) => {
          x = prune(x);
          if (['any', 'never'].includes(x.k)) return true;
          if (x.k === 'union') return x.ts.every((m) => isNullish(m) || ok(m));
          return x.k === 'object' && ['dispose', 'close', 'asyncDispose'].some((k) => x.fields.has(k) && prune(x.fields.get(k).t).k === 'fn');
        };
        if (!ok(t)) this.error(s.init, `using には dispose() か close() を持つ値が必要です(${typeStr(t)} 型です)`);
        this.def(s.name, { t, kind: 'const' }, { s: s.nameS, e: s.nameE }, 'const');
        break;
      }
      case 'Unsafe':
        this.unsafeDepth++;
        this.note('unsafe', s, 'unsafe { } のブロックです', 'info');
        try { this.block(s.body); } finally { this.unsafeDepth--; }
        break;
      case 'Test': {
        if (this.fns.length) { this.error(s, 'test はファイルの一番外側に書いてください'); break; }
        const sig = { t: fnT([], promiseT(PRIM.void)), tenv: new Map(), hasRet: true, inner: PRIM.void, isAsync: true, isTest: true };
        // test "..." deny Network { } — その権限を使うとエラー
        for (const d of s.deny || []) if (!CAPS.includes(d.name)) this.error(d, `権限 ${d.name} はありません(${CAPS.join('・')})`);
        if (s.deny && s.deny.length) sig.requires = [...(this.capsOn ? this.topCaps() : new Set(CAPS))].filter((c) => !s.deny.some((d) => d.name === c));
        this.fnBody([], sig, s.body);
        break;
      }
      case 'ExprStmt': {
        const t = prune(this.infer(s.expr));
        if (t.k === 'never') s._never = true;
        if (s.expr.type === 'Call' && s.expr.callee.type === 'Ident' && this.lookup(s.expr.callee.name)?.mustUse) {
          this.error(s.expr, `${s.expr.callee.name}() の戻り値は使ってください(@mustUse)`, { hints: [`let 結果 = ${this.code(s.expr) || '...'}`] });
        }
        if (this.isResult(t)) {
          const code = this.code(s.expr);
          this.note('result', s.expr, 'Result を使っていません', 'high');
          this[this.strict ? 'error' : 'warn'](s.expr, 'Result を使っていません(エラーが無視されます)', { hints: code ? [`let 結果 = ${code}`, `${code}?`, `match ${code} { Ok(v) => ..., Err(e) => ... }`] : [] });
        }
        if (t.k === 'promise') this.warn(s.expr, 'Promise を待っていません(結果やエラーが失われます)', { hints: [`await ${this.code(s.expr) || '...'}`] });
        break;
      }
    }
  }

  isResult(t) {
    const ms = cases(t).map(prune);
    return ms.length > 1 && ms.every((m) => m.k === 'object' && m.fields.has('ok') && prune(m.fields.get('ok').t).k === 'lit');
  }

  destructure(s) {
    const t = prune(this.infer(s.init));
    const { kind, items } = s.target;
    const declAny = () => items.forEach((it) => this.declare(it.name, { t: PRIM.any, kind: s.kind }));
    if (t.k === 'any') return declAny();
    if (kind === 'array') {
      let elem;
      if (t.k === 'array') elem = t.elem;
      else if (t.k === 'string') elem = PRIM.string;
      else if (t.k === 'var') { elem = fresh(); this.bind(t, arrT(elem)); }
      else { this.error(s.init, `${typeStr(t)} 型は [ ] で分解できません`); return declAny(); }
      for (const it of items) {
        if (it.def) this.expect(this.infer(it.def, elem), elem, it.def, `${it.name} の初期値`);
        this.def(it.name, { t: it.rest ? arrT(elem) : elem, kind: s.kind }, it, s.kind);
      }
      return;
    }
    if (t.k !== 'object') {
      this.error(s.init, `${typeStr(t)} 型は { } で分解できません${t.k === 'unknown' ? '(先に is か validate<T>() で型を確かめてください)' : ''}`);
      return declAny();
    }
    const used = new Set(items.filter((it) => !it.rest).map((it) => it.key));
    for (const it of items) {
      if (it.rest) {
        this.declare(it.name, { t: { k: 'object', fields: new Map([...t.fields].filter(([n]) => !used.has(n)).map(([n, f]) => [n, { ...f, ro: false }])) }, kind: s.kind });
        continue;
      }
      const f = t.fields.get(it.key);
      if (!f && !it.def) {
        this.error(it, `${typeStr(t)} 型にはプロパティ ${it.key} がありません${this.similar(it.key, [...t.fields.keys()])}`);
        this.declare(it.name, { t: PRIM.any, kind: s.kind });
        continue;
      }
      let ft = f ? (f.opt ? nullable(f.t) : f.t) : PRIM.never;
      if (it.def) {
        const base = stripNull(ft);
        const dt = this.infer(it.def, prune(base).k === 'never' ? null : base);
        if (f) this.expect(dt, base, it.def, `${it.name} の初期値`);
        ft = f ? base : dt;
      }
      this.def(it.name, { t: ft, kind: s.kind }, it, s.kind);
    }
  }

  iterTypes(iter, two) {
    const t = prune(this.infer(iter));
    if (t.k === 'array') return [PRIM.number, t.elem];
    if (t.k === 'string') return [PRIM.number, PRIM.string];
    if (t.k === 'any') return [PRIM.any, PRIM.any];
    if (t.k === 'var') { const e = fresh(); this.bind(t, arrT(e)); return [PRIM.number, e]; }
    if (t.k === 'object' && two) return [PRIM.string, this.join([...t.fields.values()].map((f) => f.t))];
    this.error(iter, `${typeStr(t)} 型は for で繰り返せません${t.k === 'object' ? '(for キー, 値 in ... を使ってください)' : ''}`);
    return [PRIM.any, PRIM.any];
  }

  cond(node) {
    this.expect(this.infer(node, PRIM.boolean), PRIM.boolean, node, '条件', { cause: 'if・while・when の条件には true か false しか書けません' });
  }

  // ブロックの最後の式の値の型(if 式・match・when 用)
  blockValue(stmts, expected) {
    return this.scoped(() => {
      const last = stmts[stmts.length - 1];
      if (!last || last.type !== 'ExprStmt') { this.stmts(stmts); return exitsBlock(stmts) ? PRIM.never : PRIM.void; }
      this.stmts(stmts.slice(0, -1));
      return this.infer(last.expr, expected);
    });
  }
  value(body, expected) {
    return Array.isArray(body) ? this.blockValue(body, expected) : this.infer(body, expected);
  }

  wantsLit(expected, base) {
    if (!expected) return false;
    const e = prune(expected);
    return (e.k === 'union' ? e.ts : [e]).some((m) => { m = prune(m); return m.k === 'lit' && m.base === base; });
  }
  expectedField(expected, key) {
    if (!expected) return null;
    const e = prune(expected);
    const objs = (e.k === 'union' ? e.ts : [e]).map(prune).filter((m) => m.k === 'object');
    const fs = objs.map((m) => m.fields.get(key)).filter(Boolean).map((f) => f.t);
    // true | false を boolean にまとめないよう、そのまま並べる(判別子のリテラルを保つため)
    return fs.length ? (fs.length === 1 ? fs[0] : { k: 'union', ts: fs.flatMap((f) => (prune(f).k === 'union' ? prune(f).ts : [f])) }) : null;
  }

  // ── 式の型を求める(expected は「ここに来てほしい型」のヒント)──
  infer(e, expected = null) {
    switch (e.type) {
      case 'Num': return this.wantsLit(expected, 'number') ? litT('number', Number(e.value)) : PRIM.number;
      case 'Str': return this.wantsLit(expected, 'string') ? litT('string', e.value) : PRIM.string;
      case 'Bool': return this.wantsLit(expected, 'boolean') ? litT('boolean', e.value === 'true') : PRIM.boolean;
      case 'Template':
        for (const p of e.parts) {
          if (typeof p === 'string') continue;
          const pt = prune(this.infer(p));
          if (pt.k === 'secret') this.error(p, 'secret の値は文字列に埋め込めません(ログや画面に出てしまうため)');
        }
        this.sqlString(e, e.parts.filter((p) => typeof p === 'string').join(' '));
        return PRIM.string;
      case 'Null': return PRIM.null;
      case 'Ident': {
        const info = this.lookup(e.name);
        if (!info) {
          const near = this.similar(e.name, this.valueNames());
          this.error(e, `${e.name} は定義されていません${near}`);
          return PRIM.any;
        }
        if (info.kind === 'validator') { this.error(e, `${e.name}<型>(値) のように、型を付けて呼び出してください`); return PRIM.any; }
        if (info.deprecated) this.warn(e, `${e.name} は非推奨です${info.deprecated.msg ? `: ${info.deprecated.msg}` : ''}`);
        if (info.experimental) this.warn(e, `${e.name} は実験的な機能です(今後変わるかもしれません)`);
        if (info.caps) this.needCaps(e, info.caps, e.name);
        if (info.kind === 'builtin' && AMBIENT.has(e.name)) {
          if (!this.unsafeDepth) this.error(e, `${e.name} は unsafe { } の中でだけ使えます(権限のチェックを通らずに、ファイル・ネットワーク・環境変数などを使えてしまうため)`, {
            hints: e.name === 'process' ? ['環境変数は env<型>("名前")、引数や終了は neo:process を使う'] : e.name === 'require' ? ['import { ... } from "..." で読み込む'] : ['必要なら unsafe { } で囲み、理由をコメントに書く'],
          });
          this.note('unsafe-call', e, `${e.name} を直接使っています`, 'medium');
        }
        const fr = this.fns[this.fns.length - 1];
        if (fr && fr.pure && info.kind === 'builtin' && ['print', 'dbg', 'console'].includes(e.name)) this.error(e, `@pure の関数では ${e.name} は使えません(画面への出力は副作用のため)`);
        if (fr && fr.pure && info.kind === 'fn' && !info.pure && info.caps) this.error(e, `@pure の関数から、権限を使う関数 ${e.name} は呼べません`);
        const it = info.scheme ? instantiate(info.scheme) : info.t;
        this.noteRef(e, info.decl);
        this.noteType(e, info.scheme ? info.scheme.t : it);
        return it;
      }
      case 'Paren': return this.infer(e.expr, expected);
      case 'Unary':
        if (e.op === '!') { this.expect(this.infer(e.arg), PRIM.boolean, e.arg, '! の対象'); return PRIM.boolean; }
        if (e.arg.type === 'Num' && this.wantsLit(expected, 'number')) return litT('number', -Number(e.arg.value));
        { const at = prune(this.infer(e.arg)); if (at.k === 'unit' && at.u === 'Duration') return at; this.expect(at, PRIM.number, e.arg, '- の対象'); }
        return PRIM.number;
      case 'Binary': return this.binary(e);
      case 'Assign': return this.assignExpr(e);
      case 'Range':
        if (!e.to || !e.from) { this.error(e, '範囲には始まりと終わりの両方が必要です(xs[2..] のような書き方は [ ] の中だけ)'); return arrT(PRIM.number); }
        this.expect(this.infer(e.from), PRIM.number, e.from, '範囲の始まり');
        this.expect(this.infer(e.to), PRIM.number, e.to, '範囲の終わり');
        return arrT(PRIM.number);
      case 'Array': {
        let exp = expected && prune(expected);
        if (exp && exp.k === 'union') exp = exp.ts.map(prune).find((m) => m.k === 'array') || null;
        const elemExp = exp && exp.k === 'array' ? exp.elem : null;
        if (!e.items.length) return arrT(elemExp || fresh());
        const ts = e.items.map((x) => {
          if (x.type !== 'Spread') return this.infer(x, elemExp);
          const st = prune(this.infer(x.arg));
          if (st.k === 'array') return st.elem;
          if (st.k !== 'any') this.error(x.arg, `${typeStr(st)} 型は配列の中で展開できません`);
          return PRIM.any;
        });
        return arrT(this.join(ts));
      }
      case 'Spread': this.infer(e.arg); return PRIM.any;
      case 'Object': {
        const fields = new Map();
        for (const p of e.props) {
          if (p.spread) {
            const st = prune(this.infer(p.spread));
            if (st.k === 'object') for (const [n, f] of st.fields) fields.set(n, { ...f, ro: false });
            else if (st.k === 'any') return PRIM.any;
            else this.error(p.spread, `${typeStr(st)} 型はオブジェクトの中で展開できません`);
          } else {
            const ef = this.expectedField(expected, p.key);
            let ft = this.infer(p.value, ef);
            if (ef && prune(ef).k === 'secret' && prune(ft).k !== 'secret' && this.test(ft, prune(ef).t)) { p.value._toSecret = true; ft = ef; }
            fields.set(p.key, { t: ft, opt: false, ro: false });
          }
        }
        return { k: 'object', fields };
      }
      case 'Call': return this.call(e);
      case 'Member': return this.member(e);
      case 'Index': return this.index(e);
      case 'Slice': {
        const ot = prune(this.infer(e.obj));
        if (e.from) this.expect(this.infer(e.from), PRIM.number, e.from, '切り出しの始まり');
        if (e.to) this.expect(this.infer(e.to), PRIM.number, e.to, '切り出しの終わり');
        if (ot.k === 'array') return arrT(ot.elem);
        if (kindOf(ot) === 'string') return PRIM.string;
        if (ot.k === 'any') return PRIM.any;
        this.error(e.obj, `${typeStr(ot)} 型は [ .. ] で切り出せません`);
        return PRIM.any;
      }
      case 'Arrow':
      case 'FnExpr': {
        const sig = this.fnSig(e.params, e.ret, [], expected, { isAsync: !!e.async });
        this.fnBody(e.params, sig, e.body);
        return sig.t;
      }
      case 'IfExpr': {
        this.cond(e.test);
        return this.join([
          this.withFacts(this.facts(e.test, true), () => this.blockValue(e.cons, expected)),
          this.withFacts(this.facts(e.test, false), () => this.blockValue(e.alt, expected)),
        ]);
      }
      case 'When': {
        const results = [];
        let neg = [];
        for (const arm of e.arms) {
          if (!arm.cond) { results.push(this.withFacts(neg, () => this.value(arm.body, expected))); continue; }
          const { pos, negHere } = this.withFacts(neg, () => {
            this.cond(arm.cond);
            return { pos: this.facts(arm.cond, true), negHere: this.facts(arm.cond, false) };
          });
          results.push(this.withFacts([...neg, ...pos], () => this.value(arm.body, expected)));
          neg = [...neg, ...negHere];
        }
        return this.join(results);
      }
      case 'Match': return this.match(e, expected);
      case 'Is': {
        const xt = this.infer(e.expr);
        const T = this.resolve(e.t);
        e._rt = T;
        if ([...freeVars(T)].some((v) => v.rigid)) this.error(e, 'ジェネリクスの型は実行時に確かめられません');
        else if (prune(this.narrowTo(xt, T)).k === 'never') this.warn(e, `${typeStr(xt)} 型の値が ${typeStr(T)} 型であることはないので、常に false です`);
        return PRIM.boolean;
      }
      case 'As': {
        const xt = this.infer(e.expr);
        const T = this.resolve(e.t);
        const xk = prune(xt).k;
        this.note('as', e, `as ${typeStr(T)} は実行時に確かめません`, xk === 'unknown' || xk === 'untrusted' ? 'high' : 'medium');
        if (this.secure && !this.unsafeDepth) this.error(e, 'secure モードでは as は unsafe { } の中でだけ使えます(実行時に確かめないため)', { hints: [`validate<${typeStr(T)}>(${this.code(e.expr) || '値'})?`] });
        else if ((xk === 'unknown' || xk === 'untrusted' || xk === 'any') && this.strict) this.error(e, '厳格モードでは、外から来た値を as で決めつけられません(validate<型>() か is を使ってください)');
        else if (xk === 'unknown' || xk === 'untrusted') this.warn(e, 'as は実行時に確かめません。外から来たデータには validate<型>() か is を使うと安全です');
        else if (xk !== 'any' && !this.test(xt, T) && !this.test(T, xt)) this.error(e, `${typeStr(xt)} 型を ${typeStr(T)} 型として扱うことはできません`);
        return T;
      }
      case 'Await': {
        const frame = this.fns[this.fns.length - 1];
        if (frame) frame.sawAwait = true;
        if (frame ? !frame.isAsync : this.opts.module) {
          this.error(e, 'await は async 関数の中でしか使えません', { hints: ['関数の前に async を付けてください(例: async fn 名前() { ... })'] });
        }
        const t = prune(this.infer(e.arg));
        if (t.k === 'promise') return t.t;
        if (t.k === 'any') return PRIM.any;
        if (t.k === 'var') { const inner = fresh(); this.bind(t, promiseT(inner)); return inner; }
        this.warn(e.arg, `${typeStr(t)} 型は Promise ではないので await は要りません`);
        return t;
      }
      case 'Try': return this.tryExpr(e);
      case 'With': return this.withExpr(e);
      case 'Frozen': return this.deepReadonly(this.infer(e.expr, expected));
      case 'Track': {
        if (e.expr.type !== 'With') { this.error(e, 'track は track 値 with { ... } の形で使います'); return PRIM.any; }
        const t = this.infer(e.expr);
        return objT([['value', t], ['changes', arrT(this.lookup('@Change').t)]]);
      }
      case 'Limit': {
        const fields = new Map();
        for (const p of e.opts.props) {
          if (p.spread || !['time', 'iterations'].includes(p.key)) { this.error(p.spread || p.value, 'limit に書けるのは time(ミリ秒)と iterations(繰り返しの回数)です'); continue; }
          this.expect(this.infer(p.value), PRIM.number, p.value, `limit の ${p.key}`);
          fields.set(p.key, true);
        }
        if (!fields.size) this.error(e, 'limit { time: ミリ秒, iterations: 回数 } のように上限を書いてください');
        return this.blockValue(e.body, expected);
      }
      case 'Env': this.needCaps(e, ['Env'], 'env()'); return this.envExpr(e);
      case 'Tagged': {
        for (const p of e.parts) if (typeof p !== 'string') this.embed(e.tag, this.infer(p), p);
        if (e.tag === 'html') this.checkHtml(e);
        return this.lookup('@' + (e.tag === 'html' ? 'Html' : 'Sql')).t;
      }
      case 'NonNull': {
        const t = this.infer(e.arg);
        this.note('nonnull', e, '! は null のとき実行時エラーになります', 'info');
        if (!hasNull(t) && !['any', 'unknown', 'var'].includes(prune(t).k)) this.warn(e, `${typeStr(t)} 型は null にならないので ! は要りません`);
        return stripNull(t);
      }
    }
    return PRIM.any;
  }
  valueNames() {
    const out = [];
    for (const sc of this.scopes) for (const k of sc.keys()) if (k[0] !== '@' && k[0] !== '#') out.push(k);
    return out;
  }

  // ── match(パターン・網羅性チェック)──
  match(e, expected) {
    const st = this.infer(e.subject);
    const subjKey = this.pathOf(e.subject);
    let remaining = cases(st);
    const results = [];
    for (const arm of e.arms) {
      const checked = arm.pats.map((p) => this.checkPattern(p, st));
      const binds = checked.flatMap((c) => c.binds);
      if (arm.pats.length > 1 && binds.length) this.error(arm.pats[0], '| で並べたパターンでは、値を変数に取り出せません');
      const narrowed = makeUnion(checked.map((c) => c.t));
      const facts = subjKey ? [[subjKey, narrowed]] : [];
      if (!arm.guard && !remaining.length) this.warn(arm.pats[0], 'この分岐には到達しません(前の分岐ですべてのケースを扱っています)');
      results.push(this.withFacts(facts, () => this.scoped(() => {
        if (arm.guard) this.cond(arm.guard);
        return this.value(arm.body, expected);
      }, binds.map(([n, t, pos]) => {
        const info = { t, kind: 'const' };
        if (pos && pos.s >= 0) { info.decl = { s: pos.s, e: pos.e, name: n, kind: 'const' }; if (this.collect) this.collect.decls.push({ ...info.decl, info }); }
        return [n, info];
      }))));
      if (!arm.guard) remaining = remaining.filter((m) => !arm.pats.some((p) => this.covers(p, m)));
    }
    if (remaining.length) {
      const last = e.arms[e.arms.length - 1];
      const lastEnd = last ? (Array.isArray(last.body) ? (last.body[last.body.length - 1]?.e ?? e.e - 1) : last.body.e) : null;
      const lineStart = last ? this.src.lastIndexOf('\n', last.pats[0].s) + 1 : 0;
      const indent = last ? this.src.slice(lineStart, last.pats[0].s).match(/^\s*/)[0] : '  ';
      const addArm = (text) => (lastEnd != null && this.src.slice(lineStart, last.pats[0].s).trim() === '' ? [{ s: lastEnd, e: lastEnd, text: `\n${indent}${text}`, label: `分岐 ${text} を追加` }] : []);
      const litOnly = remaining.length <= 3 && remaining.every((m) => prune(m).k === 'lit');
      e._fixes = litOnly ? remaining.flatMap((m) => addArm(`${typeStr(m)} => todo()`)) : addArm('_ => todo()');
      this.error({ s: e.s, e: e.subject.e }, `match の分岐が不完全です。不足しているケース: ${remaining.map(describeCase).join(', ')}`, {
        fixes: e._fixes,
        hints: remaining.length <= 3 && remaining.every((m) => prune(m).k === 'lit')
          ? remaining.map((m) => `${typeStr(m)} => ...`)
          : ['_ => ... を最後に追加するか、足りないケースの分岐を書いてください'],
      });
    }
    return this.join(results);
  }
  // パターンがその場合分けを「全部」受け止めるか
  covers(p, m) {
    m = prune(m);
    switch (p.type) {
      case 'Wild': case 'Bind': return true;
      case 'TypedBind': return !!p._rt && this.test(m, p._rt);
      case 'ObjPat':
        if (m.k !== 'object') return false;
        return p.fields.every((f) => {
          const ft = m.fields.get(f.key);
          if (!ft) return false;
          return cases(ft.opt ? nullable(ft.t) : ft.t).every((c) => this.covers(f.pat, c));
        });
      case 'Range': return false;
      default: {
        const pt = p._t && prune(p._t);
        if (!pt) return false;
        if (pt.k === 'lit') return m.k === 'lit' && m.base === pt.base && m.value === pt.value;
        if (pt.k === 'null') return isNullish(m);
        return false;
      }
    }
  }
  // パターンの型を調べ、取り出す変数とその型、絞り込んだ型を返す
  checkPattern(p, t) {
    const anyBinds = (q) => {
      if (q.type === 'Bind' || q.type === 'TypedBind') return [[q.name, PRIM.any]];
      if (q.type === 'ObjPat') return q.fields.flatMap((f) => anyBinds(f.pat));
      return [];
    };
    switch (p.type) {
      case 'Wild': return { binds: [], t };
      case 'Bind': return { binds: [[p.name, t, p]], t };
      case 'TypedBind': {
        const T = this.resolve(p.t);
        p._rt = T;
        const n = this.narrowTo(t, T);
        if (prune(n).k === 'never') this.warn(p, `${typeStr(t)} 型の値が ${typeStr(T)} 型になることはありません`);
        return { binds: [[p.name, n, p]], t: n };
      }
      case 'ObjPat': {
        const tp = prune(t);
        if (tp.k === 'any') return { binds: anyBinds(p), t };
        const members = cases(tp).map(prune).filter((m) => m.k === 'object');
        if (!members.length) {
          this.error(p, `${typeStr(t)} 型はオブジェクトのパターンで調べられません${tp.k === 'unknown' ? '(先に is か validate<T>() で型を確かめてください)' : ''}`);
          return { binds: anyBinds(p), t };
        }
        const fit = members.filter((m) => p.fields.every((f) => {
          const ft = m.fields.get(f.key);
          return ft && this.patMayMatch(f.pat, ft.opt ? nullable(ft.t) : ft.t);
        }));
        if (!fit.length) this.error(p, `このパターンに当てはまる ${typeStr(t)} 型の値はありません`);
        const use = fit.length ? fit : members;
        const binds = [];
        for (const f of p.fields) {
          const fts = use.map((m) => m.fields.get(f.key)).filter(Boolean);
          if (!fts.length) {
            this.error(f.pat, `${typeStr(t)} 型にはプロパティ ${f.key} がありません${this.similar(f.key, [...new Set(use.flatMap((m) => [...m.fields.keys()]))])}`);
            binds.push(...anyBinds(f.pat));
            continue;
          }
          binds.push(...this.checkPattern(f.pat, makeUnion(fts.map((x) => (x.opt ? nullable(x.t) : x.t)))).binds);
        }
        return { binds, t: makeUnion(use) };
      }
      case 'Range':
        this.expect(t, PRIM.number, p, '範囲パターンで調べる値');
        this.infer(p);
        return { binds: [], t };
      default: {
        let pt = this.infer(p, t);
        if (['Str', 'Num', 'Bool', 'Unary'].includes(p.type)) pt = this.litOf(p) ?? pt;   // パターンのリテラルはリテラル型
        p._t = pt;
        this.comparable(t, pt, p);
        const lit = prune(pt);
        return { binds: [], t: lit.k === 'lit' || lit.k === 'null' ? this.narrowTo(t, pt) : t };
      }
    }
  }
  patMayMatch(pat, ft) {
    switch (pat.type) {
      case 'Wild': case 'Bind': case 'Range': return true;
      case 'TypedBind': return true;
      case 'ObjPat': return cases(ft).some((c) => prune(c).k === 'object' || prune(c).k === 'any');
      default: {
        if (pat.type === 'Null') return hasNull(ft) || ['any', 'unknown'].includes(prune(ft).k);
        const lt = this.litOf(pat);
        if (!lt) return true;
        return cases(ft).some((c) => this.test(lt, c));
      }
    }
  }

  comparable(a, b, node, op = '==') {
    if (isNullish(a) || isNullish(b)) return;
    if (prune(a).k === 'secret' || prune(b).k === 'secret') {
      this.error(node, 'secret の値は == で比べられません(比べる時間から中身が推測されるため)', { hints: ['secretEquals(a, b)'] });
      return;
    }
    if (this.test(a, b) || this.test(b, a)) {
      // 型変数はここで決めておく
      if (!this.assign(a, b)) this.assign(b, a);
      return;
    }
    this.error(node, `${typeStr(a)} 型と ${typeStr(b)} 型を比べても、常に ${op === '!=' ? 'true' : 'false'} です`);
  }

  binary(e) {
    const op = e.op;
    if (op === '&&' || op === '||') {
      this.expect(this.infer(e.left), PRIM.boolean, e.left, `${op} の左側`);
      const f = this.facts(e.left, op === '&&');
      this.withFacts(f, () => this.expect(this.infer(e.right), PRIM.boolean, e.right, `${op} の右側`));
      return PRIM.boolean;
    }
    if (op === '??') {
      const l = this.infer(e.left);
      if (!hasNull(l) && !['any', 'unknown', 'var'].includes(prune(l).k)) this.warn(e.left, `${typeStr(l)} 型は null にならないので ?? の右側は使われません`);
      const r = this.infer(e.right, stripNull(l));
      return this.join([stripNull(l), r]);
    }
    let l = this.infer(e.left);
    let r = this.infer(e.right, op === '==' || op === '!=' ? l : null);
    if (op === '==' || op === '!=') { this.comparable(l, r, e, op); return PRIM.boolean; }
    // Branded 型の計算は中身の型で行う(UserId + 1 は number)
    const unbrand = (t) => { t = prune(t); return t.k === 'brand' ? unbrand(t.t) : t; };
    l = unbrand(l); r = unbrand(r);
    const lk = kindOf(l), rk = kindOf(r);
    if (lk === 'unit' || rk === 'unit') return this.unitOp(e, op, prune(l), prune(r));
    if (op === '+') {
      if (lk === 'secret' || rk === 'secret') { this.error(e, 'secret の値は + でつなげられません'); return PRIM.string; }
      if (lk === 'string' || rk === 'string') this.sqlString(e, [e.left, e.right].filter((x) => x.type === 'Str').map((x) => x.value).join(' '));
      if (lk === 'any' || rk === 'any') return lk === 'string' || rk === 'string' ? PRIM.string : PRIM.any;
      if (lk === 'string' || rk === 'string') {
        const other = lk === 'string' ? prune(r) : prune(l);
        if (other.k === 'var') this.bind(other, PRIM.string);
        else if (!['string', 'number', 'boolean'].includes(kindOf(other))) this.error(e, `string 型に ${typeStr(other)} 型を + でつなげることはできません`);
        return PRIM.string;
      }
      this.expect(l, PRIM.number, e.left, '+ の左側');
      this.expect(r, PRIM.number, e.right, '+ の右側');
      return PRIM.number;
    }
    if (['<', '>', '<=', '>='].includes(op)) {
      if (lk === 'string' && rk === 'string') return PRIM.boolean;
      this.expect(l, PRIM.number, e.left, `${op} の左側`);
      this.expect(r, PRIM.number, e.right, `${op} の右側`);
      return PRIM.boolean;
    }
    this.expect(l, PRIM.number, e.left, `${op} の左側`);
    this.expect(r, PRIM.number, e.right, `${op} の右側`);
    return PRIM.number;
  }

  // Duration と Instant の計算(秒とミリ秒、数値と時間を取り違えない)
  unitOp(e, op, L, R) {
    const D = PRIM.Duration, I = PRIM.Instant;
    const is = (t, u) => t.k === 'unit' && t.u === u;
    const num = (t) => kindOf(t) === 'number';
    let r = null;
    if (op === '+') r = is(L, 'Duration') && is(R, 'Duration') ? D : (is(L, 'Instant') && is(R, 'Duration')) || (is(L, 'Duration') && is(R, 'Instant')) ? I : null;
    else if (op === '-') r = is(L, 'Duration') && is(R, 'Duration') ? D : is(L, 'Instant') && is(R, 'Duration') ? I : is(L, 'Instant') && is(R, 'Instant') ? D : null;
    else if (op === '*') r = (is(L, 'Duration') && num(R)) || (num(L) && is(R, 'Duration')) ? D : null;
    else if (op === '/') r = is(L, 'Duration') && num(R) ? D : is(L, 'Duration') && is(R, 'Duration') ? PRIM.number : null;
    else if (['<', '>', '<=', '>='].includes(op)) r = L.k === 'unit' && R.k === 'unit' && L.u === R.u ? PRIM.boolean : null;
    if (r) return r;
    const hint = num(L) || num(R) ? ['数値には 5.seconds や 100.ms のように単位を付けてください'] : [];
    this.error(e, `${typeStr(L)} と ${typeStr(R)} は ${op} で計算できません`, { hints: hint });
    return PRIM.any;
  }

  assignExpr(e) {
    let tt;
    const tgt = e.target;
    let what = '代入先';
    if (tgt.type === 'Ident') {
      what = `変数 ${tgt.name}`;
      const info = this.lookup(tgt.name);
      if (!info) { this.error(tgt, `${tgt.name} は定義されていません`); tt = PRIM.any; }
      else {
        if (info.kind === 'const') this.error(tgt, `${tgt.name} は const なので変更できません`, { hints: [`let ${tgt.name} = ... で宣言すると変更できます`] });
        else if (['fn', 'builtin', 'validator'].includes(info.kind)) this.error(tgt, `${tgt.name} は関数なので変更できません`);
        tt = info.declared ?? info.t;
      }
    } else if (tgt.type === 'Member') {
      what = `.${tgt.prop}`;
      const ot = prune(stripNull(this.infer(tgt.obj)));
      if (ot.k === 'object') {
        const f = ot.fields.get(tgt.prop);
        if (f && f.ro) this.error({ s: tgt.propS, e: tgt.e }, `${tgt.prop} は readonly なので変更できません`, { cause: `${typeStr(ot)} 型の ${tgt.prop} は readonly と書かれています` });
        if (!f) { this.error({ s: tgt.propS, e: tgt.e }, `${typeStr(ot)} 型にはプロパティ ${tgt.prop} がありません${this.similar(tgt.prop, [...ot.fields.keys()])}`); tt = PRIM.any; }
        else tt = f.opt ? nullable(f.t) : f.t;
      } else tt = this.member(tgt);
    } else {
      // xs[i] = v
      const ot = prune(this.infer(tgt.obj));
      this.expect(this.infer(tgt.idx), ot.k === 'object' ? PRIM.string : PRIM.number, tgt.idx, '添字');
      if (ot.k === 'array') {
        if (ot.ro) this.error(tgt, 'readonly な配列の要素は変更できません');
        tt = ot.elem;
      } else tt = PRIM.any;
    }
    const v = this.infer(e.value, tt);
    // 競合: await の後で、関数の外の状態を書き換えていないか / @pure で書き換えていないか
    let root = tgt;
    while (root.type === 'Member' || root.type === 'Index') root = root.obj;
    const rinfo = root.type === 'Ident' ? this.lookup(root.name) : null;
    const fr = this.fns[this.fns.length - 1];
    if (fr && rinfo && (rinfo.fnDepth ?? 0) < fr.depth) {
      if (fr.pure) this.error(tgt, `@pure の関数では、関数の外の ${root.name} を書き換えられません`);
      else if (fr.isAsync && fr.sawAwait) {
        this.warn(tgt, `await の後で、関数の外の ${root.name} を書き換えています(同時に動く処理と競合するかもしれません)`, { hints: ['結果を return して、呼び出し側でまとめて反映する'] });
        this.note('race', tgt, `await の後で外の ${root.name} を書き換えています`);
      }
    } else if (fr && fr.pure && tgt.type !== 'Ident' && rinfo && rinfo.kind === 'param') {
      this.error(tgt, `@pure の関数では、引数 ${root.name} の中身を書き換えられません`);
    }
    if (kindOf(tt) === 'unit' && ['+=', '-='].includes(e.op)) { this.expect(this.unitOp(e, e.op[0], prune(tt), prune(v)), tt, e.value, what); return tt; }
    switch (e.op) {
      case '=': this.expect(v, tt, e.value, what, { wrap: e }); break;
      case '+=':
        if (kindOf(tt) === 'string') break;
        this.expect(tt, PRIM.number, tgt, '+= の左側');
        this.expect(v, PRIM.number, e.value, '+= の右側');
        break;
      case '??=': this.expect(v, stripNull(tt), e.value, what); break;
      default:
        this.expect(tt, PRIM.number, tgt, `${e.op} の左側`);
        this.expect(v, PRIM.number, e.value, `${e.op} の右側`);
    }
    return tt;
  }

  call(e) {
    const t = this.callRaw(e);
    this.noteType(e, t);
    return t;
  }
  callRaw(e) {
    // validate<User>(x) / parse<User>(json)
    const calleeInfo = e.callee.type === 'Ident' ? this.lookup(e.callee.name) : null;
    if (calleeInfo?.kind === 'validator') return this.validatorCall(e);
    if (calleeInfo?.kind === 'parallel') return this.parallelCall(e);
    if (calleeInfo?.kind === 'builtin' && LOCATED.has(e.callee.name)) e._located = calleeInfo.t.params.length;
    if (calleeInfo && (calleeInfo.unsafe || (calleeInfo.kind === 'builtin' && UNSAFE_BUILTINS.has(e.callee.name)))) {
      if (!this.unsafeDepth) this.error(e.callee, `${e.callee.name}() は危険な操作なので、unsafe { } の中でだけ使えます`, { hints: [`unsafe { ${this.code(e) || '...'} }`] });
      this.note(e.callee.name === 'reveal' ? 'reveal' : e.callee.name === 'declassify' ? 'declassify' : 'unsafe-call', e, `${e.callee.name}() を使っています`, e.callee.name === 'declassify' ? 'medium' : 'info');
    }
    if (calleeInfo?.kind === 'builtin' && e.callee.name === 'dbg' && e.args[0]) e._dbg = { node: e.args[0] };
    let ct = prune(this.infer(e.callee));
    let chained = false;
    if (e.callee._chain && hasNull(ct)) { ct = prune(stripNull(ct)); chained = true; }   // a?.f() は a が null なら呼ばない
    const name = e.callee.type === 'Ident' ? `${e.callee.name}()` : e.callee.type === 'Member' ? `.${e.callee.prop}()` : '関数';
    if (ct.k === 'var') {
      const f = fnT(e.args.map(() => fresh()), fresh());
      this.bind(ct, f);
      ct = f;
    }
    if (ct.k === 'any') {
      e.args.forEach((a) => this.infer(a.type === 'Spread' ? a.arg : a));
      return PRIM.any;
    }
    if (ct.k !== 'fn') {
      this.error(e.callee, `${typeStr(ct)} 型は関数ではないので呼び出せません${hasNull(ct) ? '(null かもしれません。?. を使ってください)' : ''}`);
      e.args.forEach((a) => this.infer(a.type === 'Spread' ? a.arg : a));
      return PRIM.any;
    }
    if (ct.gen) ct = instantiate({ vars: ct.gen, t: { ...ct, gen: null } });
    const hasSpread = e.args.some((a) => a.type === 'Spread');
    const n = e.args.length;
    if (!hasSpread && n < ct.min) {
      const missing = ct.names[n] ? `(${ct.names[n]} がありません)` : '';
      this.error(e, `${name} には引数が ${ct.min} 個必要ですが、${n} 個しかありません${missing}`);
    }
    if (!hasSpread && !ct.rest && n > ct.params.length) {
      this.error(e.args[ct.params.length], `${name} の引数は ${ct.params.length} 個までですが、${n} 個あります`);
    }
    e.args.forEach((a, i) => {
      if (a.type === 'Spread') { this.infer(a.arg); return; }
      let pt = ct.params[i];
      if (!pt && ct.rest) pt = prune(ct.rest).k === 'array' ? prune(ct.rest).elem : PRIM.any;
      const at = this.infer(a, pt);
      if (i === 0) this.lastArgType = at;
      if (pt) {
        const pname = ct.names[i] ? ` ${ct.names[i]}` : ` (${i + 1}番目)`;
        const label = e.piped && i === 0 ? `${name} に |> で渡す値` : `${name} の引数${pname}`;
        this.expect(at, pt, a, label, {
          cause: `関数 ${name.replace('()', '')} の引数${pname} は ${typeStr(pt)} 型です`,
          wrap: e.piped ? null : e,
        });
      }
    });
    if (e._dbg) e._dbg.t = this.lastArgType;
    if (e.callee.type === 'Member' && e.callee.typeArgs) {
      const ot = this.pathOf(e.callee.obj) ? prune(stripNull(this.typeOfPath(e.callee.obj))) : PRIM.any;
      if (ot.name === 'HttpClient' && ['get', 'post', 'put', 'patch', 'delete'].includes(e.callee.prop)) {
        const T = this.resolve(e.callee.typeArgs[0]);
        e._http = { schema: e.callee.typeArgs[0], arity: ct.params.length };
        return promiseT(resultT(T, this.lookup('@HttpError').t));
      }
      this.error(e.callee, '型引数 <...> はここでは使えません');
    }
    return chained ? nullable(ct.ret) : ct.ret;
  }
  validatorCall(e) {
    const name = e.callee.name;
    const ta = e.callee.typeArgs;
    e.args.forEach((a) => this.infer(a.type === 'Spread' ? a.arg : a));
    if (!ta || ta.length !== 1) {
      this.error(e.callee, `${name}<型>(値) のように、確かめたい型を1つ書いてください`);
      return PRIM.any;
    }
    const T = this.resolve(ta[0]);
    if ([...freeVars(T)].some((v) => v.rigid)) this.error(ta[0], 'ジェネリクスの型は実行時に確かめられません');
    if (e.args.length !== 1) this.error(e, `${name}() には引数を1つ渡してください`);
    else if (name === 'parse') this.expect(this.infer(e.args[0]), PRIM.string, e.args[0], 'parse<型>() の引数');
    e._validator = name;
    return resultT(T, PRIM.string);
  }

  deepReadonly(t) {
    t = prune(t);
    if (t.k === 'array') return { ...t, elem: this.deepReadonly(t.elem), ro: true, name: undefined };
    if (t.k === 'object') return { ...t, fields: new Map([...t.fields].map(([n, f]) => [n, { ...f, ro: true, t: this.deepReadonly(f.t) }])) };
    return t;
  }
  // SQL を文字列で組み立てていないか
  sqlString(node, text) {
    if (/\b(select\s[\s\S]*\sfrom|insert\s+into|update\s+\S+\s+set|delete\s+from)\b/i.test(text)) {
      this.warn(node, 'SQL を文字列で組み立てています(SQL インジェクションの危険があります)', { hints: ['sql"SELECT ... WHERE id = {id}" を使うと、値は自動でパラメータになります'] });
      this.note('sql-string', node, 'SQL を文字列で組み立てています', 'high');
    }
  }

  // user with { age: 21, profile.city: "東京" }
  withExpr(e) {
    const ot = prune(this.infer(e.obj));
    if (ot.k === 'any') { e.updates.forEach((u) => this.infer(u.value)); return PRIM.any; }
    if (ot.k !== 'object') {
      this.error(e.obj, `${typeStr(ot)} 型には with は使えません(オブジェクトだけです)${hasNull(ot) ? '。null かもしれません' : ''}`);
      e.updates.forEach((u) => this.infer(u.value));
      return ot;
    }
    for (const u of e.updates) {
      let cur = ot, ok = true;
      for (let i = 0; i < u.path.length && ok; i++) {
        const key = u.path[i];
        const c = prune(cur);
        if (c.k === 'any') { cur = PRIM.any; break; }
        if (c.k !== 'object') { this.error(u, `${u.path.slice(0, i).join('.')} は ${typeStr(c)} 型なので、中は変更できません`); ok = false; break; }
        const f = c.fields.get(key);
        if (!f) { this.error(u, `${typeStr(c)} 型にはプロパティ ${key} がありません${this.similar(key, [...c.fields.keys()])}`); ok = false; break; }
        if (i < u.path.length - 1 && (f.opt || hasNull(f.t))) { this.error(u, `${key} は null かもしれないので ${u.path.slice(0, i + 2).join('.')} は変更できません`); ok = false; break; }
        cur = f.opt ? nullable(f.t) : f.t;
      }
      const vt = this.infer(u.value, ok ? cur : null);
      if (ok) this.expect(vt, cur, u.value, u.path.join('.'));
    }
    return ot;
  }
  // env({ PORT: number = 3000 })
  envExpr(e) {
    const fields = new Map();
    for (const f of e.fields) {
      const T = this.resolve(f.t);
      if (!cases(T).every((c) => ['string', 'number', 'boolean', 'null'].includes(kindOf(c)))) {
        this.error(f.t, '環境変数の型には string・number・boolean・リテラル型(と ?)だけが使えます');
      }
      if (f.def) this.expect(this.infer(f.def, T), T, f.def, `環境変数 ${f.name} の初期値`);
      fields.set(f.name, { t: T, ro: true, decl: { s: f.s, e: f.s + f.name.length, name: f.name, kind: 'property' } });
    }
    return { k: 'object', fields };
  }
  // html"..." / sql"..." に埋め込める値か
  embed(tag, t, node) {
    const ok = (x) => {
      x = prune(x);
      if (x.k === 'untrusted') return ok(x.t);   // html はエスケープ、sql はパラメータになるので外からの値も安全
      if (['any', 'never', 'string', 'number', 'boolean', 'null', 'void', 'lit'].includes(x.k)) return true;
      if (x.k === 'union') return x.ts.every(ok);
      if (tag === 'html' && x.k === 'object' && x.fields.size === 1 && x.fields.has('html')) return true;
      if (tag === 'sql' && x.k === 'object' && x.fields.size === 1 && x.fields.has('ident')) return true;
      if (x.k === 'array') return tag === 'html' ? ok(x.elem) : ['string', 'number', 'boolean', 'lit'].includes(prune(x.elem).k);
      return false;
    };
    if (!ok(t)) {
      this.error(node, `${tag} の中に ${typeStr(t)} 型は埋め込めません`, {
        hints: tag === 'html' ? ['文字列・数値か、html"..." で作った値を埋め込んでください'] : ['文字列・数値・boolean だけを埋め込めます'],
      });
    }
  }
  // html"..." のタグの対応を調べる
  // 埋め込む位置ごとの文脈(本文・属性・URL)。危ない場所はエラーにする
  htmlContexts(e) {
    const ctxs = [];
    let before = '';
    for (const p of e.parts) {
      if (typeof p === 'string') { before += p; continue; }
      const text = before.replace(/<!--[\s\S]*?-->/g, '');
      const lastOpen = (name) => Math.max(text.toLowerCase().lastIndexOf('<' + name), -1);
      const inRaw = ['script', 'style'].find((n) => lastOpen(n) > text.toLowerCase().lastIndexOf('</' + n));
      let ctx = 'text';
      if (inRaw) this.error(p, `<${inRaw}> の中には値を埋め込めません(JavaScript・CSS として実行されてしまうため)`);
      else if (text.lastIndexOf('<') > text.lastIndexOf('>')) {
        const tag = text.slice(text.lastIndexOf('<'));
        const m = tag.match(/([\w:-]+)\s*=\s*(["']?)([^"'>]*)$/);
        const quoted = m && m[2] && (tag.slice(tag.lastIndexOf(m[2]) + 1).indexOf(m[2]) < 0);
        if (!m) this.error(p, 'タグの中には、属性の値の位置にだけ値を埋め込めます', { hints: ['<a href="{url}"> のように書いてください'] });
        else if (!m[2]) this.error(p, '属性の値は " " で囲んでください(囲まないと別の属性を差し込まれます)', { hints: [`${m[1]}="{...}"`] });
        else if (/^on/i.test(m[1])) this.error(p, `イベント属性 ${m[1]} には値を埋め込めません(JavaScript として実行されてしまうため)`);
        else if (/^style$/i.test(m[1])) this.error(p, 'style 属性には値を埋め込めません(CSS として解釈されるため)。class を切り替えてください');
        else if (quoted && /^(href|src|action|formaction|xlink:href|poster|cite|data|srcset)$/i.test(m[1]) && m[3] === '') ctx = 'url';
        else ctx = 'attr';
      }
      ctxs.push(ctx);
      before += '\u0001';
    }
    return ctxs;
  }
  checkHtml(e) {
    e._ctx = this.htmlContexts(e);
    const VOID = new Set(['br', 'img', 'input', 'meta', 'link', 'hr', 'area', 'base', 'col', 'embed', 'source', 'track', 'wbr']);
    const text = e.parts.map((p) => (typeof p === 'string' ? p : '\u0001')).join('').replace(/<!--[\s\S]*?-->/g, '');
    const stack = [];
    for (const m of text.matchAll(/<(\/?)([a-zA-Z][\w-]*)[^>]*?(\/?)>/g)) {
      const [, close, name0, self] = m;
      const name = name0.toLowerCase();
      if (VOID.has(name) || self) continue;
      if (!close) { stack.push(name); continue; }
      const top = stack.pop();
      if (top === undefined) { this.error(e, `閉じタグ </${name}> に対応する <${name}> がありません`); return; }
      if (top !== name) { this.error(e, `閉じタグ </${name}> がありますが、先に <${top}> を閉じる必要があります`, { hints: [`</${top}> を追加する`] }); return; }
    }
    if (stack.length) this.error(e, `<${stack[stack.length - 1]}> が閉じられていません`, { hints: [`</${stack[stack.length - 1]}> を追加する`] });
  }
  // parallel({ a: p1, b: p2 }) → Promise<{ a: T1, b: T2 }>
  parallelCall(e) {
    const arg = e.args[0];
    if (e.args.length !== 1 || arg.type !== 'Object') {
      this.error(e, 'parallel({ 名前: Promise, ... }) のように、名前を付けて並べてください');
      e.args.forEach((a) => this.infer(a));
      return promiseT(PRIM.any);
    }
    const ot = prune(this.infer(arg));
    const fields = new Map();
    if (ot.k === 'object') {
      for (const [n, f] of ot.fields) {
        const ft = prune(f.t);
        if (ft.k === 'promise') fields.set(n, { t: ft.t });
        else {
          const p = arg.props.find((x) => x.key === n);
          this.error(p ? p.value : arg, `parallel の ${n} には Promise を渡してください(${typeStr(ft)} 型です)`);
          fields.set(n, { t: ft });
        }
      }
    }
    return promiseT({ k: 'object', fields });
  }

  tryExpr(e) {
    const frame = this.fns[this.fns.length - 1];
    const t = prune(this.infer(e.arg));
    // 関数の外の ? は、Err や null ならプログラムをそこで止める
    // test の中の ? も同じ(Err ならテストが失敗する)
    if (!frame || frame.isTest) { e._top = true; return this.tryTop(e, t); }
    if (t.k === 'any') return PRIM.any;
    const ms = cases(t).map(prune);
    const okField = (m, v) => {
      if (m.k !== 'object') return false;
      const f = m.fields.get('ok');
      return f && prune(f.t).k === 'lit' && prune(f.t).value === v;
    };
    const oks = ms.filter((m) => okField(m, true)), errs = ms.filter((m) => okField(m, false));
    if (oks.length && errs.length && oks.length + errs.length === ms.length) {
      const errT = makeUnion(errs.map((m) => m.fields.get('error')?.t ?? PRIM.any));
      const early = objT([['ok', litT('boolean', false)], ['error', errT]]);
      this.earlyReturn(early, e, frame, `? で返すエラー Err(${typeStr(errT)})`);
      return makeUnion(oks.map((m) => m.fields.get('value')?.t ?? PRIM.void));
    }
    if (hasNull(t)) {
      this.earlyReturn(PRIM.null, e, frame, '? で返す null');
      return stripNull(t);
    }
    this.error(e, `? は Result 型か、null になりうる値にしか使えません(${typeStr(t)} 型です)`);
    return t;
  }
  tryTop(e, t) {
    if (t.k === 'any') return PRIM.any;
    const ms = cases(t).map(prune);
    const isRes = (m) => m.k === 'object' && m.fields.has('ok') && prune(m.fields.get('ok').t).k === 'lit';
    if (ms.length && ms.every(isRes) && ms.some((m) => prune(m.fields.get('ok').t).value === true)) {
      return makeUnion(ms.filter((m) => prune(m.fields.get('ok').t).value === true).map((m) => m.fields.get('value')?.t ?? PRIM.void));
    }
    if (hasNull(t)) return stripNull(t);
    this.error(e, `? は Result 型か、null になりうる値にしか使えません(${typeStr(t)} 型です)`);
    return t;
  }
  earlyReturn(t, node, frame, what) {
    if (frame.infer) { frame.returns.push({ t, node }); return; }
    const r = frame.ret;
    if (this.assign(t, r)) return;
    this.error(node, `${what} は、関数の戻り値の型 ${typeStr(r)} に合いません`, {
      hints: isNullish(t) ? ['関数の戻り値の型を 型? にしてください'] : ['関数の戻り値の型を Result<値の型, エラーの型> にしてください'],
    });
  }

  member(e) {
    const t = this.memberRaw(e);
    this.noteType({ s: e.propS ?? e.s, e: e.e }, t);
    return t;
  }
  // constructor・__proto__ や Object.setPrototypeOf などは、任意のコードの実行やプロトタイプ汚染につながる
  dangerousMember(node, prop, objNode) {
    if (this.unsafeDepth) return;
    const isObject = objNode && objNode.type === 'Ident' && objNode.name === 'Object' && this.lookup('Object')?.kind === 'builtin';
    if (DANGEROUS_PROPS.has(prop)) this.error(node, `.${prop} は unsafe { } の中でだけ使えます(任意のコードの実行やプロトタイプ汚染につながるため)`);
    else if (isObject && DANGEROUS_OBJECT_FNS.has(prop)) this.error(node, `Object.${prop} は unsafe { } の中でだけ使えます(プロトタイプを書き換えられるため)`);
  }
  memberRaw(e) {
    if (e.obj.type === 'Ident' && e.obj.name === 'Math' && e.prop === 'random' && this.lookup('Math')?.kind === 'builtin') this.needCaps(e, ['Random'], 'Math.random()');
    this.dangerousMember(e, e.prop, e.obj);
    if (!e.optional) {
      const p = this.pathOf(e);
      const nar = p && this.lookup('#' + p);
      if (nar) { this.infer(e.obj); return nar.t; }
    }
    let ot = prune(this.infer(e.obj));
    if (e.optional) {
      if (isNullish(ot)) return PRIM.null;
      if (hasNull(ot)) return nullable(this.memberOf(stripNull(ot), e));
      return this.memberOf(ot, e);
    }
    if (e.obj._chain && hasNull(ot)) return nullable(this.memberOf(stripNull(ot), e));
    if (!['any', 'unknown'].includes(ot.k) && hasNull(ot)) {
      const code = this.code(e.obj);
      this.error(e.obj, `${typeStr(ot)} 型は null かもしれないので .${e.prop} は使えません`, {
        hints: code ? [`${code}?.${e.prop}`, `if ${code} != null { ... }`] : [],
        fixes: code ? [{ s: e.obj.s, e: e.e, text: `${code}?.${e.prop}`, label: `${code}?.${e.prop}` }] : [],
      });
      ot = prune(stripNull(ot));
    }
    return this.memberOf(ot, e);
  }
  memberOf(t, e) {
    t = prune(t);
    if (t.k === 'brand') return this.memberOf(t.t, e);
    const p = e.prop;
    const here = { s: e.propS ?? e.s, e: e.e };
    const fromTable = (table, elem, ro) => {
      if (!Object.hasOwn(table, p)) {
        this.error(here, `${typeStr(t)} 型にはプロパティ ${p} がありません${this.similar(p, Object.keys(table))}`);
        return PRIM.any;
      }
      if (ro && MUTATING.has(p)) this.error(here, `readonly な配列には ${p} は使えません(配列を書き換えるため)`, { hints: ['[...配列] で書き換えられるコピーを作れます'] });
      const { generics, ast } = parseSig(table[p]);
      const tenv = new Map(generics.map((g) => [g, Object.assign(fresh(), { name: g })]));
      if (elem) tenv.set('T', elem);
      this.tenvs.push(tenv);
      const r = this.resolve(ast);
      this.tenvs.pop();
      return r;
    };
    switch (t.k) {
      case 'any': return PRIM.any;
      case 'never': return PRIM.never;
      case 'unknown':
        this.error(e.obj, `unknown 型の値のプロパティ ${p} は使えません`, { hints: [`if ${this.code(e.obj) || '値'} is 型 { ... } で確かめる`, `validate<型>(${this.code(e.obj) || '値'})`] });
        return PRIM.any;
      case 'var':
        this.error(e.obj, `型がまだわからない値のプロパティ ${p} は使えません(引数などに型注釈を付けてください)`);
        return PRIM.any;
      case 'object': {
        const f = t.fields.get(p);
        if (!f && t.derives) {
          const d = Object.entries(DERIVES).find(([k, v]) => v.method === p && t.derives.has(k));
          if (d) {
            e._derive = { method: p, name: t.name || 'Object' };
            const { ast } = parseSig(d[1].sig);
            this.tenvs.push(new Map([['SELF', t]]));
            const r = this.resolve(ast);
            this.tenvs.pop();
            return r;
          }
        }
        if (f && f.decl) this.noteRef(here, f.decl);
        if (!f) {
          const near = this.similar(p, [...t.fields.keys(), ...(t.derives ? [...t.derives].map((k) => DERIVES[k].method) : [])]);
          const name = near && near.slice(1, near.indexOf(' のこと'));
          this.error(here, `${typeStr(t)} 型にはプロパティ ${p} がありません${near}`, name ? { fixes: [{ s: here.s, e: here.s + p.length, text: name, label: `${p} → ${name}` }] } : {});
          return PRIM.any;
        }
        return f.opt ? nullable(f.t) : f.t;
      }
      case 'array': return fromTable(ARRAY_MEMBERS, t.elem, t.ro);
      case 'string': return fromTable(STRING_MEMBERS);
      case 'number':
        if (UNITS[p]) { e._unit = UNITS[p]; return PRIM.Duration; }   // 30.seconds
        return fromTable(NUMBER_MEMBERS);
      case 'unit': e._unitMember = p; return fromTable(t.u === 'Duration' ? DURATION_MEMBERS : INSTANT_MEMBERS);
      case 'promise': return fromTable(PROMISE_MEMBERS, t.t);
      case 'lit': return this.memberOf(PRIM[t.base], e);
      case 'secret':
        this.error(e.obj, `secret の値の中身(${p})は直接使えません`, { hints: ['unsafe { let v = reveal(値) ... }'] });
        return PRIM.any;
      case 'untrusted':
        this.error(e.obj, `検証していない値(${typeStr(t)})の ${p} は使えません`, { hints: [`validate<${typeStr(t.t)}>(${this.code(e.obj) || '値'})?`, `if ${this.code(e.obj) || '値'} is ${typeStr(t.t)} { ... }`] });
        return PRIM.any;
      case 'union': {
        const mark = this.errors.length;
        const ts = t.ts.map((x) => this.memberOf(x, e));
        if (this.errors.length > mark) {
          this.errors.length = mark;
          this.error(here, `${typeStr(t)} 型のすべての場合にプロパティ ${p} があるとは限りません`, {
            hints: ['match や if x is 型 で場合分けしてから使ってください'],
          });
          return PRIM.any;
        }
        return makeUnion(ts);
      }
    }
    this.error(here, `${typeStr(t)} 型にはプロパティ ${p} がありません`);
    return PRIM.any;
  }
  similar(name, cands) {
    const dist = (a, b) => {
      const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
      for (let j = 1; j <= b.length; j++) d[0][j] = j;
      for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
      return d[a.length][b.length];
    };
    const best = [...new Set(cands)].filter((c) => c !== name).map((c) => [c, dist(name, c)]).sort((a, b) => a[1] - b[1])[0];
    return best && best[1] <= Math.max(1, Math.floor(name.length / 3)) ? `。${best[0]} のことですか?` : '';
  }

  index(e) {
    let ot = prune(this.infer(e.obj));
    const it = this.infer(e.idx);
    if (e.idx.type === 'Str' && typeof e.idx.value === 'string') this.dangerousMember(e, e.idx.value, e.obj);
    else if (this.secure && !this.unsafeDepth && ['any', 'unknown'].includes(ot.k) && kindOf(prune(it)) !== 'number') {
      this.error(e, 'secure モードでは、any の値に文字列のキーで [ ] を使えるのは unsafe { } の中だけです(constructor などに届いてしまうため)', { hints: ['値を validate<型>() で確かめてから使う'] });
    }
    if (e.obj._chain && hasNull(ot)) ot = prune(stripNull(ot));
    else if (!['any', 'unknown'].includes(ot.k) && hasNull(ot)) {
      this.error(e.obj, `${typeStr(ot)} 型は null かもしれないので [ ] は使えません`);
      ot = prune(stripNull(ot));
    }
    switch (ot.k) {
      case 'any': return PRIM.any;
      // 範囲外なら undefined になるので、結果は 要素の型? になる
      case 'array': this.expect(it, PRIM.number, e.idx, '配列の添字'); return nullable(ot.elem);
      case 'string': case 'lit': this.expect(it, PRIM.number, e.idx, '文字列の添字'); return nullable(PRIM.string);
      case 'var': {
        const elem = fresh();
        this.bind(ot, arrT(elem));
        this.expect(it, PRIM.number, e.idx, '配列の添字');
        return nullable(elem);
      }
      case 'object': {
        if (e.idx.type === 'Str') {
          const f = ot.fields.get(e.idx.value);
          if (!f) { this.error(e.idx, `${typeStr(ot)} 型にはプロパティ ${e.idx.value} がありません`); return PRIM.any; }
          return f.opt ? nullable(f.t) : f.t;
        }
        this.expect(it, PRIM.string, e.idx, 'オブジェクトのキー');
        return PRIM.any;
      }
    }
    this.error(e.obj, `${typeStr(ot)} 型には [ ] は使えません`);
    return PRIM.any;
  }
}

function lineCol(src, off) {
  let line = 1, col = 1;
  for (let i = 0; i < off && i < src.length; i++) {
    if (src[i] === '\n') { line++; col = 1; } else col++;
  }
  return { line, col };
}

// 型チェック。エラーがあれば NeoTypeError を投げる。結果は { warnings, exports }
function typecheck(...a) { return guardStack(() => typecheckInner(...a)); }
function typecheckInner(ast, src = '', opts = {}) {
  const tc = new TypeChecker(src, opts);
  tc.scopes.push(new Map());
  tc.stmts(ast);
  if (!tc.errors.length) checkRevealFlow(ast, tc);   // reveal() した値が unsafe の外へ出ていないか
  if (tc.audited) {
    for (const w of tc.warnings) tc.errors.push({ ...w, msg: `[audited] ${w.msg}` });
    for (const a of tc.audit) if (a.level !== 'info') tc.errors.push({ s: a.s, e: a.e, msg: `[audited] ${a.msg}(audited ではすべて解消する必要があります)` });
    tc.warnings = [];
  }
  const values = new Map(), types = new Map();
  for (const s of ast) {
    if (!s.exported) continue;
    if (s.type === 'FnDecl') values.set(s.name, tc.lookup(s.name));
    if (s.type === 'VarDecl') {
      const names = typeof s.target === 'string' ? [s.target] : s.target.items.map((it) => it.name);
      for (const n of names) values.set(n, tc.lookup(n));
    }
    if (s.type === 'Enum') { values.set(s.name, tc.lookup(s.name)); types.set(s.name, tc.lookup('@' + s.name)); }
    if (s.type === 'TypeAlias') types.set(s.name, tc.lookup('@' + s.name));
    if (s.type === 'TypeAlias' && s._brand) values.set(s.name, tc.lookup(s.name));
  }
  const fix = (list) => list.sort((a, b) => a.s - b.s).map((x) => ({ ...x, ...lineCol(src, x.s) }));
  const warnings = fix(tc.warnings);
  if (tc.errors.length && !opts.collect && !opts.audit) throw new NeoTypeError(fix(tc.errors), warnings);
  // secure 以上では、JavaScript との境界(declare module)を実行時にも確かめる
  Object.defineProperty(ast, '_secure', { value: !!tc.secure, configurable: true });
  return { warnings, exports: { values, types }, errors: fix(tc.errors), info: tc.collect, checker: tc, audit: tc.audit && fix(tc.audit) };
}

// ターミナル用に「どこが間違っているか」を ^^^ で示す
function formatError(src, err, file = '') {
  const { line, col } = lineCol(src, err.s);
  const text = src.split('\n')[line - 1] ?? '';
  const wide = (ch) => (/[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(ch) ? 2 : 1);
  const width = (s) => [...s].reduce((n, ch) => n + wide(ch), 0);
  // とても長い行は、エラーの場所のまわりだけを見せる
  const WIN = 100;
  let from = 0, to = text.length;
  if (text.length > WIN * 2) { from = Math.max(0, col - 1 - WIN / 2); to = Math.min(text.length, from + WIN * 2); }
  const shown = (from > 0 ? '…' : '') + text.slice(from, to) + (to < text.length ? '…' : '');
  const startInLine = col - 1 - from + (from > 0 ? 1 : 0);
  const endInLine = Math.min(shown.length, startInLine + Math.max(1, Math.min(err.e - err.s, WIN)));
  const pad = ' '.repeat(width(shown.slice(0, startInLine)));
  const marks = '^'.repeat(Math.max(1, width(shown.slice(startInLine, endInLine))));
  const g = ' '.repeat(String(line).length);
  let out = `${file ? file + ':' : ''}${line}:${col}\n ${line} | ${shown}\n ${g} | ${pad}${marks}\n ${g}   ${err.msg}`;
  if (err.cause) out += `\n ${g}   原因: ${err.cause}`;
  if (err.hints && err.hints.length) out += `\n ${g}   修正候補:\n` + err.hints.map((h) => ` ${g}     ${h}`).join('\n');
  return out;
}
// ── reveal() で取り出した値の流れを追う(情報フロー追跡)──
// unsafe { } の中で reveal() した値(とそこから作った値)が、unsafe の外へ持ち出されていないかを調べる。
//
// 持ち出しとみなすもの:
//   ・unsafe の外で宣言した変数への代入、unsafe の外のオブジェクト・配列への書き込み(push なども)
//   ・名前のある関数から return すること(戻り値の型が secret<T> なら OK)
//   ・throw、print / dbg / console.* / Error() / assert などへ渡すこと、html"..." への埋め込み
//   ・それらを返すアロー関数を、外へ持ち出すこと
// 持ち出しとみなさないもの:
//   ・ほかの関数に引数として渡すこと(その関数で使うのが目的なので、関数の中は追跡しない)
//   ・== などの比較の結果(true / false)、.length(長さ)、secret<T> 型の変数に入れ直すこと
//   ・declassify(値) で、意図して取り出したと明示したもの(--audit に出る)
const REVEAL_SINKS = new Set(['print', 'dbg', 'assert', 'assertEqual', 'assertThrows', 'Error', 'TypeError', 'RangeError', 'todo']);
const REVEAL_PASS = new Set(['String', 'JSON.stringify', 'encodeURIComponent', 'encodeURI', 'btoa', 'Array.from', 'Object.assign', 'Object.values', 'Object.entries', 'structuredClone', 'id']);
const REVEAL_MUTATING = new Set([...MUTATING, 'splice', 'set', 'add', 'append', 'write', 'concat']);
const REVEAL_CMP = new Set(['==', '!=', '===', '!==', '<', '>', '<=', '>=', 'is', 'in', 'instanceof']);
const REVEAL_STMTS = new Set(['VarDecl', 'ExprStmt', 'Return', 'Throw', 'If', 'While', 'For', 'Unsafe', 'FnDecl', 'Defer', 'Using', 'Test',
  'TypeAlias', 'Enum', 'Import', 'DeclareFn', 'DeclareVar', 'DeclareModule', 'Capability', 'Break', 'Continue']);

function checkRevealFlow(ast, tc) {
  const scopes = [new Map()];
  const fns = [];
  let level = 0;   // いま何重の unsafe { } の中にいるか
  const lookup = (n) => { for (let i = scopes.length - 1; i >= 0; i--) if (scopes[i].has(n)) return scopes[i].get(n); return null; };
  const declare = (n, info) => scopes[scopes.length - 1].set(n, info);
  const scoped = (f) => { scopes.push(new Map()); try { return f(); } finally { scopes.pop(); } };
  const isSecretT = (t) => {
    if (!t) return false;
    const cs = cases(prune(t)).map(prune).filter((c) => c.k !== 'null');
    return cs.length > 0 && cs.every((c) => c.k === 'secret');
  };
  const pathOf = (c) => (!c ? '' : c.type === 'Ident' ? c.name : c.type === 'Member' ? `${pathOf(c.obj)}.${c.prop}` : '');
  const rootOf = (t) => (!t ? null : t.type === 'Ident' ? t : t.type === 'Member' || t.type === 'Index' ? rootOf(t.obj) : null);
  const HINTS = ['secret<T> 型の変数・戻り値に入れ直す', 'unsafe { } の中で使い切る(関数に渡すのは OK)', 'どうしても取り出すなら declassify(値) で明示する(--audit に出ます)'];
  const leak = (node, msg) => tc.error(node, msg, { hints: HINTS });
  const namesOf = (target) => (typeof target === 'string' ? [target] : (target.items || []).map((it) => it.name).filter(Boolean));

  // 書き込み先が unsafe の中で作ったもの(外から見えないもの)か
  const localSink = (target) => {
    const root = rootOf(target);
    const info = root && lookup(root.name);
    if (!info || info.level === 0) return null;
    if (target.type !== 'Ident' && !info.fresh) return null;   // 外のオブジェクトを指しているかもしれない
    return info;
  };

  // 式を調べて、reveal した値を含むかを返す
  function ex(e) {
    if (!e || typeof e !== 'object') return false;
    if (Array.isArray(e)) return e.map(ex).some(Boolean);
    switch (e.type) {
      case 'Ident': { const i = lookup(e.name); return !!(i && i.tainted); }
      case 'Call': {
        const p = pathOf(e.callee);
        const recv = ex(e.callee);
        const ts = e.args.map(ex);
        const any = ts.some(Boolean);
        if (any && (REVEAL_SINKS.has(p) || p.startsWith('console.'))) leak(e, `reveal() で取り出した値を ${p}() に渡しています(そのまま出力されます)`);
        if (any && e.callee.type === 'Member' && REVEAL_MUTATING.has(e.callee.prop)) {
          const info = localSink(e.callee.obj);
          if (info && info.fresh) info.tainted = true;
          else leak(e, `reveal() で取り出した値を、unsafe { } の外にある ${pathOf(e.callee.obj) || (rootOf(e.callee.obj) || {}).name || '値'} に .${e.callee.prop}() で入れています`);
        }
        if (p === 'reveal') return true;
        if (p === 'declassify') return false;
        if (e.callee.type === 'Member' && recv) return true;   // 取り出した文字列の .slice() など
        if (REVEAL_PASS.has(p)) return any;
        return false;
      }
      case 'Member': { const o = ex(e.obj); return e.prop === 'length' ? false : o; }   // 長さは中身ではないので OK
      case 'Index': { const o = ex(e.obj); ex(e.idx); return o; }
      case 'Arrow': case 'FnExpr': return fn(e);
      case 'Binary': { const l = ex(e.left), r = ex(e.right); return REVEAL_CMP.has(e.op) ? false : l || r; }
      case 'Unary': { const a = ex(e.arg); return e.op === '!' ? false : a; }
      case 'Assign': {
        const v = ex(e.value);
        if (e.target.type !== 'Ident') ex(e.target);
        if (v) {
          const info = localSink(e.target);
          const root = rootOf(e.target);
          const outer = root && lookup(root.name);
          if (info) info.tainted = true;
          else if (e.target.type === 'Ident' && outer && outer.secret) { /* secret に入れ直すのは OK */ }
          else if (e.target.type === 'Ident') leak(e.value, `reveal() で取り出した値を、unsafe { } の外の変数 ${e.target.name} に入れています`);
          else leak(e.value, `reveal() で取り出した値を、unsafe { } の外にある ${pathOf(e.target) || (root && root.name) || 'オブジェクト'} に入れています`);
        }
        return v;
      }
      case 'Tagged': {
        e.parts.forEach((p) => { if (typeof p === 'object' && ex(p) && e.tag === 'html') leak(p, 'reveal() で取り出した値を html"..." に埋め込んでいます(画面にそのまま出ます)'); });
        return false;
      }
      case 'Limit': return block(e.body);
      case 'IfExpr': { ex(e.test); const a = block(e.cons), b = block(e.alt); return a || b; }
      default: {
        // そのほかの式: 中の式のどれかが reveal した値を含めば、含むとみなす
        let t = false;
        for (const [k, v] of Object.entries(e)) {
          if (k[0] === '_' || k === 'type' || !v || typeof v !== 'object') continue;
          if (Array.isArray(v) && v.length && v[0] && REVEAL_STMTS.has(v[0].type)) t = block(v) || t;
          else if (Array.isArray(v)) for (const x of v) t = (x && x.type ? ex(x) : x && typeof x === 'object' ? ex({ ...x, type: '_arm' }) : false) || t;
          else if (v.type) t = ex(v) || t;
          else t = ex({ ...v, type: '_part' }) || t;
        }
        return t;
      }
    }
  }
  // ブロック: 最後の式の値が reveal した値を含むか
  function block(stmts) {
    if (!Array.isArray(stmts)) return ex(stmts);
    return scoped(() => {
      let last = false;
      for (const s of stmts) last = st(s);
      return last;
    });
  }
  function fn(node) {
    const named = node.type !== 'Arrow';
    const frame = { named, retSecret: isSecretT(node._sig && node._sig.inner), retTaint: false };
    fns.push(frame);
    scoped(() => {
      for (const p of node.params || []) for (const n of p.name ? [p.name] : namesOf(p.pattern || p)) declare(n, { level, tainted: false });
      if (Array.isArray(node.body)) node.body.forEach(st);
      else if (ex(node.body)) ret(node.body, frame);
    });
    fns.pop();
    return !named && frame.retTaint;
  }
  function ret(node, frame) {
    if (frame.named && !frame.retSecret) leak(node, 'reveal() で取り出した値を関数から返しています(戻り値の型を secret<T> にすると返せます)');
    else frame.retTaint = true;
  }
  // 文を調べる(ExprStmt なら、その式が reveal した値を含むかを返す)
  function st(s) {
    if (!s) return false;
    switch (s.type) {
      case 'VarDecl': case 'Using': {
        const t = ex(s.init);
        const secret = isSecretT(s._info && s._info.t);
        if (t && level === 0 && !secret) leak(s.init, 'reveal() で取り出した値(またはそれを返す関数)を、unsafe { } の外へ持ち出しています');
        const fresh = !!s.init && (s.init.type === 'Object' || s.init.type === 'Array' || t);
        for (const n of namesOf(s.target ?? s.name)) declare(n, { level, tainted: t && level > 0 && !secret, fresh, secret });
        return false;
      }
      case 'ExprStmt': return ex(s.expr);
      case 'Return': {
        const t = s.arg ? ex(s.arg) : false;
        const frame = fns[fns.length - 1];
        if (t && frame) ret(s.arg, frame);
        return false;
      }
      case 'Throw': if (ex(s.arg)) leak(s.arg, 'reveal() で取り出した値を throw しています(エラーメッセージに出ます)'); return false;
      case 'If': ex(s.test); { const a = block(s.cons), b = s.alt ? block(Array.isArray(s.alt) ? s.alt : [s.alt]) : false; return a || b; }
      case 'While': ex(s.test); block(s.body); return false;
      case 'For': {
        const t = ex(s.iter);
        scoped(() => {
          for (const n of [s.name, s.name2].filter(Boolean)) declare(n, { level, tainted: t && level > 0 });
          s.body.forEach(st);
        });
        return false;
      }
      case 'Unsafe': level++; try { block(s.body); } finally { level--; } return false;
      case 'FnDecl': declare(s.name, { level, tainted: false }); fn(s); return false;
      case 'Test': fn({ type: 'FnExpr', params: [], body: s.body }); return false;
      case 'Defer': block(s.body); return false;
      default: return false;
    }
  }
  // 関数宣言は先に名前だけ登録しておく(後ろで宣言した関数を呼べるように)
  for (const s of ast) if (s && s.type === 'FnDecl') declare(s.name, { level: 0, tainted: false });
  ast.forEach(st);
}

// ═════════════════════════ 6. コード生成(JavaScript へ) ═════════════════════════
const IND = '  ';
const OPMAP = { '==': '===', '!=': '!==' };
const PAREN_IN_BINARY = ['Binary', 'Assign', 'Arrow', 'FnExpr', 'Is', 'As'];
const PAREN_AS_CALLEE = ['Binary', 'Unary', 'Assign', 'Arrow', 'FnExpr', 'Object', 'Num', 'Range', 'Await', 'Is', 'As'];
const FN_NODES = new Set(['FnDecl', 'FnExpr', 'Arrow']);

// コード生成中の情報(型定義の表、実行時の型チェック用スキーマ)
let G = null;

// 関数の中に入らずに、指定した種類のノードがあるか
function contains(node, type) {
  if (!node || typeof node !== 'object') return false;
  if (Array.isArray(node)) return node.some((n) => n && typeof n === 'object' && !FN_NODES.has(n.type) && contains(n, type));
  if (node.type === type) return true;
  for (const [k, v] of Object.entries(node)) {
    if (k[0] === '_' || !v || typeof v !== 'object') continue;
    if (Array.isArray(v)) { if (v.some((x) => x && typeof x === 'object' && !FN_NODES.has(x.type) && contains(x, type))) return true; }
    else if (!FN_NODES.has(v.type) && contains(v, type)) return true;
  }
  return false;
}

function wrap(node, list, ind) {
  const code = genExpr(node, ind);
  return list.includes(node.type) ? `(${code})` : code;
}

function genLines(stmts, ind) {
  const out = [];
  for (let k = 0; k < stmts.length; k++) {
    const s = stmts[k];
    // using: 残りの文を try で包み、抜けるときに後始末する
    if (s.type === 'Using') {
      const rest = genLines(stmts.slice(k + 1), ind + IND);
      out.push(`${ind}${mark(s)}const ${s.name} = ${genExpr(s.init, ind)};`);
      out.push(`${ind}try {\n${rest.join('\n')}\n${ind}} finally {\n${ind + IND}${s.async ? 'await __disposeAsync' : '__dispose'}(${s.name});\n${ind}}`);
      break;
    }
    const c = genStmt(s, ind);
    if (c !== '') out.push(ind + mark(s) + (G.cov && COUNTED.has(s.type) ? `__cs(${covId('s', s)}); ` : '') + c);
    if (G.module && s.exported) {
      const names = s.type === 'VarDecl'
        ? (typeof s.target === 'string' ? [s.target] : s.target.items.map((it) => it.name))
        : s.type === 'TypeAlias' ? (s._brand ? [s.name] : []) : [s.name];
      for (const n of names) out.push(`${ind}exports.${n} = ${n};`);
    }
  }
  return out;
}
function genBlock(stmts, ind) {
  const lines = genLines(stmts, ind + IND);
  if (!lines.length) return '{}';
  return '{\n' + lines.join('\n') + '\n' + ind + '}';
}
// 関数の本体。defer と ? があれば try で包む
function genFnBlock(stmts, ind, isAsync = false, fnNode = null) {
  const hasTry = contains(stmts, 'Try'), hasDefer = contains(stmts, 'Defer');
  // limit があるプログラムでは、関数の呼び出しも「繰り返し」として数える(再帰も止められるように)
  const cov = (fnNode && G.cov ? `${ind + IND}__cf(${covId('f', fnNode)});\n` : '') + (fnNode && G.limits ? `${ind + IND}__tick();\n` : '');
  if (!hasTry && !hasDefer) {
    if (!cov) return genBlock(stmts, ind);
    const lines = genLines(stmts, ind + IND);
    return '{\n' + cov + lines.join('\n') + (lines.length ? '\n' : '') + ind + '}';
  }
  const i1 = ind + IND, i2 = i1 + IND;
  let out = '{\n' + cov;
  if (hasDefer) out += `${i1}const __defers = [];\n`;
  out += `${i1}try {\n${genLines(stmts, i2).join('\n')}\n${i1}}`;
  if (hasTry) out += ` catch (__e) {\n${i2}if (__e instanceof __Early) return __e.value;\n${i2}throw __e;\n${i1}}`;
  if (hasDefer) out += ` finally {\n${i2}${isAsync ? 'await __runDefersAsync' : '__runDefers'}(__defers);\n${i1}}`;
  return out + `\n${ind}}`;
}

function genParams(ps, ind) {
  return ps.map((p) => {
    if (p.rest) return `...${p.name}`;
    if (p.def) return `${p.name} = ${genExpr(p.def, ind)}`;
    return p.name;
  }).join(', ');
}

function genTarget(t, ind) {
  if (typeof t === 'string') return t;
  const items = t.items.map((it) => {
    if (it.rest) return `...${it.name}`;
    const key = t.kind === 'object' && it.key !== it.name ? `${propKey(it.key)}: ` : '';
    return key + it.name + (it.def ? ` = ${genExpr(it.def, ind)}` : '');
  }).join(', ');
  return t.kind === 'array' ? `[${items}]` : `{ ${items} }`;
}
const propKey = (k) => (/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(k) ? k : JSON.stringify(k));
const propAccess = (path, k) => (/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(k) ? `${path}.${k}` : `${path}[${JSON.stringify(k)}]`);

function genStmt(s, ind) {
  switch (s.type) {
    case 'TypeAlias': return s._brand ? `const ${s.name} = (value) => value;` : '';   // Branded 型の値を作る関数(実行時は何もしない)
    case 'DeclareFn': case 'DeclareVar': case 'DeclareModule': case 'Capability': return '';
    case 'Test': {
      if (!G.tests) return '';
      const cov = G.cov;
      G.cov = null;   // テストの中身はカバレッジに数えない
      const deny = s.deny && s.deny.length ? `, deny: ${JSON.stringify(s.deny.map((d) => d.name))}` : '';
      try { return `__tests.push({ name: ${JSON.stringify(s.name)}${deny}, fn: async () => ${genFnBlock(s.body, ind, true)} });`; } finally { G.cov = cov; }
    }
    case 'VarDecl': return `${s.kind} ${genTarget(s.target, ind)} = ${genExpr(s.init, ind)};`;
    case 'FnDecl': return `${s.async ? 'async ' : ''}function ${s.name}(${genParams(s.params, ind)}) ${genFnBlock(s.body, ind, s.async, s)}`;
    case 'Return': return s.arg ? `return ${genExpr(s.arg, ind)};` : 'return;';
    case 'Throw': return `throw ${genExpr(s.arg, ind)};`;
    case 'Defer': return `__defers.push(${contains(s.body, 'Await') ? 'async ' : ''}() => ${genBlock(s.body, ind)});`;
    case 'Enum': {
      const ms = s.members.map((m) => `${propKey(m.name)}: ${JSON.stringify(m.value ? m.value.v : m.name)}`);
      return `const ${s.name} = Object.freeze({ ${ms.join(', ')} });`;
    }
    case 'Import': {
      const req = s.spec.startsWith('neo:') ? `__neo(${JSON.stringify(s.spec)})` : `require(${JSON.stringify(s.spec)})`;
      const decl = G.boundary && !s.spec.startsWith('neo:') && G.declModules.get(s.spec);
      if (decl && s.named.length) {
        // secure: declare した型どおりの値が返ってくるかを、呼ぶたびに確かめる
        const tmp = `__mod${G.modCount = (G.modCount || 0) + 1}`;
        const lines = [`const ${tmp} = ${req};`];
        for (const n of s.named) {
          const item = decl.body.find((d) => d.name === n.name);
          lines.push(`${ind}const ${n.local} = ${item ? boundaryOf(item, `${tmp}.${n.name}`, `"${s.spec}" の ${n.name}`) : `${tmp}.${n.name}`};`);
        }
        if (s.def) lines.push(`${ind}const ${s.def} = ${tmp};`);
        return lines.join('\n');
      }
      if (s.def) return `const ${s.def} = ${req};`;
      const names = s.named.map((n) => (n.name === n.local ? n.name : `${n.name}: ${n.local}`));
      return `const { ${names.join(', ')} } = ${req};`;
    }
    case 'If': {
      if (G.cov) {
        const id = covId('b', s);
        const br = (stmts, n) => genBlock([{ type: 'Raw', code: `__cb(${id}, ${n});` }, ...stmts], ind);
        return `if (${genExpr(s.test, ind)}) ${br(s.cons, 0)} else ${br(s.alt || [], 1)}`;
      }
      let out = `if (${genExpr(s.test, ind)}) ${genBlock(s.cons, ind)}`;
      if (s.alt) {
        out += ' else ' + (s.alt.length === 1 && s.alt[0].type === 'If'
          ? genStmt(s.alt[0], ind)
          : genBlock(s.alt, ind));
      }
      return out;
    }
    case 'Raw': return s.code;
    case 'While': return `while (${genExpr(s.test, ind)}) ${genBlock(tick(s.body), ind)}`;
    case 'For':
      if (s.name2) return `for (const [${s.name}, ${s.name2}] of __entries(${genExpr(s.iter, ind)})) ${genBlock(tick(s.body), ind)}`;
      return `for (const ${s.name} of ${genExpr(s.iter, ind)}) ${genBlock(tick(s.body), ind)}`;
    case 'Unsafe': return genBlock(s.body, ind);
    case 'Break': return 'break;';
    case 'Continue': return 'continue;';
    case 'ExprStmt': {
      const c = genExpr(s.expr, ind);
      return /^(\{|function\b|async function\b)/.test(c) ? `(${c});` : `${c};`;
    }
  }
  throw new Error(`未対応の文: ${s.type}`);
}

function escapeTemplate(s) {
  return s.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${')
    .replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t');
}

const isSingleExpr = (stmts) => stmts.length === 1 && stmts[0].type === 'ExprStmt';
const asBlock = (body) => (Array.isArray(body) ? implicitReturn([...body]) : [{ type: 'Return', arg: body }]);
// if 式・match・when を即時関数にする(中に await があれば async にして待つ)
function iife(lines, ind, parts, param = '', arg = '') {
  const isAsync = contains(parts, 'Await');
  const fn = `(${isAsync ? 'async ' : ''}(${param}) => {\n${lines.join('\n')}\n${ind}})(${arg})`;
  return isAsync ? `(await ${fn})` : fn;
}

function genExpr(e, ind) {
  const c = genExprInner(e, ind);
  return e._toSecret ? `__secret(${c})` : c;
}
function genExprInner(e, ind) {
  switch (e.type) {
    case 'Num': return e.value;
    case 'Str': return JSON.stringify(e.value);
    case 'Template':
      return '`' + e.parts.map((p) => (typeof p === 'string' ? escapeTemplate(p) : '${' + genExpr(p, ind) + '}')).join('') + '`';
    case 'Bool': return e.value;
    case 'Null': return 'null';
    case 'Ident': return e.name;
    case 'Paren': return `(${genExpr(e.expr, ind)})`;
    case 'Unary': {
      const a = wrap(e.arg, PAREN_IN_BINARY, ind);
      return e.op + (a.startsWith(e.op) ? ' ' : '') + a;
    }
    case 'Binary': {
      // null との比較は undefined も含めて調べる(x == null)
      const loose = e.left.type === 'Null' || e.right.type === 'Null';
      const op = loose ? e.op : OPMAP[e.op] || e.op;
      const list = e.op === '??' || e.op === '**' ? [...PAREN_IN_BINARY, 'Unary', 'Await'] : PAREN_IN_BINARY;
      return `${wrap(e.left, list, ind)} ${op} ${wrap(e.right, list, ind)}`;
    }
    case 'Assign': return `${genExpr(e.target, ind)} ${e.op} ${genExpr(e.value, ind)}`;
    case 'Range': return `__range(${genExpr(e.from, ind)}, ${genExpr(e.to, ind)}${e.inclusive ? ', true' : ''})`;
    case 'Spread': return `...${genExpr(e.arg, ind)}`;
    case 'Call': {
      // http.get<User>(url) → 実行時の検証つき
      if (e._http) {
        const args = e.args.map((a) => genExpr(a, ind));
        while (args.length < e._http.arity) args.push('undefined');
        return `${wrap(e.callee, PAREN_AS_CALLEE, ind)}(${args.join(', ')}, ${schemaOf(e._http.schema)})`;
      }
      // Duration・Instant のメソッド
      if (e.callee.type === 'Member' && e.callee._unitMember) return `__unit.${e.callee._unitMember}(${genExpr(e.callee.obj, ind)})`;
      // @derive で作ったメソッド
      if (e.callee.type === 'Member' && e.callee._derive) {
        const obj = genExpr(e.callee.obj, ind);
        const d = e.callee._derive;
        if (d.method === 'debug') return `__debug(${obj}, ${JSON.stringify(d.name)})`;
        if (d.method === 'clone') return `__clone(${obj})`;
        return `__equals(${obj}, ${e.args.map((a) => genExpr(a, ind)).join(', ')})`;
      }
      // dbg(x) → 値・型・場所を表示
      if (e._dbg && e._dbg.t) {
        const text = G.src ? G.src.slice(e._dbg.node.s, e._dbg.node.e).replace(/\s+/g, ' ') : '';
        return `dbg(${genExpr(e.args[0], ind)}, ${JSON.stringify(typeStr(e._dbg.t))}, ${JSON.stringify(loc(e))}, ${JSON.stringify(text.length > 60 ? text.slice(0, 57) + '...' : text)})`;
      }
      // assert などには、失敗したときの場所を渡す
      if (e._located) {
        const args = e.args.map((a) => genExpr(a, ind));
        while (args.length < e._located) args.push('undefined');
        return `${e.callee.name}(${args.join(', ')}, ${JSON.stringify(loc(e))})`;
      }
      if (e._validator || (e.callee.type === 'Ident' && e.callee.typeArgs && VALIDATORS.has(e.callee.name))) {
        const fn = (e._validator || e.callee.name) === 'parse' ? '__parseJson' : '__validate';
        return `${fn}(${schemaOf(e.callee.typeArgs[0])}, ${e.args.map((a) => genExpr(a, ind)).join(', ')})`;
      }
      return `${wrap(e.callee, PAREN_AS_CALLEE, ind)}(${e.args.map((a) => genExpr(a, ind)).join(', ')})`;
    }
    case 'Member':
      if (e._unit) return `(${wrap(e.obj, PAREN_IN_BINARY, ind)} * ${e._unit})`;
      return `${wrap(e.obj, PAREN_AS_CALLEE, ind)}${e.optional ? '?.' : '.'}${e.prop}`;
    case 'Index': {
      const obj = wrap(e.obj, PAREN_AS_CALLEE, ind);
      // xs[-1] は後ろから数える
      if (e.idx.type === 'Unary' && e.idx.op === '-' && e.idx.arg.type === 'Num') return `${obj}${e._chain && e.obj._chain ? '?.' : '.'}at(${genExpr(e.idx, ind)})`;
      return `${obj}[${genExpr(e.idx, ind)}]`;
    }
    case 'Slice': {
      const obj = wrap(e.obj, PAREN_AS_CALLEE, ind);
      const from = e.from ? genExpr(e.from, ind) : '0';
      const to = e.to ? (e.inclusive ? `${wrap(e.to, PAREN_IN_BINARY, ind)} + 1` : genExpr(e.to, ind)) : null;
      return `${obj}.slice(${from}${to ? ', ' + to : ''})`;
    }
    case 'Array': return `[${e.items.map((a) => genExpr(a, ind)).join(', ')}]`;
    case 'Object': {
      if (!e.props.length) return '{}';
      const ps = e.props.map((p) => {
        if (p.spread) return `...${genExpr(p.spread, ind)}`;
        if (p.value.type === 'Ident' && p.value.name === p.key) return propKey(p.key);
        return `${propKey(p.key)}: ${genExpr(p.value, ind)}`;
      });
      return `{ ${ps.join(', ')} }`;
    }
    case 'Arrow': {
      const ps = `${e.async ? 'async ' : ''}(${genParams(e.params, ind)})`;
      if (Array.isArray(e.body)) return `${ps} => ${genFnBlock(e.body, ind, e.async, e)}`;
      if (contains(e.body, 'Try') || G.cov || G.limits) return `${ps} => ${genFnBlock([{ type: 'Return', arg: e.body, s: e.body.s, e: e.body.e }], ind, e.async, e)}`;
      const b = genExpr(e.body, ind);
      return `${ps} => ${e.body.type === 'Object' ? `(${b})` : b}`;
    }
    case 'FnExpr': return `${e.async ? 'async ' : ''}function (${genParams(e.params, ind)}) ${genFnBlock(e.body, ind, e.async, e)}`;
    case 'IfExpr': {
      if (isSingleExpr(e.cons) && isSingleExpr(e.alt)) {
        return `(${genExpr(e.test, ind)} ? ${genExpr(e.cons[0].expr, ind)} : ${genExpr(e.alt[0].expr, ind)})`;
      }
      const stmt = { type: 'If', test: e.test, cons: implicitReturn([...e.cons]), alt: implicitReturn([...e.alt]) };
      return iife([ind + IND + genStmt(stmt, ind + IND)], ind, [e.test, e.cons, e.alt]);
    }
    case 'When': {
      if (e.arms.every((a) => !Array.isArray(a.body))) {
        let out = genExpr(e.arms[e.arms.length - 1].body, ind);
        for (let i = e.arms.length - 2; i >= 0; i--) out = `${genExpr(e.arms[i].cond, ind)} ? ${genExpr(e.arms[i].body, ind)} : ${out}`;
        return `(${out})`;
      }
      const inner = ind + IND;
      const lines = e.arms.map((a) => (a.cond ? `${inner}if (${genExpr(a.cond, inner)}) ` : inner) + genBlock(asBlock(a.body), inner));
      return iife(lines, ind, e.arms);
    }
    case 'Match': return genMatch(e, ind);
    case 'With': return genWith(e, ind);
    case 'Frozen': return `__freeze(${genExpr(e.expr, ind)})`;
    case 'Track': {
      const inner = genWith({ ...e.expr, obj: { type: 'Ident', name: '__t' } }, ind);
      return `((__t) => { const __n = ${inner}; return { value: __n, changes: diff(__t, __n) }; })(${genExpr(e.expr.obj, ind)})`;
    }
    case 'Limit': {
      const opts = genExpr(e.opts, ind);
      const isAsync = contains(e.body, 'Await');
      const body = genBlock(asBlock(e.body), ind);
      return isAsync ? `(await __limitAsync(${opts}, async () => ${body}))` : `__limit(${opts}, () => ${body})`;
    }
    case 'Env': {
      const fs = e.fields.map((f) => `${propKey(f.name)}: [${schemaOf(f.t)}, ${f.def ? genExpr(f.def, ind) : 'undefined'}, ${!!f.def}]`);
      return `__env({ ${fs.join(', ')} })`;
    }
    case 'Tagged': {
      const strs = [], vals = [];
      let cur = '';
      for (const p of e.parts) {
        if (typeof p === 'string') cur += p;
        else { strs.push(cur); cur = ''; vals.push(genExpr(p, ind)); }
      }
      strs.push(cur);
      const ctx = e.tag === 'html' ? `, ${JSON.stringify(e._ctx || [])}` : '';
      return `__${e.tag}([${strs.map((x) => JSON.stringify(x)).join(', ')}], [${vals.join(', ')}]${ctx})`;
    }
    case 'Is': return `__is(${schemaOf(e.t)}, ${genExpr(e.expr, ind)})`;
    case 'As': return genExpr(e.expr, ind);
    case 'Await': return `await ${wrap(e.arg, [...PAREN_IN_BINARY, 'Unary'], ind)}`;
    case 'Try': return e._top ? `__tryTop(${genExpr(e.arg, ind)}, ${JSON.stringify(loc(e))})` : `__try(${genExpr(e.arg, ind)})`;
    case 'NonNull': return `__nn(${genExpr(e.arg, ind)})`;
  }
  throw new Error(`未対応の式: ${e.type}`);
}

// limit { } があるプログラムでは、ループのたびに回数と時間を確かめる
const tick = (body) => (G.limits ? [{ type: 'Raw', code: '__tick();' }, ...body] : body);

// カバレッジ: 文(s)・分岐(b)・関数(f)の番号を登録する
const COUNTED = new Set(['VarDecl', 'Return', 'Throw', 'ExprStmt', 'If', 'While', 'For', 'Break', 'Continue', 'Defer']);
function covId(kind, node) {
  const c = G.cov;
  const list = c[kind];
  list.push({ file: G.file, line: G.src && node.s >= 0 ? lineCol(G.src, node.s).line : 0, arms: node.type === 'Match' ? node.arms.length : 2 });
  return `${JSON.stringify(c.key)}, ${list.length - 1}`;
}
// 実行時エラーを .njs の行で示すための印(実行の前に取り除いて、行の対応表にする)
const mark = (s) => (G.marks && G.src && s.s >= 0 ? `/*@NJS${G.fileIndex}:${lineCol(G.src, s.s).line}*/` : '');

const loc = (node) => {
  if (!G.src || node.s == null || node.s < 0) return G.file || '';
  return `${G.file || 'main.njs'}:${lineCol(G.src, node.s).line}`;
};

// user with { a: 1, b.c: 2 } → { ...user, a: 1, b: { ...user.b, c: 2 } }
function genWith(e, ind) {
  const tree = new Map();
  for (const u of e.updates) {
    let node = tree;
    u.path.forEach((k, i) => {
      if (i === u.path.length - 1) node.set(k, { value: u.value });
      else {
        if (!node.get(k) || !node.get(k).children) node.set(k, { children: new Map() });
        node = node.get(k).children;
      }
    });
  }
  const build = (base, t) => `{ ...${base}, ${[...t].map(([k, v]) => `${propKey(k)}: ${v.value ? genExpr(v.value, ind) : build(propAccess(base, k), v.children)}`).join(', ')} }`;
  if (e.obj.type === 'Ident') return `(${build(e.obj.name, tree)})`;
  return `((__o) => (${build('__o', tree)}))(${genExpr(e.obj, ind)})`;
}

// パターン → 条件の式と、取り出す変数
function genPattern(p, path, ind) {
  switch (p.type) {
    case 'Wild': return { conds: [], binds: [] };
    case 'Bind': return { conds: [], binds: [[p.name, path]] };
    case 'TypedBind': return { conds: [`__is(${schemaOf(p.t)}, ${path})`], binds: [[p.name, path]] };
    case 'ObjPat': {
      const conds = [`${path} != null`, `typeof ${path} === "object"`], binds = [];
      for (const f of p.fields) {
        const sub = genPattern(f.pat, propAccess(path, f.key), ind);
        conds.push(...sub.conds);
        binds.push(...sub.binds);
      }
      return { conds, binds };
    }
    case 'Range':
      return { conds: [`${path} >= ${genExpr(p.from, ind)}`, `${path} ${p.inclusive ? '<=' : '<'} ${genExpr(p.to, ind)}`], binds: [] };
    case 'Null': return { conds: [`${path} == null`], binds: [] };
    default: return { conds: [`${path} === ${wrap(p, PAREN_IN_BINARY, ind)}`], binds: [] };
  }
}
function genMatch(e, ind) {
  const inner = ind + IND, i2 = inner + IND;
  const lines = [];
  let exhaustive = false;
  for (const arm of e.arms) {
    const pats = arm.pats.map((p) => genPattern(p, '__v', inner));
    const binds = pats.flatMap((x) => x.binds);
    const always = pats.some((x) => !x.conds.length);
    const cond = always ? '' : pats.map((x) => (pats.length > 1 && x.conds.length > 1 ? `(${x.conds.join(' && ')})` : x.conds.join(' && '))).join(' || ');
    const body = asBlock(arm.body);
    const bodyLines = [
      ...(G.cov ? [`${i2}__cb(${covId('b', e)}, ${e.arms.indexOf(arm)});`] : []),
      ...binds.map(([n, path]) => `${i2}const ${n} = ${path};`),
      ...(arm.guard
        ? [`${i2}if (${genExpr(arm.guard, i2)}) ${genBlock([...body, { type: 'Return' }], i2)}`]
        : [...genLines(body, i2), ...(body[body.length - 1]?.type === 'Return' ? [] : [`${i2}return;`])]),
    ];
    lines.push(`${inner}${cond ? `if (${cond}) ` : ''}{\n${bodyLines.join('\n')}\n${inner}}`);
    if (!cond && !arm.guard) { exhaustive = true; break; }
  }
  if (!exhaustive) lines.push(`${inner}throw new Error("match: どのパターンにも一致しません: " + JSON.stringify(__v));`);
  return iife(lines, ind, e.arms, '__v', genExpr(e.subject, ind));
}

// ── 実行時の型チェック用スキーマ(is / validate / parse / match の 名前: 型)──
function collectAliases(ast, out = new Map()) {
  for (const s of ast) {
    if (!s || typeof s !== 'object') continue;
    if (s.type === 'TypeAlias' && !out.has(s.name)) out.set(s.name, { params: s.params, ast: s.t });
    if (s.type === 'Enum' && !out.has(s.name)) {
      out.set(s.name, { params: [], ast: { k: 'union', ts: s.members.map((m) => ({ k: 'lit', value: m.value ? m.value.v : m.name })) } });
    }
    for (const v of Object.values(s)) {
      if (Array.isArray(v)) collectAliases(v.filter((x) => x && typeof x === 'object' && x.type), out);
      else if (v && typeof v === 'object' && v.type) collectAliases([v], out);
    }
  }
  return out;
}
function schemaOf(ast, env = new Map(), depth = 0) {
  if (depth > 16) return '{k:"any"}';
  const sub = (a) => schemaOf(a, env, depth + 1);
  switch (ast.k) {
    case 'name': {
      if (env.has(ast.name)) return env.get(ast.name);
      if ((ast.name === 'secret' || ast.name === 'redact') && ast.args) return `{k:"secret",t:${sub(ast.args[0])}}`;
      if (ast.name === 'untrusted' && ast.args) return sub(ast.args[0]);
      if (['number', 'string', 'boolean', 'null', 'void', 'any', 'unknown', 'never'].includes(ast.name)) return `{k:${JSON.stringify(ast.name)}}`;
      if (ast.name === 'Promise') return '{k:"any"}';
      if (ast.name === 'Array' && ast.args) return `{k:"array",e:${sub(ast.args[0])}}`;
      const al = G.aliases.get(ast.name);
      if (!al) return '{k:"any"}';   // ジェネリクスの T など
      if (al.params.length) {
        const e2 = new Map(al.params.map((p, i) => [p, ast.args && ast.args[i] ? sub(ast.args[i]) : '{k:"any"}']));
        return schemaOf(al.ast, e2, depth + 1);
      }
      const key = G.modId + ast.name;
      if (!G.schemas.has(key)) {
        G.schemas.set(key, '{k:"any"}');
        G.schemas.set(key, schemaOf(al.ast, new Map(), depth + 1));
      }
      return `{k:"ref",n:${JSON.stringify(key)}}`;
    }
    case 'lit': return `{k:"lit",v:${JSON.stringify(ast.value)}}`;
    case 'readonly': return schemaOf(ast.t, env, depth);
    case 'inter': { const base = ast.ts.find((x) => !(x.k === 'name' && x.name === 'Brand')); return base ? sub(base) : '{k:"any"}'; }
    case 'array': return `{k:"array",e:${sub(ast.elem)}}`;
    case 'opt': return `{k:"union",ts:[${sub(ast.t)},{k:"null"}]}`;
    case 'union': return `{k:"union",ts:[${ast.ts.map(sub).join(',')}]}`;
    case 'obj': return `{k:"obj",f:{${ast.fields.map((f) => `${JSON.stringify(f.name)}:[${sub(f.t)},${!!f.opt}]`).join(',')}}}`;
    // 関数は「関数であること」だけ確かめ、戻り値は呼んだときに確かめる(引数は確かめない)
    case 'fn': return ast.generics && ast.generics.length ? '{k:"fn",r:{k:"any"}}' : `{k:"fn",r:${sub(ast.ret)}}`;
  }
  return '{k:"any"}';
}

const PRELUDE = `'use strict';
const print = (...args) => console.log(...args.map((a) => (a instanceof __Html ? a.html : a)));
const __range = (a, b, inclusive) => { const r = []; for (let i = a; inclusive ? i <= b : i < b; i++) r.push(i); return r; };
const __entries = (x) => (Array.isArray(x) || x instanceof Map ? x.entries() : Object.entries(x));
const map = (xs, f) => xs.map(f);
const filter = (xs, f) => xs.filter(f);
const reduce = (xs, f, init) => xs.reduce(f, init);
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const len = (xs) => xs.length;
const join = (xs, sep = ', ') => xs.join(sep);
const Ok = (value) => ({ ok: true, value });
const Err = (error) => ({ ok: false, error });
const assert = (cond, message, loc) => { if (!cond) throw new __AssertError(message ?? 'assert に失敗しました', loc); };
const todo = (message) => { throw new Error('まだ書いていません' + (message ? ': ' + message : '')); };
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const id = setTimeout(resolve, ms);
  if (signal && signal.addEventListener) signal.addEventListener('abort', () => { clearTimeout(id); reject(signal.reason ?? new Error('中断しました')); }, { once: true });
});
class __Early { constructor(value) { this.value = value; } }
const __try = (r) => {
  if (r === null || r === undefined) throw new __Early(null);
  if (typeof r === 'object' && typeof r.ok === 'boolean') { if (r.ok) return r.value; throw new __Early(r); }
  return r;
};
// 関数の外の ?: Err や null なら、場所つきでプログラムを止める
class __TryError extends Error { constructor(msg, loc) { super(msg); this.loc = loc; } }
const __tryTop = (r, loc) => {
  if (r === null || r === undefined) throw new __TryError('? を付けた値が null だったので止めました', loc);
  if (typeof r === 'object' && typeof r.ok === 'boolean') {
    if (r.ok) return r.value;
    throw new __TryError('? を付けた値がエラーだったので止めました: ' + (typeof r.error === 'string' ? r.error : __show(r.error)), loc);
  }
  return r;
};
const __nn = (x) => { if (x === null || x === undefined) throw new Error('! を付けた値が null でした'); return x; };
// defer は1つが失敗しても残りを必ず実行し、最初のエラーを伝える
const __runDefers = (ds) => { let err = null; for (let i = ds.length - 1; i >= 0; i--) { try { ds[i](); } catch (e) { err = err ?? e; } } if (err) throw err; };
const __runDefersAsync = async (ds) => { let err = null; for (let i = ds.length - 1; i >= 0; i--) { try { await ds[i](); } catch (e) { err = err ?? e; } } if (err) throw err; };
const __dispose = (r) => {
  if (r == null) return;
  if (typeof Symbol.dispose === 'symbol' && typeof r[Symbol.dispose] === 'function') return r[Symbol.dispose]();
  if (typeof r.dispose === 'function') return r.dispose();
  if (typeof r.close === 'function') return r.close();
};
const __disposeAsync = async (r) => {
  if (r == null) return;
  if (typeof Symbol.asyncDispose === 'symbol' && typeof r[Symbol.asyncDispose] === 'function') return await r[Symbol.asyncDispose]();
  if (typeof r.asyncDispose === 'function') return await r.asyncDispose();
  return await __dispose(r);
};
// カバレッジの記録
const __cov = globalThis.__neoCov || (globalThis.__neoCov = {});
const __cs = (k, i) => { const c = __cov[k]; if (c) c.s[i] = (c.s[i] || 0) + 1; };
const __cb = (k, i, arm) => { const c = __cov[k]; if (c) (c.b[i] = c.b[i] || {})[arm] = 1; };
const __cf = (k, i) => { const c = __cov[k]; if (c) c.f[i] = (c.f[i] || 0) + 1; };
const __S = {};
const __defS = (o) => Object.assign(__S, o);
const __desc = (v) => v === null ? 'null' : v === undefined ? 'ありません' : Array.isArray(v) ? '配列' : typeof v === 'string' ? JSON.stringify(v.length > 20 ? v.slice(0, 20) + '…' : v) + '(string)' : typeof v === 'object' ? 'オブジェクト' : String(v) + '(' + typeof v + ')';
const __check = (s, v, p, seen = new WeakSet()) => {
  const bad = (want) => p + ' は ' + want + ' のはずですが、' + __desc(v) + ' です';
  switch (s.k) {
    case 'any': case 'unknown': return null;
    case 'ref': return __check(__S[s.n], v, p, seen);
    case 'secret': return v instanceof __Secret ? null : __check(s.t, v, p, seen);
    case 'number': return typeof v === 'number' && !Number.isNaN(v) ? null : bad('number');
    case 'string': case 'boolean': return typeof v === s.k ? null : bad(s.k);
    case 'null': case 'void': return v == null ? null : bad('null');
    case 'never': return bad('(ありえない値)');
    case 'lit': return v === s.v ? null : bad(JSON.stringify(s.v));
    case 'fn': return typeof v === 'function' ? null : bad('関数');
    case 'array': {
      if (!Array.isArray(v)) return bad('配列');
      if (seen.has(v)) return null;
      seen.add(v);
      for (let i = 0; i < v.length; i++) { const r = __check(s.e, v[i], p + '[' + i + ']', seen); if (r) return r; }
      return null;
    }
    case 'obj': {
      if (v === null || typeof v !== 'object' || Array.isArray(v)) return bad('オブジェクト');
      if (seen.has(v)) return null;
      seen.add(v);
      const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
      // プロトタイプ汚染の対策: 型に書いていない __proto__ / constructor / prototype は受け付けない
      for (const k of ['__proto__', 'constructor', 'prototype']) {
        if (own(v, k) && (k === '__proto__' || !own(s.f, k))) return p + ' に危険なキー ' + k + ' が含まれています';
      }
      for (const k of Object.keys(s.f)) {
        const [t, opt] = s.f[k];
        const val = own(v, k) ? v[k] : undefined;   // 継承したプロパティ(toString など)は「ない」とみなす
        if (val === undefined || (opt && val === null)) { if (opt) continue; return p + '.' + k + ' がありません'; }
        const r = __check(t, val, p + '.' + k, seen);
        if (r) return r;
      }
      return null;
    }
    case 'union': {
      const rs = s.ts.map((t) => __check(t, v, p, seen));
      if (rs.includes(null)) return null;
      if (s.ts.every((t) => t.k === 'lit' || t.k === 'null')) return bad(s.ts.map((t) => (t.k === 'lit' ? JSON.stringify(t.v) : 'null')).join(' か '));
      return rs.reduce((a, b) => (b.split(' は ')[0].length > a.split(' は ')[0].length ? b : a));
    }
  }
  return null;
};
const __is = (s, v) => __check(s, v, '値') === null;
// secret<T>: 表示・JSON・文字列への変換では [SECRET] になる
// 中身は private フィールドに入れ、取り出す関数はこのファイルの中からしか呼べないようにする
// (外部ライブラリに箱を渡しても、s.constructor などから中身に届かない)
let __revealBox;
class __Secret {
  #v;
  constructor(v) { this.#v = v; }
  toString() { return '[SECRET]'; }
  toJSON() { return '[SECRET]'; }
  valueOf() { return '[SECRET]'; }
  [Symbol.toPrimitive]() { return '[SECRET]'; }
  [Symbol.for('nodejs.util.inspect.custom')]() { return '[SECRET]'; }
  static { __revealBox = (s) => s.#v; }
}
Object.freeze(__Secret.prototype);
Object.freeze(__Secret);
const __secret = (v) => (v instanceof __Secret ? v : new __Secret(v));
const reveal = (s) => (s instanceof __Secret ? __revealBox(s) : s);
const declassify = (x) => x;   // reveal した値を unsafe の外へ出すと明示する(実行時は何もしない)
const secretEquals = (a, b) => {
  const x = String(reveal(a)), y = String(reveal(b));
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x.charCodeAt(i) || 0) ^ (y.charCodeAt(i) || 0);
  return d === 0;
};
// SHA-256(16進数)
const hash = (s) => {
  const bytes = new TextEncoder().encode(String(reveal(s)));
  const K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
  const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const len = bytes.length, total = ((len + 9 + 63) >> 6) << 6, m = new Uint8Array(total);
  m.set(bytes); m[len] = 0x80;
  const dv = new DataView(m.buffer);
  dv.setUint32(total - 4, len * 8); dv.setUint32(total - 8, Math.floor(len / 0x20000000));
  const w = new Uint32Array(64), rot = (x, n) => (x >>> n) | (x << (32 - n));
  for (let o = 0; o < total; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(o + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rot(w[i - 15], 7) ^ rot(w[i - 15], 18) ^ (w[i - 15] >>> 3), s1 = rot(w[i - 2], 17) ^ rot(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0;
      const t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    [a, b, c, d, e, f, g, h].forEach((x, i) => { H[i] = (H[i] + x) >>> 0; });
  }
  return H.map((x) => x.toString(16).padStart(8, '0')).join('');
};
// frozen { } — 中まで変更できなくする
const __freeze = (v) => {
  if (v && typeof v === 'object' && !Object.isFrozen(v) && !(v instanceof __Secret)) { Object.freeze(v); for (const k of Object.keys(v)) __freeze(v[k]); }
  return v;
};
// track・diff・applyChanges
const diff = (a, b, path = '', out = []) => {
  if (__equals(a, b)) return out;
  const plain = (x) => x && typeof x === 'object' && !(x instanceof __Secret) && !(x instanceof __Html) && !(x instanceof Date);
  if (plain(a) && plain(b) && Array.isArray(a) === Array.isArray(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diff(a[k], b[k], path ? path + '.' + k : k, out);
    return out;
  }
  out.push({ path, before: a, after: b });
  return out;
};
const applyChanges = (value, changes, direction = 'redo') => {
  let r = __clone(value);
  for (const c of direction === 'undo' ? [...changes].reverse() : changes) {
    const v = direction === 'undo' ? c.before : c.after;
    if (!c.path) { r = __clone(v); continue; }
    const keys = c.path.split('.');
    let o = r;
    for (const k of keys.slice(0, -1)) o = o[k];
    if (v === undefined) delete o[keys[keys.length - 1]]; else o[keys[keys.length - 1]] = __clone(v);
  }
  return r;
};
const showChanges = (changes) => changes.map((c) => c.path + ': ' + __show(c.before) + ' -> ' + __show(c.after)).join('\\n');
// limit { } — 実行時間と繰り返しの上限
class __LimitError extends Error {}
const __L = [];
const __tick = () => {
  for (const l of __L) {
    l.n++;
    if (l.iterations != null && l.n > l.iterations) throw new __LimitError('繰り返し・呼び出しの回数が上限(' + l.iterations + ' 回)を超えました');
    if (l.time != null && (l.n & 127) === 0 && Date.now() - l.start > l.time) throw new __LimitError('実行時間が上限(' + l.time + 'ms)を超えました');
  }
};
const __limit = (o, f) => {
  const l = { ...o, n: 0, start: Date.now() };
  __L.push(l);
  try { const r = f(); if (l.time != null && Date.now() - l.start > l.time) throw new __LimitError('実行時間が上限(' + l.time + 'ms)を超えました'); return r; }
  finally { __L.splice(__L.indexOf(l), 1); }
};
const __limitAsync = async (o, f) => {
  const l = { ...o, n: 0, start: Date.now() };
  __L.push(l);
  try { return await (o.time != null ? timeout(f(), o.time) : f()); }
  finally { __L.splice(__L.indexOf(l), 1); }
};
const __show = (v, d = 0, seen = new Set()) => {
  if (v instanceof __Secret) return '[SECRET]';
  if (typeof v === 'string') return JSON.stringify(v);
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  if (typeof v === 'function') return '[関数]';
  if (v instanceof __Html) return 'html' + JSON.stringify(v.html);
  if (typeof v !== 'object') return String(v);
  if (seen.has(v)) return '[循環]';   // 自分自身を含むデータ
  if (d > 4) return '…';
  seen.add(v);
  try {
    if (Array.isArray(v)) return '[' + v.map((x) => __show(x, d + 1, seen)).join(', ') + ']';
    if (v instanceof Map) return 'Map { ' + [...v].map(([k, x]) => __show(k, d + 1, seen) + ' => ' + __show(x, d + 1, seen)).join(', ') + ' }';
    const ks = Object.keys(v);
    return ks.length ? '{ ' + ks.map((k) => k + ': ' + __show(v[k], d + 1, seen)).join(', ') + ' }' : '{}';
  } finally { seen.delete(v); }
};
const __equals = (a, b, seen = new Map()) => {
  if (a === b || (Number.isNaN(a) && Number.isNaN(b))) return true;
  if (a instanceof __Html && b instanceof __Html) return a.html === b.html;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (seen.get(a) === b) return true;
  seen.set(a, b);
  if (a instanceof Date || b instanceof Date) return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  if (a instanceof Map || b instanceof Map) return a instanceof Map && b instanceof Map && a.size === b.size && [...a].every(([k, x]) => b.has(k) && __equals(x, b.get(k), seen));
  if (a instanceof Set || b instanceof Set) return a instanceof Set && b instanceof Set && a.size === b.size && [...a].every((x) => b.has(x));
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => __equals(a[k], b[k], seen));
};
const __clone = (v, memo = new Map()) => {
  if (v === null || typeof v !== 'object' || v instanceof __Html) return v;
  if (memo.has(v)) return memo.get(v);   // 循環参照はそのまま循環させる
  if (v instanceof Date) return new Date(v.getTime());
  if (v instanceof Map) { const m = new Map(); memo.set(v, m); v.forEach((x, k) => m.set(k, __clone(x, memo))); return m; }
  if (v instanceof Set) { const m = new Set(); memo.set(v, m); v.forEach((x) => m.add(__clone(x, memo))); return m; }
  if (Array.isArray(v)) { const a = []; memo.set(v, a); v.forEach((x) => a.push(__clone(x, memo))); return a; }
  const o = Object.create(Object.getPrototypeOf(v));
  memo.set(v, o);
  // __proto__ というキーがあってもプロトタイプを書き換えないよう、defineProperty で入れる
  for (const k of Object.keys(v)) Object.defineProperty(o, k, { value: __clone(v[k], memo), enumerable: true, writable: true, configurable: true });
  return o;
};
const __debug = (v, name) => name + ' ' + __show(v);
const dbg = (v, type, loc, src) => {
  console.log('[dbg]' + (src ? ' ' + src : '') + '\\n  value: ' + __show(v) + (type ? '\\n  type: ' + type : '') + (loc ? '\\n  location: ' + loc : ''));
  return v;
};
class __AssertError extends Error { constructor(msg, loc) { super(msg); this.loc = loc; } }
const assertEqual = (actual, expected, message, loc) => {
  if (!__equals(actual, expected)) throw new __AssertError((message ? message + '\\n' : '') + '期待: ' + __show(expected) + '\\n実際: ' + __show(actual), loc);
};
const assertThrows = (f, message, loc) => {
  try { f(); } catch (e) { return; }
  throw new __AssertError(message ?? '例外が起きませんでした', loc);
};
// ── 権限(capability)の実行時の確認 ──
const __grants = { on: false, caps: {} };
let __denied = new Set();
const __grant = (name, opts) => { __grants.on = true; __grants.caps[name] = opts || {}; };
const __capMatch = (cap, allowed, target) => {
  if (cap === 'FileRead' || cap === 'FileWrite') {
    const path = __nodeReq ? __nodeReq('path') : null;
    const a = path ? path.resolve(allowed) : allowed, t = path ? path.resolve(String(target)) : String(target);
    return t === a || t.startsWith(a.endsWith('/') ? a : a + '/');
  }
  if (cap === 'Network') return target === allowed || String(target).endsWith('.' + allowed);
  return target === allowed;
};
const __need = (cap, target) => {
  if (__denied.has(cap)) throw new Error('このテストでは ' + cap + ' の権限は禁止されています' + (target != null ? '(' + target + ')' : ''));
  if (!__grants.on) return;
  const g = __grants.caps[cap];
  if (!g) throw new Error(cap + ' の権限がありません(capability ' + cap + ' { ... } が必要です)');
  const list = g.paths || g.hosts || g.names;
  if (target != null && list && !list.some((p) => __capMatch(cap, p, target))) throw new Error(cap + ' の権限の範囲外です: ' + target);
};
const __host = (u) => { try { return new URL(String(u)).hostname; } catch (e) { return String(u); } };
const fetch = (u, o) => { __need('Network', __host(u)); return globalThis.fetch(u, o); };
const now = () => { __need('Time'); return Date.now(); };
const __unit = {
  toMillis: (x) => x, toSeconds: (x) => x / 1000, toMinutes: (x) => x / 60000,
  toISOString: (x) => new Date(x).toISOString(),
};
const __tests = [];
const __runTests = async () => {
  let pass = 0, fail = 0;
  for (const t of __tests) {
    __denied = new Set(t.deny || []);
    try { await t.fn(); pass++; console.log('✓ ' + t.name + (t.deny ? '  (禁止: ' + t.deny.join('・') + ')' : '')); }
    catch (e) {
      fail++;
      console.log('✗ ' + t.name + (e && e.loc ? '  (' + e.loc + ')' : ''));
      console.log(String(e && e.message || e).split('\\n').map((l) => '    ' + l).join('\\n'));
    }
    __denied = new Set();
  }
  console.log('\\n' + (fail ? fail + ' 件失敗 / ' : '') + pass + ' 件成功');
  if (fail && typeof process !== 'undefined') process.exitCode = 1;
  return { pass, fail };
};
class __Html { constructor(html) { this.html = html; } toString() { return this.html; } }
const __esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// URL に使える形か(javascript: などは無効にする)
const __safeUrl = (u) => { const s = String(u).trim(); return /^(https?:|mailto:|tel:|[/.#?])/i.test(s) || !/^[^/?#]*:/.test(s) ? s : 'about:invalid#unsafe-url'; };
const __htmlPart = (v, ctx = 'text') => {
  if (v == null) return '';
  if (Array.isArray(v)) return v.map((x) => __htmlPart(x, ctx)).join(ctx === 'text' ? '' : ' ');
  if (v instanceof __Html) return ctx === 'text' ? v.html : __esc(v.html);
  return ctx === 'url' ? __esc(__safeUrl(v)) : __esc(v);
};
const __html = (strs, vals, ctxs = []) => new __Html(strs.map((s, i) => s + (i < vals.length ? __htmlPart(vals[i], ctxs[i]) : '')).join(''));
const rawHtml = (s) => new __Html(String(s));
class __SqlIdent { constructor(name) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*(\\.[A-Za-z_][A-Za-z0-9_]*)?$/.test(name)) throw new Error('SQL の名前に使えない文字があります: ' + JSON.stringify(name));
  this.ident = name;
} }
const sqlIdent = (name) => new __SqlIdent(name);
const __sqlBuild = (strs, vals, dialect) => {
  let text = '';
  const values = [];
  const ph = () => (dialect === 'postgres' ? '$' + values.length : '?');
  const quote = (n) => n.split('.').map((x) => (dialect === 'mysql' ? String.fromCharCode(96) + x + String.fromCharCode(96) : '"' + x + '"')).join('.');
  strs.forEach((s, i) => {
    text += s;
    if (i >= vals.length) return;
    const v = vals[i];
    if (v instanceof __SqlIdent) text += quote(v.ident);
    else if (Array.isArray(v)) {
      if (!v.length) throw new Error('sql の IN ( ) に空の配列は使えません');
      text += v.map((x) => { values.push(x); return ph(); }).join(', ');
    } else { values.push(v); text += ph(); }
  });
  return { text, values };
};
const __sql = (strs, vals) => {
  const q = __sqlBuild(strs, vals, 'postgres');
  Object.defineProperty(q, '_parts', { value: [strs, vals] });
  return q;
};
const sqlFor = (q, dialect) => (q._parts ? __sqlBuild(q._parts[0], q._parts[1], dialect) : q);
const __envConv = (s, raw) => {
  const ts = s.k === 'union' ? s.ts.filter((t) => t.k !== 'null') : s.k === 'ref' ? [__S[s.n]] : [s];
  for (const t of ts) {
    if (t.k === 'string') return { ok: true, value: raw };
    if (t.k === 'number' && raw.trim() !== '' && !Number.isNaN(Number(raw))) return { ok: true, value: Number(raw) };
    if (t.k === 'boolean') {
      const l = raw.toLowerCase();
      if (['true', '1', 'yes', 'on'].includes(l)) return { ok: true, value: true };
      if (['false', '0', 'no', 'off'].includes(l)) return { ok: true, value: false };
    }
    if (t.k === 'lit' && String(t.v) === raw) return { ok: true, value: t.v };
    if (t.k === 'ref' || t.k === 'union') { const r = __envConv(t.k === 'ref' ? __S[t.n] : t, raw); if (r.ok) return r; }
  }
  return { ok: false, want: ts.map((t) => (t.k === 'lit' ? JSON.stringify(t.v) : t.k)).join(' か ') };
};
const __env = (spec) => {
  const vars = (typeof process !== 'undefined' && process.env) || {};
  const out = {}, errs = [];
  for (const [name, [s, def, hasDef]] of Object.entries(spec)) {
    __need('Env', name);
    const raw = vars[name];
    if (raw === undefined || raw === '') {
      if (hasDef) out[name] = def;
      else if (__check(s, null, name) === null) out[name] = null;
      else errs.push('環境変数 ' + name + ' がありません');
      continue;
    }
    const r = __envConv(s, raw);
    if (r.ok) out[name] = r.value;
    else errs.push('環境変数 ' + name + ' の値 ' + JSON.stringify(raw) + ' を ' + r.want + ' に変換できません');
  }
  if (errs.length) throw new Error(errs.join('\\n'));
  return Object.freeze(out);
};
const parallel = async (o) => {
  const ks = Object.keys(o);
  const vs = await Promise.all(ks.map((k) => o[k]));
  return Object.fromEntries(ks.map((k, i) => [k, vs[i]]));
};
// timeout: 関数で渡された処理には中断を伝え、後始末(defer・using)が終わるまで待ってからエラーにする
const timeout = (task, ms, graceMs = 1000) => {
  const ac = typeof AbortController === 'function' ? new AbortController() : null;
  const cancellable = typeof task === 'function';
  const p = cancellable ? task(ac ? ac.signal : { aborted: false }) : task;
  let timer, timedOut = null;
  const t = new Promise((_, reject) => {
    timer = setTimeout(async () => {
      const err = new Error('タイムアウトしました(' + ms + 'ms)');
      timedOut = err;
      if (ac && cancellable) {
        ac.abort(err);
        const stopped = await Promise.race([Promise.resolve(p).then(() => true, () => true), sleep(graceMs).then(() => false)]);
        err.stopped = stopped;
        if (!stopped) err.message += '。中断を伝えましたが ' + graceMs + 'ms 以内に止まりませんでした';
      } else if (!cancellable) err.message += '(処理そのものは止まっていない可能性があります。timeout(signal => ..., ms) の形にすると止められます)';
      reject(err);
    }, ms);
  });
  // 中断されて処理が終わった場合も、結果はタイムアウトとして扱う
  const guarded = Promise.resolve(p).then((v) => { if (timedOut) throw timedOut; return v; }, (e) => { throw timedOut || e; });
  return Promise.race([guarded, t]).finally(() => clearTimeout(timer));
};
const catching = (f) => { try { return { ok: true, value: f() }; } catch (e) { return { ok: false, error: String(e && e.message || e) }; } };
const catchingAsync = async (f) => { try { return { ok: true, value: await f() }; } catch (e) { return { ok: false, error: String(e && e.message || e) }; } };
const retry = async (times, f, options = 0) => {
  const o = typeof options === 'number' ? { waitMs: options } : (options || {});
  let wait = o.waitMs ?? 0, last;
  for (let i = 0; i < times; i++) {
    try { return await f(); } catch (e) {
      last = e;
      if (o.retryIf && !o.retryIf(String(e && e.message || e))) throw e;   // 再試行しないエラー
      if (i < times - 1 && wait) { await sleep(wait); wait *= o.backoff ?? 1; }
    }
  }
  throw last;
};
// ── 標準ライブラリのモジュール(import { ... } from "neo:...")──
const __nodeReq = typeof require === 'function' ? require : null;
const __makeHttp = (base = {}) => {
  const req = async (method, url, body, opts = {}, schema) => {
    __need('Network', __host((base.baseUrl ?? '') + url));
    const ac = new AbortController();
    const ms = opts.timeoutMs ?? base.timeoutMs ?? 30000;
    const timer = setTimeout(() => ac.abort(), ms);
    if (opts.signal && opts.signal.addEventListener) opts.signal.addEventListener('abort', () => ac.abort(), { once: true });
    try {
      const res = await fetch((base.baseUrl ?? '') + url, {
        method,
        headers: { 'content-type': 'application/json', ...(base.headers || {}), ...(opts.headers || {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ac.signal,
      });
      const text = await res.text();
      if (!res.ok) return { ok: false, error: { status: res.status, message: 'HTTP ' + res.status + ' ' + res.statusText } };
      let data;
      try { data = text ? JSON.parse(text) : null; } catch (e) { return { ok: false, error: { status: res.status, message: 'レスポンスが JSON ではありません' } }; }
      const bad = schema ? __check(schema, data, 'レスポンス') : null;
      return bad ? { ok: false, error: { status: res.status, message: bad } } : { ok: true, value: data };
    } catch (e) {
      return { ok: false, error: { status: 0, message: ac.signal.aborted ? 'タイムアウトしました(' + ms + 'ms)' : String(e && e.message || e) } };
    } finally { clearTimeout(timer); }
  };
  return {
    get: (u, o, s) => req('GET', u, undefined, o, s), delete: (u, o, s) => req('DELETE', u, undefined, o, s),
    post: (u, b, o, s) => req('POST', u, b, o, s), put: (u, b, o, s) => req('PUT', u, b, o, s), patch: (u, b, o, s) => req('PATCH', u, b, o, s),
  };
};
const __neoMods = {
  'neo:array': () => ({
    map, filter, reduce, sum, len, join,
    groupBy: (xs, key) => { const m = new Map(); for (const x of xs) { const k = key(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); } return [...m].map(([k, items]) => ({ key: k, items })); },
    sortBy: (xs, key) => [...xs].sort((a, b) => { const x = key(a), y = key(b); return x < y ? -1 : x > y ? 1 : 0; }),
    unique: (xs) => [...new Set(xs)],
    chunk: (xs, n) => { const out = []; for (let i = 0; i < xs.length; i += Math.max(1, n)) out.push(xs.slice(i, i + Math.max(1, n))); return out; },
    zip: (a, b) => a.slice(0, Math.min(a.length, b.length)).map((x, i) => ({ first: x, second: b[i] })),
    range: (a, b) => __range(a, b),
  }),
  'neo:result': () => ({
    Ok, Err, catching, catchingAsync,
    unwrapOr: (r, d) => (r.ok ? r.value : d),
    mapResult: (r, f) => (r.ok ? { ok: true, value: f(r.value) } : r),
  }),
  'neo:async': () => ({ sleep, timeout, retry, parallel }),
  'neo:http': () => ({ http: __makeHttp(), createHttp: __makeHttp }),
  'neo:sql': () => ({ sqlIdent, sqlFor }),
  'neo:html': () => ({ rawHtml, escapeHtml: __esc }),
  'neo:process': () => ({ get args() { __need('Process'); return typeof process !== 'undefined' ? process.argv.slice(3) : []; }, cwd: () => { __need('Process'); return process.cwd(); }, exit: (c) => { __need('Process'); process.exit(c); } }),
  'neo:fs': () => {
    if (!__nodeReq) throw new Error('neo:fs は Node.js でだけ使えます');
    const fs = __nodeReq('fs');
    const wrap = (f) => { try { return { ok: true, value: f() } } catch (e) { return { ok: false, error: e.message }; } };
    return {
      readText: (p) => { __need('FileRead', p); return wrap(() => fs.readFileSync(p, 'utf8')); },
      writeText: (p, t) => { __need('FileWrite', p); return wrap(() => { fs.writeFileSync(p, t); }); },
      exists: (p) => { __need('FileRead', p); return fs.existsSync(p); },
      openFile: (p) => {
        __need('FileRead', p);
        __need('FileWrite', p);
        const fd = fs.openSync(p, 'a+');
        let closed = false;
        const close = () => { if (!closed) { closed = true; fs.closeSync(fd); } };
        const h = { readText: () => fs.readFileSync(p, 'utf8'), write: (t) => { fs.writeSync(fd, t); }, close };
        if (typeof Symbol.dispose === 'symbol') h[Symbol.dispose] = close;
        return h;
      },
    };
  },
};
const __neo = (name) => { const f = __neoMods[name]; if (!f) throw new Error('標準ライブラリに ' + name + ' はありません'); return f(); };
// 検証の前に、データをコピーしておく(各プロパティを1回だけ読む)。
// getter や Proxy が「確かめたときと使うときで違う値」を返しても、確かめたコピーだけを使う。
const __VALIDATE_DEPTH = 1000;
const __snap = (v, seen, depth) => {
  if (v === null || typeof v !== 'object') return v;
  if (seen.has(v)) return seen.get(v);
  if (depth > __VALIDATE_DEPTH) throw new __DepthError();
  if (Array.isArray(v)) {
    const out = [];
    seen.set(v, out);
    const n = v.length;
    for (let i = 0; i < n; i++) out.push(__snap(v[i], seen, depth + 1));
    return out;
  }
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return v;   // Date や独自クラスなどはそのまま
  const out = {};
  seen.set(v, out);
  for (const k of Object.keys(v)) {
    // __proto__ というキーでもプロトタイプを書き換えないよう、defineProperty で入れる
    Object.defineProperty(out, k, { value: __snap(v[k], seen, depth + 1), enumerable: true, writable: true, configurable: true });
  }
  return out;
};
class __DepthError extends Error {}
// JavaScript との境界(secure のとき): declare した型と違う値が来たら、その場で止める
const __boundaryFn = (f, s, isAsync, name) => {
  if (typeof f !== 'function') throw new TypeError(name + ' は関数のはずですが、そうではありません(declare した型と違います)');
  const chk = (r) => { const e = __check(s, r, '戻り値'); if (e) throw new TypeError(name + ' の' + e + '(declare した型と違います)'); return __wrapS(s, r); };
  return function (...a) { const r = f.apply(this, a); return isAsync ? Promise.resolve(r).then(chk) : chk(r); };
};
const __boundaryVal = (v, s, name) => { const e = __check(s, v, name); if (e) throw new TypeError(e + '(declare した型と違います)'); return __wrapS(s, v); };
// validate<T>() は例外を投げず、必ず Result を返す
const __validate = (s, v) => {
  try {
    const copy = __snap(v, new Map(), 0);
    const r = __check(s, copy, '値');
    return r ? { ok: false, error: r } : { ok: true, value: __wrapS(s, copy) };
  } catch (e) {
    if (e instanceof __DepthError || e instanceof RangeError) return { ok: false, error: '値 の入れ子が深すぎます(' + __VALIDATE_DEPTH + ' 段まで)' };
    return { ok: false, error: '値 を読み取れませんでした(' + (e && e.message) + ')' };
  }
};
// 検証した値のうち secret<T> の場所を包む(外から来たパスワードなどがログに出ないように)
const __wrapS = (s, v, seen = new WeakSet()) => {
  if (s.k === 'secret') return v instanceof __Secret ? v : new __Secret(v);
  if (s.k === 'ref') return __wrapS(__S[s.n], v, seen);
  if (s.k === 'fn' && typeof v === 'function' && s.r && s.r.k !== 'any' && s.r.k !== 'void' && !v.__neoChecked) {
    const f = v;
    const w = function (...a) {
      const r = f.apply(this, a);
      const e = __check(s.r, r, '戻り値');
      if (e) throw new TypeError('validate で確かめた関数の' + e);
      return __wrapS(s.r, r);
    };
    w.__neoChecked = true;
    return w;
  }
  if (v === null || typeof v !== 'object' || seen.has(v) || Object.isFrozen(v)) return v;
  if (s.k === 'array') { seen.add(v); v.forEach((x, i) => { v[i] = __wrapS(s.e, x, seen); }); }
  else if (s.k === 'obj') { seen.add(v); for (const k of Object.keys(s.f)) if (v[k] !== undefined) v[k] = __wrapS(s.f[k][0], v[k], seen); }
  else if (s.k === 'union') { const t = s.ts.find((x) => __check(x, v, '') === null); if (t) return __wrapS(t, v, seen); }
  return v;
};
const __parseJson = (s, text) => { let v; try { v = JSON.parse(text); } catch (e) { return { ok: false, error: 'JSON として読めません: ' + e.message }; } return __validate(s, v); };
`;

// プログラムを JavaScript にする。module: true なら export を exports.x = x にする
// declare した外部の値を、実行時に型を確かめる形にする
function boundaryOf(item, access, label) {
  const schema = (t) => (t ? schemaOf(t) : '{k:"any"}');
  if (item.type === 'DeclareVar') return `__boundaryVal(${access}, ${schema(item.t)}, ${JSON.stringify(label)})`;
  if (item.type !== 'DeclareFn') return access;
  let ret = item.ret, isAsync = !!item.async;
  if (ret && ret.k === 'name' && ret.name === 'Promise') { isAsync = true; ret = ret.args && ret.args[0]; }
  if (ret && ret.k === 'name' && ret.name === 'void') ret = null;
  return `__boundaryFn(${access}, ${schema(ret)}, ${isAsync}, ${JSON.stringify(label + '()')})`;
}
function generate(...a) { return guardStack(() => generateInner(...a)); }
function generateInner(ast, { module = false, modId = '', src = '', file = '', tests = false, coverage = null, marks = false, fileIndex = 0 } = {}) {
  const prev = G;
  G = { aliases: collectAliases(parse(BUILTIN_TYPES), collectAliases(ast)), schemas: new Map(), modId, module, src, file, tests, cov: coverage, marks, fileIndex, limits: contains(ast, 'Limit') || JSON.stringify(ast, (k, v) => (k[0] === '_' ? undefined : v)).includes('"type":"Limit"'),
    boundary: !!ast._secure, declModules: new Map(ast.filter((x) => x && x.type === 'DeclareModule').map((x) => [x.name, x])) };
  try {
    let body;
    if (tests) {
      // テストのときは、一番外側の式(print など)は実行せず、宣言とテストだけ
      const decls = ast.filter((s) => s.type !== 'ExprStmt');
      body = `globalThis.__neoMain = (async () => {\n${genLines(decls, IND).join('\n')}\n${IND}return __runTests();\n})();`;
    } else if (contains(ast, 'Await')) {
      // トップレベルの await → 全体を async 関数で包む
      body = `globalThis.__neoMain = (async () => ${genFnBlock(ast, '', true)})();`;
    } else body = genFnBlock(ast, '');
    const schemas = [...G.schemas].map(([k, v]) => `${JSON.stringify(k)}: ${v}`);
    // capability の宣言は、プログラムの最初に登録する
    const grants = ast.filter((s) => s.type === 'Capability').map((s) => `__grant(${JSON.stringify(s.name)}, ${genExpr(s.opts, '')});\n`).join('');
    return grants + (schemas.length ? `__defS({ ${schemas.join(', ')} });\n` : '') + body + '\n';
  } finally {
    G = prev;
  }
}

function compileFull(src, { check = true, ...opts } = {}) {
  const ast = parse(src);
  const info = check ? typecheck(ast, src, opts) : { warnings: [], exports: null };
  return { js: PRELUDE + generate(ast, { src, file: opts.file || 'main.njs', tests: opts.tests }), warnings: info.warnings, ast };
}
function compile(src, opts = {}) {
  return compileFull(src, opts).js;
}

// ═════════════════════════ 8. フォーマッター ═════════════════════════
// トークン(コメントを含む)を並べ直して、インデントと空白をそろえる。
// 改行の位置は書いた人のまま残し、空行は最大1行にする。
const OPENS = new Set(['(', '[', '{']);
const CLOSES = new Set([')', ']', '}']);
const VALUE_END = new Set(['ident', 'num', 'str', 'tmpl', ')', ']', '}', 'true', 'false', 'null']);
// 行頭にあると「前の行の続き」とみなすトークン
const CONT_START = new Set(['|>', '.', '?.', '&&', '||', '??', '+', '*', '/', '%', '**', '==', '!=', '|', '<=', '>=']);
// 行末にあると「次の行に続く」とみなすトークン
const CONT_END = new Set(['=', '=>', '|>', '&&', '||', '??', '+', '-', '*', '/', '%', '==', '!=', '+=', '-=', '??=']);

function format(...a) { return guardStack(() => formatInner(...a)); }
function formatInner(src) {
  const toks = tokenize(src, 1, 0, { comments: true }).filter((t) => t.type !== 'eof');
  // < が型引数の括弧か(f<T>(...) / Promise<number>)、比較か
  const TYPEISH = new Set(['ident', ',', '[', ']', '?', '|', 'str', 'num', '(', ')', '=>', '<', '>', 'null', 'true', 'false', '...']);
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].type !== '<' || toks[i]._gen) continue;
    let depth = 0;
    for (let j = i; j < toks.length; j++) {
      const tj = toks[j];
      if (j > i && tj.nl) break;
      if (!TYPEISH.has(tj.type)) break;
      if (tj.type === '<') depth++;
      else if (tj.type === '>' && --depth === 0) {
        if (toks[i - 1] && toks[i - 1].type === 'ident' && !/\s/.test(src[toks[i].start - 1])) { toks[i]._gen = true; tj._gen = true; }
        break;
      }
    }
  }
  for (let i = 0; i < toks.length; i++) if (toks[i]._gen && toks[i].type === '<') {
    // 内側の < > も型引数
    let depth = 0;
    for (let j = i; j < toks.length; j++) { if (toks[j].type === '<') { depth++; toks[j]._gen = true; } else if (toks[j].type === '>') { toks[j]._gen = true; if (--depth === 0) break; } }
  }
  const stack = [];          // 開いている括弧と、その中のインデント
  let out = '', prev = null, prevPrev = null, lineIndent = 0, lineFirst = null;
  const origSpace = (t) => /[ \t\n]/.test(src[t.start - 1] ?? '');
  const isValue = (t) => t && (VALUE_END.has(t.type) || (t.type === '?' || (t.type === '!' && !t._unary)));
  const space = (p, t) => {
    const c = t.type, pt = p.type;
    if (c === 'comment') return pt === '{' && !origSpace(t) ? ' ' : src.slice(p.end, t.start) || ' ';
    if (pt === 'comment') return ' ';
    if ([',', ';', ')', ']', '.', '?.', ':'].includes(c)) return '';
    if (c === '}') return pt === '{' ? '' : ' ';
    if (['(', '[', '.', '?.', '...', '@'].includes(pt)) return '';
    if (pt === '{') return ' ';
    if (c === '..' || c === '..=' || pt === '..' || pt === '..=') return '';
    if ((c === '<' || c === '>') && t._gen) return '';
    if ((pt === '<') && p._gen) return '';
    if (pt === '>' && p._gen) return c === '(' || c === '[' || c === '?' ? '' : ' ';
    if (c === '?') return '';
    if (c === '!') return isValue(p) && !origSpace(t) ? '' : ' ';
    if ((pt === '!' || pt === '-') && p._unary) return '';
    if ((c === 'str' || c === 'tmpl') && pt === 'ident' && !origSpace(t)) return '';   // html"..."
    if (c === '(') return VALUE_END.has(pt) && pt !== '}' ? '' : pt === 'fn' ? (origSpace(t) ? ' ' : '') : ' ';
    if (c === '[') return VALUE_END.has(pt) && pt !== '}' ? '' : ' ';
    if (pt === ':') return ' ';
    return ' ';
  };
  for (const t of toks) {
    if ((t.type === '!' || t.type === '-') && !(isValue(prev) && !(prev && ['return', 'throw'].includes(prev.type)))) t._unary = !isValue(prev);
    const raw = src.slice(t.start, t.end);
    if (!prev) {
      out += raw;
      lineIndent = 0;
      lineFirst = t;
    } else if (t.nl) {
      const nls = Math.min((src.slice(prev.end, t.start).match(/\n/g) || []).length, 2);
      let ind = stack.length ? stack[stack.length - 1].level : 0;
      if (CLOSES.has(t.type)) ind = stack.length ? stack[stack.length - 1].level - 1 : 0;
      else if (t.type !== 'comment' && (CONT_START.has(t.type) || (CONT_END.has(prev.type) && prev.type !== 'comment'))) ind += 1;
      out += '\n'.repeat(Math.max(1, nls)) + '  '.repeat(Math.max(0, ind)) + raw;
      lineIndent = Math.max(0, ind);
      lineFirst = t;
    } else {
      out += space(prev, t) + raw;
    }
    if (OPENS.has(t.type)) stack.push({ type: t.type, level: lineIndent + 1 });
    else if (CLOSES.has(t.type)) stack.pop();
    prevPrev = prev;
    prev = t;
  }
  void prevPrev; void lineFirst;
  return out.replace(/\s+$/, '') + '\n';
}

// 整形しても意味が変わらないか(生成される JavaScript が同じか)を確かめる
function formatChecked(src) {
  const out = format(src);
  const js = (s) => generate(parse(s));
  if (js(out) !== js(src)) throw new Error('整形するとプログラムの意味が変わってしまうため、中止しました(フォーマッターの不具合です)');
  return out;
}

// ═════════════════════════ 9. ドキュメント生成 ═════════════════════════
// /// のコメントと型から、Markdown の API ドキュメントを作る
function parseDoc(doc) {
  const out = { text: [], params: new Map(), returns: null, examples: [] };
  let mode = 'text';
  for (const line of (doc || '').split('\n')) {
    const m = line.match(/^@(\w+)\s*(.*)$/);
    if (m) {
      const [, tag, rest] = m;
      if (tag === 'param') { const [n, ...d] = rest.split(/\s+/); out.params.set(n, d.join(' ')); mode = 'text'; }
      else if (tag === 'returns' || tag === 'return') { out.returns = rest; mode = 'text'; }
      else if (tag === 'example') { out.examples.push(rest ? [rest] : []); mode = 'example'; }
      continue;
    }
    if (mode === 'example') out.examples[out.examples.length - 1].push(line);
    else out.text.push(line);
  }
  out.text = out.text.join('\n').trim();
  return out;
}

function generateDocs(src, file = 'main.njs') {
  const ast = parse(src);
  const res = typecheck(ast, src, { collect: true });
  const tc = res.checker;
  const anyExported = ast.some((s) => s.exported);
  const items = ast.filter((s) => ['FnDecl', 'TypeAlias', 'Enum', 'VarDecl', 'DeclareFn'].includes(s.type)
    && (anyExported ? s.exported : true) && (s.type !== 'VarDecl' || typeof s.target === 'string'));
  const lines = [`# ${file} の API`, ''];
  if (!anyExported) lines.push('(export がないので、すべての宣言を載せています)', '');
  if (items.length > 1) {
    for (const s of items) lines.push(`- [\`${s.name || s.target}\`](#${String(s.name || s.target).toLowerCase()})`);
    lines.push('');
  }
  for (const s of items) {
    const name = s.name || s.target;
    const d = parseDoc(s.doc);
    lines.push(`## ${name}`, '');
    let sig;
    if (s.type === 'FnDecl' || s.type === 'DeclareFn') {
      const info = tc.lookup(name);
      const ft = prune(info.scheme ? info.scheme.t : info.t);
      const ret = s.async && prune(ft.ret).k === 'promise' ? ft.ret : ft.ret;
      const gens = [...new Set([...freeVars(ft)].map((v) => v.name).filter(Boolean))];
      const ps = s.params.map((p, i) => `${p.rest ? '...' : ''}${p.name}${p.def ? '?' : ''}: ${typeStr(p.rest ? ft.rest : ft.params[i])}`);
      sig = `${s.async ? 'async ' : ''}fn ${name}${gens.length ? `<${gens.join(', ')}>` : ''}(${ps.join(', ')}): ${typeStr(ret)}`;
      lines.push('```neojs', sig, '```', '');
      if (d.text) lines.push(d.text, '');
      if (s.params.length) {
        lines.push('| 引数 | 型 | 説明 |', '|---|---|---|');
        s.params.forEach((p, i) => lines.push(`| \`${p.name}\` | \`${typeStr(p.rest ? ft.rest : ft.params[i]).replace(/\|/g, '\\|')}\` | ${d.params.get(p.name) || ''} |`));
        lines.push('');
      }
      lines.push(`**戻り値**: \`${typeStr(ret)}\`${d.returns ? ` — ${d.returns}` : ''}`, '');
    } else if (s.type === 'VarDecl') {
      const info = tc.lookup(name);
      lines.push('```neojs', `${s.kind} ${name}: ${typeStr(info ? info.t : PRIM.any)}`, '```', '');
      if (d.text) lines.push(d.text, '');
    } else {
      lines.push('```neojs', src.slice(s.s, s.e), '```', '');
      if (d.text) lines.push(d.text, '');
    }
    const dep = (s.decorators || []).find((x) => x.name === 'deprecated');
    if (dep) lines.push(`> **非推奨**${dep.arg ? `: ${dep.arg}` : ''}`, '');
    for (const ex of d.examples) lines.push('**例**', '', '```neojs', ...ex, '```', '');
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n');
}

// ═════════════════════════ 10. エディタ用の解析と LSP サーバー ═════════════════════════
// analyze: 1つのファイルを解析して、エラー・型・参照・宣言をまとめて返す(LSP とプレイグラウンドで使う)
function analyze(src, { resolveModule } = {}) {
  let ast;
  try {
    ast = parse(src);
  } catch (e) {
    if (!(e instanceof NeoSyntaxError)) throw e;
    return { ok: false, diagnostics: [{ s: e.s, e: e.e, msg: e.raw, severity: 'error' }], info: null };
  }
  const r = typecheck(ast, src, { collect: true, resolveModule });
  const diagnostics = [
    ...r.errors.map((x) => ({ ...x, severity: 'error' })),
    ...r.warnings.map((x) => ({ ...x, severity: 'warning' })),
  ];
  return { ok: true, ast, diagnostics, info: r.info, checker: r.checker, exports: r.exports };
}

// 位置にある「いちばん内側」の型の記録
function typeAt(an, off) {
  let best = null;
  if (!an || !an.info) return null;   // 構文エラーで解析できなかったとき
  for (const x of an.info.types) {
    if (x.s <= off && off <= x.e && (!best || x.e - x.s < best.e - best.s)) best = x;
  }
  return best;
}
// 位置にある参照(か宣言そのもの)が指している宣言
function declAt(an, off) {
  if (!an || !an.info) return null;
  for (const r of an.info.refs) if (r.s <= off && off <= r.e) return r.decl;
  for (const d of an.info.decls) if (d.s <= off && off <= d.e) return { s: d.s, e: d.e, name: d.name, kind: d.kind, doc: d.doc };
  return null;
}
const sameDecl = (a, b) => a && b && a.s === b.s && a.e === b.e;
function referencesOf(an, decl) {
  if (!an || !an.info || !decl) return [];
  const out = [{ s: decl.s, e: decl.e }];
  for (const r of an.info.refs) if (sameDecl(r.decl, decl) && !out.some((x) => x.s === r.s)) out.push({ s: r.s, e: r.e });
  return out;
}
function hoverAt(an, src, off) {
  const decl = declAt(an, off);
  const t = typeAt(an, off);
  let type = t ? typeStr(t.t) : null;
  if (!type && decl) {
    const d = an.info.decls.find((x) => sameDecl(x, decl));
    if (d) type = typeStr(d.info.scheme ? d.info.scheme.t : d.info.t);
  }
  if (!type && !decl) return null;
  const name = decl ? decl.name : t ? src.slice(t.s, t.e) : '';
  const head = decl && decl.kind === 'type' ? `type ${name} = ${type}` : `${name}: ${type}`;
  const doc = decl && decl.doc ? '\n\n' + parseDoc(decl.doc).text : '';
  return { text: '```neojs\n' + head + '\n```' + doc, range: t || decl };
}
// 補完の候補
function completionsAt(src, off, last) {
  // 入力中の名前を飛ばして、直前が . か ?. ならメンバーの候補
  let i = off;
  while (i > 0 && /[\p{L}\p{N}_$]/u.test(src[i - 1])) i--;
  const prefix = src.slice(i, off);
  const dot = src[i - 1] === '.' ? (src[i - 2] === '?' ? i - 2 : i - 1) : -1;
  if (dot >= 0) {
    // 書きかけで解析できないこともあるので、仮の名前を入れて解析する
    const patched = src.slice(0, i) + '__c' + src.slice(off);
    let an = analyze(patched);
    if (!an.ok) an = last && last.ok ? last : null;
    if (!an) return [];
    let best = null;
    for (const x of an.info.types) if (x.e === dot && (!best || x.e - x.s < best.e - best.s)) best = x;
    if (!best) return [];
    return memberCandidates(best.t).filter((c) => c.label.startsWith(prefix));
  }
  const an = (() => { const a = analyze(src); return a.ok ? a : last; })();
  const out = new Map();
  if (an && an.ok) {
    for (const d of an.info.decls) {
      if (d.s > off && !['function', 'type', 'enum'].includes(d.kind)) continue;
      out.set(d.name, { label: d.name, kind: d.kind, detail: typeStr(d.info.scheme ? d.info.scheme.t : d.info.t) });
    }
  }
  for (const n of Object.keys(BUILTINS)) if (!out.has(n)) out.set(n, { label: n, kind: 'function', detail: BUILTINS[n] });
  for (const n of [...VALIDATORS, 'parallel']) out.set(n, { label: n, kind: 'function' });
  for (const k of [...KEYWORDS, 'type', 'when', 'test', 'with', 'is', 'as', 'env', 'html', 'sql']) if (!out.has(k)) out.set(k, { label: k, kind: 'keyword' });
  return [...out.values()].filter((c) => c.label.startsWith(prefix) && c.label !== prefix);
}
function memberCandidates(t) {
  t = prune(t);
  if (hasNull(t)) t = prune(stripNull(t));
  const fromTable = (tbl) => Object.keys(tbl).map((k) => ({ label: k, kind: tbl[k].includes('=>') ? 'method' : 'property', detail: tbl[k] }));
  switch (t.k) {
    case 'object': {
      const out = [...t.fields].map(([n, f]) => ({ label: n, kind: 'property', detail: typeStr(f.t) }));
      if (t.derives) for (const d of t.derives) out.push({ label: DERIVES[d].method, kind: 'method', detail: `@derive(${d})` });
      return out;
    }
    case 'array': return fromTable(ARRAY_MEMBERS);
    case 'string': return fromTable(STRING_MEMBERS);
    case 'lit': return t.base === 'string' ? fromTable(STRING_MEMBERS) : t.base === 'number' ? fromTable(NUMBER_MEMBERS) : [];
    case 'number': return fromTable(NUMBER_MEMBERS);
    case 'promise': return fromTable(PROMISE_MEMBERS);
    case 'union': {
      const lists = t.ts.map((m) => memberCandidates(m));
      return lists[0] ? lists[0].filter((c) => lists.every((l) => l.some((x) => x.label === c.label))) : [];
    }
  }
  return [];
}

function startLsp() {
  const fs = require('fs'), path = require('path'), url = require('url');
  const docs = new Map();      // uri → { text, an, deps }
  const depCache = new Map();  // 依存ファイルの解析結果(中身が同じなら使い回す)
  const timers = new Map();
  let buf = Buffer.alloc(0);
  const send = (msg) => {
    const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...msg }), 'utf8');
    process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
    process.stdout.write(body);
  };
  const lineStarts = (text) => { const ls = [0]; for (let i = 0; i < text.length; i++) if (text[i] === '\n') ls.push(i + 1); return ls; };
  const toPos = (text, off) => {
    const ls = lineStarts(text);
    let lo = 0, hi = ls.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (ls[mid] <= off) lo = mid; else hi = mid - 1; }
    return { line: lo, character: off - ls[lo] };
  };
  const toOff = (text, pos) => { const ls = lineStarts(text); return Math.min(text.length, (ls[pos.line] ?? text.length) + pos.character); };
  const range = (text, s, e) => ({ start: toPos(text, Math.max(0, s)), end: toPos(text, Math.max(0, Math.max(e, s + 1))) });
  const filePath = (uri) => { try { return uri.startsWith('file:') ? url.fileURLToPath(uri) : null; } catch { return null; } };

  // import "./x.njs" の型を、開いているファイルかディスクから読む
  const resolverFor = (uri, seen = new Set()) => (spec) => {
    const base = filePath(uri);
    if (!base || !/^\.\.?\//.test(spec)) return null;
    let p = path.resolve(path.dirname(base), spec);
    if (!p.endsWith('.njs') && fs.existsSync(p + '.njs')) p += '.njs';
    if (seen.has(p)) return { error: 'import が循環しています' };
    const depUri = url.pathToFileURL(p).href;
    const text = docs.get(depUri)?.text ?? (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);
    if (text == null) return { error: `ファイル ${spec} が見つかりません` };
    const hit = depCache.get(p);
    if (hit && hit.text === text) return hit.exports;
    const an = analyze(text, { resolveModule: resolverFor(depUri, new Set([...seen, p])) });
    const exports = an.ok ? an.exports : { error: `${spec} に構文エラーがあります` };
    depCache.set(p, { text, exports });
    return exports;
  };

  // 入力が落ち着いてから解析する(打つたびに全部を解析し直さない)
  const schedule = (uri, ms = 120) => {
    clearTimeout(timers.get(uri));
    timers.set(uri, setTimeout(() => { timers.delete(uri); if (docs.has(uri)) refresh(uri); }, ms));
  };
  const refresh = (uri) => {
    const d = docs.get(uri);
    const deps = new Set();
    const base = resolverFor(uri);
    const an = analyze(d.text, { resolveModule: (spec) => { const r = base(spec); const fp = filePath(uri); if (fp && /^\.\.?\//.test(spec)) { let p = path.resolve(path.dirname(fp), spec); if (!p.endsWith('.njs')) p += '.njs'; deps.add(p); } return r; } });
    d.deps = deps;
    if (an.ok) d.last = an;
    d.an = an;
    send({
      method: 'textDocument/publishDiagnostics',
      params: {
        uri,
        diagnostics: an.diagnostics.map((x) => ({
          range: range(d.text, x.s, x.e),
          severity: x.severity === 'error' ? 1 : 2,
          source: 'NeoJavascript',
          message: x.msg + (x.cause ? `\n原因: ${x.cause}` : '') + (x.hints && x.hints.length ? `\n修正候補: ${x.hints.join(' / ')}` : ''),
        })),
      },
    });
  };

  const handlers = {
    initialize: () => ({
      capabilities: {
        textDocumentSync: 1,
        hoverProvider: true,
        completionProvider: { triggerCharacters: ['.'] },
        definitionProvider: true,
        referencesProvider: true,
        renameProvider: true,
        codeActionProvider: true,
        documentFormattingProvider: true,
        documentSymbolProvider: true,
      },
      serverInfo: { name: 'NeoJavascript', version: NEOJS_VERSION },
    }),
    shutdown: () => null,
    'textDocument/hover': ({ textDocument, position }) => {
      const d = docs.get(textDocument.uri);
      const an = d && (d.an.ok ? d.an : d.last);
      if (!an) return null;
      const h = hoverAt(an, d.text, toOff(d.text, position));
      return h && { contents: { kind: 'markdown', value: h.text }, range: range(d.text, h.range.s, h.range.e) };
    },
    'textDocument/completion': ({ textDocument, position }) => {
      const d = docs.get(textDocument.uri);
      if (!d) return [];
      const KIND = { function: 3, method: 2, property: 10, keyword: 14, type: 22, enum: 13, parameter: 6, let: 6, const: 21, variable: 6 };
      return completionsAt(d.text, toOff(d.text, position), d.last).map((c) => ({ label: c.label, kind: KIND[c.kind] ?? 6, detail: c.detail }));
    },
    'textDocument/definition': ({ textDocument, position }) => {
      const d = docs.get(textDocument.uri);
      const an = d && (d.an.ok ? d.an : d.last);
      const decl = an && declAt(an, toOff(d.text, position));
      return decl ? { uri: textDocument.uri, range: range(d.text, decl.s, decl.e) } : null;
    },
    'textDocument/references': ({ textDocument, position }) => {
      const d = docs.get(textDocument.uri);
      const an = d && (d.an.ok ? d.an : d.last);
      const decl = an && declAt(an, toOff(d.text, position));
      return decl ? referencesOf(an, decl).map((r) => ({ uri: textDocument.uri, range: range(d.text, r.s, r.e) })) : [];
    },
    'textDocument/rename': ({ textDocument, position, newName }) => {
      const d = docs.get(textDocument.uri);
      const an = d && (d.an.ok ? d.an : d.last);
      const decl = an && declAt(an, toOff(d.text, position));
      if (!decl) return null;
      if (!/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(newName) || KEYWORDS.has(newName)) throw { code: -32602, message: `${newName} は名前に使えません` };
      return { changes: { [textDocument.uri]: referencesOf(an, decl).map((r) => ({ range: range(d.text, r.s, r.e), newText: newName })) } };
    },
    'textDocument/codeAction': ({ textDocument, range: rg }) => {
      const d = docs.get(textDocument.uri);
      if (!d || !d.an) return [];
      const s = toOff(d.text, rg.start), e = toOff(d.text, rg.end);
      const out = [];
      for (const x of d.an.diagnostics) {
        if (x.e < s || x.s > e) continue;
        for (const f of x.fixes || []) {
          out.push({
            title: `修正: ${f.label}`,
            kind: 'quickfix',
            edit: { changes: { [textDocument.uri]: [{ range: range(d.text, f.s, f.e === f.s ? f.s : f.e), newText: f.text }] } },
          });
        }
      }
      return out;
    },
    'textDocument/formatting': ({ textDocument }) => {
      const d = docs.get(textDocument.uri);
      if (!d) return [];
      let out;
      try { out = formatChecked(d.text); } catch { return []; }
      return out === d.text ? [] : [{ range: { start: { line: 0, character: 0 }, end: toPos(d.text, d.text.length) }, newText: out }];
    },
    'textDocument/documentSymbol': ({ textDocument }) => {
      const d = docs.get(textDocument.uri);
      const an = d && (d.an.ok ? d.an : d.last);
      if (!an) return [];
      const KIND = { FnDecl: 12, TypeAlias: 23, Enum: 10, VarDecl: 13, Test: 12 };
      return an.ast.filter((s) => KIND[s.type] && (s.type !== 'VarDecl' || typeof s.target === 'string')).map((s) => ({
        name: s.type === 'Test' ? `test "${s.name}"` : s.name || s.target,
        kind: KIND[s.type],
        range: range(d.text, s.s, s.e),
        selectionRange: range(d.text, s.nameS ?? s.s, s.nameE ?? s.e),
      }));
    },
  };
  const notifications = {
    'textDocument/didOpen': ({ textDocument }) => { docs.set(textDocument.uri, { text: textDocument.text }); refresh(textDocument.uri); },
    'textDocument/didChange': ({ textDocument, contentChanges }) => {
      const d = docs.get(textDocument.uri);
      if (!d) return;
      d.text = contentChanges[contentChanges.length - 1].text;
      schedule(textDocument.uri);
      // このファイルを import している、開いているファイルも更新する
      const me = filePath(textDocument.uri);
      if (me) {
        depCache.delete(me);
        for (const [u, other] of docs) if (u !== textDocument.uri && other.deps && other.deps.has(me)) schedule(u, 300);
      }
    },
    'textDocument/didClose': ({ textDocument }) => {
      docs.delete(textDocument.uri);
      send({ method: 'textDocument/publishDiagnostics', params: { uri: textDocument.uri, diagnostics: [] } });
    },
    exit: () => process.exit(0),
  };

  const handle = (msg) => {
    if (msg.id !== undefined && msg.method) {
      const h = handlers[msg.method];
      if (!h) return send({ id: msg.id, error: { code: -32601, message: `未対応: ${msg.method}` } });
      try { send({ id: msg.id, result: h(msg.params || {}) ?? null }); }
      catch (e) { send({ id: msg.id, error: { code: e.code || -32603, message: e.message || String(e) } }); }
    } else if (msg.method && notifications[msg.method]) {
      try { notifications[msg.method](msg.params || {}); } catch (e) { process.stderr.write(String(e && e.stack || e) + '\n'); }
    }
  };
  process.stdin.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      const sep = buf.indexOf('\r\n\r\n');
      if (sep < 0) return;
      const m = buf.slice(0, sep).toString().match(/Content-Length: (\d+)/i);
      const len = m ? Number(m[1]) : 0;
      if (buf.length < sep + 4 + len) return;
      const body = buf.slice(sep + 4, sep + 4 + len).toString('utf8');
      buf = buf.slice(sep + 4 + len);
      try { handle(JSON.parse(body)); } catch (e) { process.stderr.write(String(e && e.stack || e) + '\n'); }
    }
  });
}

// ═════════════════════════ 11. 複数ファイル・増分チェック・CLI ═════════════════════════
// 型チェックの結果をファイルごとに覚えておく(--watch・LSP 用)。
// 中身が同じで、import しているファイルの「公開している型」も同じなら、チェックし直さない。
class ProjectCache {
  constructor() { this.entries = new Map(); this.checked = new Set(); }
}
function exportSignature(exports) {
  const v = [...exports.values].map(([n, i]) => `${n}:${typeStr(i.scheme ? i.scheme.t : i.t)}`);
  const t = [...exports.types].map(([n, i]) => `@${n}:${i.params ? i.params.join(',') : typeStr(i.t)}`);
  return [...v, ...t].sort().join(';');
}

// エントリーのファイルから import "./x.njs" をたどって型チェックし、1つの JavaScript にまとめる
function buildProject(entry, { check = true, tests = false, cache = null, coverage = false, marks = false, strict = false, secure = false, deterministic = false } = {}) {
  const fs = require('fs'), path = require('path');
  const mods = new Map();
  const order = [];
  const stack = [];
  const withFile = (err, file, src) => { err.file = file; err.src = src; return err; };
  let checked = 0;

  function load(abs) {
    if (mods.has(abs)) return mods.get(abs);
    if (stack.includes(abs)) {
      throw new Error(`import が循環しています: ${[...stack.slice(stack.indexOf(abs)), abs].map((p) => path.basename(p)).join(' → ')}`);
    }
    stack.push(abs);
    const isEntry = stack.length === 1;
    const src = fs.readFileSync(abs, 'utf8');
    const key = abs + (isEntry ? '|entry' : '');
    const hit = cache && cache.entries.get(key);
    let ast = hit && hit.src === src ? hit.ast : null;
    if (!ast) {
      try { ast = parse(src); } catch (e) { throw withFile(e, abs, src); }
    }
    const deps = new Map();
    for (const s of ast) {
      if (s.type !== 'Import' || !/^\.\.?\//.test(s.spec)) continue;
      let p = path.resolve(path.dirname(abs), s.spec);
      if (!p.endsWith('.njs') && fs.existsSync(p + '.njs')) p += '.njs';
      if (!p.endsWith('.njs')) continue;   // ./x.js などは普通の JavaScript として require する
      if (!fs.existsSync(p)) throw withFile(new NeoSyntaxError(lineCol(src, s.specS).line, `ファイル ${s.spec} が見つかりません`, s.specS, s.specE), abs, src);
      deps.set(s.spec, p);
      load(p);
    }
    const depsSig = [...deps.values()].map((p) => mods.get(p).sig).join('|');
    let warnings = [], exports = { values: new Map(), types: new Map() }, sig = '';
    if (hit && hit.src === src && hit.depsSig === depsSig && hit.isEntry === isEntry && hit.check === check) {
      ({ warnings, exports, sig } = hit);   // 前回の結果をそのまま使う
    } else if (check) {
      try {
        ({ warnings, exports } = typecheck(ast, src, {
          module: !isEntry,
          strict, secure, deterministic,
          resolveModule: (spec) => (deps.has(spec) ? mods.get(deps.get(spec)).exports : null),
        }));
      } catch (e) { if (cache) { cache.entries.delete(key); cache.checked.add(abs); } throw withFile(e, abs, src); }
      sig = exportSignature(exports);
      checked++;
      if (cache) { cache.checked.add(abs); cache.entries.set(key, { src, ast, depsSig, isEntry, check, warnings, exports, sig }); }
    }
    const id = path.relative(path.dirname(path.resolve(entry)), abs) || path.basename(abs);
    const mod = { abs, id, src, ast, deps, exports, warnings, isEntry, sig };
    mods.set(abs, mod);
    order.push(mod);
    stack.pop();
    return mod;
  }

  const entryMod = load(path.resolve(entry));
  const warnings = order.flatMap((m) => m.warnings.map((w) => ({ ...w, file: m.abs, src: m.src })));
  const rel = (m) => path.relative(process.cwd(), m.abs) || path.basename(m.abs);
  const covs = [];
  const gen = (m, extra) => {
    // カバレッジはテストを書いたファイル以外(と、テストの中以外)を数える
    const cov = coverage ? { key: rel(m), s: [], b: [], f: [] } : null;
    if (cov) covs.push(cov);
    return generate(m.ast, { src: m.src, file: rel(m), coverage: cov, marks, fileIndex: order.indexOf(m), ...extra });
  };
  let js;
  if (order.length === 1) js = PRELUDE + gen(entryMod, { tests });
  else {
    // 複数ファイル → モジュールごとに関数で包む
    js = PRELUDE + 'const __nodeRequire = typeof require === "function" ? require : null;\nconst __mods = {}, __cache = {};\n'
      + 'const __require = (id) => {\n  if (id in __cache) return __cache[id];\n  if (!(id in __mods)) return __nodeRequire(id);\n'
      + '  const exports = {};\n  __cache[id] = exports;\n  __mods[id](exports);\n  return exports;\n};\n';
    for (const m of order) {
      const map = JSON.stringify(Object.fromEntries([...m.deps].map(([spec, abs]) => [spec, mods.get(abs).id])));
      const body = gen(m, { module: !m.isEntry, modId: m.id + ':', tests: tests && m.isEntry }).replace(/^/gm, '  ').trimEnd();
      if (m.isEntry) js += `{\n  const require = (s) => __require(${map}[s] ?? s);\n${body}\n}\n`;
      else js += `__mods[${JSON.stringify(m.id)}] = (exports) => {\n  const require = (s) => __require(${map}[s] ?? s);\n${body}\n};\n`;
    }
  }
  const files = order.map((m) => ({ file: rel(m), src: m.src }));
  const out = { js, warnings, checked, total: order.length, coverage: covs, files };
  if (marks) Object.assign(out, stripMarks(js, files));
  return out;
}

// 行の印を取り除いて「生成した行 → .njs の行」の対応表を作る
function stripMarks(js, files) {
  const lines = js.split('\n'), map = [];
  let cur = null;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/\/\*@NJS(\d+):(\d+)\*\//);
    if (m) { cur = { file: files[+m[1]].file, line: +m[2] }; lines[i] = lines[i].replace(/\/\*@NJS\d+:\d+\*\//g, ''); }
    map.push(cur);
  }
  return { js: lines.join('\n'), lineMap: map };
}
// ソースマップ(行単位)
function sourceMap(lineMap, files) {
  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const vlq = (n) => {
    let v = n < 0 ? (-n << 1) | 1 : n << 1, out = '';
    do { let d = v & 31; v >>>= 5; if (v) d |= 32; out += B64[d]; } while (v);
    return out;
  };
  const idx = new Map(files.map((f, i) => [f.file, i]));
  let ps = 0, pl = 0;
  const mappings = lineMap.map((m) => {
    if (!m) return '';
    const s = idx.get(m.file), l = m.line - 1;
    const seg = vlq(0) + vlq(s - ps) + vlq(l - pl) + vlq(0);
    ps = s; pl = l;
    return seg;
  }).join(';');
  return { version: 3, sources: files.map((f) => f.file), sourcesContent: files.map((f) => f.src), names: [], mappings };
}

const NEOJS_VERSION = '0.2.0';
const USAGE = `使い方:
  node neojs.js <ファイル.njs>              型チェックして実行
  node neojs.js <ファイル.njs> --check      型チェックだけ
  node neojs.js <ファイルかフォルダ> --watch   保存するたびに型チェック
  node neojs.js <ファイル.njs> --emit [--sourcemap]   変換後の JavaScript を表示
  node neojs.js <ファイル.njs> --no-check   型チェックをせずに実行
  node neojs.js [ファイルかフォルダ] --test [--coverage]   test "..." { } を実行
  node neojs.js <ファイルかフォルダ> --format [--write|--check]   整形(--write で上書き、--check は確認だけ)
  node neojs.js <ファイル.njs> --doc        /// のコメントから API ドキュメント(Markdown)
  node neojs.js [ファイルかフォルダ] --audit   セキュリティ監査
  node neojs.js [フォルダ] --deps            依存パッケージの監査
  node neojs.js <ファイル.njs> --api-check [--save]   公開 API の互換性チェック
  --strict / --secure / --deterministic で保証レベル(ファイルに // neojs: strict などと書いても同じ。audited もあり)
  node neojs.js --lsp                        エディタ用の Language Server
  node neojs.js --version                    バージョンを表示`;

// フォルダなら中の .njs を全部(node_modules は除く)
function njsFiles(target) {
  const fs = require('fs'), path = require('path');
  if (!fs.statSync(target).isDirectory()) return [target];
  const out = [];
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name.startsWith('.')) continue;
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.name.endsWith('.njs')) out.push(p);
    }
  };
  walk(target);
  return out.sort();
}

const relPath = (f) => { const path = require('path'); return path.relative(process.cwd(), f) || f; };
function reportError(e) {
  if (e instanceof NeoSyntaxError) {
    console.error('構文エラー: ' + formatError(e.src, { s: e.s, e: e.e, msg: e.raw }, relPath(e.file)));
    return true;
  }
  if (e instanceof NeoTypeError) {
    for (const w of e.warnings) console.error('警告: ' + formatError(e.src, w, relPath(e.file)) + '\n');
    console.error(`型エラーが ${e.errors.length} 件あります\n\n` + e.errors.map((x) => formatError(e.src, x, relPath(e.file))).join('\n\n'));
    return true;
  }
  if (e && /import が循環/.test(e.message)) { console.error('エラー: ' + e.message); return true; }
  return false;
}
// 実行。実行時のエラーは .njs のどの行で起きたかを示す
async function runJs(result, f) {
  const path = require('path');
  const req = require('module').createRequire(path.resolve(f));
  delete globalThis.__neoMain;
  const show = (e) => {
    console.error(`実行時エラー: ${e && e.message || e}`);
    const where = e && e.loc ? null : locateError(e, result);
    if (e && e.loc) console.error(`  場所: ${e.loc}`);
    else if (where) {
      const text = (result.files.find((x) => x.file === where.file)?.src.split('\n')[where.line - 1] ?? '').trim();
      console.error(`  場所: ${where.file}:${where.line}\n  ${where.line} | ${text}`);
    }
    process.exitCode = 1;
  };
  try {
    new Function('require', result.js)(req);
    if (globalThis.__neoMain) return await globalThis.__neoMain;
  } catch (e) { show(e); }
  return null;
}
function locateError(e, result) {
  if (!result.lineMap || !e || !e.stack) return null;
  const preludeLines = PRELUDE.split('\n').length - 1;
  for (const m of e.stack.matchAll(/<anonymous>:(\d+):\d+/g)) {
    const idx = Number(m[1]) - 3;   // new Function が前に2行足すため
    if (idx >= preludeLines && result.lineMap[idx]) return result.lineMap[idx];
  }
  return null;
}

// カバレッジの集計
function coverageReport(covs) {
  const run = globalThis.__neoCov || {};
  let sT = 0, sH = 0, bT = 0, bH = 0, fT = 0, fH = 0;
  const missed = [];
  for (const c of covs) {
    const r = run[c.key] || { s: {}, b: {}, f: {} };
    const lines = new Set();
    c.s.forEach((x, i) => { sT++; if (r.s[i]) sH++; else if (x.line) lines.add(x.line); });
    c.b.forEach((x, i) => { for (let a = 0; a < x.arms; a++) { bT++; if (r.b[i] && r.b[i][a]) bH++; } });
    c.f.forEach((x, i) => { fT++; if (r.f[i]) fH++; else if (x.line) lines.add(x.line); });
    if (lines.size) missed.push(`${c.key}: ${[...lines].sort((a, b) => a - b).join(', ')}`);
  }
  const pct = (h, t) => (t ? `${Math.floor((h / t) * 100)}%`.padEnd(5) + ` (${h}/${t})` : '-');
  return ['', 'カバレッジ:', `  文:     ${pct(sH, sT)}`, `  分岐:   ${pct(bH, bT)}`, `  関数:   ${pct(fH, fT)}`,
    ...(missed.length ? ['  実行されなかった行:', ...missed.map((m) => '    ' + m)] : [])].join('\n');
}

// セキュリティ監査: 機密情報・any・未検証のデータ・危ない HTML/SQL・処理していない Result・外部関数
const AUDIT_GROUPS = [
  ['secret-field', '機密情報が secret<T> になっていない'],
  ['sql-string', '文字列で組み立てた SQL'],
  ['result', '処理していない Result'],
  ['as', '実行時に確かめない型の決めつけ(as)'],
  ['any', 'any の使用'],
  ['untyped-import', '型のない外部モジュール'],
  ['external', 'declare で型を付けた外部関数'],
  ['unsafe', 'unsafe ブロック'],
  ['unsafe-call', '危険な関数の呼び出し'],
  ['reveal', 'secret の中身の取り出し(reveal)'],
  ['declassify', 'reveal した値の持ち出し(declassify)'],
  ['nonnull', '! による null でないことの断言'],
  ['race', 'await の後での外の状態の書き換え(競合の可能性)'],
  ['capability-grant', '許可している権限(capability)'],
  ['capability', '権限を使う処理'],
];
// 保証の範囲(誤解のないように、保証しないことも書く)
const GUARANTEE = `保証の範囲(strict / secure / audited)
  型チェックを通ったコードについて、次のことを確かめています:
    - 型の食い違いがない / 外から来た値(unknown・untrusted)を検証せずに使っていない
    - secret<T> の値が文字列・ログ・HTML・SQL に出ない
    - (secure)as による型の決めつけ・型のない外部モジュール・宣言していない権限の使用がない
    - (audited)警告と、監査で「要対応」「確認」の指摘がすべて解消されている
  次のことは保証していません:
    - unsafe { } の中、@unsafe の関数、declare で書いた外部の型が実際の動きと合っているか
    - JavaScript のライブラリ・npm パッケージ・実行環境・標準ライブラリ自体の不具合
    - プログラムの論理的な誤り(権限の範囲の設定ミスなど)
  「監査済み」は「脆弱性がない」という意味ではありません。`;
function auditMode(target, strict, secure) {
  const fs = require('fs');
  const files = njsFiles(target);
  const found = [];
  let errors = 0;
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    let r;
    try { r = typecheck(parse(src), src, { audit: true, strict, secure }); } catch (e) {
      if (e instanceof NeoSyntaxError) { e.src = src; e.file = f; reportError(e); errors++; continue; }
      throw e;
    }
    errors += r.errors.length;
    for (const x of r.audit) found.push({ ...x, file: relPath(f), line: x.line });
  }
  console.log(`セキュリティ監査: ${files.length} ファイル${errors ? `(型エラー ${errors} 件。先に直してください)` : ''}\n`);
  const mark = { high: '要対応', medium: '確認', info: '参考' };
  for (const [kind, title] of AUDIT_GROUPS) {
    const xs = found.filter((x) => x.kind === kind);
    if (!xs.length) continue;
    console.log(`■ ${title}(${xs.length} 件・${mark[xs[0].level]})`);
    for (const x of xs) console.log(`  ${x.file}:${x.line}  ${x.msg}`);
    console.log('');
  }
  const high = found.filter((x) => x.level === 'high').length;
  console.log(found.length ? `要対応 ${high} 件 / 確認 ${found.filter((x) => x.level === 'medium').length} 件 / 参考 ${found.filter((x) => x.level === 'info').length} 件` : '問題は見つかりませんでした');
  console.log('\n' + GUARANTEE);
  if (high || errors) process.exitCode = 1;
}

// 依存パッケージの監査: lockfile・バージョンの固定・integrity・install script・型のない import
function depsMode(target) {
  const fs = require('fs'), path = require('path');
  const dir = fs.statSync(target).isDirectory() ? target : path.dirname(target);
  const out = [];
  const add = (level, msg) => out.push({ level, msg });
  const pkgPath = path.join(dir, 'package.json'), lockPath = path.join(dir, 'package-lock.json');
  const pkg = fs.existsSync(pkgPath) ? JSON.parse(fs.readFileSync(pkgPath, 'utf8')) : null;
  const lock = fs.existsSync(lockPath) ? JSON.parse(fs.readFileSync(lockPath, 'utf8')) : null;
  const deps = pkg ? { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) } : {};
  if (!pkg) add('info', 'package.json がありません(npm パッケージを使っていなければ問題ありません)');
  else if (!lock && Object.keys(deps).length) add('high', 'package-lock.json がありません。npm install で作り、バージョンを固定してください');
  for (const [n, v] of Object.entries(deps)) {
    if (/^[\^~*>]|^latest$|x/i.test(v)) add('medium', `${n}@${v}: バージョンが固定されていません(lockfile で固定されていても、範囲指定は更新時に変わります)`);
    if (/^(git|http|file:|github:)/.test(v)) add('high', `${n}@${v}: レジストリ以外から取得しています`);
  }
  if (lock && lock.packages) {
    for (const [p, info] of Object.entries(lock.packages)) {
      if (!p) continue;
      const name = p.replace(/^.*node_modules\//, '');
      if (info.hasInstallScript) add('high', `${name}: install script があります(インストール時にコードが実行されます)`);
      if (!info.link && !info.integrity) add('medium', `${name}: integrity(ハッシュ)がありません`);
      if (info.resolved && !/^https:\/\/registry\.npmjs\.org\//.test(info.resolved)) add('medium', `${name}: 公式レジストリ以外から取得しています(${info.resolved})`);
    }
  }
  // .njs から読み込んでいるもの
  for (const f of njsFiles(fs.statSync(target).isDirectory() ? target : target)) {
    const src = fs.readFileSync(f, 'utf8');
    let ast;
    try { ast = parse(src); } catch (e) { continue; }
    const declared = new Set(ast.filter((s) => s.type === 'DeclareModule').map((s) => s.name));
    for (const s of ast.filter((x) => x.type === 'Import' && !/^(\.|neo:)/.test(x.spec))) {
      const base = s.spec.startsWith('@') ? s.spec.split('/').slice(0, 2).join('/') : s.spec.split('/')[0];
      const builtin = require('module').builtinModules.includes(base.replace(/^node:/, ''));
      if (!builtin && pkg && !(base in deps)) add('high', `${relPath(f)}: "${s.spec}" が package.json にありません`);
      if (!declared.has(s.spec)) add('medium', `${relPath(f)}: "${s.spec}" に型がありません(declare module で型と権限を書くと安全です)`);
    }
  }
  const mark = { high: '要対応', medium: '確認', info: '参考' };
  console.log(`依存パッケージの監査: ${relPath(dir) || '.'}\n`);
  for (const lv of ['high', 'medium', 'info']) for (const x of out.filter((y) => y.level === lv)) console.log(`  [${mark[lv]}] ${x.msg}`);
  console.log(out.length ? '' : '  問題は見つかりませんでした');
  console.log('脆弱性データベースとの照合は npm audit で行ってください(このコマンドはネットワークを使いません)。');
  if (out.some((x) => x.level === 'high')) process.exitCode = 1;
}

// 公開 API の互換性チェック: 前回保存した API と比べて、壊れた変更を見つける
function apiDescribe(file) {
  const fs = require('fs');
  const src = fs.readFileSync(file, 'utf8');
  const r = typecheck(parse(src), src, {});
  const expand = (t) => { const c = { ...prune(t) }; delete c.name; delete c.aliasArgs; return typeStr(c); };
  const out = {};
  for (const [n, i] of r.exports.values) out[n] = typeStr(i.scheme ? i.scheme.t : i.t);
  for (const [n, i] of r.exports.types) out['type ' + n] = i.params && i.params.length ? `<${i.params.join(', ')}> ${src.slice(i.ast.s, i.ast.e)}` : expand(i.t);
  return out;
}
function apiCheckMode(file, save) {
  const fs = require('fs');
  const store = file.replace(/\.njs$/, '') + '.api.json';
  const now = apiDescribe(file);
  if (save || !fs.existsSync(store)) {
    fs.writeFileSync(store, JSON.stringify(now, null, 2) + '\n');
    console.log(`公開 API を保存しました: ${relPath(store)}(${Object.keys(now).length} 個)`);
    return;
  }
  const before = JSON.parse(fs.readFileSync(store, 'utf8'));
  let breaking = 0;
  for (const [n, d] of Object.entries(before)) {
    if (!(n in now)) { breaking++; console.log(`✗ 削除: ${n}`); }
    else if (now[n] !== d) { breaking++; console.log(`✗ 変更: ${n}\n    前: ${d}\n    今: ${now[n]}`); }
  }
  for (const n of Object.keys(now)) if (!(n in before)) console.log(`+ 追加: ${n}: ${now[n]}`);
  console.log(breaking ? `\n互換性のない変更が ${breaking} 件あります(意図した変更なら --api-check --save で更新)` : '互換性のない変更はありません');
  if (breaking) process.exitCode = 1;
}

// 保存するたびに型チェックする
function watchMode(target) {
  const fs = require('fs'), path = require('path');
  const cache = new ProjectCache();
  const isDir = fs.statSync(target).isDirectory();
  const run = () => {
    const files = isDir ? njsFiles(target) : [target];
    cache.checked = new Set();
    let ok = 0;
    const t0 = Date.now();
    console.log(`\n[NeoJavascript] ${isDir ? relPath(target) + '/' : relPath(target)}  ${new Date().toLocaleTimeString()}`);
    for (const f of files) {
      try {
        const r = buildProject(f, { cache });
        ok++;
        for (const w of r.warnings) console.log('警告: ' + formatError(w.src, w, relPath(w.file)) + '\n');
      } catch (e) {
        console.log('');
        if (!reportError(e)) console.error(e);
      }
    }
    if (ok === files.length) console.log(`✓ 型チェック成功\n✓ 変換成功`);
    const names = [...cache.checked].map(relPath);
    console.log(`(チェックしたファイル: ${names.length ? names.join(', ') : 'なし'}・ほかは前回の結果を使用・${Date.now() - t0}ms)`);
    console.log('変更を監視しています...(Ctrl+C で終了)');
  };
  run();
  let timer = null;
  const onChange = (_, name) => {
    if (name && !String(name).endsWith('.njs')) return;
    clearTimeout(timer);
    timer = setTimeout(run, 80);
  };
  const dir = isDir ? target : path.dirname(path.resolve(target));
  try { fs.watch(dir, { recursive: true }, onChange); }
  catch {
    // recursive に対応していない環境では、時刻を見に行く
    const seen = new Map();
    setInterval(() => {
      for (const f of njsFiles(dir)) {
        const m = fs.statSync(f).mtimeMs;
        if (seen.has(f) && seen.get(f) !== m) onChange(null, f);
        seen.set(f, m);
      }
    }, 500);
  }
}

function main() {
  const path = require('path'), fs = require('fs');
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith('--'));
  if (args.includes('--lsp')) return startLsp();
  if (args.includes('--version')) { console.log(`NeoJavascript ${NEOJS_VERSION}`); return; }
  if (args.includes('--help') || (!file && !args.includes('--test'))) {
    // npm でインストールして neojs コマンドとして動かしたときは、そう表示する
    const cmd = /neojs(\.js)?$/.test(process.argv[1] || '') && !/neojs\.js$/.test(process.argv[1] || '') ? 'neojs' : 'node neojs.js';
    console.log(USAGE.split('node neojs.js').join(cmd));
    process.exit(file ? 0 : 1);
  }
  const rel = relPath;

  const strict = args.includes('--strict');
  const secure = args.includes('--secure');
  const deterministic = args.includes('--deterministic');
  if (args.includes('--watch')) return watchMode(file);
  if (args.includes('--audit')) return auditMode(file || '.', strict, secure);
  if (args.includes('--deps')) return depsMode(file || '.');
  if (args.includes('--api-check')) return apiCheckMode(file, args.includes('--save'));
  if (args.includes('--format')) {
    let changed = 0;
    for (const f of njsFiles(file)) {
      const src = fs.readFileSync(f, 'utf8');
      let out;
      try { out = formatChecked(src); } catch (e) {
        if (e instanceof NeoSyntaxError) { e.src = src; e.file = f; reportError(e); } else console.error(`${rel(f)}: ${e.message}`);
        process.exitCode = 1;
        continue;
      }
      if (args.includes('--check')) {
        if (out !== src) { changed++; console.log(`整形されていません: ${rel(f)}`); process.exitCode = 1; }
      } else if (args.includes('--write')) {
        if (out !== src) { fs.writeFileSync(f, out); changed++; console.log(`整形しました: ${rel(f)}`); }
      } else process.stdout.write(out);
    }
    if (args.includes('--check') && !changed) console.log('すべて整形済みです');
    else if (args.includes('--write') && !changed) console.log('変更はありませんでした');
    return;
  }
  if (args.includes('--doc')) {
    const src = fs.readFileSync(file, 'utf8');
    try { process.stdout.write(generateDocs(src, path.basename(file))); } catch (e) { e.src = src; e.file = file; if (!reportError(e)) throw e; process.exit(1); }
    return;
  }
  if (args.includes('--test')) {
    const files = njsFiles(file || '.').filter((f) => /^\s*test\s+["']/m.test(fs.readFileSync(f, 'utf8')));
    if (!files.length) { console.log('test "..." { } が書かれたファイルがありません'); return; }
    const coverage = args.includes('--coverage');
    (async () => {
      let pass = 0, fail = 0;
      const covs = [];
      globalThis.__neoCov = {};
      for (const f of files) {
        if (files.length > 1) console.log(`\n■ ${rel(f)}`);
        let r;
        try { r = buildProject(f, { tests: true, coverage, marks: true, strict, secure, deterministic }); } catch (e) { if (!reportError(e)) throw e; fail++; continue; }
        for (const w of r.warnings) console.error('警告: ' + formatError(w.src, w, rel(w.file)) + '\n');
        for (const c of r.coverage) { globalThis.__neoCov[c.key] = globalThis.__neoCov[c.key] || { s: {}, b: {}, f: {} }; if (!covs.some((x) => x.key === c.key)) covs.push(c); }
        const res = await runJs(r, f);
        if (res) { pass += res.pass; fail += res.fail; } else fail++;
      }
      if (files.length > 1) console.log(`\n合計: ${fail ? fail + ' 件失敗 / ' : ''}${pass} 件成功`);
      if (coverage) console.log(coverageReport(covs));
      if (fail) process.exitCode = 1;
    })();
    return;
  }

  let result;
  try {
    result = buildProject(file, { check: !args.includes('--no-check'), marks: true, strict, secure, deterministic });
  } catch (e) {
    if (reportError(e)) process.exit(1);
    if (!e.file) { console.error('エラー: ' + e.message); process.exit(1); }
    throw e;
  }
  for (const w of result.warnings) console.error('警告: ' + formatError(w.src, w, rel(w.file)) + '\n');
  if (args.includes('--check')) console.log(`型チェック OK${result.warnings.length ? `(警告 ${result.warnings.length} 件)` : ''}`);
  else if (args.includes('--emit')) {
    let js = result.js;
    if (args.includes('--sourcemap')) {
      const sm = Buffer.from(JSON.stringify(sourceMap(result.lineMap, result.files))).toString('base64');
      js += `\n//# sourceMappingURL=data:application/json;base64,${sm}\n`;
    }
    process.stdout.write(js);
  } else runJs(result, file);
}

const NeoJS = {
  tokenize, parse, typecheck, compile, compileFull, buildProject, ProjectCache, formatError, lineCol, format, formatChecked, generateDocs,
  analyze, hoverAt, completionsAt, declAt, referencesOf, typeStr, sourceMap,
  NeoSyntaxError, NeoTypeError, PRELUDE,
};
if (typeof module !== 'undefined' && module.exports) {
  module.exports = NeoJS;
  if (require.main === module) main();
} else {
  globalThis.NeoJS = NeoJS;
}
