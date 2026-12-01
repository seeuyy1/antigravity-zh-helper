(() => {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (window.__MY_AG_ZH_BOOTED__) return;
  window.__MY_AG_ZH_BOOTED__ = true;

  const EXACT = __EXACT_DICT__;
  const RAW_REGEX = __REGEX_RULES__;

  const REGEX = RAW_REGEX.map((r) => ({
    re: new RegExp(r.pattern, r.flags || ''),
    replace: r.replace
  }));

  const ATTRS = ['placeholder', 'title', 'aria-label'];
  const HAS_LATIN = /[A-Za-z]{2,}/;
  const IGNORE_SELECTOR = [
    'code', 'pre', 'textarea', 'input', 'script', 'style', 'svg',
    '.monaco-editor', '.xterm', '[contenteditable="true"]',
    '[data-markdown-root]', '.markdown-body'
  ].join(',');

  const LAST_WRITTEN = new WeakMap();
  const OBSERVED = new WeakSet();
  const PENDING_NODES = new Set();
  let scheduled = false;

  function isProtected(node) {
    const el = node.nodeType === 1 ? node : node.parentElement;
    if (!el) return true;
    if (el.closest(IGNORE_SELECTOR)) return true;
    const root = el.getRootNode();
    if (root && root.host) return isProtected(root.host);
    return false;
  }

  function translateText(raw) {
    if (!raw || !HAS_LATIN.test(raw)) return raw;
    const trimmed = raw.trim();
    if (!trimmed) return raw;

    if (Object.prototype.hasOwnProperty.call(EXACT, trimmed)) {
      return raw.replace(trimmed, () => EXACT[trimmed]);
    }
    for (const rule of REGEX) {
      if (rule.re.test(trimmed)) {
        const out = trimmed.replace(rule.re, rule.replace);
        return raw.replace(trimmed, () => out);
      }
    }
    return raw;
  }

  function processTextNode(node) {
    if (isProtected(node)) return;
    const cur = node.nodeValue;
    if (!cur || LAST_WRITTEN.get(node) === cur) return;
    const next = translateText(cur);
    if (next !== cur) {
      LAST_WRITTEN.set(node, next);
      node.nodeValue = next;
    }
  }

  function processAttrs(el) {
    if (isProtected(el)) return;
    for (const attr of ATTRS) {
      const cur = el.getAttribute(attr);
      if (!cur) continue;
      const next = translateText(cur);
      if (next !== cur) el.setAttribute(attr, next);
    }
  }

  function walk(root) {
    if (!root) return;
    if (root.nodeType === 3) {
      processTextNode(root);
      return;
    }
    if (root.nodeType === 1) {
      processAttrs(root);
      if (root.shadowRoot) {
        observe(root.shadowRoot);
        walk(root.shadowRoot);
      }
    }
    const walker = document.createTreeWalker(
      root,
      NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT
    );
    let cur;
    while ((cur = walker.nextNode())) {
      if (cur.nodeType === 3) processTextNode(cur);
      else if (cur.nodeType === 1) {
        processAttrs(cur);
        if (cur.shadowRoot) {
          observe(cur.shadowRoot);
          walk(cur.shadowRoot);
        }
      }
    }
  }

  function enqueue(node) {
    if (!node) return;
    PENDING_NODES.add(node);
    if (!scheduled) {
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        const batch = Array.from(PENDING_NODES);
        PENDING_NODES.clear();
        for (const n of batch) {
          if (n.isConnected) walk(n);
        }
      });
    }
  }

  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.type === 'characterData') enqueue(m.target);
      else if (m.type === 'attributes') enqueue(m.target);
      else if (m.type === 'childList') {
        for (const added of m.addedNodes) enqueue(added);
      }
    }
  });

  function observe(root) {
    if (!root || OBSERVED.has(root)) return;
    OBSERVED.add(root);
    observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ATTRS
    });
  }

  function boot() {
    if (!document.body) {
      setTimeout(boot, 100);
      return;
    }
    observe(document.body);
    walk(document.body);
  }

  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
