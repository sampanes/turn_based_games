const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const crypto = require('crypto');
const zlib = require('zlib');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const dataFile = path.join(os.tmpdir(), `turn-based-games-smoke-${process.pid}.json`);
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

// The page loads a game's rules and screen only when the game is opened. That holds
// together only if the home screen's list matches the games, every game has both files,
// and the always-loaded code never reaches into a file that may not be there yet.
function testGameCodeOnDemand(pageHtml) {
  const pub = path.join(root, 'public');
  const read = file => fs.readFileSync(path.join(pub, file), 'utf8');
  const fakeWindow = {};
  vm.runInNewContext(read('games/registry.js'), { window: fakeWindow });
  const listed = JSON.parse(JSON.stringify(fakeWindow.TurnBasedGamesRegistry.listGames())); // plain copies, out of the vm's realm
  const ruleFiles = fs.readdirSync(path.join(pub, 'games')).filter(f => f !== 'registry.js').map(f => f.replace(/\.js$/, '')).sort();
  assert.deepStrictEqual(listed.map(g => g.id).sort(), ruleFiles, 'registry.js lists exactly the games in public/games');
  const shelves = JSON.parse(JSON.stringify(fakeWindow.TurnBasedGamesRegistry.listShelves()));
  assert.ok(!shelves.some(shelf => shelf.id === 'more'), 'every game is on one of the home screen shelves');
  assert.deepStrictEqual(shelves.flatMap(shelf => shelf.games).sort(), ruleFiles, 'no game is on two shelves');
  assert.ok(shelves.every(shelf => shelf.games.length <= 6), 'a shelf holds at most two rows of tiles');
  const topLevelNames = source => new Set(Array.from(
    source.matchAll(/^(?:async\s+function\*?|function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm), m => m[1]));
  const usesName = (source, name) => new RegExp(`(?<![\\w$.'"\`])${name.replace(/\$/g, '\\$')}(?![\\w$'"\`])`).test(source.replace(/\/\/.*$/gm, ''));
  const screens = {};
  for (const game of listed) {
    const own = require(path.join(pub, 'games', `${game.id}.js`)).meta;
    assert.deepStrictEqual(game, JSON.parse(JSON.stringify(own)), `registry.js matches the ${game.id} file's own details`);
    assert.doesNotMatch(pageHtml, new RegExp(`<script src="(games|ui)/${game.id}\\.js"`), `${game.id} is not loaded with the page`);
    screens[game.id] = read(`ui/${game.id}.js`);
    new vm.Script(screens[game.id], { filename: `ui/${game.id}.js` });
  }
  const app = read('app.js');
  new vm.Script(app, { filename: 'app.js' });
  // Calls from app.js into a game's screen file. Each is safe only because it runs after
  // that game has been drawn (render and its key handlers) or is guarded by typeof.
  const allowed = new Set(['initPlacement', 'renderBattle', 'toggleOrient', 'updateAimUi', 'renderConnectFour', 'connectStepFocus',
    'connectUi', 'dropConnectDisc', 'renderDotsBoxes', 'renderMancala', 'renderOneCard', 'drawOneCard', 'layoutOneCardFan', 'renderUltimateTTT',
    'renderReversi', 'renderCheckers', 'renderPig', 'renderGomoku']);
  for (const [id, source] of Object.entries(screens)) {
    for (const name of topLevelNames(source)) {
      if (!allowed.has(name)) assert.ok(!usesName(app, name), `app.js uses ${name}, which lives in ui/${id}.js and may not be loaded yet`);
      for (const [otherId, otherSource] of Object.entries(screens)) {
        if (otherId !== id) assert.ok(!usesName(otherSource, name), `ui/${otherId}.js uses ${name}, which lives in ui/${id}.js`);
      }
    }
  }
}

function requestBytes(port, pathname, headers) {
  return new Promise((resolve, reject) => {
    http.get({ hostname: '127.0.0.1', port, path: pathname, headers }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

function request(port, method, pathname, body, headers = {}) {
  const payload = body ? JSON.stringify(body) : null;
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: pathname,
      method,
      headers: {
        ...headers,
        ...(payload ? {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        } : {}),
      },
    }, res => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { raw += chunk; });
      res.on('end', () => {
        let data = raw;
        try { data = JSON.parse(raw); } catch {}
        resolve({ status: res.statusCode, data, raw, headers: res.headers });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function waitForServer(child) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('server did not start')), 5000);
    child.stdout.on('data', chunk => {
      const text = chunk.toString('utf8');
      const match = text.match(/127\.0\.0\.1:(\d+)/);
      if (match) {
        clearTimeout(timeout);
        resolve(Number(match[1]));
      }
    });
    child.stderr.on('data', chunk => {
      process.stderr.write(chunk);
    });
    child.on('exit', code => {
      reject(new Error(`server exited early with code ${code}`));
    });
  });
}

function waitForExit(child) {
  if (child.exitCode !== null) return Promise.resolve();
  return new Promise(resolve => child.once('exit', resolve));
}

let pushOrigin = '';
function spawnServer() {
  return spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: { ...process.env, HOST: '', PORT: '0', DATA_FILE: dataFile, BOT_MOVE_DELAY_MS: '1', PUSH_TEST_ORIGIN: pushOrigin },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function testUnoTurnSyncAndSorting() {
  const uno = require('../public/games/onecard');
  const state = uno.init();
  ['A', 'B', 'C', 'D'].forEach(slot => uno.onPlayerJoined(state, slot));
  const startErr = uno.applyMove(state, 'A', { action: 'start' }, [
    { slot: 'A', name: 'Human' },
    { slot: 'B', name: 'Bot Blue' },
    { slot: 'C', name: 'Bot Green' },
    { slot: 'D', name: 'Bot Gold' },
  ]);
  assert.strictEqual(startErr, null);
  assert.strictEqual(state.turn, 'A');

  state.hands.A = [
    { id: 'z-wild', color: 'wild', kind: 'wild' },
    { id: 'a-blue', color: 'blue', kind: 'number', rank: '4' },
    { id: 'm-red', color: 'red', kind: 'number', rank: '1' },
  ];
  state.discardPile = [{ id: 'top', color: 'red', kind: 'number', rank: '7' }];
  state.currentColor = 'red';
  state.currentValue = '7';
  state.turnIndex = 0;
  state.turn = 'A';

  const view = uno.viewFor(state, 'A', [{ slot: 'A', name: 'Human' }, { slot: 'B', name: 'Bot Blue' }]);
  assert.deepStrictEqual(view.hand.map(card => card.id), ['m-red', 'a-blue', 'z-wild']);
  assert.deepStrictEqual(view.legalCardIds.sort(), ['m-red', 'z-wild']);

  const playErr = uno.applyMove(state, 'A', { action: 'play', cardId: 'm-red' });
  assert.strictEqual(playErr, null);
  assert.strictEqual(state.turn, 'B');
}

function testMancalaMoveIdentity() {
  const mancala = require('../public/games/mancala');
  const state = mancala.init();
  assert.strictEqual(state.moveNumber, 0);
  assert.strictEqual(mancala.applyMove(state, 'A', { pit: 2 }), null);
  assert.strictEqual(state.moveNumber, 1);
  assert.strictEqual(mancala.viewFor(state, 'A').moveNumber, 1);
  const log = mancala.viewFor(state, 'A').moveLog;
  assert.strictEqual(log.length, 1);
  assert.strictEqual(log[0].n, 1);
  assert.strictEqual(log[0].pickup, 2);
  assert.deepStrictEqual(log[0].seq, [3, 4, 5, 6]);
}

function testDotsBoxesScoring() {
  const dots = require('../public/games/dotsboxes');
  const state = dots.init();
  assert.strictEqual(dots.viewFor(state, 'A').legalMoves.length, 40);
  assert.strictEqual(dots.applyMove(state, 'A', { type: 'h', r: 0, c: 0 }), null);
  assert.strictEqual(state.turn, 'B');
  assert.strictEqual(dots.applyMove(state, 'B', { type: 'h', r: 1, c: 0 }), null);
  assert.strictEqual(state.turn, 'A');
  assert.strictEqual(dots.applyMove(state, 'A', { type: 'v', r: 0, c: 0 }), null);
  assert.strictEqual(state.turn, 'B');
  assert.strictEqual(dots.applyMove(state, 'B', { type: 'v', r: 0, c: 1 }), null);
  assert.strictEqual(state.scores.B, 1);
  assert.strictEqual(state.turn, 'B');
  assert.deepStrictEqual(state.lastMove.completed, ['0,0']);
  assert.strictEqual(dots.viewFor(state, 'B').legalMoves.length, 36);
}

function testBattleshipCanonicalCells() {
  const bs = require('../public/games/battleship');
  const state = bs.init();
  // Zero-padded cells must be stored canonically so shots can still hit them.
  const padded = fleet().map(s => ({ name: s.name, cells: s.cells.map(x => x.split(',').map(n => n.padStart(2, '0')).join(',')) }));
  assert.strictEqual(bs.validateSetup(state, 'A', padded), null);
  assert.deepStrictEqual(state.A.ships[0].cells, ['0,0', '0,1', '0,2', '0,3', '0,4']);
  const alias = fleet();
  alias[4] = { name: 'Destroyer', cells: ['00,0', '0,1'] };
  assert.strictEqual(bs.validateSetup(bs.init(), 'A', alias), 'Ships overlap.');
  assert.strictEqual(bs.validateSetup(bs.init(), 'A', [null, null, null, null, null]), 'Bad ship.');
}

function testReversiFlipsAndPasses() {
  const reversi = require('../public/games/reversi');
  const state = reversi.init();
  // The four opening squares for A, each flipping one disc.
  assert.deepStrictEqual(reversi.viewFor(state, 'A').validMoves, [19, 26, 37, 44].map(idx => ({ idx, flips: 1 })));
  assert.deepStrictEqual(reversi.viewFor(state, 'B').validMoves, []);
  assert.strictEqual(reversi.applyMove(state, 'A', { idx: 0 }), 'A disc there flips nothing.');
  assert.strictEqual(reversi.applyMove(state, 'B', { idx: 19 }), 'Not your turn.');
  assert.strictEqual(reversi.applyMove(state, 'A', { idx: 19 }), null);
  assert.deepStrictEqual(state.lastMove, { n: 1, by: 'A', idx: 19, flips: [27], passed: false });
  assert.deepStrictEqual(reversi.viewFor(state, 'A').counts, { A: 4, B: 1 });
  assert.strictEqual(state.turn, 'B');

  // B has nowhere to go after A's move, so A moves again.
  const pass = reversi.init();
  pass.board = Array(64).fill(null);
  [[0, 'A'], [1, 'B'], [54, 'B'], [63, 'A']].forEach(([idx, who]) => { pass.board[idx] = who; });
  assert.strictEqual(reversi.applyMove(pass, 'A', { idx: 2 }), null);
  assert.strictEqual(pass.lastMove.passed, true);
  assert.strictEqual(pass.turn, 'A');
  assert.strictEqual(pass.phase, 'battle');

  // Neither player can move: the game ends on the count.
  const end = reversi.init();
  end.board = Array(64).fill(null);
  [[0, 'A'], [1, 'B'], [63, 'B'], [62, 'B']].forEach(([idx, who]) => { end.board[idx] = who; });
  assert.strictEqual(reversi.applyMove(end, 'A', { idx: 2 }), null);
  assert.strictEqual(end.phase, 'over');
  assert.strictEqual(end.winner, 'A');
}

function testGomokuFiveInARow() {
  const gomoku = require('../public/games/gomoku');
  const state = gomoku.init();
  assert.strictEqual(gomoku.computerMove(state, 'A', 'hard').idx, 84, 'the first stone goes in the middle');
  assert.strictEqual(gomoku.applyMove(state, 'B', { idx: 84 }), 'Not your turn.');
  assert.strictEqual(gomoku.applyMove(state, 'A', { idx: 169 }), 'Invalid move.');
  assert.strictEqual(gomoku.applyMove(state, 'A', { idx: 84 }), null);
  assert.strictEqual(gomoku.applyMove(state, 'B', { idx: 84 }), 'That point is taken.');
  // A builds an open four across the middle row; B's stones along the top touch nothing.
  for (const [b, a] of [[0, 85], [2, 86], [4, 87]]) {
    assert.strictEqual(gomoku.applyMove(state, 'B', { idx: b }), null);
    assert.strictEqual(gomoku.applyMove(state, 'A', { idx: a }), null);
  }
  const view = gomoku.viewFor(state, 'B');
  assert.deepStrictEqual(view.canFive, { B: false, A: true }, 'B is told A can make five');
  assert.deepStrictEqual(view.longest, { B: 1, A: 4 });
  for (const level of ['normal', 'hard']) assert.ok([83, 88].includes(gomoku.computerMove(state, 'B', level).idx), `${level} blocks an end of the four`);
  assert.strictEqual(gomoku.applyMove(state, 'B', { idx: 83 }), null);
  assert.strictEqual(gomoku.applyMove(state, 'A', { idx: 88 }), null);
  assert.strictEqual(state.phase, 'over');
  assert.strictEqual(state.winner, 'A');
  assert.deepStrictEqual(state.winLine, [84, 85, 86, 87, 88]);
  assert.strictEqual(gomoku.applyMove(state, 'B', { idx: 1 }), 'Game is already over.');
}

function testCheckersJumpsAndKings() {
  const checkers = require('../public/games/checkers');
  const state = checkers.init();
  assert.strictEqual(checkers.viewFor(state, 'A').moves.length, 7);
  assert.strictEqual(checkers.viewFor(state, 'A').counts.A, 12);
  assert.strictEqual(checkers.applyMove(state, 'A', { from: 40, to: 32 }), 'That piece cannot move there.');
  assert.strictEqual(checkers.applyMove(state, 'A', { from: 40, to: 33 }), null);
  assert.strictEqual(state.turn, 'B');

  // A jump must be taken, the same man keeps jumping, and the turn passes only after.
  const jump = checkers.init();
  jump.board = Array(64).fill('');
  jump.board[44] = 'a'; jump.board[60] = 'a'; jump.board[35] = 'b'; jump.board[19] = 'b'; jump.board[1] = 'b';
  assert.strictEqual(checkers.viewFor(jump, 'A').mustJump, true);
  assert.strictEqual(checkers.applyMove(jump, 'A', { from: 60, to: 53 }), 'You have a jump and must take it.');
  assert.strictEqual(checkers.applyMove(jump, 'A', { from: 44, to: 26 }), null);
  assert.strictEqual(jump.board[35], '');
  assert.strictEqual(jump.turn, 'A');
  assert.strictEqual(jump.chain, 26);
  assert.strictEqual(checkers.applyMove(jump, 'A', { from: 60, to: 53 }), 'Keep jumping with the same piece.');
  assert.strictEqual(checkers.applyMove(jump, 'A', { from: 26, to: 12 }), null);
  assert.strictEqual(jump.chain, null);
  assert.strictEqual(jump.turn, 'B');
  assert.deepStrictEqual(checkers.viewFor(jump, 'B').counts, { A: 2, B: 1, kingsA: 0, kingsB: 0 });

  // A man that reaches the far row is crowned, and a king moves backward.
  const crown = checkers.init();
  crown.board = Array(64).fill('');
  crown.board[10] = 'a'; crown.board[30] = 'b'; crown.board[56] = 'a';
  assert.strictEqual(checkers.applyMove(crown, 'A', { from: 10, to: 1 }), null);
  assert.strictEqual(crown.board[1], 'A');
  assert.strictEqual(crown.lastMove.crowned, true);
  assert.strictEqual(checkers.applyMove(crown, 'B', { from: 30, to: 21 }), 'That piece cannot move there.');
  assert.strictEqual(checkers.applyMove(crown, 'B', { from: 30, to: 37 }), null);
  assert.strictEqual(checkers.applyMove(crown, 'A', { from: 1, to: 10 }), null);

  // Taking the last piece wins.
  const last = checkers.init();
  last.board = Array(64).fill('');
  last.board[44] = 'a'; last.board[35] = 'b';
  assert.strictEqual(checkers.applyMove(last, 'A', { from: 44, to: 26 }), null);
  assert.strictEqual(last.phase, 'over');
  assert.strictEqual(last.winner, 'A');
}

function testPigPotsAndPigs() {
  const pig = require('../public/games/pig');
  const seats = [{ slot: 'A', name: 'Ann' }, { slot: 'B', name: 'Ben' }, { slot: 'C', name: 'Cy' }];
  const state = pig.init();
  pig.onPlayerJoined(state, 'A');
  assert.strictEqual(pig.viewFor(state, 'A', seats).canStart, false);
  assert.strictEqual(pig.applyMove(state, 'A', { action: 'start' }, seats), 'Pig needs at least two players.');
  pig.onPlayerJoined(state, 'B');
  pig.onPlayerJoined(state, 'C');
  assert.strictEqual(pig.applyMove(state, 'B', { action: 'start' }, seats), 'Only the host can start the game.');
  assert.strictEqual(pig.applyMove(state, 'A', { action: 'start' }, seats), null);
  pig.onPlayerJoined(state, 'D'); // too late: the game has started
  assert.deepStrictEqual(state.players, ['A', 'B', 'C']);

  assert.strictEqual(pig.applyMove(state, 'A', { action: 'bank' }, seats), 'Roll first: there is nothing to bank.');
  assert.strictEqual(pig.applyMove(state, 'B', { action: 'roll' }, seats), 'Not your turn.');
  assert.strictEqual(pig.applyMove(state, 'A', { action: 'roll' }, seats, [3, 4]), null);
  assert.strictEqual(pig.applyMove(state, 'A', { action: 'roll' }, seats, [6, 6]), null);
  assert.strictEqual(pig.viewFor(state, 'A', seats).pot, 19);
  assert.strictEqual(pig.applyMove(state, 'A', { action: 'bank' }, seats), null);
  assert.strictEqual(state.scores.A, 19);
  assert.strictEqual(state.turn, 'B');

  // One pig loses the pot and keeps the score; the turn passes.
  state.scores.B = 30;
  assert.strictEqual(pig.applyMove(state, 'B', { action: 'roll' }, seats, [5, 5]), null);
  assert.strictEqual(pig.applyMove(state, 'B', { action: 'roll' }, seats, [1, 5]), null);
  assert.strictEqual(state.scores.B, 30);
  assert.strictEqual(state.turn, 'C');
  assert.strictEqual(state.lastAction.result, 'bust');
  assert.strictEqual(state.lastAction.lost, 10);

  // Two pigs wipe the score as well.
  state.scores.C = 44;
  assert.strictEqual(pig.applyMove(state, 'C', { action: 'roll' }, seats, [1, 1]), null);
  assert.strictEqual(state.scores.C, 0);
  assert.strictEqual(state.turn, 'A');

  // A roll sent by a player is ignored: only the fifth argument sets the dice.
  assert.strictEqual(pig.applyMove(state, 'A', { action: 'roll', dice: [6, 6] }, seats, [2, 2]), null);
  assert.deepStrictEqual(state.dice, [2, 2]);

  // Banking to 100 wins.
  state.scores.A = 97;
  assert.strictEqual(pig.viewFor(state, 'A', seats).players[0].name, 'Ann');
  assert.strictEqual(pig.applyMove(state, 'A', { action: 'bank' }, seats), null);
  assert.strictEqual(state.phase, 'over');
  assert.strictEqual(state.winner, 'A');
  // The computer banks a pot that wins.
  const close = pig.init();
  ['A', 'B'].forEach(slot => pig.onPlayerJoined(close, slot));
  pig.applyMove(close, 'A', { action: 'start' }, seats);
  close.scores.A = 96; close.pot = 4;
  for (const level of ['easy', 'normal', 'hard']) assert.deepStrictEqual(pig.computerMove(close, 'A', level), { action: 'bank' });
}

// Every skill level must play only legal moves and finish a game.
// The stopwatch's clock sync, driven with made-up times: a phone whose clock runs two
// minutes fast must still land on the server's time, picking its fastest round trip.
function testClockSync() {
  const { createClockSync, WINDOW_MS, MIN_SAMPLES } = require(path.join(root, 'public', 'clocksync.js'));
  const SKEW = 120000;
  const sync = createClockSync();
  // one round trip: up and down are one-way delays, sent is this phone's clock at sending
  const trip = (sent, up, down) => sync.add(sent, sent + up + down, sent - SKEW + up);
  assert.strictEqual(sync.best(0), null);
  assert.strictEqual(sync.toServer(5000, 0), null);
  trip(1000, 300, 20); // slow uplink: the midpoint guess is off by (300 - 20) / 2
  assert.strictEqual(sync.best(1320).offset, -SKEW + 140);
  trip(2000, 20, 20);
  assert.strictEqual(sync.best(2040).offset, -SKEW);
  assert.strictEqual(sync.ready(2040), false, 'two round trips are not enough');
  trip(3000, 90, 60);
  assert.strictEqual(MIN_SAMPLES, 3);
  assert.strictEqual(sync.ready(3150), true);
  assert.strictEqual(sync.best(3150).rtt, 40, 'the fastest round trip wins');
  assert.deepStrictEqual(sync.toServer(10000, 3150), { at: 10000 - SKEW, offsetMs: -SKEW, uncertaintyMs: 20 });
  sync.add(4000, 3990, 0); // a round trip that ends before it starts is ignored
  sync.add(4000, 4010, NaN);
  assert.strictEqual(sync.count(4010), 3);
  // the fast round trip ages out; the slow-uplink one went first
  assert.strictEqual(sync.best(2040 + WINDOW_MS).rtt, 150);
  assert.strictEqual(sync.ready(2040 + WINDOW_MS), false);
  assert.strictEqual(sync.best(3150 + WINDOW_MS), null);
  const laggy = createClockSync();
  for (let i = 0; i < 3; i++) laggy.add(i * 5000, i * 5000 + 2500, i * 5000 + 1250);
  assert.strictEqual(laggy.ready(12500), false, 'a 2.5 s round trip is too loose to time with');
  sync.reset();
  assert.strictEqual(sync.count(4010), 0);

  // With the wall clock passed in. This phone's wall clock reads 500 s ahead of its page
  // clock, and the server's clock is 7 ms behind the phone's wall clock.
  const napper = createClockSync();
  const wallOf = page => page + 500000;
  for (const sent of [1000, 1400, 1800]) napper.add(sent, sent + 40, wallOf(sent) - 7 + 20, wallOf(sent), wallOf(sent + 40));
  assert.strictEqual(napper.ready(2000, wallOf(2000)), true);
  assert.strictEqual(napper.ready(2000, wallOf(2000) + 20), true, 'the two clocks a few milliseconds apart drops nothing');
  assert.strictEqual(napper.displayOffset(2000, wallOf(2000)), 500000 - 7);
  // The phone sleeps for a minute: the wall clock moves on, the page's clock does not.
  // Every round trip from before the sleep must stop counting at once.
  const SLEPT = 60000;
  const wallAfter = page => wallOf(page) + SLEPT;
  assert.strictEqual(napper.ready(2100, wallAfter(2100)), false, 'round trips from before a sleep are dropped');
  assert.strictEqual(napper.toServer(2100, 2100, wallAfter(2100)), null);
  assert.strictEqual(napper.displayOffset(2100, wallAfter(2100)), 500000 - 7 + SLEPT, 'the wall clock carries the estimate over a sleep');
  // a request sent before the sleep and answered after it looks quick on the page's clock
  napper.add(1900, 2150, wallOf(1900) - 7 + 20, wallOf(1900), wallAfter(2150));
  assert.strictEqual(napper.count(2150, wallAfter(2150)), 0, 'a round trip that spans a sleep is ignored');
  for (const sent of [2200, 2300, 2400]) napper.add(sent, sent + 40, wallAfter(sent) - 7 + 20, wallAfter(sent), wallAfter(sent + 40));
  assert.strictEqual(napper.ready(2500, wallAfter(2500)), true);
  assert.strictEqual(napper.toServer(2450, 2500, wallAfter(2500)).at, wallAfter(2450) - 7);
  napper.reset();
  assert.strictEqual(napper.ready(2600, wallAfter(2600)), false);
  assert.strictEqual(napper.displayOffset(2600, wallAfter(2600)), 500000 - 7 + SLEPT, 'reset keeps the carried estimate');
  assert.strictEqual(createClockSync().displayOffset(0, 0), null);
}

// The stopwatch's rules, with made-up server times: pause and resume, laps arriving out
// of order, splits, reset, and timers saved before pause and laps existed.
function testStopwatchRules() {
  const rules = require(path.join(root, 'public', 'stopwatch-rules.js'));
  let t = rules.blank();
  assert.strictEqual(rules.elapsedAt(t, 5000), 0);
  for (const action of ['stop', 'lap', 'reset']) assert.strictEqual(typeof rules.applyTap(t, action, 1000, 10), 'string', action);
  t = rules.applyTap(t, 'start', 1000, 10);
  assert.strictEqual(rules.elapsedAt(t, 4000), 3000);
  assert.strictEqual(typeof rules.applyTap(t, 'reset', 1500, 10), 'string', 'no reset while running');
  t = rules.applyTap(t, 'lap', 2500, 6);
  t = rules.applyTap(t, 'lap', 2000, 4); // pressed earlier on the other phone, arrived later
  assert.deepStrictEqual(t.laps.map(lap => lap.elapsed), [1000, 1500]);
  t = rules.applyTap(t, 'stop', 4000, 20);
  assert.strictEqual(t.errorMs, 30);
  assert.strictEqual(rules.elapsedAt(t, 99999), 3000);
  assert.strictEqual(typeof rules.applyTap(t, 'lap', 4500, 10), 'string', 'no lap while stopped');
  t = rules.applyTap(t, 'start', 10000, 5); // resume: the pause does not count
  assert.strictEqual(rules.elapsedAt(t, 10500), 3500);
  assert.strictEqual(t.startError, 35);
  t = rules.applyTap(t, 'lap', 11000, 5);
  const { rows, best } = rules.lapSplits(t.laps);
  assert.deepStrictEqual(rows.map(row => row.split), [1000, 500, 2500]);
  assert.strictEqual(best.number, 2);
  t = rules.applyTap(t, 'stop', 12000, 5);
  assert.strictEqual(rules.elapsedAt(t, 0), 5000);
  assert.strictEqual(t.errorMs, 40);
  assert.strictEqual(t.revision, 7);
  t = rules.applyTap(t, 'reset', 13000, 5);
  assert.deepStrictEqual({ ...t, revision: 0 }, rules.blank());
  assert.strictEqual(t.revision, 8);
  assert.strictEqual(rules.lapSplits([]).best, null);
  let full = rules.applyTap(rules.blank(), 'start', 0, 1);
  for (let i = 1; i <= rules.MAX_LAPS; i++) full = rules.applyTap(full, 'lap', i, 1);
  assert.strictEqual(full.laps.length, rules.MAX_LAPS);
  assert.strictEqual(typeof rules.applyTap(full, 'lap', 500, 1), 'string', 'lap list is capped');
  const old = rules.normalize({ revision: 3, startedAt: 1, stoppedAt: 2, startError: 1, errorMs: 2 });
  assert.strictEqual(old.carriedMs, 0);
  assert.deepStrictEqual(old.laps, []);
  assert.strictEqual(rules.elapsedAt(old, 0), 1);
}

function testBotLevelsPlayLegalGames() {
  const two = [{ slot: 'A', name: 'A' }, { slot: 'B', name: 'B' }];
  const setups = {
    battleship: (g, s) => { g.validateSetup(s, 'A', g.computerSetup()); g.validateSetup(s, 'B', g.computerSetup()); },
    onecard: (g, s) => { ['A', 'B'].forEach(x => g.onPlayerJoined(s, x)); g.applyMove(s, 'A', { action: 'start' }, two); },
    pig: (g, s) => { ['A', 'B'].forEach(x => g.onPlayerJoined(s, x)); g.applyMove(s, 'A', { action: 'start' }, two); },
  };
  for (const id of ['battleship', 'connectfour', 'dotsboxes', 'mancala', 'onecard', 'ultimatettt', 'reversi', 'checkers', 'pig', 'gomoku']) {
    const game = require(`../public/games/${id}`);
    for (const [a, b] of [['easy', 'hard'], ['hard', 'normal'], ['normal', 'easy'], [undefined, 'bogus']]) {
      const levels = { A: a, B: b };
      const state = game.init();
      if (setups[id]) setups[id](game, state);
      for (let n = 0; state.phase !== 'over'; n++) {
        assert.ok(n < 3000, `${id} ${a} vs ${b} never finished`);
        const who = state.turn;
        const move = game.computerMove(state, who, levels[who]);
        assert.ok(move, `${id} ${levels[who]} returned no move`);
        assert.strictEqual(game.applyMove(state, who, move, two), null, `${id} ${levels[who]} played ${JSON.stringify(move)}`);
      }
    }
  }
}

// RFC 8291 Appendix A: the encrypted body must match byte for byte.
function testPushEncryptionVector() {
  const push = require('../server/push');
  const serverEcdh = crypto.createECDH('prime256v1');
  serverEcdh.setPrivateKey(Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', 'base64url'));
  const body = push.encrypt('When I grow up, I want to be a watermelon', {
    keys: { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' },
  }, { salt: Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url'), serverEcdh });
  assert.strictEqual(body.toString('base64url'),
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
  assert.strictEqual(push.cleanSubscription({ endpoint: 'https://evil.example/x', keys: {} }), null);
}

// A stand-in push service: records each POST; `status` is what it answers.
function startFakePush() {
  const received = [];
  const fake = { received, status: 201 };
  fake.server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      received.push({ path: req.url, headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(fake.status);
      res.end();
    });
  });
  return new Promise(resolve => fake.server.listen(0, '127.0.0.1', () => resolve(fake)));
}

// What the browser does with a push: decrypt the aes128gcm body.
function decryptPush(body, uaEcdh, authSecret) {
  const salt = body.subarray(0, 16);
  const idLen = body.readUInt8(20);
  const asPublic = body.subarray(21, 21 + idLen);
  const shared = uaEcdh.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaEcdh.getPublicKey(), asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret, keyInfo, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const data = body.subarray(21 + idLen);
  const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(data.subarray(data.length - 16));
  const plain = Buffer.concat([decipher.update(data.subarray(0, data.length - 16)), decipher.final()]);
  assert.strictEqual(plain[plain.length - 1], 2);
  return JSON.parse(plain.subarray(0, plain.length - 1).toString('utf8'));
}

function verifyVapid(headers, publicKey, origin) {
  const match = String(headers.authorization).match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/);
  assert.ok(match, 'vapid authorization header');
  assert.strictEqual(match[4], publicKey);
  const raw = Buffer.from(publicKey, 'base64url');
  const key = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') } });
  assert.ok(crypto.verify('sha256', Buffer.from(`${match[1]}.${match[2]}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(match[3], 'base64url')));
  const claims = JSON.parse(Buffer.from(match[2], 'base64url').toString('utf8'));
  assert.strictEqual(claims.aud, origin);
  assert.ok(claims.exp > Date.now() / 1000 && /^(mailto:|https:)/.test(claims.sub));
  assert.strictEqual(headers['content-encoding'], 'aes128gcm');
  assert.ok(Number(headers.ttl) > 0);
}

async function waitFor(check, ms = 2000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (check()) return true; await delay(25); }
  return check();
}

async function testTurnAlerts(port, fake) {
  const key = await request(port, 'GET', '/api/push/key', null);
  assert.strictEqual(key.status, 200);
  assert.strictEqual(Buffer.from(key.data.publicKey, 'base64url').length, 65);

  const host = await request(port, 'POST', '/api/create', { game: 'connectfour', name: 'John' });
  const sis = await request(port, 'POST', '/api/join', { room: host.data.room, name: 'Sis' });
  const room = host.data.room;
  const as = who => ({ Authorization: `Bearer ${who.data.token}` });
  const move = (who, c) => request(port, 'POST', '/api/move', { room, move: { c } }, as(who));

  const uaEcdh = crypto.createECDH('prime256v1');
  uaEcdh.generateKeys();
  const authSecret = crypto.randomBytes(16);
  const subscription = { endpoint: `${pushOrigin}/push/sis`, keys: { p256dh: uaEcdh.getPublicKey().toString('base64url'), auth: authSecret.toString('base64url') } };
  const subscribe = sub => request(port, 'POST', '/api/push/subscribe', { room, subscription: sub }, as(sis));

  assert.strictEqual((await subscribe({ ...subscription, endpoint: 'https://evil.example/x' })).status, 400);
  assert.strictEqual((await subscribe({ ...subscription, endpoint: 'https://web.push.apple.com:8443/x' })).status, 400);
  assert.strictEqual((await request(port, 'POST', '/api/push/subscribe', { room, subscription }, {})).status, 403);
  assert.strictEqual((await subscribe(subscription)).status, 200);
  const stored = await request(port, 'GET', `/api/state?room=${room}`, null, as(sis));
  assert.doesNotMatch(stored.raw, /push\/sis/, 'subscriptions never leave the server');

  // John moves while Sis is away: she gets one encrypted, signed alert.
  assert.strictEqual((await move(host, 0)).status, 200);
  assert.ok(await waitFor(() => fake.received.length === 1), 'alert delivered');
  const alert = fake.received[0];
  assert.strictEqual(alert.path, '/push/sis');
  verifyVapid(alert.headers, key.data.publicKey, pushOrigin);
  assert.deepStrictEqual(decryptPush(alert.body, uaEcdh, authSecret), {
    title: 'Connect Four', body: 'John moved. Your turn.', tag: room, url: `./?play=${room}`,
  });

  // Her own move alerts nobody (John has no alerts on).
  assert.strictEqual((await move(sis, 1)).status, 200);
  await delay(200);
  assert.strictEqual(fake.received.length, 1);

  // A browser that dropped the subscription answers 410: the server forgets it.
  fake.status = 410;
  assert.strictEqual((await move(host, 0)).status, 200);
  assert.ok(await waitFor(() => fake.received.length === 2));
  await delay(400);
  const afterGone = JSON.parse(fs.readFileSync(dataFile, 'utf8')).rooms[room].players.B;
  assert.strictEqual(afterGone.push, undefined);
  fake.status = 201;

  // With her game screen open (seen=1 polls), she gets no alert.
  assert.strictEqual((await subscribe(subscription)).status, 200);
  await request(port, 'GET', `/api/state?room=${room}&seen=1`, null, as(sis));
  assert.strictEqual((await move(sis, 1)).status, 200);
  assert.strictEqual((await move(host, 0)).status, 200);
  await delay(300);
  assert.strictEqual(fake.received.length, 2);

  // Turning alerts off removes the device.
  assert.strictEqual((await request(port, 'POST', '/api/push/unsubscribe', { room, endpoint: subscription.endpoint }, as(sis))).status, 200);
  await delay(400);
  assert.strictEqual(JSON.parse(fs.readFileSync(dataFile, 'utf8')).rooms[room].players.B.push, undefined);
}

function fleet() {
  return [
    { name: 'Carrier', cells: ['0,0', '0,1', '0,2', '0,3', '0,4'] },
    { name: 'Battleship', cells: ['1,0', '1,1', '1,2', '1,3'] },
    { name: 'Cruiser', cells: ['2,0', '2,1', '2,2'] },
    { name: 'Submarine', cells: ['3,0', '3,1', '3,2'] },
    { name: 'Destroyer', cells: ['4,0', '4,1'] },
  ];
}

async function main() {
  testUnoTurnSyncAndSorting();
  testMancalaMoveIdentity();
  testDotsBoxesScoring();
  testBattleshipCanonicalCells();
  testReversiFlipsAndPasses();
  testCheckersJumpsAndKings();
  testGomokuFiveInARow();
  testPigPotsAndPigs();
  testClockSync();
  testStopwatchRules();
  testBotLevelsPlayLegalGames();
  testPushEncryptionVector();
  const fakePush = await startFakePush();
  pushOrigin = `http://127.0.0.1:${fakePush.server.address().port}`;
  try { fs.unlinkSync(dataFile); } catch {}
  fs.writeFileSync(dataFile, JSON.stringify({
    rooms: {
      OLDD: { code: 'OLDD', createdAt: 1, players: {}, state: {} },
    },
  }));

  let child = spawnServer();
  let port = await waitForServer(child);
  try {
    const page = await request(port, 'GET', '/', null);
    assert.strictEqual(page.status, 200);
    assert.match(page.raw, /TURN-BASED GAMES/);
    assert.match(page.raw, /connectFour/);
    assert.doesNotMatch(page.raw, /fonts\.googleapis|fonts\.gstatic/);
    assert.match(page.headers['content-security-policy'], /default-src 'self'/);
    assert.strictEqual((page.raw.match(/<script src="app\.js"><\/script>/g) || []).length, 1);
    testGameCodeOnDemand(page.raw);

    const stopwatchPage = await request(port, 'GET', '/timer.html', null);
    assert.strictEqual(stopwatchPage.status, 200);
    assert.match(stopwatchPage.raw, /<title>Shared Stopwatch<\/title>/);
    assert.match(stopwatchPage.raw, /<script src="clocksync\.js"><\/script>\s*<script src="stopwatch-rules\.js"><\/script>\s*<script src="timer\.js"><\/script>/);
    for (const file of ['/clocksync.js', '/stopwatch-rules.js']) assert.strictEqual((await request(port, 'GET', file, null)).status, 200, file);
    // every stopwatch picture the page names must be served
    const stopwatchArt = [...new Set(stopwatchPage.raw.match(/art\/stopwatch\/[\w-]+\.svg/g))];
    assert.ok(stopwatchArt.length >= 15, `only ${stopwatchArt.length} stopwatch pictures named`);
    for (const file of stopwatchArt) assert.strictEqual((await request(port, 'GET', `/${file}`, null)).status, 200, file);
    const timerCreated = await request(port, 'POST', '/api/timer/create', {});
    assert.strictEqual(timerCreated.status, 200);
    const timerQuery = `?id=${timerCreated.data.id}`;
    const timerState = `/api/timer/state${timerQuery}`;
    const timerTap = `/api/timer/tap${timerQuery}`;
    // Phone A's clock runs ahead by 2 minutes; phone B's runs behind by 1 minute.
    // Their delayed requests must still yield the elapsed time between taps.
    const startAt = Date.now() - 1700;
    const start = await request(port, 'POST', timerTap, {
      action: 'start', revision: 0, localAt: startAt + 120000, offsetMs: -120000, uncertaintyMs: 12,
    });
    assert.strictEqual(start.status, 200);
    const otherPhone = await request(port, 'GET', timerState, null);
    assert.strictEqual(otherPhone.data.startedAt, startAt);
    const stop = await request(port, 'POST', timerTap, {
      action: 'stop', revision: 1, localAt: startAt + 1234 - 60000, offsetMs: 60000, uncertaintyMs: 18,
    });
    assert.strictEqual(stop.status, 200);
    assert.strictEqual(stop.data.stoppedAt - stop.data.startedAt, 1234);
    assert.strictEqual(stop.data.errorMs, 30);
    const duplicateStop = await request(port, 'POST', timerTap, {
      action: 'stop', revision: 1, localAt: Date.now(), offsetMs: 0, uncertaintyMs: 10,
    });
    assert.strictEqual(duplicateStop.status, 409);
    const finalTimer = await request(port, 'GET', timerState, null);
    assert.strictEqual(finalTimer.data.stoppedAt, stop.data.stoppedAt);
    // start again resumes; a lap needs no revision; reset only once stopped
    const tapAt = (action, revision, localAt, uncertaintyMs = 5) => request(port, 'POST', timerTap, { action, revision, localAt, offsetMs: 0, uncertaintyMs });
    const resumeAt = Date.now();
    const resumed = await tapAt('start', 2, resumeAt);
    assert.strictEqual(resumed.status, 200);
    assert.strictEqual(resumed.data.carriedMs, 1234);
    assert.strictEqual(resumed.data.startError, 35);
    const lapped = await tapAt('lap', 0, resumeAt + 1, 4);
    assert.strictEqual(lapped.status, 200);
    assert.deepStrictEqual(lapped.data.laps, [{ elapsed: 1235, errorMs: 39 }]);
    assert.strictEqual((await tapAt('reset', 4, resumeAt + 1)).status, 409);
    const paused = await tapAt('stop', 4, resumeAt + 2);
    assert.strictEqual(paused.status, 200);
    assert.strictEqual(paused.data.carriedMs + paused.data.stoppedAt - paused.data.startedAt, 1236);
    assert.strictEqual(paused.data.errorMs, 40);
    assert.strictEqual((await tapAt('lap', 5, resumeAt + 3)).status, 409);
    assert.strictEqual((await tapAt('jump', 5, resumeAt + 3)).status, 400);
    const cleared = await tapAt('reset', 5, resumeAt + 3);
    assert.strictEqual(cleared.status, 200);
    assert.strictEqual(cleared.data.startedAt, null);
    assert.strictEqual(cleared.data.carriedMs, 0);
    assert.deepStrictEqual(cleared.data.laps, []);
    // every reply lists what the server can do, for a page newer than the running server
    assert.deepStrictEqual(cleared.data.actions, ['start', 'stop', 'lap', 'reset']);
    assert.deepStrictEqual((await request(port, 'GET', timerState, null)).data.actions, cleared.data.actions);
    // A phone that never heard the answer sends the same tap again: it counts once.
    const keyedStart = { key: 'abcdef0123456789', action: 'start', revision: 6, localAt: Date.now(), offsetMs: 0, uncertaintyMs: 5 };
    const firstTry = await request(port, 'POST', timerTap, keyedStart);
    assert.strictEqual(firstTry.status, 200);
    assert.strictEqual(firstTry.data.revision, 7);
    const secondTry = await request(port, 'POST', timerTap, keyedStart);
    assert.strictEqual(secondTry.status, 200, 'the same tap again is answered, not refused');
    assert.strictEqual(secondTry.data.revision, 7);
    assert.strictEqual(secondTry.data.startedAt, firstTry.data.startedAt);
    const keyedLap = { key: 'lap00000001', action: 'lap', revision: 7, localAt: Date.now(), offsetMs: 0, uncertaintyMs: 5 };
    await request(port, 'POST', timerTap, keyedLap);
    assert.strictEqual((await request(port, 'POST', timerTap, keyedLap)).data.laps.length, 1, 'a lap sent twice is one lap');
    assert.strictEqual((await tapAt('stop', 8, Date.now())).status, 200);
    assert.strictEqual((await tapAt('reset', 9, Date.now())).status, 200);
    // A tap held while the phone had no connection still counts, at the time it was made.
    const heldAt = Date.now() - 60000;
    const held = await tapAt('start', 10, heldAt);
    assert.strictEqual(held.status, 200);
    assert.strictEqual(held.data.startedAt, heldAt);
    const tooOld = await tapAt('stop', 11, Date.now() - 130000);
    assert.strictEqual(tooOld.status, 400);
    assert.ok(!tooOld.data.resync);
    const fromTheFuture = await tapAt('stop', 11, Date.now() + 5000);
    assert.strictEqual(fromTheFuture.status, 400);
    assert.strictEqual(fromTheFuture.data.resync, true, 'a tap from the future tells the phone to sync again');
    assert.strictEqual((await request(port, 'GET', timerState, null)).data.revision, 11);

    const traversal = await request(port, 'GET', '/..%2Fpackage.json', null);
    assert.strictEqual(traversal.status, 403);

    // Static files: compressed when the browser accepts it, and not sent again when unchanged.
    assert.ok(page.headers.etag, 'static files carry an ETag');
    assert.strictEqual(page.headers['content-encoding'], undefined);
    const zipped = await requestBytes(port, '/app.js', { 'Accept-Encoding': 'gzip, deflate' });
    assert.strictEqual(zipped.headers['content-encoding'], 'gzip');
    assert.strictEqual(zipped.headers.vary, 'Accept-Encoding');
    const appSource = fs.readFileSync(path.join(root, 'public', 'app.js'));
    assert.ok(zipped.body.length < appSource.length / 2, 'app.js is sent compressed');
    assert.ok(zlib.gunzipSync(zipped.body).equals(appSource), 'the compressed copy unpacks to the file');
    const unchanged = await requestBytes(port, '/app.js', { 'If-None-Match': zipped.headers.etag });
    assert.strictEqual(unchanged.status, 304);
    assert.strictEqual(unchanged.body.length, 0);
    const picture = await requestBytes(port, '/art/home.png', { 'Accept-Encoding': 'gzip' });
    assert.strictEqual(picture.headers['content-encoding'], undefined);
    assert.ok(picture.body.equals(fs.readFileSync(path.join(root, 'public', 'art', 'home.png'))));
    assert.strictEqual((await requestBytes(port, '/games', {})).status, 404);

    await testTurnAlerts(port, fakePush);

    const unknownGame = await request(port, 'POST', '/api/create', { game: 'not-a-game' });
    assert.strictEqual(unknownGame.status, 400);

    const oversized = await request(port, 'POST', '/api/create', { padding: 'x'.repeat(70 * 1024) });
    assert.strictEqual(oversized.status, 413);

    const created = await request(port, 'POST', '/api/create', { game: 'battleship', name: 'Alpha' });
    assert.strictEqual(created.status, 200);
    assert.strictEqual(created.data.you, 'A');
    assert.match(created.data.room, /^[A-Z2-9]{4}$/);
    await delay(350);
    const firstSave = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    assert.strictEqual(firstSave.rooms[created.data.room].players.A.name, 'Alpha');
    assert.strictEqual(firstSave.rooms.OLDD, undefined);

    const joined = await request(port, 'POST', '/api/join', { room: created.data.room, name: 'Bravo' });
    assert.strictEqual(joined.status, 200);
    assert.strictEqual(joined.data.you, 'B');
    await delay(350);
    assert.strictEqual(JSON.parse(fs.readFileSync(dataFile, 'utf8')).rooms[created.data.room].players.B.name, 'Bravo');

    const stateWithoutToken = await request(port, 'GET', `/api/state?room=${created.data.room}`, null);
    assert.strictEqual(stateWithoutToken.status, 403);

    const stateA = await request(port, 'GET', `/api/state?room=${created.data.room}`, null, {
      Authorization: `Bearer ${created.data.token}`,
    });
    assert.strictEqual(stateA.status, 200);
    assert.strictEqual(stateA.data.opponentJoined, true);
    assert.strictEqual(stateA.data.view.phase, 'placing');

    const setupA = await request(port, 'POST', '/api/setup', {
      room: created.data.room,
      ships: fleet(),
    }, {
      Authorization: `Bearer ${created.data.token}`,
    });
    assert.strictEqual(setupA.status, 200);

    const setupB = await request(port, 'POST', '/api/setup', {
      room: joined.data.room,
      token: joined.data.token,
      ships: fleet(),
    });
    assert.strictEqual(setupB.status, 200);

    const afterSetup = await request(port, 'GET', `/api/state?room=${created.data.room}`, null, {
      Authorization: `Bearer ${created.data.token}`,
    });
    assert.strictEqual(afterSetup.status, 200);
    assert.strictEqual(afterSetup.data.view.phase, 'battle');
    assert.match(afterSetup.data.view.turn, /^[AB]$/);

    const shooter = afterSetup.data.view.turn === 'A' ? created.data : joined.data;
    const move = await request(port, 'POST', '/api/move', {
      room: created.data.room,
      move: { r: 0, c: 0 },
    }, {
      Authorization: `Bearer ${shooter.token}`,
    });
    assert.strictEqual(move.status, 200);

    const connectCreated = await request(port, 'POST', '/api/create', { game: 'connectfour', name: 'Red' });
    assert.strictEqual(connectCreated.status, 200);
    assert.strictEqual(connectCreated.data.game, 'connectfour');

    const connectJoined = await request(port, 'POST', '/api/join', { room: connectCreated.data.room, name: 'Gold' });
    assert.strictEqual(connectJoined.status, 200);

    const connectState = await request(port, 'GET', `/api/state?room=${connectCreated.data.room}`, null, {
      Authorization: `Bearer ${connectCreated.data.token}`,
    });
    assert.strictEqual(connectState.status, 200);
    assert.strictEqual(connectState.data.view.ui, 'connectfour');
    assert.strictEqual(connectState.data.view.phase, 'battle');
    assert.deepStrictEqual(connectState.data.view.legalMoves, [0, 1, 2, 3, 4, 5, 6]);

    const connectMove = await request(port, 'POST', '/api/move', {
      room: connectCreated.data.room,
      token: connectCreated.data.token,
      move: { c: 3 },
    });
    assert.strictEqual(connectMove.status, 200);

    const connectAfterMove = await request(port, 'GET', `/api/state?room=${connectCreated.data.room}`, null, {
      Authorization: `Bearer ${connectCreated.data.token}`,
    });
    assert.strictEqual(connectAfterMove.status, 200);
    assert.strictEqual(connectAfterMove.data.view.moveNumber, 1);
    assert.deepStrictEqual(
      connectAfterMove.data.view.moveLog.map(entry => [entry.n, entry.by, entry.r, entry.c, entry.win, entry.draw]),
      [[1, 'A', 5, 3, null, false]],
    );

    const dotsCreated = await request(port, 'POST', '/api/create', { game: 'dotsboxes', name: 'Dot' });
    assert.strictEqual(dotsCreated.status, 200);
    assert.strictEqual(dotsCreated.data.game, 'dotsboxes');

    const dotsJoined = await request(port, 'POST', '/api/join', { room: dotsCreated.data.room, name: 'Box' });
    assert.strictEqual(dotsJoined.status, 200);

    const dotsState = await request(port, 'GET', `/api/state?room=${dotsCreated.data.room}`, null, {
      Authorization: `Bearer ${dotsCreated.data.token}`,
    });
    assert.strictEqual(dotsState.status, 200);
    assert.strictEqual(dotsState.data.view.ui, 'dotsboxes');
    assert.strictEqual(dotsState.data.view.phase, 'battle');
    assert.strictEqual(dotsState.data.view.legalMoves.length, 40);

    const dotsMove = await request(port, 'POST', '/api/move', {
      room: dotsCreated.data.room,
      move: { type: 'h', r: 0, c: 0 },
    }, {
      Authorization: `Bearer ${dotsCreated.data.token}`,
    });
    assert.strictEqual(dotsMove.status, 200);

    const dotsAfterMove = await request(port, 'GET', `/api/state?room=${dotsCreated.data.room}`, null, {
      Authorization: `Bearer ${dotsCreated.data.token}`,
    });
    assert.strictEqual(dotsAfterMove.status, 200);
    assert.strictEqual(dotsAfterMove.data.view.moveNumber, 1);
    assert.strictEqual(dotsAfterMove.data.view.edges.h[0][0], 'A');
    assert.strictEqual(dotsAfterMove.data.view.turn, 'B');

    const botCreated = await request(port, 'POST', '/api/create', {
      game: 'connectfour',
      name: 'Human',
      bot: true,
      level: 'easy',
    });
    assert.strictEqual(botCreated.status, 200);
    assert.strictEqual(botCreated.data.bot, true);
    assert.strictEqual(botCreated.data.level, 'easy');

    const botInitial = await request(port, 'GET', `/api/state?room=${botCreated.data.room}`, null, {
      Authorization: `Bearer ${botCreated.data.token}`,
    });
    assert.strictEqual(botInitial.status, 200);
    assert.strictEqual(botInitial.data.opponentName, 'Botty');
    assert.strictEqual(botInitial.data.botLevel, 'easy');
    assert.strictEqual(botInitial.data.view.turn, 'A');

    const oddLevel = await request(port, 'POST', '/api/create', { game: 'mancala', name: 'Human', bot: true, level: 'nightmare' });
    assert.strictEqual(oddLevel.data.level, 'normal');

    const botJoinDeny = await request(port, 'POST', '/api/join', {
      room: botCreated.data.room,
      name: 'Unexpected',
    });
    assert.strictEqual(botJoinDeny.status, 409);

    // Botty has no token; a request with none must not be treated as Botty.
    const tokenless = await request(port, 'GET', `/api/state?room=${botCreated.data.room}`, null, {});
    assert.strictEqual(tokenless.status, 403);
    const tokenlessMove = await request(port, 'POST', '/api/move', { room: botCreated.data.room, move: { c: 0 } }, {});
    assert.notStrictEqual(tokenlessMove.status, 200);

    const humanBotMove = await request(port, 'POST', '/api/move', {
      room: botCreated.data.room,
      move: { c: 3 },
    }, {
      Authorization: `Bearer ${botCreated.data.token}`,
    });
    assert.strictEqual(humanBotMove.status, 200);
    await delay(5);

    const botAfterMove = await request(port, 'GET', `/api/state?room=${botCreated.data.room}`, null, {
      Authorization: `Bearer ${botCreated.data.token}`,
    });
    assert.strictEqual(botAfterMove.status, 200);
    assert.strictEqual(botAfterMove.data.view.turn, 'A');
    assert.strictEqual(botAfterMove.data.view.board.flat().filter(Boolean).length, 2);

    for (const game of ['battleship', 'dotsboxes', 'mancala', 'onecard', 'ultimatettt', 'reversi', 'checkers', 'pig', 'gomoku']) {
      const availableBot = await request(port, 'POST', '/api/create', {
        game,
        name: 'Human',
        bot: true,
      });
      assert.strictEqual(availableBot.status, 200);
      const availableState = await request(port, 'GET', `/api/state?room=${availableBot.data.room}`, null, {
        Authorization: `Bearer ${availableBot.data.token}`,
      });
      assert.strictEqual(availableState.status, 200);
      assert.strictEqual(availableState.data.opponentJoined, true);
      assert.strictEqual(availableState.data.opponentName, 'Botty');
    }

    const oneCreated = await request(port, 'POST', '/api/create', { game: 'onecard', name: 'Host' });
    assert.strictEqual(oneCreated.status, 200);
    assert.strictEqual(oneCreated.data.game, 'onecard');

    const oneJoinB = await request(port, 'POST', '/api/join', { room: oneCreated.data.room, name: 'Blue' });
    assert.strictEqual(oneJoinB.status, 200);
    assert.strictEqual(oneJoinB.data.you, 'B');

    const oneJoinC = await request(port, 'POST', '/api/join', { room: oneCreated.data.room, name: 'Green' });
    assert.strictEqual(oneJoinC.status, 200);
    assert.strictEqual(oneJoinC.data.you, 'C');

    const oneLobby = await request(port, 'GET', `/api/state?room=${oneCreated.data.room}`, null, {
      Authorization: `Bearer ${oneCreated.data.token}`,
    });
    assert.strictEqual(oneLobby.status, 200);
    assert.strictEqual(oneLobby.data.view.ui, 'onecard');
    assert.strictEqual(oneLobby.data.view.phase, 'lobby');
    assert.strictEqual(oneLobby.data.view.canStart, true);
    assert.strictEqual(oneLobby.data.players.length, 3);

    const oneStart = await request(port, 'POST', '/api/move', {
      room: oneCreated.data.room,
      token: oneCreated.data.token,
      move: { action: 'start' },
    });
    assert.strictEqual(oneStart.status, 200);

    const oneState = await request(port, 'GET', `/api/state?room=${oneCreated.data.room}`, null, {
      Authorization: `Bearer ${oneCreated.data.token}`,
    });
    assert.strictEqual(oneState.status, 200);
    assert.strictEqual(oneState.data.view.phase, 'battle');
    assert.strictEqual(oneState.data.view.hand.length, 7);
    assert.strictEqual(oneState.data.view.players.length, 3);

    const oneJoinDeny = await request(port, 'POST', '/api/join', { room: oneCreated.data.room, name: 'Late' });
    assert.strictEqual(oneJoinDeny.status, 409);

    const badJoin = await request(port, 'POST', '/api/join', { room: created.data.room, name: 'Extra' });
    assert.strictEqual(badJoin.status, 409);

    await delay(350);
    const savedBotRoom = JSON.parse(fs.readFileSync(dataFile, 'utf8')).rooms[botCreated.data.room];
    assert.strictEqual(savedBotRoom.botRoom, true);
    assert.strictEqual(savedBotRoom.players.B.name, 'Botty');

    const expectedBoard = botAfterMove.data.view.board;
    child.kill();
    await waitForExit(child);
    child = spawnServer();
    port = await waitForServer(child);

    const resumedBot = await request(port, 'GET', `/api/state?room=${botCreated.data.room}`, null, {
      Authorization: `Bearer ${botCreated.data.token}`,
    });
    assert.strictEqual(resumedBot.status, 200);
    assert.strictEqual(resumedBot.data.opponentName, 'Botty');
    assert.deepStrictEqual(resumedBot.data.view.board, expectedBoard);
  } finally {
    fakePush.server.close();
    child.kill();
    try { fs.unlinkSync(dataFile); } catch {}
    try { fs.unlinkSync(`${dataFile}.tmp`); } catch {}
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
