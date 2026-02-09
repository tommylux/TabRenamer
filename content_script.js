// content_script.js — runs in page context and listens for rename/restore messages

(function(){
  if(!window.__tabRenamer) window.__tabRenamer = {};
  
  // Capture the original page title immediately on load, before any rules are applied
  if(!window.__tabRenamer.originalTitle){
    window.__tabRenamer.originalTitle = document.title;
  }

  function escapeXml(unsafe){
    return unsafe.replace(/[&<>"']/g, function(c){
      return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":"&apos;"}[c];
    });
  }

  function setFaviconEmoji(emoji){
    if(!emoji){ return; }
    try{
      if(!window.__tabRenamer.originalFavicon){
        const existing = document.querySelector("link[rel~='icon']");
        window.__tabRenamer.originalFavicon = existing && existing.href ? existing.href : null;
      }
      const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='64' height='64'><text y='50%' x='50%' dominant-baseline='middle' text-anchor='middle' font-size='48'>${escapeXml(emoji)}</text></svg>`;
      const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      let link = document.querySelector("link[rel~='icon']");
      if(!link){ link = document.createElement('link'); link.rel='icon'; document.head.appendChild(link); }
      link.href = url;
      // also handle shortcut icon
      let s = document.querySelector("link[rel='shortcut icon']");
      if(!s){ s = document.createElement('link'); s.rel = 'shortcut icon'; document.head.appendChild(s); }
      s.href = url;
    }catch(e){ console.error('favicon set failed',e); }
  }

  function restoreFavicon(){
    try{
      const orig = window.__tabRenamer.originalFavicon;
      const link = document.querySelector("link[rel~='icon']");
      if(link && orig) link.href = orig;
      const s = document.querySelector("link[rel='shortcut icon']");
      if(s && orig) s.href = orig;
    }catch(e){ console.error('favicon restore failed', e); }
  }

  function renameTab(newTitle){
    if(typeof newTitle !== 'string') return;
    if(!newTitle || newTitle.length === 0) return; // Reject empty titles
    try{
      if(!window.__tabRenamer.originalTitle){ window.__tabRenamer.originalTitle = document.title; }
      document.title = newTitle;
    }catch(e){ console.error('Error renaming tab:', e); }
  }

  function restoreTitle(){
    if(window.__tabRenamer.originalTitle) document.title = window.__tabRenamer.originalTitle;
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    try{
      if(msg && msg.action === 'rename'){
        // If this rename came from the service worker's active rename storage, set metadata FIRST
        // (renameTab triggers MutationObserver synchronously, so state must be set before title change)
        if(msg.fromActiveRename){
          window.__tabRenamer.hasActiveRename = true;
          if(msg.ruleId) window.__tabRenamer.appliedRuleId = msg.ruleId;
          if(msg.ruleMatch) window.__tabRenamer.appliedRuleMatch = msg.ruleMatch;
        }
        if(msg.name) {
          // keep desired name so we continue to enforce it
          window.__tabRenamer.desiredName = msg.name;
          renameTab(msg.name);
        }
        if(msg.updateFavicon && msg.emoji) {
          window.__tabRenamer.desiredEmoji = msg.emoji;
          setFaviconEmoji(msg.emoji);
        }
        sendResponse({ok:true});
      } else if(msg && msg.action === 'lock'){
        // set a persistent lock for this tab (in-page)
        window.__tabRenamer.locked = true;
        if(msg.name){ window.__tabRenamer.desiredName = msg.name; renameTab(msg.name); }
        if(msg.emoji){ window.__tabRenamer.desiredEmoji = msg.emoji; setFaviconEmoji(msg.emoji); }
        sendResponse({ok:true});
      } else if(msg && msg.action === 'unlock'){
        window.__tabRenamer.locked = false;
        window.__tabRenamer.desiredName = null;
        window.__tabRenamer.desiredEmoji = null;
        try{ loadAndEnforcePersistedRename(); }catch(e){}
        sendResponse({ok:true});
      } else if(msg && msg.action === 'restore'){
        // Immediately clear all persisted state so nothing re-enforces the renamed title/emoji
        window.__tabRenamer.desiredName = null;
        window.__tabRenamer.desiredEmoji = null;
        window.__tabRenamer.locked = false;
        window.__tabRenamer.appliedRuleId = null;
        window.__tabRenamer.appliedRuleMatch = null;
        window.__tabRenamer.hasActiveRename = false;
        window.__tabRenamer.postLoadCheckDone = true; // prevent re-running rule check after restore
        // Clear the active rename in the service worker
        try{ chrome.runtime.sendMessage({action:'clearActiveRename'}); }catch(e){}
        
        // Restore title: use provided original or fall back to stored original
        if(msg.restoreTitle){ 
          document.title = msg.restoreTitle;
          window.__tabRenamer.originalTitle = msg.restoreTitle;
        } else if(window.__tabRenamer.originalTitle){
          document.title = window.__tabRenamer.originalTitle;
        }
        
        // Restore favicon: use provided href or fall back to stored original
        if(msg.faviconHref){
          try{
            let link = document.querySelector("link[rel~='icon']");
            if(!link){ link = document.createElement('link'); link.rel = 'icon'; document.head.appendChild(link); }
            link.href = msg.faviconHref;
            let s = document.querySelector("link[rel='shortcut icon']");
            if(!s){ s = document.createElement('link'); s.rel = 'shortcut icon'; document.head.appendChild(s); }
            s.href = msg.faviconHref;
            window.__tabRenamer.originalFavicon = msg.faviconHref;
          }catch(e){}
        } else if(window.__tabRenamer.originalFavicon){
          try{
            const orig = window.__tabRenamer.originalFavicon;
            let link = document.querySelector("link[rel~='icon']");
            if(link) link.href = orig;
            let s = document.querySelector("link[rel='shortcut icon']");
            if(s) s.href = orig;
          }catch(e){}
        }
        sendResponse({ok:true});
      } else if(msg && msg.action === 'getFavicon'){
        try{
          const link = document.querySelector("link[rel~='icon']");
          const href = link && link.href ? link.href : null;
          let emoji = null;
          if(href && href.startsWith('data:image/svg+xml')){
            try{
              const parts = href.split(',');
              const svgText = decodeURIComponent(parts.slice(1).join(','));
              const parser = new DOMParser();
              const doc = parser.parseFromString(svgText, 'image/svg+xml');
              const t = doc.querySelector('text');
              if(t) emoji = t.textContent;
            }catch(e){ /* ignore */ }
          }
          sendResponse({href: href, emoji: emoji});
        }catch(e){ sendResponse({href:null, emoji:null}); }
      } else if(msg && msg.action === 'getOriginalTitle'){
        // Return the original page title before any rename was applied
        const orig = window.__tabRenamer && window.__tabRenamer.originalTitle ? window.__tabRenamer.originalTitle : document.title;
        sendResponse({ok:true, originalTitle: orig});
      } else if(msg && msg.action === 'getAppliedRuleId'){
        // Return the ID of the rule that was applied to this tab
        const ruleId = window.__tabRenamer && window.__tabRenamer.appliedRuleId ? window.__tabRenamer.appliedRuleId : null;
        const ruleMatch = window.__tabRenamer && window.__tabRenamer.appliedRuleMatch ? window.__tabRenamer.appliedRuleMatch : null;
        sendResponse({ok:true, ruleId: ruleId, ruleMatch: ruleMatch});
      }
    }catch(e){ console.error(e); sendResponse({ok:false, error:e.message}); }
    return true;
  });

  // Enforce persisted rename even if page mutates its title after load
  async function loadAndEnforcePersistedRename(){
    // If we already have an active rename from the service worker, don't re-check rules
    if(window.__tabRenamer.hasActiveRename && window.__tabRenamer.desiredName){
      // Just enforce the desired name
      if(document.title !== window.__tabRenamer.desiredName){
        renameTab(window.__tabRenamer.desiredName);
        if(window.__tabRenamer.desiredEmoji) setFaviconEmoji(window.__tabRenamer.desiredEmoji);
      }
      return;
    }
    try{
      const s = await chrome.storage.local.get({rules:[]});
      const rules = s.rules || [];
      let matched = null;

      // Helper: normalize URL for matching (strip protocol, lowercase)
      function normalizeUrl(url){
        if(!url) return '';
        try{
          let normalized = url.toLowerCase().trim();
          // Strip protocol
          normalized = normalized.replace(/^https?:\/\//, '');
          // Strip trailing slash for consistency
          if(normalized.endsWith('/')) normalized = normalized.slice(0, -1);
          return normalized;
        }catch(e){ return url.toLowerCase(); }
      }

      // Try URL-based rules: normalized matching
      const normalizedPageUrl = normalizeUrl(location.href);
      for(const r of rules.filter(rr => rr.source === 'url')){
        const normalizedMatch = normalizeUrl(r.match);
        if(r.exact){
          // Exact match: normalized URLs must be identical
          if(normalizedPageUrl === normalizedMatch){ matched = r; break; }
        }else{
          // Substring match: page URL contains the match string
          if(normalizedPageUrl.includes(normalizedMatch)){ matched = r; break; }
        }
      }

      // If no URL rule matched, try title-based rules (or anchor fallback)
      if(!matched){
        for(const r of rules.filter(rr => rr.source === 'title')){
          // ignore legacy rules with empty match and no anchor
          if(!r.match && !r.anchor) continue;
          const titleMatches = r.match && document.title && (r.exact ? document.title.toLowerCase() === r.match.toLowerCase() : document.title.toLowerCase().includes(r.match.toLowerCase()));
          const anchorMatches = !r.match && r.anchor && location.href && location.href.startsWith(r.anchor);
          if(titleMatches || anchorMatches){ matched = r; break; }
        }
      }

      if(matched){
        window.__tabRenamer.desiredName = matched.rename;
        window.__tabRenamer.desiredEmoji = matched.emoji;
        window.__tabRenamer.appliedRuleId = matched.id;
        window.__tabRenamer.appliedRuleMatch = matched.match;
        window.__tabRenamer.hasActiveRename = true;
        if(document.title !== matched.rename){ renameTab(matched.rename); }
        if(matched.emoji){ setFaviconEmoji(matched.emoji); }
        // If rule is locked (persistent), persist the rename so it survives navigations
        if(matched.locked){
          try{ chrome.runtime.sendMessage({action:'setActiveRename', name: matched.rename, emoji: matched.emoji || '', ruleId: matched.id || '', ruleMatch: matched.match || ''}); }catch(e){}
          try{ chrome.runtime.sendMessage({action:'setLock', name: matched.rename, emoji: matched.emoji || ''}); }catch(e){}
        }
        // mark that we've done a successful post-load check so we don't re-run unnecessarily
        window.__tabRenamer.postLoadCheckDone = true;
      } else {
        // No rule matched — check if the service worker has an active rename for this tab
        // (handles persistence across navigations where the new page doesn't match the original rule)
        try{
          const resp = await chrome.runtime.sendMessage({action:'getActiveRename'});
          if(resp && resp.ok && resp.activeRename && resp.activeRename.name){
            const active = resp.activeRename;
            window.__tabRenamer.desiredName = active.name;
            window.__tabRenamer.hasActiveRename = true;
            if(active.emoji){ window.__tabRenamer.desiredEmoji = active.emoji; }
            if(active.ruleId){ window.__tabRenamer.appliedRuleId = active.ruleId; }
            if(active.ruleMatch){ window.__tabRenamer.appliedRuleMatch = active.ruleMatch; }
            if(document.title !== active.name){ renameTab(active.name); }
            if(active.emoji){ setFaviconEmoji(active.emoji); }
            window.__tabRenamer.postLoadCheckDone = true;
          }
        }catch(e){
          console.debug('content_script: getActiveRename failed (expected on first load)', e.message);
        }
      }
    }catch(e){ console.error('loadAndEnforcePersistedRename failed', e); }
  }

  // Observe title changes and re-enforce desired title or re-check rules if page changes it
  (function watchTitle(){
    let last = document.title;
    function check(){
      if(document.title !== last){
        last = document.title;
        if(window.__tabRenamer && window.__tabRenamer.desiredName && document.title !== window.__tabRenamer.desiredName){
          // Page changed title but we have a desired name — enforce it
          renameTab(window.__tabRenamer.desiredName);
          if(window.__tabRenamer.desiredEmoji) setFaviconEmoji(window.__tabRenamer.desiredEmoji);
          last = document.title;
        } else if(!window.__tabRenamer.desiredName && !window.__tabRenamer.hasActiveRename){
          // Title changed and we don't have a desired name or active rename — re-check rules
          try{ loadAndEnforcePersistedRename(); }catch(e){}
        }
      }
    }
    const titleEl = document.querySelector('title');
    if(titleEl){
      const obs = new MutationObserver(check);
      obs.observe(titleEl, {characterData:true, childList:true, subtree:true});
    }
    // also poll as a fallback
    setInterval(check, 1000);
  })();

  // run once on load
  window.__tabRenamer.postLoadCheckDone = false;
  loadAndEnforcePersistedRename();
  // Also perform one delayed post-load check (covers pages that set title shortly after load)
  setTimeout(()=>{
    if(!window.__tabRenamer.postLoadCheckDone){
      try{ loadAndEnforcePersistedRename(); }catch(e){}
      window.__tabRenamer.postLoadCheckDone = true;
    }
  }, 1200);

  // Check for an existing per-tab lock when content script loads
  try{
    chrome.runtime.sendMessage({action:'getLock'}, (resp)=>{
      if(resp && resp.ok && resp.lock){
        const lock = resp.lock;
        window.__tabRenamer.locked = true;
        if(lock.name){ window.__tabRenamer.desiredName = lock.name; renameTab(lock.name); }
        if(lock.emoji){ window.__tabRenamer.desiredEmoji = lock.emoji; setFaviconEmoji(lock.emoji); }
      }
    });
  }catch(e){};
})();
