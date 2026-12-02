// services/paymentAllocation/index.js
module.exports = {
  ...require('./allocate'),
  ...require('./autoAllocate'),
  ...require('./reverse'),
};
