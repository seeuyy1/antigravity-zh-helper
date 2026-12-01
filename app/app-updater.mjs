import {
  REPO_NAME,
  REPO_OWNER,
  compareVersions,
  isRepoConfigured
} from './dict-updater.mjs';

const TIMEOUT_MS = 8000;
const RELEASES_BASE = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases`;
const API_LATEST_URL = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest`;

export function getDefaultReleasesUrl() {
  return `${RELEASES_BASE}/latest`;
}

export function isAllowedReleaseUrl(url) {
  return typeof url === 'string' && url.startsWith(RELEASES_BASE);
}

async function fetchLatestViaApi(currentVersion) {
  const res = await fetch(API_LATEST_URL, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': `Antigravity-ZH-Helper/${currentVersion}`
    },
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });

  if (!res.ok) {
    throw new Error(`GitHub API HTTP ${res.status}`);
  }

  const data = await res.json();
  const tagName = String(data.tag_name || '').trim();
  if (!tagName) {
    throw new Error('Release 缺少 tag_name');
  }

  const releaseUrl = isAllowedReleaseUrl(data.html_url)
    ? data.html_url
    : getDefaultReleasesUrl();

  return {
    latestVersion: tagName.replace(/^v/i, ''),
    releaseName: String(data.name || tagName).trim(),
    releaseUrl
  };
}

async function fetchLatestViaRedirect(currentVersion) {
  const res = await fetch(getDefaultReleasesUrl(), {
    method: 'HEAD',
    redirect: 'follow',
    headers: { 'User-Agent': `Antigravity-ZH-Helper/${currentVersion}` },
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });

  const match = res.url.match(/\/releases\/tag\/([^/?#]+)/i);
  if (!match) {
    throw new Error('未能从 Releases 页面解析出版本标签');
  }

  const tagName = decodeURIComponent(match[1]);
  const releaseUrl = isAllowedReleaseUrl(res.url) ? res.url : getDefaultReleasesUrl();

  return {
    latestVersion: tagName.replace(/^v/i, ''),
    releaseName: tagName,
    releaseUrl
  };
}

export async function checkAppUpdate(currentVersion) {
  if (!isRepoConfigured()) {
    return {
      hasUpdate: false,
      currentVersion: String(currentVersion || '0.0.0').replace(/^v/i, ''),
      latestVersion: '',
      releaseName: '',
      releaseUrl: ''
    };
  }

  let latest;
  try {
    latest = await fetchLatestViaApi(currentVersion);
  } catch {
    latest = await fetchLatestViaRedirect(currentVersion);
  }

  const cleanCurrent = String(currentVersion || '0.0.0').replace(/^v/i, '');
  const hasUpdate = compareVersions(latest.latestVersion, cleanCurrent) > 0;

  return {
    hasUpdate,
    currentVersion: cleanCurrent,
    latestVersion: latest.latestVersion,
    releaseName: latest.releaseName,
    releaseUrl: latest.releaseUrl
  };
}
