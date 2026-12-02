// services/paymentGroup/index.js
module.exports = {
  ...require('./create'),
  ...require('./confirm'),
  ...require('./cancel'),
  ...require('./get'),
};
