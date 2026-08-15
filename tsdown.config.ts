/**
 * tsdown build config for dsh-plugin-deepeye — 双段构建。
 *
 * 段 1（Node half）：src/index.ts 打成单个 lib/index.mjs，框架包
 * （@deepseek-ai/*）保持 external，运行时从 dsh profile 依赖树解析。
 *
 * 段 2（client half）：src/client/index.ts 打成 lib/index.js。官方 client
 * 契约：bundle 调用 window.__ModuleLoader__.load({id, factory})——CJS 输出
 * （ESM 输出与顶层 return 不兼容，已实证浏览器解析失败）；module/exports
 * 定义放 banner，footer 返回 exports。react 与 dsh-client-* 由 web 组合的
 * client 闭包提供，不打包。clean: false 防止清掉段 1 产物。
 */
export default [
  {
    entry: ['src/index.ts'],
    format: 'esm',
    platform: 'node',
    target: 'es2024',
    outDir: 'lib',
    dts: true,
    clean: true,
  },
  {
    name: 'dsh-plugin-deepeye/client',
    entry: { client: 'src/client/index.ts' },
    format: 'cjs',
    platform: 'browser',
    target: 'es2022',
    outDir: 'lib',
    dts: false,
    clean: false,
    deps: { neverBundle: [/@deepseek-ai\/dsh-client-/, 'react'] },
    outputOptions: {
      entryFileNames: 'index.js',
      banner: 'window.__ModuleLoader__.load({ id: "dsh-plugin-deepeye", factory: (require) => { var module = { exports: {} }; var exports = module.exports;',
      footer: 'return exports; } });',
    },
  },
]
