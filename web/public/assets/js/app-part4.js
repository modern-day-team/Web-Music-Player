'use strict';
function updateModeButton() {
  const btn = $('#btn-mode');
  const icon = $('#mode-icon');
  if (!btn || !icon) return;
  const mode = PLAY_MODES.find(function(m) { return m.key === State.playMode; }) || PLAY_MODES[0];
  btn.title = mode.label;
  icon.innerHTML = mode.icon;
  btn.classList.toggle('mode-active', State.playMode !== 'list_loop');
}

function generateShuffleOrder() {
  const n = State.songs.length;
  State.shuffleOrder = [];
  for (let i = 0; i < n; i++) State.shuffleOrder.push(i);
  // Fisher-Yates
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = State.shuffleOrder[i];
    State.shuffleOrder[i] = State.shuffleOrder[j];
    State.shuffleOrder[j] = tmp;
  }
  if (State.index >= 0) {
    const pos = State.shuffleOrder.indexOf(State.index);
    if (pos > 0) {
      State.shuffleOrder.splice(pos, 1);
      State.shuffleOrder.unshift(State.index);
    }
    State.shuffleIdx = 0;
  } else {
    State.shuffleIdx = 0;
  }
}

function getNextIndex() {
  const n = State.songs.length;
  if (n === 0) return -1;
  switch (State.playMode) {
    case 'single_loop': return State.index;
    case 'list_loop': return (State.index + 1) % n;
    case 'list_play': return State.index >= n - 1 ? -1 : State.index + 1;
    case 'shuffle':
      State.shuffleIdx++;
      if (State.shuffleIdx >= State.shuffleOrder.length) {
        generateShuffleOrder();
        State.shuffleIdx = 0;
      }
      return State.shuffleOrder[State.shuffleIdx];
    default: return (State.index + 1) % n;
  }
}

function getPrevIndex() {
  const n = State.songs.length;
  if (n === 0) return -1;
  switch (State.playMode) {
    case 'single_loop': return State.index;
    case 'list_loop': return (State.index - 1 + n) % n;
    case 'list_play': return State.index <= 0 ? -1 : State.index - 1;
    case 'shuffle':
      State.shuffleIdx = Math.max(0, State.shuffleIdx - 1);
      return State.shuffleOrder[State.shuffleIdx] || 0;
    default: return (State.index - 1 + n) % n;
  }
}

function bindModeButton() {
  const btn = $('#btn-mode');
  if (btn) btn.addEventListener('click', cyclePlayMode);
}
