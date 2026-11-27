const express = require('express');
const path = require('path');
const app = express();
const http = require('http').createServer(app);
const io = require('socket.io')(http, { /* default options */ });

// serve public
app.use(express.static(path.join(__dirname, '../public')));

// rooms store
// rooms[roomId] = {
//   players: { 1: { socketId, ready, setup }, 2: { ... } },
//   phase: 'lobby' | 'setup' | 'play',
//   activePlayer: 1,
// }
const rooms = {};

function roomSummary(roomId, room){
  return {
    roomId,
    players: Object.keys(room.players).length,
    phase: room.phase || 'lobby'
  };
}

function broadcastRoomsList(){
  const list = Object.keys(rooms).map(id => roomSummary(id, rooms[id]));
  io.emit('roomsList', list);
}

io.on('connection', (socket) => {
  console.log('socket connected', socket.id);

  // send current rooms
  socket.emit('roomsList', Object.keys(rooms).map(id => roomSummary(id, rooms[id])));

  socket.on('createRoom', (cb) => {
    // create 4-digit id
    let roomId;
    do { roomId = Math.floor(1000 + Math.random() * 9000).toString(); } while(rooms[roomId]);
    rooms[roomId] = { players: {}, phase: 'setup', activePlayer: 1 };
    // join as player 1
    rooms[roomId].players[1] = { socketId: socket.id, ready: false, setup: null };
    socket.join(roomId);
    socket.emit('joined', { roomId, playerNum: 1 });
    io.to(roomId).emit('roomUpdate', rooms[roomId]);
    broadcastRoomsList();
    if (typeof cb === 'function') cb({ ok: true, roomId, playerNum: 1 });
  });

  socket.on('listRooms', () => {
    socket.emit('roomsList', Object.keys(rooms).map(id => roomSummary(id, rooms[id])));
  });

  socket.on('joinRoom', ({ roomId }, cb) => {
    const room = rooms[roomId];
    if(!room){
      if(typeof cb === 'function') cb({ ok:false, reason: 'not_found' });
      return;
    }
    if(Object.keys(room.players).length >= 2){
      if(typeof cb === 'function') cb({ ok:false, reason: 'full' });
      return;
    }
    // join as player 2
    room.players[2] = { socketId: socket.id, ready: false, setup: null };
    socket.join(roomId);
    socket.emit('joined', { roomId, playerNum: 2 });
    io.to(roomId).emit('roomUpdate', room);
    broadcastRoomsList();
    if (typeof cb === 'function') cb({ ok: true, roomId, playerNum: 2 });
  });

  socket.on('updateSetup', ({ roomId, playerNum, setup }) => {
    const room = rooms[roomId];
    if(!room || !room.players[playerNum]) return;
    room.players[playerNum].setup = setup; // store full setup server-side (not broadcast)
    // notify other player that opponent updated setup/changed (but don't reveal tiles)
    socket.to(roomId).emit('opponentSetupChanged', { playerNum });
    // If you want, broadcast roomUpdate to show ready states etc.
    io.to(roomId).emit('roomUpdate', room);
  });

  socket.on('playerReady', ({ roomId, playerNum, ready }) => {
    const room = rooms[roomId];
    if(!room || !room.players[playerNum]) return;
    room.players[playerNum].ready = !!ready;
    io.to(roomId).emit('roomUpdate', room);

    // if both players present and both ready -> start play
    if(Object.keys(room.players).length === 2){
      const p1 = room.players[1], p2 = room.players[2];
      if(p1.ready && p2.ready){
        room.phase = 'play';
        room.activePlayer = 1; // player 1 starts
        io.to(roomId).emit('gameStarted', { activePlayer: room.activePlayer });
        io.to(roomId).emit('roomUpdate', room);
        broadcastRoomsList();
      }
    }
  });

  // generic action relay with basic turn enforcement
  // action = { type: 'move'|'search'|'endTurn'|'exit'|'start', payload: {...} }
  socket.on('action', ({ roomId, playerNum, action }) => {
    const room = rooms[roomId];
    if(!room) return;
    // only allow actions once game is in play phase
    if(room.phase !== 'play') return;

    // allow 'start' action regardless of whose turn it is (both players pick start simultaneously)
    if(!(action && action.type === 'start')) {
      // enforce turn for other action types
      if(room.activePlayer !== playerNum){
        socket.emit('actionRejected', { reason: 'not_your_turn' });
        return;
      }
    }

    // relay action to both clients
    io.to(roomId).emit('action', { playerNum, action });

    // handle endTurn server-side (change activePlayer)
    if(action && action.type === 'endTurn'){
      room.activePlayer = (room.activePlayer === 1) ? 2 : 1;
      // notify new active player
      io.to(roomId).emit('turnChanged', { activePlayer: room.activePlayer });
    }

    // If action.type === 'exit' mark game over
    if(action && action.type === 'exit'){
      room.phase = 'ended';
      io.to(roomId).emit('gameEnded', { winner: action.payload && action.payload.winner || playerNum });
      broadcastRoomsList();
    }

    // update room state broadcast
    io.to(roomId).emit('roomUpdate', room);
  });

  socket.on('leaveRoom', ({ roomId, playerNum }) => {
    const room = rooms[roomId];
    if(!room) return;
    if(room.players[playerNum]) delete room.players[playerNum];
    socket.leave(roomId);
    io.to(roomId).emit('roomUpdate', room);
    // if other player still present, notify they won by opponent leaving
    if(Object.keys(room.players).length === 1){
      io.to(roomId).emit('opponentLeft');
      // optionally end room immediately
      delete rooms[roomId];
      broadcastRoomsList();
    } else if(Object.keys(room.players).length === 0){
      delete rooms[roomId];
      broadcastRoomsList();
    }
  });

  socket.on('disconnect', () => {
    // find and remove player from any room
    for(const roomId of Object.keys(rooms)){
      const room = rooms[roomId];
      for(const pn of [1,2]){
        const p = room.players[pn];
        if(p && p.socketId === socket.id){
          delete room.players[pn];
          io.to(roomId).emit('roomUpdate', room);
          io.to(roomId).emit('opponentLeft');
        }
      }
      if(Object.keys(room.players).length === 0){
        delete rooms[roomId];
      }
    }
    broadcastRoomsList();
    console.log('socket disconnected', socket.id);
  });
});

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/index.html'));
});

http.listen(3000, () => console.log('Server running http://localhost:3000'));