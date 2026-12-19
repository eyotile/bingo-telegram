'use strict';

const db = require('./db');

db.migrate()
  .then(() => { console.log('Migrations applied.'); return db.close(); })
  .catch(error => { console.error(error); process.exit(1); });
