/// <reference types="vite/client" />
import type { WindowRecipeApi } from '@shared/types';

declare global {
  interface Window {
    windowRecipe: WindowRecipeApi;
  }
}

export {};
