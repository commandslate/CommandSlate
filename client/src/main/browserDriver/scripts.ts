// The scripts the driver runs in the page's isolated world. The page's own scripts cannot see
// this world: refs live in its `window.__csAgent`, which the page cannot
// reach, forge or clear.

const J = (value: unknown): string => JSON.stringify(value ?? null);

/** Shared helpers, prefixed to every script that needs a ref or a description. */
const HELPERS = String.raw`
var S = window.__csAgent || (window.__csAgent = { refs: new Map(), ids: new WeakMap(), next: 1 });
if (!S.mo && typeof MutationObserver === 'function') {
  S.last = Date.now();
  S.mo = new MutationObserver(function () { S.last = Date.now(); });
  try { S.mo.observe(document, { subtree: true, childList: true, attributes: true, characterData: true }); } catch (e) { /* a document that refuses observation just settles on time */ }
}
function norm(s, max) {
  s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return max && s.length > max ? s.slice(0, max - 1) + '…' : s;
}
function tagOf(el) { return el.tagName ? el.tagName.toLowerCase() : ''; }
function winOf(el) { return (el.ownerDocument && el.ownerDocument.defaultView) || window; }
function styleOf(el) { return winOf(el).getComputedStyle(el); }
function frameDoc(el) {
  if (tagOf(el) !== 'iframe' && tagOf(el) !== 'frame') return null;
  try { var d = el.contentDocument; return d && d.documentElement ? d : null; } catch (e) { return null; }
}
function frameOffset(el) {
  var x = 0, y = 0, w = winOf(el);
  while (w && w !== window) {
    var fe = null;
    try { fe = w.frameElement; } catch (e) { /* a cross-origin frame: offsets stop at it */ }
    if (!fe) break;
    var r = fe.getBoundingClientRect(), cs = styleOf(fe);
    x += r.left + fe.clientLeft + (parseFloat(cs.paddingLeft) || 0);
    y += r.top + fe.clientTop + (parseFloat(cs.paddingTop) || 0);
    w = winOf(fe);
  }
  return { x: x, y: y };
}
function parentOf(el) {
  if (el.parentElement) return el.parentElement;
  var root = el.getRootNode && el.getRootNode();
  return root && root.host ? root.host : null;
}
function visibleRect(el) {
  var r = el.getBoundingClientRect();
  var L = r.left, T = r.top, R = r.right, B = r.bottom;
  var fixed = styleOf(el).position === 'fixed';
  for (var p = parentOf(el); p && p.nodeType === 1 && !fixed; p = parentOf(p)) {
    var cs = styleOf(p);
    fixed = cs.position === 'fixed';
    var ox = cs.overflowX !== 'visible', oy = cs.overflowY !== 'visible';
    if (!ox && !oy) continue;
    var pr = p.getBoundingClientRect();
    if (ox) { L = Math.max(L, pr.left); R = Math.min(R, pr.right); }
    if (oy) { T = Math.max(T, pr.top); B = Math.min(B, pr.bottom); }
  }
  var w = winOf(el);
  L = Math.max(L, 0); T = Math.max(T, 0);
  R = Math.min(R, w.innerWidth); B = Math.min(B, w.innerHeight);
  var o = frameOffset(el);
  L += o.x; R += o.x; T += o.y; B += o.y;
  var fe = null;
  try { fe = w !== window ? w.frameElement : null; } catch (e) { /* a cross-origin frame: offsets stop at it */ }
  if (fe) {
    var fr = visibleRect(fe);
    if (!fr) return null;
    L = Math.max(L, fr.left); T = Math.max(T, fr.top);
    R = Math.min(R, fr.right); B = Math.min(B, fr.bottom);
  }
  if (R - L < 1 || B - T < 1) return null;
  return { left: L, top: T, right: R, bottom: B, width: R - L, height: B - T };
}
function deepHit(x, y) {
  var doc = document, hit = doc.elementFromPoint(x, y);
  for (var guard = 0; hit && guard < 20; guard++) {
    if (hit.shadowRoot) {
      var inner = hit.shadowRoot.elementFromPoint(x, y);
      if (inner && inner !== hit) { hit = inner; continue; }
    }
    var fd = frameDoc(hit);
    if (fd) {
      var o = frameOffset(fd.documentElement);
      var inside = fd.elementFromPoint(x - o.x, y - o.y);
      if (inside) { hit = inside; continue; }
    }
    break;
  }
  return hit;
}
function deepActive() {
  var el = document.activeElement;
  for (var guard = 0; el && guard < 20; guard++) {
    if (el.shadowRoot && el.shadowRoot.activeElement) { el = el.shadowRoot.activeElement; continue; }
    var fd = frameDoc(el);
    if (fd && fd.activeElement && fd.activeElement !== fd.body) { el = fd.activeElement; continue; }
    break;
  }
  return el;
}
function isEditable(el) {
  var t = tagOf(el);
  if (t === 'textarea') return true;
  if (t === 'input') {
    var ty = (el.type || 'text').toLowerCase();
    return ['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'color', 'range', 'hidden'].indexOf(ty) < 0;
  }
  return !!el.isContentEditable;
}
function roleOf(el) {
  var r = el.getAttribute && el.getAttribute('role');
  if (r) return r.split(/\s+/)[0];
  var t = tagOf(el);
  if (t === 'a') return el.hasAttribute('href') ? 'link' : null;
  if (t === 'button' || t === 'summary') return 'button';
  if (t === 'select') return el.multiple ? 'listbox' : 'combobox';
  if (t === 'textarea') return 'textbox';
  if (t === 'input') {
    var ty = (el.getAttribute('type') || 'text').toLowerCase();
    if (ty === 'hidden') return null;
    if (ty === 'checkbox') return 'checkbox';
    if (ty === 'radio') return 'radio';
    if (ty === 'range') return 'slider';
    if (ty === 'search') return 'searchbox';
    if (ty === 'number') return 'spinbutton';
    if (['button', 'submit', 'reset', 'image', 'file', 'color'].indexOf(ty) >= 0) return 'button';
    return 'textbox';
  }
  if (/^h[1-6]$/.test(t)) return 'heading';
  if (t === 'iframe') return 'iframe';
  if (el.isContentEditable && (!el.parentElement || !el.parentElement.isContentEditable)) return 'textbox';
  if (el.hasAttribute && (el.hasAttribute('onclick') ||
      (el.hasAttribute('tabindex') && el.tabIndex >= 0))) return 'clickable';
  return null;
}
function nameOf(el) {
  var v = el.getAttribute('aria-label');
  if (v && v.trim()) return norm(v, 100);
  var lb = el.getAttribute('aria-labelledby');
  if (lb) {
    var root = el.getRootNode && el.getRootNode();
    if (!root || typeof root.getElementById !== 'function') root = el.ownerDocument || document;
    var s = lb.split(/\s+/).map(function (id) {
      var e = root.getElementById(id); return e ? e.innerText || e.textContent : '';
    }).join(' ');
    if (norm(s)) return norm(s, 100);
  }
  var t = tagOf(el);
  if (el.labels && el.labels.length) {
    var l = Array.prototype.map.call(el.labels, function (x) { return x.innerText; }).join(' ');
    if (norm(l)) return norm(l, 100);
  }
  if (t === 'input') {
    var ty = (el.type || '').toLowerCase();
    if (['submit', 'button', 'reset'].indexOf(ty) >= 0 && el.value) return norm(el.value, 100);
    if (ty === 'image' && el.alt) return norm(el.alt, 100);
  }
  if (t === 'img') return norm(el.alt, 100);
  if (t === 'iframe') return norm(el.title || el.src, 100);
  if (t !== 'input' && t !== 'textarea' && t !== 'select' && !el.isContentEditable) {
    var text = norm(el.innerText || el.textContent, 100);
    if (text) return text;
    var img = el.querySelector && el.querySelector('img[alt]');
    if (img && img.alt) return norm(img.alt, 100);
    var svgTitle = el.querySelector && el.querySelector('svg title');
    if (svgTitle && svgTitle.textContent) return norm(svgTitle.textContent, 100);
  }
  return norm(el.getAttribute('title') || el.getAttribute('placeholder') ||
    el.getAttribute('name') || '', 100);
}
function refFor(el) {
  var id = S.ids.get(el);
  if (!id || S.refs.get(id) !== el) {
    id = 'e' + (S.next++);
    S.ids.set(el, id);
    S.refs.set(id, el);
  }
  return id;
}
function describe(el) {
  var role = roleOf(el);
  var r = role || tagOf(el);
  var n = nameOf(el);
  if (!role && !n) {
    if (el.id) r += '#' + el.id;
    else if (typeof el.className === 'string' && el.className.trim()) r += '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.');
  }
  return r + (n ? ' "' + n + '"' : '');
}
function lookup(ref) {
  var el = S.refs.get(ref);
  if (!el) return { error: 'There is no element ' + ref + ' on this page. Refs only last until the page navigates - take a new browser_read snapshot.' };
  if (!el.isConnected) return { error: ref + ' is no longer on the page (it was re-rendered or removed). Take a new browser_read snapshot.' };
  return { el: el };
}
`;

/**
 * The page as lines in reading order, each with a ref: interactive elements
 * and, unless [withText] is off, headings, images and text. Walks same-origin
 * frames and open shadow roots; text has its own budget.
 */
export function snapshotScript(o: { maxItems: number; query: string; includeText: boolean; viewportOnly: boolean; withText: boolean }): string {
  return String.raw`
(function () {
${HELPERS}
  var MAX = ${o.maxItems};
  var TEXT_MAX = ${o.withText ? o.maxItems : 0};
  var QUERY = ${J(o.query.toLowerCase())};
  var VIEWPORT_ONLY = ${o.viewportOnly};
  var interactive = { link: 1, button: 1, textbox: 1, searchbox: 1, combobox: 1, listbox: 1,
    checkbox: 1, radio: 1, slider: 1, spinbutton: 1, 'switch': 1, tab: 1, menuitem: 1,
    menuitemcheckbox: 1, menuitemradio: 1, option: 1, treeitem: 1, clickable: 1, iframe: 1 };
  var leaf = { textbox: 1, searchbox: 1, slider: 1, spinbutton: 1, checkbox: 1, radio: 1,
    'switch': 1, button: 1 };
  var shownRoles = { heading: 1, img: 1, dialog: 1, alertdialog: 1, alert: 1 };
  var vw = innerWidth, vh = innerHeight;
  var lines = [], count = 0, texts = 0, truncated = false, textTruncated = false;
  var focused = deepActive();
  var offsets = new Map();
  function offsetFor(el) {
    var d = el.ownerDocument;
    if (d === document) return { x: 0, y: 0 };
    var o = offsets.get(d);
    if (!o) { o = frameOffset(el); offsets.set(d, o); }
    return o;
  }
  function line(el, role, off, n) {
    var parts = ['[' + refFor(el) + ']'];
    var lvl = role === 'heading' ? /^h([1-6])$/.exec(tagOf(el)) : null;
    parts.push(lvl ? 'heading h' + lvl[1] : role);
    if (n) parts.push(JSON.stringify(n));
    var t = tagOf(el);
    if (t === 'input' || t === 'textarea') {
      var ty = (el.type || '').toLowerCase();
      if (ty === 'checkbox' || ty === 'radio') parts.push(el.checked ? 'checked' : 'unchecked');
      else if (ty === 'password') { if (el.value) parts.push('value=(hidden)'); }
      else if (ty === 'file') { if (el.files && el.files.length) parts.push('files=' + JSON.stringify(Array.prototype.map.call(el.files, function (f) { return f.name; }))); }
      else if (role === 'textbox' || role === 'searchbox' || role === 'spinbutton' || role === 'slider' || role === 'combobox') {
        if (el.value) parts.push('value=' + JSON.stringify(norm(el.value, 80)));
        else if (el.placeholder && el.placeholder !== n) parts.push('placeholder=' + JSON.stringify(norm(el.placeholder, 60)));
      }
      if (el.required) parts.push('required');
      if (el.readOnly) parts.push('readonly');
    } else if (t === 'select') {
      var o = el.selectedOptions && el.selectedOptions[0];
      if (o) parts.push('value=' + JSON.stringify(norm(o.text, 60)));
      var opts = Array.prototype.slice.call(el.options, 0, 12).map(function (x) { return norm(x.text, 30); });
      parts.push('options=' + JSON.stringify(opts) + (el.options.length > 12 ? '+' + (el.options.length - 12) : ''));
    } else if (el.isContentEditable && role === 'textbox') {
      var v = norm(el.innerText, 80); if (v) parts.push('value=' + JSON.stringify(v));
    } else if (role === 'iframe' && !frameDoc(el)) {
      var src = el.getAttribute('src');
      if (src) parts.push('-> ' + norm(src, 80));
      parts.push('(another site - its inside cannot be read; use a browser_read screenshot and browser_act click by x/y)');
    }
    var ac = el.getAttribute('aria-checked'); if (ac && t !== 'input') parts.push(ac === 'true' ? 'checked' : (ac === 'mixed' ? 'mixed' : 'unchecked'));
    var ap = el.getAttribute('aria-pressed'); if (ap) parts.push(ap === 'true' ? 'pressed' : 'not pressed');
    var ae = el.getAttribute('aria-expanded'); if (ae) parts.push(ae === 'true' ? 'expanded' : 'collapsed');
    if (el.getAttribute('aria-selected') === 'true' || (t === 'option' && el.selected)) parts.push('selected');
    var cur = el.getAttribute('aria-current'); if (cur && cur !== 'false') parts.push('current');
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') parts.push('disabled');
    if (el.getAttribute('aria-invalid') === 'true') parts.push('invalid');
    if (el === focused) parts.push('focused');
    if (role === 'link') {
      var href = el.getAttribute('href') || '';
      if (href && href.indexOf('javascript:') !== 0) parts.push('-> ' + norm(href, 80));
    }
    if (off) parts.push('(offscreen)');
    return parts.join(' ');
  }
  function emit(text, isText) {
    if (QUERY && text.toLowerCase().indexOf(QUERY) < 0) return true;
    if (isText) {
      if (texts >= TEXT_MAX) { if (TEXT_MAX) textTruncated = true; return true; }
      texts++;
    } else {
      if (count >= MAX) { truncated = true; return false; }
      count++;
    }
    lines.push(text);
    return true;
  }
  function cut(a, b) {
    return [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
  }
  var stack = [{ n: document.documentElement, named: false, ptr: false, faded: false, clip: [0, 0, vw, vh] }];
  while (stack.length) {
    var e = stack.pop(), node = e.n;
    if (!node || node.nodeType !== 1) continue;
    var t = tagOf(node);
    if (t === 'script' || t === 'style' || t === 'noscript' || t === 'template' || t === 'head') continue;
    if (node.getAttribute('aria-hidden') === 'true') continue;
    var cs = styleOf(node);
    if (cs.display === 'none') continue;
    var faded = e.faded || cs.opacity === '0';
    var ptr = cs.cursor === 'pointer';
    var role = roleOf(node);
    if (!role && t === 'dialog' && node.open) role = 'dialog';
    if (!role && t === 'img' && norm(node.alt)) role = 'img';
    if (ptr && !e.ptr && !(role && (interactive[role] || shownRoles[role])) &&
        t !== 'html' && t !== 'body' && !(t === 'label' && node.control)) role = 'clickable';
    var o = offsetFor(node);
    var r = node.getBoundingClientRect();
    var box = [r.left + o.x, r.top + o.y, r.right + o.x, r.bottom + o.y];
    var clip = cs.position === 'fixed' ? [0, 0, vw, vh] : e.clip;
    var off = box[2] <= clip[0] || box[0] >= clip[2] || box[3] <= clip[1] || box[1] >= clip[3];
    var control = t === 'input' || t === 'select' || t === 'textarea';
    var visible = (r.width > 0 || r.height > 0) && cs.visibility !== 'hidden' &&
      cs.visibility !== 'collapse' && (!faded || control);
    var show = visible && !(off && VIEWPORT_ONLY);
    var named = e.named;
    var listed = false;
    var pname = e.pname;
    if (role && (interactive[role] || shownRoles[role])) {
      var n = nameOf(node);
      var same = (interactive[role] || role === 'img') && n && n === e.pname && !control;
      if (show && !same) {
        if (!emit(line(node, role, off, n), !interactive[role])) break;
        listed = true;
      }
      if (interactive[role]) pname = n;
      if (leaf[role] || control) continue;
      if (role !== 'dialog' && role !== 'alertdialog' && role !== 'alert' &&
          norm(node.innerText || node.textContent).length <= 100) named = true;
    }
    if (t === 'label' && node.control) named = true;
    if (!named && !listed && show && TEXT_MAX) {
      var own = '';
      for (var c = node.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) own += c.nodeValue + ' ';
      }
      own = norm(own, 200);
      if (own) emit('[' + refFor(node) + '] text ' + JSON.stringify(own) + (off ? ' (offscreen)' : ''), true);
    }
    if (t !== 'html' && t !== 'body') {
      if (cs.overflowX !== 'visible') clip = cut(clip, [box[0], -1e9, box[2], 1e9]);
      if (cs.overflowY !== 'visible') clip = cut(clip, [-1e9, box[1], 1e9, box[3]]);
    }
    var fd = frameDoc(node);
    if (fd) {
      stack.push({ n: fd.documentElement, named: false, ptr: false, faded: faded, clip: cut(clip, box) });
      continue;
    }
    var kids = [];
    if (node.shadowRoot) kids = kids.concat(Array.prototype.slice.call(node.shadowRoot.children));
    kids = kids.concat(Array.prototype.slice.call(node.children));
    for (var i = kids.length - 1; i >= 0; i--) {
      stack.push({ n: kids[i], named: named, ptr: ptr, faded: faded, clip: clip, pname: pname });
    }
  }
  var out = {
    url: location.href, title: document.title || '', text: lines.join('\n'),
    count: count, texts: texts, truncated: truncated, textTruncated: textTruncated,
    viewport: { width: vw, height: vh, scrollX: Math.round(scrollX), scrollY: Math.round(scrollY),
      scrollHeight: document.documentElement.scrollHeight }
  };
  if (${o.includeText}) {
    var body = norm(document.body ? document.body.innerText : '');
    out.pageText = body.length > 8000 ? body.slice(0, 8000) + '…' : body;
  }
  return out;
})();
`;
}

/** Scrolls a ref's element into view and reports its centre and any cover. */
export function locateScript(ref: string, scroll = true): string {
  return String.raw`
(function () {
${HELPERS}
  var found = lookup(${J(ref)});
  if (found.error) return found;
  var el = found.el;
  var r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return { error: ${J(ref)} + ' (' + describe(el) + ') has no size on the page - it is hidden.' };
  var vis = visibleRect(el);
  var enough = vis && vis.width >= Math.min(r.width, 8) && vis.height >= Math.min(r.height, 8);
  if (${scroll} && !enough) {
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    vis = visibleRect(el);
  }
  if (!vis) {
    var o0 = frameOffset(el);
    return { x: r.left + o0.x + r.width / 2, y: r.top + o0.y + r.height / 2, vw: innerWidth,
      description: describe(el), coveredBy: null, outOfView: true };
  }
  function ours(hit) {
    if (!hit) return false;
    var label = hit.closest && hit.closest('label');
    if (label && label.control === el) return true;
    for (var n = hit; n; ) {
      if (n === el || el.contains(n)) return true;
      var root = n.getRootNode && n.getRootNode();
      n = root && root.host ? root.host : null;
    }
    return false;
  }
  var cx = (vis.left + vis.right) / 2, cy = (vis.top + vis.bottom) / 2;
  var spots = [[cx, cy]];
  [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75], [0.5, 0.2], [0.5, 0.8], [0.15, 0.5], [0.85, 0.5]].forEach(function (f) {
    spots.push([vis.left + vis.width * f[0], vis.top + vis.height * f[1]]);
  });
  var first = null;
  for (var i = 0; i < spots.length; i++) {
    var hit = deepHit(spots[i][0], spots[i][1]);
    if (i === 0) first = hit;
    if (ours(hit)) {
      return { x: spots[i][0], y: spots[i][1], vw: innerWidth, description: describe(el), coveredBy: null };
    }
  }
  var through = first && first.contains && first.contains(el);
  return { x: cx, y: cy, vw: innerWidth, description: describe(el),
    coveredBy: through ? null : (first ? describe(first) : 'something outside the page') };
})();
`;
}

/** Milliseconds since the page's DOM last changed; the first call answers 0. */
export const quietScript = String.raw`
(function () {
${HELPERS}
  return Date.now() - (S.last || 0);
})();
`;

/** What is at a point of the page, for a click by coordinates to report. */
export function describePointScript(x: number, y: number): string {
  return String.raw`
(function () {
${HELPERS}
  var hit = deepHit(${x}, ${y});
  if (!hit) return { description: null };
  var n = hit;
  for (var i = 0; n && i < 6 && !roleOf(n); i++) n = parentOf(n);
  var named = n && roleOf(n) ? n : hit;
  var frame = tagOf(hit) === 'iframe' && !frameDoc(hit);
  return { description: describe(named), frame: frame };
})();
`;
}

/** Focuses the ref's element (or keeps the focused one), clears it when asked, and sets a `<select>` outright. */
export function prepareTypingScript(o: { ref: string | null; clear: boolean; text: string; focusOnly?: boolean }): string {
  const noFocus = o.text.length === 0 ? "{ description: 'the page' }" : "{ error: 'Nothing on the page has focus to type into. Pass the ref of the field.' }";
  return String.raw`
(function () {
${HELPERS}
  var el;
  var ref = ${J(o.ref)};
  if (ref) {
    var f = lookup(ref); if (f.error) return f; el = f.el;
    var pre = el.getBoundingClientRect();
    var vis = visibleRect(el);
    if (!vis || vis.height < Math.min(pre.height, 8)) {
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    }
  } else {
    el = deepActive();
    if (!el || el === document.body || el === document.documentElement) {
      return ${noFocus};
    }
    if ((tagOf(el) === 'iframe' || tagOf(el) === 'frame') && !frameDoc(el)) return { description: 'the focused frame' };
    if (${o.text.length > 0} && !isEditable(el)) {
      return { error: 'The focus is on ' + describe(el) + ', which does not take text. Pass the ref of the field to type into.' };
    }
  }
  var t = tagOf(el);
  var doc = el.ownerDocument || document;
  function placed(out) {
    var r = el.getBoundingClientRect(), o = frameOffset(el);
    out.rect = [r.left + o.x, r.top + o.y, r.width, r.height];
    out.x = r.left + o.x + Math.min(r.width / 2, 24);
    out.y = r.top + o.y + r.height / 2;
    out.vw = innerWidth;
    return out;
  }
  if (${o.focusOnly === true}) {
    if (typeof el.focus === 'function') el.focus();
    return placed({ description: describe(el) });
  }
  if (t === 'select') {
    var want = ${J(o.text.trim().toLowerCase())};
    var opts = Array.prototype.slice.call(el.options);
    var pick = opts.filter(function (o) { return o.value.toLowerCase() === want; })[0] ||
      opts.filter(function (o) { return norm(o.text).toLowerCase() === want; })[0] ||
      opts.filter(function (o) { return norm(o.text).toLowerCase().indexOf(want) >= 0; })[0];
    if (!pick) return { error: describe(el) + ' has no option matching "' + ${J(o.text.trim())} + '". Its options: ' +
      JSON.stringify(opts.map(function (o) { return norm(o.text, 40); }).slice(0, 30)) };
    el.focus();
    el.value = pick.value;
    pick.selected = true;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return placed({ selected: norm(pick.text, 80) });
  }
  if (t === 'input') {
    var ty = (el.type || '').toLowerCase();
    if (ty === 'checkbox' || ty === 'radio') return { error: describe(el) + ' is a ' + ty + ' - use browser_act click to toggle it.' };
  }
  var editable = t === 'input' || t === 'textarea' || el.isContentEditable;
  if (ref && !editable) return { error: describe(el) + ' does not take text. Snapshot the page for a textbox ref.' };
  if (typeof el.focus === 'function') el.focus();
  if (${o.clear}) {
    if (t === 'input' || t === 'textarea') {
      if (typeof el.select === 'function') { try { el.select(); } catch (e) { /* not selectable; the delete below still clears it */ } }
      if (el.value) {
        try { doc.execCommand('delete'); } catch (e) { /* execCommand refused; the value is cleared directly below */ }
        if (el.value) { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); }
      }
    } else if (el.isContentEditable) {
      var range = doc.createRange();
      range.selectNodeContents(el);
      var sel = doc.getSelection(); sel.removeAllRanges(); sel.addRange(range);
      try { doc.execCommand('delete'); } catch (e) { /* execCommand refused on this editor */ }
    }
  } else if (t === 'input' || t === 'textarea') {
    try { var end = el.value.length; el.setSelectionRange(end, end); } catch (e) { /* this input type has no caret */ }
  }
  return placed({ description: describe(el) });
})();
`;
}

export function waitProbeScript(text: string, selector: string): string {
  return String.raw`
(function () {
  var text = ${J(text)};
  var selector = ${J(selector)};
  if (selector) {
    try { return { found: !!document.querySelector(selector) }; }
    catch (e) { return { error: '"' + selector + '" is not a valid CSS selector.' }; }
  }
  var body = document.body ? document.body.innerText : '';
  return { found: body.indexOf(text) >= 0 };
})();
`;
}

/** Finds the file input a ref means and tags it so CDP can find it. */
export function markFileInputScript(ref: string, token: string): string {
  return String.raw`
(function () {
${HELPERS}
  var found = lookup(${J(ref)});
  if (found.error) return found;
  var el = found.el;
  function isFile(e) { return e && e.tagName === 'INPUT' && (e.type || '').toLowerCase() === 'file'; }
  var input = isFile(el) ? el : null;
  if (!input && el.querySelector) input = el.querySelector('input[type=file]');
  if (!input && el.control && isFile(el.control)) input = el.control;
  if (!input) {
    var label = el.closest && el.closest('label');
    if (label && isFile(label.control)) input = label.control;
  }
  if (!input) {
    var all = document.querySelectorAll('input[type=file]');
    if (all.length === 1) input = all[0];
  }
  if (!input) return { error: describe(el) + ' is not a file input, and no single file input goes with it.' };
  input.setAttribute('data-cs-upload', ${J(token)});
  return { description: describe(el) };
})();
`;
}

/**
 * Lets the operator point at the page: the element under the pointer is
 * outlined, a click picks it, a drag picks a box, Escape gives up. Answers
 * what was picked as a [BrowserPick] without its picture, or null. The
 * page's own handlers hear none of it. A second run ends the first.
 */
export const pickScript = String.raw`
(function () {
${HELPERS}
  if (S.endPick) S.endPick(null);
  var DRAG = 6, HTML_MAX = 1500, TEXT_MAX = 400;
  var STYLES = ['display', 'position', 'width', 'height', 'margin', 'padding', 'gap', 'color', 'background-color',
    'font-family', 'font-size', 'font-weight', 'line-height', 'text-align', 'border', 'border-radius', 'box-shadow', 'opacity'];
  var DULL = { 'static': 1, none: 1, normal: 1, '0px': 1, auto: 1, 'rgba(0, 0, 0, 0)': 1, start: 1 };
  function selectorIn(el) {
    var root = el.getRootNode(), parts = [];
    function only(sel) { try { return root.querySelectorAll(sel).length === 1; } catch (e) { return false; } }
    for (var n = el; n && n.nodeType === 1; n = n.parentElement) {
      if (n.id && only('#' + CSS.escape(n.id))) { parts.unshift('#' + CSS.escape(n.id)); break; }
      var id = n.getAttribute('data-testid');
      if (id && only('[data-testid=' + JSON.stringify(id) + ']')) { parts.unshift('[data-testid=' + JSON.stringify(id) + ']'); break; }
      var tag = CSS.escape(tagOf(n)), p = n.parentElement;
      if (p) {
        var same = Array.prototype.filter.call(p.children, function (c) { return c.tagName === n.tagName; });
        if (same.length > 1) tag += ':nth-of-type(' + (same.indexOf(n) + 1) + ')';
      }
      parts.unshift(tag);
      if (only(parts.join(' > '))) break;
    }
    return parts.join(' > ');
  }
  /* Through a shadow root or a frame, the holder's selector comes first. */
  function selectorOf(el) {
    var out = selectorIn(el);
    for (var guard = 0; guard < 20; guard++) {
      var root = el.getRootNode(), holder = root.host || null;
      if (!holder) { try { holder = winOf(el) !== window ? winOf(el).frameElement : null; } catch (e) { holder = null; } }
      if (!holder) break;
      el = holder;
      out = selectorIn(el) + ' >>> ' + out;
    }
    return out;
  }
  function htmlOf(el) {
    var copy = el.cloneNode(true);
    var all = [copy].concat(Array.prototype.slice.call(copy.querySelectorAll('*')));
    all.forEach(function (n) {
      var t = tagOf(n);
      if (t === 'script' || t === 'style') n.textContent = '';
      if (t === 'svg') n.innerHTML = '';
      /* A form's hidden tokens and a password never leave the page. */
      if (t === 'input' && /^(hidden|password)$/i.test(n.getAttribute('type') || '')) n.removeAttribute('value');
      Array.prototype.slice.call(n.attributes || []).forEach(function (a) {
        if (a.value.length > 200) n.setAttribute(a.name, a.value.slice(0, 200) + '…');
      });
    });
    var html = copy.outerHTML.replace(/\n\s*\n+/g, '\n').trim();
    return html.length > HTML_MAX ? html.slice(0, HTML_MAX) + '…' : html;
  }
  function boxOf(el) {
    var r = el.getBoundingClientRect(), o = frameOffset(el);
    return { x: r.left + o.x, y: r.top + o.y, width: r.width, height: r.height };
  }
  function holds(el, box) {
    var b = boxOf(el);
    return b.x <= box.x + 1 && b.y <= box.y + 1 && b.x + b.width >= box.x + box.width - 1 && b.y + b.height >= box.y + box.height - 1;
  }

  var host = document.createElement('div');
  host.style.cssText = 'all:initial;position:fixed;inset:0;width:100%;height:100%;margin:0;padding:0;border:0;background:transparent;z-index:2147483647;cursor:crosshair;overflow:hidden';
  var shade = host.attachShadow({ mode: 'closed' });
  var mark = document.createElement('div');
  mark.style.cssText = 'position:absolute;display:none;box-sizing:border-box;border:2px solid #3b82f6;background:rgba(59,130,246,.14);border-radius:3px;pointer-events:none';
  var tip = document.createElement('div');
  tip.style.cssText = 'position:absolute;display:none;max-width:320px;padding:3px 7px;border-radius:4px;background:#1d4ed8;color:#fff;font:12px/1.4 system-ui,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none';
  shade.appendChild(mark);
  shade.appendChild(tip);

  function hitAt(x, y) {
    host.style.pointerEvents = 'none';
    var hit = deepHit(x, y);
    host.style.pointerEvents = 'auto';
    return hit === host ? null : hit;
  }
  function draw(box, words) {
    mark.style.display = 'block';
    mark.style.left = box.x + 'px'; mark.style.top = box.y + 'px';
    mark.style.width = box.width + 'px'; mark.style.height = box.height + 'px';
    tip.style.display = words ? 'block' : 'none';
    tip.textContent = words;
    tip.style.left = Math.max(4, Math.min(box.x, innerWidth - 324)) + 'px';
    tip.style.top = (box.y > 28 ? box.y - 26 : Math.min(box.y + box.height + 4, innerHeight - 26)) + 'px';
  }

  return new Promise(function (done) {
    var from = null, over = null;
    function dragged(e) {
      if (!from || (Math.abs(e.clientX - from.x) < DRAG && Math.abs(e.clientY - from.y) < DRAG)) return null;
      var x = Math.max(0, Math.min(from.x, e.clientX)), y = Math.max(0, Math.min(from.y, e.clientY));
      return { x: x, y: y, width: Math.min(innerWidth, Math.max(from.x, e.clientX)) - x, height: Math.min(innerHeight, Math.max(from.y, e.clientY)) - y };
    }
    function move(e) {
      var box = dragged(e);
      if (box) return draw(box, Math.round(box.width) + ' × ' + Math.round(box.height));
      over = hitAt(e.clientX, e.clientY);
      if (over) draw(boxOf(over), describe(over));
    }
    function release(e) {
      if (!from) return;
      var region = dragged(e), el;
      if (region) {
        el = hitAt(region.x + region.width / 2, region.y + region.height / 2);
        while (el && !holds(el, region) && parentOf(el)) el = parentOf(el);
      } else el = hitAt(from.x, from.y);
      from = null;
      el = el || document.documentElement;
      var cs = styleOf(el), box = region || boxOf(el), styles = [];
      STYLES.forEach(function (name) {
        var v = cs.getPropertyValue(name);
        if (v && !DULL[v] && !/^0px none/.test(v)) styles.push(name + ': ' + v);
      });
      end({
        url: location.href, title: norm(document.title, 200), region: !!region, element: describe(el), selector: selectorOf(el),
        text: norm(el.innerText || '', TEXT_MAX), html: htmlOf(el), styles: styles.join('; '),
        box: { x: box.x, y: box.y, width: box.width, height: box.height }, viewport: { width: innerWidth, height: innerHeight },
      });
    }
    function onEvent(e) {
      if (e.type === 'keydown' || e.type === 'keyup') {
        if (e.key !== 'Escape') return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.type === 'keydown') end(null);
      else if (e.type === 'pointermove') move(e);
      else if (e.type === 'pointerdown' && e.button === 0) from = { x: e.clientX, y: e.clientY };
      else if (e.type === 'pointerup' && e.button === 0) release(e);
    }
    /* The page still scrolls, by the box under the pointer. */
    function onWheel(e) {
      e.preventDefault();
      e.stopImmediatePropagation();
      for (var n = hitAt(e.clientX, e.clientY); n; n = parentOf(n)) {
        var cs = styleOf(n);
        var y = e.deltaY && /auto|scroll/.test(cs.overflowY) && n.scrollHeight > n.clientHeight;
        var x = e.deltaX && /auto|scroll/.test(cs.overflowX) && n.scrollWidth > n.clientWidth;
        if (x || y) { n.scrollBy({ left: e.deltaX, top: e.deltaY, behavior: 'instant' }); break; }
      }
      if (!n) window.scrollBy({ left: e.deltaX, top: e.deltaY, behavior: 'instant' });
      if (!from) move(e);
    }
    var HEARD = ['pointermove', 'pointerdown', 'pointerup', 'mousemove', 'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'keydown', 'keyup'];
    function end(answer) {
      if (S.endPick !== end) return;
      S.endPick = null;
      HEARD.forEach(function (name) { window.removeEventListener(name, onEvent, true); });
      window.removeEventListener('wheel', onWheel, true);
      /* The click that follows the release is still swallowed, and the outline is off the page before its picture is taken. */
      function swallow(e) { e.preventDefault(); e.stopImmediatePropagation(); }
      window.addEventListener('click', swallow, true);
      mark.style.display = tip.style.display = 'none';
      setTimeout(function () {
        window.removeEventListener('click', swallow, true);
        host.remove();
        setTimeout(function () { done(answer); }, 50);
      }, 50);
    }
    S.endPick = end;
    HEARD.forEach(function (name) { window.addEventListener(name, onEvent, true); });
    window.addEventListener('wheel', onWheel, { capture: true, passive: false });
    document.documentElement.appendChild(host);
    /* Over a dialog the page has open: the top layer is drawn in the order it was joined. */
    if (host.showPopover) { host.popover = 'manual'; try { host.showPopover(); } catch (e) { /* the z-index still puts it over the page */ } }
  });
})();
`;

/** Ends a pick under way, as Escape does. */
export const endPickScript = "window.__csAgent && window.__csAgent.endPick && window.__csAgent.endPick(null)";

export const unmarkFileInputsScript = "document.querySelectorAll('[data-cs-upload]').forEach(function (e) { e.removeAttribute('data-cs-upload'); });";

export const scrollStateScript =
  "({scrollX: Math.round(scrollX), scrollY: Math.round(scrollY), scrollHeight: document.documentElement.scrollHeight, viewportHeight: innerHeight})";

export const viewportSizeScript = "({w: innerWidth, h: innerHeight})";

/** The agent's `browser_eval` body, run in the page's own world: throws become values, so only a parse error rejects. */
export function evalWrapper(body: string): string {
  return `(async () => {
try {
  const __csValue = await (async () => {
${body}
  })();
  return { ok: true, value: __csValue === undefined ? null : __csValue };
} catch (e) {
  return { ok: false, error: String((e && e.stack) || e) };
}
})()`;
}
