/// <reference types="vite/client" />

declare module 'meshoptimizer/decoder' {
  export const MeshoptDecoder: {
    ready: Promise<void>;
    supported: boolean;
  };
}
