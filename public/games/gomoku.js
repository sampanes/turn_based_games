(function () {
  'use strict';

  // 13 x 13 points, one entry per point: null, 'A' or 'B'. Point index = row * 13 + col.
  // A goes first. Players take turns placing a stone on any empty point, and the first
  // to make five or more in a row (across, down or diagonal) wins. A full board is a draw.
  const SIZE = 13;
  const POINTS = SIZE * SIZE;
  const CENTER = (SIZE * SIZE - 1) / 2;
  const LINES = [[0, 1], [1, 0], [1, 1], [1, -1]];

  // Every run of five points on the board, and for each point the runs through it.
  const WINDOWS = [];
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      for (const [dr, dc] of LINES) {
        const er = r + dr * 4;
        const ec = c + dc * 4;
        if (er < 0 || er >= SIZE || ec < 0 || ec >= SIZE) continue;
        WINDOWS.push([0, 1, 2, 3, 4].map(k => (r + dr * k) * SIZE + c + dc * k));
      }
    }
  }
  const WINDOWS_AT = Array.from({ length: POINTS }, () => []);
  WINDOWS.forEach((span, i) => span.forEach(idx => WINDOWS_AT[idx].push(i)));

  function other(who) { return who === 'A' ? 'B' : 'A'; }

  // who's stones in a straight line through idx along (dr, dc), idx included.
  function runThrough(board, who, idx, dr, dc) {
    const r0 = Math.floor(idx / SIZE);
    const c0 = idx % SIZE;
    const run = [idx];
    for (const sign of [1, -1]) {
      let r = r0 + dr * sign;
      let c = c0 + dc * sign;
      while (r >= 0 && r < SIZE && c >= 0 && c < SIZE && board[r * SIZE + c] === who) {
        run.push(r * SIZE + c);
        r += dr * sign;
        c += dc * sign;
      }
    }
    return run;
  }

  // The five (or more) a stone of who's at idx makes, or null.
  function fiveThrough(board, who, idx) {
    for (const [dr, dc] of LINES) {
      const run = runThrough(board, who, idx, dr, dc);
      if (run.length >= 5) return run.sort((x, y) => x - y);
    }
    return null;
  }

  function longestRun(board, who) {
    let best = 0;
    for (let idx = 0; idx < POINTS; idx++) {
      if (board[idx] !== who) continue;
      for (const [dr, dc] of LINES) best = Math.max(best, runThrough(board, who, idx, dr, dc).length);
    }
    return best;
  }

  // Would a stone of who's anywhere make five?
  function canMakeFive(board, who) {
    for (let idx = 0; idx < POINTS; idx++) if (!board[idx] && fiveThrough(board, who, idx)) return true;
    return false;
  }

  // Empty points within reach of a stone already down: the only ones worth thinking about.
  function candidates(board, reach) {
    const out = [];
    for (let idx = 0; idx < POINTS; idx++) {
      if (board[idx]) continue;
      const r0 = Math.floor(idx / SIZE);
      const c0 = idx % SIZE;
      let near = false;
      for (let r = Math.max(0, r0 - reach); r <= Math.min(SIZE - 1, r0 + reach) && !near; r++) {
        for (let c = Math.max(0, c0 - reach); c <= Math.min(SIZE - 1, c0 + reach); c++) {
          if (board[r * SIZE + c]) { near = true; break; }
        }
      }
      if (near) out.push(idx);
    }
    return out.length ? out : [CENTER];
  }

  // What a stone at idx is worth to who. Every run of five through it that the other
  // player has no stone in counts, more the more of who's stones it already holds (four
  // means this stone makes five). Blocking counts the same way for the other player.
  const ATTACK = [1, 12, 120, 2500, 1e6];
  const DEFEND = [0, 10, 100, 2000, 3e5];
  function pointValue(board, who, idx) {
    const foe = other(who);
    let value = 0;
    for (const w of WINDOWS_AT[idx]) {
      let mine = 0;
      let theirs = 0;
      for (const p of WINDOWS[w]) {
        if (board[p] === who) mine++;
        else if (board[p] === foe) theirs++;
      }
      if (!theirs) value += ATTACK[mine];
      if (!mine) value += DEFEND[theirs];
    }
    return value;
  }

  // Best points first; equal ones in a random order, so two games never play out the same.
  function rankedMoves(board, who, limit) {
    return candidates(board, 2)
      .map(idx => ({ idx, value: pointValue(board, who, idx), tie: Math.random() }))
      .sort((x, y) => y.value - x.value || x.tie - y.tie)
      .slice(0, limit);
  }

  // The board as seen by who, who to move. A run of five with four of who's stones and
  // no foe's is a win this move; two such runs for the foe needing different points
  // cannot both be blocked.
  const WIN = 1e7;
  const RUN_WORTH = [0, 1, 8, 60, 700];
  function evaluate(board, who) {
    const foe = other(who);
    let score = 0;
    const foeFives = new Set();
    for (const span of WINDOWS) {
      let mine = 0;
      let theirs = 0;
      let gap = -1;
      for (const p of span) {
        if (board[p] === who) mine++;
        else if (board[p] === foe) theirs++;
        else gap = p;
      }
      if (mine && theirs) continue;
      if (mine === 4) return WIN / 2;
      if (theirs === 4) foeFives.add(gap);
      score += mine ? RUN_WORTH[mine] * 1.4 : -RUN_WORTH[theirs];
    }
    if (foeFives.size >= 2) return -WIN / 2;
    return score;
  }

  // Fewer points are weighed the further ahead the search looks.
  function search(board, who, depth, alpha, beta) {
    if (depth <= 0) return evaluate(board, who); // which sees a five to be made, too
    const moves = rankedMoves(board, who, depth > 1 ? 8 : 6);
    for (const move of moves) if (fiveThrough(board, who, move.idx)) return WIN + depth;
    let best = -Infinity;
    for (const move of moves) {
      board[move.idx] = who;
      const value = -search(board, other(who), depth - 1, -beta, -alpha);
      board[move.idx] = null;
      if (value > best) best = value;
      if (best > alpha) alpha = best;
      if (alpha >= beta) break;
    }
    return best;
  }

  const gomoku = {
    meta: {
      id: 'gomoku',
      name: 'Gomoku',
      description: 'Take turns placing stones. Five in a row, any direction, wins.',
      supportsComputer: true,
      ui: 'gomoku',
    },

    init() {
      return {
        board: Array(POINTS).fill(null),
        phase: 'battle',
        turn: 'A',
        winner: null,
        winLine: null,
        lastMove: null,
        moveNumber: 0,
      };
    },

    validateSetup() { return null; },
    computerSetup() { return null; },

    applyMove(state, who, move) {
      if (state.phase !== 'battle') return 'Game is already over.';
      if (state.turn !== who) return 'Not your turn.';
      const idx = move && Number.isInteger(move.idx) ? move.idx : parseInt(move && move.idx, 10);
      if (!Number.isInteger(idx) || idx < 0 || idx >= POINTS) return 'Invalid move.';
      if (state.board[idx]) return 'That point is taken.';

      state.board[idx] = who;
      state.moveNumber = (state.moveNumber || 0) + 1;
      state.lastMove = { n: state.moveNumber, by: who, idx };
      const five = fiveThrough(state.board, who, idx);
      if (five) {
        state.winner = who;
        state.winLine = five;
        state.phase = 'over';
      } else if (state.board.every(Boolean)) {
        state.winner = 'draw';
        state.phase = 'over';
      } else {
        state.turn = other(who);
      }
      return null;
    },

    viewFor(state, who) {
      const foe = other(who);
      const playing = state.phase === 'battle';
      return {
        ui: 'gomoku',
        phase: state.phase,
        turn: state.turn,
        winner: state.winner,
        size: SIZE,
        board: state.board.slice(),
        isMyTurn: playing && state.turn === who,
        myPiece: who,
        lastMove: state.lastMove,
        moveNumber: state.moveNumber || 0,
        winLine: state.winLine || null,
        longest: { [who]: longestRun(state.board, who), [foe]: longestRun(state.board, foe) },
        // Said in words under the board ("you can make five", "block!"), never where.
        canFive: playing ? { [who]: canMakeFive(state.board, who), [foe]: canMakeFive(state.board, foe) } : { [who]: false, [foe]: false },
      };
    },

    // easy: half the time any point next to a stone, otherwise as normal. normal: the
    // point that best builds its own rows and blocks yours. hard: looks three moves
    // ahead among the ten likeliest points.
    computerMove(state, who, level = 'normal') {
      if (state.phase !== 'battle') return null;
      const board = state.board.slice();
      const pick = list => list[Math.floor(Math.random() * list.length)];
      if (!board.some(Boolean)) return { idx: CENTER };
      if (level === 'easy' && Math.random() < 0.5) return { idx: pick(candidates(board, 1)) };
      const moves = rankedMoves(board, who, level === 'hard' ? 10 : 1);
      if (level !== 'hard') return { idx: moves[0].idx };
      const win = moves.find(move => fiveThrough(board, who, move.idx));
      if (win) return { idx: win.idx };
      let best = moves[0];
      let alpha = -Infinity;
      for (const move of moves) {
        board[move.idx] = who;
        const value = -search(board, other(who), 2, -Infinity, -alpha);
        board[move.idx] = null;
        if (value > alpha) { alpha = value; best = move; }
      }
      return { idx: best.idx };
    },
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = gomoku;
  if (typeof window !== 'undefined') {
    if (window.TurnBasedGamesRegistry) {
      window.TurnBasedGamesRegistry.registerGame({ ...gomoku.meta, module: gomoku });
    } else {
      window.TurnBasedGames = window.TurnBasedGames || {};
      window.TurnBasedGames.gomoku = gomoku;
    }
  }
})();
