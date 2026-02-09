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
        window.__tabRenamer.postLoadCheckDone = true; // prevent re-running rule check after restore
        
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
            console.log('content_script: restored favicon to', msg.faviconHref);
          }catch(e){ console.error('set favicon href failed', e); }
        } else if(window.__tabRenamer.originalFavicon){
          try{
            const orig = window.__tabRenamer.originalFavicon;
            let link = document.querySelector("link[rel~='icon']");
            if(link) link.href = orig;
            let s = document.querySelector("link[rel='shortcut icon']");
            if(s) s.href = orig;
            console.log('content_script: restored favicon from stored original');
          }catch(e){ console.error('favicon restore failed', e); }
        }
        
        console.log('content_script: restore complete, title now:', document.title);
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

  // Helper to decode HTML entities (for safe comparison of titles with special chars)
  function decodeHtmlEntity(str){
    if(!str) return str;
    const textarea = document.createElement('textarea');
    textarea.innerHTML = str;
    return textarea.value;
  }

  // Enforce persisted rename even if page mutates its title after load
  async function loadAndEnforcePersistedRename(){
    try{
      // First, migrate rules from sync to local if local is empty
      const local = await chrome.storage.local.get({rules:[]});
      let rules = local.rules || [];
      
      if(rules.length === 0){
        // Try to migrate from old sync storage if local is empty
        try{
          const sync = await chrome.storage.sync.get({rules:[]});
          if(sync.rules && sync.rules.length > 0){
            console.log('content_script: migrating', sync.rules.length, 'rules from sync to local storage');
            // Decode HTML entities in migrated rules
            sync.rules = sync.rules.map(r => ({
              ...r,
              match: decodeHtmlEntity(r.match || '')
            }));
            await chrome.storage.local.set({rules: sync.rules});
            rules = sync.rules;
          }
        }catch(e){
          // Sync storage might not be available, continue with empty rules
        }
      }
      
      // Decode HTML entities in all rules for safe comparison
      rules = rules.map(r => ({
        ...r,
        match: decodeHtmlEntity(r.match || '')
      }));
      
      console.log('content_script: loadAndEnforcePersistedRename - loaded', rules.length, 'rules, page title=', document.title);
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
          
          // Normalize both strings: decode entities and lowercase for comparison
          const decodedMatch = decodeHtmlEntity(r.match || '').toLowerCase();
          const decodedTitle = decodeHtmlEntity(document.title || '').toLowerCase();
          
          const titleMatches = r.match && document.title && (r.exact ? decodedTitle === decodedMatch : decodedTitle.includes(decodedMatch));
          const anchorMatches = !r.match && r.anchor && location.href && location.href.startsWith(r.anchor);
          if(titleMatches || anchorMatches){ 
            matched = r; 
            console.log('content_script: matched title rule', r.id || '(no-id)', 'exact=', !!r.exact, 'match=', r.match, 'title=', document.title);
            break; 
          }else if(r.match){
            // Debug: log when title rule doesn't match
            console.debug('content_script: title rule NOT matched', {
              ruleMatch: r.match,
              decodedMatch: decodedMatch,
              pageTitle: document.title,
              decodedTitle: decodedTitle,
              exact: !!r.exact,
              includes: decodedTitle.includes(decodedMatch)
            });
          }
        }
      }

      if(matched){
        console.log('content_script: applying matched rule', matched.id || matched, 'locked=', !!matched.locked, 'rename=', matched.rename);
        window.__tabRenamer.desiredName = matched.rename;
        window.__tabRenamer.desiredEmoji = matched.emoji;
        window.__tabRenamer.appliedRuleId = matched.id; // Store the ID of the rule that was applied
        window.__tabRenamer.appliedRuleMatch = matched.match; // Also store the match value for reference
        if(document.title !== matched.rename){ renameTab(matched.rename); }
        if(matched.emoji){ console.log('content_script: setting favicon emoji', matched.emoji); setFaviconEmoji(matched.emoji); }
        // If rule is locked, notify service worker to set the per-tab lock immediately
        if(matched.locked){
          try{ chrome.runtime.sendMessage({action:'setLock', tabId: undefined, name: matched.rename, emoji: matched.emoji || ''}); }catch(e){}
        }
        // mark that we've done a successful post-load check so we don't re-run unnecessarily
        window.__tabRenamer.postLoadCheckDone = true;
      }
    }catch(e){ console.error('loadAndEnforcePersistedRename failed', e); }
  }

  // Observe title changes and re-enforce desired title or re-check rules if page changes it
  (function watchTitle(){
    let last = document.title;
    function check(){
      if(document.title !== last){
        last = document.title;
        console.log('content_script: title changed to', document.title);
        
        if(window.__tabRenamer && window.__tabRenamer.desiredName && document.title !== window.__tabRenamer.desiredName){
          // Page changed title but we have a desired name — enforce it
          renameTab(window.__tabRenamer.desiredName);
          if(window.__tabRenamer.desiredEmoji) setFaviconEmoji(window.__tabRenamer.desiredEmoji);
          last = document.title;
        } else {
          // Title changed and we don't have a desired name yet, or we want to re-check rules
          // Re-run rule matching in case the new title now matches a rule
          console.log('content_script: re-checking rules after title change');
          try{ loadAndEnforcePersistedRename(); }catch(e){ console.error('title change re-check failed', e); }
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
      console.log('content_script: delayed post-load rule check');
      try{ loadAndEnforcePersistedRename(); }catch(e){ /* ignore */ }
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
