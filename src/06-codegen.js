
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
