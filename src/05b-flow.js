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
