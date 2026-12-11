import type { XosScannerApi } from "../preload/preload";

declare global {
  interface Window {
    xosScanner: XosScannerApi;
  }
}

export {};
