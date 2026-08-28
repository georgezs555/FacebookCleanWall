# FacebookCleanWall (Element Hider)

A Manifest V3 Chrome extension that cleans up your feeds. Click any element to hide
it (persists per site), plus one-click **Quick Rules** for common clutter.

## Features

- **Manual pick mode** — click any element on any page to hide it. The CSS selector is
  saved per hostname in `chrome.storage.local` and re-applied on every visit.
- **Quick Rules** — toggleable, site-specific rules:
  - YouTube Shorts
  - Facebook Stories
  - Facebook Reels & Videos
  - Facebook Ads
  - **Non-Friend Feed Posts** — a best-effort filter that hides main-feed posts that
    aren't from friends (Suggested for you, Sponsored, Reels, People you may know),
    while keeping posts from friends and from groups you're a member of.

### About the Non-Friend Feed filter

Facebook's DOM does not label whether a post's author is your friend, so this is a
**blacklist heuristic**: it hides posts carrying clear non-friend markers and leaves
everything else visible. Because Facebook obfuscates labels (e.g. scrambling the word
"Sponsored"), the filter matches against `innerText` (visibly rendered text) rather than
raw `textContent`. Facebook changes its markup often, so selectors may occasionally need
re-tuning.

## Install (unpacked)

1. Open `chrome://extensions`
2. Enable **Developer mode** (top-right)
3. Click **Load unpacked** and select this folder
4. Open the extension popup on a supported site and toggle the rules you want

## Files

| File | Purpose |
|------|---------|
| `manifest.json` | MV3 manifest (permissions, content script, popup) |
| `content.js` | Pick mode, built-in rules, and the feed scanner |
| `popup.html` / `popup.js` | Extension popup UI and toggle wiring |
| `background.js` | Service worker |

## License

MIT
