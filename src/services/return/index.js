// services/return/index.js
module.exports = {
  ...require('./createReturn'),
  ...require('./submit'),
  ...require('./confirm'),
  ...require('./cancel'),
};