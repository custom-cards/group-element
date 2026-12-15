// Local, dependency-free replacement for babel-plugin-iife-wrap.
//
// babel-plugin-iife-wrap pulls in babel-template@6 -> babel-traverse@6, which
// has a critical advisory with no patched release. Removing it entirely makes
// Babel emit its injected helpers (ownKeys, _objectSpread, _defineProperty,
// _toPropertyKey, _toPrimitive) at the top level of the file, so they leak onto
// window when the bundle is loaded as a classic script.
//
// This plugin does the same single job: wrap the whole program in an IIFE with
// "use strict" so nothing reaches the global scope.
module.exports = function wrapIife() {
  return {
    name: "wrap-iife",
    visitor: {
      Program: {
        exit(path) {
          const node = path.node;
          if (!node.body.length) return;

          const alreadyWrapped =
            node.body.length === 1 &&
            node.body[0].type === "ExpressionStatement" &&
            node.body[0].expression.type === "CallExpression" &&
            node.body[0].expression.callee.type === "FunctionExpression";
          if (alreadyWrapped) return;

          node.body = [
            {
              type: "ExpressionStatement",
              expression: {
                type: "CallExpression",
                callee: {
                  type: "FunctionExpression",
                  id: null,
                  params: [],
                  async: false,
                  generator: false,
                  body: {
                    type: "BlockStatement",
                    directives: [
                      {
                        type: "Directive",
                        value: { type: "DirectiveLiteral", value: "use strict" },
                      },
                    ],
                    body: node.body,
                  },
                },
                arguments: [],
              },
            },
          ];
          node.directives = [];
        },
      },
    },
  };
};
