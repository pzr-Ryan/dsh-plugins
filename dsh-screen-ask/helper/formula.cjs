'use strict';
/**
 * 公式解析与可读回退（UMD）：Electron 渲染进程（window.Formula）与 Node 单测（require）共用。
 * 纯逻辑，不依赖 DOM / Electron / 网络；KaTeX 的实际排版由渲染进程完成。
 * 支持：$...$、$$...$$、\\(...\\)、\\[...\\] 以及行首的 \\begin{env}...\\end{env} 展示公式。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Formula = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const GREEK = {
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η',
    theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ',
    pi: 'π', varpi: 'ϖ', rho: 'ρ', varrho: 'ϱ', sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ',
    phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
    Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ',
    Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  };
  const SYMBOLS = {
    times: '×', cdot: '·', div: '÷', pm: '±', mp: '∓', approx: '≈', sim: '∼', simeq: '≃', cong: '≅',
    propto: '∝', le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', ll: '≪', gg: '≫', equiv: '≡',
    infty: '∞', partial: '∂', nabla: '∇', sum: 'Σ', prod: 'Π', int: '∫', oint: '∮',
    to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', Leftarrow: '⇐',
    leftrightarrow: '↔', Leftrightarrow: '⇔', uparrow: '↑', downarrow: '↓',
    in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆', supset: '⊃', supseteq: '⊇', cup: '∪', cap: '∩',
    forall: '∀', exists: '∃', emptyset: '∅', varnothing: '∅', ldots: '…', dots: '…', cdots: '⋯',
    degree: '°', circ: '∘', prime: '′', hbar: 'ℏ', ell: 'ℓ', Re: 'ℜ', Im: 'ℑ',
    angle: '∠', perp: '⊥', parallel: '∥', triangle: '△',
    sin: 'sin', cos: 'cos', tan: 'tan', cot: 'cot', sec: 'sec', csc: 'csc',
    log: 'log', ln: 'ln', exp: 'exp', lim: 'lim', max: 'max', min: 'min', det: 'det', gcd: 'gcd',
  };
  const SUP = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '+': '⁺', '-': '⁻', '−': '⁻', '=': '⁼', '(': '⁽', ')': '⁾' };
  const SUB = { '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉', '+': '₊', '-': '₋', '−': '₋', '=': '₌', '(': '₍', ')': '₎' };

  function isEscaped(text, index) {
    let n = 0;
    for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) n += 1;
    return n % 2 === 1;
  }

  /** 查找未转义的结束标记；找不到返回 -1。 */
  function findUnescaped(text, from, needle) {
    let i = Math.max(0, from);
    while (i <= text.length - needle.length) {
      const idx = text.indexOf(needle, i);
      if (idx === -1) return -1;
      if (isEscaped(text, idx)) { i = idx + 1; continue; }
      return idx;
    }
    return -1;
  }

  /** 在当前行查找行内公式起始位置；返回 token 或 null。 */
  function findInlineMath(text, start) {
    if (!text || start < 0 || start >= text.length) return null;
    if (text[start] === '\\') {
      const next = text[start + 1];
      if (next !== '(' && next !== '[') return null;
      const close = next === '(' ? '\\)' : '\\]';
      const endIdx = findUnescaped(text, start + 2, close);
      if (endIdx === -1) return null;
      const tex = text.slice(start + 2, endIdx);
      if (!tex.trim()) return null;
      return { type: 'math', display: next === '[', tex: tex.trim(), raw: text.slice(start, endIdx + 2), end: endIdx + 2 };
    }
    if (text[start] !== '$') return null;
    if (start > 0 && text[start - 1] === '\\') return null;
    if (text[start + 1] === '$') {
      let i = start + 2;
      let end = -1;
      while (i < text.length - 1) {
        if (text[i] === '\\') { i += 2; continue; }
        if (text[i] === '\n') return null;
        if (text[i] === '$' && text[i + 1] === '$') { end = i; break; }
        i += 1;
      }
      if (end === -1) return null;
      const tex = text.slice(start + 2, end);
      if (!tex.trim()) return null;
      return { type: 'math', display: true, tex: tex.trim(), raw: text.slice(start, end + 2), end: end + 2 };
    }
    let i = start + 1;
    let end = -1;
    while (i < text.length) {
      const ch = text[i];
      if (ch === '\n') break;
      if (ch === '\\') { i += 2; continue; }
      if (ch === '$') {
        if (text[i + 1] === '$') { i += 2; continue; }
        end = i;
        break;
      }
      i += 1;
    }
    if (end === -1) return null;
    const tex = text.slice(start + 1, end);
    if (!tex.trim()) return null;
    const startsSpace = /^\s/.test(tex);
    const endsSpace = /\s$/.test(tex);
    const hasMathHint = /[\\^_{}=<>+\-*/]/.test(tex);
    if ((startsSpace || endsSpace) && !hasMathHint) return null;
    const after = text[end + 1];
    if (after && /[0-9]/.test(after) && !hasMathHint) return null;
    return { type: 'math', display: false, tex: tex.trim(), raw: text.slice(start, end + 1), end: end + 1 };
  }

  /** 行首是否可能开始一个展示公式块。 */
  function findDisplayMathStart(line) {
    const text = String(line == null ? '' : line);
    const m = /^(\s*)/.exec(text);
    const rest = text.slice(m ? m[1].length : 0);
    if (rest.startsWith('$$')) return { kind: '$$', opener: '$$' };
    if (rest.startsWith('\\[')) return { kind: '\\[', opener: '\\[' };
    if (rest.startsWith('\\(')) return { kind: '\\(', opener: '\\(' };
    const env = /^\\begin\{([A-Za-z*]+)\}/.exec(rest);
    if (env) return { kind: 'env', env: env[1] };
    return null;
  }

  function isDisplayMathStart(line) { return findDisplayMathStart(line) !== null; }

  /**
   * 从 lines[start] 提取展示公式块；未闭合时返回 null（让原文先显示，流式结束后再排版）。
   * 返回 { tex, nextIndex, tail, display: true }，tail 为结束标记后同一行的剩余文字。
   */
  function extractDisplayBlock(lines, start) {
    if (!Array.isArray(lines) || start < 0 || start >= lines.length) return null;
    const first = String(lines[start] == null ? '' : lines[start]);
    const info = findDisplayMathStart(first);
    if (!info) return null;
    if (info.kind === 'env') {
      const begin = '\\begin{' + info.env + '}';
      const endTag = '\\end{' + info.env + '}';
      const bIdx = first.indexOf(begin);
      if (bIdx < 0) return null;
      const sameLine = findUnescaped(first, bIdx + begin.length, endTag);
      if (sameLine >= 0) {
        const tex = first.slice(bIdx, sameLine + endTag.length).trim();
        if (!tex) return null;
        return { tex, nextIndex: start + 1, tail: first.slice(sameLine + endTag.length), display: true };
      }
      const collected = [first.slice(bIdx)];
      for (let j = start + 1; j < lines.length; j++) {
        const rawLine = String(lines[j] == null ? '' : lines[j]);
        const k = findUnescaped(rawLine, 0, endTag);
        if (k >= 0) {
          collected.push(rawLine.slice(0, k + endTag.length));
          const tex = collected.join('\n').trim();
          if (!tex) return null;
          return { tex, nextIndex: j + 1, tail: rawLine.slice(k + endTag.length), display: true };
        }
        collected.push(rawLine);
      }
      return null;
    }
    const open = info.opener;
    const close = open === '$$' ? '$$' : (open === '\\[' ? '\\]' : '\\)');
    const openPos = first.indexOf(open);
    const firstStart = openPos + open.length;
    const same = findUnescaped(first, firstStart, close);
    if (same >= 0) {
      const tex = first.slice(firstStart, same).trim();
      if (!tex) return null;
      return { tex, nextIndex: start + 1, tail: first.slice(same + close.length), display: true };
    }
    const collected = [first.slice(firstStart)];
    for (let j = start + 1; j < lines.length; j++) {
      const rawLine = String(lines[j] == null ? '' : lines[j]);
      const k = findUnescaped(rawLine, 0, close);
      if (k >= 0) {
        collected.push(rawLine.slice(0, k));
        const tex = collected.join('\n').trim();
        if (!tex) return null;
        return { tex, nextIndex: j + 1, tail: rawLine.slice(k + close.length), display: true };
      }
      collected.push(rawLine);
    }
    return null;
  }

  function tokenizeInline(text) {
    const s = String(text == null ? '' : text);
    const out = [];
    let buf = '';
    let i = 0;
    const flush = () => { if (buf) { out.push({ type: 'text', value: buf }); buf = ''; } };
    while (i < s.length) {
      const ch = s[i];
      if (ch === '\\' && s[i + 1] === '$') { buf += '$'; i += 2; continue; }
      if (ch === '$' || (ch === '\\' && (s[i + 1] === '(' || s[i + 1] === '['))) {
        const m = findInlineMath(s, i);
        if (m) { flush(); out.push({ type: 'math', tex: m.tex, display: m.display, raw: m.raw }); i = m.end; continue; }
      }
      buf += ch;
      i += 1;
    }
    flush();
    return out;
  }

  function readBrace(s, start) {
    if (s[start] !== '{') return null;
    let depth = 0;
    for (let i = start; i < s.length; i++) {
      const ch = s[i];
      if (ch === '\\') { i += 1; continue; }
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) return { content: s.slice(start + 1, i), end: i + 1 };
      }
    }
    return null;
  }

  function rewriteBraced(s, command, argCount, build) {
    const token = '\\' + command;
    let out = '';
    let i = 0;
    while (i < s.length) {
      const idx = s.indexOf(token, i);
      if (idx === -1) { out += s.slice(i); break; }
      let j = idx + token.length;
      if (j < s.length && /[A-Za-z]/.test(s[j])) {
        out += s.slice(i, j);
        i = j;
        continue;
      }
      const args = [];
      let k = j;
      let ok = true;
      for (let a = 0; a < argCount; a++) {
        while (k < s.length && /\s/.test(s[k])) k += 1;
        const group = readBrace(s, k);
        if (!group) { ok = false; break; }
        args.push(group.content);
        k = group.end;
      }
      if (!ok) { out += s.slice(i, j); i = j; continue; }
      out += s.slice(i, idx) + build(args);
      i = k;
    }
    return out;
  }

  function rewriteSqrt(s) {
    let out = '';
    let i = 0;
    while (i < s.length) {
      const idx = s.indexOf('\\sqrt', i);
      if (idx === -1) { out += s.slice(i); break; }
      let j = idx + 5;
      if (j < s.length && /[A-Za-z]/.test(s[j])) { out += s.slice(i, j); i = j; continue; }
      let k = j;
      while (k < s.length && /\s/.test(s[k])) k += 1;
      let n = '';
      if (s[k] === '[') {
        const close = s.indexOf(']', k + 1);
        if (close >= 0) { n = s.slice(k + 1, close).trim(); k = close + 1; }
      }
      while (k < s.length && /\s/.test(s[k])) k += 1;
      const group = readBrace(s, k);
      if (!group) { out += s.slice(i, j); i = j; continue; }
      out += s.slice(i, idx) + (n ? latexToReadable(n) : '') + '√(' + latexToReadable(group.content) + ')';
      i = group.end;
    }
    return out;
  }

  function wrapFractionPart(value) {
    const s = String(value || '').trim();
    return /^[\p{L}\p{N}.]+$/u.test(s) ? s : '(' + s + ')';
  }

  function toScript(value, map, marker) {
    const s = String(value == null ? '' : value);
    let out = '';
    for (const ch of s) {
      if (Object.prototype.hasOwnProperty.call(map, ch)) out += map[ch];
      else return marker + '(' + s + ')';
    }
    return out;
  }

  /** 把 LaTeX 公式转成尽量可读的纯文本/Unicode（解析失败时的回退，不依赖 KaTeX）。 */
  function latexToReadable(tex) {
    let s = String(tex == null ? '' : tex);
    s = s.replace(/\\(?:label|tag|nonumber|notag)\s*\{[^{}]*\}/g, '');
    s = s.replace(/\\(?:label|nonumber|notag)\b/g, '');
    s = s.replace(/\\(?:d|t)frac\b/g, '\\frac');
    s = rewriteSqrt(s);
    s = rewriteBraced(s, 'frac', 2, (args) => wrapFractionPart(latexToReadable(args[0])) + '/' + wrapFractionPart(latexToReadable(args[1])));
    for (const name of ['text', 'textrm', 'mathrm', 'mathbf', 'mathit', 'mathsf', 'mathtt', 'mathcal', 'mathbb', 'operatorname', 'mbox']) {
      s = rewriteBraced(s, name, 1, (args) => latexToReadable(args[0]));
    }
    for (const name of ['hat', 'bar', 'vec', 'overline', 'underline', 'widehat', 'widetilde']) {
      s = rewriteBraced(s, name, 1, (args) => latexToReadable(args[0]));
    }
    s = s.replace(/\\(?:left|right)(?![A-Za-z])\s*/g, '');
    s = s.replace(/\\(?:displaystyle|textstyle|scriptstyle|scriptscriptstyle|limits|nolimits)(?![A-Za-z])\s*/g, '');
    s = s.replace(/\\begin\{[A-Za-z*]+\}/g, '');
    s = s.replace(/\\end\{[A-Za-z*]+\}/g, '');
    s = s.replace(/\\[,;:!> ]/g, ' ');
    s = s.replace(/\\q?quad(?![A-Za-z])/g, ' ');
    s = s.replace(/\\\\/g, ' ');
    s = s.replace(/&/g, ' ');
    s = s.replace(/\^([0-9+\-=()])/g, (_, e) => toScript(e, SUP, '^'));
    s = s.replace(/_([0-9+\-=()])/g, (_, e) => toScript(e, SUB, '_'));
    // 花括号形式放在单字符形式之后，避免回退标记 ^( / _( 被再次替换成乱码下标。
    s = s.replace(/\^\{([^{}]*)\}/g, (_, e) => toScript(latexToReadable(e), SUP, '^'));
    s = s.replace(/_\{([^{}]*)\}/g, (_, e) => toScript(latexToReadable(e), SUB, '_'));
    s = s.replace(/\\([A-Za-z]+)/g, (match, name) => {
      if (Object.prototype.hasOwnProperty.call(GREEK, name)) return GREEK[name];
      if (Object.prototype.hasOwnProperty.call(SYMBOLS, name)) return SYMBOLS[name];
      return name;
    });
    s = s.replace(/[{}]/g, '');
    s = s.replace(/\\/g, '');
    s = s.replace(/\s+/g, ' ').trim();
    return s;
  }

  return {
    isEscaped, findUnescaped, findInlineMath, findDisplayMathStart, isDisplayMathStart,
    extractDisplayBlock, tokenizeInline, latexToReadable,
  };
});
