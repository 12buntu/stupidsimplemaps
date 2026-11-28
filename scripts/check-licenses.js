#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Fails if any production dependency (anything that ships in the app) is
 * GPL-family licensed (GPL, LGPL, AGPL), which conflicts with App Store
 * distribution. Dev-only tooling is not checked. See docs/ROADMAP.md, D7.
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const COPYLEFT = /\b(A|L)?GPL\b|GNU (Affero |Lesser )?General Public/i;

const out = execSync('npm ls --omit=dev --all --parseable', {
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
}).trim();

const root = process.cwd();
const offenders = [];
const unknown = [];
const seen = new Set();

for (const dir of out.split('\n')) {
  if (!dir || path.resolve(dir) === root || seen.has(dir)) continue;
  seen.add(dir);
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  } catch {
    continue;
  }
  let license = pkg.license;
  if (license && typeof license === 'object') license = license.type;
  if (!license && Array.isArray(pkg.licenses)) {
    license = pkg.licenses.map((l) => (typeof l === 'string' ? l : l.type)).join(' OR ');
  }
  const id = `${pkg.name}@${pkg.version}`;
  if (!license) {
    unknown.push(id);
    continue;
  }
  // Dual-licensed packages ("MIT OR GPL-2.0") are fine if any option is non-copyleft.
  const options = String(license)
    .replace(/[()]/g, '')
    .split(/\s+OR\s+/i);
  if (options.every((opt) => COPYLEFT.test(opt))) offenders.push(`${id} (${license})`);
}

if (unknown.length) {
  console.warn(`License not declared (review manually):\n  ${unknown.join('\n  ')}`);
}
if (offenders.length) {
  console.error(`GPL-family production dependencies found:\n  ${offenders.join('\n  ')}`);
  process.exit(1);
}
console.log(`License check passed (${seen.size} production packages).`);
