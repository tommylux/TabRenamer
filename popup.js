function $(id){return document.getElementById(id)}

// Helper to decode HTML entities
function decodeHtmlEntity(str){
  if(!str) return str;
  const textarea = document.createElement('textarea');
  textarea.innerHTML = str;
  return textarea.value;
}

async function getCurrentTab(){
  const tabs = await chrome.tabs.query({active:true,currentWindow:true});
  return tabs[0];
}

function applyPattern(pattern, info){
  if (!pattern) return info.title || info.url;
  return pattern.replace(/\{title\}/g, info.title || '')
                .replace(/\{url\}/g, info.url || '')
                .replace(/\{host\}/g, new URL(info.url||'').host || '');
}

async function applyToTab(tab, payload){
  try{
    await chrome.tabs.sendMessage(tab.id, payload);
    return true;
  }catch(e){
    // If sendMessage fails (e.g. page doesn't allow), try injecting the script then messaging
    try{
      await chrome.scripting.executeScript({
        target:{tabId: tab.id},
        files:['content_script.js']
      });
      await chrome.tabs.sendMessage(tab.id, payload);
      return true;
    }catch(err){
      // Silently skip extension/system URLs - these can't be modified
      if(err.message && (err.message.includes('Cannot access') || err.message.includes('chrome://') || err.message.includes('edge://'))){
        console.debug(`Skipped restricted page: ${tab.url}`);
      }else{
        console.debug('Failed to apply rule to tab', tab.url, err.message);
      }
      return false;
    }
  }
}

async function applyToAll(payload){
  const tabs = await chrome.tabs.query({});
  let count=0;
  for(const t of tabs){
    if(t.id){
      const ok = await applyToTab(t,payload);
      if(ok) count++;
    }
  }
  return count;
}

async function refreshUI(){
  // do not display tab name/URL in the popup; keep info available for status messages
  $('info').textContent = '';
}

window.addEventListener('DOMContentLoaded', async ()=>{
  // load saved defaults — but default source to 'url' so pattern always shows current URL
  const s = await chrome.storage.local.get({source:'url', pattern:'', emoji:'', exactMatch:true});
  // Clear placeholder emoji that may have been stored in older versions
  if(s.emoji === '🔖'){ s.emoji = ''; try{ await chrome.storage.local.set({emoji:''}); }catch(e){} }
  const tab = await getCurrentTab();
  // Always show URL source by default
  $('source').value = 'url';
  
  // Get the original page title (before any rename was applied) for proper rule matching
  let originalPageTitle = tab.title;
  try{
    const resp = await chrome.tabs.sendMessage(tab.id, {action:'getOriginalTitle'});
    if(resp && resp.originalTitle) originalPageTitle = resp.originalTitle;
  }catch(e){}
  
  // Use originalPageTitle for displaying in the pattern field and for rule matching
  const titleForDisplay = originalPageTitle || tab.title || '';
  const matchEl = $('match');
  
  // Helper: normalize URL for display/matching (strip protocol, lowercase)
  function normalizeUrlForMatch(url){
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
  
  // Declare matchedRule early so it's accessible to updateMatchField() and event listeners
  let matchedRule = null;
  let matchedRuleId = null;
  
  // Initialize match field based on source
  function updateMatchField(){
    if($('source').value === 'title'){
      // If a rule is matched, show the matched rule's value; otherwise show current page title
      if(matchedRule){
        matchEl.value = matchedRule.match || '';
        $('originalTitle').value = matchedRule.match || '';
      }else{
        matchEl.value = tab.title || titleForDisplay;
        $('originalTitle').value = tab.title || titleForDisplay;
      }
    }else{
      matchEl.value = normalizeUrlForMatch(tab.url);
    }
  }
  updateMatchField();
  // selectedEmoji will be used to store chosen emoji; importFavicon will display it.
  const exactMatchEl = $('exactMatch');
  const lockedEl = $('locked');

  // Immediate lock/unlock when user toggles the checkbox in the popup
  if(lockedEl){
    lockedEl.addEventListener('change', async ()=>{
      const tab = await getCurrentTab(); if(!tab) return;
      const info = {title: tab.title, url: tab.url};
      const name = applyPattern($('newtitle').value.trim(), info);
      const emojiToPersist = (applyFavicon && selectedEmoji && selectedEmoji !== '🔖') ? selectedEmoji : '';
      if(lockedEl.checked){
        try{ chrome.runtime.sendMessage({action:'setLock', tabId: tab.id, name: name, emoji: emojiToPersist}); $('info').textContent = 'Locked for this tab ✅'; }catch(e){ console.error('setLock failed', e); }
      }else{
        try{ chrome.runtime.sendMessage({action:'clearLock', tabId: tab.id}); }catch(e){ console.error('clearLock failed', e); }
      }
    });
  }

  const newtitleEl = $('newtitle');
  let patternEdited = false;

  // DOM elements used by favicon/emoji picker — initialize early to avoid 'cannot access before initialization'
  const faviconPreview = $('faviconPreview');
  const emojiInput = $('emojiInput');
  const emojiHint = $('emojiHint');
  let applyFavicon = false; // unchecked by default
  let selectedEmoji = s.emoji || '';
  // when a rule applies to the current tab and provides an emoji, prefer it over site favicon
  let emojiFromRule = false;
  
  // Set defaults immediately (will be overwritten if a matching rule exists)
  // For new rules, use current page title as the default new title
  newtitleEl.value = tab.title || titleForDisplay;
  if(exactMatchEl) exactMatchEl.checked = true;
  if(lockedEl) lockedEl.checked = false; 

  // Check for an existing rule that matches this tab and use it as the default
  try{
    const ss = await chrome.storage.local.get({rules:[]});
    const rules = ss.rules || [];
    // Note: matchedRule is declared above so it's accessible to updateMatchField()
    
    // First, try to get the rule ID that was applied by the content script
    try{
      const resp = await chrome.tabs.sendMessage(tab.id, {action:'getAppliedRuleId'});
      if(resp && resp.ruleId){
        // Find the rule by ID
        matchedRule = rules.find(r => r.id === resp.ruleId);
        if(matchedRule){
          console.log('popup: found rule by applied ID', resp.ruleId);
        }
      }
    }catch(e){
      // Content script might not be injected yet, fall through to rule matching
    }
    
    // If no applied rule found, try matching rules the traditional way
    if(!matchedRule){
      for(const r of rules){
        // Decode HTML entities in stored match value
        const decodedMatch = decodeHtmlEntity(r.match || '');
        
        if(r.source === 'url' && tab.url && tab.url.toLowerCase().includes(decodedMatch.toLowerCase())){ 
          matchedRule = r; 
          break; 
        }
        if(r.source === 'title'){
          // Try matching against both original title (before rename) and current title (after page update)
          const decodedOrigTitle = decodeHtmlEntity(originalPageTitle || '');
          const decodedCurrTitle = decodeHtmlEntity(tab.title || '');
          const origTitleMatches = decodedMatch && decodedOrigTitle && (r.exact ? decodedOrigTitle.toLowerCase() === decodedMatch.toLowerCase() : decodedOrigTitle.toLowerCase().includes(decodedMatch.toLowerCase()));
          const currTitleMatches = decodedMatch && decodedCurrTitle && (r.exact ? decodedCurrTitle.toLowerCase() === decodedMatch.toLowerCase() : decodedCurrTitle.toLowerCase().includes(decodedMatch.toLowerCase()));
          const anchorMatches = !decodedMatch && r.anchor && tab.url && tab.url.startsWith(r.anchor);
          if(origTitleMatches || currTitleMatches || anchorMatches){ matchedRule = r; break; }
        }
      }
    }
    
    if(matchedRule){
      matchedRuleId = matchedRule.id; // Remember which rule matched so we can update it
      $('source').value = matchedRule.source || 'url';
      matchEl.value = matchedRule.match || ''; // Show the actual match value from the rule
      $('originalTitle').value = matchedRule.match || ''; // Store the match value as original title
      newtitleEl.value = matchedRule.rename || '';
      if (exactMatchEl) exactMatchEl.checked = !!matchedRule.exact;
      if (lockedEl) lockedEl.checked = !!matchedRule.locked;
      if(matchedRule.emoji){ selectedEmoji = matchedRule.emoji; faviconPreview.textContent = selectedEmoji; emojiFromRule = true; }
      // Show match status indicator
      const statusEl = $('matchStatus');
      if(statusEl){
        statusEl.textContent = '✓ Existing rule matched';
        statusEl.classList.remove('hidden');
      }
    }
    // If no matched rule, defaults are already set above
  }catch(e){
    // Defaults already set, nothing to do
  }

  // Import favicon AFTER rule matching so it doesn't flash the wrong emoji
  importFavicon();

  newtitleEl.addEventListener('input', ()=>{ patternEdited = true; chrome.storage.local.set({pattern: newtitleEl.value}); });

  $('source').addEventListener('change', async ()=>{
    // changing 'source' should not overwrite the user's New Title; only persist the preference
    chrome.storage.local.set({source: $('source').value});
    updateMatchField();
  });

  // -- picker elements: use select for categories --
  const emojiPicker = $('emojiPicker');
  const pickerGrid = $('pickerGrid');
  const pickerCategorySelect = $('pickerCategorySelect');
  const pickerSearch = $('pickerSearch');
  const pickerClose = $('pickerClose');
  let emojiData = null;

  async function loadEmojiData(){
    try{
      const res = await fetch(chrome.runtime.getURL('assets/emojis.json'));
      emojiData = await res.json();
      renderPickerCategories();
      renderPickerGrid();
    }catch(e){console.error('Failed to load emojis.json',e)}
  }

  function renderPickerCategories(){
    pickerCategorySelect.innerHTML = '<option value="">All</option>';
    Object.keys(emojiData).forEach((cat, idx)=>{
      const opt = document.createElement('option'); opt.value = cat; opt.textContent = cat.replace(/_/g,' ');
      pickerCategorySelect.appendChild(opt);
    });
    // ensure the default selection is 'All' and render all emojis by default
    pickerCategorySelect.value = '';
    // react to changes on the select
    pickerCategorySelect.onchange = ()=>{ renderPickerGrid(pickerCategorySelect.value || null); };
  }

  function renderPickerGrid(category){
    pickerGrid.innerHTML = '';
    const q = (pickerSearch.value||'').toLowerCase().trim();
    // If searching, search all categories regardless of active category
    const cats = q ? Object.keys(emojiData) : (category ? [category] : Object.keys(emojiData));
    let list = [];
    cats.forEach(c=>{ list = list.concat(emojiData[c] || []) });
    if(q){ list = list.filter(e=> (e.character && (e.character.toLowerCase().includes(q) || e.character.includes(q))) || (e.shortcode && e.shortcode.toLowerCase().includes(q)) || (e.keywords && e.keywords.join(' ').toLowerCase().includes(q)) ); }
    list.forEach(e=>{
      const d = document.createElement('div'); d.className = 'picker-emoji'; d.textContent = e.character; d.title = e.shortcode || ''; d.addEventListener('click', ()=>{ selectedEmoji = e.character; applyFavicon = true; faviconPreview.textContent = selectedEmoji; faviconPreview.classList.add('will-update'); chrome.storage.local.set({emoji:selectedEmoji}); closePicker(); }); pickerGrid.appendChild(d);
    });
  }

  function openPicker(){ emojiPicker.classList.remove('hidden'); pickerSearch.value = ''; renderPickerGrid(); }
  function closePicker(){ emojiPicker.classList.add('hidden'); }

  // Clicking the favicon opens the built-in picker (preferred); handler attached once below after elements and picker loaded

  async function getFaviconInfo(){
    try{
      const tab = await getCurrentTab();
      if(!tab) return null;
      let resp;
      try{
        resp = await chrome.tabs.sendMessage(tab.id, {action:'getFavicon'});
      }catch(e){
        try{
          await chrome.scripting.executeScript({target:{tabId:tab.id}, files:['content_script.js']});
          resp = await chrome.tabs.sendMessage(tab.id, {action:'getFavicon'});
        }catch(err){ resp = null; }
      }
      return resp;
    }catch(e){ console.error('getFaviconInfo failed', e); return null; }
  }



  async function importFavicon(){
    try{
      const tab = await getCurrentTab();
      if(!tab) return;
      let resp;
      try{
        resp = await chrome.tabs.sendMessage(tab.id, {action:'getFavicon'});
      }catch(e){
        try{
          await chrome.scripting.executeScript({target:{tabId:tab.id}, files:['content_script.js']});
          resp = await chrome.tabs.sendMessage(tab.id, {action:'getFavicon'});
        }catch(err){ resp = null; }
      }
      let showedResp = false;
      if(resp){
        if(resp.emoji && !emojiFromRule){
          selectedEmoji = resp.emoji;
          faviconPreview.textContent = resp.emoji;
          showedResp = true;
        }else if(resp.href){
          // prefer rule emoji over site favicon; if no rule emoji, show site favicon
          if(!emojiFromRule){ const img = document.createElement('img'); img.src = resp.href; faviconPreview.innerHTML = ''; faviconPreview.appendChild(img); showedResp = true; }
        }else{ if(!emojiFromRule){ faviconPreview.textContent = ''; faviconPreview.classList.add('empty'); } }
      }else{ if(!emojiFromRule){ faviconPreview.textContent = ''; faviconPreview.classList.add('empty'); } }

      // If no site favicon/emoji was available and no active rule emoji, fall back to stored selected emoji
      if(!showedResp && !emojiFromRule){ if(selectedEmoji){ faviconPreview.textContent = selectedEmoji; } }
    }catch(e){ console.error('importFavicon failed',e); faviconPreview.textContent = ''; faviconPreview.classList.add('empty'); }
  }

  // Clicking the favicon opens the built-in picker (preferred), and still focuses the input as fallback
  faviconPreview.addEventListener('click', async (e)=>{ e.stopPropagation(); if(!emojiData) await loadEmojiData(); openPicker(); emojiInput.focus(); });

  // Clear favicon button
  const clearFaviconBtn = $('clearFavicon');
  if(clearFaviconBtn){
    clearFaviconBtn.addEventListener('click', (e)=>{
      e.preventDefault();
      e.stopPropagation();
      selectedEmoji = '';
      applyFavicon = false;
      faviconPreview.textContent = '';
      faviconPreview.innerHTML = '';
      faviconPreview.classList.add('empty');
      faviconPreview.classList.remove('will-update');
      chrome.storage.local.set({emoji:''});
      emojiFromRule = false;
      importFavicon();
    });
  }

  // When user uses the system emoji picker or pastes into the hidden input
  emojiInput.addEventListener('input', (e)=>{
    const val = emojiInput.value.trim();
    if(val){
      selectedEmoji = val;
      applyFavicon = true;
      faviconPreview.textContent = val;
      faviconPreview.classList.add('will-update');
      chrome.storage.local.set({emoji:selectedEmoji});
      emojiInput.value = '';
    }
  });
  emojiInput.addEventListener('paste', (e)=>{
    const pasted = (e.clipboardData || window.clipboardData).getData('text');
    if(pasted){ selectedEmoji = pasted.trim(); applyFavicon = true; faviconPreview.textContent = selectedEmoji; faviconPreview.classList.add('will-update'); chrome.storage.local.set({emoji:selectedEmoji}); emojiInput.value=''; }
  });

  document.addEventListener('click', ()=>{ closePicker(); });

  pickerClose.addEventListener('click', (e)=>{ e.stopPropagation(); closePicker(); });
  pickerSearch.addEventListener('input', (e)=>{ renderPickerGrid(); });

  // prevent clicks inside the picker from closing it
  emojiPicker.addEventListener('click', (e)=>{ e.stopPropagation(); });

  // close picker with Escape
  document.addEventListener('keydown', (e)=>{ if(e.key==='Escape') closePicker(); });

  // initial load of emoji data available for picker
  loadEmojiData();

  // Re-apply persisted rename for the current tab if it exists but wasn't applied (helps when service worker misses it)
  async function ensureReapply(){
    try{
      const t = await getCurrentTab(); if(!t || !t.url) return;
      const s2 = await chrome.storage.local.get({rules:[]});
      const rules = s2.rules || [];
      let matched = null;

      // Try url-based matching with normalized origin+pathname, prefix, then host
      if(t.url){
        for(const r of rules.filter(rr => rr.source === 'url')){
          try{
            const u = new URL(t.url);
            const norm = u.origin + u.pathname;
            if(r.match === norm){ matched = r; break; }
            if(t.url.startsWith(r.match)){ matched = r; break; }
            if(r.match === u.host){ matched = r; break; }
          }catch(e){ /* ignore url parse errors */ }
        }
      }

      // If no url match, try title-based rules (or anchor fallback)
      if(!matched && t.title){
        for(const r of rules.filter(rr => rr.source === 'title')){
          const titleMatches = r.match && t.title && (r.exact ? t.title.toLowerCase() === r.match.toLowerCase() : t.title.toLowerCase().includes(r.match.toLowerCase()));
          const anchorMatches = !r.match && r.anchor && t.url && t.url.startsWith(r.anchor);
          if(titleMatches || anchorMatches){ matched = r; break; }
        }
      }

      if(matched){
        if(t.title !== matched.rename){
          console.log('popup: reapplying rule for', t.url, matched);
          try{ await applyToTab(t, {action:'rename', name: matched.rename, emoji: matched.emoji, updateFavicon: !!matched.emoji}); }catch(e){ console.error('popup reapply failed', e); }
        }
      }
    }catch(e){ console.error('ensureReapply failed', e); }
  }
  await ensureReapply();

  // Apply to current tab
  $('applyTab').addEventListener('click', async ()=>{
    const tab = await getCurrentTab();
    if(!tab) return;
    const info = {title: tab.title, url: tab.url};
    const name = applyPattern($('newtitle').value.trim(), info);

    // capture original favicon/title before we change them
    const orig = await getFaviconInfo();
    const origHref = (orig && orig.href) ? orig.href : '';
    const payload = {action:'rename', name, emoji: selectedEmoji, updateFavicon: applyFavicon};
    const ok = await applyToTab(tab, payload);
    if(ok){
      $('info').textContent = 'Renamed current tab ✅';
      // persist settings — only store emoji if the user explicitly chose to apply it (applyFavicon)
      const topEmojiVal = (applyFavicon && selectedEmoji && selectedEmoji !== '🔖') ? selectedEmoji : '';
      await chrome.storage.local.set({source:$('source').value, pattern:$('newtitle').value, emoji:topEmojiVal, exactMatch: !!(typeof exactMatchEl !== 'undefined' && exactMatchEl && exactMatchEl.checked)});
      // Save rule (only persisted rules are applied) — create or update rule in sync storage
      try{
        const s = await chrome.storage.local.get({rules:[]});
        const rules = s.rules || [];
        // match value based on source - use the match field value (user can edit it)
        let matchVal = matchEl.value.trim();
        
        // Decode HTML entities that might have been in the page title
        const textarea = document.createElement('textarea');
        textarea.innerHTML = matchVal;
        matchVal = textarea.value;
        
        let anchorVal = '';
        if($('source').value === 'title'){
          try{ const u = new URL(tab.url); anchorVal = u.origin; }catch(e){ anchorVal = tab.url || ''; }
          // If match field is empty, try to get original title
          if(!matchVal){ matchVal = originalPageTitle || ''; }
        }
        // For URL source, matchVal is already set from the match field

        // If this is a title rule but we still don't have a title to match, don't persist a rule (avoid anchor-only rules)
        if($('source').value === 'title' && !matchVal){
          // inform user that we applied the rename but didn't save a rule because the tab had no title
          $('info').textContent = 'Renamed current tab (no rule saved — title unavailable) ⚠️';
          // If user requested a lock even though we can't save a title rule, set a per-tab lock directly so it persists
          try{
            if(typeof lockedEl !== 'undefined' && lockedEl && lockedEl.checked){
              const emojiToPersist = (applyFavicon && selectedEmoji && selectedEmoji !== '🔖') ? selectedEmoji : '';
              chrome.runtime.sendMessage({action:'setLock', tabId: tab.id, name: name, emoji: emojiToPersist});
              $('info').textContent = 'Renamed & locked for this tab ✅';
            }
          }catch(e){ console.error('failed to set lock', e); }
        }else{
          // look for existing rule: first try matched rule ID, then fallback to match/source lookup
          let found = false;
          const emojiValToPersist = (applyFavicon && selectedEmoji && selectedEmoji !== '🔖') ? selectedEmoji : '';
          // First, try to update the matched rule by ID (handles source/match changes)
          if(matchedRuleId){
            for(let i=0;i<rules.length;i++){
              if(rules[i].id === matchedRuleId){
                // update the matched rule even if source/match changed
                rules[i].match = matchVal;
                rules[i].source = ($('source').value === 'title' ? 'title' : 'url');
                rules[i].rename = name;
                // only modify emoji when the user explicitly chose to apply one
                if(applyFavicon){ rules[i].emoji = emojiValToPersist; }
                // set anchor for title-based rules (preserve existing if absent)
                if($('source').value === 'title') rules[i].anchor = anchorVal || rules[i].anchor || '';
                // preserve or set original favicon info so Restore can use it
                if(origHref) rules[i].originalFavicon = origHref || rules[i].originalFavicon || '';
                // store exact match preference
                if(typeof exactMatchEl !== 'undefined' && exactMatchEl) rules[i].exact = !!exactMatchEl.checked;
                // store locked preference
                if(typeof lockedEl !== 'undefined' && lockedEl) rules[i].locked = !!lockedEl.checked;
                found = true; break;
              }
            }
          }
          // Fallback: look for existing rule with same match and source
          if(!found){
            for(let i=0;i<rules.length;i++){
              if(rules[i].match === matchVal && rules[i].source === ($('source').value === 'title' ? 'title' : 'url')){
                // update
                rules[i].rename = name;
                // only modify emoji when the user explicitly chose to apply one
                if(applyFavicon){ rules[i].emoji = emojiValToPersist; }
                // set anchor for title-based rules (preserve existing if absent)
                if($('source').value === 'title') rules[i].anchor = anchorVal || rules[i].anchor || '';
                // preserve or set original favicon info so Restore can use it
                if(origHref) rules[i].originalFavicon = origHref || rules[i].originalFavicon || '';
                // store exact match preference
                if(typeof exactMatchEl !== 'undefined' && exactMatchEl) rules[i].exact = !!exactMatchEl.checked;
                // store locked preference
                if(typeof lockedEl !== 'undefined' && lockedEl) rules[i].locked = !!lockedEl.checked;
                found = true; break;
              }
            }
          }
          if(!found){
            const newRule = { id: Date.now().toString(), match: matchVal, source: ($('source').value === 'title' ? 'title' : 'url'), rename: name, exact: (typeof exactMatchEl !== 'undefined' && exactMatchEl) ? !!exactMatchEl.checked : false, locked: (typeof lockedEl !== 'undefined' && lockedEl) ? !!lockedEl.checked : false };
            if(applyFavicon && emojiValToPersist) newRule.emoji = emojiValToPersist;
            if($('source').value === 'title') newRule.anchor = anchorVal || '';
            if(origHref) newRule.originalFavicon = origHref || '';
            rules.push(newRule);
          }
          await chrome.storage.local.set({rules});
          console.log('popup: saved rule with match=', matchVal, 'source=', $('source').value, 'title=', tab.title);
          $('info').textContent = 'Renamed & rule saved ✅';
          // notify background to reapply rules immediately
          chrome.runtime.sendMessage({action:'applyRulesToAll'});
          // If user requested lock for this rule, set per-tab lock immediately for this tab
          try{
            if(typeof lockedEl !== 'undefined' && lockedEl && lockedEl.checked){
              chrome.runtime.sendMessage({action:'setLock', tabId: tab.id, name: name, emoji: emojiValToPersist});
            }
          }catch(e){ console.error('failed to set lock immediately', e); }
        }
      }catch(e){ console.error('save rule failed', e); }
    }

    // If the user was relying on the title as the source and hasn't edited the pattern, update it to the new title
    if($('source').value === 'title' && !patternEdited){
      const refreshed = await getCurrentTab();
      if(refreshed){ newtitleEl.value = refreshed.title || ''; chrome.storage.local.set({pattern: newtitleEl.value}); }
    }

    // reset applyFavicon
    if(applyFavicon){ applyFavicon = false; faviconPreview.classList.remove('will-update'); }
    // refresh preview from page
    importFavicon();
  });



  $('restore').addEventListener('click', async ()=>{
    const tab = await getCurrentTab();
    if(!tab) return;
    try{
      const s = await chrome.storage.local.get({rules:[]});
      const rules = s.rules || [];
      
      // Delete the matched rule by ID (most reliable - use matchedRuleId that was set when we found the match)
      if(matchedRuleId){
        const newRules = rules.filter(r => r.id !== matchedRuleId);
        await chrome.storage.local.set({rules: newRules});
        console.log('restore: deleted rule with ID:', matchedRuleId, 'remaining:', newRules.length);
      }

      // send restore to content script
      const appliedRule = matchedRule; // Use the rule we already found
      const faviconHref = appliedRule && appliedRule.originalFavicon ? appliedRule.originalFavicon : null;
      await applyToTab(tab, {action:'restore', faviconHref: faviconHref});

      // Update pattern to restored title and persist
      const refreshed = await getCurrentTab();
      if(refreshed){ newtitleEl.value = refreshed.title || ''; chrome.storage.local.set({pattern: newtitleEl.value}); }
      // Reset checkboxes to defaults and save to storage (don't persist locked to top-level storage)
      if(exactMatchEl) exactMatchEl.checked = true; // default is checked
      if(lockedEl) lockedEl.checked = false; // default is unchecked
      await chrome.storage.local.set({exactMatch: true});
      // Reset source to URL (default)
      $('source').value = 'url';
      chrome.storage.local.set({source: 'url'});
      // refresh popup favicon preview
      importFavicon();
      // Clear the match status indicator
      const statusEl = $('matchStatus');
      if(statusEl) statusEl.classList.add('hidden');
      // Clear matchedRule so updateMatchField works correctly
      matchedRule = null;
      matchedRuleId = null;
      updateMatchField();
      $('info').textContent = 'Restored and rule removed ↺';
      // notify background to reapply rules
      chrome.runtime.sendMessage({action:'applyRulesToAll'});
      // clear any per-tab lock for this tab
      try{ chrome.runtime.sendMessage({action:'clearLock', tabId: tab.id}); }catch(e){}
    }catch(e){ console.error('restore failed:', e); $('info').textContent = 'Restore failed ❌'; }
  });

  $('manageRules').addEventListener('click', ()=>{ chrome.runtime.openOptionsPage(); });

});
