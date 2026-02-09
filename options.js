function createRuleElement(rule){
  const tr = document.createElement('tr'); tr.className = 'rule'; tr.dataset.id = rule.id;

  const tdMatch = document.createElement('td');
  const match = document.createElement('input'); match.className='match'; match.placeholder='Match'; match.value = rule.match || ''; tdMatch.appendChild(match);

  const tdSource = document.createElement('td');
  const source = document.createElement('select'); source.innerHTML = `<option value=\"url\">URL</option><option value=\"title\">Title</option>`; source.value = rule.source || 'url'; tdSource.appendChild(source);

  const tdRename = document.createElement('td');
  const rename = document.createElement('input'); rename.className='rename'; rename.placeholder='Rename to...'; rename.value = rule.rename || ''; tdRename.appendChild(rename);

  const tdEmoji = document.createElement('td');
  const emojiContainer = document.createElement('div'); emojiContainer.style.display='flex'; emojiContainer.style.gap='4px'; emojiContainer.style.alignItems='center';
  const emojiPreview = document.createElement('div'); emojiPreview.className='emoji-cell-preview'; emojiPreview.textContent = rule.emoji || ''; emojiPreview.title = 'Click to select emoji';
  const clearEmojiBtn = document.createElement('button'); clearEmojiBtn.className='clear-emoji-btn'; clearEmojiBtn.textContent='×'; clearEmojiBtn.title='Clear emoji';
  clearEmojiBtn.addEventListener('click', async (e)=>{ e.stopPropagation(); emojiPreview.textContent = ''; await chrome.storage.local.set({rules:collectRules()}); });
  emojiContainer.appendChild(emojiPreview);
  emojiContainer.appendChild(clearEmojiBtn);
  tdEmoji.appendChild(emojiContainer);

  const tdExact = document.createElement('td'); tdExact.style.textAlign='center';
  const exact = document.createElement('input'); exact.type='checkbox'; exact.className='exact'; exact.checked = !!rule.exact; tdExact.appendChild(exact);

  const tdLock = document.createElement('td'); tdLock.style.textAlign='center';
  const locked = document.createElement('input'); locked.type='checkbox'; locked.className='locked'; locked.checked = !!rule.locked; tdLock.appendChild(locked);

  const tdAction = document.createElement('td');
  const remove = document.createElement('button'); remove.textContent='Remove'; remove.addEventListener('click', async ()=>{ tr.remove(); await chrome.storage.local.set({rules:collectRules()}); try{ chrome.runtime.sendMessage({action:'applyRulesToAll'}); chrome.runtime.sendMessage({action:'cleanupLocks'}); }catch(e){} }); tdAction.appendChild(remove);

  // immediate persist when fields change
  match.addEventListener('input', async ()=>{ await chrome.storage.local.set({rules:collectRules()}); });
  source.addEventListener('change', async ()=>{ await chrome.storage.local.set({rules:collectRules()}); });
  rename.addEventListener('input', async ()=>{ await chrome.storage.local.set({rules:collectRules()}); });
  locked.addEventListener('change', async ()=>{ await chrome.storage.local.set({rules:collectRules()}); try{ chrome.runtime.sendMessage({action:'applyRulesToAll'}); chrome.runtime.sendMessage({action:'cleanupLocks'}); }catch(e){} });
  exact.addEventListener('change', async ()=>{ await chrome.storage.local.set({rules:collectRules()}); });

  tr.appendChild(tdMatch); tr.appendChild(tdSource); tr.appendChild(tdRename); tr.appendChild(tdEmoji); tr.appendChild(tdExact); tr.appendChild(tdLock); tr.appendChild(tdAction);
  return tr;
} 

async function loadRules(){
  const s = await chrome.storage.local.get({rules:[]});
  const rules = s.rules || [];
  const container = document.getElementById('rules'); // tbody
  container.innerHTML = '';
  for(const r of rules){ if(r.emoji === '🔖') r.emoji = ''; container.appendChild(createRuleElement(r)); }
}

function collectRules(){
  const container = document.getElementById('rules');
  const rows = container.querySelectorAll('.rule');
  const rules = [];
  rows.forEach(r=>{
    rules.push({
      id: r.dataset.id || Date.now().toString()+Math.random().toString(36).slice(2),
      match: r.querySelector('input.match').value.trim(),
      source: r.querySelector('select').value,
      rename: r.querySelector('input.rename').value,
      emoji: (r.querySelector('.emoji-cell-preview') && r.querySelector('.emoji-cell-preview').textContent) ? r.querySelector('.emoji-cell-preview').textContent.trim() : '',
      locked: (r.querySelector('input.locked') && r.querySelector('input.locked').checked) ? true : false,
      exact: (r.querySelector('input.exact') && r.querySelector('input.exact').checked) ? true : false,
      anchor: (r.querySelector('input.anchor') && r.querySelector('input.anchor').value) ? r.querySelector('input.anchor').value.trim() : '',
      originalFavicon: (r.querySelector('input.originalFavicon') && r.querySelector('input.originalFavicon').value) ? r.querySelector('input.originalFavicon').value.trim() : ''
    });
  });
  return rules;
} 

document.addEventListener('DOMContentLoaded', async ()=>{
  await loadRules();
  async function persistRules(){
    const rules = collectRules();
    await chrome.storage.local.set({rules});
    const saveText = document.getElementById('save');
    saveText.textContent = 'Saved ✅';
    setTimeout(()=>{ saveText.textContent = 'Save ✅'; }, 1200);
  }

  document.getElementById('addRule').addEventListener('click', async ()=>{
    const r = {id: Date.now().toString(), match:'', source:'url', rename:''};
    document.getElementById('rules').appendChild(createRuleElement(r));
    // auto-persist so new rules are saved without requiring an explicit Save
    await persistRules();
    // notify background so locks/rules are applied immediately
    try{ chrome.runtime.sendMessage({action:'applyRulesToAll'}); chrome.runtime.sendMessage({action:'cleanupLocks'}); }catch(e){}
  });

  document.getElementById('save').addEventListener('click', async ()=>{
    await persistRules();
    try{ chrome.runtime.sendMessage({action:'applyRulesToAll'}); chrome.runtime.sendMessage({action:'cleanupLocks'}); }catch(e){}
  });

  document.getElementById('export').addEventListener('click', async ()=>{
    const s = await chrome.storage.local.get({rules:[]});
    const blob = new Blob([JSON.stringify(s.rules||[],null,2)],{type:'application/json'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = 'tab-renamer-rules.json'; a.click(); URL.revokeObjectURL(url);
  });

  document.getElementById('import').addEventListener('click', ()=>{
    const input = document.createElement('input'); input.type='file'; input.accept='.json';
    input.onchange = async ()=>{
      const file = input.files[0]; if(!file) return;
      const text = await file.text();
      try{
        const data = JSON.parse(text);
        if(Array.isArray(data)){
          await chrome.storage.local.set({rules:data});
          await loadRules();
          try{ chrome.runtime.sendMessage({action:'applyRulesToAll'}); chrome.runtime.sendMessage({action:'cleanupLocks'}); }catch(e){}
        }else{ alert('Invalid file'); }
      }catch(e){ alert('Import failed: '+e.message); }
    };
    input.click();
  });

  // -- Emoji Picker --
  const emojiPicker = document.getElementById('emojiPicker');
  const pickerGrid = document.getElementById('pickerGrid');
  const pickerCategorySelect = document.getElementById('pickerCategorySelect');
  const pickerSearch = document.getElementById('pickerSearch');
  const pickerClose = document.getElementById('pickerClose');
  let emojiData = null;
  let currentEmojiTarget = null; // track which rule's emoji preview is being edited

  async function loadEmojiData(){
    try{
      const res = await fetch(chrome.runtime.getURL('assets/emojis.json'));
      emojiData = await res.json();
      renderPickerCategories();
    }catch(e){}
  }

  function renderPickerCategories(){
    pickerCategorySelect.innerHTML = '<option value="">All</option>';
    Object.keys(emojiData).forEach((cat)=>{
      const opt = document.createElement('option'); opt.value = cat; opt.textContent = cat.replace(/_/g,' ');
      pickerCategorySelect.appendChild(opt);
    });
    pickerCategorySelect.value = '';
    pickerCategorySelect.onchange = ()=>{ renderPickerGrid(pickerCategorySelect.value || null); };
  }

  function renderPickerGrid(category){
    pickerGrid.innerHTML = '';
    const q = (pickerSearch.value||'').toLowerCase().trim();
    const cats = q ? Object.keys(emojiData) : (category ? [category] : Object.keys(emojiData));
    let list = [];
    cats.forEach(c=>{ list = list.concat(emojiData[c] || []) });
    if(q){ list = list.filter(e=> (e.character && (e.character.toLowerCase().includes(q) || e.character.includes(q))) || (e.shortcode && e.shortcode.toLowerCase().includes(q)) || (e.keywords && e.keywords.join(' ').toLowerCase().includes(q)) ); }
    list.forEach(e=>{
      const d = document.createElement('div'); d.className = 'picker-emoji'; d.textContent = e.character; d.title = e.shortcode || ''; 
      d.addEventListener('click', async ()=>{ 
        if(currentEmojiTarget){ 
          currentEmojiTarget.textContent = e.character; 
          await chrome.storage.local.set({rules:collectRules()}); 
        } 
        closePicker(); 
      }); 
      pickerGrid.appendChild(d);
    });
  }

  function openPicker(target){ currentEmojiTarget = target; emojiPicker.classList.remove('hidden'); pickerSearch.value = ''; if(emojiData) renderPickerGrid(); else loadEmojiData().then(()=>renderPickerGrid()); }
  function closePicker(){ emojiPicker.classList.add('hidden'); currentEmojiTarget = null; }

  // Event delegation for emoji preview clicks
  document.getElementById('rules').addEventListener('click', (e)=>{
    if(e.target.classList.contains('emoji-cell-preview')){
      e.stopPropagation();
      openPicker(e.target);
    }
  });

  pickerSearch.addEventListener('input', ()=>{ renderPickerGrid(pickerCategorySelect.value || null); });
  pickerClose.addEventListener('click', (e)=>{ e.stopPropagation(); closePicker(); });
  document.addEventListener('click', (e)=>{ if(!emojiPicker.contains(e.target)) closePicker(); });
  emojiPicker.addEventListener('click', (e)=>{ e.stopPropagation(); });
});
