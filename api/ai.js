'use strict';

const sharedAI = require('./_lib/ai');

module.exports = sharedAI.handler;
module.exports.config = {
  api: {
    bodyParser: { sizeLimit: '8mb' }
  }
};
