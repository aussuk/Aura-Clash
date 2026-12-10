export function start(){
  const GRID = 4;
  const TYPES = ['empty','treasure','trap'];

  function createGrid(){
    return Array.from({length:GRID},()=>
      Array.from({length:GRID},()=>({type:'empty'})));
  }
  function createHidden(){
    return Array.from({length:GRID},()=>
      Array.from({length:GRID},()=>({revealed:false,type:null})));
  }
  function createVisited(){
    return Array.from({length:GRID},()=>
      Array.from({length:GRID},()=> -1));
  }

  const state = {
    phase: 'p1_setup', // p1_setup -> p2_setup -> p1_start -> p2_start -> play
    players: {
      1: { grid: createGrid(), exit:null, start:null, pos:null, score:0, revealed:createHidden(), exitMode:false, log: [], lastVisited:createVisited(), _turnInit:false, _actionTaken:false, prevPos: null, exitHighlight: null, turns: 0, _startChosen:false },
      2: { grid: createGrid(), exit:null, start:null, pos:null, score:0, revealed:createHidden(), exitMode:false, log: [], lastVisited:createVisited(), _turnInit:false, _actionTaken:false, prevPos: null, exitHighlight: null, turns: 0, _startChosen:false }
    },
    activePlayer: 1,
    turnMoved: false,
    gameOver: false,
    winner: null
  };

  let selectingExit={1:false,2:false};
  const root = document.getElementById('root');
  render();

  function render(){
    root.innerHTML='';
    if(state.gameOver) return renderGameOver();
    if(state.phase==='p1_setup') renderSetup(1);
    else if(state.phase==='p2_setup') renderSetup(2);
    else if(state.phase==='p1_start') renderStart(1);
    else if(state.phase==='p2_start') renderStart(2);
    else if(state.phase==='play') renderPlay();
  }

  function renderSetup(player){
    const p=state.players[player];
    const wrap=document.createElement('div'); wrap.className='stage';
    wrap.innerHTML=`<div class='big'>Player ${player} — Setup</div>`;
    const grid=document.createElement('div'); grid.className='grid'; grid.style.gridTemplateColumns=`repeat(${GRID},56px)`;
    for(let r=0;r<GRID;r++) for(let c=0;c<GRID;c++){
      const cell=document.createElement('div'); const tile=p.grid[r][c];
      cell.className='cell '+tile.type + (p.exit&&p.exit[0]===r&&p.exit[1]===c?' exit':'');
      cell.textContent = p.exit&&p.exit[0]===r&&p.exit[1]===c ? 'E' : tile.type==='treasure' ? '+' : tile.type==='trap' ? '×' : '';
      cell.onclick=()=>{
        if(selectingExit[player]){ p.exit=[r,c]; render(); return; }
        const idx=TYPES.indexOf(tile.type); tile.type=TYPES[(idx+1)%TYPES.length]; render();
      };
      grid.appendChild(cell);
    }
    wrap.appendChild(grid);

    const controls=document.createElement('div'); controls.className='controls';
    const exitBtn=document.createElement('button'); exitBtn.textContent = 'Select Exit: ' + (selectingExit[player] ? 'ON' : 'OFF');
    exitBtn.onclick=()=>{ selectingExit[player]=!selectingExit[player]; render(); };
    controls.appendChild(exitBtn);

    const done=document.createElement('button'); done.textContent='Done'; done.onclick=()=>{
      if(!p.exit){ alert('Select an exit first'); return; }
      if(player===1){ state.phase = 'p2_setup'; }
      else { state.phase = 'p1_start'; renderPassScreen(1, {label:'Player 1 — Ready to start', onContinue: () => render()}); return; }
      render();
    };
    controls.appendChild(done);

    wrap.appendChild(controls);
    root.appendChild(wrap);
  }

  function renderStart(player){
    const wrap=document.createElement('div'); wrap.className='stage';
    wrap.innerHTML=`<div class='big'>Player ${player} — Choose Start</div>`;
    const p = state.players[player];
    const grid=document.createElement('div'); grid.className='grid'; grid.style.gridTemplateColumns=`repeat(${GRID},56px)`;
    for(let r=0;r<GRID;r++) for(let c=0;c<GRID;c++){
      const cell=document.createElement('div'); cell.className='cell empty';
      const isStart = p.start && p.start[0]===r && p.start[1]===c;
      cell.textContent = isStart ? 'START' : '';
      cell.onclick = () => {
        p.start = [r,c];
        p.pos = [r,c];
        const op = player===1 ? 2 : 1;
        const oppTile = state.players[op].grid[r][c];
        p.revealed[r][c] = { revealed: true, type: oppTile.type };
        p._startChosen = true;
        render();
      };
      grid.appendChild(cell);
    }
    wrap.appendChild(grid);

    const controls = document.createElement('div'); controls.className='controls';
    const done = document.createElement('button'); done.textContent = 'Done';
    done.onclick = () => {
      if(!p._startChosen){ alert('Choose a starting tile'); return; }
      if(player===1){ state.phase = 'p2_start'; renderPassScreen(2, {label:'Player 2 — Choose Start', onContinue: () => render()}); return; }
      else { state.phase = 'play'; state.activePlayer = 1; state.turnMoved = false; renderPassScreen(1, {label:`Player 1 — Your turn`, onContinue: () => render()}); return; }
    };
    controls.appendChild(done);
    wrap.appendChild(controls);
    root.appendChild(wrap);
  }

  function renderPlay(){
    const ap = state.activePlayer; const op = ap===1 ? 2 : 1;
    const p = state.players[ap]; const o = state.players[op];

    if(!p._turnInit){ p.turns++; p._turnInit = true; p._actionTaken = false; }

    const wrap = document.createElement('div'); wrap.className = 'stage';
    wrap.innerHTML = `<div class='big'>Player ${ap} Turn — Score: ${p.score}</div>`;

    const boards = document.createElement('div'); boards.className = 'board-wrap';

    // Opponent walking grid (left)
    const movePanel = document.createElement('div'); movePanel.className = 'panel';
    movePanel.innerHTML = `<div class='small muted'>Walking Grid (Opponent map)</div>`;
    const moveGrid = document.createElement('div'); moveGrid.className = 'grid'; moveGrid.style.gridTemplateColumns = `repeat(${GRID},56px)`;
    for(let r=0;r<GRID;r++) for(let c=0;c<GRID;c++){
      const cell = document.createElement('div'); const rev = p.revealed[r][c]; const isHere = p.pos && p.pos[0]===r && p.pos[1]===c;
      cell.className = 'cell empty';
      if(p.exitHighlight && p.exitHighlight[0]===r && p.exitHighlight[1]===c) cell.classList.add('exit');
      if(rev.revealed) cell.classList.add('reveal', rev.type);
      if(isHere) cell.textContent = 'YOU';
      else if(rev.revealed) cell.textContent = rev.type==='treasure' ? '+' : rev.type==='trap' ? '×' : '';
      else cell.textContent = '?';
      cell.style.opacity = isLegalMove(ap,r,c) && !state.turnMoved ? 1 : 0.3;
      cell.onclick = () => {
        if(state.turnMoved) return;
        if(!isLegalMove(ap,r,c) && !(p.exitMode && o.exit && r===o.exit[0] && c===o.exit[1])) return;
        performMove(ap, r, c);
      };
      moveGrid.appendChild(cell);
    }
    movePanel.appendChild(moveGrid);
    boards.appendChild(movePanel);

    // Your grid (right)
    const ownPanel = document.createElement('div'); ownPanel.className = 'panel';
    ownPanel.innerHTML = `<div class='small muted'>Your Grid</div>`;
    const ownGrid = document.createElement('div'); ownGrid.className = 'grid'; ownGrid.style.gridTemplateColumns = `repeat(${GRID},56px)`;
    for(let r=0;r<GRID;r++) for(let c=0;c<GRID;c++){
      const cell = document.createElement('div'); const tile = p.grid[r][c];
      cell.className = 'cell ' + tile.type + (p.exit && p.exit[0]===r && p.exit[1]===c ? ' exit' : '');
      cell.textContent = p.pos && p.pos[0]===r && p.pos[1]===c ? 'YOU' : (tile.type==='treasure'?'+': tile.type==='trap'?'×':'');
      ownGrid.appendChild(cell);
    }
    ownPanel.appendChild(ownGrid);
    boards.appendChild(ownPanel);

    wrap.appendChild(boards);

    // Actions
    const actions = document.createElement('div'); actions.className = 'controls';
    const exitBtn = document.createElement('button'); exitBtn.textContent = p.exitMode ? 'Leave Map: ON' : 'Leave Map: OFF';
    exitBtn.onclick = () => { p.exitMode = !p.exitMode; exitBtn.textContent = p.exitMode ? 'Leave Map: ON' : 'Leave Map: OFF'; };
    actions.appendChild(exitBtn);

    const searchBtn = document.createElement('button'); searchBtn.textContent = 'Search Exit';
    searchBtn.onclick = () => {
      if(state.turnMoved || !p.pos) return;
      const [r,c] = p.pos;
      const checks = [[r,c],[r+1,c],[r-1,c],[r,c+1],[r,c-1]].filter(([rr,cc])=> rr>=0 && cc>=0 && rr<GRID && cc<GRID);
      let found = false;
      for(const [rr,cc] of checks){
        if(o.exit && o.exit[0]===rr && o.exit[1]===cc){ found = true; p.exitHighlight = [rr, cc]; p.log.push({ text: `Exit detected on (${rr+1},${cc+1})`, value: 0 }); break; }
      }
      if(!found){ p.exitHighlight = null; p.log.push({ text: 'No exit nearby', value: 0 }); }
      p._actionTaken = true; state.turnMoved = true; render();
    };
    actions.appendChild(searchBtn);

    const endBtn = document.createElement('button'); endBtn.textContent = 'End Turn';
    endBtn.onclick = ()=>{
      if(!p._actionTaken){ alert("You must move, search, or exit before ending turn."); return; }
      p._turnInit = false; state.activePlayer = op; state.turnMoved = false;
      renderPassScreen(op, {label:`Player ${op} — Your turn`, onContinue: () => render()});
    };
    actions.appendChild(endBtn);
    wrap.appendChild(actions);

    // Log
    const logBox = document.createElement('div'); logBox.className = 'log';
    logBox.innerHTML = p.log.slice().reverse().map(entry=>{
      let color = '#94a3b8';
      if(entry.value>0) color='#10b981';
      else if(entry.value<0) color='#ef4444';
      return `<div style="color:${color}">${entry.text}</div>`;
    }).join('');
    wrap.appendChild(logBox);

    root.appendChild(wrap);
  }

  function isLegalMove(player,r,c){
    const p = state.players[player];
    if(!p.pos) return true;
    const [pr,pc] = p.pos; const dr = Math.abs(pr-r); const dc = Math.abs(pc-c);
    if(!(dr<=1 && dc<=1 && !(dr===0 && dc===0))) return false;
    if(p.prevPos && p.prevPos[0] === r && p.prevPos[1] === c) return false;
    return true;
  }

  function performMove(player,r,c){
    const op = player===1?2:1; const p = state.players[player]; const o = state.players[op];
    const alreadyHere = p.pos && p.pos[0]===r && p.pos[1]===c;
    if(!alreadyHere){ p.prevPos = p.pos; p.pos = [r,c]; }

    if(p.exitMode && o.exit && o.exit[0]===r && o.exit[1]===c){
      if(!alreadyHere){
        const myTile = p.grid[r][c]; const oppTile = o.grid[r][c];
        const total = tileValue(myTile) + tileValue(oppTile);
        p.score += total; p.lastVisited[r][c] = p.turns;
        const myLabel = myTile.type==='treasure'? 'Treasure' : myTile.type==='trap' ? 'Trap' : 'Empty';
        const oppLabel = oppTile.type==='treasure'? 'Treasure' : oppTile.type==='trap' ? 'Trap' : 'Empty';
        const sign = total>0?'+':total<0?'−':'';
        const pointWord = Math.abs(total)===1?'point':'points';
        p.log.push({ text: `EXIT → ${myLabel} + ${oppLabel} (${sign}${Math.abs(total)} ${pointWord}) — Total: ${p.score}`, value: total });
      } else {
        p.log.push({ text: `EXIT — No additional points (already on tile)`, value: 0 });
      }
      p._actionTaken = true; state.gameOver = true;
      const p1 = state.players[1]; const p2 = state.players[2];
      if(p1.score > p2.score) state.winner = 1;
      else if(p2.score > p1.score) state.winner = 2;
      else state.winner = player;
      render(); return;
    }

    const oppTile = o.grid[r][c]; p.revealed[r][c] = {revealed:true,type:oppTile.type};
    const myTile = p.grid[r][c]; const total = tileValue(myTile) + tileValue(oppTile);
    p.score += total; p.lastVisited[r][c] = p.turns;
    const myLabel = myTile.type==='treasure'? 'Treasure' : myTile.type==='trap' ? 'Trap' : 'Empty';
    const oppLabel = oppTile.type==='treasure'? 'Treasure' : oppTile.type==='trap' ? 'Trap' : 'Empty';
    const sign = total>0?'+':total<0?'−':'';
    const pointWord = Math.abs(total)===1?'point':'points';
    p.log.push({ text: `${myLabel} + ${oppLabel} (${sign}${Math.abs(total)} ${pointWord}) — Total: ${p.score}`, value: total });
    p._actionTaken = true; state.turnMoved = true; render();
  }

  function renderPassScreen(nextPlayer, opts = {}){
    root.innerHTML = '';
    const wrap = document.createElement('div'); wrap.className = 'pass-screen';
    const label = opts.label || `Player ${nextPlayer}, it's your turn`;
    wrap.innerHTML = `<div class='big'>${label}</div><div class='small muted'>Press continue when ready</div>`;
    const btn = document.createElement('button'); btn.textContent = opts.startLabel || 'Continue';
    btn.onclick = () => { if(typeof opts.onContinue === 'function') opts.onContinue(); else render(); };
    wrap.appendChild(btn); root.appendChild(wrap);
  }

  function renderGameOver(){
    const p1 = state.players[1]; const p2 = state.players[2];
    const wrap = document.createElement('div'); wrap.className = 'stage';
    wrap.innerHTML = `<div class='big'>Game Over</div><div class='small'>Player ${state.winner} wins!</div>`;
    const boards = document.createElement('div'); boards.className = 'board-wrap';
    [p1,p2].forEach((pl,idx)=>{
      const panel = document.createElement('div'); panel.className = 'panel';
      panel.innerHTML = `<div class='small muted'>Player ${idx+1} Grid — Score: ${pl.score}</div>`;
      const grid = document.createElement('div'); grid.className = 'grid'; grid.style.gridTemplateColumns = `repeat(${GRID},56px)`;
      for(let r=0;r<GRID;r++) for(let c=0;c<GRID;c++){
        const cell = document.createElement('div'); const tile = pl.grid[r][c];
        cell.className = 'cell ' + tile.type; cell.textContent = tile.type==='treasure'?'+': tile.type==='trap'?'×':'';
        grid.appendChild(cell);
      }
      panel.appendChild(grid); boards.appendChild(panel);
    });
    wrap.appendChild(boards); root.appendChild(wrap);
  }

  function tileValue(tile){ if(tile.type==='treasure') return 1; if(tile.type==='trap') return -1; return 0; }
}