export declare const DEFAULT_DEST_ROOT: string;
export declare const VENDORED_FILE: string;

export type VendoredManifest = {
  source: string;
  commit: string | null;
  version: string;
  files: Record<string, string>;
};

export declare function listPluginFiles(root: string): string[];
export declare function syncBundledPlugin(options?: {
  source?: string;
  ref?: string;
  destRoot?: string;
  sourceLabel?: string;
}): { id: string; targetDir: string; vendored: VendoredManifest };
export declare function verifyVendoredPlugin(pluginDir: string): string[];
