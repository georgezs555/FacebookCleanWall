// Element Hider - content script
if (window.__elementHiderLoaded) {
  console.log('[ElementHider] Already loaded, skipping.');
} else {
  window.__elementHiderLoaded = true;

  let pickMode = false;
  let highlighted = null;

  // Built-in rules: selectors per site
  const BUILTIN_RULES = {
    'hide-yt-shorts': {
      label: 'YouTube Shorts',
      hosts: ['www.youtube.com', 'youtube.com'],
      selectors: [
        'ytd-rich-shelf-renderer[is-shorts]',
        'ytd-reel-shelf-renderer',
        'a[href^="/shorts"]',
        'ytd-guide-entry-renderer a[href="/shorts"]',
        'yt-chip-cloud-chip-renderer[chip-style="STYLE_HOME_FILTER"]:has([title="Shorts"])',
      ]
    },
    'hide-fb-stories': {
      label: 'Facebook Stories',
      hosts: ['www.facebook.com', 'facebook.com'],
      selectors: [
        '[data-pagelet="Stories"]',
        '[aria-label="Stories"]',
        'div[role="region"] div[aria-label*="story" i]',
      ]
    },
    'hide-fb-videos': {
      label: 'Facebook Reels & Videos',
      hosts: ['www.facebook.com', 'facebook.com'],
      selectors: [
        '[data-pagelet="VideosUnit"]',
        '[aria-label="Reels"]',
        'div[data-pagelet*="Reels"]',
        '[role="feed"] div:has(> [aria-label*="Reels" i])',
      ]
    },
    'hide-fb-ads': {
      label: 'Facebook Ads',
      hosts: ['www.facebook.com', 'facebook.com'],
      selectors: [
        '[data-pagelet="RightRail"]',
        'div[aria-label="Sponsored"]',
        'span[id^="ad_"] ~ div',
        'div:has(> span > [aria-label="Sponsored"])',
      ]
    },
    // JS-scanner rule (no CSS selectors — see feed filter below).
    // Hides main-feed posts that are NOT from friends by detecting
    // non-friend markers: "Suggested for you", "Sponsored",
    // "People you may know", or a "Follow" button in the post header.
    'hide-fb-suggested': {
      label: 'Non-Friend Feed Posts',
      hosts: ['www.facebook.com', 'facebook.com', 'web.facebook.com'],
      scan: true,
    },
  };

  const BUILTIN_STYLE_ID = '__element-hider-builtin-styles';

  function getStorageKey() {
    return 'elementHider_' + location.hostname;
  }

  function getBuiltinKey() {
    return 'elementHiderBuiltin';
  }

  // ── Selector helpers ──────────────────────────────────────────────

  function getSelector(el) {
    if (el.id) return '#' + CSS.escape(el.id);
    const parts = [];
    let current = el;
    while (current && current !== document.body && current !== document.documentElement) {
      let selector = current.tagName.toLowerCase();
      if (current.id) {
        selector = '#' + CSS.escape(current.id);
        parts.unshift(selector);
        break;
      }
      const classes = [...(current.classList || [])]
        .filter(c => !c.startsWith('__element-hider'))
        .slice(0, 2)
        .map(c => '.' + CSS.escape(c))
        .join('');
      if (classes) selector += classes;
      const parent = current.parentElement;
      if (parent) {
        const siblings = [...parent.children].filter(c => c.tagName === current.tagName);
        if (siblings.length > 1) {
          selector += `:nth-of-type(${siblings.indexOf(current) + 1})`;
        }
      }
      parts.unshift(selector);
      current = current.parentElement;
    }
    return parts.join(' > ');
  }

  function applyHidden(selectors) {
    selectors.forEach(sel => {
      try {
        document.querySelectorAll(sel).forEach(el => {
          el.style.setProperty('display', 'none', 'important');
          el.setAttribute('data-eh-hidden', 'true');
        });
      } catch (e) {}
    });
  }

  function loadHidden() {
    chrome.storage.local.get(getStorageKey(), data => {
      applyHidden(data[getStorageKey()] || []);
    });
  }

  function saveSelector(selector) {
    const key = getStorageKey();
    chrome.storage.local.get(key, data => {
      const selectors = data[key] || [];
      if (!selectors.includes(selector)) {
        selectors.push(selector);
        chrome.storage.local.set({ [key]: selectors });
      }
    });
  }

  // ── Built-in rules ──────────────────────────────────────────────

  function applyBuiltinRule(ruleId, enabled) {
    const rule = BUILTIN_RULES[ruleId];
    if (!rule) return;

    const host = location.hostname;
    if (!rule.hosts.includes(host)) return;

    // JS-scanner rules (e.g. non-friend feed filter) don't use <style>.
    if (rule.scan) {
      if (enabled) enableFeedFilter();
      else disableFeedFilter();
      return;
    }

    if (enabled) {
      // Inject a <style> tag so it works even on dynamic content
      let styleEl = document.getElementById(BUILTIN_STYLE_ID + '-' + ruleId);
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = BUILTIN_STYLE_ID + '-' + ruleId;
        document.documentElement.appendChild(styleEl);
      }
      styleEl.textContent = rule.selectors.map(s => `${s} { display: none !important; }`).join('\n');
    } else {
      const styleEl = document.getElementById(BUILTIN_STYLE_ID + '-' + ruleId);
      if (styleEl) styleEl.remove();
    }
  }

  function loadBuiltinRules() {
    chrome.storage.local.get(getBuiltinKey(), data => {
      const saved = data[getBuiltinKey()] || {};
      Object.keys(BUILTIN_RULES).forEach(ruleId => {
        // Default off
        const enabled = saved[ruleId] === true;
        applyBuiltinRule(ruleId, enabled);
      });
    });
  }

  // ── Non-friend feed filter (JS scanner) ─────────────────────────
  //
  // Facebook's DOM does not label whether a post author is your friend,
  // so this is a best-effort BLACKLIST: it hides feed posts that carry
  // clear "not from a friend" markers and leaves everything else alone.
  //
  // Kept visible on purpose:
  //   • Posts from friends (no markers)
  //   • Posts from groups you're a member of (linked via /groups/…),
  //     unless they're explicitly "Suggested for you"/sponsored.

  let feedObserver = null;
  let feedScanScheduled = false;

  // Distinctive phrases that only appear on non-friend feed content.
  // Kept specific to avoid hiding a friend who merely uses these words.
  const NONFRIEND_PHRASES = [
    'suggested for you',
    'suggested post',
    'people you may know',
    'reels and short videos',
    'sponsored',
  ];

  function feedText(post) {
    // innerText (not textContent) returns only VISIBLY rendered text, so
    // Facebook's obfuscated "Sponsored" label (scrambled with hidden
    // characters / reordered spans) reads back as clean "sponsored".
    return (post.innerText || '').toLowerCase();
  }

  function hasFollowButton(post) {
    // Friends never show a "Follow" control; pages / non-friend authors do.
    // Scoped to real clickable controls to avoid matching post body text.
    if (post.querySelector('[aria-label="Follow"]')) return true;
    const buttons = post.querySelectorAll('div[role="button"], a[role="link"]');
    for (const b of buttons) {
      if (b.textContent.trim() === 'Follow') return true;
    }
    return false;
  }

  function isJoinedGroupPost(post) {
    // A post surfaced from a group you belong to links to /groups/<id>/
    // and does NOT invite you to join it.
    if (!post.querySelector('a[href*="/groups/"]')) return false;
    const buttons = post.querySelectorAll('div[role="button"], a[role="link"]');
    for (const b of buttons) {
      const t = b.textContent.trim();
      if (t === 'Join' || t === 'Join group') return false; // suggested group
    }
    return true;
  }

  function isReelsUnit(post) {
    // Reels rows / short-video shelves embedded in the feed.
    if (post.querySelector('a[href*="/reel/"], a[href*="/reels/"]')) return true;
    if (post.querySelector('[aria-label="Reels"], [aria-label*="Reels" i]')) return true;
    return false;
  }

  function isNonFriendPost(post) {
    const text = feedText(post);

    // Sponsored — checked via label/link plus visible text (FB obfuscates it).
    if (post.querySelector('[aria-label="Sponsored"]')) return true;

    // Reels / short-video shelves — not from friends, always hide.
    if (isReelsUnit(post)) return true;

    // Explicit non-friend phrases override everything, including groups.
    if (NONFRIEND_PHRASES.some(p => text.includes(p))) return true;

    // Posts from groups you follow are kept (unless flagged above).
    if (isJoinedGroupPost(post)) return false;

    // A Follow button means a page / non-friend author.
    if (hasFollowButton(post)) return true;

    return false;
  }

  function scanFeed() {
    feedScanScheduled = false;
    // Top-level feed stories carry aria-posinset; also match direct feed
    // children and legacy FeedUnit pagelets so we don't miss any layout.
    const posts = document.querySelectorAll(
      '[role="feed"] > div, [aria-posinset], div[data-pagelet^="FeedUnit"]'
    );
    posts.forEach(post => {
      if (post.getAttribute('data-eh-feed-hidden') === 'true') return;
      if (isNonFriendPost(post)) {
        post.style.setProperty('display', 'none', 'important');
        post.setAttribute('data-eh-feed-hidden', 'true');
      }
    });
  }

  function scheduleFeedScan() {
    if (feedScanScheduled) return;
    feedScanScheduled = true;
    // Coalesce bursts of DOM mutations from lazy-loading / infinite scroll.
    setTimeout(scanFeed, 300);
  }

  function enableFeedFilter() {
    scanFeed();
    if (!feedObserver) {
      feedObserver = new MutationObserver(scheduleFeedScan);
      feedObserver.observe(document.body, { childList: true, subtree: true });
    }
  }

  function disableFeedFilter() {
    if (feedObserver) { feedObserver.disconnect(); feedObserver = null; }
    document.querySelectorAll('[data-eh-feed-hidden]').forEach(el => {
      el.style.removeProperty('display');
      el.removeAttribute('data-eh-feed-hidden');
    });
  }

  // ── Styles ──────────────────────────────────────────────────────

  if (!document.getElementById('__element-hider-styles')) {
    const style = document.createElement('style');
    style.id = '__element-hider-styles';
    style.textContent = `
      .__element-hider-highlight {
        outline: 3px solid #FF4D6D !important;
        outline-offset: 2px !important;
        cursor: crosshair !important;
        background-color: rgba(255,77,109,0.10) !important;
      }
      .__element-hider-toast {
        position: fixed !important;
        bottom: 28px !important;
        left: 50% !important;
        transform: translateX(-50%) !important;
        background: #1a1a1a !important;
        color: #fff !important;
        padding: 10px 20px !important;
        border-radius: 8px !important;
        font-family: system-ui, sans-serif !important;
        font-size: 13px !important;
        z-index: 2147483647 !important;
        pointer-events: none !important;
        box-shadow: 0 4px 20px rgba(0,0,0,0.35) !important;
        white-space: nowrap !important;
      }
    `;
    document.documentElement.appendChild(style);
  }

  function showToast(msg) {
    const existing = document.querySelector('.__element-hider-toast');
    if (existing) existing.remove();
    const toast = document.createElement('div');
    toast.className = '__element-hider-toast';
    toast.textContent = msg;
    document.documentElement.appendChild(toast);
    setTimeout(() => toast.remove(), 2500);
  }

  // ── Pick mode ───────────────────────────────────────────────────

  function onMouseOver(e) {
    if (!pickMode) return;
    if (highlighted && highlighted !== e.target) highlighted.classList.remove('__element-hider-highlight');
    highlighted = e.target;
    highlighted.classList.add('__element-hider-highlight');
    e.stopPropagation();
  }

  function onMouseOut(e) {
    if (!pickMode || !highlighted) return;
    highlighted.classList.remove('__element-hider-highlight');
    highlighted = null;
  }

  function onClick(e) {
    if (!pickMode) return;
    e.preventDefault();
    e.stopPropagation();
    const target = e.target;
    target.classList.remove('__element-hider-highlight');
    const selector = getSelector(target);
    target.style.setProperty('display', 'none', 'important');
    target.setAttribute('data-eh-hidden', 'true');
    saveSelector(selector);
    showToast('✓ Element hidden — saved for ' + location.hostname);
    highlighted = null;
  }

  function onKeyDown(e) {
    if (e.key === 'Escape' && pickMode) { disablePickMode(); showToast('Pick mode cancelled'); }
  }

  function enablePickMode() {
    if (pickMode) return;
    pickMode = true;
    document.body.style.cursor = 'crosshair';
    document.addEventListener('mouseover', onMouseOver, true);
    document.addEventListener('mouseout', onMouseOut, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKeyDown, true);
    showToast('🎯 Click any element to hide it  ·  Esc to cancel');
  }

  function disablePickMode() {
    if (!pickMode) return;
    pickMode = false;
    document.body.style.cursor = '';
    if (highlighted) { highlighted.classList.remove('__element-hider-highlight'); highlighted = null; }
    document.removeEventListener('mouseover', onMouseOver, true);
    document.removeEventListener('mouseout', onMouseOut, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKeyDown, true);
  }

  // ── Message listener ────────────────────────────────────────────

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.action === 'ping') {
      sendResponse({ alive: true });

    } else if (msg.action === 'startPick') {
      enablePickMode(); sendResponse({ ok: true });

    } else if (msg.action === 'stopPick') {
      disablePickMode(); sendResponse({ ok: true });

    } else if (msg.action === 'clearHidden') {
      const key = getStorageKey();
      chrome.storage.local.remove(key, () => {
        document.querySelectorAll('[data-eh-hidden]').forEach(el => {
          el.style.removeProperty('display');
          el.removeAttribute('data-eh-hidden');
        });
        sendResponse({ ok: true });
      });
      return true;

    } else if (msg.action === 'getCount') {
      chrome.storage.local.get(getStorageKey(), data => {
        sendResponse({ count: (data[getStorageKey()] || []).length });
      });
      return true;

    } else if (msg.action === 'getStatus') {
      sendResponse({ picking: pickMode });

    } else if (msg.action === 'setBuiltinRule') {
      const { ruleId, enabled } = msg;
      const builtinKey = getBuiltinKey();
      chrome.storage.local.get(builtinKey, data => {
        const saved = data[builtinKey] || {};
        saved[ruleId] = enabled;
        chrome.storage.local.set({ [builtinKey]: saved }, () => {
          applyBuiltinRule(ruleId, enabled);
          sendResponse({ ok: true });
        });
      });
      return true;

    } else if (msg.action === 'getBuiltinRules') {
      chrome.storage.local.get(getBuiltinKey(), data => {
        sendResponse({ rules: data[getBuiltinKey()] || {} });
      });
      return true;
    }
  });

  loadHidden();
  loadBuiltinRules();
  console.log('[ElementHider] Content script loaded on', location.hostname);
}
