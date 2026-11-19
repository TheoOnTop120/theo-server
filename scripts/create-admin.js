'use strict';

const path = require('node:path');
const readline = require('node:readline/promises');
const { stdin, stdout } = require('node:process');
const { openDatabase } = require('../src/db');
const { runMigrations } = require('../src/migrations');
const { hashPassword } = require('../src/auth');
const { createUser, countActiveAdmins, activeRuntimeInstances } = require('../src/repositories');

function hiddenPrompt(label) {
  if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') {
    return Promise.reject(new Error('Un terminal interactif est requis pour saisir le mot de passe.'));
  }
  stdout.write(label);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    let value = '';
    const finish = (error) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener('data', onData);
      stdout.write('\n');
      if (error) reject(error); else resolve(value);
    };
    const onData = (key) => {
      if (key === '\u0003') return finish(new Error('Annulé.'));
      if (key === '\r' || key === '\n') return finish();
      if (key === '\u007f' || key === '\b') { value = value.slice(0, -1); return; }
      if (key >= ' ' && key !== '\u007f') value += key;
    };
    stdin.on('data', onData);
  });
}

async function main() {
  const databasePath = process.env.SQLITE_PATH || path.join(__dirname, '..', 'data', 'theo-server.sqlite');
  const database = openDatabase(databasePath);
  try {
    runMigrations(database, path.join(__dirname, '..', 'migrations'));
    if (activeRuntimeInstances(database).length) throw new Error('Arrête le serveur avant le bootstrap administrateur.');
    if (countActiveAdmins(database) > 0) throw new Error('Un administrateur actif existe déjà.');

    const rl = readline.createInterface({ input: stdin, output: stdout });
    const email = (await rl.question('Adresse e-mail admin : ')).trim().toLowerCase();
    const displayName = (await rl.question('Nom affiché : ')).trim();
    rl.close();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !displayName) throw new Error('Profil invalide.');

    const password = await hiddenPrompt('Mot de passe (12 caractères minimum, saisie masquée) : ');
    const confirmation = await hiddenPrompt('Confirmer le mot de passe : ');
    if (password !== confirmation) throw new Error('Les mots de passe ne correspondent pas.');

    const passwordHash = await hashPassword(password);
    const id = createUser(database, { email, displayName, passwordHash, role: 'admin' });
    console.log(`Compte administrateur créé (id ${id}).`);
  } finally {
    database.close();
  }
}

main().catch((error) => {
  console.error(`Création de l'administrateur impossible : ${error.message}`);
  process.exitCode = 1;
});
