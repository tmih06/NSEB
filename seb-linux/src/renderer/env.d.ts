/// <reference types="vite/client" />
import type { SebApi } from "../shared/types";

declare global {
  interface Window {
    sebAPI: SebApi;
  }
}
