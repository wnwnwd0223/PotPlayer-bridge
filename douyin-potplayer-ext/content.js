// Content script (ISOLATED world): floating "PotPlayer" button + Alt+P shortcut on www.douyin.com
(() => {
  if (window.__dy2potContentLoaded) return;
  window.__dy2potContentLoaded = true;

  const DEFAULT_SETTINGS = {
    autoPause: true,
    syncSeek: true
  };

  let barEl = null;
  let toastEl = null;
  let toastTimer = null;
  let layoutRaf = 0;
  let layoutTimer = 0;
  let resizeObserver = null;
  let observedHeader = null;
  let domObserver = null;
  let lastLayoutSig = '';
  let lastHeaderGap = null; // remember last header slot so video-free flicker doesn't jump

  const FULL_BAR_WIDTH = 166;    // ▶ PotPlayer + 弹幕
  const COMPACT_BAR_WIDTH = 122; // ▶ Pot + 弹幕
  const MINI_BAR_WIDTH = 66;     // ▶ + 弹

  function getSettings() {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get(DEFAULT_SETTINGS, (res) => {
          resolve({ ...DEFAULT_SETTINGS, ...(res || {}) });
        });
      } catch {
        resolve({ ...DEFAULT_SETTINGS });
      }
    });
  }

  function findActiveVideo() {
    const videos = Array.from(document.querySelectorAll('video'));
    if (!videos.length) return null;

    const vw = window.innerWidth || document.documentElement.clientWidth;
    const vh = window.innerHeight || document.documentElement.clientHeight;

    let best = null;
    let bestScore = -1;

    for (const v of videos) {
      const rect = v.getBoundingClientRect();
      if (rect.width < 120 || rect.height < 120) continue;

      const xOverlap = Math.max(0, Math.min(rect.right, vw) - Math.max(rect.left, 0));
      const yOverlap = Math.max(0, Math.min(rect.bottom, vh) - Math.max(rect.top, 0));
      const visibleArea = xOverlap * yOverlap;
      if (visibleArea <= 0) continue;

      let score = visibleArea;
      if (!v.paused && v.readyState >= 2) score *= 4;
      if (v.readyState >= 2) score *= 1.5;

      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    }
    return best;
  }

  function queryMainWorld(videoEl) {
    return new Promise((resolve) => {
      const reqId = `r_${Date.now()}_${Math.random().toString(36).slice(2)}`;
      if (videoEl) videoEl.setAttribute('data-dy2pot-active', '1');

      let done = false;
      const onReply = (ev) => {
        if (!ev.detail || ev.detail.reqId !== reqId) return;
        done = true;
        window.removeEventListener('dy2pot:reply', onReply);
        if (videoEl) videoEl.removeAttribute('data-dy2pot-active');
        resolve(ev.detail);
      };

      window.addEventListener('dy2pot:reply', onReply);
      window.dispatchEvent(new CustomEvent('dy2pot:query', { detail: { reqId } }));

      setTimeout(() => {
        if (!done) {
          window.removeEventListener('dy2pot:reply', onReply);
          if (videoEl) videoEl.removeAttribute('data-dy2pot-active');
          resolve({ url: '', title: '', awemeId: '', source: '' });
        }
      }, 200);
    });
  }

  function getSniffedFromBackground() {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: 'GET_SNIFFED_VIDEOS' }, (resp) => {
          if (chrome.runtime.lastError || !resp) {
            resolve([]);
            return;
          }
          resolve(resp.videos || []);
        });
      } catch {
        resolve([]);
      }
    });
  }

  function formatSeek(seconds) {
    const s = Math.floor(Number(seconds) || 0);
    if (s <= 1) return '';
    const hh = String(Math.floor(s / 3600)).padStart(2, '0');
    const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  }

  function sanitizeTitle(raw) {
    if (!raw) return '';
    return String(raw)
      .replace(/[\r\n\t"]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60);
  }

  function launchPotPlayer(videoUrl, { seekStr = '', title = '' } = {}) {
    const cleanUrl = String(videoUrl || '').replace(/["\r\n]/g, '').trim();
    if (!cleanUrl) return false;

    const parts = [`"${cleanUrl}"`, '/referer="https://www.douyin.com/"'];
    if (seekStr) parts.push(`/seek=${seekStr}`);
    const cleanTitle = sanitizeTitle(title);
    if (cleanTitle) parts.push(`/title="${cleanTitle}"`);
    parts.push('/current');

    const uri = `potplayer:${encodeURIComponent(parts.join(' '))}`;

    const a = document.createElement('a');
    a.href = uri;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => a.remove(), 500);
    return true;
  }

  function positionToast() {
    if (!toastEl) return;
    const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
    if (barEl && barEl.style.display !== 'none') {
      const r = barEl.getBoundingClientRect();
      const top = Math.min(window.innerHeight - 60, Math.max(12, Math.round(r.bottom + 10)));
      const right = Math.max(12, Math.round(vw - r.right));
      toastEl.style.top = `${top}px`;
      toastEl.style.right = `${right}px`;
    } else {
      toastEl.style.top = '72px';
      toastEl.style.right = '22px';
    }
  }

  function showToast(text, isError = false) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.id = 'dy2pot-toast';
      document.documentElement.appendChild(toastEl);
    }
    positionToast();
    toastEl.textContent = text;
    toastEl.classList.toggle('dy2pot-toast-err', isError);
    toastEl.classList.add('dy2pot-toast-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl?.classList.remove('dy2pot-toast-show');
    }, 2600);
  }

  function guessPageTitle() {
    const t = (document.title || '').replace(/\s*-\s*抖音.*$/, '').trim();
    if (t && t !== '抖音-记录美好生活') return t;
    const descEl = document.querySelector('[data-e2e="video-desc"], [data-e2e="detail-video-info-desc"]');
    if (descEl && descEl.textContent) return descEl.textContent.trim();
    return '';
  }

  function playViaHub(payload) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: 'PLAY_VIA_HUB', payload }, (resp) => {
          if (chrome.runtime.lastError || !resp) {
            resolve({ ok: false, usedHub: false });
            return;
          }
          resolve(resp);
        });
      } catch {
        resolve({ ok: false, usedHub: false });
      }
    });
  }

  async function triggerPlay(explicitUrl = '') {
    const settings = await getSettings();
    const videoEl = findActiveVideo();

    let finalUrl = explicitUrl;
    let urlList = [];
    let title = '';
    let awemeId = '';
    let danmaku = [];
    let videoWidth = videoEl ? Number(videoEl.videoWidth || 0) : 0;
    let videoHeight = videoEl ? Number(videoEl.videoHeight || 0) : 0;
    let source = explicitUrl ? 'manual' : '';

    const mainInfo = await queryMainWorld(videoEl);
    if (mainInfo) {
      if (!finalUrl && mainInfo.url) {
        finalUrl = mainInfo.url;
        source = mainInfo.source || 'page';
      }
      if (Array.isArray(mainInfo.urlList)) urlList = mainInfo.urlList;
      if (mainInfo.title) title = mainInfo.title;
      if (mainInfo.awemeId) awemeId = mainInfo.awemeId;
      if (Array.isArray(mainInfo.danmaku)) danmaku = mainInfo.danmaku;
      if (mainInfo.videoWidth) videoWidth = mainInfo.videoWidth;
      if (mainInfo.videoHeight) videoHeight = mainInfo.videoHeight;
    }

    const sniffed = await getSniffedFromBackground();
    if (!finalUrl && sniffed.length > 0) {
      finalUrl = sniffed[0].url;
      source = 'webRequest';
    }
    if (sniffed.length > 0) {
      for (const s of sniffed.slice(0, 3)) {
        if (s.url && !urlList.includes(s.url)) urlList.push(s.url);
      }
    }

    if (!finalUrl) {
      showToast('暂未抓到视频直链：请先让视频播放 1 秒，或点右上角扩展图标 / 猫抓查看', true);
      return { ok: false, reason: 'NO_URL' };
    }

    let seekStr = '';
    if (videoEl) {
      if (settings.syncSeek && Number.isFinite(videoEl.currentTime) && videoEl.currentTime > 1.5) {
        if (!Number.isFinite(videoEl.duration) || videoEl.duration - videoEl.currentTime > 2) {
          seekStr = formatSeek(videoEl.currentTime);
        }
      }
      if (settings.autoPause && !videoEl.paused) {
        try {
          videoEl.pause();
        } catch {}
      }
    }

    if (!title) title = guessPageTitle();

    // Prefer local Unified Danmaku Hub (proxies Douyin stream over local HTTP + generates ASS danmaku)
    const hubRes = await playViaHub({
      url: finalUrl,
      urlList,
      userAgent: navigator.userAgent,
      awemeId,
      title,
      seekStr,
      videoWidth,
      videoHeight,
      danmaku
    });

    if (hubRes && hubRes.usedHub && hubRes.ok) {
      const seekNote = seekStr ? ` · 进度 ${seekStr}` : '';
      let dmNote = '';
      if (!hubRes.danmakuEnabled) {
        dmNote = '（弹幕已关）';
      } else if (hubRes.keptCount > 0) {
        dmNote = `（含 ${hubRes.keptCount} 条弹幕 · Alt+D 开关）`;
      } else {
        dmNote = '（本视频暂无弹幕）';
      }
      showToast(`已发送到 PotPlayer${seekNote}${dmNote}`);
      return { ok: true, source, url: finalUrl, usedHub: true, keptCount: hubRes.keptCount };
    }

    // Fallback to potplayer: custom protocol if Danmaku Hub isn't running
    launchPotPlayer(finalUrl, { seekStr, title });
    const seekNote = seekStr ? `（进度 ${seekStr}）` : '';
    showToast(`已通过协议发送到 PotPlayer${seekNote}（未启动弹幕服务）`);
    return { ok: true, source, url: finalUrl, usedHub: false };
  }

  function isOurNode(el) {
    if (!el || !el.closest) return false;
    return !!(el.closest('#dy2pot-bar') || el.closest('#dy2pot-toast'));
  }

  function isElementVisible(el) {
    if (!el || isOurNode(el)) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
      return false;
    }
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  }

  function findDouyinHeader() {
    const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
    const candidates = Array.from(
      document.querySelectorAll('header, [data-e2e="douyin-header"], #douyin-header')
    );

    for (const el of candidates) {
      if (!isElementVisible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.top >= -4 && r.top <= 12 && r.height >= 40 && r.height <= 96 && r.width >= vw * 0.55) {
        return el;
      }
    }

    // Fallback: locate top bar from search input
    const input = document.querySelector(
      'input[data-e2e="searchbar-input"], input[placeholder*="搜索"], input[type="search"]'
    );
    if (input && isElementVisible(input)) {
      let cur = input.parentElement;
      for (let i = 0; i < 12 && cur && cur !== document.body; i++, cur = cur.parentElement) {
        const r = cur.getBoundingClientRect();
        if (r.top >= -4 && r.top <= 12 && r.height >= 40 && r.height <= 96 && r.width >= vw * 0.55) {
          return cur;
        }
      }
    }
    return null;
  }

  function findSearchBoxRect(header, headerRect) {
    const inputs = Array.from(
      header.querySelectorAll(
        'input[data-e2e="searchbar-input"], input[placeholder*="搜索"], input[type="search"], input[type="text"]'
      )
    );
    const input = inputs.find((inp) => isElementVisible(inp));
    if (!input) return null;

    let bestRect = input.getBoundingClientRect();
    let cur = input.parentElement;
    for (let i = 0; i < 6 && cur && cur !== header; i++, cur = cur.parentElement) {
      const r = cur.getBoundingClientRect();
      // Stop if this ancestor already contains right-side toolbar icons (wide flex wrapper)
      if (r.width > headerRect.width * 0.58) break;
      if (cur.querySelectorAll('a[href], img').length > 0) break;
      if (
        r.height >= 28 &&
        r.height <= headerRect.height - 2 &&
        r.width >= 160 &&
        r.left >= headerRect.left &&
        r.right <= headerRect.right
      ) {
        // Walk up to include the attached "搜索" button inside the rounded search pill
        bestRect = r;
        if (cur.tagName === 'FORM' || cur.getAttribute('data-e2e') === 'searchbar-container') {
          break;
        }
      }
    }
    return bestRect;
  }

  function findRightToolbarLeft(header, headerRect, searchRect) {
    const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
    const minSearchRight = searchRect ? searchRect.right : headerRect.left + headerRect.width * 0.5;
    let minLeft = headerRect.right;

    // Inspect interactive elements, icons, images, and compact text leaves inside the header
    const items = header.querySelectorAll('a, button, [role="button"], svg, img, span, p, div');
    for (const el of items) {
      if (isOurNode(el)) continue;
      const tag = el.tagName;
      // Only consider leaf text nodes for generic containers so wide flex wrappers don't falsely count
      if (tag === 'DIV' || tag === 'SPAN' || tag === 'P') {
        if (el.children.length > 0) continue;
        const txt = (el.textContent || '').trim();
        if (!txt) continue;
      }
      const r = el.getBoundingClientRect();
      if (r.width < 10 || r.height < 10) continue;
      if (r.width > 160 || r.height > headerRect.height + 6) continue;
      if (r.bottom <= headerRect.top + 4 || r.top >= headerRect.bottom - 4) continue;
      // Must be strictly to the right of the search bar (with tiny tolerance)
      if (r.left < minSearchRight + 2) continue;
      // Must actually be visible
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
        continue;
      }
      if (r.left < minLeft) {
        minLeft = r.left;
      }
    }

    // Clamp to viewport right edge
    return Math.min(vw, minLeft);
  }

  function detectTopRightObstacles(vw, vh) {
    const obstacles = [];

    // 1. Comment drawer / right-side panel close buttons (usually top-right area)
    const closeCandidates = document.querySelectorAll(
      '[data-e2e*="close"], [aria-label*="关闭"], [class*="close"], button, [role="button"]'
    );
    for (const el of closeCandidates) {
      if (isOurNode(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 14 || r.height < 14 || r.width > 80 || r.height > 80) continue;
      if (r.top < 0 || r.top > 180 || r.right < vw - 160) continue;
      const hint =
        (el.getAttribute('data-e2e') || '') +
        ' ' +
        (el.getAttribute('aria-label') || '') +
        ' ' +
        (typeof el.className === 'string' ? el.className : '');
      if (!/close|关闭|dismiss|cancel/i.test(hint)) continue;
      if (!isElementVisible(el)) continue;
      obstacles.push(r);
    }

    // 2. Open comment / side panel sitting on the right side of the viewport
    const panelCandidates = document.querySelectorAll(
      '[data-e2e="comment-list"], [data-e2e*="comment"], [id*="comment"], [class*="comment"]'
    );
    for (const el of panelCandidates) {
      if (isOurNode(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 220 || r.width > vw * 0.55 || r.height < vh * 0.45) continue;
      if (r.right < vw - 50 || r.top > 200) continue;
      if (!isElementVisible(el)) continue;
      obstacles.push(r);
    }

    return obstacles;
  }

  function applyBarMode(mode) {
    if (!barEl) return;
    barEl.classList.toggle('dy2pot-in-header', mode.inHeader);
    barEl.classList.toggle('dy2pot-compact', mode.size === 'compact');
    barEl.classList.toggle('dy2pot-mini', mode.size === 'mini');
    barEl.classList.toggle('dy2pot-fs', !!mode.fullscreen);

    const playLabel = barEl.querySelector('.dy2pot-label');
    const panelBtn = barEl.querySelector('#dy2pot-panel-btn');
    if (playLabel) {
      if (mode.size === 'compact') playLabel.textContent = 'Pot';
      else if (mode.size === 'mini') playLabel.textContent = '';
      else playLabel.textContent = 'PotPlayer';
    }
    if (panelBtn) {
      panelBtn.textContent = mode.size === 'full' ? '弹幕' : '弹';
    }
  }

  function applyBarPosition(top, right, mode, sig) {
    if (!barEl) return;
    const key = `${sig}|${Math.round(top)}|${Math.round(right)}|${mode.size}|${mode.inHeader}|${mode.fullscreen}`;
    if (key === lastLayoutSig) return;
    lastLayoutSig = key;

    applyBarMode(mode);
    barEl.style.top = `${Math.round(top)}px`;
    barEl.style.right = `${Math.round(right)}px`;
    barEl.style.left = 'auto';
    if (toastEl && toastEl.classList.contains('dy2pot-toast-show')) {
      positionToast();
    }
  }

  function updateBarPosition() {
    if (!barEl) return;
    const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
    const vh = window.innerHeight || document.documentElement.clientHeight || 720;
    const isFullscreen = !!(document.fullscreenElement || document.webkitFullscreenElement);

    // Fullscreen mode: stay unobtrusive near top-right edge (auto-faded until hovered)
    if (isFullscreen) {
      applyBarPosition(12, 18, { inHeader: false, size: 'compact', fullscreen: true }, 'fs');
      return;
    }

    const header = findDouyinHeader();
    if (header) {
      if (resizeObserver && header !== observedHeader) {
        if (observedHeader) resizeObserver.unobserve(observedHeader);
        resizeObserver.observe(header);
        observedHeader = header;
      }

      const headerRect = header.getBoundingClientRect();
      const searchRect = findSearchBoxRect(header, headerRect);
      const rightToolsLeft = findRightToolbarLeft(header, headerRect, searchRect);

      const padLeft = 10;
      const padRight = 12;
      const gapLeft = (searchRect ? searchRect.right : headerRect.left + headerRect.width * 0.5) + padLeft;
      const gapRight = rightToolsLeft - padRight;
      const gapWidth = gapRight - gapLeft;

      // Also check if any header element covers this slot (avoid overlapping unexpected badges)
      if (gapWidth >= MINI_BAR_WIDTH) {
        let size = 'full';
        let barHeight = 30;
        if (gapWidth < FULL_BAR_WIDTH && gapWidth >= COMPACT_BAR_WIDTH) {
          size = 'compact';
          barHeight = 28;
        } else if (gapWidth < COMPACT_BAR_WIDTH) {
          size = 'mini';
          barHeight = 28;
        }
        const top = Math.max(4, headerRect.top + (headerRect.height - barHeight) / 2);
        const right = Math.max(12, vw - gapRight);
        lastHeaderGap = { top, right, size };
        applyBarPosition(top, right, { inHeader: true, size, fullscreen: false }, 'hdr');
        return;
      }
    }

    // Fallback when header is hidden (e.g., modal detail view) or too narrow:
    // smartly avoid comment drawer and close buttons in top-right!
    const obstacles = detectTopRightObstacles(vw, vh);
    if (obstacles.length > 0) {
      let blockLeft = vw;
      for (const r of obstacles) {
        if (r.left < blockLeft) blockLeft = r.left;
      }
      // Place cleanly to the left of the comment drawer / close button
      const safeRight = Math.min(vw - MINI_BAR_WIDTH - 12, Math.max(12, vw - blockLeft + 14));
      const availableLeft = vw - safeRight;
      const size = availableLeft >= FULL_BAR_WIDTH + 24 ? 'compact' : 'mini';
      const top = header ? Math.max(8, header.getBoundingClientRect().top + 14) : 14;
      applyBarPosition(top, safeRight, { inHeader: false, size, fullscreen: false }, 'avoid');
      return;
    }

    // Last-resort: if we previously saw the header slot, reuse it lightly; else top edge right (above video chrome)
    if (lastHeaderGap && !header) {
      applyBarPosition(lastHeaderGap.top, lastHeaderGap.right, { inHeader: true, size: lastHeaderGap.size, fullscreen: false }, 'hdr-mem');
    } else {
      applyBarPosition(14, 18, { inHeader: false, size: 'compact', fullscreen: false }, 'top');
    }
  }

  function schedulePositionUpdate(immediate = false) {
    if (immediate) {
      if (layoutTimer) {
        clearTimeout(layoutTimer);
        layoutTimer = 0;
      }
      if (layoutRaf) return;
      layoutRaf = requestAnimationFrame(() => {
        layoutRaf = 0;
        if (barEl && barEl.style.display !== 'none') {
          updateBarPosition();
        }
      });
      return;
    }
    if (layoutTimer) return;
    layoutTimer = setTimeout(() => {
      layoutTimer = 0;
      if (barEl && barEl.style.display !== 'none') {
        updateBarPosition();
      }
    }, 220);
  }

  function ensureButton() {
    if (!document.body) return;
    const hasVideo = !!findActiveVideo();
    if (!hasVideo) {
      if (barEl) barEl.style.display = 'none';
      return;
    }

    if (!barEl) {
      barEl = document.createElement('div');
      barEl.id = 'dy2pot-bar';

      const playBtn = document.createElement('button');
      playBtn.id = 'dy2pot-btn';
      playBtn.type = 'button';
      playBtn.title = '用本地 PotPlayer 播放当前视频并加载弹幕（快捷键 Alt + P）';
      playBtn.innerHTML =
        '<span class="dy2pot-icon">▶</span><span class="dy2pot-label">PotPlayer</span>';
      playBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        triggerPlay();
      });

      const panelBtn = document.createElement('button');
      panelBtn.id = 'dy2pot-panel-btn';
      panelBtn.type = 'button';
      panelBtn.title = '打开统一弹幕控制面板（管理 B站 + 抖音弹幕与 Alt+D 快捷键）';
      panelBtn.textContent = '弹幕';
      panelBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        chrome.runtime.sendMessage({ type: 'OPEN_DANMAKU_PANEL' });
      });

      barEl.appendChild(playBtn);
      barEl.appendChild(panelBtn);
      document.documentElement.appendChild(barEl);

      // Observe viewport resize, fullscreen changes, and DOM updates (e.g., comment drawer opening/closing)
      window.addEventListener('resize', () => schedulePositionUpdate(true), { passive: true });
      window.addEventListener('scroll', () => schedulePositionUpdate(false), { passive: true });
      document.addEventListener('fullscreenchange', () => schedulePositionUpdate(true));
      document.addEventListener('webkitfullscreenchange', () => schedulePositionUpdate(true));

      if (typeof ResizeObserver === 'function') {
        resizeObserver = new ResizeObserver(() => schedulePositionUpdate(true));
        resizeObserver.observe(document.documentElement);
      }
      if (typeof MutationObserver === 'function') {
        domObserver = new MutationObserver((mutations) => {
          for (const m of mutations) {
            if (m.target && !isOurNode(m.target)) {
              schedulePositionUpdate(false);
              break;
            }
          }
        });
        domObserver.observe(document.body, {
          childList: true,
          subtree: true
        });
      }
    }
    barEl.style.display = 'inline-flex';
    updateBarPosition();
  }

  // Keyboard shortcut: Alt + P
  window.addEventListener('keydown', (e) => {
    if (e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey && e.key.toLowerCase() === 'p') {
      const tag = (document.activeElement?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || document.activeElement?.isContentEditable) return;
      e.preventDefault();
      triggerPlay();
    }
  });

  // Listen for popup commands
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return;
    if (msg.type === 'PLAY_CURRENT') {
      triggerPlay().then(sendResponse);
      return true;
    }
    if (msg.type === 'PLAY_EXPLICIT_URL' && msg.url) {
      triggerPlay(msg.url).then(sendResponse);
      return true;
    }
  });

  // Periodically check video visibility (lightweight, handles Douyin SPA navigation)
  ensureButton();
  setInterval(ensureButton, 1200);
})();
