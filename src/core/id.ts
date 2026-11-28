/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export type IdGenerator = () => string;

/**
 * RFC 4122 v4 UUID. Uses the platform's crypto.randomUUID when present
 * (Hermes/React Native may not provide it), otherwise falls back to
 * Math.random, which is adequate for locally unique row IDs.
 */
export const newId: IdGenerator = () => {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
};

/** Deterministic generator for tests: "id-1", "id-2", ... */
export function sequentialIds(prefix = 'id-'): IdGenerator {
  let n = 0;
  return () => `${prefix}${++n}`;
}
