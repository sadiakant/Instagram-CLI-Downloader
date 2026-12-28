#!/usr/bin/env node
const { parseArgs } = require('node:util');
const path = require('path');
const fs = require('fs');

const { ANSI, DOWNLOADS_DIR, COOKIE_FILE } = require('./scripts/constants');

const {
  askQuestion,
  sanitizeName,
  formatCount,
  colorize,
  renderMenuBox,
  askDownloadMode,
  askSelectedMediaLinks,
  askDownloadSelection,
  askPostDownloadAction,
} = require('./scripts/cli');

const {
  createBrowserSession,
  closeBrowserSession,
  scanProfile,
} = require('./scripts/instagram-session');

const {
  buildAssetsForSelection,
  downloadMedia,
  downloadMediaToFiles,
} = require('./scripts/downloader');

const { scanSelectedMedia } = require('./scripts/selected-media');

const VERSION = '0.1.0';

function renderWelcome() {
  const rows = [
    'Instagram CLI Downloader',
    'Scan once, then download selected media types.',
  ];

  renderMenuBox('Welcome', null, rows, ANSI.blue);
}

function buildScanOverviewRows(scan) {
  const rows = [
    `Instagram Username : @${scan.profile.username}`,
    `Profile Type       : ${scan.profile.isPrivate ? 'Private' : 'Public'}`,
    `Total Posts        : ${scan.profile.totalPosts}`,
    `Followers          : ${formatCount(scan.profile.followers)}`,
    `Following          : ${formatCount(scan.profile.following)}`,
  ];

  if (scan.profile.links.length > 0) {
    scan.profile.links.forEach((link, index) => {
      rows.push(`Link ${index + 1}            : ${link}`);
    });
  } else {
    rows.push('Links              : None');
  }

  return rows;
}

function printScanReport(scan) {
  renderMenuBox(
    'Scan Result',
    'Profile overview and discovered media',
    buildScanOverviewRows(scan),
    ANSI.cyan
  );

  if (scan.summary.totalScannedPosts !== scan.profile.totalPosts) {
    renderMenuBox(
      'Scan Note',
      'Instagram returned fewer accessible posts than the profile total',
      [
        `Profile shows     : ${scan.profile.totalPosts} posts`,
        `Timeline returned : ${scan.summary.totalScannedPosts} accessible posts`,
      ],
      ANSI.dim
    );
  }
}

function buildZipFilename(scan, selectedOptions) {
  const selectedSlug = [...selectedOptions].sort().join('_');
  return `${sanitizeName(scan.profile.username)}_${selectedSlug}.zip`;
}

function buildSelectedZipFilename() {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, '');
  return `selected_media_${stamp}.zip`;
}

async function runSelectionLoop(scan, session) {
  while (true) {
    const selection = await askDownloadSelection(scan);
    if (selection.action === 'exit') {
      return 'exit';
    }
    if (selection.action === 'downloadSelectedMedia') {
      return 'downloadSelectedMedia';
    }
    if (selection.action === 'selectAnotherProfile') {
      return 'selectAnotherProfile';
    }

    const assets = await buildAssetsForSelection(scan, selection.selectedOptions);

    if (assets.length === 0) {
      console.log('No downloadable media matched your selected options.');
    } else {
      const zipFilename = buildZipFilename(scan, selection.selectedOptions);
      console.log(`\nReady to download ${assets.length} highest-quality file(s).`);
      await downloadMedia(assets, zipFilename, session.userAgent);
    }

    const nextAction = await askPostDownloadAction();
    if (nextAction === 'exit') {
      return 'exit';
    }
    if (nextAction === 'downloadSelectedMedia') {
      return 'downloadSelectedMedia';
    }
    if (nextAction === 'selectAnotherProfile') {
      return 'selectAnotherProfile';
    }
  }
}

async function runSelectedMediaFlow() {
  const links = await askSelectedMediaLinks();
  const session = await createBrowserSession();

  try {
    const assets = await scanSelectedMedia(session, links);

    if (assets.length === 0) {
      console.log('No downloadable media found for the selected links.');
    } else {
      console.log(`\nReady to download ${assets.length} highest-quality file(s).`);
      await downloadMedia(assets, buildSelectedZipFilename(), session.userAgent);
    }

    return await askPostDownloadAction();
  } finally {
    await closeBrowserSession(session);
  }
}

async function runProfileFlow() {
  const profileUrl = await askQuestion(colorize('Enter Instagram username or URL: ', ANSI.bold));
  const session = await createBrowserSession();

  try {
    const scan = await scanProfile(session, profileUrl);
    printScanReport(scan);
    return await runSelectionLoop(scan, session);
  } finally {
    await closeBrowserSession(session);
  }
}

async function main() {
  renderWelcome();

  let nextMode = await askDownloadMode();

  while (true) {
    try {
      const action = nextMode === 'downloadSelectedMedia'
        ? await runSelectedMediaFlow()
        : await runProfileFlow();

      if (action === 'exit') {
        return;
      }
      if (action === 'downloadSelectedMedia') {
        nextMode = 'downloadSelectedMedia';
        continue;
      }
      nextMode = 'downloadBulkMedia';
    } catch (error) {
      console.error(`Error: ${error.message}`);
      process.exitCode = 1;
      return;
    }
  }
}

// ---------------------------------------------------------------------------
// Non-interactive CLI
// ---------------------------------------------------------------------------

const CLI_OPTIONS = {
  url: { type: 'string', multiple: true, short: 'u' },
  file: { type: 'string', short: 'f' },
  out: { type: 'string', short: 'o' },
  zip: { type: 'boolean' },
  cookies: { type: 'string', short: 'c' },
  headless: { type: 'boolean', default: true },
  quiet: { type: 'boolean', short: 'q' },
  user: { type: 'string' },
  type: { type: 'string', short: 't' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'V' },
};

const INSTAGRAM_LINK_PATTERN = /(?:https?:\/\/)?(?:www\.)?instagram\.com\/[^\s,]+/gi;

const TYPE_ALIASES = {
  reels: 'reels',
  reel: 'reels',
  videos: 'videos',
  video: 'videos',
  photos: 'photos',
  photo: 'photos',
  carousels: 'carousels',
  carousel: 'carousels',
  thumbnails: 'thumbnails',
  thumbnail: 'thumbnails',
  dp: 'dp',
  avatar: 'dp',
  stories: 'stories',
  story: 'stories',
  highlights: 'highlights',
  highlight: 'highlights',
  whole: 'whole',
  all: 'whole',
};

const ALL_MEDIA_TYPES = new Set([
  'videos',
  'reels',
  'photos',
  'carousels',
  'thumbnails',
  'dp',
  'stories',
  'highlights',
]);

function printVersion() {
  console.log(`instagram-cli-downloader v${VERSION}`);
}

function printHelp() {
  console.log(`Instagram CLI Downloader v${VERSION}

Usage:
  node index.js                                   # interactive mode
  node index.js download [options] <url> [<url> ...]
  node index.js profile --user <username-or-url> [options]

Commands:
  download    Download one or more specific post/reel/story/highlight URLs.
  profile     Bulk-download an entire Instagram profile (non-interactive).

Download options:
  -u, --url <url>      Instagram URL to download (repeatable).
  -f, --file <path>    Read Instagram URLs from a file (any text; URLs are
                       auto-detected, e.g. a saved chat export).
  -o, --out <dir>      Output directory for downloaded files (default: ./Downloads).
      --zip            Package results into a single ZIP instead of loose files.
  -c, --cookies <path> Cookie file path (default: .env/cookie.json).

Profile options:
      --user <name|url>  Username or profile URL to scan.
  -t, --type <list>      Comma-separated media types:
                         reels,videos,photos,carousels,thumbnails,dp,stories,
                         highlights,whole (default: whole).
  -o, --out <dir>        Output directory (loose files) or ZIP location.
      --zip              Package results into a single ZIP.

General options:
      --no-headless      Show the browser window instead of running headless.
  -q, --quiet            Minimal output (final summary only).
  -h, --help             Show this help.
  -V, --version          Show version.

Examples:
  node index.js download -u https://www.instagram.com/reel/ABC123/
  node index.js download https://www.instagram.com/reel/ABC123/ \\
      https://www.instagram.com/reel/XYZ789/ -o ./videos
  node index.js download -f chat.txt -o ./videos
  node index.js profile --user someuser --type reels,photos -o ./out`);
}

function cleanUrl(item) {
  return String(item || '').trim().replace(/[),.;\]]+$/g, '');
}

function urlDedupeKey(url) {
  try {
    const normalized = url.includes('://') ? url : `https://${url}`;
    const parsed = new URL(normalized);
    const host = parsed.hostname.replace(/^www\./, '');
    return `${host}${parsed.pathname}`.replace(/\/+$/, '');
  } catch {
    return url;
  }
}

function collectUrls(values, positionals) {
  const urls = [];

  if (values.url) {
    urls.push(...values.url);
  }

  if (values.file) {
    const content = fs.readFileSync(values.file, 'utf8');
    urls.push(...(content.match(INSTAGRAM_LINK_PATTERN) || []));
  }

  urls.push(...positionals);

  const seen = new Set();
  const result = [];
  for (const url of urls.map(cleanUrl).filter(Boolean)) {
    const key = urlDedupeKey(url);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(url);
    }
  }

  return result;
}

function parseTypeSelection(typeString) {
  if (!typeString) {
    return new Set(ALL_MEDIA_TYPES);
  }

  const keys = new Set();
  for (const token of typeString.split(',')) {
    const key = TYPE_ALIASES[token.trim().toLowerCase()];
    if (!key) {
      throw new Error(`Unknown media type: ${token}`);
    }
    if (key === 'whole') {
      return new Set(ALL_MEDIA_TYPES);
    }
    keys.add(key);
  }

  if (keys.size === 0) {
    throw new Error('No media types selected.');
  }

  return keys;
}

async function runDownloadCommand(opts) {
  const {
    urls,
    outDir,
    cookieFile,
    headless,
    quiet,
    zip,
  } = opts;
  const log = quiet ? () => {} : (msg) => console.log(msg);

  if (urls.length === 0) {
    console.error('No Instagram URLs provided. Use --url, --file, or positional URLs.');
    return 1;
  }

  log(`Scanning ${urls.length} link(s)...`);
  const session = await createBrowserSession({ headless, cookieFile, silent: true });

  try {
    const assets = await scanSelectedMedia(session, urls, { quiet: true, onLog: log });

    if (assets.length === 0) {
      console.error('No downloadable media found for the provided links.');
      return 1;
    }

    log(`Found ${assets.length} file(s).`);
    if (zip) {
      await downloadMedia(assets, buildSelectedZipFilename(), session.userAgent, {
        cookies: session.cookies,
        quiet: true,
        onLog: log,
        outputDir: outDir,
      });
    } else {
      const result = await downloadMediaToFiles(assets, outDir, {
        userAgent: session.userAgent,
        cookies: session.cookies,
        onLog: log,
      });
      console.log(`Done: ${result.ok} downloaded, ${result.failed} failed -> ${outDir}`);
      return result.ok > 0 ? 0 : 1;
    }

    return 0;
  } finally {
    await closeBrowserSession(session);
  }
}

async function runProfileCommand(opts) {
  const {
    profileUrl,
    types,
    outDir,
    cookieFile,
    headless,
    quiet,
    zip,
  } = opts;
  const log = quiet ? () => {} : (msg) => console.log(msg);

  log(`Scanning profile ${profileUrl} ...`);
  const session = await createBrowserSession({ headless, cookieFile, silent: true });

  try {
    const scan = await scanProfile(session, profileUrl, { quiet: true, onLog: log });
    const assets = await buildAssetsForSelection(scan, types, { quiet: true });

    if (assets.length === 0) {
      console.error('No downloadable media found for this profile.');
      return 1;
    }

    log(`Found ${assets.length} file(s).`);
    if (zip) {
      await downloadMedia(assets, buildZipFilename(scan, types), session.userAgent, {
        cookies: session.cookies,
        quiet: true,
        onLog: log,
        outputDir: outDir,
      });
    } else {
      const result = await downloadMediaToFiles(assets, outDir, {
        userAgent: session.userAgent,
        cookies: session.cookies,
        onLog: log,
      });
      console.log(`Done: ${result.ok} downloaded, ${result.failed} failed -> ${outDir}`);
      return result.ok > 0 ? 0 : 1;
    }

    return 0;
  } finally {
    await closeBrowserSession(session);
  }
}

async function cliMain(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    options: CLI_OPTIONS,
    allowPositionals: true,
    strict: false,
  });

  if (values.help) {
    printHelp();
    return 0;
  }
  if (values.version) {
    printVersion();
    return 0;
  }

  const command = positionals[0];
  const rest = positionals.slice(1);

  const headless = values['no-headless'] ? false : values.headless;
  const outDir = values.out ? path.resolve(values.out) : DOWNLOADS_DIR;
  const cookieFile = values.cookies ? path.resolve(values.cookies) : COOKIE_FILE;
  const quiet = Boolean(values.quiet);
  const zip = Boolean(values.zip);

  const isProfile = command === 'profile' || Boolean(values.user);
  if (isProfile) {
    const profileUrl = values.user || rest[0];
    if (!profileUrl) {
      console.error('Profile mode requires --user <username-or-url>.');
      return 1;
    }
    return runProfileCommand({
      profileUrl,
      types: parseTypeSelection(values.type),
      outDir,
      cookieFile,
      headless,
      quiet,
      zip,
    });
  }

  const urls = collectUrls(values, rest);
  const isDownload = command === 'download' || urls.length > 0;
  if (isDownload) {
    return runDownloadCommand({ urls, outDir, cookieFile, headless, quiet, zip });
  }

  // Fall through to interactive mode (no recognized CLI arguments).
  await main();
  return process.exitCode || 0;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

if (require.main === module) {
  const argv = process.argv.slice(2);

  if (argv.length === 0) {
    main();
  } else {
    cliMain(argv)
      .then((code) => {
        process.exitCode = code;
      })
      .catch((error) => {
        console.error(`Error: ${error.message}`);
        process.exitCode = 1;
      });
  }
}
