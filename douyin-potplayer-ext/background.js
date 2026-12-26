// Background service worker: passively sniffs Douyin video stream URLs as a reliable fallback
const MAX_ITEMS_PER_TAB = 15;
const MIN_VIDEO_BYTES = 120 * 1024; // 120 KB to skip tiny probes/headers

const tabVideos = new Map(); // tabId -> Array<{ url, size, contentType, host, time }>

function getHeader(headers, name) {
  if (!headers) return '';
  const target = name.toLowerCase();
  for (const h of headers) {
    if (h.name && h.name.toLowerCase() === target) {
      return h.value || '';
    }
  }
  return '';
}

function isLikelyDouyinVideo(details) {
  if (details.tabId < 0) return false;
  const initiator = (details.initiator || details.documentUrl || '').toLowerCase();
  if (!initiator.includes('douyin.com')) return false;

  const url = details.url || '';
  if (!url.startsWith('http://') && !url.startsWith('https://')) return false;

  const lowerUrl = url.toLowerCase();
  // Exclude images, subtitles, audio-only, static assets, and live streams
  if (/\.(jpg|jpeg|png|webp|gif|svg|css|js|woff2?|ico|json|xml)(\?|$)/i.test(lowerUrl)) return false;
  if (lowerUrl.includes('mime_type=audio') || lowerUrl.includes('audio_only')) return false;

  const contentType = getHeader(details.responseHeaders, 'content-type').toLowerCase();
  const contentLength = parseInt(getHeader(details.responseHeaders, 'content-length'), 10) || 0;
  const contentRange = getHeader(details.responseHeaders, 'content-range');

  // Parse total size from Content-Range: bytes 0-1048575/12345678
  let totalSize = contentLength;
  if (contentRange) {
    const m = contentRange.match(/\/(\d+)\s*$/);
    if (m) totalSize = parseInt(m[1], 10) || totalSize;
  }

  const isVideoMime = contentType.startsWith('video/') && !contentType.includes('mp2t');
  const isAudioMime = contentType.startsWith('audio/');
  if (isAudioMime) return false;

  const isDouyinVodHost =
    /(douyinvod\.com|bytevcloudapi\.com|vlabvod\.com|toutiaovod\.com|zjcdn\.com|ixigua\.com|amemv\.com)/i.test(lowerUrl) &&
    (lowerUrl.includes('/video/') || lowerUrl.includes('mime_type=video') || lowerUrl.includes('.mp4'));

  if (!isVideoMime && !isDouyinVodHost) return false;
  if (totalSize > 0 && totalSize < MIN_VIDEO_BYTES) return false;

  return { contentType: contentType || 'video/mp4', size: totalSize };
}

function normalizeUrlKey(url) {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return url.split('?')[0];
  }
}

chrome.webRequest.onResponseStarted.addListener(
  (details) => {
    if (details.statusCode < 200 || details.statusCode >= 400) return;
    const match = isLikelyDouyinVideo(details);
    if (!match) return;

    let host = '';
    try {
      host = new URL(details.url).hostname;
    } catch {
      host = 'douyinvod';
    }

    const list = tabVideos.get(details.tabId) || [];
    const key = normalizeUrlKey(details.url);
    const filtered = list.filter((item) => item.key !== key);
    filtered.unshift({
      key,
      url: details.url,
      size: match.size,
      contentType: match.contentType,
      host,
      time: Date.now()
    });
    if (filtered.length > MAX_ITEMS_PER_TAB) {
      filtered.length = MAX_ITEMS_PER_TAB;
    }
    tabVideos.set(details.tabId, filtered);
  },
  { urls: ['https://*/*', 'http://*/*'] },
  ['responseHeaders']
);

chrome.tabs.onRemoved.addListener((tabId) => {
  tabVideos.delete(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url && !changeInfo.url.includes('douyin.com')) {
    tabVideos.delete(tabId);
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === 'GET_SNIFFED_VIDEOS') {
    const tabId = msg.tabId ?? sender.tab?.id;
    const list = (tabId != null ? tabVideos.get(tabId) : []) || [];
    sendResponse({ videos: list });
    return;
  }

  if (msg.type === 'CLEAR_SNIFFED_VIDEOS') {
    const tabId = msg.tabId ?? sender.tab?.id;
    if (tabId != null) tabVideos.delete(tabId);
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'PLAY_VIA_HUB') {
    fetch('http://127.0.0.1:17864/api/douyin/play', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(msg.payload || {})
    })
      .then((r) => r.json())
      .then((data) => sendResponse({ usedHub: true, ...data }))
      .catch((err) => sendResponse({ ok: false, usedHub: false, error: String(err?.message || err) }));
    return true;
  }

  if (msg.type === 'OPEN_DANMAKU_PANEL') {
    const panelUrl = 'http://127.0.0.1:17864/';
    chrome.tabs.query({ url: 'http://127.0.0.1:17864/*' }, (tabs) => {
      if (tabs && tabs.length > 0) {
        chrome.tabs.update(tabs[0].id, { active: true });
        if (tabs[0].windowId != null) chrome.windows.update(tabs[0].windowId, { focused: true });
      } else {
        chrome.tabs.create({ url: panelUrl });
      }
      sendResponse({ ok: true });
    });
    return true;
  }
});
