(async function(){
  const root = document.getElementById('root') || (function(){ const d=document.createElement('div'); d.id='root'; document.body.appendChild(d); return d; })();
  root.innerHTML = '';
  const wrap = document.createElement('div'); wrap.className='stage';
  wrap.innerHTML = `<div class='big'>Aura Clash — Choose Mode</div><div class='small muted'>Select how you want to play</div>`;
  const btns = document.createElement('div'); btns.className='controls';
  const passBtn = document.createElement('button'); passBtn.textContent = 'Pass & Play (local)';
  const onlineBtn = document.createElement('button'); onlineBtn.textContent = 'Online (lobby)';
  btns.appendChild(passBtn); btns.appendChild(onlineBtn);
  wrap.appendChild(btns);
  root.appendChild(wrap);

  passBtn.onclick = async () => {
    const mod = await import('./passplay.js');
    if(mod && typeof mod.start === 'function') mod.start();
    else if(mod && typeof mod.default === 'function') mod.default();
    else alert('Pass & Play module failed to load.');
  };

  onlineBtn.onclick = async () => {
    // placeholder for future online client
    const mod = await import('./online/index.js').catch(()=>null);
    if(mod && typeof mod.startOnline === 'function') mod.startOnline();
    else alert('Online mode not implemented yet.');
  };
})();