// Latest live bars over plain HTTP, for hosts that refuse incoming WebSockets (Hostinger web hosting).
// The first poll for a symbol+interval opens the shared upstream stream; it is released once nobody has polled for a while.
const { STREAMS_BY_PROVIDER } = require('./stream/server');
const { getSymbol } = require('./symbols');
const { resolveInterval, SUPPORTED } = require('./intervals');
const { httpError } = require('./http-error');

// Browsers throttle a background tab to about one timer a minute, so this has to outlast several of those.
const IDLE_RELEASE_MS = 3 * 60_000;
// Enough closed bars that a throttled tab on 1m still sees every close.
const CLOSED_KEPT = 5;
// Flipping through symbols would otherwise hold an upstream socket for each one until it idles out.
const MAX_FEEDS = 8;

const feeds = new Map(); // `${symbol}:${interval}` -> feed, least recently polled first

function release(key) {
  const feed = feeds.get(key);
  if (!feed) return;
  feeds.delete(key);
  clearTimeout(feed.idleTimer);
  feed.unsubscribe();
}

function open(key, source, providerSymbol, interval) {
  const feed = { state: 'connecting', forming: null, closed: [], idleTimer: null, unsubscribe: null };
  feed.unsubscribe = source.subscribe(providerSymbol, interval, (event, payload) => {
    if (event === 'status') {
      feed.state = payload.state;
      return;
    }
    if (!payload.closed) {
      feed.forming = payload;
      return;
    }
    if (feed.forming && feed.forming.time <= payload.time) feed.forming = null;
    const last = feed.closed[feed.closed.length - 1];
    if (!last || payload.time > last.time) feed.closed = [...feed.closed, payload].slice(-CLOSED_KEPT);
  });
  feeds.set(key, feed);
  if (feeds.size > MAX_FEEDS) release(feeds.keys().next().value);
  return feed;
}

/** @returns {{ symbol, interval, state, closed: Bar[], bar: Bar | null }} recent closed bars (oldest first) and the forming one */
function getLive({ symbol: rawSymbol, interval: rawInterval }) {
  const symbol = getSymbol(rawSymbol);
  if (!symbol) throw httpError(400, 'unknown_symbol', `Unknown symbol: ${rawSymbol}`);

  const interval = resolveInterval(rawInterval);
  if (interval === null) {
    throw httpError(400, 'invalid_interval', `Unsupported interval: ${rawInterval}. Supported: ${SUPPORTED.join(', ')}`);
  }

  const source = STREAMS_BY_PROVIDER[symbol.provider];
  if (!source) throw httpError(400, 'stream_unsupported', `Live data is not available for ${symbol.symbol}`);

  const key = `${symbol.symbol}:${interval}`;
  let feed = feeds.get(key);
  if (feed) {
    // Re-inserted so the map stays ordered by last use.
    feeds.delete(key);
    feeds.set(key, feed);
  } else {
    feed = open(key, source, symbol.providerSymbol, interval);
  }

  clearTimeout(feed.idleTimer);
  feed.idleTimer = setTimeout(() => release(key), IDLE_RELEASE_MS);
  feed.idleTimer.unref();

  return { symbol: symbol.symbol, interval, state: feed.state, closed: feed.closed, bar: feed.forming };
}

module.exports = { getLive };
