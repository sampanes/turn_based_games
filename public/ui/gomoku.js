// Gomoku screen. app.js fetches this file the first time the game is opened (see
// ensureGameCode there). It runs in the page's global scope next to app.js, which holds
// what every game shares: the session, the server calls, sounds, the status banner.
//
// The points are small on a phone, so a finger's first tap only aims (a faint stone, its
// row and column lit) and a second tap on the same point places the stone. A mouse places
// it with one click. Which it was comes from the pointer that last pressed the board; until
// one has, from whether the screen's main pointer is coarse.
let gmUi = { lastMoveNumber: 0, seen: false, domSig: '', overFxDone: false, aim: null, d: null, pointer: '' };

function gmTwoTaps() {
  if (gmUi.pointer) return gmUi.pointer !== 'mouse';
  return !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
}

function gmSfx(mine) {
  if (!battleFxOn) return;
  const audio = mncEnsureAudio();
  if (!audio || audio.state !== 'running') return;
  const t = audio.currentTime;
  battleTone(audio, t, mine ? 660 : 520, 0.06, { type: 'triangle', gain: 0.07 });
  battleTone(audio, t + 0.03, mine ? 330 : 260, 0.08, { type: 'sine', gain: 0.05 });
}

function gmStar(size, row, col) {
  const edge = size >= 13 ? 3 : 2;
  const mid = (size - 1) / 2;
  const marks = [edge, mid, size - 1 - edge];
  return marks.includes(row) && marks.includes(col) && (row === col || row + col === size - 1 || (row !== mid && col !== mid));
}

function renderGomoku(d, v) {
  gmUi.d = d;
  const size = v.size || 13;
  const board = $('gmBoard');
  const rival = rivalSlot(d);
  const rivalName = seatName(d, rival);
  const last = v.lastMove;
  const over = v.phase === 'over';
  const newMove = gmUi.seen && (v.moveNumber || 0) > gmUi.lastMoveNumber;
  if (!v.isMyTurn || newMove) gmUi.aim = null;
  const aim = gmUi.aim !== null && !v.board[gmUi.aim] ? gmUi.aim : null;
  const longest = v.longest || {};

  applySeatSigils(d);
  board.onpointerdown = e => { gmUi.pointer = e.pointerType || ''; };
  $('gmYouName').textContent = d.youName || 'You';
  $('gmOpponentName').textContent = rivalName;
  $('gmYouScore').textContent = longest[d.you] || 0;
  $('gmOpponentScore').textContent = longest[rival] || 0;
  $('gmProgress').textContent = `move ${(v.moveNumber || 0) + (over ? 0 : 1)}`;
  $('gmTurnText').textContent = over ? 'Done' : v.turn === d.you ? 'You' : rivalName;
  $('gmTurn').classList.toggle('opponent', !over && v.turn !== d.you);

  // Rebuilding on every poll would destroy the point under a finger mid-tap.
  const domSig = JSON.stringify([d.you, v.board, v.isMyTurn, v.moveNumber, aim, v.winLine]);
  if (domSig !== gmUi.domSig) {
    board.innerHTML = '';
    board.style.setProperty('--n', size);
    const wins = new Set(v.winLine || []);
    const aimRow = aim === null ? -1 : Math.floor(aim / size);
    const aimCol = aim === null ? -1 : aim % size;
    for (let idx = 0; idx < size * size; idx++) {
      const row = Math.floor(idx / size);
      const col = idx % size;
      const owner = v.board[idx];
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'gm-point'
        + (row === 0 ? ' top' : row === size - 1 ? ' bottom' : '')
        + (col === 0 ? ' left' : col === size - 1 ? ' right' : '')
        + (row === aimRow ? ' aim-row' : '') + (col === aimCol ? ' aim-col' : '')
        + (last && last.idx === idx ? ' last' : '') + (wins.has(idx) ? ' win' : '');
      const open = v.isMyTurn && !owner;
      cell.disabled = !open;
      cell.setAttribute('aria-label', `Row ${row + 1}, column ${col + 1}: `
        + (owner ? (owner === d.you ? 'your stone' : `${rivalName}'s stone`) : idx === aim ? 'aimed, tap again to place' : 'empty'));
      if (owner) {
        const stone = document.createElement('span');
        stone.className = `cf-disc ${owner === d.you ? 'you' : 'opponent'}` + (newMove && last && last.idx === idx ? ' rv-new' : '');
        cell.appendChild(stone);
      } else if (idx === aim) {
        const ghost = document.createElement('span');
        ghost.className = 'cf-disc you gm-ghost';
        cell.appendChild(ghost);
      } else if (gmStar(size, row, col)) {
        const star = document.createElement('span');
        star.className = 'gm-star';
        cell.appendChild(star);
      }
      if (open) cell.onclick = () => tapGomokuPoint(idx);
      board.appendChild(cell);
    }
  }

  const banner = $('gmStatus');
  const end = $('gmEndBanner');
  const canFive = v.canFive || {};
  if (over) {
    const tied = v.winner === 'draw' || !v.winner;
    const won = v.winner === d.you;
    banner.className = 'status ' + (tied ? 'them draw' : won ? 'win' : 'lose');
    banner.textContent = tied ? 'DRAW - the board is full' : won ? 'VICTORY - five in a row' : `DEFEAT - ${rivalName} made five in a row`;
    end.className = 'dots-end ' + (tied ? 'draw' : won ? 'win' : 'lose');
    $('gmEndTitle').textContent = tied ? 'Draw' : won ? 'Victory' : 'Defeat';
    $('gmEndSub').textContent = tied ? 'Nobody made five' : `Five in a row on move ${v.moveNumber}`;
    if (!gmUi.overFxDone) {
      battleSfx(tied ? 'miss' : won ? 'win' : 'lose');
      battleVibrate(tied ? 18 : [18, 55, 18]);
      gmUi.overFxDone = true;
    }
  } else {
    end.classList.add('hidden');
    gmUi.overFxDone = false;
    if (v.turn === d.you) {
      banner.className = 'status you';
      banner.textContent = aim !== null ? 'Tap again to place it' : 'YOUR MOVE - place a stone';
    } else {
      banner.className = 'status them';
      banner.textContent = `Standing by - ${rivalName} is choosing a point...`;
    }
  }

  const lastLine = $('gmLast');
  const warn = !over && v.isMyTurn && (canFive[d.you] || canFive[rival]);
  lastLine.classList.toggle('gm-warn', !!warn);
  if (over) {
    lastLine.textContent = v.winner === 'draw' ? 'Every point is taken.' : `${v.winner === d.you ? 'Your' : `${rivalName}'s`} five is lit up.`;
  } else if (v.isMyTurn && canFive[d.you]) {
    lastLine.textContent = 'You can make five right now - find it!';
  } else if (v.isMyTurn && canFive[rival]) {
    lastLine.textContent = `Block! ${rivalName} can make five next move.`;
  } else if (!last) {
    lastLine.textContent = gmTwoTaps() ? 'Five in a row wins: across, down or diagonal. Tap a point to aim, then tap it again.'
      : 'Five in a row wins: across, down or diagonal.';
  } else {
    lastLine.textContent = `${last.by === d.you ? 'You' : rivalName} placed a stone.`;
  }

  if (newMove && last) {
    gmSfx(last.by === d.you);
    battleVibrate(last.by === d.you ? 8 : 14);
  }
  gmUi.lastMoveNumber = v.moveNumber || 0;
  gmUi.seen = true;
  gmUi.domSig = domSig;
}

async function tapGomokuPoint(idx) {
  if (!lastView || lastView.ui !== 'gomoku' || lastView.phase !== 'battle' || !lastView.isMyTurn) { toast('Not your turn.'); return; }
  if (lastView.board[idx]) return;
  mncEnsureAudio();
  if (gmTwoTaps() && gmUi.aim !== idx) {
    gmUi.aim = idx;
    battleVibrate(5);
    renderGomoku(gmUi.d, lastView);
    return;
  }
  gmUi.aim = null;
  await postMove({ idx });
}

// Called by resetGameUi() in app.js before another game takes the screen.
function resetGomokuUi() {
  if ($('gmBoard')) $('gmBoard').innerHTML = '';
  if ($('gmEndBanner')) $('gmEndBanner').classList.add('hidden');
  gmUi = { lastMoveNumber: 0, seen: false, domSig: '', overFxDone: false, aim: null, d: null, pointer: gmUi.pointer };
}
