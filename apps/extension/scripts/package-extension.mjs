import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const EXT_ROOT = path.resolve(__dirname, '..');

const MAX_UNPACKED_BYTES = 5 * 1024 * 1024; // 5 MB bundle budget
const MAX_ZIP_BYTES = 2 * 1024 * 1024; // 2 MB compressed store upload budget

// Precompute IEEE 802.3 CRC-32 lookup table (compatible with Node 18/20/22 without external deps)
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Pure-Node deterministic ZIP builder (PKZIP 2.0 compatible) requiring zero OS zip binaries.
 */
export function createZipBuffer(entries) {
  const normalizedEntries = [...entries]
    .map((entry) => ({
      cleanName: entry.name.replace(/\\/g, '/').replace(/^\/+/, ''),
      data: entry.data,
    }))
    .sort((a, b) => a.cleanName.localeCompare(b.cleanName));

  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const entry of normalizedEntries) {
    const cleanName = entry.cleanName;
    const nameBuf = Buffer.from(cleanName, 'utf8');
    const rawData = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    const compressedData = zlib.deflateRawSync(rawData);
    const crc = crc32(rawData);

    // Local file header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // local file header signature
    localHeader.writeUInt16LE(20, 4); // version needed to extract
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(8, 8); // compression method: 8 (deflate)
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0x5421, 12); // mod date
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressedData.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra field length

    localChunks.push(localHeader, nameBuf, compressedData);

    // Central directory header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // central file header signature
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
    centralHeader.writeUInt16LE(8, 10); // deflate
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x5421, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressedData.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra length
    centralHeader.writeUInt16LE(0, 32); // file comment length
    centralHeader.writeUInt16LE(0, 34); // disk number start
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42); // relative offset of local header

    centralChunks.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressedData.length;
  }

  const centralDirBuffer = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // End of central directory signature
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // start disk
  eocd.writeUInt16LE(normalizedEntries.length, 8);
  eocd.writeUInt16LE(normalizedEntries.length, 10);
  eocd.writeUInt32LE(centralDirBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localChunks, centralDirBuffer, eocd]);
}

function collectFilesRecursive(dirPath, canonicalRoot, baseDir = dirPath) {
  const collected = [];
  const items = fs.readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const item of items) {
    if (item.isSymbolicLink()) {
      throw new Error(`Symbolic links are not permitted in extension dist bundle: ${item.name}`);
    }
    const full = path.join(dirPath, item.name);
    const realFull = fs.realpathSync(full);
    if (realFull !== canonicalRoot && !realFull.startsWith(`${canonicalRoot}${path.sep}`)) {
      throw new Error(`Extension bundle path escapes dist directory: ${full}`);
    }
    if (item.isDirectory()) {
      collected.push(...collectFilesRecursive(full, canonicalRoot, baseDir));
    } else if (item.isFile()) {
      collected.push({
        name: path.relative(baseDir, full).replace(/\\/g, '/'),
        fullPath: full,
        data: fs.readFileSync(full),
      });
    }
  }
  return collected;
}

/**
 * Validates Chrome Web Store MV3 manifest compliance, referenced assets, and bundle limits.
 */
export function validateExtensionDist(distDir) {
  const errors = [];
  const manifestPath = path.join(distDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return { valid: false, errors: [`Missing manifest.json in ${distDir}`], manifest: null, totalBytes: 0, fileCount: 0 };
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    return {
      valid: false,
      errors: [`Invalid JSON in manifest.json: ${err instanceof Error ? err.message : String(err)}`],
      manifest: null,
      totalBytes: 0,
      fileCount: 0,
    };
  }

  if (manifest.manifest_version !== 3) {
    errors.push(`manifest_version must be 3 (received ${String(manifest.manifest_version)})`);
  }
  if (typeof manifest.name !== 'string' || manifest.name.trim().length === 0 || manifest.name.length > 75) {
    errors.push('Manifest name must be 1–75 characters for Chrome Web Store');
  }
  if (typeof manifest.description !== 'string' || manifest.description.trim().length === 0 || manifest.description.length > 132) {
    errors.push('Manifest description must be 1–132 characters for Chrome Web Store');
  }
  if (typeof manifest.version !== 'string' || !/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(manifest.version)) {
    errors.push(`Invalid Chrome Web Store version string: ${String(manifest.version)}`);
  }

  // Reject deprecated MV2 fields and unsafe CSP
  for (const forbidden of ['browser_action', 'page_action']) {
    if (forbidden in manifest) {
      errors.push(`Deprecated MV2 key "${forbidden}" is not allowed in Manifest V3`);
    }
  }
  if (manifest.background?.scripts) {
    errors.push('MV2 background.scripts is unsupported; use MV3 background.service_worker');
  }
  if (typeof manifest.content_security_policy === 'string') {
    errors.push('MV3 forbids string content_security_policy');
  } else if (manifest.content_security_policy && typeof manifest.content_security_policy === 'object') {
    const extPagesCsp = String(manifest.content_security_policy.extension_pages ?? '');
    if (
      extPagesCsp.includes('unsafe-eval') ||
      extPagesCsp.includes('unsafe-inline') ||
      /https?:\/\//i.test(extPagesCsp)
    ) {
      errors.push('MV3 extension_pages CSP forbids unsafe-eval, unsafe-inline, and remote origins');
    }
  }

  const requiredAssets = new Set(['panel.html']);
  if (manifest.action?.default_popup) requiredAssets.add(manifest.action.default_popup);
  if (manifest.devtools_page) requiredAssets.add(manifest.devtools_page);
  if (manifest.options_page) requiredAssets.add(manifest.options_page);
  if (manifest.options_ui?.page) requiredAssets.add(manifest.options_ui.page);
  if (manifest.background?.service_worker) requiredAssets.add(manifest.background.service_worker);

  if (manifest.icons) {
    for (const iconPath of Object.values(manifest.icons)) {
      if (typeof iconPath === 'string') requiredAssets.add(iconPath);
    }
  }
  if (manifest.action?.default_icon) {
    for (const iconPath of Object.values(manifest.action.default_icon)) {
      if (typeof iconPath === 'string') requiredAssets.add(iconPath);
    }
  }
  if (Array.isArray(manifest.content_scripts)) {
    for (const cs of manifest.content_scripts) {
      for (const jsFile of cs.js ?? []) requiredAssets.add(jsFile);
      for (const cssFile of cs.css ?? []) requiredAssets.add(cssFile);
    }
  }
  if (Array.isArray(manifest.web_accessible_resources)) {
    for (const entry of manifest.web_accessible_resources) {
      for (const resPath of entry.resources ?? []) {
        if (typeof resPath === 'string' && !resPath.includes('*')) {
          requiredAssets.add(resPath);
        }
      }
    }
  }

  const canonicalDistDir = fs.realpathSync(distDir);
  for (const relAsset of requiredAssets) {
    const resolved = path.resolve(distDir, relAsset);
    if (!fs.existsSync(resolved)) {
      errors.push(`Referenced extension asset missing in dist: ${relAsset}`);
      continue;
    }
    const realResolved = fs.realpathSync(resolved);
    if (!realResolved.startsWith(`${canonicalDistDir}${path.sep}`) || !fs.statSync(resolved).isFile()) {
      errors.push(`Referenced extension asset escapes dist or is not a file: ${relAsset}`);
    }
  }

  let files = [];
  try {
    files = collectFilesRecursive(distDir, canonicalDistDir);
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

  for (const file of files) {
    if (file.name.endsWith('.html')) {
      const htmlText = file.data.toString('utf8');
      if (/<script\b[^>]*src=["']https?:\/\//i.test(htmlText)) {
        errors.push(`MV3 forbids remote <script src="http(s)://..."> in ${file.name}`);
      }
    }
  }

  const totalBytes = files.reduce((acc, f) => acc + f.data.length, 0);
  if (totalBytes > MAX_UNPACKED_BYTES) {
    errors.push(`Unpacked extension size (${totalBytes} bytes) exceeds 5 MB limit`);
  }

  return {
    valid: errors.length === 0,
    errors,
    manifest,
    totalBytes,
    fileCount: files.length,
    files,
  };
}

/**
 * Reads PNG IHDR chunk dimensions without external image packages.
 */
export function readPngDimensions(pngBuffer) {
  const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (
    pngBuffer.length < 24 ||
    !pngBuffer.subarray(0, 8).equals(PNG_SIG) ||
    pngBuffer.subarray(12, 16).toString('ascii') !== 'IHDR'
  ) {
    return null;
  }
  return {
    width: pngBuffer.readUInt32BE(16),
    height: pngBuffer.readUInt32BE(20),
  };
}

export function validateStoreAssets(storeAssetsDir) {
  const errors = [];
  const required = [
    { file: 'store-listing.md', type: 'text' },
    { file: 'promo-marquee-1280x800.png', width: 1280, height: 800 },
    { file: 'promo-small-440x280.png', width: 440, height: 280 },
    { file: 'screenshot-1-dual-score-1280x800.png', width: 1280, height: 800 },
    { file: 'screenshot-2-devtools-diff-1280x800.png', width: 1280, height: 800 },
  ];

  for (const item of required) {
    const targetPath = path.join(storeAssetsDir, item.file);
    if (!fs.existsSync(targetPath)) {
      errors.push(`Missing Chrome Web Store asset: ${item.file}`);
      continue;
    }
    const buf = fs.readFileSync(targetPath);
    if (buf.length === 0) {
      errors.push(`Empty Chrome Web Store asset: ${item.file}`);
      continue;
    }
    if (item.width && item.height) {
      const dims = readPngDimensions(buf);
      if (!dims || dims.width !== item.width || dims.height !== item.height) {
        errors.push(
          `Asset ${item.file} expected ${item.width}x${item.height} PNG, got ${dims ? `${dims.width}x${dims.height}` : 'invalid PNG'}`
        );
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

export function packageExtension(options = {}) {
  const distDir = options.distDir ?? path.join(EXT_ROOT, 'dist');
  const outDir = options.outDir ?? path.join(EXT_ROOT, 'dist-package');
  const storeAssetsDir = options.storeAssetsDir ?? path.join(EXT_ROOT, 'store-assets');

  const distValidation = validateExtensionDist(distDir);
  if (!distValidation.valid) {
    throw new Error(`Extension MV3 validation failed:\n- ${distValidation.errors.join('\n- ')}`);
  }

  const assetsValidation = validateStoreAssets(storeAssetsDir);
  if (!assetsValidation.valid) {
    throw new Error(`Store assets validation failed:\n- ${assetsValidation.errors.join('\n- ')}`);
  }

  const zipBuffer = createZipBuffer(
    distValidation.files.map((f) => ({ name: f.name, data: f.data }))
  );

  if (zipBuffer.length > MAX_ZIP_BYTES) {
    throw new Error(`Packaged extension zip (${zipBuffer.length} bytes) exceeds 2 MB budget`);
  }

  fs.mkdirSync(outDir, { recursive: true });
  const zipFilename = `agentlens-chrome-v${distValidation.manifest.version}.zip`;
  const zipPath = path.join(outDir, zipFilename);
  fs.writeFileSync(zipPath, zipBuffer);

  return {
    zipPath,
    zipBytes: zipBuffer.length,
    unpackedBytes: distValidation.totalBytes,
    fileCount: distValidation.fileCount,
    version: distValidation.manifest.version,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const result = packageExtension();
  console.log(
    `✔ Verified MV3 Chrome Extension v${result.version}: ${result.fileCount} files (${(result.unpackedBytes / 1024).toFixed(1)} KB unpacked -> ${(result.zipBytes / 1024).toFixed(1)} KB zip)`
  );
  console.log(`✔ Store archive ready: ${result.zipPath}`);
}
