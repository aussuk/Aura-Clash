export async function startOnline(){
  await loadSocketIoClient();
  const socket = io();
  const root = document.getElementById('root');

  // client state
  let currentView = 'lobby';
  let currentRoom = null;
  let currentRoomState = null;
  let myPlayerNum = null;
  let gamePhase = 'setup';
  let activePlayerOnServer = null;
  let onServerAction = null;

  // networked game state (populated when game starts)
  let netState = null;
  const GRID = 4;
  const TYPES = ['empty','treasure','trap'];

  // per-room persistent local setup (so re-renders keep your edits)
  let localGrid = null;
  let localExit = null;
  let iAmReady = false;

  // start-pick tracking
  let myPickedStart = false;

  // socket listeners
  socket.on('roomsList', (list) => { if(currentView === 'lobby') renderLobby(list); });
  socket.on('joined', ({ roomId, playerNum }) => { currentRoom = roomId; myPlayerNum = playerNum; iAmReady = false; localGrid = null; localExit = null; myPickedStart = false; socket.emit('listRooms'); renderRoom(); });
  socket.on('roomUpdate', (room) => { currentRoomState = room; if(currentView === 'room') renderRoom(); });
  socket.on('gameStarted', ({ activePlayer }) => { gamePhase = 'play'; activePlayerOnServer = activePlayer; initNetworkGame(); });
  socket.on('turnChanged', ({ activePlayer }) => { activePlayerOnServer = activePlayer; if(netState){ netState.activePlayer = activePlayer; renderNetworkGame(); } });
  socket.on('action', ({ playerNum, action }) => { if(typeof onServerAction === 'function') onServerAction({ playerNum, action }); });
  socket.on('opponentLeft', () => { alert('Opponent left — game ended.'); currentRoom = null; myPlayerNum = null; currentRoomState = null; currentView = 'lobby'; renderLobby(); });

  // initial
  renderLobby();
  socket.emit('listRooms');

  // -------- Lobby UI --------
  function renderLobby(list = []){
    currentView = 'lobby';
    root.innerHTML = '';
    const wrap = document.createElement('div'); wrap.className = 'stage';
    wrap.innerHTML = `<div class='big'>Online — Lobby</div><div class='small muted'>Select a room or create one</div>`;
    const controls = document.createElement('div'); controls.className = 'controls';
    const createBtn = document.createElement('button'); createBtn.textContent = 'Create Room';
    createBtn.onclick = () => {
      socket.emit('createRoom', (res) => {
        if(res && res.ok){ currentRoom = res.roomId; myPlayerNum = res.playerNum; iAmReady = false; localGrid = null; localExit = null; myPickedStart = false; renderRoom(); }
        else alert('Failed to create room');
      });
    };
    controls.appendChild(createBtn);
    wrap.appendChild(controls);

    const listWrap = document.createElement('div'); listWrap.className = 'panel';
    listWrap.innerHTML = `<div class='small muted'>Available Rooms</div>`;
    const ul = document.createElement('div'); ul.className = 'log';
    (list || []).forEach(r => {
      const row = document.createElement('div');
      row.style.display = 'flex'; row.style.justifyContent = 'space-between'; row.style.alignItems = 'center';
      row.innerHTML = `<div>Room ${r.roomId} — players: ${r.players} — ${r.phase}</div>`;
      const joinBtn = document.createElement('button'); joinBtn.textContent = 'Join';
      joinBtn.onclick = () => {
        socket.emit('joinRoom', { roomId: r.roomId }, (res) => {
          if(res && res.ok){ currentRoom = r.roomId; myPlayerNum = res.playerNum; iAmReady = false; localGrid = null; localExit = null; myPickedStart = false; renderRoom(); }
          else { alert('Could not join room: ' + (res && res.reason)); socket.emit('listRooms'); }
        });
      };
      row.appendChild(joinBtn);
      ul.appendChild(row);
    });
    listWrap.appendChild(ul);
    wrap.appendChild(listWrap);
    root.appendChild(wrap);
  }

  // -------- Room / Setup UI (Ready only) --------
  function renderRoom(){
    currentView = 'room';
    root.innerHTML = '';

    // if server moved to play phase, go straight to network init (prevents stuck editing UI)
    if(currentRoomState && currentRoomState.phase === 'play'){
      iAmReady = !!(currentRoomState.players && currentRoomState.players[myPlayerNum] && currentRoomState.players[myPlayerNum].ready);
      initNetworkGame();
      return;
    }

    const room = currentRoomState || { players: {} };
    const wrap = document.createElement('div'); wrap.className = 'stage';
    wrap.innerHTML = `<div class='big'>Room ${currentRoom} — You: Player ${myPlayerNum || '?'}</div>`;
    const status = document.createElement('div'); status.className = 'small muted';
    const p1 = (currentRoomState && currentRoomState.players && currentRoomState.players[1]) ? 'connected' : 'empty';
    const p2 = (currentRoomState && currentRoomState.players && currentRoomState.players[2]) ? 'connected' : 'empty';
    status.textContent = `Player1: ${p1} — Player2: ${p2} — Phase: ${currentRoomState ? currentRoomState.phase : 'setup'}`;
    wrap.appendChild(status);

    // Setup editor: initialize persistent localGrid/localExit once
    if(!localGrid){
      localGrid = Array.from({length:GRID}, ()=> Array.from({length:GRID}, ()=> ({ type:'empty' })));
    }

    const setupPanel = document.createElement('div'); setupPanel.className = 'panel';
    setupPanel.innerHTML = `<div class='small muted'>Setup</div>`;

    const gridEl = document.createElement('div'); gridEl.className = 'grid'; gridEl.style.gridTemplateColumns = `repeat(${GRID},56px)`;
    function redrawGrid(){
      gridEl.innerHTML = '';
      for(let r=0;r<GRID;r++) for(let c=0;c<GRID;c++){
        const tile = localGrid[r][c];
        const cell = document.createElement('div');
        cell.className = 'cell ' + tile.type + (localExit && localExit[0]===r && localExit[1]===c ? ' exit' : '');
        cell.textContent = localExit && localExit[0]===r && localExit[1]===c ? 'E' : (tile.type==='treasure' ? '+' : tile.type==='trap' ? '×' : '');
        // disable editing after I clicked Ready
        if(!iAmReady){
          cell.onclick = () => { const idx = TYPES.indexOf(tile.type); tile.type = TYPES[(idx+1)%TYPES.length]; redrawGrid(); };
          cell.oncontextmenu = (e) => { e.preventDefault(); localExit = [r,c]; redrawGrid(); };
        } else {
          cell.onclick = null;
          cell.oncontextmenu = null;
        }
        gridEl.appendChild(cell);
      }
    }
    redrawGrid();
    setupPanel.appendChild(gridEl);

    const controls = document.createElement('div'); controls.className = 'controls';
    const readyBtn = document.createElement('button');
    const other = (myPlayerNum===1?2:1);
    const otherReady = !!(currentRoomState && currentRoomState.players && currentRoomState.players[other] && currentRoomState.players[other].ready);
    // button text/disabled state changes when you clicked ready
    readyBtn.textContent = iAmReady ? 'Waiting for opponent...' : 'Ready';
    readyBtn.disabled = iAmReady;
    readyBtn.onclick = () => {
      if(!localExit){ alert('Choose an exit (right-click) before Ready.'); return; }
      const setup = { grid: localGrid, exit: localExit };
      socket.emit('updateSetup', { roomId: currentRoom, playerNum: myPlayerNum, setup });
      socket.emit('playerReady', { roomId: currentRoom, playerNum: myPlayerNum, ready: true });
      iAmReady = true;
      renderRoom();
    };
    controls.appendChild(readyBtn);

    // show waiting message if this player is ready but other is not
    if(iAmReady && !otherReady){
      const waiting = document.createElement('div'); waiting.className = 'small muted';
      waiting.style.margin = '8px 0';
      waiting.textContent = 'Waiting for the other player to finish their setup...';
      setupPanel.appendChild(waiting);
    }

    const leaveBtn = document.createElement('button'); leaveBtn.textContent = 'Leave Room';
    leaveBtn.onclick = () => {
      socket.emit('leaveRoom', { roomId: currentRoom, playerNum: myPlayerNum });
      currentRoom = null; myPlayerNum = null; currentRoomState = null; iAmReady = false; localGrid = null; localExit = null; myPickedStart = false;
      renderLobby();
    };
    controls.appendChild(leaveBtn);

    setupPanel.appendChild(controls);
    wrap.appendChild(setupPanel);

    // small hint: right click to set exit
    const hint = document.createElement('div'); hint.className = 'small muted';
    hint.style.marginTop = '8px';
    hint.textContent = 'Tip: Right‑click a tile to set it as your Exit (E).';
    wrap.appendChild(hint);

    root.appendChild(wrap);
  }

  // -------- Networked game initialization & runtime (reuses pass&play logic) --------
  function initNetworkGame(){
    myPickedStart = false;
    // when server sets phase to play, ensure we refresh stored setups from server
    if(!currentRoomState || !currentRoomState.players) {
      root.innerHTML = `<div class='stage'><div class='big'>Waiting for players...</div></div>`; return;
    }
    const p1 = currentRoomState.players[1] && currentRoomState.players[1].setup;
    const p2 = currentRoomState.players[2] && currentRoomState.players[2].setup;
    if(!p1 || !p2){
      root.innerHTML = `<div class='stage'><div class='big'>Waiting for both setups...</div></div>`; return;
    }

    netState = {
      activePlayer: currentRoomState.activePlayer || 1,
      gameOver: false,
      winner: null,
      players: {
        1: { grid: JSON.parse(JSON.stringify(p1.grid)), exit: p1.exit, pos: null, revealed: createHidden(), score:0, log:[], prevPos:null, turns:0, _turnInit:false, _actionTaken:false, exitMode:false },
        2: { grid: JSON.parse(JSON.stringify(p2.grid)), exit: p2.exit, pos: null, revealed: createHidden(), score:0, log:[], prevPos:null, turns:0, _turnInit:false, _actionTaken:false, exitMode:false }
      }
    };

    // when server relays actions, apply them
    onServerAction = ({ playerNum, action }) => {
      if(!netState) return;
      if(action.type === 'move') applyRemoteMove(playerNum, action.payload.r, action.payload.c);
      else if(action.type === 'search') applyRemoteSearch(playerNum);
      else if(action.type === 'endTurn') { netState.players[playerNum]._turnInit = false; netState.activePlayer = (netState.activePlayer===1?2:1); renderNetworkGame(); }
      else if(action.type === 'exit') { /* handled in move */ }
      else if(action.type === 'start') applyRemoteStart(playerNum, action.payload.r, action.payload.c);
    };

    // show start picker for both players
    renderNetworkStartPicker();
  }

  function renderNetworkStartPicker(){
    // keep myPickedStart state; re-render after picking to show START marker
    root.innerHTML = '';
    const wrap = document.createElement('div'); wrap.className = 'stage';
    wrap.innerHTML = `<div class='big'>Choose Start</div><div class='small muted'>Pick a start tile (both players pick simultaneously)</div>`;
    const row = document.createElement('div'); row.className = 'two-col';

    const pickPanel = document.createElement('div'); pickPanel.className = 'panel';
    pickPanel.innerHTML = `<div class='small muted'>Choose start tile</div>`;
    const gridEl = document.createElement('div'); gridEl.className = 'grid'; gridEl.style.gridTemplateColumns = `repeat(${GRID},56px)`;
    const meGrid = netState.players[myPlayerNum].grid;
    for(let r=0;r<GRID;r++) for(let c=0;c<GRID;c++){
      const cell = document.createElement('div'); cell.className = 'cell ' + meGrid[r][c].type;
      const isStart = netState.players[myPlayerNum].pos && netState.players[myPlayerNum].pos[0]===r && netState.players[myPlayerNum].pos[1]===c;
      cell.textContent = isStart ? 'START' : (meGrid[r][c].type==='treasure'?'+': meGrid[r][c].type==='trap'?'×':'');
      cell.onclick = () => {
        // set our start locally, keep UI here and enable Done button
        netState.players[myPlayerNum].pos = [r,c];
        const other = (myPlayerNum===1?2:1);
        const oppTile = netState.players[other].grid[r][c];
        netState.players[myPlayerNum].revealed[r][c] = { revealed:true, type: oppTile.type };
        myPickedStart = true;
        // notify server (server accepts start actions even if not active player)
        socket.emit('action', { roomId: currentRoom, playerNum: myPlayerNum, action: { type:'start', payload:{ r,c } } });
        // re-render picker so START marker remains visible and Done becomes enabled
        renderNetworkStartPicker();
      };
      gridEl.appendChild(cell);
    }
    pickPanel.appendChild(gridEl);
    row.appendChild(pickPanel);

    const infoPanel = document.createElement('div'); infoPanel.className = 'panel';
    const other = (myPlayerNum===1?2:1);
    const otherPos = netState.players[other].pos;
    infoPanel.innerHTML = `<div class='small muted'>Opponent</div><div class='small muted'>Start chosen: ${otherPos ? `${otherPos[0]+1},${otherPos[1]+1}` : 'no'}</div>`;
    row.appendChild(infoPanel);

    wrap.appendChild(row);

    const controls = document.createElement('div'); controls.className = 'controls';
    // Done button like pass&play
    const doneBtn = document.createElement('button'); doneBtn.textContent = 'Done';
    doneBtn.disabled = !myPickedStart;
    doneBtn.onclick = () => {
      if(!myPickedStart) return;
      // if both players already picked start, go straight to game
      if(netState.players[1].pos && netState.players[2].pos){
        renderNetworkGame();
      } else {
        // show waiting screen until opponent picks
        renderStartWaiting();
      }
    };
    controls.appendChild(doneBtn);

    // allow manual continue (keeps behavior similar to previous Continue)
    const continueBtn = document.createElement('button'); continueBtn.textContent = 'Continue';
    continueBtn.onclick = () => {
      if(netState.players[1].pos && netState.players[2].pos) renderNetworkGame();
      else if(myPickedStart) renderStartWaiting();
      else if(confirm('Opponent has not chosen start yet. Continue anyway?')) renderNetworkGame();
    };
    controls.appendChild(continueBtn);

    wrap.appendChild(controls);
    root.appendChild(wrap);
  }

  function renderStartWaiting(){
    root.innerHTML = '';
    const wrap = document.createElement('div'); wrap.className = 'stage';
    wrap.innerHTML = `<div class='big'>Waiting for Opponent</div><div class='small muted'>You chose your start — waiting for the other player to pick theirs.</div>`;
    const row = document.createElement('div'); row.className = 'two-col';

    // show your grid with START marker
    const myPanel = document.createElement('div'); myPanel.className = 'panel';
    myPanel.innerHTML = `<div class='small muted'>Your Start</div>`;
    const myGridEl = document.createElement('div'); myGridEl.className = 'grid'; myGridEl.style.gridTemplateColumns = `repeat(${GRID},56px)`;
    const myG = netState.players[myPlayerNum].grid;
    for(let r=0;r<GRID;r++) for(let c=0;c<GRID;c++){
      const cell = document.createElement('div');
      const isStart = netState.players[myPlayerNum].pos && netState.players[myPlayerNum].pos[0]===r && netState.players[myPlayerNum].pos[1]===c;
      cell.className = 'cell ' + myG[r][c].type + (isStart ? ' start' : '');
      cell.textContent = isStart ? 'START' : (myG[r][c].type==='treasure'?'+': myG[r][c].type==='trap'?'×':'');
      myGridEl.appendChild(cell);
    }
    myPanel.appendChild(myGridEl);
    row.appendChild(myPanel);

    // show opponent info
    const otherPanel = document.createElement('div'); otherPanel.className = 'panel';
    const other = (myPlayerNum===1?2:1);
    const otherPos = netState.players[other].pos;
    otherPanel.innerHTML = `<div class='small muted'>Opponent</div><div class='small muted'>Start chosen: ${otherPos ? `${otherPos[0]+1},${otherPos[1]+1}` : 'no'}</div>`;
    row.appendChild(otherPanel);

    wrap.appendChild(row);
    root.appendChild(wrap);
  }

  function renderNetworkGame(){
    root.innerHTML = '';
    const ap = netState.activePlayer;
    const op = ap===1?2:1;
    const p = netState.players[ap];
    const self = netState.players[myPlayerNum];

    const wrap = document.createElement('div'); wrap.className = 'stage';
    wrap.innerHTML = `<div class='big'>Room ${currentRoom} — You: Player ${myPlayerNum} — Score P1:${netState.players[1].score} P2:${netState.players[2].score}</div>`;

    const boards = document.createElement('div'); boards.className = 'board-wrap';

    // Opponent walking grid
    const movePanel = document.createElement('div'); movePanel.className = 'panel';
    movePanel.innerHTML = `<div class='small muted'>Walking Grid (Opponent map)</div>`;
    const moveGrid = document.createElement('div'); moveGrid.className = 'grid'; moveGrid.style.gridTemplateColumns = `repeat(${GRID},56px)`;
    for(let r=0;r<GRID;r++) for(let c=0;c<GRID;c++){
      const rev = p.revealed[r][c];
      const isHere = p.pos && p.pos[0]===r && p.pos[1]===c;
      const cell = document.createElement('div');
      cell.className = 'cell empty';
      if(p.exitMode && netState.players[op].exit && netState.players[op].exit[0]===r && netState.players[op].exit[1]===c) cell.classList.add('exit');
      if(rev.revealed) cell.classList.add('reveal', rev.type);
      cell.textContent = isHere ? 'YOU' : (rev.revealed ? (rev.type==='treasure'?'+': rev.type==='trap'?'×':'') : '?');

      const clickable = (myPlayerNum === ap) && (netState.activePlayer === myPlayerNum) && !netState.gameOver;
      cell.style.opacity = clickable ? 1 : 0.35;
      cell.onclick = () => {
        if(!clickable) return;
        if(!isLegalMoveLocal(ap, r, c)) return;
        socket.emit('action', { roomId: currentRoom, playerNum: myPlayerNum, action: { type:'move', payload:{ r, c } } });
      };
      moveGrid.appendChild(cell);
    }
    movePanel.appendChild(moveGrid);
    boards.appendChild(movePanel);

    // Your grid
    const ownPanel = document.createElement('div'); ownPanel.className = 'panel';
    ownPanel.innerHTML = `<div class='small muted'>Your Grid</div>`;
    const ownGrid = document.createElement('div'); ownGrid.className = 'grid'; ownGrid.style.gridTemplateColumns = `repeat(${GRID},56px)`;
    const myGrid = self.grid;
    for(let r=0;r<GRID;r++) for(let c=0;c<GRID;c++){
      const tile = myGrid[r][c];
      const cell = document.createElement('div');
      cell.className = 'cell ' + tile.type + (self.exit && self.exit[0]===r && self.exit[1]===c ? ' exit' : '');
      cell.textContent = (self.pos && self.pos[0]===r && self.pos[1]===c) ? 'YOU' : (tile.type==='treasure'?'+': tile.type==='trap'?'×':'');
      ownGrid.appendChild(cell);
    }
    ownPanel.appendChild(ownGrid);
    boards.appendChild(ownPanel);

    wrap.appendChild(boards);

    // Actions
    const actions = document.createElement('div'); actions.className = 'controls';
    const exitBtn = document.createElement('button'); exitBtn.textContent = self.exitMode ? 'Leave Map: ON' : 'Leave Map: OFF';
    exitBtn.onclick = () => { if(myPlayerNum !== netState.activePlayer) return; self.exitMode = !self.exitMode; renderNetworkGame(); };
    actions.appendChild(exitBtn);

    const searchBtn = document.createElement('button'); searchBtn.textContent = 'Search Exit';
    searchBtn.onclick = () => { if(myPlayerNum !== netState.activePlayer) return; socket.emit('action', { roomId: currentRoom, playerNum: myPlayerNum, action: { type:'search', payload:{} } }); };
    actions.appendChild(searchBtn);

    const endBtn = document.createElement('button'); endBtn.textContent = 'End Turn';
    endBtn.onclick = () => { if(myPlayerNum !== netState.activePlayer) return; socket.emit('action', { roomId: currentRoom, playerNum: myPlayerNum, action: { type:'endTurn', payload:{} } }); };
    actions.appendChild(endBtn);

    wrap.appendChild(actions);

    // Log
    const logBox = document.createElement('div'); logBox.className = 'log';
    logBox.innerHTML = self.log.slice().reverse().map(entry=>{
      let color = '#94a3b8';
      if(entry.value>0) color='#10b981';
      else if(entry.value<0) color='#ef4444';
      return `<div style="color:${color}">${entry.text}</div>`;
    }).join('');
    wrap.appendChild(logBox);

    root.appendChild(wrap);
  }

  // helpers
  function createHidden(){ return Array.from({length:GRID}, ()=> Array.from({length:GRID}, ()=> ({ revealed:false, type:null }))); }

  function isLegalMoveLocal(player, r, c){
    const p = netState.players[player];
    if(!p.pos) return true;
    const [pr,pc] = p.pos; const dr = Math.abs(pr-r); const dc = Math.abs(pc-c);
    if(!(dr<=1 && dc<=1 && !(dr===0 && dc===0))) return false;
    if(p.prevPos && p.prevPos[0] === r && p.prevPos[1] === c) return false;
    return true;
  }

  function applyRemoteStart(player, r, c){
    const me = netState.players[player];
    const other = netState.players[player===1?2:1];
    me.pos = [r,c];
    const oppTile = other.grid[r][c];
    me.revealed[r][c] = { revealed:true, type: oppTile.type };
    me.log.push({ text: `Start at (${r+1},${c+1})`, value:0 });

    // if both chosen, go to game view
    if(netState.players[1].pos && netState.players[2].pos){
      renderNetworkGame();
    } else {
      // if this client already picked start, show waiting screen (keeps START visible)
      if(myPickedStart){
        renderStartWaiting();
      } else {
        // otherwise show start picker so player can choose
        renderNetworkStartPicker();
      }
    }
  }

  function applyRemoteMove(player, r, c){
    const me = netState.players[player];
    const other = netState.players[player===1?2:1];
    const alreadyHere = me.pos && me.pos[0]===r && me.pos[1]===c;
    if(!alreadyHere){ me.prevPos = me.pos; me.pos = [r,c]; }

    if(me.exitMode && other.exit && other.exit[0]===r && other.exit[1]===c){
      if(!alreadyHere){
        const myTile = me.grid[r][c];
        const oppTile = other.grid[r][c];
        const total = tileValue(myTile) + tileValue(oppTile);
        me.score += total;
        me.log.push({ text: `EXIT → ${myTile.type} + ${oppTile.type} (${total}) — Total: ${me.score}`, value: total });
      } else {
        me.log.push({ text: `EXIT — No additional points (already on tile)`, value:0 });
      }
      netState.gameOver = true;
      netState.winner = me.score >= other.score ? player : (player===1?2:1);
      socket.emit('action', { roomId: currentRoom, playerNum: myPlayerNum, action:{ type:'exit', payload:{ r,c, winner: netState.winner } } });
      renderNetworkGame();
      return;
    }

    const oppTile = other.grid[r][c];
    me.revealed[r][c] = { revealed:true, type: oppTile.type };
    const myTile = me.grid[r][c];
    const total = tileValue(myTile) + tileValue(oppTile);
    me.score += total;
    me.log.push({ text: `${myTile.type} + ${oppTile.type} (${total}) — Total: ${me.score}`, value: total });
    renderNetworkGame();
  }

  function applyRemoteSearch(player){
    const me = netState.players[player];
    const other = netState.players[player===1?2:1];
    if(!me.pos) return;
    const [r,c] = me.pos;
    const checks = [[r,c],[r+1,c],[r-1,c],[r,c+1],[r,c-1]].filter(([rr,cc])=> rr>=0 && cc>=0 && rr<GRID && cc<GRID);
    let found = false;
    for(const [rr,cc] of checks){
      if(other.exit && other.exit[0]===rr && other.exit[1]===cc){
        found = true; me.log.push({ text: `Exit detected on (${rr+1},${cc+1})`, value:0 }); break;
      }
    }
    if(!found) me.log.push({ text: 'No exit nearby', value:0 });
    renderNetworkGame();
  }

  function tileValue(tile){ if(!tile) return 0; if(tile.type==='treasure') return 1; if(tile.type==='trap') return -1; return 0; }

  // socket.io loader
  function loadSocketIoClient(){
    return new Promise((resolve, reject) => {
      if(window.io) return resolve(window.io);
      const s = document.createElement('script');
      s.src = '/socket.io/socket.io.js';
      s.onload = () => resolve(window.io);
      s.onerror = (e) => reject(new Error('Failed to load /socket.io/socket.io.js'));
      document.head.appendChild(s);
    });
  }
}