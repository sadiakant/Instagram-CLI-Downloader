const fs = require('fs');
const path = require('path');
const JSZip = require('jszip');

const { DOWNLOADS_DIR, ANSI, DEFAULT_USER_AGENT } = require('./constants');
const {
  ensureDirectoryExists,
  renderProgressLine,
  clearProgressLine,
  finishProgressLine,
  createSmoothProgress,
  createNullProgress,
  renderMenuBox,
  formatFileSize,
  formatDateTime,
  colorize,
} = require('./cli');
const { createAsset, extractHighlights, ensureNodeHasMedia, buildPostAssets } = require('./instagram-media');

function dedupeAssets(assets) {
  const unique = new Map();
  for (const asset of assets) {
    const key = `${asset.folder}|${asset.url}`;
    if (!unique.has(key)) unique.set(key, asset);
  }
  return Array.from(unique.values());
}

async function buildAssetsForSelection(scan, selectedOptions, options = {}) {
  const { quiet = false } = options;
  const assets = [];

  if (selectedOptions.has('dp') && scan.profile.dpUrl) {
    assets.push(
      createAsset({
        url: scan.profile.dpUrl,
        folder: 'dp',
        baseName: `${scan.profile.username}_dp`,
        extensionFallback: '.jpg',
        category: 'dp',
        sourceCode: 'dp',
      })
    );
  }

  if (selectedOptions.has('stories')) {
    assets.push(...scan.storyAssets);
  }

  if (selectedOptions.has('highlights')) {
    if (scan.highlightAssets.length === 0 && scan.highlightEntries?.length > 0) {
      if (!quiet) console.log('\nRefreshing highlight media...');
      scan.highlightAssets = await extractHighlights(scan.session.detailPage, scan.profile.username, scan.highlightEntries);
    }
    assets.push(...scan.highlightAssets);
  }

  const needsTimelineAssets = ['videos', 'reels', 'photos', 'carousels', 'thumbnails'].some((key) => selectedOptions.has(key));
  if (!needsTimelineAssets) {
    return dedupeAssets(assets);
  }

  if (!quiet) console.log('\nPreparing selected post media...');
  const prepareProgress = quiet ? createNullProgress() : createSmoothProgress('Preparing media', 100);
  prepareProgress.pulseUntil(2, `Preparing media from ${scan.timelinePosts.length} scanned post(s)`);
  try {
    for (let i = 0; i < scan.timelinePosts.length; i++) {
      let node = scan.timelinePosts[i];
      const mediaLabel =
        node.product_type === 'clips'
          ? `reel/${node.code}`
          : node.media_type === 8
            ? `carousel/${node.code}`
            : node.media_type === 2
              ? `video/${node.code}`
              : `photo/${node.code}`;
      prepareProgress.pulseUntil(((i + 0.9) / scan.timelinePosts.length) * 100, mediaLabel);
      node = await ensureNodeHasMedia(scan.session.detailPage, node, scan.profile.username);
      scan.timelinePosts[i] = node;
      assets.push(...buildPostAssets(node, selectedOptions));
      prepareProgress.set(((i + 1) / scan.timelinePosts.length) * 100, mediaLabel);
    }
    prepareProgress.complete('Prepared media');
  } catch (error) {
    prepareProgress.stop();
    finishProgressLine();
    throw error;
  }
  if (!quiet) console.log(`Prepared media from ${scan.timelinePosts.length} scanned post(s).`);

  return dedupeAssets(assets);
}

async function fetchMediaBuffer(url, { userAgent, cookies, referer } = {}) {
  const headers = {
    'user-agent': userAgent || DEFAULT_USER_AGENT,
    referer: referer || 'https://www.instagram.com/',
    accept: '*/*',
  };

  if (cookies && cookies.length > 0) {
    headers.cookie = cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');
  }

  const response = await fetch(url, { headers, redirect: 'follow' });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  return Buffer.from(await response.arrayBuffer());
}

async function downloadMediaToFiles(assets, outputDir, options = {}) {
  const { userAgent, cookies, onLog } = options;
  ensureDirectoryExists(outputDir);

  const saved = [];
  let ok = 0;
  let failed = 0;

  for (let i = 0; i < assets.length; i++) {
    const asset = assets[i];
    const relativePath = `${asset.folder}/${asset.filename}`;
    const absoluteDir = path.join(outputDir, asset.folder);
    const absolutePath = path.join(absoluteDir, asset.filename);

    try {
      ensureDirectoryExists(absoluteDir);
      const buffer = await fetchMediaBuffer(asset.url, { userAgent, cookies });
      fs.writeFileSync(absolutePath, buffer);
      saved.push(absolutePath);
      ok += 1;
      if (typeof onLog === 'function') {
        onLog(`[${i + 1}/${assets.length}] ${relativePath} (${formatFileSize(buffer.length)})`);
      }
    } catch (error) {
      failed += 1;
      if (typeof onLog === 'function') {
        onLog(`[${i + 1}/${assets.length}] FAILED ${relativePath}: ${error.message}`);
      }
    }
  }

  return { saved, ok, failed };
}

async function downloadMedia(assets, zipFilename, userAgent, options = {}) {
  const { cookies, quiet = false, onLog, outputDir = DOWNLOADS_DIR } = options;
  ensureDirectoryExists(outputDir);
  const zip = new JSZip();
  let downloaded = 0;
  const downloadProgress = quiet ? null : createSmoothProgress('Downloading', 100);
  if (downloadProgress) downloadProgress.pulseUntil(2, `Download queue started with ${assets.length} file(s)`);

  for (let i = 0; i < assets.length; i++) {
    const asset = assets[i];
    const relativePath = `${asset.folder}/${asset.filename}`;

    try {
      if (downloadProgress) downloadProgress.pulseUntil(((i + 0.9) / assets.length) * 100, relativePath);
      const buffer = await fetchMediaBuffer(asset.url, { userAgent, cookies });
      zip.file(relativePath, buffer);
      downloaded += 1;
      if (downloadProgress) downloadProgress.set(((i + 1) / assets.length) * 100, relativePath);
      if (typeof onLog === 'function') {
        onLog(`[${i + 1}/${assets.length}] ${relativePath} (${formatFileSize(buffer.length)})`);
      }
    } catch (error) {
      if (downloadProgress) {
        downloadProgress.stop();
        clearProgressLine();
      }
      console.log(`Failed to download ${asset.filename}: ${error.message}`);
      if (downloadProgress) downloadProgress.set(((i + 1) / assets.length) * 100, `Failed ${asset.filename}`);
      if (typeof onLog === 'function') {
        onLog(`[${i + 1}/${assets.length}] FAILED ${relativePath}: ${error.message}`);
      }
    }
  }

  if (downloadProgress) downloadProgress.complete('Download pass complete');

  if (downloaded === 0) {
    console.log('No media could be downloaded.');
    return null;
  }

  const absoluteZipPath = path.join(outputDir, zipFilename);
  let packageTick = 0;
  const zipBuffer = await zip.generateAsync(
    { type: 'nodebuffer' },
    (metadata) => {
      if (quiet) return;
      const current = Math.max(1, Math.round(metadata.percent || 0));
      renderProgressLine('Packaging ZIP', current, 100, packageTick, metadata.currentFile || zipFilename);
      packageTick += 1;
    }
  );
  finishProgressLine();
  fs.writeFileSync(absoluteZipPath, zipBuffer);
  const zipStats = fs.statSync(absoluteZipPath);

  if (quiet) {
    console.log(`ZIP: ${absoluteZipPath} (${formatFileSize(zipStats.size)}, ${downloaded} file(s))`);
    return { zipPath: absoluteZipPath, downloaded };
  }

  renderMenuBox(
    'Download Complete',
    `Downloaded ${downloaded} file(s) successfully`,
    [
      `ZIP Name       : ${path.basename(absoluteZipPath)}`,
      `ZIP Path       : ${absoluteZipPath}`,
      `ZIP Size       : ${formatFileSize(zipStats.size)}`,
      `Created At     : ${formatDateTime(zipStats.birthtime)}`,
    ],
    ANSI.green
  );

  console.log(`\n${colorize('⭐ If you find this tool helpful, please give it a star on GitHub:', ANSI.yellow)}`);
  console.log(colorize('   https://github.com/sadiakant/instagram-cli-downloader\n', ANSI.cyan));

  return { zipPath: absoluteZipPath, downloaded };
}

module.exports = {
  buildAssetsForSelection,
  downloadMedia,
  downloadMediaToFiles,
  fetchMediaBuffer,
};
