'use strict';

/**
 * Provably fair draw (commit-reveal).
 *
 * 1. Before cartela selection opens, the server picks a secret random seed and publishes
 *    sha256(seed) as the round's commitment.
 * 2. The 75-ball order is a Fisher-Yates shuffle driven by HMAC-SHA256(seed, "round:<id>:<counter>").
 * 3. When the round ends the seed is published. Anyone can check that sha256(seed) matches the
 *    commitment shown before the game and recompute the exact call order.
 *
 * Because the order is fixed before anyone picks a cartela, the server cannot steer who wins.
 */

const crypto = require('crypto');

function newSeed() {
  return crypto.randomBytes(32).toString('hex');
}

function commitment(seed) {
  return crypto.createHash('sha256').update(seed, 'utf8').digest('hex');
}

/** Uniform integer in [0, max) from a deterministic byte stream (rejection sampling, no modulo bias). */
function makeRandom(seed, roundId) {
  let counter = 0;
  let buffer = Buffer.alloc(0);
  const nextUint32 = () => {
    if (buffer.length < 4) {
      buffer = crypto.createHmac('sha256', seed).update(`round:${roundId}:${counter++}`).digest();
    }
    const value = buffer.readUInt32BE(0);
    buffer = buffer.subarray(4);
    return value;
  };
  return max => {
    const limit = Math.floor(0x100000000 / max) * max;
    for (;;) {
      const value = nextUint32();
      if (value < limit) return value % max;
    }
  };
}

function drawOrder(seed, roundId) {
  const random = makeRandom(seed, roundId);
  const balls = Array.from({ length: 75 }, (_, i) => i + 1);
  for (let i = balls.length - 1; i > 0; i--) {
    const j = random(i + 1);
    [balls[i], balls[j]] = [balls[j], balls[i]];
  }
  return balls;
}

module.exports = { newSeed, commitment, drawOrder };
