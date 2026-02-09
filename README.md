Tab Renamer — Chrome / Edge extension

Features
- Rename tabs by URL or original title using patterns: {title}, {url}, {host}
- Set the tab favicon to an emoji-generated image (select from the built-in emoji picker)
- Apply to current tab or all tabs
- Restore original title/favicon

Install (developer mode)
1. Open chrome://extensions (or edge://extensions)
2. Enable "Developer mode"
3. Click "Load unpacked" and select the `c:\GIT\TabRenamer` folder
4. Click the extension icon and use the popup

Notes
- The extension injects a content script on all pages and uses a data-URL SVG favicon for emojis.
- Some pages with strict CSP or special frames may prevent injection; use the popup "Apply to current tab" which will attempt to inject the content script.

Privacy
- Uses `storage` to persist user preferences only.
- Does not send data to any external server.

Enjoy! 🦊
