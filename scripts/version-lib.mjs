export const DSH_VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

const PROJECT_REVISION_RE = /-r([1-9]\d*)$/;
const ANY_PROJECT_REVISION_RE = /-r\d+$/;
const DSH_VERSION_PARTS_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

export function normalizeVersion(value) {
  return String(value ?? '').trim().replace(/^dsh-v/i, '').replace(/^v/i, '');
}

export function validateDshVersion(value) {
  const version = normalizeVersion(value);
  if (!DSH_VERSION_RE.test(version) || ANY_PROJECT_REVISION_RE.test(version)) {
    throw new Error(`invalid DSH version: ${value}`);
  }
  return version;
}

/**
 * Project versions are either the upstream DSH version (for example
 * 0.3.0-rc.5) or that version with a project revision suffix (-r1, -r2, ...).
 */
export function parseProjectVersion(value) {
  const version = normalizeVersion(value);
  const match = PROJECT_REVISION_RE.exec(version);
  if (!match && ANY_PROJECT_REVISION_RE.test(version)) return null;
  const revision = match ? Number(match[1]) : 0;
  const dshVersion = match ? version.slice(0, match.index) : version;
  if (!DSH_VERSION_RE.test(dshVersion)) return null;
  return { version, dshVersion, revision };
}

export function formatProjectVersion(dshVersion, revision = 0) {
  const normalized = validateDshVersion(dshVersion);
  if (!Number.isInteger(revision) || revision < 0) {
    throw new Error(`invalid project revision: ${revision}`);
  }
  return revision === 0 ? normalized : `${normalized}-r${revision}`;
}

function parseDshVersionParts(value) {
  const version = validateDshVersion(value);
  const match = DSH_VERSION_PARTS_RE.exec(version);
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

/** Compare two DSH upstream versions using SemVer precedence rules. */
export function compareDshVersions(a, b) {
  const left = parseDshVersionParts(a);
  const right = parseDshVersionParts(b);
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] !== right[key]) return left[key] - right[key];
  }
  if (left.prerelease.length === 0 && right.prerelease.length === 0) return 0;
  if (left.prerelease.length === 0) return 1;
  if (right.prerelease.length === 0) return -1;
  const length = Math.max(left.prerelease.length, right.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = left.prerelease[index];
    const rightPart = right.prerelease[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    const leftNumeric = /^\d+$/.test(leftPart);
    const rightNumeric = /^\d+$/.test(rightPart);
    if (leftNumeric && rightNumeric) {
      const difference = Number(leftPart) - Number(rightPart);
      if (difference !== 0) return difference;
    } else if (leftNumeric !== rightNumeric) {
      return leftNumeric ? -1 : 1;
    } else if (leftPart !== rightPart) {
      return leftPart < rightPart ? -1 : 1;
    }
  }
  return 0;
}
