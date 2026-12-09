/* Day month year — standalone runtime for the exported pages.
   Renders the page's <template id="dc-tpl"> with its Component class,
   the same way the design canvas does, so the site runs on any static host. */
(function () {
  'use strict';

  class DCLogic {
    constructor(props) {
      this.props = props || {};
      this.state = {};
      this.__queued = false;
    }
    setState(patch, cb) {
      const p = typeof patch === 'function' ? patch(this.state, this.props) : patch;
      if (p) this.state = Object.assign({}, this.state, p);
      if (cb) this.__cbs = (this.__cbs || []).concat(cb);
      if (this.__rt && !this.__queued) {
        this.__queued = true;
        queueMicrotask(() => { this.__queued = false; this.__rt.render(); });
      }
    }
  }
  window.DCLogic = DCLogic;

  const HTML_NS = 'http://www.w3.org/1999/xhtml';
  const BOOL = new Set(['disabled', 'checked', 'hidden', 'open', 'muted', 'selected', 'readonly',
    'required', 'autoplay', 'loop', 'controls', 'playsinline', 'multiple', 'autofocus', 'inert', 'novalidate']);
  const HOLE = /\{\{\s*([^}]*?)\s*\}\}/g;

  /* ---------- compile the template once ---------- */
  function parts(str) {
    if (str.indexOf('{{') < 0) return null;
    const out = [];
    let last = 0, m;
    HOLE.lastIndex = 0;
    while ((m = HOLE.exec(str))) {
      if (m.index > last) out.push(str.slice(last, m.index));
      out.push({ p: m[1] });
      last = m.index + m[0].length;
    }
    if (last < str.length) out.push(str.slice(last));
    return out;
  }
  function holePath(str) {
    const m = /^\s*\{\{\s*([^}]*?)\s*\}\}\s*$/.exec(str || '');
    return m ? m[1] : null;
  }
  function compile(node) {
    if (node.nodeType === 3) {
      const ps = parts(node.nodeValue);
      return { k: 'tx', s: node.nodeValue, ps };
    }
    if (node.nodeType !== 1) return null;
    const tag = node.localName;
    const ch = [];
    const kids = tag === 'template' ? node.content.childNodes : node.childNodes;
    for (const c of kids) { const v = compile(c); if (v) ch.push(v); }
    if (tag === 'sc-for') return { k: 'for', list: holePath(node.getAttribute('list')), as: node.getAttribute('as') || 'item', ch };
    if (tag === 'sc-if') return { k: 'if', val: holePath(node.getAttribute('value')), ch };
    const attrs = [];
    for (const a of node.attributes) {
      if (a.name.startsWith('hint-')) continue;
      attrs.push({ n: a.name, s: a.value, ps: parts(a.value), whole: holePath(a.value) });
    }
    return { k: 'el', tag: node.tagName, ns: node.namespaceURI, attrs, ch };
  }

  /* ---------- evaluate against renderVals() ---------- */
  function look(path, scope) {
    if (path === 'true') return true;
    if (path === 'false') return false;
    if (path === 'null') return null;
    if (/^-?\d+(\.\d+)?$/.test(path)) return Number(path);
    const segs = path.split('.');
    let v;
    for (let s = scope; s; s = s.__up) {
      if (Object.prototype.hasOwnProperty.call(s, segs[0])) { v = s[segs[0]]; break; }
    }
    for (let i = 1; i < segs.length && v != null; i++) v = v[segs[i]];
    return v;
  }
  function str(v) { return v == null || v === false ? '' : String(v); }

  function evalChildren(list, scope, out) {
    for (const n of list) {
      if (n.k === 'tx') out.push({ t: n.ps ? n.ps.map((x) => (typeof x === 'string' ? x : str(look(x.p, scope)))).join('') : n.s });
      else if (n.k === 'if') { if (look(n.val, scope)) evalChildren(n.ch, scope, out); }
      else if (n.k === 'for') {
        const arr = look(n.list, scope);
        if (arr && arr.length) {
          for (let i = 0; i < arr.length; i++) {
            const sc = { __up: scope }; sc[n.as] = arr[i];
            evalChildren(n.ch, sc, out);
          }
        }
      } else if (n.k === 'el') out.push(evalEl(n, scope));
    }
    return out;
  }
  function evalEl(n, scope) {
    const v = { tag: n.tag, ns: n.ns, a: {}, ev: {}, val: undefined, ch: null };
    const lname = n.tag.toLowerCase();
    for (const at of n.attrs) {
      const name = at.n;
      if (/^on[a-z]+$/.test(name) && at.whole) {
        const fn = look(at.whole, scope);
        if (typeof fn === 'function') v.ev[name.slice(2)] = fn;
        continue;
      }
      let val;
      if (at.whole != null) {
        val = look(at.whole, scope);
      } else if (at.ps) {
        val = at.ps.map((x) => (typeof x === 'string' ? x : str(look(x.p, scope)))).join('');
      } else val = at.s;
      if (name === 'value' && (lname === 'input' || lname === 'textarea' || lname === 'select')) {
        v.val = val == null ? '' : String(val);
        continue;
      }
      if (at.whole != null) {
        const aria = name.startsWith('aria-') || name.startsWith('data-');
        if (val == null) continue;
        if (val === false) { if (aria) v.a[name] = 'false'; continue; }
        if (val === true) { v.a[name] = aria ? 'true' : ''; continue; }
        if (BOOL.has(name) && !val) continue;
        v.a[name] = String(val);
      } else v.a[name] = val;
    }
    v.ch = evalChildren(n.ch, scope, []);
    return v;
  }

  /* ---------- put it on the page ---------- */
  function listen(el, type) {
    el.__dcl = el.__dcl || {};
    if (el.__dcl[type]) return;
    el.__dcl[type] = true;
    let domType = type;
    if (type === 'change') {
      const t = el.localName;
      const textish = t === 'textarea' || (t === 'input' && !/^(file|checkbox|radio|range|color|date)$/i.test(el.type || ''));
      if (textish) domType = 'input';
    }
    el.addEventListener(domType, (e) => {
      const h = el.__dch && el.__dch[type];
      if (h) h(e);
    });
  }
  function create(v) {
    if (v.t !== undefined) { const t = document.createTextNode(v.t); t.__v = v; return t; }
    const el = v.ns && v.ns !== HTML_NS ? document.createElementNS(v.ns, v.tag) : document.createElement(v.tag);
    for (const k in v.a) { try { el.setAttribute(k, v.a[k]); } catch (e) {} }
    if (el.localName === 'video') {
      if ('muted' in v.a) { el.muted = true; el.defaultMuted = true; }
    }
    el.__dch = v.ev;
    for (const k in v.ev) listen(el, k);
    for (const c of v.ch) el.appendChild(create(c));
    if (v.val !== undefined) el.value = v.val;
    el.__v = v;
    return el;
  }
  function same(dom, v) {
    if (!dom || !dom.__v) return false;
    if (v.t !== undefined) return dom.nodeType === 3;
    if (dom.nodeType !== 1 || dom.__v.tag !== v.tag) return false;
    return (dom.__v.a.id || '') === (v.a.id || '');
  }
  function patch(dom, v) {
    const o = dom.__v;
    if (v.t !== undefined) {
      if (o.t !== v.t) dom.nodeValue = v.t;
      dom.__v = v;
      return;
    }
    for (const k in v.a) if (o.a[k] !== v.a[k]) { try { dom.setAttribute(k, v.a[k]); } catch (e) {} }
    for (const k in o.a) if (!(k in v.a)) dom.removeAttribute(k);
    dom.__dch = v.ev;
    for (const k in v.ev) listen(dom, k);
    kids(dom, v.ch);
    if (v.val !== undefined && dom.value !== v.val) dom.value = v.val;
    dom.__v = v;
  }
  function kids(parent, nv) {
    const oc = Array.prototype.filter.call(parent.childNodes, (n) => n.__v);
    let i = 0;
    for (let j = 0; j < nv.length; j++) {
      const v = nv[j];
      const od = oc[i];
      if (od && same(od, v)) { patch(od, v); i++; continue; }
      if (od) {
        // is the old node wanted a little later? then this one is new
        let later = false;
        for (let q = j + 1; q < Math.min(nv.length, j + 9); q++) if (same(od, nv[q])) { later = true; break; }
        if (later) { parent.insertBefore(create(v), od); continue; }
        // was something removed before a node that matches?
        let k = -1;
        for (let q = i + 1; q < Math.min(oc.length, i + 9); q++) if (same(oc[q], v)) { k = q; break; }
        if (k > 0) {
          for (let q = i; q < k; q++) oc[q].remove();
          i = k; patch(oc[i], v); i++; continue;
        }
        parent.replaceChild(create(v), od); i++; continue;
      }
      parent.appendChild(create(v));
    }
    for (; i < oc.length; i++) oc[i].remove();
  }

  /* ---------- boot ---------- */
  function boot() {
    const tpl = document.getElementById('dc-tpl');
    const script = document.querySelector('script[data-dc-script]');
    const root = document.getElementById('dc-root');
    if (!tpl || !script || !root) return;
    const frag = tpl.content;
    const helmet = frag.querySelector('helmet');
    if (helmet) {
      for (const n of Array.from(helmet.childNodes)) if (n.nodeType === 1) document.head.appendChild(document.importNode(n, true));
      helmet.remove();
    }
    const tree = [];
    for (const c of frag.childNodes) { const v = compile(c); if (v) tree.push(v); }

    let props = {};
    try {
      const decl = JSON.parse(script.getAttribute('data-props') || '{}');
      for (const k in decl) if (k[0] !== '$' && decl[k] && 'default' in decl[k]) props[k] = decl[k].default;
    } catch (e) {}
    const Component = new Function('DCLogic', script.textContent.replace(/export\s+default\s+/, '') + '\n;return Component;')(DCLogic);
    const c = new Component(props);
    c.props = c.props || props;
    c.state = c.state || {};
    const rt = {
      render() {
        let vals = {};
        try { vals = c.renderVals() || {}; } catch (e) { console.error(e); return; }
        kids(root, evalChildren(tree, vals, []));
        const cbs = c.__cbs; c.__cbs = null;
        if (cbs) cbs.forEach((f) => { try { f(); } catch (e) { console.error(e); } });
        if (c.componentDidUpdate && rt.mounted) { try { c.componentDidUpdate(); } catch (e) { console.error(e); } }
      },
      mounted: false
    };
    c.__rt = rt;
    rt.render();
    rt.mounted = true;
    if (c.componentDidMount) { try { c.componentDidMount(); } catch (e) { console.error(e); } }
    window.addEventListener('pagehide', () => { if (c.componentWillUnmount) try { c.componentWillUnmount(); } catch (e) {} });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
