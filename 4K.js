// ==UserScript==
// @name         4K
// @namespace    http://tampermonkey.net/
// @version      7.0.4
// @description  Reliable, maintainable Blackjack automation for your own site
// @match        https://luckybird.io/blackJack
// @match        https://luckybird.io/game/blackJack
// @match        https://luckybird.io/blackJack_m
// @match        https://luckybird.io/game/blackJack_m
// @match        https://luckybird.io/blackjack
// @match        https://luckybird.io/game/blackjack
// @match        https://luckybird.io/blackjack_m
// @match        https://luckybird.io/game/blackjack_m
// @grant        GM_addStyle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @run-at       document-start
// ==/UserScript==

/* eslint-env browser */
/* global GM_addStyle, GM_getValue, GM_setValue, GM_registerMenuCommand */

(() => {
  'use strict';

  /* PassivePatch: make 'mousewheel' listeners passive by default to avoid DevTools "Violation" notices. */
  /* eslint-disable no-extend-native */
  const PassivePatch = (() => {
    const ENABLE = true; // set to false to disable globally
    const EVENTS = new Set(['mousewheel']); // keep narrow; do not add 'touchstart'/'wheel' unless you must
    let applied = false;

    function supportsPassive() {
      try {
        let ok = false;
        const opts = Object.defineProperty({}, 'passive', { get() { ok = true; return true; } });
        const noop = () => {};
        window.addEventListener('passive-test', noop, opts);
        window.removeEventListener('passive-test', noop, opts);
        return ok;
      } catch {
        return false;
      }
    }

    function apply() {
      if (applied || !ENABLE || !supportsPassive()) return;
      applied = true;
      const orig = EventTarget.prototype.addEventListener;
      EventTarget.prototype.addEventListener = function patched(type, listener, options) {
        let opts = options;
        if (EVENTS.has(type)) {
          if (opts == null) {
            opts = { passive: true };
          } else if (typeof opts === 'boolean') {
            opts = { capture: opts, passive: true };
          } else if (typeof opts === 'object' && !('passive' in opts)) {
            opts = { ...opts, passive: true };
          }
        }
        return orig.call(this, type, listener, opts);
      };
    }

    return { apply };
  })();
  PassivePatch.apply();
  /* eslint-enable no-extend-native */

  const CONFIG = {
    // Core pacing
    POLL_INTERVAL_MS: 250, // Main loop cadence (ms)
    ACTION_DELAY_MS: 500, // Delay after user action (ms)
    INSURANCE_ACTION_DELAY_MS: 750, // Delay after insurance button (ms)
    DEAL_CLICK_POST_DELAY_MS: 250, // Small delay after play/deal click
    DELAY_BETWEEN_SPLIT_HANDS_MS: 1000, // Wait before switching to second split hand

    // Waiting/timing bounds
    ACTION_BUTTON_WAIT_MS: 2000, // Reserved for future use
    MAX_RETRIES_FIND_GAME_INSTANCE: 25, // Vue/scene find retries
    MAX_RETRIES_GAME_PROPERTY: 8, // Finding .game on Vue instance
    MAX_WAIT_FOR_ACTION_CYCLES: 16, // Wait loops for action result
    MAX_DEAL_WAIT_CYCLES: 20, // Wait loops for dealing to start

    // Card reading
    CARD_READ_MAX_ATTEMPTS: 4, // Try to re-read a hand this many times
    CARD_READ_RETRY_INTERVAL_MS: 400, // Wait between card read attempts

    // Behavior toggles
    AUTO_START_BETTING: true, // Auto click Start if table is idle
    MAX_SPLIT_HANDS_ALLOWED: 1, // Prevent infinite splits (site-dependent)
    HIDE_UI_ELEMENTS: true, // Hide noisy site UI when running
    SUPPRESS_BALANCE_ERRORS: true, // Toggle console/error suppression

    // Logging
    LOG_LEVEL: GM_getValue('edgeSum_logLevel', 'info'), // 'silent'|'warn'|'info'|'debug'
    SAMPLE_EVERY_N_TICKS: 1 // Sample logging every N ticks
  };

  const LOG_ORDER = { silent: 0, warn: 1, info: 2, debug: 3 };

  const Logger = (() => {
    const colors = { INFO: '#9CA3AF', WARN: '#F59E0B', ERROR: '#EF4444', DEBUG: '#22D3EE' };
    let indent = 0;
    let tick = 0;
    const ok = lvl => LOG_ORDER[CONFIG.LOG_LEVEL] >= LOG_ORDER[lvl];
    const ts = () => {
      const d = new Date();
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
    };
    const out = (L, ...a) => {
      if (!ok(L.toLowerCase())) return;
      console.log(`%c[${ts()}][${L}] ${' '.repeat(indent * 2)}`, `color:${colors[L]}`, ...a);
    };
    return {
      info: (...a) => out('INFO', ...a),
      warn: (...a) => out('WARN', ...a),
      error: (...a) => out('ERROR', ...a),
      debug: (...a) => out('DEBUG', ...a),
      group: label => { if (ok('info')) { out('INFO', label); indent += 1; } },
      groupEnd: () => { if (indent) indent -= 1; },
      tick: () => { tick += 1; return tick; },
      shouldSample: () => CONFIG.SAMPLE_EVERY_N_TICKS <= 1 || tick % CONFIG.SAMPLE_EVERY_N_TICKS === 0,
      setLevel: lvl => { CONFIG.LOG_LEVEL = lvl; GM_setValue('edgeSum_logLevel', lvl); }
    };
  })();

  const Silencer = (() => {
    let enabled = false;
    let origConsoleError = null;
    const shouldSuppress = msg => typeof msg === 'string' && /balance(node)?/i.test(msg);
    const onError = e => {
      if (!enabled) return;
      if (shouldSuppress(e?.message)) { e.stopImmediatePropagation(); e.preventDefault(); return false; }
    };
    const onRejection = e => {
      if (!enabled) return;
      const r = e?.reason;
      const msg = typeof r === 'string' ? r : (r?.message || '');
      if (shouldSuppress(msg)) { e.preventDefault(); return false; }
    };
    return {
      enable() {
        if (enabled || !CONFIG.SUPPRESS_BALANCE_ERRORS) return;
        enabled = true;
        window.addEventListener('error', onError, true);
        window.addEventListener('unhandledrejection', onRejection, true);
        try {
          origConsoleError = origConsoleError || console.error.bind(console);
          console.error = function (...args) {
            if (args.some(a => typeof a === 'string' && shouldSuppress(a))) return;
            return origConsoleError(...args);
          };
        } catch {}
        Logger.debug('Silencer enabled.');
      },
      disable() {
        if (!enabled) return;
        enabled = false;
        window.removeEventListener('error', onError, true);
        window.removeEventListener('unhandledrejection', onRejection, true);
        try {
          if (origConsoleError) console.error = origConsoleError;
        } catch {}
        Logger.debug('Silencer disabled.');
      }
    };
  })();

  const BOT_STATES = {
    IDLE: 'IDLE',
    INITIALIZING_ROUND: 'INITIALIZING_ROUND',
    PLAYER_TURN: 'PLAYER_TURN',
    WAITING_FOR_ACTION_RESULT: 'WAITING_FOR_ACTION_RESULT',
    ROUND_ENDING: 'ROUND_ENDING',
    ERROR: 'ERROR'
  };

  const PLAYER_ACTIONS = {
    PLAY: 'play',
    HIT: 'hit',
    STAND: 'stand',
    SPLIT: 'split',
    DOUBLE: 'double',
    INSURANCE_NO: 'insuranceNoBtn',
    BUST: 'bust',
    BLACKJACK: 'blackjack'
  };

  const VUE_METHOD = {
    play: 'spinEvent',
    hit: 'clickHit',
    stand: 'clickStand',
    split: 'clickSpilt', // site-specific spelling
    double: 'clickDouble',
    insuranceNoBtn: 'clickNoInsurance'
  };

  // Site suit mapping: 1 → Diamonds, 2 → Hearts, 3 → Spades, 4 → Clubs
  const CARD = {
    RANKS: ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'],
    SUITS: [null, 'D', 'H', 'S', 'C']
  };

  class BotState {
    constructor() { this.reset(); }
    reset() {
      this.active = false;
      this.currentState = BOT_STATES.IDLE;
      this.actionLock = false;
      this.vue = null;
      this.gameInstance = null;
      this.p1 = null;
      this.p2 = null;
      this.playClicked = false;
      this.dealWait = 0;
      this.preActionHand = [];
      this.preActionScore = 0;
      this.lastAction = null;
      this.waitCounter = 0;
      this.roundJustEnded = false;
      this.retryFind = 0;
      this.retryGameProp = 0;
      this.handMeta = [{ doubled: false, naturalBJ: false }, { doubled: false, naturalBJ: false }];
      this.resetSplitState();
    }
    resetSplitState() {
      this.splitCount = 0;
      this.inSplit = false;
      this.splitIndex = 0;
      this.firstSplitResolved = false;
      this.stickyDealerUpcard = null;
      this.splitAttemptedThisRound = false;
      this.splitConfirmedThisRound = false;
      this.splitP2LenAtAttempt = 0;
    }
    setState(s) {
      if (this.currentState === s) return;
      this.currentState = s;
      switch (s) {
        case BOT_STATES.IDLE:
          this.playClicked = false;
          this.dealWait = 0;
          break;
        case BOT_STATES.INITIALIZING_ROUND:
          this.dealWait = 0;
          this.roundJustEnded = false;
          this.handMeta = [{ doubled: false, naturalBJ: false }, { doubled: false, naturalBJ: false }];
          this.resetSplitState();
          break;
        case BOT_STATES.PLAYER_TURN:
          this.lastAction = null;
          this.waitCounter = 0;
          this.actionLock = false;
          break;
        default:
          break;
      }
    }
    recordAction(a) { Logger.debug(`Action: ${a}`); }
  }

  const S = new BotState();
  const currentHandIndex = () => (S.inSplit ? S.splitIndex : 0);

  const Utils = {
    delay: ms => new Promise(r => setTimeout(r, ms)),
    checkForCaptcha: (() => {
      let cached = false;
      let last = 0;
      return () => {
        const now = performance.now();
        if (now - last < 250) return cached;
        last = now;
        const el = document.querySelector('#recaptcha-container, .captcha-modal');
        cached = !!(el && getComputedStyle(el).display !== 'none');
        return cached;
      };
    })(),
    hideUI: (() => {
      let cached = null;
      return function hide() {
        if (!CONFIG.HIDE_UI_ELEMENTS) return;
        if (!cached) {
          cached = Array.from(document.querySelectorAll(
            '.game-stats,.statistics-panel,.sidebar,.side-panel,.right-panel,.notifications,.toast-container,.alert-container,.chat-container,.chat-panel,.live-chat'
          ));
        }
        for (let i = 0; i < cached.length; i++) cached[i].style.display = 'none';
      };
    })(),
    getProp(obj, k) {
      return obj?.[k] ?? obj?.$data?.[k] ?? obj?.proxy?.[k] ?? obj?.ctx?.[k];
    },
    pretty(cards) {
      const Suit = { S: '♠', H: '♥', C: '♣', D: '♦' };
      return (cards || []).map(c => {
        if (!c) return '?';
        const rank = c.startsWith('10') ? '10' : c[0];
        const suit = c.startsWith('10') ? c.slice(2) : c.slice(1);
        return `${rank}${Suit[suit] || '?'}`;
      });
    }
  };

  const CardReader = {
    cardFromNode(node) {
      if (!node || typeof node.getPokerData !== 'function') return null;
      let d;
      try { d = node.getPokerData(); } catch { return null; }
      if (!d || d.number == null || d.color == null) return null;
      const n = d.number | 0;
      const c = d.color | 0;
      if (n < 1 || n > CARD.RANKS.length || c < 1 || c >= CARD.SUITS.length) return null;
      return CARD.RANKS[n - 1] + CARD.SUITS[c];
    },
    readArray(pokerArray, target) {
      target.length = 0;
      if (!pokerArray || !pokerArray.length) return 0;
      for (let i = 0; i < pokerArray.length; i++) {
        const v = this.cardFromNode(pokerArray[i]);
        if (v) target.push(v);
      }
      return target.length;
    },
    async readPlayerHand(st) {
      const frame = st.inSplit
        ? (st.splitIndex === 0 ? st.p1 : (st.p2 || st.gameInstance?.playerFrame2))
        : (st.p1 || st.gameInstance?.playerFrame);
      if (!frame) return [];
      const expected = frame.pokerArray?.length | 0;
      if (!expected) return [];
      let best = [];
      let prevJoin = '';
      for (let i = 1; i <= CONFIG.CARD_READ_MAX_ATTEMPTS; i++) {
        const tmp = [];
        this.readArray(frame.pokerArray, tmp);
        if (tmp.length === expected) {
          const j = tmp.join(',');
          if (i > 1 && j === prevJoin) return tmp;
          best = tmp;
          prevJoin = j;
        }
        if (i === CONFIG.CARD_READ_MAX_ATTEMPTS) return best.length ? best : tmp;
        await Utils.delay(CONFIG.CARD_READ_RETRY_INTERVAL_MS);
      }
      return best;
    },
    dealerUpcard(st) {
      const arr = st.gameInstance?.bankerFrame?.pokerArray;
      if (!arr || !arr.length) return null;
      for (let i = arr.length - 1; i >= 0; i--) {
        const c = this.cardFromNode(arr[i]);
        if (c) return c;
      }
      return null;
    }
  };

  const Strategy = {
    v(card) {
      if (!card) return 0;
      const r = card.startsWith('10') ? '10' : card[0].toUpperCase();
      if (r === 'A') return 1;
      if (r === 'K' || r === 'Q' || r === 'J' || r === '10') return 10;
      const n = r | 0;
      return (n >= 2 && n <= 9) ? n : 0;
    },
    score(hand) {
      if (!hand || hand.length === 0) return { score: 0, soft: false, isPair: false, cards: [] };
      let total = 0;
      let aces = 0;
      for (let i = 0; i < hand.length; i++) {
        const val = this.v(hand[i]);
        if (val === 1) { total += 11; aces += 1; } else { total += val; }
      }
      while (total > 21 && aces > 0) { total -= 10; aces -= 1; }
      const isPair = hand.length === 2 && this.v(hand[0]) === this.v(hand[1]);
      return { score: total, soft: aces > 0, isPair, cards: hand };
    },
    decideCode(player, dealerUp) {
      if (!player.cards.length || !dealerUp) return 'S';
      if (player.score >= 21) return 'S';
      const d = this.v(dealerUp);
      if (!d) return 'S';
      const hard = {
        9: { 2: 'Dh', 3: 'Dh', 4: 'Dh', 5: 'Dh', 6: 'Dh', 7: 'H', 8: 'H', 9: 'H', 10: 'H', 1: 'H' },
        10: { 2: 'Dh', 3: 'Dh', 4: 'Dh', 5: 'Dh', 6: 'Dh', 7: 'Dh', 8: 'Dh', 9: 'Dh', 10: 'H', 1: 'H' },
        11: { 2: 'Dh', 3: 'Dh', 4: 'Dh', 5: 'Dh', 6: 'Dh', 7: 'Dh', 8: 'Dh', 9: 'Dh', 10: 'Dh', 1: 'H' },
        12: { 2: 'H', 3: 'H', 4: 'S', 5: 'S', 6: 'S', 7: 'H', 8: 'H', 9: 'H', 10: 'H', 1: 'H' },
        13: { 2: 'S', 3: 'S', 4: 'S', 5: 'S', 6: 'S', 7: 'H', 8: 'H', 9: 'H', 10: 'H', 1: 'H' },
        14: { 2: 'S', 3: 'S', 4: 'S', 5: 'S', 6: 'S', 7: 'H', 8: 'H', 9: 'H', 10: 'H', 1: 'H' },
        15: { 2: 'S', 3: 'S', 4: 'S', 5: 'S', 6: 'S', 7: 'H', 8: 'H', 9: 'H', 10: 'H', 1: 'H' },
        16: { 2: 'S', 3: 'S', 4: 'S', 5: 'S', 6: 'S', 7: 'H', 8: 'H', 9: 'H', 10: 'H', 1: 'H' }
      };
      const soft = {
        13: { 2: 'H', 3: 'H', 4: 'H', 5: 'Dh', 6: 'Dh', 7: 'H', 8: 'H', 9: 'H', 10: 'H', 1: 'H' },
        14: { 2: 'H', 3: 'H', 4: 'H', 5: 'Dh', 6: 'Dh', 7: 'H', 8: 'H', 9: 'H', 10: 'H', 1: 'H' },
        15: { 2: 'H', 3: 'H', 4: 'Dh', 5: 'Dh', 6: 'Dh', 7: 'H', 8: 'H', 9: 'H', 10: 'H', 1: 'H' },
        16: { 2: 'H', 3: 'H', 4: 'Dh', 5: 'Dh', 6: 'Dh', 7: 'H', 8: 'H', 9: 'H', 10: 'H', 1: 'H' },
        17: { 2: 'H', 3: 'Dh', 4: 'Dh', 5: 'Dh', 6: 'Dh', 7: 'H', 8: 'H', 9: 'H', 10: 'H', 1: 'H' },
        18: { 2: 'S', 3: 'Ds', 4: 'Ds', 5: 'Ds', 6: 'Ds', 7: 'S', 8: 'S', 9: 'H', 10: 'H', 1: 'H' },
        19: { 2: 'S', 3: 'S', 4: 'S', 5: 'S', 6: 'S', 7: 'S', 8: 'S', 9: 'S', 10: 'S', 1: 'S' },
        20: { 2: 'S', 3: 'S', 4: 'S', 5: 'S', 6: 'S', 7: 'S', 8: 'S', 9: 'S', 10: 'S', 1: 'S' }
      };
      const pairs = {
        2: { 2: 'P', 3: 'P', 4: 'P', 5: 'P', 6: 'P', 7: 'P', 8: 'H', 9: 'H', 10: 'H', 1: 'H' },
        3: { 2: 'P', 3: 'P', 4: 'P', 5: 'P', 6: 'P', 7: 'P', 8: 'H', 9: 'H', 10: 'H', 1: 'H' },
        4: { 2: 'H', 3: 'H', 4: 'H', 5: 'P', 6: 'P', 7: 'H', 8: 'H', 9: 'H', 10: 'H', 1: 'H' },
        5: { 2: 'Dh', 3: 'Dh', 4: 'Dh', 5: 'Dh', 6: 'Dh', 7: 'Dh', 8: 'Dh', 9: 'Dh', 10: 'H', 1: 'H' },
        6: { 2: 'P', 3: 'P', 4: 'P', 5: 'P', 6: 'P', 7: 'H', 8: 'H', 9: 'H', 10: 'H', 1: 'H' },
        7: { 2: 'P', 3: 'P', 4: 'P', 5: 'P', 6: 'P', 7: 'P', 8: 'H', 9: 'H', 10: 'H', 1: 'H' },
        8: { 2: 'P', 3: 'P', 4: 'P', 5: 'P', 6: 'P', 7: 'P', 8: 'P', 9: 'P', 10: 'P', 1: 'P' },
        9: { 2: 'P', 3: 'P', 4: 'P', 5: 'P', 6: 'P', 7: 'S', 8: 'P', 9: 'P', 10: 'S', 1: 'S' },
        10: { 2: 'S', 3: 'S', 4: 'S', 5: 'S', 6: 'S', 7: 'S', 8: 'S', 9: 'S', 10: 'S', 1: 'S' },
        1: { 2: 'P', 3: 'P', 4: 'P', 5: 'P', 6: 'P', 7: 'P', 8: 'P', 9: 'P', 10: 'P', 1: 'P' }
      };
      if (player.isPair) {
        const pVal = this.v(player.cards[0]);
        const code = pairs[pVal]?.[d];
        if (code) return code;
      }
      if (player.soft) return soft[player.score]?.[d] || 'S';
      if (player.score <= 8) return 'H';
      if (player.score >= 17) return 'S';
      return hard[player.score]?.[d] || 'S';
    },
    decideNoPairCode(player, dealerUp) {
      const tmp = { ...player, isPair: false };
      return this.decideCode(tmp, dealerUp);
    },
    codeToAction(code, twoCard, canDouble) {
      switch (code) {
        case 'H': return 'hit';
        case 'S': return 'stand';
        case 'P': return 'split';
        case 'Dh': return twoCard && canDouble ? 'double' : 'hit';
        case 'Ds': return twoCard && canDouble ? 'double' : 'stand';
        default: return 'stand';
      }
    }
  };

  const UI = {
    container: null,
    root: null,
    toggleButton: null,
    levelSelect: null,
    init() {
      this.container = document.createElement('div');
      this.container.id = 'edge-sum-pro-ui';
      this.container.style.position = 'fixed';
      this.container.style.top = '20px';
      this.container.style.right = '20px';
      this.container.style.zIndex = '2147483647';
      document.body.appendChild(this.container);

      this.root = this.container.attachShadow({ mode: 'open' });

      const box = document.createElement('div');
      box.innerHTML = `
        <div class="wrap">
          <div class="row" style="margin-bottom:8px;font-weight:600;">EdgeSum Pro v7</div>
          <div class="row" style="display:flex;gap:8px;margin-bottom:8px;">
            <button id="bot-toggle" class="btn start">Start</button>
            <select id="log-level" title="Log Level">
              <option value="silent">silent</option>
              <option value="warn">warn</option>
              <option value="info">info</option>
              <option value="debug">debug</option>
            </select>
          </div>
          <div style="font-size:12px;opacity:.8">Own-site automation only.</div>
        </div>
      `;
      const style = document.createElement('style');
      style.textContent = `
        .wrap { width: 180px; background:#111827; border:1px solid #374151; border-radius:12px; padding:12px; font-family:Segoe UI,Tahoma,Verdana,sans-serif; color:#d1d5db; box-shadow:0 10px 30px rgba(0,0,0,.3); }
        .btn { flex:1; padding:8px 10px; border:none; border-radius:8px; color:#fff; cursor:pointer; font-weight:600; }
        .btn.start { background:linear-gradient(45deg,#22c55e,#16a34a); }
        .btn.stop { background:linear-gradient(45deg,#ef4444,#b91c1c); }
        select { flex:1; border:1px solid #374151; background:#0b1220; color:#d1d5db; border-radius:6px; padding:6px; }
        :host { all: initial; }
      `;
      this.root.appendChild(style);
      this.root.appendChild(box);

      this.toggleButton = this.root.querySelector('#bot-toggle');
      this.levelSelect = this.root.querySelector('#log-level');
      this.levelSelect.value = CONFIG.LOG_LEVEL;
      this.levelSelect.addEventListener('change', () => Logger.setLevel(this.levelSelect.value));
      this.toggleButton.addEventListener('click', () => (S.active ? UI.stop() : UI.start()));

      GM_addStyle(`
        body.hide-game-ui .game-stats,
        body.hide-game-ui .statistics-panel,
        body.hide-game-ui .sidebar,
        body.hide-game-ui .side-panel,
        body.hide-game-ui .right-panel,
        body.hide-game-ui .notifications,
        body.hide-game-ui .toast-container,
        body.hide-game-ui .alert-container,
        body.hide-game-ui .chat-container,
        body.hide-game-ui .chat-panel,
        body.hide-game-ui .live-chat { display:none !important; }
      `);

      try {
        GM_registerMenuCommand('Start EdgeSum', () => this.start());
        GM_registerMenuCommand('Stop EdgeSum', () => this.stop());
        GM_registerMenuCommand('Log: debug', () => Logger.setLevel('debug'));
        GM_registerMenuCommand('Log: info', () => Logger.setLevel('info'));
        GM_registerMenuCommand('Log: warn', () => Logger.setLevel('warn'));
        GM_registerMenuCommand('Log: silent', () => Logger.setLevel('silent'));
      } catch {}
    },
    start() {
      S.active = true;
      this.toggleButton.textContent = 'Stop';
      this.toggleButton.classList.remove('start');
      this.toggleButton.classList.add('stop');
      if (CONFIG.HIDE_UI_ELEMENTS) document.body.classList.add('hide-game-ui');
      if (CONFIG.SUPPRESS_BALANCE_ERRORS) Silencer.enable();
      GameIntegration.findAndStart();
    },
    stop() {
      S.active = false;
      S.setState(BOT_STATES.IDLE);
      this.toggleButton.textContent = 'Start';
      this.toggleButton.classList.remove('stop');
      this.toggleButton.classList.add('start');
      if (CONFIG.HIDE_UI_ELEMENTS) document.body.classList.remove('hide-game-ui');
      Silencer.disable();
    }
  };

  const GameIntegration = {
    validGame(g) {
      return !!g
        && typeof g === 'object'
        && g._className?.toLowerCase().includes('scene')
        && g.playerFrame?.hasOwnProperty('pokerArray')
        && g.bankerFrame?.hasOwnProperty('pokerArray');
    },
    findVueWithGame(root, depth = 0) {
      if (!root || depth > 20) return null;
      const game = root.game ?? root.$data?.game ?? root.proxy?.game ?? root.ctx?.game;
      if (this.validGame(game)) return root;
      const kids = root.$children || root.subTree?.children || [];
      const list = Array.isArray(kids) ? kids : (kids ? [kids] : []);
      for (let i = 0; i < list.length; i++) {
        const inst = list[i]?.component || list[i];
        const found = this.findVueWithGame(inst, depth + 1);
        if (found) return found;
      }
      return null;
    },
    async findAndStart() {
      if (!S.active) return;

      if (!S.vue) {
        const rootEl = document.querySelector('#app') || document.querySelector('[data-v-app]') || document.body;
        let c = rootEl?.['__vue__'] || rootEl?.['__vue_app__']?._instance || null;
        if (!c) {
          const all = document.querySelectorAll('*');
          for (let i = 0; i < all.length && !c; i++) {
            const host = all[i];
            c = host?.['__vue__'] || host?.['__vue_app__']?._instance || null;
          }
        }
        if (c) S.vue = this.findVueWithGame(c);
        if (!S.vue) {
          S.retryFind += 1;
          if (S.retryFind > CONFIG.MAX_RETRIES_FIND_GAME_INSTANCE) { UI.stop(); return; }
          setTimeout(() => this.findAndStart(), CONFIG.POLL_INTERVAL_MS);
          return;
        }
      }

      if (!S.gameInstance) {
        S.retryGameProp += 1;
        if (S.retryGameProp > CONFIG.MAX_RETRIES_GAME_PROPERTY) { UI.stop(); return; }
        const g = S.vue?.game ?? S.vue?.$data?.game ?? S.vue?.proxy?.game ?? S.vue?.ctx?.game;
        if (this.validGame(g)) {
          S.gameInstance = g;
          S.p1 = g.playerFrame;
          S.p2 = g.playerFrame2 || null;
          if (!S.p1) { UI.stop(); return; }
          S.setState(BOT_STATES.IDLE);
          GameLoop.start();
          return;
        }
        setTimeout(() => this.findAndStart(), CONFIG.POLL_INTERVAL_MS / 2);
        return;
      }

      GameLoop.start();
    },
    canStart() {
      const gp = Utils.getProp;
      if (Object.prototype.hasOwnProperty.call(S.vue || {}, 'canClickStart')) return !!gp(S.vue, 'canClickStart');
      const anyActionFlag = ['isHit', 'isStand', 'isDouble', 'isSplit'].some(k => !!gp(S.vue, k));
      const p1 = (S.gameInstance?.playerFrame?.pokerArray?.length | 0) || 0;
      const p2 = (S.gameInstance?.playerFrame2?.pokerArray?.length | 0) || 0;
      return !anyActionFlag && p1 === 0 && p2 === 0;
    },
    insuranceShown() {
      return !!Utils.getProp(S.vue, 'isShowInsurance');
    },
    can(action) {
      const gp = Utils.getProp;
      const flag =
        (action === PLAYER_ACTIONS.HIT && 'isHit') ||
        (action === PLAYER_ACTIONS.STAND && 'isStand') ||
        (action === PLAYER_ACTIONS.SPLIT && 'isSplit') ||
        (action === PLAYER_ACTIONS.DOUBLE && 'isDouble');
      if (!flag) return false;
      if (!gp(S.vue, flag)) return false;
      if (action === PLAYER_ACTIONS.SPLIT && (S.inSplit || S.splitCount >= CONFIG.MAX_SPLIT_HANDS_ALLOWED)) return false;
      return true;
    },
    exec(action) {
      const m = VUE_METHOD[action];
      const fn = Utils.getProp(S.vue, m);
      if (!m || typeof fn !== 'function') return false;
      try {
        fn.call(S.vue);
        S.recordAction(`${action} (Vue)`);
        S.actionLock = true;
        return true;
      } catch (e) {
        Logger.error('Vue exec error', action, e);
        return false;
      }
    }
  };

  const GameLoop = {
    lastTS: 0,
    acc: 0,
    running: false,
    start() {
      if (!S.active || this.running) return;
      this.running = true;
      this.lastTS = 0;
      this.acc = 0;
      requestAnimationFrame(this.loop.bind(this));
    },
    async loop(ts) {
      if (!S.active) { this.running = false; return; }
      Logger.tick();
      if (this.lastTS === 0) this.lastTS = ts;
      const dt = ts - this.lastTS;
      this.lastTS = ts;
      this.acc += dt;

      const step = this.stepMs();
      if (!Logger.shouldSample()) {
        this.acc = 0;
        requestAnimationFrame(this.loop.bind(this));
        return;
      }

      while (this.acc >= step) {
        try {
          if (Utils.checkForCaptcha()) { S.setState(BOT_STATES.IDLE); break; }
          if (!this.valid()) { GameIntegration.findAndStart(); break; }
          Utils.hideUI();

          switch (S.currentState) {
            case BOT_STATES.IDLE: await this.onIdle(); break;
            case BOT_STATES.INITIALIZING_ROUND: await this.onInitRound(); break;
            case BOT_STATES.PLAYER_TURN: await this.onPlayerTurn(); break;
            case BOT_STATES.WAITING_FOR_ACTION_RESULT: await this.onWaiting(); break;
            case BOT_STATES.ROUND_ENDING: await this.onRoundEnd(); break;
            case BOT_STATES.ERROR: await this.onError(); break;
            default: break;
          }
        } catch (e) {
          Logger.error('Loop error', e);
          S.setState(BOT_STATES.ERROR);
          UI.stop();
          return;
        }
        this.acc -= step;
      }
      requestAnimationFrame(this.loop.bind(this));
    },
    stepMs() {
      return S.currentState === BOT_STATES.WAITING_FOR_ACTION_RESULT ? CONFIG.POLL_INTERVAL_MS / 2 : CONFIG.POLL_INTERVAL_MS;
    },
    valid() {
      const g = S.gameInstance;
      const v = S.vue;
      return !!(g && v && g.playerFrame && g.bankerFrame && S.p1 && typeof v === 'object');
    },
    async onIdle() {
      if (S.roundJustEnded && GameIntegration.canStart()) {
        S.setState(BOT_STATES.INITIALIZING_ROUND);
        return;
      }
      if (CONFIG.AUTO_START_BETTING && GameIntegration.canStart()) {
        S.setState(BOT_STATES.INITIALIZING_ROUND);
        return;
      }
      const hand = await CardReader.readPlayerHand(S);
      if (hand.length && !GameIntegration.canStart()) S.setState(BOT_STATES.PLAYER_TURN);
    },
    async onInitRound() {
      if (!S.playClicked) {
        if (GameIntegration.exec(PLAYER_ACTIONS.PLAY)) {
          S.playClicked = true;
          await Utils.delay(CONFIG.DEAL_CLICK_POST_DELAY_MS);
        } else {
          return;
        }
      }
      const pHand = await CardReader.readPlayerHand(S);
      if (pHand.length >= 2 || this.anyAction()) {
        S.setState(BOT_STATES.PLAYER_TURN);
        return;
      }
      S.dealWait += 1;
      if (S.dealWait > CONFIG.MAX_DEAL_WAIT_CYCLES) { S.setState(BOT_STATES.IDLE); }
    },
    async onPlayerTurn() {
      if (S.actionLock) return;

      const pCards = await CardReader.readPlayerHand(S);
      if (!pCards.length) { if (GameIntegration.canStart()) S.setState(BOT_STATES.IDLE); return; }

      const isFromAceSplit = S.inSplit && S.preActionHand.length === 2 && Strategy.v(S.preActionHand[0]) === 1;
      if (isFromAceSplit && pCards.length >= 2) {
        Logger.info(`[Split Aces] Auto-standing on hand [${Utils.pretty(pCards).join(', ')}]`);
        this.nextOrEnd();
        return;
      }

      const player = Strategy.score(pCards);
      const dealerUp = CardReader.dealerUpcard(S);

      if (!S.inSplit && pCards.length === 2 && player.score === 21) S.handMeta[0].naturalBJ = true;

      if (!S.inSplit && dealerUp && dealerUp[0] === 'A' && GameIntegration.insuranceShown()) {
        if (GameIntegration.exec(PLAYER_ACTIONS.INSURANCE_NO)) {
          S.lastAction = PLAYER_ACTIONS.INSURANCE_NO;
          S.setState(BOT_STATES.WAITING_FOR_ACTION_RESULT);
          await Utils.delay(CONFIG.INSURANCE_ACTION_DELAY_MS);
          return;
        }
      }

      if (player.score >= 21) {
        S.preActionHand = pCards.slice(0);
        S.preActionScore = player.score;
        if (player.score === 21 && GameIntegration.can(PLAYER_ACTIONS.STAND)) {
          GameIntegration.exec(PLAYER_ACTIONS.STAND);
          S.lastAction = PLAYER_ACTIONS.STAND;
        } else {
          S.lastAction = player.score > 21 ? PLAYER_ACTIONS.BUST : PLAYER_ACTIONS.BLACKJACK;
          S.actionLock = true;
        }
        S.setState(BOT_STATES.WAITING_FOR_ACTION_RESULT);
        return;
      }

      if (!S.inSplit && pCards.length === 2) {
        const dArr = S.gameInstance?.bankerFrame?.pokerArray || [];
        if (dArr.length === 2) {
          const dh = [];
          CardReader.readArray(dArr, dh);
          if (Strategy.score(dh).score === 21) { S.setState(BOT_STATES.ROUND_ENDING); return; }
        }
      }

      const dealerForStrat = S.inSplit ? (S.stickyDealerUpcard || dealerUp) : dealerUp;
      if (!dealerForStrat) return;

      const twoCard = pCards.length === 2;
      const canDouble = GameIntegration.can(PLAYER_ACTIONS.DOUBLE);
      const canSplit = GameIntegration.can(PLAYER_ACTIONS.SPLIT);

      let code = Strategy.decideCode(player, dealerForStrat);
      if (code === 'P' && !canSplit) {
        code = Strategy.decideNoPairCode(player, dealerForStrat);
        Logger.warn(`[Strategy] SPLIT unavailable -> fallback to ${code}`);
      }
      const act = Strategy.codeToAction(code, twoCard, canDouble);

      const handType = player.isPair ? 'pair' : (player.soft ? 'soft' : 'hard');
      const dblNote = (code === 'Dh' || code === 'Ds') && (!twoCard || !canDouble) ? ' (double unavailable)' : '';
      Logger.debug(`[Decision] ${handType} ${player.score} vs ${dealerForStrat} -> ${code} => ${act}${dblNote}. Hand=[${Utils.pretty(pCards).join(', ')}]`);

      if (act === PLAYER_ACTIONS.SPLIT && !S.inSplit) {
        Logger.info(`Strategy suggests SPLIT. Hand: [${Utils.pretty(pCards).join(', ')}] vs Dealer: ${dealerForStrat}`);
        S.preActionHand = pCards.slice(0);
        S.preActionScore = player.score;
        S.splitAttemptedThisRound = true;
        S.splitP2LenAtAttempt = (S.gameInstance?.playerFrame2?.pokerArray?.length | 0) || 0;
        S.stickyDealerUpcard = dealerForStrat;
        if (GameIntegration.exec(PLAYER_ACTIONS.SPLIT)) {
          S.lastAction = PLAYER_ACTIONS.SPLIT;
          S.setState(BOT_STATES.WAITING_FOR_ACTION_RESULT);
        } else {
          Logger.warn('[Split] Vue exec failed.');
          S.splitAttemptedThisRound = false;
        }
        return;
      }

      if (GameIntegration.exec(act)) {
        if (act === PLAYER_ACTIONS.DOUBLE) S.handMeta[currentHandIndex()].doubled = true;
        S.preActionHand = pCards.slice(0);
        S.preActionScore = player.score;
        S.lastAction = act;
        S.setState(BOT_STATES.WAITING_FOR_ACTION_RESULT);
        await Utils.delay(CONFIG.ACTION_DELAY_MS);
      }
    },
    sameCards(a, b) {
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) { if (a[i] !== b[i]) return false; }
      return true;
    },
    async onWaiting() {
      S.waitCounter += 1;
      const last = S.lastAction;

      if (last === PLAYER_ACTIONS.INSURANCE_NO) {
        if (!GameIntegration.insuranceShown()) { S.actionLock = false; S.setState(BOT_STATES.PLAYER_TURN); }
        return;
      }

      if (last === PLAYER_ACTIONS.SPLIT) {
        if (S.inSplit) return;
        const p2 = S.gameInstance.playerFrame2;
        const p2Visible = p2 && p2.visible;
        const p2Len = (p2?.pokerArray?.length | 0) || 0;
        const p1CardsNow = await CardReader.readPlayerHand({ ...S, inSplit: false, splitIndex: 0 });
        const handChanged = p1CardsNow.length === 1 && S.preActionHand.length === 2;
        if ((p2Visible && p2Len > 0) || handChanged) {
          Logger.info(`[Split] Confirmed via UI state. p2Visible:${p2Visible}, p2Len:${p2Len}, handChanged:${handChanged}`);
          S.inSplit = true;
          S.splitCount += 1;
          S.splitConfirmedThisRound = true;
          S.splitIndex = 0;
          S.actionLock = false;
          S.setState(BOT_STATES.PLAYER_TURN);
          return;
        }
        if (S.waitCounter > CONFIG.MAX_WAIT_FOR_ACTION_CYCLES) {
          Logger.warn('[Split] Confirmation timeout. Executing fallback strategy.');
          S.splitAttemptedThisRound = false;
          const player = Strategy.score(S.preActionHand);
          const fallbackCode = Strategy.decideNoPairCode(player, S.stickyDealerUpcard);
          const fallbackAct = Strategy.codeToAction(fallbackCode, true, GameIntegration.can(PLAYER_ACTIONS.DOUBLE));
          Logger.warn(`[Split Fallback] -> ${fallbackAct.toUpperCase()}`);
          if (GameIntegration.exec(fallbackAct)) { S.lastAction = fallbackAct; S.setState(BOT_STATES.WAITING_FOR_ACTION_RESULT); }
          else { Logger.error('[Split Fallback] Execution failed. Forcing progression.'); this.nextOrEnd(); }
        }
        return;
      }

      if (last === PLAYER_ACTIONS.HIT) {
        const cur = await CardReader.readPlayerHand(S);
        if (!this.sameCards(cur, S.preActionHand)) {
          if (Strategy.score(cur).score >= 21) { this.nextOrEnd(); return; }
          S.actionLock = false;
          S.setState(BOT_STATES.PLAYER_TURN);
          return;
        }
      } else {
        if (S.inSplit && S.splitIndex === 0 && !S.firstSplitResolved) { this.nextOrEnd(); return; }
        if (!this.anyAction()) { this.nextOrEnd(); return; }
      }

      if (S.waitCounter > CONFIG.MAX_WAIT_FOR_ACTION_CYCLES * 5) {
        Logger.warn('Action result timeout; forcing progression');
        this.nextOrEnd();
      }
    },
    async nextOrEnd() {
      S.actionLock = false;
      if (S.inSplit) {
        if (S.splitIndex === 0 && !S.firstSplitResolved) {
          Logger.info('[Split] First hand complete. Moving to second hand.');
          S.splitIndex = 1;
          S.firstSplitResolved = true;
          await Utils.delay(CONFIG.DELAY_BETWEEN_SPLIT_HANDS_MS);
          S.setState(BOT_STATES.PLAYER_TURN);
        } else {
          Logger.info('[Split] Second hand complete. Round ending.');
          S.setState(BOT_STATES.ROUND_ENDING);
        }
      } else {
        S.setState(BOT_STATES.ROUND_ENDING);
      }
    },
    async onRoundEnd() {
      if (this._roundLogging) return;
      this._roundLogging = true;
      try {
        let stable = 0;
        for (let i = 0; i < 40 && stable < 2; i++) {
          const dArr = S.gameInstance?.bankerFrame?.pokerArray || [];
          const dTmp = [];
          CardReader.readArray(dArr, dTmp);
          if ((dTmp.join(',')) === (this._prevDealerHand || '')) stable += 1; else stable = 0;
          this._prevDealerHand = dTmp.join(',');
          await Utils.delay(CONFIG.POLL_INTERVAL_MS);
        }
        let w = 0;
        while (!GameIntegration.canStart() && w < 20) { await Utils.delay(CONFIG.POLL_INTERVAL_MS); w += 1; }

        const d = [];
        CardReader.readArray(S.gameInstance?.bankerFrame?.pokerArray, d);
        const dScore = Strategy.score(d).score;
        const p1 = [];
        CardReader.readArray(S.gameInstance?.playerFrame?.pokerArray, p1);
        const p1s = Strategy.score(p1).score;

        const decide = (ps, ds) => {
          if (ps > 21) return 'LOSE';
          if (ds > 21) return 'WIN';
          if (ps > ds) return 'WIN';
          if (ps < ds) return 'LOSE';
          return 'PUSH';
        };
        const logHand = (name, idx, ps, ph, natBJ) => {
          const res = decide(ps, dScore);
          const doubled = !!S.handMeta[idx]?.doubled;
          const bjNote = natBJ && res === 'WIN' ? ' (Blackjack 3:2)' : '';
          Logger.info(`[Result] ${name}: ${res}${doubled ? ' (Dbl)' : ''}${bjNote}. P:${ps} [${Utils.pretty(ph).join(', ')}] D:${dScore} [${Utils.pretty(d).join(', ')}]`);
        };

        logHand('Hand', 0, p1s, p1, !!S.handMeta[0]?.naturalBJ);

        if (S.splitConfirmedThisRound && S.gameInstance?.playerFrame2?.pokerArray?.length) {
          const p2 = [];
          CardReader.readArray(S.gameInstance.playerFrame2.pokerArray, p2);
          const p2s = Strategy.score(p2).score;
          logHand('Hand 2 (Split)', 1, p2s, p2, false);
        }
      } finally {
        this._roundLogging = false;
        this._prevDealerHand = '';
        S.roundJustEnded = true;
        S.setState(BOT_STATES.IDLE);
      }
    },
    async onError() {
      await Utils.delay(CONFIG.POLL_INTERVAL_MS * 2);
      S.setState(BOT_STATES.IDLE);
    },
    anyAction() {
      return GameIntegration.can(PLAYER_ACTIONS.HIT)
        || GameIntegration.can(PLAYER_ACTIONS.STAND)
        || GameIntegration.can(PLAYER_ACTIONS.DOUBLE)
        || GameIntegration.can(PLAYER_ACTIONS.SPLIT);
    }
  };

  function boot() {
    Logger.info('EdgeSum Pro v7 (ESLint-clean + Decision Trace + Suit Fix + PassivePatch) ready.');
    UI.init();
    if (CONFIG.SUPPRESS_BALANCE_ERRORS) Silencer.enable();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();