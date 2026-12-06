/* Substituted by esbuild at build time (build.mjs), which is the only source
   of either. */

declare const IVAN_BUILD_ID: string;
declare const IVAN_CRASH_ENDPOINT: string;
declare const IVAN_POSTHOG_KEY: string;
declare const IVAN_POSTHOG_HOST: string;

declare module '*.css' {
  const Styles: string;
  export default Styles;
}
