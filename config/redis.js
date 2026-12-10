const { createClient } = require('redis');
const logger = require('../utils/logger');

const client = createClient({
  url: process.env.REDIS_URL,
  // node-redis 6 switched its default protocol to RESP3, which needs Redis server 6+.
  // Stay on RESP2 (the v5 default) so it works with whatever Redis the server runs.
  RESP: 2,
});

client.on('error', (err) => logger.error('Redis Client Error:', err.message));

// Skip connecting under Jest — nothing in the test suite exercises a
// redis-backed route (only database-logs-export.js and telemetryService.js
// require this module, neither touched by auth.test.js), and a client with
// no reachable REDIS_URL retries forever by design, which is the right
// behavior for a long-running server but leaves a dangling timer that
// stops Jest from exiting once tests finish.
if (process.env.NODE_ENV !== 'test') {
  client.connect().then(() => logger.info('Connected to Redis'));
}

client.delPattern = async (pattern) => {
  const keys = await client.keys(pattern);
  if (keys.length) {
    await client.del(keys);
  }
};

module.exports = client;