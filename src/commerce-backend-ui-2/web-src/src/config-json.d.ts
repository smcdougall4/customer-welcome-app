/** Action URLs written to web-src/src/config.json by `aio app build` (gitignored). */
declare module "*/config.json" {
  const urls: Record<string, string>;
  export default urls;
}
