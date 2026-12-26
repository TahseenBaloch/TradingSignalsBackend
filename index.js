require('dotenv').config({ quiet: true });
const express = require('express');
const bcrypt = require('bcryptjs');

const { findUserByEmail } = require('./users');
const { signToken, requireAuth } = require('./auth');
const { searchTickers } = require('./symbols');
const { getChart } = require('./chart-service');
const { getFlow } = require('./flow-service');
const { getLive } = require('./live-service');
const stream = require('./stream/server');
const oanda = require('./providers/oanda');
const ctraderClient = require('./providers/ctrader-client');
const { FX_ROWS, FX_PROVIDER } = require('./symbols');
const tickets = require('./stream/tickets');

const app = express();
const port = process.env.PORT || 3000;

app.use(express.json());

// Everything here is per-user or live, and the host puts a CDN in front.
app.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

app.post('/auth/login', (req, res) => {
  const { email, password } = req.body || {};

  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password are required' });
  }

  const user = findUserByEmail(email);
  if (!user || !bcrypt.compareSync(password, user.passwordHash)) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }

  const token = signToken(user);
  res.json({ token, user: { id: user.id, email: user.email } });
});

app.get('/auth/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

app.get('/tickers', requireAuth, (req, res) => {
  const { q } = req.query;
  res.json({ tickers: searchTickers(q) });
});

// Closed OHLCV bars from the upstream provider, Redis-cached; the forming bar is never returned.
app.get('/chart', requireAuth, async (req, res, next) => {
  try {
    const { symbol, interval, limit } = req.query;
    res.json(await getChart({ symbol, interval, limit }));
  } catch (err) {
    next(err);
  }
});

// Per-bar order flow. Separate from /chart: different upstream, far heavier payload, and only the Flow tools need it.
app.get('/flow', requireAuth, async (req, res, next) => {
  try {
    const { symbol, interval, bars, bucket } = req.query;
    res.json(await getFlow({ symbol, interval, bars, bucket }));
  } catch (err) {
    next(err);
  }
});

// Latest bars from the live stream, polled by the site because its host refuses incoming WebSockets.
app.get('/live', requireAuth, (req, res) => {
  const { symbol, interval } = req.query;
  res.json(getLive({ symbol, interval }));
});

// A WebSocket cannot carry an Authorization header, so a bearer token is exchanged for a short-lived ticket.
app.post('/stream/ticket', requireAuth, (req, res) => {
  res.json(tickets.issue(req.user));
});

// Terminal error handler: without one Express answers HTML the frontend proxy cannot parse.
app.use((err, req, res, _next) => {
  const status = err.status || 500;
  if (status >= 500) console.error('[error]', err.code || 'internal_error', err.message);
  res.status(status).json({
    error: err.expose ? err.message : 'Internal server error',
    code: err.code || 'internal_error',
  });
});

const server = app.listen(port, () => {
  console.log(`Server listening on port ${port}`);
});

stream.attach(server);

// Learn which broker-feed instruments this account can chart (and their precision), so /tickers hides the rest.
// Until the feed answers, every row is listed.
if (FX_PROVIDER === 'ctrader' && ctraderClient.configured()) {
  ctraderClient
    .preloadDetails(FX_ROWS.map((r) => r.ctrader))
    .then(() => {
      const missing = FX_ROWS.filter((r) => !ctraderClient.isListed(r.ctrader)).map((r) => r.symbol);
      if (missing.length) console.log(`[ctrader] not offered by this account, hidden: ${missing.join(', ')}`);
    })
    .catch((err) => console.warn('[ctrader] could not load symbols, listing every row:', err.message));
} else if (FX_PROVIDER === 'oanda' && oanda.configured()) {
  oanda
    .loadInstruments()
    .then((list) => console.log(`[oanda] ${list.size} instruments available to this account`))
    .catch((err) => console.warn('[oanda] could not load instruments, listing every OANDA symbol:', err.message));
} else {
  console.log('[fx] no cTrader or OANDA credentials; forex, spot metals and index CFDs are hidden');
}

// Without this every nodemon restart leaks upstream sockets, and Binance caps attempts at 300 per 5 minutes per IP.
let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[shutdown] ${signal} received, closing connections`);
    stream.close();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
