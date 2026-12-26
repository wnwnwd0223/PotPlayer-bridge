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

  function showToast(text, isError = false) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.id = 'dy2pot-toast';
      document.documentElement.appendChild(toastEl);
    }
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
    }
    barEl.style.display = 'inline-flex';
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
