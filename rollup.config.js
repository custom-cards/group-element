import resolve from "rollup-plugin-node-resolve";
import esbuild from "rollup-plugin-esbuild";

export default {
  input: "src/group-element.js",
  output: {
    file: "dist/group-element-bundle.js",
    format: "iife",
    name: "GroupElement",
  },
  plugins: [resolve(), esbuild({ target: "es2017", minify: true })],
};
