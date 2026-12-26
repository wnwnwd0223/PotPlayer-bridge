// MAIN-world passive observer for Douyin Web: extracts exact direct MP4 URLs & titles
// without altering any page requests or player behavior.
(() => {
  if (window.__dy2potMainLoaded) return;
  window.__dy2potMainLoaded = true;

  const MAX_AWEME_CACHE = 300;
  const MAX_DANMAKU_VIDEOS = 100;
  const awemeMap = new Map(); // aweme_id -> { id, desc, author, url, urls }
  const danmakuMap = new Map(); // aweme_id -> Map<key, { text, offset_time, color, mode }>

  function normalizeHttpUrl(raw) {
    if (typeof raw !== 'string') return '';
    const s = raw.trim();
    if (!s || s.startsWith('blob:') || s.startsWith('data:')) return '';
    if (s.startsWith('//')) return 'https:' + s;
    if (s.startsWith('http://') || s.startsWith('https://')) return s;
    return '';
  }

  function collectUrlsFromList(list) {
    if (!Array.isArray(list)) return [];
    const valid = list.map(normalizeHttpUrl).filter(Boolean);
    if (!valid.length) return [];
    // Sort direct douyinvod/bytevcloud non-watermark mirrors first
    return valid.sort((a, b) => {
      const score = (u) => {
        let s = 0;
        if (!u.includes('playwm')) s += 4;
        if (/(douyinvod|bytevcloudapi|vlabvod|toutiaovod|zjcdn)/i.test(u)) s += 2;
        if (u.includes('/aweme/v1/play')) s -= 2;
        return s;
      };
      return score(b) - score(a);
    });
  }

  function pickBestUrlFromList(list) {
    return collectUrlsFromList(list)[0] || '';
  }

  function extractUrlListFromVideoObj(video) {
    if (!video || typeof video !== 'object') return [];
    const collected = [];
    const pushAll = (arr) => {
      for (const u of arr) {
        if (u && !collected.includes(u)) collected.push(u);
      }
    };

    if (Array.isArray(video.bit_rate) && video.bit_rate.length > 0) {
      const candidates = video.bit_rate
        .filter((b) => b && b.play_addr && Array.isArray(b.play_addr.url_list))
        .map((b) => {
          const urls = collectUrlsFromList(b.play_addr.url_list);
          const gear = String(b.gear_name || '').toLowerCase();
          const isByteVC2 = gear.includes('bytevc2') || Number(b.is_h265) === 2;
          const bitrate = Number(b.bit_rate || 0);
          return { urls, bitrate, isByteVC2 };
        })
        .filter((c) => c.urls.length > 0 && !c.isByteVC2)
        .sort((a, b) => b.bitrate - a.bitrate);

      for (const c of candidates.slice(0, 2)) {
        pushAll(c.urls);
      }
    }

    for (const key of ['play_addr', 'playAddr', 'play_addr_265', 'play_addr_h264', 'download_addr']) {
      const addr = video[key];
      if (!addr) continue;
      if (typeof addr === 'string') {
        const u = normalizeHttpUrl(addr);
        if (u) pushAll([u]);
      } else if (Array.isArray(addr)) {
        pushAll(collectUrlsFromList(addr.map((x) => (typeof x === 'string' ? x : x?.src || x?.url || ''))));
      } else if (typeof addr === 'object') {
        pushAll(collectUrlsFromList(addr.url_list || addr.urlList));
      }
    }
    return collected;
  }

  function extractBestFromVideoObj(video) {
    return extractUrlListFromVideoObj(video)[0] || '';
  }

  function saveAweme(obj) {
    if (!obj || typeof obj !== 'object') return;
    const id = String(obj.aweme_id || obj.awemeId || '').trim();
    if (!id || !/^\d{10,}$/.test(id)) return;
    const urls = extractUrlListFromVideoObj(obj.video);
    if (!urls.length) return;

    const desc = String(obj.desc || '').trim();
    const author = String(obj.author?.nickname || obj.authorInfo?.nickname || '').trim();
    if (awemeMap.has(id)) awemeMap.delete(id);
    awemeMap.set(id, { id, desc, author, url: urls[0], urls });
    while (awemeMap.size > MAX_AWEME_CACHE) {
      const oldest = awemeMap.keys().next().value;
      awemeMap.delete(oldest);
    }
  }

  function scanJsonForAwemes(root) {
    if (!root || typeof root !== 'object') return;
    const queue = [{ node: root, depth: 0 }];
    let visited = 0;
    while (queue.length > 0 && visited < 250) {
      const { node, depth } = queue.shift();
      if (!node || typeof node !== 'object' || depth > 6) continue;
      visited++;

      if ((node.aweme_id || node.awemeId) && node.video) {
        saveAweme(node);
        continue;
      }
      if (node.aweme_info && node.aweme_info.video) {
        saveAweme(node.aweme_info);
      }
      if (node.aweme_detail && node.aweme_detail.video) {
        saveAweme(node.aweme_detail);
      }

      if (Array.isArray(node)) {
        for (let i = 0; i < Math.min(node.length, 60); i++) {
          if (node[i] && typeof node[i] === 'object') {
            queue.push({ node: node[i], depth: depth + 1 });
          }
        }
      } else {
        for (const k of ['aweme_list', 'aweme_detail', 'data', 'list', 'items', 'cards', 'aweme_info', 'feed_list']) {
          if (node[k] && typeof node[k] === 'object') {
            queue.push({ node: node[k], depth: depth + 1 });
          }
        }
      }
    }
  }

  function parseColorInt(raw) {
    if (typeof raw === 'number' && raw > 0 && raw <= 16777215) return raw;
    if (typeof raw === 'string') {
      const m = raw.trim().match(/^#?([0-9a-fA-F]{6})$/);
      if (m) return parseInt(m[1], 16);
    }
    return 16777215;
  }

  function extractItemIdFromUrl(url) {
    if (typeof url !== 'string') return '';
    try {
      const u = new URL(url, location.origin);
      const id = u.searchParams.get('item_id') || u.searchParams.get('aweme_id') || '';
      if (/^\d{10,}$/.test(id)) return id;
    } catch {}
    const m = url.match(/(?:item_id|aweme_id)=(\d{10,})/);
    return m ? m[1] : '';
  }

  function saveDanmakuResponse(json, reqUrl) {
    if (!json || typeof json !== 'object') return;
    const list = json.danmaku_list || json.data?.danmaku_list;
    if (!Array.isArray(list) || list.length === 0) return;

    const fallbackId = extractItemIdFromUrl(reqUrl);
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const text = String(item.text || '').trim();
      if (!text) continue;
      const itemId = String(item.item_id || item.aweme_id || fallbackId || '').trim();
      if (!itemId) continue;

      const offsetTime = Number(item.offset_time ?? item.offsetTime ?? 0);
      if (!Number.isFinite(offsetTime) || offsetTime < 0) continue;

      let color = 16777215;
      if (item.extra) {
        try {
          const ex = typeof item.extra === 'string' ? JSON.parse(item.extra) : item.extra;
          if (ex && (ex.color || ex.font_color)) {
            color = parseColorInt(ex.color || ex.font_color);
          }
        } catch {}
      }

      let bucket = danmakuMap.get(itemId);
      if (!bucket) {
        bucket = new Map();
        danmakuMap.set(itemId, bucket);
        while (danmakuMap.size > MAX_DANMAKU_VIDEOS) {
          const oldest = danmakuMap.keys().next().value;
          danmakuMap.delete(oldest);
        }
      }
      const dedupKey = item.danmaku_id ? String(item.danmaku_id) : `${Math.round(offsetTime)}_${text}`;
      bucket.set(dedupKey, {
        text,
        offset_time: Math.round(offsetTime),
        color,
        mode: 1
      });
    }
  }

  function getDanmakuForAweme(awemeId) {
    if (!awemeId || !danmakuMap.has(awemeId)) return [];
    const arr = Array.from(danmakuMap.get(awemeId).values());
    arr.sort((a, b) => a.offset_time - b.offset_time);
    return arr;
  }

  function shouldInspectApiUrl(url) {
    if (typeof url !== 'string') return false;
    return /\/aweme\/v\d+\/web\/|\/web\/(feed|detail|post|search|favorite|aweme)|\/danmaku\//i.test(url);
  }

  function handleObservedJson(json, reqUrl) {
    if (!json || typeof json !== 'object') return;
    if (/\/danmaku\//i.test(reqUrl) || Array.isArray(json.danmaku_list) || Array.isArray(json.data?.danmaku_list)) {
      saveDanmakuResponse(json, reqUrl);
    }
    scanJsonForAwemes(json);
  }

  // Passive fetch observer
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (...args) {
      const p = origFetch.apply(this, args);
      try {
        const reqUrl = typeof args[0] === 'string' ? args[0] : args[0]?.url || '';
        if (shouldInspectApiUrl(reqUrl)) {
          p.then((resp) => {
            try {
              if (!resp || !resp.ok) return;
              const ct = resp.headers?.get('content-type') || '';
              if (!ct.includes('json')) return;
              resp.clone().json().then((j) => handleObservedJson(j, reqUrl)).catch(() => {});
            } catch {}
          }).catch(() => {});
        }
      } catch {}
      return p;
    };
  }

  // Passive XHR observer
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__dy2potUrl = typeof url === 'string' ? url : '';
    return origOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    if (shouldInspectApiUrl(this.__dy2potUrl)) {
      const reqUrl = this.__dy2potUrl;
      this.addEventListener('load', function () {
        try {
          if (this.responseType && this.responseType !== '' && this.responseType !== 'text') return;
          if (this.responseText && this.responseText.length < 5_000_000) {
            const json = JSON.parse(this.responseText);
            handleObservedJson(json, reqUrl);
          }
        } catch {}
      });
    }
    return origSend.apply(this, args);
  };

  function inspectNodeForInfo(videoEl) {
    const result = { url: '', urlList: [], title: '', awemeId: '', source: '' };
    if (!videoEl) return result;
    const addUrls = (arr) => {
      for (const u of arr || []) {
        if (u && !result.urlList.includes(u)) result.urlList.push(u);
      }
    };

    // 1. Direct <video> currentSrc / src / <source>
    const directCandidates = [videoEl.currentSrc, videoEl.getAttribute('src')];
    const sources = videoEl.querySelectorAll('source');
    for (const s of sources) {
      directCandidates.push(s.src, s.getAttribute('src'));
    }
    const directUrls = collectUrlsFromList(directCandidates);
    if (directUrls.length) {
      result.url = directUrls[0];
      result.source = 'video-direct';
      addUrls(directUrls);
    }

    // 2. Walk ancestors for xgplayer instance and React Fiber props (to get title, awemeId, and/or real URL)
    let el = videoEl;
    for (let depth = 0; depth < 24 && el; depth++, el = el.parentElement) {
      // Check data attributes for aweme id
      if (!result.awemeId) {
        const attrId =
          el.getAttribute?.('data-e2e-vid') ||
          el.getAttribute?.('data-aweme-id') ||
          el.dataset?.e2eVid ||
          el.dataset?.awemeId;
        if (attrId && /^\d{10,}$/.test(attrId)) {
          result.awemeId = attrId;
        }
      }

      // Check xgplayer instance
      for (const pKey of ['player', '_player', '__xgplayer__']) {
        const pl = el[pKey];
        if (!pl || typeof pl !== 'object') continue;
        if (!result.url) {
          const cfgUrl = pl.config?.url || pl.src;
          if (typeof cfgUrl === 'string') {
            const u = normalizeHttpUrl(cfgUrl);
            if (u) {
              result.url = u;
              result.source = 'xgplayer';
            }
          } else if (Array.isArray(cfgUrl)) {
            const u = pickBestUrlFromList(cfgUrl.map((x) => (typeof x === 'string' ? x : x?.src || x?.url || '')));
            if (u) {
              result.url = u;
              result.source = 'xgplayer';
            }
          }
        }
      }

      // Check React Fiber / Props
      const keys = Object.keys(el);
      const fiberKey = keys.find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactProps$'));
      if (fiberKey) {
        let cur = el[fiberKey];
        for (let step = 0; step < 18 && cur; step++) {
          const props = cur.memoizedProps || cur.pendingProps || cur;
          if (props && typeof props === 'object') {
            const aweme = props.awemeInfo || props.aweme || props.item || props.videoData || props.data;
            if (aweme && typeof aweme === 'object') {
              const id = String(aweme.awemeId || aweme.aweme_id || '').trim();
              if (id && /^\d{10,}$/.test(id) && !result.awemeId) {
                result.awemeId = id;
              }
              if (!result.title && typeof aweme.desc === 'string' && aweme.desc.trim()) {
                result.title = aweme.desc.trim();
              }
              if (aweme.video) {
                const uList = extractUrlListFromVideoObj(aweme.video);
                addUrls(uList);
                if (!result.url && uList.length) {
                  result.url = uList[0];
                  result.source = 'react-fiber';
                }
              }
            }
            if (!result.awemeId) {
              const pid = String(props.awemeId || props.aweme_id || '').trim();
              if (pid && /^\d{10,}$/.test(pid)) result.awemeId = pid;
            }
            if (!result.url && props.playAddr) {
              const u = extractBestFromVideoObj({ play_addr: props.playAddr });
              if (u) {
                result.url = u;
                result.source = 'react-props';
              }
            }
          }
          cur = cur.return;
        }
      }

      if (result.url && result.title) break;
    }

    // 3. Fallback to URL path /video/<id> or ?modal_id=<id>
    if (!result.awemeId) {
      const mPath = location.pathname.match(/\/video\/(\d{10,})/);
      const mModal = new URLSearchParams(location.search).get('modal_id');
      if (mPath) result.awemeId = mPath[1];
      else if (mModal && /^\d{10,}$/.test(mModal)) result.awemeId = mModal;
    }

    // 4. Match against passively cached API awemeMap
    if (result.awemeId && awemeMap.has(result.awemeId)) {
      const cached = awemeMap.get(result.awemeId);
      addUrls(cached.urls || (cached.url ? [cached.url] : []));
      if (!result.url && cached.url) {
        result.url = cached.url;
        result.source = 'api-cache';
      }
      if (!result.title && cached.desc) {
        result.title = cached.desc;
      }
    }

    // 5. Attach passively captured Douyin danmaku + dimensions
    result.danmaku = getDanmakuForAweme(result.awemeId);
    result.videoWidth = Number(videoEl.videoWidth || 0);
    result.videoHeight = Number(videoEl.videoHeight || 0);

    return result;
  }

  window.addEventListener('dy2pot:query', (ev) => {
    const reqId = ev.detail?.reqId || '';
    const videoEl = document.querySelector('video[data-dy2pot-active="1"]');
    let detail = { reqId, url: '', title: '', awemeId: '', source: '' };
    try {
      const info = inspectNodeForInfo(videoEl);
      detail = { reqId, ...info };
    } catch {}
    window.dispatchEvent(new CustomEvent('dy2pot:reply', { detail }));
  });
})();
