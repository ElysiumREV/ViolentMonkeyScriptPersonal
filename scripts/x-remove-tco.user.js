// ==UserScript==
// @name         X/Twitter - Remover encurtador t.co
// @namespace    https://github.com/ElysiumREV/ViolentMonkeyScriptPersonal
// @version      1.0.0
// @description  Substitui links t.co pelas URLs reais visualmente e no clique
// @author       ElysiumREV
// @homepageURL  https://github.com/ElysiumREV/ViolentMonkeyScriptPersonal
// @downloadURL  https://raw.githubusercontent.com/ElysiumREV/ViolentMonkeyScriptPersonal/main/scripts/x-remove-tco.user.js
// @updateURL    https://raw.githubusercontent.com/ElysiumREV/ViolentMonkeyScriptPersonal/main/scripts/x-remove-tco.user.js
// @match        https://x.com/*
// @match        https://twitter.com/*
// @match        https://mobile.x.com/*
// @match        https://mobile.twitter.com/*
// @run-at       document-start
// @inject-into  auto
// @grant        unsafeWindow
// @grant        GM_xmlhttpRequest
// @connect      t.co
// ==/UserScript==

(() => {
  'use strict';

  // === Configurações ===
  const CONFIG = {
    replaceVisibleText: true,   // Troca o texto exibido nos links de texto dos posts
    stripProtocol: true,        // Visualmente remove "https://" e "www." (o href continua completo)
    maxDisplayLength: 80,       // Limite visual para URLs gigantes (0 = nunca truncar)
    useNetworkFallback: true,   // Resolve t.co via GM_xmlhttpRequest se não veio no JSON
    networkTimeoutMs: 10000,    // Timeout das requisições de fallback
    maxConcurrentRequests: 4,   // Limite de requisições simultâneas no fallback
  };

  const HTTP_URL_REGEX = /^https?:\/\//i;
  const TCO_REGEX = /^https?:\/\/t\.co\/[A-Za-z0-9]+/i;
  const TCO_SELECTOR = 'a[href^="https://t.co/"], a[href^="http://t.co/"]';

  const urlMap = new Map();     // "https://t.co/xyz" -> "https://destino-real..."
  const inFlight = new Set();
  const failed = new Set();
  const requestQueue = [];
  let activeRequests = 0;

  const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

  // Necessário no Firefox para expor funções do sandbox do Violentmonkey à página
  function exportFn(fn) {
    return typeof exportFunction === 'function'
      ? exportFunction(fn, pageWin)
      : fn;
  }

  function normalizeTco(url) {
    if (typeof url !== 'string') return null;
    const match = url.match(TCO_REGEX);
    return match ? match[0].replace(/^http:\/\//i, 'https://') : null;
  }

  function isTcoUrl(url) {
    return typeof url === 'string' && TCO_REGEX.test(url);
  }

  function isSafeHttpUrl(url) {
    return typeof url === 'string' && HTTP_URL_REGEX.test(url) && !isTcoUrl(url);
  }

  function formatDisplayUrl(url) {
    let text = url;
    if (CONFIG.stripProtocol) {
      text = text.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');
    }
    if (CONFIG.maxDisplayLength > 0 && text.length > CONFIG.maxDisplayLength) {
      return text.slice(0, CONFIG.maxDisplayLength - 1) + '…';
    }
    return text;
  }

  // === 1. Extrai mapeamentos t.co -> expanded_url do JSON da API do X ===
  function walkJson(node) {
    if (!node || typeof node !== 'object') return false;
    let found = false;

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        if (walkJson(node[i])) found = true;
      }
      return found;
    }

    if (
      typeof node.url === 'string' &&
      isSafeHttpUrl(node.expanded_url)
    ) {
      const key = normalizeTco(node.url);
      if (key && !urlMap.has(key)) {
        urlMap.set(key, node.expanded_url);
        found = true;
      }
    }

    for (const key in node) {
      const val = node[key];
      if (val && typeof val === 'object') {
        if (walkJson(val)) found = true;
      }
    }

    return found;
  }

  function extractFromJsonText(text) {
    if (!text || !text.includes('t.co/')) return;
    try {
      const data = JSON.parse(text);
      if (walkJson(data)) scheduleFullScan();
    } catch {
      // Ignora respostas que não são JSON válido
    }
  }

  // === 2. Hook em XMLHttpRequest e fetch ===
  const origSend = pageWin.XMLHttpRequest?.prototype?.send;
  if (origSend) {
    pageWin.XMLHttpRequest.prototype.send = exportFn(function (...args) {
      try {
        this.addEventListener(
          'load',
          exportFn(function () {
            try {
              if (this.responseType === 'json') {
                if (this.response && walkJson(this.response)) {
                  scheduleFullScan();
                }
              } else if (
                (this.responseType === '' || this.responseType === 'text') &&
                typeof this.responseText === 'string' &&
                this.responseText.includes('t.co/')
              ) {
                extractFromJsonText(this.responseText);
              }
            } catch {}
          })
        );
      } catch {}
      return origSend.apply(this, args);
    });
  }

  const origFetch = pageWin.fetch;
  if (origFetch) {
    pageWin.fetch = exportFn(function (...args) {
      const promise = origFetch.apply(this, args);
      try {
        promise.then(
          exportFn((res) => {
            try {
              const ct = res.headers?.get?.('content-type') || '';
              if (ct.includes('json')) {
                res.clone().text().then(
                  exportFn((text) => extractFromJsonText(text)),
                  exportFn(() => {})
                );
              }
            } catch {}
          }),
          exportFn(() => {})
        );
      } catch {}
      return promise;
    });
  }

  // === 3. Fallback via GM_xmlhttpRequest (HEAD primeiro, GET se for meta-refresh) ===
  function parseTcoHtml(html) {
    if (!html) return null;
    try {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const meta = doc.querySelector('meta[http-equiv="refresh" i]');
      const content = meta?.getAttribute('content') || '';
      const metaMatch = content.match(/url\s*=\s*['"]?([^'">\s]+)/i);
      if (metaMatch?.[1] && isSafeHttpUrl(metaMatch[1])) {
        return metaMatch[1];
      }
    } catch {}

    const jsMatch = html.match(/location\.replace\(["'](https?:\/\/[^"']+)["']\)/i);
    const candidate = jsMatch ? jsMatch[1].replace(/\\\//g, '/') : null;
    return isSafeHttpUrl(candidate) ? candidate : null;
  }

  function enqueueNetworkResolve(tcoUrl) {
    if (
      !CONFIG.useNetworkFallback ||
      typeof GM_xmlhttpRequest !== 'function' ||
      urlMap.has(tcoUrl) ||
      inFlight.has(tcoUrl) ||
      failed.has(tcoUrl)
    ) {
      return;
    }

    inFlight.add(tcoUrl);
    requestQueue.push(tcoUrl);
    drainQueue();
  }

  function drainQueue() {
    while (activeRequests < CONFIG.maxConcurrentRequests && requestQueue.length > 0) {
      const tcoUrl = requestQueue.shift();
      if (urlMap.has(tcoUrl)) {
        inFlight.delete(tcoUrl);
        continue;
      }
      activeRequests++;
      resolveViaNetwork(tcoUrl);
    }
  }

  function resolveViaNetwork(tcoUrl) {
    let settled = false;

    const finish = (realUrl) => {
      if (settled) return;
      settled = true;
      activeRequests = Math.max(0, activeRequests - 1);
      inFlight.delete(tcoUrl);

      if (isSafeHttpUrl(realUrl)) {
        urlMap.set(tcoUrl, realUrl);
        scheduleFullScan();
      } else {
        failed.add(tcoUrl);
      }

      drainQueue();
    };

    // Primeiro tenta HEAD para não baixar o corpo de páginas/arquivos grandes
    GM_xmlhttpRequest({
      method: 'HEAD',
      url: tcoUrl,
      anonymous: true,
      timeout: CONFIG.networkTimeoutMs,
      onload(res) {
        if (isSafeHttpUrl(res.finalUrl)) {
          finish(res.finalUrl);
          return;
        }
        // Se o t.co respondeu 200 HTML com meta-refresh, faz GET só na página do t.co
        GM_xmlhttpRequest({
          method: 'GET',
          url: tcoUrl,
          anonymous: true,
          timeout: CONFIG.networkTimeoutMs,
          onload(getRes) {
            if (isSafeHttpUrl(getRes.finalUrl)) {
              finish(getRes.finalUrl);
            } else {
              finish(parseTcoHtml(getRes.responseText));
            }
          },
          onerror: () => finish(null),
          ontimeout: () => finish(null),
        });
      },
      onerror: () => finish(null),
      ontimeout: () => finish(null),
    });
  }

  // === 4. Reescrita visual e de clique no DOM ===
  function isInlineTextLink(anchor) {
    if (anchor.closest('[data-testid="card.wrapper"]')) return false;
    if (anchor.querySelector('img, video, svg, div')) return false;

    // Preserva links com texto customizado (ex.: X Articles)
    const currentText = (anchor.textContent || '').trim();
    if (!currentText || /\s/.test(currentText)) return false;

    return currentText.includes('.') || HTTP_URL_REGEX.test(currentText);
  }

  // Atualiza apenas nós de texto sem remover <span>s gerenciados pelo React
  function setAnchorTextSafely(anchor, displayText) {
    const walker = document.createTreeWalker(anchor, NodeFilter.SHOW_TEXT);
    const textNodes = [];
    let current;
    while ((current = walker.nextNode())) {
      textNodes.push(current);
    }

    if (textNodes.length === 0) {
      anchor.textContent = displayText;
      return;
    }

    let targetNode = textNodes.find((tn) => {
      const parent = tn.parentElement;
      return parent && !parent.closest('[aria-hidden="true"]');
    });
    if (!targetNode) targetNode = textNodes[0];

    targetNode.nodeValue = displayText;
    for (const tn of textNodes) {
      if (tn !== targetNode) tn.nodeValue = '';
    }
  }

  function applyRealUrl(anchor, realUrl) {
    anchor.href = realUrl;
    anchor.title = realUrl;

    if (CONFIG.replaceVisibleText && isInlineTextLink(anchor)) {
      setAnchorTextSafely(anchor, formatDisplayUrl(realUrl));
    }

    // Impede o React do X de interceptar o clique e ainda permite navegação nativa do <a>
    if (!anchor.dataset.tcoClickBound) {
      anchor.dataset.tcoClickBound = '1';
      anchor.addEventListener('click', (e) => {
        e.stopPropagation();
      });
    }
  }

  function processAnchor(anchor) {
    const key = normalizeTco(anchor.href);
    if (!key) return;

    const realUrl = urlMap.get(key);
    if (realUrl) {
      applyRealUrl(anchor, realUrl);
    } else {
      enqueueNetworkResolve(key);
    }
  }

  let scanScheduled = false;
  let fullScanQueued = false;
  const pendingRoots = new Set();
  const pendingAnchors = new Set();

  function flushScan() {
    scanScheduled = false;

    if (fullScanQueued) {
      fullScanQueued = false;
      pendingRoots.clear();
      pendingAnchors.clear();
      const links = document.querySelectorAll(TCO_SELECTOR);
      for (const a of links) processAnchor(a);
      return;
    }

    for (const a of pendingAnchors) {
      if (a.isConnected) processAnchor(a);
    }
    pendingAnchors.clear();

    for (const root of pendingRoots) {
      if (!root.isConnected) continue;
      if (root.tagName === 'A') {
        processAnchor(root);
      } else {
        const links = root.querySelectorAll(TCO_SELECTOR);
        for (const a of links) processAnchor(a);
      }
    }
    pendingRoots.clear();
  }

  function scheduleScan() {
    if (scanScheduled || !document.body) return;
    scanScheduled = true;
    requestAnimationFrame(flushScan);
  }

  function scheduleFullScan() {
    fullScanQueued = true;
    scheduleScan();
  }

  // === 5. Observa novos posts e re-renderizações do React ===
  function startObserver() {
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', startObserver, { once: true });
      return;
    }

    const observer = new MutationObserver((mutations) => {
      let dirty = false;
      for (const m of mutations) {
        if (m.type === 'attributes') {
          if (m.target.tagName === 'A') {
            pendingAnchors.add(m.target);
            dirty = true;
          }
        } else if (m.addedNodes.length > 0) {
          for (const node of m.addedNodes) {
            if (node.nodeType === Node.ELEMENT_NODE) {
              pendingRoots.add(node);
              dirty = true;
            }
          }
        }
      }
      if (dirty) scheduleScan();
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['href'],
    });

    scheduleFullScan();
  }

  startObserver();
})();
