const bcrypt = require('bcryptjs');

// One personal account, no database. The credentials come from the environment because this repository is public.
const { AUTH_EMAIL, AUTH_PASSWORD } = process.env;

const users =
  AUTH_EMAIL && AUTH_PASSWORD
    ? [{ id: 1, email: AUTH_EMAIL, passwordHash: bcrypt.hashSync(AUTH_PASSWORD, 10) }]
    : [];

if (!users.length) console.warn('[auth] AUTH_EMAIL / AUTH_PASSWORD are not set; nobody can log in');

function findUserByEmail(email) {
  return users.find((user) => user.email === email);
}

module.exports = { users, findUserByEmail };
