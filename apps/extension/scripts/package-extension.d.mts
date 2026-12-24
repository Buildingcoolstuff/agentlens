export interface ZipEntryInput {
  name: string;
  data: Buffer | Uint8Array | string;
}

export interface ExtensionFileEntry {
  name: string;
  data: Buffer;
}

export interface ExtensionDistValidationResult {
  valid: boolean;
  errors: string[];
  manifest: Record<string, unknown> | null;
  totalBytes: number;
  fileCount: number;
  files?: ExtensionFileEntry[];
}

export interface PngDimensions {
  width: number;
  height: number;
}

export interface StoreAssetsValidationResult {
  valid: boolean;
  errors: string[];
}

export interface PackageExtensionOptions {
  distDir?: string;
  outDir?: string;
  storeAssetsDir?: string;
}

export interface PackageExtensionResult {
  zipPath: string;
  zipBytes: number;
  unpackedBytes: number;
  fileCount: number;
  version: string;
}

export declare function crc32(buffer: Buffer): number;
export declare function createZipBuffer(entries: ZipEntryInput[]): Buffer;
export declare function validateExtensionDist(distDir: string): ExtensionDistValidationResult;
export declare function readPngDimensions(pngBuffer: Buffer): PngDimensions | null;
export declare function validateStoreAssets(storeAssetsDir: string): StoreAssetsValidationResult;
export declare function packageExtension(options?: PackageExtensionOptions): PackageExtensionResult;
