(function registerTurnBasedGamesRegistry(root) {
  const existing = root.TurnBasedGamesRegistry;
  const games = existing && existing.games ? existing.games : {};

  function registerGame(definition) {
    if (!definition || !definition.id || !definition.module) {
      throw new Error('Game registrations require id and module.');
    }
    games[definition.id] = {
      name: definition.name || definition.id,
      description: definition.description || '',
      supportsComputer: !!definition.supportsComputer,
      ui: definition.ui || definition.id,
      ...definition,
    };
    root.TurnBasedGames = root.TurnBasedGames || {};
    root.TurnBasedGames[definition.id] = definition.module;
    return games[definition.id];
  }

  function getGame(id) {
    return games[id] || null;
  }

  function listGames() {
    return Object.values(games);
  }

  // The home screen shows one shelf of games at a time. Shelves in order, each with its
  // games in the order shown; every game sits on exactly one (test/smoke.js checks). A
  // game left off every shelf still shows up, on a last shelf of its own.
  const shelves = [
    { id: 'board', name: 'Board', games: ['connectfour', 'checkers', 'reversi', 'gomoku', 'mancala'] },
    { id: 'paper', name: 'Pen & paper', short: 'Paper', games: ['battleship', 'dotsboxes', 'ultimatettt'] },
    { id: 'table', name: 'Cards & dice', games: ['onecard', 'pig'] },
  ];
  function listShelves() {
    const placed = new Set(shelves.flatMap(shelf => shelf.games));
    const others = Object.keys(games).filter(id => !placed.has(id));
    return shelves.map(shelf => ({ ...shelf, games: shelf.games.filter(id => games[id]) }))
      .concat(others.length ? [{ id: 'more', name: 'More', games: others }] : [])
      .filter(shelf => shelf.games.length);
  }

  // What the home screen needs to list the games before any of their files are here. A
  // game's own file registers again when it loads, with the same details plus its rules
  // module. test/smoke.js fails if this list and the games' own details ever disagree.
  [
    { id: 'battleship', name: 'Battleship', description: 'Classic hidden-fleet naval combat with one shot per turn.', supportsComputer: true, ui: 'battleship' },
    { id: 'connectfour', name: 'Connect Four', description: 'Drop glowing command discs and connect four before your rival does.', supportsComputer: true, ui: 'connectfour' },
    { id: 'dotsboxes', name: 'Dots and Boxes', description: 'Draw lines, close boxes, and keep the turn when you score.', supportsComputer: true, ui: 'dotsboxes' },
    { id: 'onecard', name: 'One Card', description: 'Classic color-and-number shedding chaos for 2-4 players.', supportsComputer: true, ui: 'onecard', minPlayers: 2, maxPlayers: 4 },
    { id: 'mancala', name: 'Mancala', description: 'Sow seeds around the board. Capture the most in your store to win.', supportsComputer: true, ui: 'mancala' },
    { id: 'ultimatettt', name: 'Ultimate Tic-Tac-Toe', description: 'Win three small boards in a row. Your move picks their next board.', supportsComputer: true, ui: 'ultimatettt' },
    { id: 'reversi', name: 'Reversi', description: 'Flip their discs by trapping them between yours. Most discs wins.', supportsComputer: true, ui: 'reversi' },
    { id: 'checkers', name: 'Checkers', description: 'Jump their pieces, crown your own. Take them all or leave them no move.', supportsComputer: true, ui: 'checkers' },
    { id: 'pig', name: 'Pig', description: 'Roll two dice and bank the pot, or risk it for more. First to 100 wins.', supportsComputer: true, ui: 'pig', minPlayers: 2, maxPlayers: 4 },
    { id: 'gomoku', name: 'Gomoku', description: 'Take turns placing stones. Five in a row, any direction, wins.', supportsComputer: true, ui: 'gomoku' },
  ].forEach(listed => { if (!games[listed.id]) games[listed.id] = listed; });

  root.TurnBasedGamesRegistry = { games, registerGame, getGame, listGames, listShelves };
})(window);
