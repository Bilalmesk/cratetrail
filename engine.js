// CrateTrail's dependency-free Sokoban rules. The UI owns animation, history
// and persistence; this module never changes an input state.
export const positionKey = (x, y) => `${x},${y}`;

const directions = Object.freeze({
  U: [0, -1], D: [0, 1], L: [-1, 0], R: [1, 0],
  ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0],
  u: [0, -1], d: [0, 1], l: [-1, 0], r: [1, 0],
});

// ASCII notation: # wall, space floor or exterior padding, . target,
// $ crate, @ player, * crate on target, + player on target.
// Only enclosed, non-wall cells form the playable floor. Padding outside an
// enclosed board stays void; an exposed player/crate/target is invalid.
export function parseLevel(rows) {
  if (!Array.isArray(rows) || rows.length < 3 ||
      rows.some(row => typeof row !== 'string' || /[^# .$@*+]/.test(row))) {
    throw new TypeError('Level must be enclosed ASCII Sokoban rows.');
  }
  const height = rows.length;
  const width = Math.max(...rows.map(row => row.length));
  if (width < 3 || width > 128 || height > 128) throw new RangeError('Invalid level dimensions.');
  const charAt = (x, y) => rows[y][x] ?? ' ';
  const outside = new Set();
  const queue = [];
  function visit(x, y) {
    if (x < 0 || y < 0 || x >= width || y >= height || charAt(x, y) === '#') return;
    const key = positionKey(x, y);
    if (outside.has(key)) return;
    outside.add(key);
    queue.push([x, y]);
  }
  for (let x = 0; x < width; x++) { visit(x, 0); visit(x, height - 1); }
  for (let y = 0; y < height; y++) { visit(0, y); visit(width - 1, y); }
  for (let i = 0; i < queue.length; i++) {
    const [x, y] = queue[i];
    for (const [dx, dy] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) visit(x + dx, y + dy);
  }
  const walls = new Set(), floor = new Set(), targets = new Set(), crates = new Set();
  let player = null;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const tile = charAt(x, y), key = positionKey(x, y);
      if (tile === '#') { walls.add(key); continue; }
      if (outside.has(key)) {
        if (tile !== ' ') throw new Error('Level contains an exposed piece or target.');
        continue;
      }
      floor.add(key);
      if (tile === '.' || tile === '*' || tile === '+') targets.add(key);
      if (tile === '$' || tile === '*') crates.add(key);
      if (tile === '@' || tile === '+') {
        if (player !== null) throw new Error('Level must contain exactly one player.');
        player = { x, y };
      }
    }
  }
  if (!player || !crates.size || crates.size !== targets.size) {
    throw new Error('Level needs one player and equal nonzero crate and target counts.');
  }
  return { width, height, walls, floor, targets, crates, player, moves: 0, pushes: 0 };
}

export function move(state, dir) {
  if (typeof dir !== 'string' || !Object.hasOwn(directions, dir)) return state;
  const [dx, dy] = directions[dir];
  const x = state.player.x + dx, y = state.player.y + dy;
  const next = positionKey(x, y);
  if (!state.floor.has(next)) return state;
  if (!state.crates.has(next)) {
    return { ...state, player: { x, y }, moves: state.moves + 1 };
  }
  const beyond = positionKey(x + dx, y + dy);
  if (!state.floor.has(beyond) || state.crates.has(beyond)) return state;
  const crates = new Set(state.crates);
  crates.delete(next);
  crates.add(beyond);
  return { ...state, crates, player: { x, y }, moves: state.moves + 1, pushes: state.pushes + 1 };
}

export function isSolved(state) {
  return state.crates.size === state.targets.size &&
    state.crates.size > 0 && [...state.crates].every(key => state.targets.has(key));
}

export function cloneState(state) {
  return {
    ...state, player: {...state.player},
    walls: new Set(state.walls), floor: new Set(state.floor),
    targets: new Set(state.targets), crates: new Set(state.crates),
  };
}
