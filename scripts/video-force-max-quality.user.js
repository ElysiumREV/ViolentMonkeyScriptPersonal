// ==UserScript==
// @name         Video - Forçar maior qualidade com fallback automático
// @namespace    https://github.com/ElysiumREV/ViolentMonkeyScriptPersonal
// @version      1.0.0
// @description  Força a maior qualidade disponível (YouTube, Twitch, X, Reddit e players HLS/web) e reduz 1 nível se ficar travado em buffering
// @author       ElysiumREV
// @homepageURL  https://github.com/ElysiumREV/ViolentMonkeyScriptPersonal
// @downloadURL  https://raw.githubusercontent.com/ElysiumREV/ViolentMonkeyScriptPersonal/main/scripts/video-force-max-quality.user.js
// @updateURL    https://raw.githubusercontent.com/ElysiumREV/ViolentMonkeyScriptPersonal/main/scripts/video-force-max-quality.user.js
// @match        *://*/*
// @run-at       document-start
// @inject-into  auto
// @grant        unsafeWindow
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// ==/UserScript==

(() => {
  'use strict';

  // === Configurações ===
  const CONFIG = {
    stallTimeoutMs: 45000,      // Tempo contínuo de buffering antes de reduzir 1 nível (padrão: 45s)
    showToast: true,            // Exibe aviso discreto no canto ao ajustar/reduzir qualidade
    toastDurationMs: 3000,      // Duração do aviso em ms
    enableHlsInterceptor: true, // Reescreve playlists master .m3u8 (X, Reddit, cursos, animes, embeds)
    debug: false,               // Logs detalhados no console
  };

  const HOST = (location.hostname || '').toLowerCase();
  const IS_YOUTUBE = /(^|\.)youtube\.com$|(^|\.)youtube-nocookie\.com$/i.test(HOST);
  const IS_TWITCH = /(^|\.)twitch\.tv$/i.test(HOST);
  const HLS_EXCLUDED = IS_YOUTUBE || IS_TWITCH;

  const STORAGE_DISABLED_KEY = 'disabled_hosts_v1';
  const STORAGE_TIMEOUT_KEY = 'stall_timeout_ms_v1';

  const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

  function log(...args) {
    if (CONFIG.debug) console.log('[VideoMaxQuality]', ...args);
  }

  function unwrap(obj) {
    try {
      return obj && obj.wrappedJSObject ? obj.wrappedJSObject : obj;
    } catch {
      return obj;
    }
  }

  function exportFn(fn) {
    return typeof exportFunction === 'function'
      ? exportFunction(fn, pageWin)
      : fn;
  }

  function cloneForPage(obj) {
    return typeof cloneInto === 'function'
      ? cloneInto(obj, pageWin)
      : obj;
  }

  // === Preferências persistentes e menu do Violentmonkey ===
  function getDisabledHosts() {
    try {
      const list = typeof GM_getValue === 'function' ? GM_getValue(STORAGE_DISABLED_KEY, []) : [];
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  function isHostDisabled() {
    return getDisabledHosts().includes(HOST);
  }

  function getStallTimeoutMs() {
    try {
      if (typeof GM_getValue === 'function') {
        const saved = Number(GM_getValue(STORAGE_TIMEOUT_KEY, CONFIG.stallTimeoutMs));
        if (Number.isFinite(saved) && saved >= 5000) return saved;
      }
    } catch {}
    return CONFIG.stallTimeoutMs;
  }

  let stallTimeoutMs = getStallTimeoutMs();
  const disabledOnThisHost = isHostDisabled();

  if (typeof GM_registerMenuCommand === 'function' && window === window.top) {
    GM_registerMenuCommand(
      disabledOnThisHost ? `Ativar neste site (${HOST})` : `Desativar neste site (${HOST})`,
      () => {
        const list = new Set(getDisabledHosts());
        if (list.has(HOST)) list.delete(HOST);
        else list.add(HOST);
        GM_setValue(STORAGE_DISABLED_KEY, Array.from(list));
        location.reload();
      }
    );

    GM_registerMenuCommand(
      `Tempo de buffering antes de reduzir: ${Math.round(stallTimeoutMs / 1000)}s`,
      () => {
        const input = prompt(
          'Segundos de buffering contínuo antes de reduzir 1 nível de qualidade (mín. 5):',
          String(Math.round(stallTimeoutMs / 1000))
        );
        if (input === null) return;
        const sec = Number(input.trim());
        if (!Number.isFinite(sec) || sec < 5) {
          alert('Informe um número válido (>= 5 segundos).');
          return;
        }
        stallTimeoutMs = Math.round(sec * 1000);
        GM_setValue(STORAGE_TIMEOUT_KEY, stallTimeoutMs);
        showToast(`Tempo de fallback ajustado para ${Math.round(stallTimeoutMs / 1000)}s`);
      }
    );
  }

  if (disabledOnThisHost) return;

  // === Toast discreto ===
  let toastEl = null;
  let toastTimer = null;

  function showToast(message) {
    if (!CONFIG.showToast || !document.body) return;
    try {
      if (!toastEl || !toastEl.isConnected) {
        toastEl = document.createElement('div');
        Object.assign(toastEl.style, {
          position: 'fixed',
          right: '16px',
          bottom: '16px',
          zIndex: '2147483647',
          background: 'rgba(18, 18, 22, 0.88)',
          color: '#f3f4f6',
          padding: '8px 12px',
          borderRadius: '8px',
          fontSize: '12px',
          fontFamily: 'system-ui, -apple-system, sans-serif',
          boxShadow: '0 4px 14px rgba(0, 0, 0, 0.35)',
          pointerEvents: 'none',
          opacity: '0',
          transition: 'opacity 180ms ease',
          backdropFilter: 'blur(6px)',
        });
        document.body.appendChild(toastEl);
      }
      toastEl.textContent = message;
      toastEl.style.opacity = '1';
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        if (toastEl) toastEl.style.opacity = '0';
      }, CONFIG.toastDurationMs);
    } catch {}
  }

  // === 1. Pré-configuração de início para Twitch ===
  if (IS_TWITCH) {
    try {
      localStorage.setItem('video-quality', JSON.stringify({ default: 'chunked' }));
      localStorage.setItem('s-qs-ts', String(Date.now()));
    } catch {}
  }

  // === 2. Interceptor de Master Playlist HLS (.m3u8) ===
  // Cobre X/Twitter, Reddit e players HLS empacotados (cursos, animes, embeds)
  let hlsTierOffset = 0;
  let hlsLastMaxTiers = 1;
  let hlsLastLabel = '';

  function looksLikeHlsUrl(url) {
    if (typeof url !== 'string' || !url) return false;
    return /\.m3u8([?#].*)?$/i.test(url) || /HLSPlaylist/i.test(url);
  }

  function isCodecSupported(codecsStr) {
    if (!codecsStr) return true;
    const ms = pageWin.MediaSource || window.MediaSource;
    if (!ms || typeof ms.isTypeSupported !== 'function') return true;

    const codecs = codecsStr.split(',').map((c) => c.trim()).filter(Boolean);
    for (const codec of codecs) {
      const isAudio = /^(mp4a|ac-3|ec-3|opus|flac|vorbis)/i.test(codec);
      const mime = isAudio
        ? `audio/mp4; codecs="${codec}"`
        : `video/mp4; codecs="${codec}"`;
      try {
        if (!ms.isTypeSupported(mime)) return false;
      } catch {
        return true;
      }
    }
    return true;
  }

  function parseStreamInfAttrs(line) {
    const attrs = {};
    const body = line.slice('#EXT-X-STREAM-INF:'.length);
    const regex = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/gi;
    let match;
    while ((match = regex.exec(body)) !== null) {
      const key = match[1].toUpperCase();
      let val = match[2].trim();
      if (val.startsWith('"') && val.endsWith('"')) {
        val = val.slice(1, -1);
      }
      attrs[key] = val;
    }
    return attrs;
  }

  function rewriteHlsMasterPlaylist(text, tierOffset) {
    if (
      typeof text !== 'string' ||
      !text.includes('#EXTM3U') ||
      !text.includes('#EXT-X-STREAM-INF:')
    ) {
      return null;
    }

    const lines = text.split(/\r?\n/);
    const headerLines = [];
    const variants = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith('#EXT-X-STREAM-INF:')) {
        const attrs = parseStreamInfAttrs(line);
        const blockLines = [line];

        let j = i + 1;
        while (j < lines.length) {
          const next = lines[j];
          blockLines.push(next);
          if (next.trim() && !next.trim().startsWith('#')) {
            break;
          }
          j++;
        }
        i = j;

        let width = 0;
        let height = 0;
        if (attrs.RESOLUTION) {
          const res = attrs.RESOLUTION.match(/(\d+)x(\d+)/i);
          if (res) {
            width = Number(res[1]) || 0;
            height = Number(res[2]) || 0;
          }
        }

        const bandwidth = Number(attrs.BANDWIDTH || attrs['AVERAGE-BANDWIDTH']) || 0;
        const fps = Number(attrs['FRAME-RATE']) || 0;
        const audioGroup = attrs.AUDIO || '';
        const supported = isCodecSupported(attrs.CODECS);

        variants.push({
          blockLines,
          width,
          height,
          pixels: width * height,
          bandwidth,
          fps,
          audioGroup,
          supported,
        });
      } else {
        headerLines.push(line);
      }
    }

    if (variants.length <= 1) return null;

    const supported = variants.filter((v) => v.supported);
    const pool = supported.length > 0 ? supported : variants;

    // Agrupa por resolução + FPS (ou bandwidth se não houver resolução)
    const tierMap = new Map();
    for (const v of pool) {
      const tierKey = v.pixels > 0
        ? `${v.width}x${v.height}@${Math.round(v.fps)}`
        : `bw:${v.bandwidth}`;

      if (!tierMap.has(tierKey)) {
        tierMap.set(tierKey, {
          pixels: v.pixels,
          height: v.height,
          fps: v.fps,
          maxBandwidth: v.bandwidth,
          byAudioGroup: new Map(),
        });
      }

      const tier = tierMap.get(tierKey);
      if (v.bandwidth > tier.maxBandwidth) tier.maxBandwidth = v.bandwidth;

      const prev = tier.byAudioGroup.get(v.audioGroup);
      if (!prev || v.bandwidth > prev.bandwidth) {
        tier.byAudioGroup.set(v.audioGroup, v);
      }
    }

    const tiers = Array.from(tierMap.values()).sort((a, b) => {
      if (b.pixels !== a.pixels) return b.pixels - a.pixels;
      if (b.fps !== a.fps) return b.fps - a.fps;
      return b.maxBandwidth - a.maxBandwidth;
    });

    if (tiers.length <= 1) return null;

    const safeIndex = Math.max(0, Math.min(tierOffset, tiers.length - 1));
    const chosen = tiers[safeIndex];

    hlsLastMaxTiers = tiers.length;
    hlsLastLabel = chosen.height > 0
      ? `${chosen.height}p${chosen.fps >= 48 ? Math.round(chosen.fps) : ''}`
      : `${Math.round(chosen.maxBandwidth / 1000)}kbps`;

    const out = headerLines.filter((l, idx) => !(idx === headerLines.length - 1 && l === ''));
    for (const v of chosen.byAudioGroup.values()) {
      out.push(...v.blockLines);
    }
    out.push('');

    log('HLS master reescrita:', { tiers: tiers.length, safeIndex, label: hlsLastLabel });
    return out.join('\n');
  }

  function installHlsInterceptors() {
    if (!CONFIG.enableHlsInterceptor || HLS_EXCLUDED) return;

    // Hook em fetch (só intercepta URLs que parecem HLS .m3u8; demais requisições passam intactas)
    const origFetch = pageWin.fetch;
    if (origFetch) {
      pageWin.fetch = exportFn(function (input) {
        const reqUrl = typeof input === 'string'
          ? input
          : (input && typeof input.url === 'string' ? input.url : '');

        const promise = origFetch.apply(this, arguments);
        if (!looksLikeHlsUrl(reqUrl)) return promise;

        const PagePromise = pageWin.Promise || Promise;
        return new PagePromise(
          exportFn((resolve, reject) => {
            promise.then(
              exportFn((res) => {
                Promise.resolve(maybeRewriteFetchResponse(res)).then(
                  (finalRes) => resolve(finalRes),
                  () => resolve(res)
                );
              }),
              exportFn((err) => reject(err))
            );
          })
        );
      });
    }

    function maybeRewriteFetchResponse(res) {
      try {
        if (!res || !res.ok) return res;
        return res.clone().text().then(
          exportFn((text) => {
            try {
              const rewritten = rewriteHlsMasterPlaylist(text, hlsTierOffset);
              if (!rewritten) return res;

              const headersObj = {};
              if (res.headers && typeof res.headers.forEach === 'function') {
                res.headers.forEach(exportFn((val, key) => {
                  if (key.toLowerCase() !== 'content-length') {
                    headersObj[key] = val;
                  }
                }));
              }

              const respInit = cloneForPage({
                status: res.status,
                statusText: res.statusText,
                headers: headersObj,
              });
              const newRes = new pageWin.Response(rewritten, respInit);
              try {
                Object.defineProperty(newRes, 'url', { value: res.url });
              } catch {}
              return newRes;
            } catch {
              return res;
            }
          }),
          exportFn(() => res)
        );
      } catch {
        return res;
      }
    }

    // Hook em XMLHttpRequest (redefine getter antes do onload da página disparar)
    const xhrProto = pageWin.XMLHttpRequest?.prototype;
    const origOpen = xhrProto?.open;
    const origSend = xhrProto?.send;
    const descResponseText = xhrProto ? Object.getOwnPropertyDescriptor(xhrProto, 'responseText') : null;
    const descResponse = xhrProto ? Object.getOwnPropertyDescriptor(xhrProto, 'response') : null;

    if (origOpen && origSend && descResponseText?.get && descResponse?.get) {
      const xhrUrlMap = new WeakMap();

      xhrProto.open = exportFn(function (method, url) {
        try {
          xhrUrlMap.set(this, typeof url === 'string' ? url : String(url || ''));
        } catch {}
        return origOpen.apply(this, arguments);
      });

      xhrProto.send = exportFn(function () {
        try {
          const url = xhrUrlMap.get(this) || '';
          if (looksLikeHlsUrl(url)) {
            let cachedRaw = null;
            let cachedRewritten = null;

            const getRewritten = (xhr, raw) => {
              if (xhr.readyState !== 4 || typeof raw !== 'string') return raw;
              if (raw === cachedRaw) return cachedRewritten;
              cachedRaw = raw;
              cachedRewritten = rewriteHlsMasterPlaylist(raw, hlsTierOffset) || raw;
              return cachedRewritten;
            };

            Object.defineProperty(this, 'responseText', {
              configurable: true,
              get: exportFn(function () {
                const raw = descResponseText.get.call(this);
                return getRewritten(this, raw);
              }),
            });

            Object.defineProperty(this, 'response', {
              configurable: true,
              get: exportFn(function () {
                const raw = descResponse.get.call(this);
                if (this.responseType === '' || this.responseType === 'text') {
                  return getRewritten(this, raw);
                }
                return raw;
              }),
            });
          }
        } catch {}
        return origSend.apply(this, arguments);
      });
    }
  }

  installHlsInterceptors();

  // === 3. Adaptadores de Player (controle live + downgrade de 1 nível) ===

  // --- 3.1 YouTube ---
  const YT_LABELS = {
    highres: '4320p+',
    hd2160: '2160p (4K)',
    hd1440: '1440p',
    hd1080: '1080p',
    hd720: '720p',
    large: '480p',
    medium: '360p',
    small: '240p',
    tiny: '144p',
  };

  function getYouTubePlayer(video) {
    const el = video?.closest?.('.html5-video-player') || document.getElementById('movie_player');
    const p = unwrap(el);
    if (
      p &&
      typeof p.getAvailableQualityLevels === 'function' &&
      typeof p.setPlaybackQualityRange === 'function'
    ) {
      return p;
    }
    return null;
  }

  const ytAppliedVideoIds = new WeakMap();
  const ytTrackedQuality = new WeakMap();

  const YouTubeAdapter = {
    name: 'YouTube',
    matches: () => IS_YOUTUBE,
    getLevels(player) {
      try {
        const raw = player.getAvailableQualityLevels() || [];
        return Array.from(raw).filter((q) => q && q !== 'auto' && q !== 'unknown');
      } catch {
        return [];
      }
    },
    applyMax(video) {
      const player = getYouTubePlayer(video);
      if (!player) return false;

      const levels = this.getLevels(player);
      if (levels.length === 0) return false;

      const videoId = (() => {
        try {
          return player.getVideoData?.()?.video_id || location.href;
        } catch {
          return location.href;
        }
      })();

      if (ytAppliedVideoIds.get(video) === videoId) return true;

      const best = levels[0];
      try {
        player.setPlaybackQualityRange(best, best);
        if (typeof player.setPlaybackQuality === 'function') {
          player.setPlaybackQuality(best);
        }
        ytAppliedVideoIds.set(video, videoId);
        ytTrackedQuality.set(video, best);
        log('YouTube qualidade máxima aplicada:', best, levels);
        return true;
      } catch {
        return false;
      }
    },
    stepDown(video) {
      const player = getYouTubePlayer(video);
      if (!player) return false;

      const levels = this.getLevels(player);
      if (levels.length <= 1) return false;

      let current = ytTrackedQuality.get(video);
      try {
        const live = player.getPlaybackQuality?.();
        if (live && levels.includes(live)) current = live;
      } catch {}

      let idx = levels.indexOf(current);
      if (idx === -1) idx = 0;

      const next = levels[idx + 1];
      if (!next) {
        showToast('YouTube já está na menor qualidade disponível');
        return false;
      }

      try {
        player.setPlaybackQualityRange(next, next);
        if (typeof player.setPlaybackQuality === 'function') {
          player.setPlaybackQuality(next);
        }
        ytTrackedQuality.set(video, next);
        const label = YT_LABELS[next] || next;
        showToast(`Buffering (${Math.round(stallTimeoutMs / 1000)}s) → YouTube: ${label}`);
        log('YouTube reduziu 1 nível:', current, '->', next);
        return true;
      } catch {
        return false;
      }
    },
  };

  // --- 3.2 Twitch ---
  function findTwitchPlayer(video) {
    const root = video?.closest?.('.video-player, [data-a-target="video-player"]') || video;
    const rawRoot = unwrap(root);
    if (!rawRoot) return null;

    const fiberKey = Object.keys(rawRoot).find(
      (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')
    );
    if (!fiberKey) return null;

    const visited = new Set();
    const queue = [rawRoot[fiberKey]];
    let steps = 0;

    while (queue.length > 0 && steps < 250) {
      steps++;
      const node = queue.shift();
      if (!node || typeof node !== 'object' || visited.has(node)) continue;
      visited.add(node);

      const candidates = [
        node.stateNode,
        node.memoizedProps?.mediaPlayerInstance,
        node.memoizedProps?.player,
        node.memoizedState?.memoizedState,
      ];

      for (const c of candidates) {
        if (
          c &&
          typeof c === 'object' &&
          typeof c.getQualities === 'function' &&
          typeof c.setQuality === 'function'
        ) {
          return c;
        }
        if (
          c &&
          typeof c === 'object' &&
          c.core &&
          typeof c.core.getQualities === 'function' &&
          typeof c.core.setQuality === 'function'
        ) {
          return c.core;
        }
      }

      if (node.return) queue.push(node.return);
      if (node.child) queue.push(node.child);
    }

    return null;
  }

  const twitchApplied = new WeakSet();

  const TwitchAdapter = {
    name: 'Twitch',
    matches: () => IS_TWITCH,
    getQualities(player) {
      try {
        const list = Array.from(player.getQualities() || []);
        return list
          .filter((q) => q && q.group !== 'auto')
          .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
      } catch {
        return [];
      }
    },
    applyMax(video) {
      if (twitchApplied.has(video)) return true;
      const player = findTwitchPlayer(video);
      if (!player) return false;

      const list = this.getQualities(player);
      if (list.length === 0) return false;

      try {
        player.setAutoQualityMode?.(false);
        player.setQuality(list[0]);
        twitchApplied.add(video);
        log('Twitch qualidade máxima aplicada:', list[0].name || list[0].group);
        return true;
      } catch {
        return false;
      }
    },
    stepDown(video) {
      const player = findTwitchPlayer(video);
      if (!player) return false;

      const list = this.getQualities(player);
      if (list.length <= 1) return false;

      let currentGroup = '';
      try {
        currentGroup = player.getQuality?.()?.group || '';
      } catch {}

      let idx = list.findIndex((q) => q.group === currentGroup);
      if (idx === -1) idx = 0;

      const next = list[idx + 1];
      if (!next) {
        showToast('Twitch já está na menor qualidade disponível');
        return false;
      }

      try {
        player.setAutoQualityMode?.(false);
        player.setQuality(next);
        showToast(`Buffering (${Math.round(stallTimeoutMs / 1000)}s) → Twitch: ${next.name || next.group}`);
        return true;
      } catch {
        return false;
      }
    },
  };

  // --- 3.3 Players Web Comuns (HLS.js, Shaka, JWPlayer, Video.js, Dash.js, Plyr) ---
  function discoverWebPlayer(video) {
    const v = unwrap(video);

    // 1) Instância HLS.js anexada ao vídeo ou global
    const hlsCandidates = [v?.hls, v?._hls, v?.player?.hls, pageWin.hls];
    for (const h of hlsCandidates) {
      if (
        h &&
        Array.isArray(h.levels) &&
        h.levels.length > 1 &&
        'currentLevel' in h
      ) {
        return { type: 'hlsjs', instance: h };
      }
    }

    // 2) Shaka Player (inclui <shreddit-player> / embeds que expõem shakaPlayer)
    const shakaCandidates = [v?.shakaPlayer, v?.player, pageWin.shakaPlayer];
    for (const s of shakaCandidates) {
      if (
        s &&
        typeof s.getVariantTracks === 'function' &&
        typeof s.selectVariantTrack === 'function'
      ) {
        return { type: 'shaka', instance: s };
      }
    }

    // 3) JWPlayer
    if (typeof pageWin.jwplayer === 'function') {
      try {
        const container = video.closest?.('.jwplayer');
        const jw = container?.id ? pageWin.jwplayer(container.id) : pageWin.jwplayer();
        if (jw && typeof jw.getQualityLevels === 'function' && typeof jw.setCurrentQuality === 'function') {
          return { type: 'jwplayer', instance: jw };
        }
      } catch {}
    }

    // 4) Video.js + qualityLevels plugin
    const vjsEl = video.closest?.('.video-js');
    const vjsPlayer = unwrap(vjsEl)?.player || (vjsEl?.id && pageWin.videojs?.getPlayer?.(vjsEl.id));
    if (vjsPlayer && typeof vjsPlayer.qualityLevels === 'function') {
      return { type: 'videojs', instance: vjsPlayer };
    }

    // 5) dash.js
    const dashCandidates = [v?.dashPlayer, pageWin.dashPlayer];
    for (const d of dashCandidates) {
      if (
        d &&
        typeof d.getBitrateInfoListFor === 'function' &&
        typeof d.setQualityFor === 'function'
      ) {
        return { type: 'dashjs', instance: d };
      }
    }

    // 6) Plyr
    const plyr = unwrap(video.closest?.('.plyr'))?.plyr;
    if (plyr && Array.isArray(plyr.config?.quality?.options) && plyr.config.quality.options.length > 1) {
      return { type: 'plyr', instance: plyr };
    }

    return null;
  }

  const webApplied = new WeakSet();
  const webTierState = new WeakMap();

  const GenericWebPlayerAdapter = {
    name: 'WebPlayer',
    matches: () => !IS_YOUTUBE && !IS_TWITCH,

    applyTier(video, found, tierIndex, isStepDown) {
      const { type, instance } = found;

      try {
        if (type === 'hlsjs') {
          const sorted = instance.levels
            .map((lvl, idx) => ({
              idx,
              height: lvl.height || 0,
              bitrate: lvl.bitrate || 0,
            }))
            .sort((a, b) => (b.height - a.height) || (b.bitrate - a.bitrate));

          if (sorted.length <= 1 || tierIndex >= sorted.length) return false;
          const target = sorted[tierIndex];
          instance.currentLevel = target.idx;
          instance.nextLevel = target.idx;
          instance.loadLevel = target.idx;
          webTierState.set(video, tierIndex);

          if (isStepDown) {
            const label = target.height ? `${target.height}p` : `${Math.round(target.bitrate / 1000)}kbps`;
            showToast(`Buffering (${Math.round(stallTimeoutMs / 1000)}s) → Qualidade: ${label}`);
          }
          return true;
        }

        if (type === 'shaka') {
          const tracks = Array.from(instance.getVariantTracks() || []);
          const byHeight = new Map();
          for (const t of tracks) {
            const key = t.height || t.bandwidth || 0;
            const prev = byHeight.get(key);
            if (!prev || (t.bandwidth || 0) > (prev.bandwidth || 0)) {
              byHeight.set(key, t);
            }
          }
          const sorted = Array.from(byHeight.values()).sort(
            (a, b) => ((b.height || 0) - (a.height || 0)) || ((b.bandwidth || 0) - (a.bandwidth || 0))
          );

          if (sorted.length <= 1 || tierIndex >= sorted.length) return false;
          const target = sorted[tierIndex];
          instance.configure?.(cloneForPage({ abr: { enabled: false } }));
          instance.selectVariantTrack(target, true);
          webTierState.set(video, tierIndex);

          if (isStepDown) {
            const label = target.height ? `${target.height}p` : `${Math.round((target.bandwidth || 0) / 1000)}kbps`;
            showToast(`Buffering (${Math.round(stallTimeoutMs / 1000)}s) → Qualidade: ${label}`);
          }
          return true;
        }

        if (type === 'jwplayer') {
          const levels = Array.from(instance.getQualityLevels() || []);
          const indexed = levels
            .map((lvl, idx) => ({
              idx,
              label: lvl.label || '',
              height: lvl.height || 0,
              bitrate: lvl.bitrate || 0,
            }))
            .filter((lvl) => lvl.label.toLowerCase() !== 'auto')
            .sort((a, b) => (b.height - a.height) || (b.bitrate - a.bitrate));

          if (indexed.length <= 1 || tierIndex >= indexed.length) return false;
          const target = indexed[tierIndex];
          instance.setCurrentQuality(target.idx);
          webTierState.set(video, tierIndex);

          if (isStepDown) {
            showToast(`Buffering (${Math.round(stallTimeoutMs / 1000)}s) → Qualidade: ${target.label || `${target.height}p`}`);
          }
          return true;
        }

        if (type === 'videojs') {
          const ql = instance.qualityLevels();
          const list = [];
          for (let i = 0; i < ql.length; i++) {
            list.push({ idx: i, height: ql[i].height || 0, bitrate: ql[i].bitrate || 0 });
          }
          list.sort((a, b) => (b.height - a.height) || (b.bitrate - a.bitrate));

          if (list.length <= 1 || tierIndex >= list.length) return false;
          const target = list[tierIndex];
          for (let i = 0; i < ql.length; i++) {
            ql[i].enabled = i === target.idx;
          }
          webTierState.set(video, tierIndex);

          if (isStepDown) {
            const label = target.height ? `${target.height}p` : `${Math.round(target.bitrate / 1000)}kbps`;
            showToast(`Buffering (${Math.round(stallTimeoutMs / 1000)}s) → Qualidade: ${label}`);
          }
          return true;
        }

        if (type === 'dashjs') {
          const list = Array.from(instance.getBitrateInfoListFor('video') || [])
            .map((info, idx) => ({
              idx: info.qualityIndex ?? idx,
              height: info.height || 0,
              bitrate: info.bitrate || 0,
            }))
            .sort((a, b) => (b.height - a.height) || (b.bitrate - a.bitrate));

          if (list.length <= 1 || tierIndex >= list.length) return false;
          const target = list[tierIndex];
          instance.updateSettings?.(
            cloneForPage({ streaming: { abr: { autoSwitchBitrate: { video: false } } } })
          );
          instance.setQualityFor('video', target.idx);
          webTierState.set(video, tierIndex);

          if (isStepDown) {
            const label = target.height ? `${target.height}p` : `${Math.round(target.bitrate / 1000)}kbps`;
            showToast(`Buffering (${Math.round(stallTimeoutMs / 1000)}s) → Qualidade: ${label}`);
          }
          return true;
        }

        if (type === 'plyr') {
          const opts = Array.from(instance.config.quality.options)
            .map(Number)
            .filter((n) => Number.isFinite(n) && n > 0)
            .sort((a, b) => b - a);

          if (opts.length <= 1 || tierIndex >= opts.length) return false;
          instance.quality = opts[tierIndex];
          webTierState.set(video, tierIndex);

          if (isStepDown) {
            showToast(`Buffering (${Math.round(stallTimeoutMs / 1000)}s) → Qualidade: ${opts[tierIndex]}p`);
          }
          return true;
        }
      } catch (err) {
        log('Erro no adaptador genérico:', type, err);
      }
      return false;
    },

    applyMax(video) {
      if (webApplied.has(video)) return true;
      const found = discoverWebPlayer(video);
      if (!found) return false;
      if (this.applyTier(video, found, 0, false)) {
        webApplied.add(video);
        return true;
      }
      return false;
    },

    stepDown(video) {
      const found = discoverWebPlayer(video);
      if (found) {
        const currentTier = webTierState.get(video) ?? 0;
        return this.applyTier(video, found, currentTier + 1, true);
      }

      // Fallback para players que usaram nosso interceptor HLS (.m3u8)
      if (CONFIG.enableHlsInterceptor && !HLS_EXCLUDED && hlsLastMaxTiers > 1) {
        if (hlsTierOffset < hlsLastMaxTiers - 1) {
          hlsTierOffset++;
          const directSrc = video.currentSrc || video.src || '';
          if (looksLikeHlsUrl(directSrc) && !directSrc.startsWith('blob:')) {
            const savedTime = video.currentTime;
            video.src = directSrc;
            video.currentTime = savedTime;
            video.play?.().catch(() => {});
            showToast(`Buffering (${Math.round(stallTimeoutMs / 1000)}s) → HLS reduzido em 1 nível`);
          } else {
            showToast(
              `Buffering (${Math.round(stallTimeoutMs / 1000)}s) → próximo carregamento HLS reduzido em 1 nível`
            );
          }
          log('HLS tierOffset incrementado para:', hlsTierOffset, 'de', hlsLastMaxTiers);
          return true;
        }
      }

      return false;
    },
  };

  const ADAPTERS = [YouTubeAdapter, TwitchAdapter, GenericWebPlayerAdapter];

  function getActiveAdapter() {
    for (const adapter of ADAPTERS) {
      if (adapter.matches()) return adapter;
    }
    return null;
  }

  const retryingVideos = new WeakSet();

  function tryApplyMaxWithRetries(video) {
    const adapter = getActiveAdapter();
    if (!adapter) return;

    if (adapter.applyMax(video)) return;
    if (retryingVideos.has(video)) return;
    retryingVideos.add(video);

    // Players SPA (YouTube/Twitch/Shaka) podem demorar alguns instantes para popular os níveis
    let attempts = 0;
    const retryTimer = setInterval(() => {
      attempts++;
      if (!video.isConnected || adapter.applyMax(video) || attempts >= 15) {
        clearInterval(retryTimer);
        retryingVideos.delete(video);
      }
    }, 500);
  }

  // === 4. Monitor Universal de Buffering (Stall Detector) ===
  const monitoredVideos = new Map(); // video -> { lastTime, stallStart }
  let monitorInterval = null;

  function ensureMonitorRunning() {
    if (monitorInterval || monitoredVideos.size === 0) return;

    monitorInterval = setInterval(() => {
      if (monitoredVideos.size === 0) {
        clearInterval(monitorInterval);
        monitorInterval = null;
        return;
      }

      const now = Date.now();
      const isHidden = document.visibilityState === 'hidden';

      for (const [video, state] of monitoredVideos.entries()) {
        if (!video.isConnected || video.paused || video.ended) {
          monitoredVideos.delete(video);
          continue;
        }

        if (isHidden) {
          state.stallStart = null;
          state.lastTime = video.currentTime;
          continue;
        }

        const currentTime = video.currentTime;
        if (Math.abs(currentTime - state.lastTime) >= 0.05) {
          state.lastTime = currentTime;
          state.stallStart = null;
          continue;
        }

        // Vídeo está em play, aba visível e currentTime parado
        if (state.stallStart === null) {
          state.stallStart = now;
        } else if (now - state.stallStart >= stallTimeoutMs) {
          state.stallStart = now; // Reinicia contagem caso o novo nível também trave
          const adapter = getActiveAdapter();
          log('Stall detectado após', stallTimeoutMs, 'ms em', adapter?.name);
          adapter?.stepDown(video);
        }
      }
    }, 1000);
  }

  function trackVideo(video) {
    if (!video || video.tagName !== 'VIDEO') return;
    if (!monitoredVideos.has(video)) {
      monitoredVideos.set(video, {
        lastTime: video.currentTime || 0,
        stallStart: null,
      });
    }
    ensureMonitorRunning();
  }

  function resetVideoStall(video) {
    const state = monitoredVideos.get(video);
    if (state) {
      state.stallStart = null;
      state.lastTime = video.currentTime || 0;
    }
  }

  // === 5. Descoberta de <video> (incluindo Shadow DOM como Reddit <shreddit-player>) ===
  function bindMediaListeners(root) {
    if (!root || typeof root.addEventListener !== 'function') return;

    const onVideoActive = (e) => {
      const target = e.target;
      if (!target || target.tagName !== 'VIDEO') return;
      tryApplyMaxWithRetries(target);
      if (!target.paused && !target.ended) {
        trackVideo(target);
      }
    };

    const onVideoReset = (e) => {
      const target = e.target;
      if (!target || target.tagName !== 'VIDEO') return;
      if (e.type === 'pause' || e.type === 'ended') {
        monitoredVideos.delete(target);
      } else {
        resetVideoStall(target);
      }
    };

    root.addEventListener('loadedmetadata', onVideoActive, true);
    root.addEventListener('play', onVideoActive, true);
    root.addEventListener('playing', onVideoActive, true);
    root.addEventListener('waiting', onVideoActive, true);
    root.addEventListener('stalled', onVideoActive, true);

    root.addEventListener('seeking', onVideoReset, true);
    root.addEventListener('loadstart', onVideoReset, true);
    root.addEventListener('emptied', onVideoReset, true);
    root.addEventListener('pause', onVideoReset, true);
    root.addEventListener('ended', onVideoReset, true);
  }

  bindMediaListeners(document);

  // Captura Shadow Roots abertos/fechados criados dinamicamente (ex.: <shreddit-player>)
  const origAttachShadow = pageWin.Element?.prototype?.attachShadow;
  if (origAttachShadow) {
    pageWin.Element.prototype.attachShadow = exportFn(function () {
      const shadowRoot = origAttachShadow.apply(this, arguments);
      try {
        bindMediaListeners(shadowRoot);
      } catch {}
      return shadowRoot;
    });
  }

  // Navegação SPA do YouTube
  if (IS_YOUTUBE) {
    window.addEventListener('yt-navigate-finish', () => {
      const video = document.querySelector('video');
      if (video) {
        ytAppliedVideoIds.delete(video);
        tryApplyMaxWithRetries(video);
      }
    });
  }
})();
