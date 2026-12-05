/**
 * License policy for code that a project reuses or ships. It classifies; it does not give legal advice.
 * Anything not on a known list is `unknown` and needs a person, never an automatic yes.
 */

export type LicenseClass = 'permissive' | 'weak-copyleft' | 'strong-copyleft' | 'source-available' | 'unknown';
export type LicenseDecision = 'allow' | 'review' | 'deny';

const PERMISSIVE = new Set(['MIT', 'MIT-0', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', '0BSD', 'Unlicense', 'CC0-1.0', 'BlueOak-1.0.0', 'Zlib', 'Python-2.0', 'CC-BY-4.0']);
const WEAK_COPYLEFT = new Set(['MPL-2.0', 'LGPL-2.1', 'LGPL-2.1-only', 'LGPL-2.1-or-later', 'LGPL-3.0', 'LGPL-3.0-only', 'LGPL-3.0-or-later', 'EPL-1.0', 'EPL-2.0', 'CDDL-1.0', 'CDDL-1.1']);
const STRONG_COPYLEFT = new Set(['GPL-2.0', 'GPL-2.0-only', 'GPL-2.0-or-later', 'GPL-3.0', 'GPL-3.0-only', 'GPL-3.0-or-later', 'AGPL-3.0', 'AGPL-3.0-only', 'AGPL-3.0-or-later', 'SSPL-1.0', 'OSL-3.0']);
const SOURCE_AVAILABLE = new Set(['Elastic-2.0', 'BUSL-1.1', 'Commons-Clause', 'PolyForm-Noncommercial-1.0.0', 'PolyForm-Small-Business-1.0.0']);

/** Licenses of one side of an `OR` expression; `AND` needs every part. */
function parts(expression: string): string[][] {
  return expression
    .replace(/[()]/g, ' ')
    .split(/\s+OR\s+/i)
    .map((alternative) => alternative.split(/\s+AND\s+/i).map((part) => part.trim().replace(/\s+WITH\s+.*$/i, '')).filter(Boolean));
}

function classOf(id: string): LicenseClass {
  if (PERMISSIVE.has(id)) return 'permissive';
  if (WEAK_COPYLEFT.has(id)) return 'weak-copyleft';
  if (STRONG_COPYLEFT.has(id)) return 'strong-copyleft';
  if (SOURCE_AVAILABLE.has(id)) return 'source-available';
  return 'unknown';
}

const RANK: Record<LicenseClass, number> = { permissive: 0, 'weak-copyleft': 1, unknown: 2, 'strong-copyleft': 3, 'source-available': 4 };

/**
 * Class of an SPDX expression: for `A OR B` the most permissive alternative, for `A AND B` the most
 * restrictive part. A missing or `UNLICENSED` license is `unknown`.
 */
export function classifyLicense(expression: string | null | undefined): LicenseClass {
  const text = (expression ?? '').trim();
  if (!text || /^(UNLICENSED|NOASSERTION|NONE|SEE LICENSE IN .*)$/i.test(text)) return 'unknown';
  const alternatives = parts(text).map((all) => all.map(classOf).reduce((worst, next) => (RANK[next] > RANK[worst] ? next : worst), 'permissive' as LicenseClass));
  return alternatives.reduce((best, next) => (RANK[next] < RANK[best] ? next : best));
}

/**
 * What to do with reused code under a license when the result is distributed commercially:
 * permissive is allowed; weak copyleft needs a person to check how it is linked; unknown needs a
 * person; strong copyleft and source-available terms are denied by default.
 */
export function licenseDecision(expression: string | null | undefined): { decision: LicenseDecision; licenseClass: LicenseClass; reason: string } {
  const licenseClass = classifyLicense(expression);
  const name = expression?.trim() || 'no license';
  switch (licenseClass) {
    case 'permissive':
      return { decision: 'allow', licenseClass, reason: `${name} is permissive: keep the copyright notice` };
    case 'weak-copyleft':
      return { decision: 'review', licenseClass, reason: `${name} is weak copyleft: a person must check how it is linked and what must be published` };
    case 'unknown':
      return { decision: 'review', licenseClass, reason: `${name} is not a license the policy knows: a person must read it before reuse` };
    case 'strong-copyleft':
      return { decision: 'deny', licenseClass, reason: `${name} is strong copyleft: reusing it can oblige the whole product to be published under it` };
    case 'source-available':
      return { decision: 'deny', licenseClass, reason: `${name} is source-available, not open source: redistribution or competing use is restricted` };
  }
}
