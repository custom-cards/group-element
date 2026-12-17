import resolve from "rollup-plugin-node-resolve";
import { transform } from "esbuild";

// Minimal esbuild plugin: transpiles and minifies JS modules. Used instead of
// rollup-plugin-esbuild, which does not declare support for rollup 5.
const esbuild = ({ target = "es2017", minify = false } = {}) => ({
  name: "inline-esbuild",
  async transform(code, id) {
    if (!/\.m?js$/.test(id)) return null;
    const result = await transform(code, {
      loader: "js",
      target,
      minify,
      sourcemap: true,
      sourcefile: id,
    });
    return { code: result.code, map: result.map };
  },
});

export default {
  input: "src/group-element.js",
  output: {
    file: "dist/group-element-bundle.js",
    format: "iife",
    name: "GroupElement",
  },
  plugins: [resolve(), esbuild({ target: "es2017", minify: true })],
};
