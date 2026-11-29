'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SUITES_DIR = path.join(__dirname, '..', 'test', 'suites');
const MAX_INVENTORY_LENGTH = 1048576;
const MAX_PUBLIC_NAMES_LENGTH = 60000;

// Read inert registrations only. The runner and the independent record relay
// share this inventory without loading any test or running the scheduler.
function loadSuiteRegistrations(dir = SUITES_DIR) {
  if (!fs.lstatSync(dir).isDirectory()) throw new Error('Invalid suite registration directory');
  const files = fs.readdirSync(dir, { withFileTypes: true });
  if (!files.length) throw new Error('No suite registrations found');

  const entries = [];
  const orders = new Set();
  let inventoryLength = 0;
  let publicNamesLength = 0;
  for (const file of files) {
    const name = file.name;
    if (!file.isFile() || !/^(test|probe)-[a-z0-9-]+\.json$/.test(name)) {
      throw new Error('Invalid suite registration filename');
    }
    const suite = name.slice(0, -'.json'.length) + '.js';
    if (suite.length > 180) throw new Error('Invalid suite registration filename');
    publicNamesLength += suite.length + (entries.length ? 2 : 0);
    const source = fs.readFileSync(path.join(dir, name), 'utf8');
    inventoryLength += source.length;
    if (inventoryLength > MAX_INVENTORY_LENGTH || publicNamesLength > MAX_PUBLIC_NAMES_LENGTH) {
      throw new Error('Suite registration inventory is too large');
    }

    const row = JSON.parse(source);
    if (!Array.isArray(row) || row.length < 1 || row.length > 2 || typeof row[0] !== 'string' || !row[0].trim()) {
      throw new Error('Invalid suite registration');
    }
    const [label, order = Infinity] = row;
    if (row.length === 2) {
      if (!Number.isSafeInteger(order) || order < 1) throw new Error('Invalid suite registration order');
      if (orders.has(order)) throw new Error('Duplicate suite registration order');
      orders.add(order);
    }
    entries.push({ label, suite, order });
  }

  // Numbered records preserve the incumbent serial order. New suites append
  // in filename order and independently added records require no index edit.
  entries.sort((a, b) => a.order === b.order ? (a.suite < b.suite ? -1 : 1) : a.order - b.order);
  return entries.map(({ label, suite }) => [label, suite]);
}

module.exports = { loadSuiteRegistrations };
