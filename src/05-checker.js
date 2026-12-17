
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
