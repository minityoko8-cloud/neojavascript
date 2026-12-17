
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
