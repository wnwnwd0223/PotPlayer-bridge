const DEFAULT_SETTINGS = { autoPause: true, syncSeek: true };

const playCurrentBtn = document.getElementById('playCurrentBtn');
const openPanelBtn = document.getElementById('openPanelBtn');
const optAutoPause = document.getElementById('optAutoPause');
const optSyncSeek = document.getElementById('optSyncSeek');
const clearBtn = document.getElementById('clearBtn');
const videoListEl = document.getElementById('videoList');
const statusTip = document.getElementById('statusTip');

let activeTab = null;

function formatSize(bytes) {
  if (!bytes || bytes <= 0) return '大小未知';
  if (bytes >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return Math.round(bytes / 1024) + ' KB';
}

function formatTime(ts) {
  const d = new Date(ts);
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}

function renderList(videos) {
  videoListEl.innerHTML = '';
  if (!videos || videos.length === 0) {
    videoListEl.innerHTML =
      '<div class="empty">暂未嗅探到视频流。<br/>在抖音播放视频后会自动出现在这里（若首页直接能点红色按钮播放，无需看此列表）。</div>';
    return;
  }

  videos.forEach((v, idx) => {
    const row = document.createElement('div');
    row.className = 'item';

    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.innerHTML = `<div class="meta-main">#${idx + 1} ${v.host || 'douyin'}</div>
      <div class="meta-sub">${formatSize(v.size)} · ${formatTime(v.time)}</div>`;

    const actions = document.createElement('div');
    actions.className = 'item-actions';

    const playBtn = document.createElement('button');
    playBtn.className = 'mini-btn play';
    playBtn.textContent = '播放';
    playBtn.addEventListener('click', () => {
      if (!activeTab) return;
      chrome.tabs.sendMessage(activeTab.id, { type: 'PLAY_EXPLICIT_URL', url: v.url }, () => {
        window.close();
      });
    });

    const copyBtn = document.createElement('button');
    copyBtn.className = 'mini-btn';
    copyBtn.textContent = '复制';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(v.url);
        copyBtn.textContent = '已复制';
        setTimeout(() => (copyBtn.textContent = '复制'), 1200);
      } catch {}
    });

    actions.appendChild(playBtn);
    actions.appendChild(copyBtn);
    row.appendChild(meta);
    row.appendChild(actions);
    videoListEl.appendChild(row);
  });
}

async function init() {
  chrome.storage.local.get(DEFAULT_SETTINGS, (res) => {
    optAutoPause.checked = !!res.autoPause;
    optSyncSeek.checked = !!res.syncSeek;
  });

  optAutoPause.addEventListener('change', () => {
    chrome.storage.local.set({ autoPause: optAutoPause.checked });
  });
  optSyncSeek.addEventListener('change', () => {
    chrome.storage.local.set({ syncSeek: optSyncSeek.checked });
  });

  openPanelBtn.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'OPEN_DANMAKU_PANEL' }, () => {
      window.close();
    });
  });

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTab = tab || null;

  const isDouyin = !!(activeTab && activeTab.url && /^https:\/\/(www\.)?douyin\.com\//i.test(activeTab.url));
  if (!isDouyin) {
    playCurrentBtn.disabled = true;
    playCurrentBtn.textContent = '请先切换到抖音网页版 (www.douyin.com)';
    renderList([]);
    return;
  }

  chrome.runtime.sendMessage({ type: 'GET_SNIFFED_VIDEOS', tabId: activeTab.id }, (resp) => {
    renderList(resp?.videos || []);
  });

  playCurrentBtn.addEventListener('click', () => {
    chrome.tabs.sendMessage(activeTab.id, { type: 'PLAY_CURRENT' }, (resp) => {
      if (chrome.runtime.lastError) {
        statusTip.textContent = '请先刷新一次当前抖音网页（F5），再点播放。';
        return;
      }
      if (resp && resp.ok) {
        window.close();
      } else {
        statusTip.textContent = '暂未取到直链：请先让视频播放 1 秒，或点下方嗅探列表。';
      }
    });
  });

  clearBtn.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'CLEAR_SNIFFED_VIDEOS', tabId: activeTab.id }, () => {
      renderList([]);
    });
  });
}

init();
