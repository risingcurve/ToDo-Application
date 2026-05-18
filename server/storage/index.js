const { createJsonStorage } = require('./jsonStorage');
const { createSqliteStorage } = require('./sqliteStorage');

function createStorage(options) {
  if (options.driver === 'sqlite') {
    return createSqliteStorage(options);
  }
  return createJsonStorage(options);
}

module.exports = {
  createStorage
};
