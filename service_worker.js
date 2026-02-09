// service_worker.js — handles rule application and background tasks

chrome.runtime.onInstalled.addListener(async () => {
  console.log('Tab Renamer installed');
  // Clean up any legacy title rules that have empty match strings (these can accidentally match entire origins)
  try{ await sanitizeRules(); }catch(e){ /* ignore */ }
});

// Remove legacy rules where source === 'title' but match is empty (these cause anchor-only matching)
// Also remove placeholder emoji '🔖' from any stored rules
async function sanitizeRules(){
  try{
    // First, migrate rules from sync to local if local is empty
    const local = await chrome.storage.local.get({rules:[]});
    if((!local.rules || local.rules.length === 0)){
      try{
        const sync = await chrome.storage.sync.get({rules:[]});
        if(sync.rules && sync.rules.length > 0){
          console.log('service_worker: migrating', sync.rules.length, 'rules from sync to local storage');
          await chrome.storage.local.set({rules: sync.rules});
        }
      }catch(e){ /* sync storage might not be available */ }
    }
    
    const s = await chrome.storage.local.get({rules:[]});
    let rules = s.rules || [];
    const cleaned = rules.filter(r => !(r.source === 'title' && (!r.match || !r.match.trim())));
    // Clean placeholder emoji values
    let changed = (cleaned.length !== rules.length);
    rules = cleaned.map(r => {
      if(r.emoji === '🔖') { r.emoji = ''; changed = true; }
      return r;
    });
    if(changed){
      await chrome.storage.local.set({rules: rules});
      console.log('Sanitized rules: cleaned up legacy rules and placeholder emoji');
    }
    // Also clear top-level saved emoji if it's the placeholder
    try{
      const top = await chrome.storage.local.get({emoji:''});
      if(top.emoji === '🔖'){ await chrome.storage.local.set({emoji: ''}); }
    }catch(e){}
    return rules;
  }catch(e){ console.error('sanitizeRules failed', e); return null; }
}

async function applyRuleToTab(rule, tab){
  try{
    const payload = {action:'rename', name: rule.rename, updateFavicon: false};
    await chrome.tabs.sendMessage(tab.id, payload);
    return true;
  }catch(e){
    try{
      // Try injecting content script then send
      await chrome.scripting.executeScript({ target:{tabId: tab.id}, files:['content_script.js'] });
      await chrome.tabs.sendMessage(tab.id, {action:'rename', name: rule.rename, updateFavicon:false});
      return true;
    }catch(err){
      // Can't inject (CSP or special page)
      return false;
    }
  }
}

async function setLockForTab(tabId, name, emoji){
  try{
    const l = await chrome.storage.local.get({locks:{}});
    const locks = l.locks || {};
    locks[tabId] = {name: name, emoji: emoji || ''};
    await chrome.storage.local.set({locks});
    try{ await chrome.tabs.sendMessage(tabId, {action:'lock', name:name, emoji:emoji || ''}); }catch(e){}
    console.log('service worker: set lock for tab', tabId, name, emoji);
  }catch(e){ console.error('setLockForTab failed', e); }
}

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

async function clearLockForTab(tabId){
  try{
    const l = await chrome.storage.local.get({locks:{}});
    const locks = l.locks || {};
    if(locks[tabId]){ delete locks[tabId]; await chrome.storage.local.set({locks}); }
    try{ await chrome.tabs.sendMessage(tabId, {action:'unlock'}); }catch(e){}
    console.log('service worker: cleared lock for tab', tabId);
  }catch(e){ console.error('clearLockForTab failed', e); }
}

async function applyRulesToTabId(tabId){
  try{
    const tab = await chrome.tabs.get(tabId);
    if(!tab) return;
  }catch(e){
    // Tab doesn't exist (closed, navigated, or in incognito mode)
    console.debug('applyRulesToTabId: Tab no longer exists', tabId);
    return;
  }
  try{
    // ensure legacy empty title-match rules are removed before applying
    await sanitizeRules();
    // If there's a lock for this tab, enforce it and skip rule matching
    try{
      const lr = await chrome.storage.local.get({locks:{}});
      const locks = lr.locks || {};
      if(locks[tabId]){
        const lock = locks[tabId];
        const payload = {action:'rename', name: lock.name, emoji: lock.emoji || '', updateFavicon: !!lock.emoji};
        try{ await chrome.tabs.sendMessage(tabId, payload); }catch(e){ try{ await chrome.scripting.executeScript({ target:{tabId: tabId}, files:['content_script.js']}); await chrome.tabs.sendMessage(tabId, payload);}catch(e){}
        }
        return;
      }
    }catch(e){ /* ignore */ }

    const storage = await chrome.storage.local.get({rules:[]});
    const rules = storage.rules || [];
    for(const rule of rules){
      if(!rule.match) continue;
      if(rule.source === 'url'){
        // Normalize both the rule match and tab URL for case-insensitive, protocol-agnostic matching
        const normalizedTabUrl = normalizeUrl(tab.url);
        const normalizedMatch = normalizeUrl(rule.match);
        
        if(rule.exact){
          // Exact match: normalized URLs must be identical
          if(normalizedTabUrl === normalizedMatch){ 
            console.log('service worker: exact URL match', rule.id, normalizedMatch);
            await applyRuleToTab(rule, tab); 
            if(rule.locked){ try{ await setLockForTab(tab.id, rule.rename, rule.emoji || ''); }catch(e){} }
            continue; 
          }
        }else{
          // Substring match: tab URL contains the match string
          if(normalizedTabUrl.includes(normalizedMatch)){ 
            console.log('service worker: substring URL match', rule.id, normalizedMatch);
            await applyRuleToTab(rule, tab); 
            if(rule.locked){ try{ await setLockForTab(tab.id, rule.rename, rule.emoji || ''); }catch(e){} }
            continue; 
          }
        }
      }else if(rule.source === 'title'){
        const titleMatches = rule.match && tab.title && (rule.exact ? tab.title.toLowerCase() === rule.match.toLowerCase() : tab.title.toLowerCase().includes(rule.match.toLowerCase()));
        const anchorMatches = !rule.match && rule.anchor && tab.url && tab.url.startsWith(rule.anchor);
        if(titleMatches || anchorMatches){
          console.log('service worker: applying title rule', rule.id || rule, 'to', tab.id, tab.title);
          await applyRuleToTab(rule, tab);
          // if rule has locked=true, set per-tab lock so it persists across navigations
          if(rule.locked){ try{ await setLockForTab(tab.id, rule.rename, rule.emoji || ''); }catch(e){} }
        }
      }
    }
  }catch(e){ console.debug('applyRulesToTabId: Error applying rules', e.message); }
}

// Apply rules when tab finishes loading or becomes active
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if(changeInfo.status === 'complete'){
    applyRulesToTabId(tabId);
    // Also check after a short delay in case title was updated after the first check
    setTimeout(()=>{ applyRulesToTabId(tabId); }, 800);
  }
});

chrome.tabs.onActivated.addListener(async activeInfo => {
  applyRulesToTabId(activeInfo.tabId);
});

chrome.runtime.onMessage.addListener(async (msg, sender, sendResponse)=>{
  if(!msg || !msg.action){ sendResponse({ok:false}); return true; }
  if(msg.action === 'applyRulesToAll'){
    chrome.tabs.query({}).then(tabs=>{
      for(const t of tabs){ if(t.id) applyRulesToTabId(t.id); }
    });
    sendResponse({ok:true});
    return true;
  }
  if(msg.action === 'setLock'){
    try{ await setLockForTab(msg.tabId, msg.name, msg.emoji); sendResponse({ok:true}); }catch(e){ sendResponse({ok:false, error:e.message}); }
    return true;
  }
  if(msg.action === 'clearLock'){
    try{ await clearLockForTab(msg.tabId); sendResponse({ok:true}); }catch(e){ sendResponse({ok:false, error:e.message}); }
    return true;
  }
  if(msg.action === 'getLock'){
    try{
      const lr = await chrome.storage.local.get({locks:{}});
      const locks = lr.locks || {};
      const tid = sender && sender.tab ? sender.tab.id : null;
      const lock = tid && locks[tid] ? locks[tid] : null;
      sendResponse({ok:true, lock});
    }catch(e){ sendResponse({ok:false, error:e.message}); }
    return true;
  }
  if(msg.action === 'cleanupLocks'){
    try{
      // Remove any per-tab locks that no longer have a corresponding locked rule
      const s = await chrome.storage.local.get({rules:[]});
      const rules = s.rules || [];
      const lr = await chrome.storage.local.get({locks:{}});
      const locks = lr.locks || {};
      const toRemove = [];
      // If no rule exists where rule.locked===true and rule.rename === lock.name, remove that lock
      for(const tabIdStr of Object.keys(locks)){
        const lock = locks[tabIdStr];
        const matchingRule = rules.find(r => r.locked && r.rename === lock.name);
        if(!matchingRule){ toRemove.push(tabIdStr); }
      }
      for(const tidStr of toRemove){
        const tid = parseInt(tidStr,10);
        delete locks[tidStr];
        try{ await chrome.tabs.sendMessage(tid, {action:'unlock'}); }catch(e){}
        console.log('service worker: cleaned up lock for tab', tid);
      }
      if(toRemove.length) await chrome.storage.local.set({locks});
      sendResponse({ok:true, removed: toRemove.length});
    }catch(e){ sendResponse({ok:false, error:e.message}); }
    return true;
  }
  sendResponse({ok:false});
  return true;
});
