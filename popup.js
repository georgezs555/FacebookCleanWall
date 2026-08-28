const pickBtn = document.getElementById('pickBtn');
const pickLabel = document.getElementById('pickLabel');
const clearBtn = document.getElementById('clearBtn');
const countBadge = document.getElementById('countBadge');
const hostnameEl = document.getElementById('hostname');
const statusEl = document.getElementById('status');
const rulesList = document.getElementById('rulesList');

// Must match content.js BUILTIN_RULES keys
const RULES = [
  { id: 'hide-yt-shorts',  label: 'YouTube Shorts',       site: 'youtube.com',  icon: '▶' },
  { id: 'hide-fb-stories', label: 'Facebook Stories',     site: 'facebook.com', icon: '⬤' },
  { id: 'hide-fb-videos',  label: 'Facebook Reels & Videos', site: 'facebook.com', icon: '⬤' },
  { id: 'hide-fb-ads',     label: 'Facebook Ads',         site: 'facebook.com', icon: '⬤' },
  { id: 'hide-fb-suggested', label: 'Non-Friend Feed Posts', site: 'facebook.com', icon: '⬤' },
];

let currentTab = null;
let currentHost = '';

function setStatus(msg, isError) {
  statusEl.textContent = msg;
  statusEl.className = 'status' + (isError ? ' error' : '');
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function ensureContentScript(tabId) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, { action: 'ping' }, (response) => {
      if (chrome.runtime.lastError || !response) {
        chrome.scripting.executeScript(
          { target: { tabId }, files: ['content.js'] },
          () => {
            if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
            else setTimeout(() => resolve({ ok: true }), 150);
          }
        );
      } else {
        resolve({ ok: true });
      }
    });
  });
}

async function updateCount() {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(currentTab.id, { action: 'getCount' }, (r) => {
      if (chrome.runtime.lastError || !r) { resolve(0); return; }
      const count = r.count ?? 0;
      countBadge.textContent = count;
      countBadge.className = 'count-badge' + (count > 0 ? ' has-items' : '');
      clearBtn.disabled = count === 0;
      resolve(count);
    });
  });
}

function buildRules(savedStates) {
  rulesList.innerHTML = '';
  RULES.forEach(rule => {
    const isRelevant = currentHost.includes(rule.site.replace('www.', ''));
    const enabled = savedStates[rule.id] === true;

    const row = document.createElement('div');
    row.className = 'rule-row' + (isRelevant ? '' : ' inactive');
    row.title = isRelevant ? '' : `Only works on ${rule.site}`;

    row.innerHTML = `
      <div class="rule-info">
        <div class="rule-name">${rule.label}</div>
        <div class="rule-site">${rule.site}</div>
      </div>
      <label class="toggle">
        <input type="checkbox" data-rule="${rule.id}" ${enabled ? 'checked' : ''} ${isRelevant ? '' : 'disabled'}>
        <span class="slider"></span>
      </label>
    `;

    rulesList.appendChild(row);
  });

  // Attach toggle listeners
  rulesList.querySelectorAll('input[type=checkbox]').forEach(chk => {
    chk.addEventListener('change', async () => {
      const ruleId = chk.dataset.rule;
      const enabled = chk.checked;
      chrome.tabs.sendMessage(currentTab.id, { action: 'setBuiltinRule', ruleId, enabled });
    });
  });
}

async function init() {
  currentTab = await getActiveTab();

  try {
    const url = new URL(currentTab.url);
    currentHost = url.hostname;
    hostnameEl.textContent = currentHost;

    if (currentTab.url.startsWith('chrome://') || currentTab.url.startsWith('chrome-extension://')) {
      setStatus("Can't run on Chrome system pages", true);
      pickBtn.disabled = true;
      buildRules({});
      return;
    }
  } catch {
    hostnameEl.textContent = 'this page';
    currentHost = '';
  }

  const result = await ensureContentScript(currentTab.id);
  if (!result.ok) {
    setStatus('Could not inject on this page', true);
    pickBtn.disabled = true;
    buildRules({});
    return;
  }

  // Load built-in rule states
  chrome.tabs.sendMessage(currentTab.id, { action: 'getBuiltinRules' }, (response) => {
    buildRules(response?.rules || {});
  });

  // Pick mode status
  chrome.tabs.sendMessage(currentTab.id, { action: 'getStatus' }, (response) => {
    if (response?.picking) {
      pickBtn.classList.add('active');
      pickLabel.textContent = 'Cancel picking';
    }
  });

  await updateCount();
}

pickBtn.addEventListener('click', async () => {
  await ensureContentScript(currentTab.id);
  const isPicking = pickBtn.classList.contains('active');
  if (isPicking) {
    chrome.tabs.sendMessage(currentTab.id, { action: 'stopPick' });
    pickBtn.classList.remove('active');
    pickLabel.textContent = 'Pick element to hide';
  } else {
    chrome.tabs.sendMessage(currentTab.id, { action: 'startPick' });
    window.close();
  }
});

clearBtn.addEventListener('click', () => {
  chrome.tabs.sendMessage(currentTab.id, { action: 'clearHidden' }, () => updateCount());
});

init();
