const { randomBytes } = require('crypto');
const jwt = require('jsonwebtoken');

// The fallback is random, not a constant: this repository is public, and a known secret would let anyone sign a login.
const JWT_SECRET = process.env.JWT_SECRET || randomBytes(32).toString('hex');
if (!process.env.JWT_SECRET) console.warn('[auth] JWT_SECRET is not set; every restart will log everyone out');
const JWT_EXPIRES_IN = '7d';

function signToken(user) {
  return jwt.sign({ sub: user.id, email: user.email }, JWT_SECRET, {
    expiresIn: JWT_EXPIRES_IN,
  });
}

function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;

  if (!token) {
    return res.status(401).json({ error: 'Missing token' });
  }

  let payload;
  try {
    payload = jwt.verify(token, JWT_SECRET);
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }

  // WebSocket tickets are signed with the same secret but travel in a URL query
  // string, so they end up in logs. Refusing them here keeps a leaked ticket
  // from being replayed as a full-lifetime REST credential.
  if (payload.typ === 'ws') {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }

  req.user = payload;
  next();
}

module.exports = { signToken, requireAuth, JWT_SECRET };
