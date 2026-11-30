// services/cache.js
const NodeCache = require('node-cache');

// TTL افتراضي: 30 ثانية
const cache = new NodeCache({ stdTTL: 30, checkperiod: 60 });

function get(key) { return cache.get(key); }
function set(key, value, ttl) { return cache.set(key, value, ttl); }
function del(key) { return cache.del(key); }
function flush() { return cache.flushAll(); }

module.exports = { get, set, del, flush, cache};

