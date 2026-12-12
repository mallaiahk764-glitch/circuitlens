'use strict';

/* Compatibility path; all shared-AI requests use the same authenticated,
 * quota-enforcing handler as /api/ai. */
module.exports = require('./ai');
